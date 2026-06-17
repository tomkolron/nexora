'use client';
import { useEffect, useRef, useState } from 'react';
import NavBar from '@/components/NavBar';
import MobileHeader from '@/components/MobileHeader';
import MobileTabBar from '@/components/MobileTabBar';
import {
  Integration, IntegrationDevice, IntegrationPlugin,
  createIntegration, deleteIntegration, listIntegrations, listIntegrationPlugins,
  listIntegrationDevices, sendIntegrationDeviceCommand, syncIntegration,
} from '@/lib/api';

// Accent colours keyed by plugin id — add any new plugin here, defaults to purple
const ACCENTS: Record<string, string> = {
  switchbot:   '#34d27b',
  lifx:        '#a78bfa',
  govee:       '#f97316',
  tuya:        '#f59e0b',
  hue:         '#f5a623',
  shelly:      '#22c55e',
  kasa:        '#00b0f0',
  meross:      '#ef4444',
  yeelight:    '#facc15',
};

// ── Shared styles ─────────────────────────────────────────────────────────────

const labelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#6f7787',
  marginBottom: 6, display: 'block',
};

const ghostBtn: React.CSSProperties = {
  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 8,
  padding: '6px 14px', fontSize: 12, fontWeight: 700, color: '#9aa1ad',
  cursor: 'pointer', fontFamily: 'inherit',
};

const inputStyle: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box',
  background: '#1b1e26', border: '2px solid #2c313c', borderRadius: 10,
  padding: '10px 12px', color: '#f4f5f8', fontSize: 14, fontFamily: 'inherit', outline: 'none',
};

// ── Add form ──────────────────────────────────────────────────────────────────

