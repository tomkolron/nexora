'use client';

// Integrations page, shared by the web app and the Tauri app.
//
// Flow: pick an available integration → fill in its credentials (validated by
// the integration runner before anything is saved) → the backend discovers the
// devices right away, so the new integration opens showing them (or the error
// that stopped discovery). Connected integrations can be re-synced or removed.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  Integration, IntegrationDevice, IntegrationPlugin,
  createIntegration, deleteIntegration, listIntegrations, listIntegrationPlugins,
  listIntegrationDevices, sendIntegrationDeviceCommand, syncIntegration,
} from '@/lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { IntegrationDeviceTile, applyIntegrationCommand } from './IntegrationDeviceTile';
import { useManagersOnly } from '../lib/homeGuard';
import { confirmAction } from './ConfirmDialog';

// Accent colours keyed by plugin id — add any new plugin here, defaults to purple
const ACCENTS: Record<string, string> = {
  switchbot:   '#7ccf9a',
  lifx:        '#b197fc',
  govee:       '#f97316',
  hue:         '#f5a623',
  shelly:      '#22c55e',
};
const accentOf = (kind: string) => ACCENTS[kind] ?? '#b197fc';

// ── Shared styles ─────────────────────────────────────────────────────────────

const labelStyle: CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: '#6a6775',
  marginBottom: 6, display: 'block',
};

const ghostBtn: CSSProperties = {
  background: '#25242b', border: '1px solid #2d2c33', borderRadius: 8,
  padding: '6px 14px', fontSize: 12, fontWeight: 600, color: '#938f9e',
  cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
};

const inputStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box',
  background: '#25242b', border: '1px solid #2d2c33', borderRadius: 10,
  padding: '10px 12px', color: '#f4f2f8', fontSize: 14, fontFamily: 'inherit', outline: 'none',
};

const errorBox: CSSProperties = {
  background: '#1b1217', border: '1px solid #3a1e1e', borderRadius: 10,
  padding: '10px 14px', fontSize: 13, color: '#f08a7a', lineHeight: 1.45,
};

type ConnectResult = Awaited<ReturnType<typeof createIntegration>>;

// ── Add form ──────────────────────────────────────────────────────────────────

