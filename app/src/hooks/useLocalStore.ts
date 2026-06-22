import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ── Types (mirrors nexora-types Rust structs) ─────────────────────────────────

export interface Room {
  id: string;
  user_id: string;
  name: string;
  position: number;
}

export interface RoomComponent {
  id: string;
  room_id: string;
  component_type: string;
  label: string;
  topic_suffix: string;
  cmd_suffix: string | null;
  config: string;
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
}

export interface Device {
  id: string;
  user_id: string;
  room_id: string | null;
  name: string;
}

export interface Command {
  id: string;
  user_id: string;
  name: string;
  icon: string;
  color: string;
  actions: Record<string, string>;
  show_on_home: boolean;
}

export interface DeviceStateEntry {
  device_id: string;
  key: string;
  value: string;
  updated_at: number;
}

// ── Hooks ─────────────────────────────────────────────────────────────────────

export function useRooms() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    invoke<Room[]>('get_rooms')
      .then(setRooms)
      .catch((e) => console.error('[useRooms]', e))
      .finally(() => setLoading(false));
  }, []);

  return { rooms, loading };
}

export function useRoomWithComponents(roomId: string | null) {
  const [room, setRoom] = useState<Room | null>(null);
  const [components, setComponents] = useState<RoomComponent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!roomId) { setLoading(false); return; }
    invoke<[Room, RoomComponent[]]>('get_room_with_components', { roomId })
      .then(([r, c]) => { setRoom(r); setComponents(c); })
      .catch((e) => console.error('[useRoomWithComponents]', e))
      .finally(() => setLoading(false));
  }, [roomId]);

  return { room, components, loading };
}

export function useDevices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    invoke<Device[]>('get_devices')
      .then(setDevices)
      .catch((e) => console.error('[useDevices]', e))
      .finally(() => setLoading(false));
  }, []);

  return { devices, loading };
}

export function useCommands() {
  const [commands, setCommands] = useState<Command[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    invoke<Command[]>('get_commands')
      .then(setCommands)
      .catch((e) => console.error('[useCommands]', e))
      .finally(() => setLoading(false));
  }, []);

  return { commands, loading };
}

export function useDeviceStates(deviceId: string | null) {
  const [states, setStates] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!deviceId) return;
    invoke<DeviceStateEntry[]>('get_device_states', { deviceId })
      .then((entries) => {
        const map: Record<string, string> = {};
        for (const e of entries) map[e.key] = e.value;
        setStates(map);
      })
      .catch((e) => console.error('[useDeviceStates]', e));
  }, [deviceId]);

  return states;
}

/** Persist a single device state key to the local SQLite cache. */
export async function persistDeviceState(deviceId: string, key: string, value: string) {
  await invoke('upsert_device_state', { deviceId, key, value });
}