function AddForm({ plugin, accent, onDone, onCancel }: {
  plugin: IntegrationPlugin;
  accent: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(plugin.name);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const set = (key: string, val: string) => setValues(p => ({ ...p, [key]: val }));

  const submit = async () => {
    for (const f of plugin.credentials_fields) {
      if (f.required !== false && !values[f.key]?.trim()) {
        setError(`${f.label} is required`); return;
      }
    }
    setLoading(true); setError('');
    try {
      const config: Record<string, string> = {};
      for (const f of plugin.credentials_fields) {
        if (values[f.key]?.trim()) config[f.key] = values[f.key].trim();
      }
      await createIntegration({ kind: plugin.id, name: name.trim() || plugin.name, config });
      onDone();
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } }; message?: string };
      setError(err.response?.data?.error || err.message || 'Failed');
    } finally { setLoading(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <span style={labelStyle}>NAME</span>
        <input value={name} onChange={e => setName(e.target.value)} style={inputStyle} />
      </div>
      {plugin.credentials_fields.map(f => (
        <div key={f.key}>
          <span style={labelStyle}>{f.label.toUpperCase()}</span>
          <input
            type={f.secret ? 'password' : 'text'}
            value={values[f.key] || ''}
            onChange={e => set(f.key, e.target.value)}
            placeholder={f.placeholder}
            style={{ ...inputStyle, ...(f.secret ? { fontFamily: 'monospace' } : {}) }}
          />
        </div>
      ))}
      {error && <p style={{ color: '#ef7a6e', fontSize: 13, margin: 0 }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={onCancel} style={{ ...ghostBtn, flex: 1 }}>Cancel</button>
        <button onClick={submit} disabled={loading} style={{
          flex: 2, background: loading ? '#2a2e38' : accent,
          color: loading ? '#6f7787' : '#16181f', border: 'none', borderRadius: 10,
          padding: '11px 0', fontSize: 14, fontWeight: 800,
          cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
        }}>{loading ? 'Verifying…' : `Connect ${plugin.name}`}</button>
      </div>
    </div>
  );
}

// ── Device list ───────────────────────────────────────────────────────────────

function DeviceList({ integration }: { integration: Integration }) {
  const [devices, setDevices] = useState<IntegrationDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [optimistic, setOptimistic] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    try { setDevices(await listIntegrationDevices(integration.id)); }
    finally { setLoading(false); }
  };

  const sync = async () => {
    setSyncing(true);
    try { setDevices(await syncIntegration(integration.id)); setOptimistic({}); }
    finally { setSyncing(false); }
  };

  useEffect(() => { load(); }, [integration.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (dev: IntegrationDevice) => {
    const current = optimistic[dev.external_id] ?? dev.state;
    const next = current === 'ON' ? 'OFF' : 'ON';
    setOptimistic(p => ({ ...p, [dev.external_id]: next }));
    try { await sendIntegrationDeviceCommand(integration.id, dev.external_id, next); }
    catch { setOptimistic(p => ({ ...p, [dev.external_id]: current ?? 'OFF' })); }
  };

  if (loading) return <p style={{ color: '#6f7787', fontSize: 13, margin: '10px 0 0' }}>Loading devices…</p>;

  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={labelStyle}>{devices.length ? `DEVICES · ${devices.length}` : 'NO DEVICES YET'}</span>
        <button onClick={sync} disabled={syncing} style={ghostBtn}>{syncing ? 'Syncing…' : 'Sync'}</button>
      </div>
      {devices.length === 0 && (
        <p style={{ color: '#6f7787', fontSize: 13, margin: 0 }}>Click Sync to discover your devices.</p>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {devices.map(dev => {
          const state = optimistic[dev.external_id] ?? dev.state;
          const isToggle = state === 'ON' || state === 'OFF';
          const isOn = state === 'ON';

          let displayState = state;
          if (!isToggle && state) {
            try {
              const parsed = JSON.parse(state);
              displayState = Object.entries(parsed)
                .filter(([k]) => ['temperature', 'humidity', 'battery'].includes(k))
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ') || state;
            } catch { /* leave as-is */ }
          }

          return (
            <div key={dev.external_id} style={{
              display: 'flex', alignItems: 'center', gap: 12,
              padding: '10px 14px', borderRadius: 10,
              background: '#1b1e26', border: '2px solid #2c313c',
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#e8eaf0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name}</div>
                <div style={{ fontSize: 11, color: '#6f7787', marginTop: 2 }}>{dev.device_type}</div>
              </div>
              {isToggle ? (
                <button onClick={() => toggle(dev)} style={{
                  width: 48, height: 26, borderRadius: 999, flexShrink: 0,
                  background: isOn ? '#a78bfa' : '#373d49',
                  border: 'none', cursor: 'pointer', position: 'relative',
                  transition: 'background 0.18s ease',
                }}>
                  <span style={{
                    position: 'absolute', width: 20, height: 20, borderRadius: '50%',
                    background: '#fff', top: 3, left: 3,
                    transition: 'transform 0.18s ease',
                    transform: isOn ? 'translateX(22px)' : 'translateX(0)',
                  }} />
                </button>
              ) : (
                <span style={{ fontSize: 13, fontWeight: 700, color: '#c6cad4', flexShrink: 0 }}>{displayState ?? '—'}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function IntegrationsPage() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 560 : true
  );
  useEffect(() => {
    const update = () => setIsWide(window.innerWidth >= 560);
    const obs = new ResizeObserver(update);
    const el = containerRef.current;
    if (el) obs.observe(el);
    update();
    return () => obs.disconnect();
  }, []);

  const [plugins, setPlugins] = useState<IntegrationPlugin[]>([]);
  const [pluginsError, setPluginsError] = useState(false);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<IntegrationPlugin | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try { setIntegrations(await listIntegrations()); } finally { setLoading(false); }
  };

  useEffect(() => {
    load();
    listIntegrationPlugins()
      .then(setPlugins)
      .catch(() => setPluginsError(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (id: string) => {
    if (!confirm('Remove this integration?')) return;
    await deleteIntegration(id);
    setExpanded(null);
    await load();
  };

  return (
    <div
      ref={containerRef}
      style={{
        background: '#0e0f13', width: '100%',
        ...(isWide
          ? { minHeight: '100dvh' }
          : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}
    >
      {isWide ? <NavBar /> : <MobileHeader />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{ maxWidth: 700, margin: '0 auto', padding: isWide ? '28px 24px 48px' : '20px 16px 24px' }}>

          <div style={{ marginBottom: 24 }}>
            <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 800, color: '#fff', margin: '0 0 4px' }}>Integrations</h1>
            <p style={{ fontSize: 13, color: '#6f7787', margin: 0 }}>
              Connect smart appliances — no hub required for most devices.
            </p>
          </div>

          {/* Active integrations */}
          {!loading && integrations.length > 0 && (
            <div style={{ marginBottom: 28 }}>
              <p style={labelStyle}>CONNECTED</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {integrations.map(intg => {
                  const accent = ACCENTS[intg.kind] ?? '#a78bfa';
                  const dotColor = intg.status === 'connected' ? '#34d27b' : intg.status === 'error' ? '#ef7a6e' : '#6f7787';
                  const isOpen = expanded === intg.id;
                  return (
                    <div key={intg.id} style={{
                      background: '#15171d', border: '2px solid #2c313c',
                      borderRadius: 14, padding: '14px 16px',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: accent, flexShrink: 0 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ fontSize: 14, fontWeight: 800, color: '#fff' }}>{intg.name}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor }} />
                            <span style={{ fontSize: 11, color: '#6f7787' }}>
                              {intg.status === 'connected' ? 'Connected'
                                : intg.status === 'error' ? `Error${intg.error ? ` — ${intg.error}` : ''}`
                                : 'Pending'}
                            </span>
                          </div>
                        </div>
                        <button onClick={() => setExpanded(isOpen ? null : intg.id)} style={ghostBtn}>
                          {isOpen ? 'Hide' : 'Devices'}
                        </button>
                        <button onClick={() => remove(intg.id)} style={{ ...ghostBtn, color: '#ef7a6e', borderColor: '#3a1e1e' }}>
                          Remove
                        </button>
                      </div>
                      {isOpen && <DeviceList integration={intg} />}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inline add form */}
          {adding && (
            <div style={{
              background: '#15171d',
              border: `2px solid ${ACCENTS[adding.id] ?? '#a78bfa'}`,
              borderRadius: 14, padding: '18px 20px', marginBottom: 20,
            }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#fff' }}>{adding.name}</div>
                  <div style={{ fontSize: 12, color: '#6f7787', marginTop: 2 }}>{adding.description}</div>
                </div>
                <button onClick={() => setAdding(null)} style={{ background: 'none', border: 'none', color: '#6f7787', fontSize: 18, cursor: 'pointer', padding: '0 0 0 12px' }}>✕</button>
              </div>
              <AddForm
                plugin={adding}
                accent={ACCENTS[adding.id] ?? '#a78bfa'}
                onDone={() => { setAdding(null); load(); }}
                onCancel={() => setAdding(null)}
              />
            </div>
          )}

          {/* Plugin grid */}
          {!adding && (
            <>
              <p style={labelStyle}>AVAILABLE</p>
              {pluginsError && (
                <div style={{
                  background: '#1b1217', border: '2px solid #3a1e1e', borderRadius: 10,
                  padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#ef7a6e',
                }}>
                  Integration runner is not running. Start it with:{' '}
                  <code style={{ background: '#0e0f13', padding: '1px 6px', borderRadius: 4, fontSize: 12 }}>
                    cd backend/integration_runner && python main.py
                  </code>
                </div>
              )}
              {plugins.length === 0 && !pluginsError && (
                <p style={{ color: '#6f7787', fontSize: 13 }}>Loading available integrations…</p>
              )}
              <div style={{
                display: 'grid',
                gridTemplateColumns: isWide ? 'repeat(auto-fill, minmax(200px, 1fr))' : '1fr 1fr',
                gap: 10,
              }}>
                {plugins.map(plugin => {
                  const accent = ACCENTS[plugin.id] ?? '#a78bfa';
                  return (
                    <button
                      key={plugin.id}
                      onClick={() => setAdding(plugin)}
                      style={{
                        display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                        gap: 8, padding: '14px 16px', borderRadius: 12, textAlign: 'left',
                        background: '#15171d', border: '2px solid #2c313c',
                        cursor: 'pointer', fontFamily: 'inherit',
                        transition: 'border-color 0.15s ease',
                      }}
                    >
                      <span style={{ width: 10, height: 10, borderRadius: '50%', background: accent, flexShrink: 0 }} />
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#e8eaf0' }}>{plugin.name}</div>
                        <div style={{ fontSize: 11, color: '#565e6c', marginTop: 3, lineHeight: 1.4 }}>
                          {plugin.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

        </div>
      </div>

      {!isWide && <MobileTabBar />}
    </div>
  );
}