function AddForm({ plugin, onDone, onCancel }: {
  plugin: IntegrationPlugin;
  onDone: (result: ConnectResult) => void;
  onCancel: () => void;
}) {
  const accent = accentOf(plugin.id);
  const [name, setName] = useState(plugin.name);
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const set = (key: string, val: string) => {
    setValues(p => ({ ...p, [key]: val }));
    if (val.trim()) setMissing(m => { const n = new Set(m); n.delete(key); return n; });
  };

  const submit = async () => {
    if (loading) return;
    const empty = plugin.credentials_fields.filter(f => f.required !== false && !values[f.key]?.trim());
    if (empty.length) {
      setMissing(new Set(empty.map(f => f.key)));
      setError(`${empty[0].label} is required`);
      return;
    }
    setLoading(true); setError('');
    try {
      const config: Record<string, string> = {};
      for (const f of plugin.credentials_fields) {
        if (values[f.key]?.trim()) config[f.key] = values[f.key].trim();
      }
      const res = await createIntegration({ kind: plugin.id, name: name.trim() || plugin.name, config });
      onDone(res);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not connect — check the details and try again.'));
    } finally { setLoading(false); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape' && !loading) onCancel();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <label>
        <span style={labelStyle}>NAME</span>
        <input value={name} onChange={e => setName(e.target.value)} onKeyDown={onKey} style={inputStyle} />
      </label>
      {plugin.credentials_fields.map((f, i) => (
        <label key={f.key}>
          <span style={labelStyle}>
            {f.label.toUpperCase()}
            {f.required === false && <span style={{ color: '#4a5160', fontWeight: 600 }}> · OPTIONAL</span>}
          </span>
          <input
            type={f.secret ? 'password' : 'text'}
            autoComplete="off"
            autoFocus={i === 0}
            value={values[f.key] || ''}
            onChange={e => set(f.key, e.target.value)}
            onKeyDown={onKey}
            placeholder={f.placeholder}
            aria-invalid={missing.has(f.key)}
            style={{
              ...inputStyle,
              ...(f.secret ? { fontFamily: 'monospace' } : {}),
              ...(missing.has(f.key) ? { borderColor: '#7a3a34' } : {}),
            }}
          />
        </label>
      ))}
      {error && <div role="alert" style={errorBox}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={onCancel} disabled={loading} style={{ ...ghostBtn, flex: 1, padding: '11px 0', fontSize: 13 }}>Cancel</button>
        <button onClick={submit} disabled={loading} style={{
          flex: 2, background: loading ? '#2a2e38' : accent,
          color: loading ? '#6a6775' : '#16141c', border: 'none', borderRadius: 10,
          padding: '11px 0', fontSize: 14, fontWeight: 600,
          cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
        }}>{loading ? 'Checking & finding devices…' : `Connect ${plugin.name}`}</button>
      </div>
    </div>
  );
}

// ── Device list ───────────────────────────────────────────────────────────────

function DeviceList({ integration, onSynced }: { integration: Integration; onSynced: () => void }) {
  const router = useRouter();
  const [devices, setDevices] = useState<IntegrationDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [optimistic, setOptimistic] = useState<Record<string, string | null>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listIntegrationDevices(integration.id)
      .then(d => { if (!cancelled) setDevices(d); })
      .catch(e => { if (!cancelled) setError(apiErrorMessage(e, 'Could not load devices')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [integration.id]);

  const sync = async () => {
    setSyncing(true); setError('');
    try {
      setDevices(await syncIntegration(integration.id));
      setOptimistic({});
    } catch (e) {
      setError(apiErrorMessage(e, 'Sync failed'));
    } finally {
      setSyncing(false);
      // The sync updated the integration's status/error either way.
      onSynced();
    }
  };

  if (loading) return <p style={{ color: '#6a6775', fontSize: 13, margin: '14px 0 0' }}>Loading devices…</p>;

  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <span style={{ ...labelStyle, marginBottom: 0 }}>{devices.length ? `DEVICES · ${devices.length}` : 'DEVICES'}</span>
        <button onClick={sync} disabled={syncing} style={ghostBtn}>{syncing ? 'Syncing…' : 'Sync now'}</button>
      </div>
      {error && <div role="alert" style={{ ...errorBox, marginBottom: 10 }}>{error}</div>}
      {devices.length === 0 ? (
        <p style={{ color: '#6a6775', fontSize: 13, margin: 0, lineHeight: 1.5 }}>
          No devices found yet. Make sure they’re set up in the {integration.name} app, then tap Sync now.
        </p>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
            {devices.map(dev => {
              const key = dev.external_id;
              const state = key in optimistic ? optimistic[key] : dev.state;
              const onCommand = async (command: string, params?: Record<string, unknown>) => {
                setOptimistic(p => ({ ...p, [key]: applyIntegrationCommand(state, command, params) }));
                setError('');
                try {
                  await sendIntegrationDeviceCommand(integration.id, key, command, params);
                } catch (e) {
                  setOptimistic(p => ({ ...p, [key]: state }));
                  setError(`${dev.name}: ${apiErrorMessage(e, 'command failed')}`);
                }
              };
              return <IntegrationDeviceTile key={key} dev={dev} effectiveState={state} onCommand={onCommand} />;
            })}
          </div>
          <p style={{ color: '#6a6775', fontSize: 12.5, margin: '12px 0 0' }}>
            To control these from a room,{' '}
            <button
              onClick={() => router.push('/devices')}
              style={{ background: 'none', border: 'none', padding: 0, color: '#b197fc', fontWeight: 600, fontSize: 12.5, cursor: 'pointer', fontFamily: 'inherit' }}
            >assign them to rooms on the Devices page</button>.
          </p>
        </>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function IntegrationsPage() {
  // Integrations are managed by the home's owner and admins.
  useManagersOnly();
  const isWide = useIsWide();

  const [plugins, setPlugins] = useState<IntegrationPlugin[] | null>(null);
  const [pluginsError, setPluginsError] = useState('');
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [adding, setAdding] = useState<IntegrationPlugin | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    try {
      setIntegrations(await listIntegrations());
      setListError('');
    } catch (e) {
      setListError(apiErrorMessage(e, 'Could not load your integrations'));
    } finally {
      setLoading(false);
    }
  };

  const loadPlugins = () => {
    setPluginsError('');
    listIntegrationPlugins()
      .then(setPlugins)
      .catch(e => setPluginsError(apiErrorMessage(e, 'The integration service is unavailable')));
  };

  useEffect(() => { load(); loadPlugins(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (adding) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [adding]);

  const remove = async (intg: Integration) => {
    if (!(await confirmAction({
      title: `Disconnect ${intg.name}?`,
      message: `Its devices will be removed from Nexora. Nothing changes in the ${intg.name} app.`,
      confirmLabel: 'Disconnect',
    }))) return;
    setRemoving(intg.id); setListError('');
    try {
      await deleteIntegration(intg.id);
      if (expanded === intg.id) setExpanded(null);
      await load();
    } catch (e) {
      setListError(apiErrorMessage(e, `Could not disconnect ${intg.name}`));
    } finally {
      setRemoving(null);
    }
  };

  // Credentials were accepted, but the first discovery may still have failed
  // (the card then shows the error) or found nothing yet.
  const onConnected = async (res: ConnectResult) => {
    const name = adding?.name ?? 'Integration';
    setAdding(null);
    await load();
    setExpanded(res.id);
    if (res.status === 'error') {
      setNotice({ text: `${name} was added, but its devices couldn't be loaded: ${res.error ?? 'unknown error'}. Try Sync now once it's reachable.`, tone: 'warn' });
    } else if (res.device_count === 0) {
      setNotice({ text: `${name} connected, but no devices were found yet.`, tone: 'warn' });
    } else {
      setNotice({ text: `${name} connected — found ${res.device_count} device${res.device_count === 1 ? '' : 's'}.`, tone: 'ok' });
      setTimeout(() => setNotice(n => (n?.tone === 'ok' ? null : n)), 5000);
    }
  };

  const connectedKinds = new Set(integrations.map(i => i.kind));

  return (
    <div
      style={{
        background: '#151419', width: '100%',
        ...(isWide
          ? { minHeight: '100dvh' }
          : { height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
      }}
    >
      {isWide && <NavBar />}

      <div style={{ flex: 1, overflowY: isWide ? undefined : 'auto' }}>
        <div style={{
          maxWidth: 760,
          margin: '0 auto',
          padding: isWide
            ? '28px 24px 48px'
            : 'calc(26px + env(safe-area-inset-top, 0px)) 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        }}>

          <div style={{ marginBottom: 24 }}>
            <h1 style={{ fontSize: isWide ? 22 : 19, fontWeight: 600, color: '#fff', margin: '0 0 4px' }}>Integrations</h1>
            <p style={{ fontSize: 13, color: '#6a6775', margin: 0 }}>
              Connect smart-home brands you already own. Their devices show up alongside your ESP32s.
            </p>
          </div>

          {notice && (
            <div role="status" style={{
              display: 'flex', alignItems: 'flex-start', gap: 10,
              background: notice.tone === 'ok' ? 'rgba(124,207,154,0.08)' : 'rgba(227,179,65,0.08)',
              border: `1px solid ${notice.tone === 'ok' ? '#1f4630' : '#4a3d1c'}`, borderRadius: 10,
              padding: '10px 14px', fontSize: 13, lineHeight: 1.45,
              color: notice.tone === 'ok' ? '#7ccf9a' : '#e3b341', marginBottom: 16,
            }}>
              <span style={{ flex: 1 }}>{notice.tone === 'ok' ? '✓ ' : ''}{notice.text}</span>
              <button onClick={() => setNotice(null)} aria-label="Dismiss" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, fontSize: 13 }}>✕</button>
            </div>
          )}

          {listError && (
            <div role="alert" style={{ ...errorBox, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ flex: 1 }}>{listError}</span>
              <button onClick={() => { setLoading(true); load(); }} style={ghostBtn}>Retry</button>
            </div>
          )}

          {/* Connected integrations */}
          {loading ? (
            <p style={{ color: '#6a6775', fontSize: 13, margin: '0 0 24px' }}>Loading your integrations…</p>
          ) : integrations.length > 0 && (
            <div style={{ marginBottom: 28 }}>
              <p style={labelStyle}>CONNECTED</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {integrations.map(intg => {
                  const dotColor = intg.status === 'connected' ? '#7ccf9a' : intg.status === 'error' ? '#f08a7a' : '#6a6775';
                  const isOpen = expanded === intg.id;
                  return (
                    <div key={intg.id} style={{
                      background: '#1c1b21', border: `1px solid ${intg.status === 'error' ? '#3a1e1e' : '#2d2c33'}`,
                      borderRadius: 14, padding: '14px 16px',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: accentOf(intg.kind), flexShrink: 0 }} />
                        <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                          <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>{intg.name}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
                            <span style={{ fontSize: 11, color: intg.status === 'error' ? '#f08a7a' : '#6a6775' }}>
                              {intg.status === 'connected' ? 'Connected'
                                : intg.status === 'error' ? 'Not reachable'
                                : 'Connecting…'}
                            </span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
                          <button onClick={() => setExpanded(isOpen ? null : intg.id)} aria-expanded={isOpen} style={ghostBtn}>
                            {isOpen ? 'Hide devices' : 'Devices'}
                          </button>
                          <button
                            onClick={() => remove(intg)}
                            disabled={removing === intg.id}
                            style={{ ...ghostBtn, color: '#f08a7a', borderColor: '#3a1e1e' }}
                          >{removing === intg.id ? 'Disconnecting…' : 'Disconnect'}</button>
                        </div>
                      </div>
                      {intg.status === 'error' && intg.error && (
                        <div style={{ ...errorBox, marginTop: 10, padding: '8px 12px', fontSize: 12.5 }}>{intg.error}</div>
                      )}
                      {isOpen && <DeviceList integration={intg} onSynced={load} />}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inline add form */}
          {adding && (
            <div ref={formRef} style={{
              background: '#1c1b21',
              border: `1px solid ${accentOf(adding.id)}`,
              borderRadius: 14, padding: '18px 20px', marginBottom: 20,
            }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 600, color: '#fff' }}>Connect {adding.name}</div>
                  <div style={{ fontSize: 12, color: '#6a6775', marginTop: 2 }}>{adding.description}</div>
                </div>
                <button onClick={() => setAdding(null)} aria-label="Close" style={{ background: 'none', border: 'none', color: '#6a6775', fontSize: 18, cursor: 'pointer', padding: '0 0 0 12px' }}>✕</button>
              </div>
              <AddForm plugin={adding} onDone={onConnected} onCancel={() => setAdding(null)} />
            </div>
          )}

          {/* Available integrations */}
          {!adding && (
            <>
              <p style={labelStyle}>{integrations.length ? 'ADD ANOTHER' : 'AVAILABLE'}</p>
              {pluginsError && (
                <div role="alert" style={{ ...errorBox, marginBottom: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>Integrations can’t be added right now.</div>
                  <div style={{ color: '#c99891' }}>{pluginsError}</div>
                  <div style={{ color: '#938f9e', fontSize: 12, marginTop: 6 }}>
                    Self-hosting? Make sure the <code>integration_runner</code> service is running.
                  </div>
                  <button onClick={loadPlugins} style={{ ...ghostBtn, marginTop: 10 }}>Try again</button>
                </div>
              )}
              {plugins === null && !pluginsError && (
                <p style={{ color: '#6a6775', fontSize: 13 }}>Loading available integrations…</p>
              )}
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))',
                gap: 10,
              }}>
                {(plugins ?? []).map(plugin => {
                  const available = plugin.available !== false;
                  return (
                    <button
                      key={plugin.id}
                      onClick={() => available && setAdding(plugin)}
                      disabled={!available}
                      title={available ? undefined : plugin.unavailable_reason ?? 'Not available on this server'}
                      style={{
                        display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                        gap: 8, padding: '14px 16px', borderRadius: 12, textAlign: 'left',
                        background: '#1c1b21', border: '1px solid #2d2c33',
                        cursor: available ? 'pointer' : 'not-allowed', fontFamily: 'inherit',
                        opacity: available ? 1 : 0.55,
                        transition: 'border-color 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: accentOf(plugin.id), flexShrink: 0 }} />
                        {connectedKinds.has(plugin.id) && (
                          <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 600, letterSpacing: '0.05em', color: '#7ccf9a' }}>CONNECTED</span>
                        )}
                        {!available && (
                          <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 600, letterSpacing: '0.05em', color: '#938f9e' }}>UNAVAILABLE</span>
                        )}
                      </div>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: '#e6e4ec' }}>{plugin.name}</div>
                        <div style={{ fontSize: 11, color: '#6a6775', marginTop: 3, lineHeight: 1.4 }}>
                          {available ? plugin.description : (plugin.unavailable_reason ?? 'Not available on this server')}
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
