'use client';

// A device's firmware: editable sketch (with "Sync components"), Build & Update
// over the air, and the live device log. Lives on the device page — it used to
// be the room page's "ESP32 code" tab, which mixed per-device code into the
// room's layout editor.

import { useEffect, useRef, useState } from 'react';
import {
  BoardInfo, ManagedDevice, User, buildFirmware, listBoards, triggerOta,
} from '@/lib/api';
import { activeOta, otaProgress, otaStateTopic } from '@/lib/otaState';
import { apiErrorMessage } from '../lib/apiError';
import SketchPanel from './SketchPanel';
import { homeIdOf } from '../lib/home';

const DEBUG_POLL_MS = 30_000;

type OtaRun = {
  // 'built' = compiled successfully but the device is offline, so deploy was
  // skipped rather than showing a misleading "updating" spinner forever.
  status: 'building' | 'deploying' | 'built' | 'done' | 'error';
  buildId?: string;
  error?: string;
  log?: string;
  deployedAt?: number;
};

export interface DeviceFirmwarePanelProps {
  user: User;
  device: ManagedDevice;
  online: boolean;
  messages: Record<string, string>;
  timestamps: Record<string, number>;
  connected: boolean;
  publish: (topic: string, message: string) => void;
  isWide: boolean;
}

