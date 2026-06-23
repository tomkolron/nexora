#![cfg(not(any(target_os = "android", target_os = "ios")))]

use btleplug::{
    api::{Central, Manager as _, Peripheral as _, ScanFilter, WriteType},
    platform::{Adapter, Manager, Peripheral},
};
use nexora_types::BleDevice;
use std::{sync::Arc, time::Duration};
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

// ── UUIDs — canonical reference matching NexoraBLEProv.h ─────────────────────
#[allow(dead_code)]
pub const PROV_SVC: &str = "4e585200-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const SSID_CHAR: &str = "4e585201-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const PASS_CHAR: &str = "4e585202-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const CMIT_CHAR: &str = "4e585203-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const DID_CHAR: &str = "4e585204-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const MUSR_CHAR: &str = "4e585205-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const MPAS_CHAR: &str = "4e585206-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const BRKR_CHAR: &str = "4e585207-4f54-4120-8000-00805f9b34fb";
#[allow(dead_code)]
pub const MPRT_CHAR: &str = "4e585208-4f54-4120-8000-00805f9b34fb";

// ── State ─────────────────────────────────────────────────────────────────────

pub struct BleState {
    /// Cached BLE adapter so scan and connect share the same peripheral list.
    /// Initialised lazily on first use; reset if the adapter becomes unavailable.
    adapter: Mutex<Option<Arc<Adapter>>>,
    connected: Mutex<Option<Arc<Peripheral>>>,
}

impl Default for BleState {
    fn default() -> Self {
        Self {
            adapter: Mutex::new(None),
            connected: Mutex::new(None),
        }
    }
}

// ── Internal helper ───────────────────────────────────────────────────────────

/// Return the cached adapter, or acquire a new one and cache it.
async fn get_adapter(state: &BleState) -> Result<Arc<Adapter>, String> {
    let mut guard = state.adapter.lock().await;
    if let Some(ref a) = *guard {
        return Ok(a.clone());
    }
    let manager = Manager::new().await.map_err(|e| e.to_string())?;
    let adapters = manager.adapters().await.map_err(|e| e.to_string())?;
    let adapter = adapters.into_iter().next().ok_or("No BLE adapter found")?;
    let adapter = Arc::new(adapter);
    *guard = Some(adapter.clone());
    Ok(adapter)
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Scan for BLE devices advertising the Nexora provisioning service.
#[tauri::command]
pub async fn ble_scan(state: State<'_, BleState>) -> Result<Vec<BleDevice>, String> {
    let central = get_adapter(&state).await?;

    let svc_uuid: Uuid = PROV_SVC.parse().map_err(|e: uuid::Error| e.to_string())?;
    central
        .start_scan(ScanFilter {
            services: vec![svc_uuid],
        })
        .await
        .map_err(|e| e.to_string())?;

    tokio::time::sleep(Duration::from_secs(3)).await;
    central.stop_scan().await.map_err(|e| e.to_string())?;

    let peripherals = central.peripherals().await.map_err(|e| e.to_string())?;
    let mut devices = Vec::new();
    for p in peripherals {
        let props = p.properties().await.map_err(|e| e.to_string())?;
        if let Some(props) = props {
            if props.services.contains(&svc_uuid) {
                devices.push(BleDevice {
                    device_id: p.id().to_string(),
                    name: props.local_name.unwrap_or_else(|| p.id().to_string()),
                });
            }
        }
    }
    Ok(devices)
}

/// Connect to a peripheral by its ID string.
/// Reuses the same adapter instance as ble_scan so the peripheral list is shared.
#[tauri::command]
pub async fn ble_connect(device_id: String, state: State<'_, BleState>) -> Result<(), String> {
    ble_disconnect(state.clone()).await?;

    let central = get_adapter(&state).await?;
    let peripherals = central.peripherals().await.map_err(|e| e.to_string())?;
    let peripheral = peripherals
        .into_iter()
        .find(|p| p.id().to_string() == device_id)
        .ok_or("Device not found — run ble_scan first")?;

    peripheral.connect().await.map_err(|e| e.to_string())?;
    peripheral
        .discover_services()
        .await
        .map_err(|e| e.to_string())?;

    *state.connected.lock().await = Some(Arc::new(peripheral));
    Ok(())
}

/// Write a UTF-8 value to a GATT characteristic UUID string.
/// Silently skips if the characteristic is not found (mirrors frontend ble.ts behaviour).
#[tauri::command]
pub async fn ble_write_char(
    char_uuid: String,
    value: String,
    state: State<'_, BleState>,
) -> Result<(), String> {
    let guard = state.connected.lock().await;
    let peripheral = guard.as_ref().ok_or("Not connected")?;

    let target: Uuid = char_uuid.parse().map_err(|e: uuid::Error| e.to_string())?;
    let chars = peripheral.characteristics();
    let characteristic = chars.iter().find(|c| c.uuid == target);

    if let Some(c) = characteristic {
        peripheral
            .write(c, value.as_bytes(), WriteType::WithResponse)
            .await
            .map_err(|e| e.to_string())?;
    }
    // Silently skip if not found — matches ble.ts write(..., required = false).
    Ok(())
}

/// Disconnect from the current peripheral.
#[tauri::command]
pub async fn ble_disconnect(state: State<'_, BleState>) -> Result<(), String> {
    let mut guard = state.connected.lock().await;
    if let Some(p) = guard.take() {
        let _ = p.disconnect().await;
    }
    Ok(())
}