export default function DeviceFirmwarePanel({
  user, device, online, messages, timestamps, connected, publish, isWide,
}: DeviceFirmwarePanelProps) {
  const base = `home/${homeIdOf(user)}/devices/${device.id}`;

  const [boards, setBoards] = useState<BoardInfo[]>([]);
  useEffect(() => { listBoards().then(r => setBoards(r.boards)).catch(() => {}); }, []);
  // Set by <SketchPanel> so Build can persist unsaved edits before compiling.
  const sketchSaveRef = useRef<null | (() => Promise<void>)>(null);

  // ── OTA ──────────────────────────────────────────────────────────────────
  const [ownRun, setOwnRun] = useState<OtaRun | null>(null);
  // A build/update started elsewhere (another client, or the server's
  // auto-update) shows here too, from the backend's retained ota/state.
  const server = activeOta(messages[otaStateTopic(homeIdOf(user), device.id)]);
  const ownFinished = ownRun?.status === 'done' || ownRun?.status === 'error';
  const run: OtaRun | null = ownRun && !(ownFinished && server) ? ownRun : server ? { status: server.phase } : null;
  const otaBusy = run?.status === 'building' || run?.status === 'deploying';

  // Tick every second while busy, for the elapsed time.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!otaBusy) return;
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [otaBusy]);
  const progress = otaBusy
    ? otaProgress(server ?? { phase: run?.status === 'building' ? 'building' : 'deploying' })
    : null;

  const runOta = async () => {
    if (otaBusy) return;
    if (sketchSaveRef.current) {
      try { await sketchSaveRef.current(); } catch { /* SketchPanel shows its own save error */ }
    }
    setOwnRun({ status: 'building' });
    try {
      // The backend deploys on success, so leaving this tab or page mid-build
      // doesn't drop the update. An offline device gets it when it reconnects.
      const { build_id } = await buildFirmware(device.id, { deploy: online });
      // Build result arrives via MQTT: home/{userId}/builds/{buildId}
      setOwnRun({ status: 'building', buildId: build_id });
    } catch (e) {
      setOwnRun({ status: 'error', error: apiErrorMessage(e, 'Build failed') });
    }
  };

  const buildMsg = ownRun?.buildId ? messages[`home/${homeIdOf(user)}/builds/${ownRun.buildId}`] : undefined;
  useEffect(() => {
    if (!buildMsg || ownRun?.status !== 'building' || !ownRun.buildId) return;
    try {
      const result = JSON.parse(buildMsg) as { status: string; build_id?: string; error?: string; log?: string; deployed?: boolean };
      if (result.status === 'success' && result.deployed) {
        setOwnRun({ status: 'deploying', deployedAt: Date.now() });
      } else if (result.status === 'success' && result.build_id) {
        if (!online) {
          setOwnRun({ status: 'built' });
        } else {
          setOwnRun({ status: 'deploying', deployedAt: Date.now() });
          triggerOta(device.id, result.build_id).catch(e =>
            setOwnRun({ status: 'error', error: apiErrorMessage(e, 'Deploy failed') }));
        }
      } else if (result.status === 'failed') {
        setOwnRun({
          status: 'error',
          error: result.error || 'Build failed',
          log: result.log ? result.log.split('\n').slice(-50).join('\n') : undefined,
        });
      }
    } catch { /* ignore malformed */ }
  }, [buildMsg]); // eslint-disable-line react-hooks/exhaustive-deps

  // The device answering a ping after its OTA reboot means the update landed.
  const pongTs = timestamps[`${base}/pong`];
  useEffect(() => {
    if (ownRun?.status === 'deploying' && ownRun.deployedAt && pongTs && pongTs > ownRun.deployedAt) {
      setOwnRun({ status: 'done' });
    }
  }, [pongTs]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Done" and "built" are transient confirmations; errors stay until dismissed.
  useEffect(() => {
    if (ownRun?.status !== 'done' && ownRun?.status !== 'built') return;
    const t = setTimeout(() => setOwnRun(r => (r?.status === 'done' || r?.status === 'built') ? null : r), 6000);
    return () => clearTimeout(t);
  }, [ownRun?.status]);

  // ── Firmware status + device log ─────────────────────────────────────────
  const fwVersion = messages[`${base}/fw`];
  let otaPhase = '';
  let otaTargetVersion = '';
  const otaStatusRaw = messages[`${base}/ota/status`];
  if (otaStatusRaw) {
    try {
      const o = JSON.parse(otaStatusRaw) as { phase?: string; version?: string };
      otaPhase = o.phase ?? '';
      otaTargetVersion = o.version ?? '';
    } catch { /* ignore malformed */ }
  }

  const [showDebug, setShowDebug] = useState(false);
  const [debugLogs, setDebugLogs] = useState<string[]>([]);
  // Keyed on the arrival time, not the text, so a repeated message still shows up.
  const logTs = timestamps[`${base}/log`];
  useEffect(() => {
    const msg = messages[`${base}/log`];
    if (!logTs || !msg) return;
    const at = new Date(logTs).toLocaleTimeString();
    setDebugLogs(prev => [...prev.slice(-99), `${at}  ${msg}`]);
  }, [logTs]); // eslint-disable-line react-hooks/exhaustive-deps

  // While the log is open, ask the device for its system info (firmware,
  // uptime, heap, WiFi, last reset) now and every 30 s; it answers on /log.
  useEffect(() => {
    if (!showDebug || !connected) return;
    const ask = () => publish(`${base}/debug`, '1');
    ask();
    const timer = setInterval(ask, DEBUG_POLL_MS);
    return () => clearInterval(timer);
  }, [showDebug, base, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const debugSummary: Array<[string, string]> = [
    ['device', `${device.name} (${device.id})`],
    ['status', `${online ? 'online' : 'offline'}${pongTs ? ` · last seen ${Math.round((Date.now() - pongTs) / 1000)} s ago` : ' · never seen this session'}`],
    ['firmware', `${fwVersion ?? 'unknown'}${otaPhase ? ` · last OTA: ${otaPhase}${otaTargetVersion ? ` → ${otaTargetVersion}` : ''}` : ''}`],
    ['broker', connected ? 'connected' : 'disconnected'],
  ];

  const mono = "ui-monospace,'SF Mono',Menlo,monospace";

  // Keep the newest log line in view, as a terminal would, unless the user
  // has scrolled up to read something. (Keyed on the array: once the log is
  // full its length stops changing.)
  const logBox = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = logBox.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [debugLogs, showDebug]);

  return (
    <div>
      {progress && (
        <div style={{
          marginBottom: 12, padding: '12px 14px', borderRadius: 12,
          background: 'rgba(177,151,252,0.07)', border: '1px solid #2f2b45',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <span style={{ width: 12, height: 12, border: '1px solid #4a5268', borderTopColor: '#b197fc', borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite', flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, color: '#f4f2f8' }}>{progress.label}</span>
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: '#938f9e', fontVariantNumeric: 'tabular-nums', margin: '4px 0 0 21px' }}>{progress.detail}</div>
          <div style={{ height: 6, borderRadius: 999, background: '#252936', marginTop: 10, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${Math.round(progress.fraction * 100)}%`, background: '#b197fc', borderRadius: 999, transition: 'width 0.8s ease' }} />
          </div>
          <div style={{ fontSize: 12, color: '#938f9e', marginTop: 9, lineHeight: 1.45 }}>
            You can leave this page or close the app — the build runs on the server and the device installs the update by itself.
            {!online && ' The device is offline right now; it gets the update when it reconnects.'}
          </div>
        </div>
      )}

      {run && !otaBusy && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 9, marginBottom: 12,
          padding: '9px 12px', borderRadius: 10,
          background: run.status === 'error' ? 'rgba(240,138,122,0.07)' : 'rgba(94,208,197,0.06)',
          border: `1px solid ${run.status === 'error' ? '#3a1e1e' : '#1c2e2b'}`,
        }}>
          <span style={{
            fontSize: 12.5, fontWeight: 600, minWidth: 0,
            color: run.status === 'error' ? '#f08a7a' : (run.status === 'done' || run.status === 'built') ? '#7ccf9a' : '#c4c1cc',
          }}>
            {run.status === 'built'     ? '✓ Build succeeded — device is offline, so it was not deployed' :
             run.status === 'done'      ? '✓ Updated' :
             `Build failed: ${run.error ?? 'unknown error'}`}
          </span>
          {run.status === 'error' && (
            <button
              onClick={() => setOwnRun(null)}
              aria-label="Dismiss"
              style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#938f9e', cursor: 'pointer', fontSize: 14, padding: '0 4px' }}
            >✕</button>
          )}
        </div>
      )}

      <SketchPanel
        key={device.id}
        deviceId={device.id}
        boards={boards}
        readOnly={otaBusy}
        isWide={isWide}
        saveRef={sketchSaveRef}
        showDebug={showDebug}
        onToggleDebug={() => setShowDebug(v => !v)}
        railTop={
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#f4f2f8' }}>Firmware</div>
            <div style={{ fontSize: 11.5, color: '#938f9e', marginTop: 3 }}>
              Running: <span style={{ color: '#c4c1cc', fontWeight: 600 }}>{fwVersion ?? '—'}</span>
            </div>
            {otaPhase && (
              <div style={{ fontSize: 11.5, marginTop: 2, color: otaPhase === 'failed' ? '#f08a7a' : '#5ed0c5', fontWeight: 600 }}>
                OTA: {otaPhase}{otaTargetVersion ? ` → ${otaTargetVersion}` : ''}
              </div>
            )}
            <button
              onClick={runOta}
              disabled={otaBusy}
              title={online ? undefined : 'The device is offline — the build will be kept and deployed on the next update'}
              style={{
                background: otaBusy ? '#2a2e38' : '#b197fc',
                color: otaBusy ? '#6a6775' : '#16141c',
                border: 'none', borderRadius: 10, padding: isWide ? '10px 12px' : '12px 14px', marginTop: 9,
                fontSize: isWide ? 13 : 14.5, fontWeight: 600, cursor: otaBusy ? 'not-allowed' : 'pointer',
                fontFamily: 'inherit', width: '100%',
              }}
            >
              {otaBusy ? (run?.status === 'deploying' ? 'Updating…' : 'Building…') : 'Build & Update'}
            </button>
          </div>
        }
        belowEditor={
          <>
            {run?.log && run.status === 'error' && (
              <pre style={{
                marginTop: 10, padding: '10px 12px', borderRadius: 8,
                background: '#0b0c10', border: '1px solid #2d2c33',
                fontSize: 11, lineHeight: 1.5, color: '#938f9e',
                maxHeight: 220, overflowY: 'auto', whiteSpace: 'pre-wrap',
                wordBreak: 'break-all', fontFamily: mono,
              }}>{run.log}</pre>
            )}
            {showDebug && (
              // On phones the log has the screen to itself (the Log tab).
              <div ref={logBox} onScroll={e => {
                const el = e.currentTarget;
                pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              }} style={{
                background: '#0b0c10', border: '1px solid #1c2e2b', borderRadius: 12, marginTop: isWide ? 10 : 0,
                padding: isWide ? '12px 16px' : '10px 12px', overflowY: 'auto', fontFamily: mono,
                fontSize: isWide ? 11 : 12.5, lineHeight: 1.6, overflowWrap: 'anywhere',
                ...(isWide ? { maxHeight: 200 } : { height: 'max(260px, calc(100dvh - 380px))' }),
              }}>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginBottom: 6, position: 'sticky', top: isWide ? -12 : -10, padding: '4px 0', background: '#0b0c10' }}>
                  <button
                    onClick={() => connected && publish(`${base}/debug`, '1')}
                    disabled={!connected}
                    style={{ background: '#25242b', border: '1px solid #2d2c33', borderRadius: 999, padding: isWide ? '3px 10px' : '7px 14px', color: '#938f9e', fontSize: isWide ? 11 : 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'system-ui, sans-serif' }}
                  >Ask device</button>
                  <button
                    onClick={() => setDebugLogs([])}
                    style={{ background: '#25242b', border: '1px solid #2d2c33', borderRadius: 999, padding: isWide ? '3px 10px' : '7px 14px', color: '#938f9e', fontSize: isWide ? 11 : 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'system-ui, sans-serif' }}
                  >Clear</button>
                </div>
                <div style={{ color: '#938f9e', marginBottom: 8 }}>
                  {debugSummary.map(([k, v]) => (
                    <div key={k}><span style={{ color: '#6a6775' }}>{k}</span>  {v}</div>
                  ))}
                </div>
                {debugLogs.length === 0
                  ? <span style={{ color: '#6a6775' }}>
                      {online
                        ? 'Waiting for the device… Firmware built before system reporting was added stays silent here until it is updated once.'
                        : 'The device is offline, so it cannot report.'}
                    </span>
                  : debugLogs.map((m, i) => <div key={i} style={{ color: '#5ed0c5' }}>{m}</div>)
                }
              </div>
            )}
          </>
        }
      />
    </div>
  );
}
