'use client';

// Self-contained firmware-source editing panel.
//
// Layout: the editor is the main panel and every control lives in a collapsible
// rail on the right, so the code gets the full width when you don't need them.
// The room page fills two slots: `railTop` (firmware status + Build & Update)
// and `belowEditor` (build/device logs, which need the full width).
//
// This is deliberately isolated from the room page's high-frequency re-renders
// (MQTT ticks, status polls): those would otherwise reset the controlled
// CodeMirror document mid-keystroke and make the editor feel un-editable. All
// sketch state lives here and its props (deviceId/boards/readOnly) only change
// on real user actions, so typing is stable.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import {
  BoardInfo, getSketch, saveSketch, mergeSketchPreview, setSketchSettings,
} from '@/lib/api';

const SketchEditor = dynamic(() => import('@/components/SketchEditor'), { ssr: false });

const RAIL_WIDTH = 232;

// Full-width rail button.
function railBtn(active: boolean, activeColor = '#5ed0c5'): CSSProperties {
  return {
    background: active ? '#1c2e2b' : '#1b1e26',
    border: `2px solid ${active ? activeColor : '#2c313c'}`,
    color: active ? activeColor : '#9aa1ad',
    borderRadius: 10, padding: '9px 12px', fontSize: 12.5, fontWeight: 700,
    cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
    width: '100%', textAlign: 'left',
  };
}

const divider: CSSProperties = { height: 1, background: '#21242c', margin: '2px 0' };

export interface SketchPanelProps {
  deviceId: string;
  boards: BoardInfo[];
  /** Lock the editor (e.g. while a build/OTA is running). */
  readOnly?: boolean;
  isWide?: boolean;
  /** The room page sets this to a fn that saves the current buffer, so Build
   *  can persist edits before compiling. */
  saveRef?: { current: null | (() => Promise<void>) };
  /** Device-log panel toggle, hosted by the room page but driven from this
   *  rail so all the code-tab controls sit together. */
  showDebug?: boolean;
  onToggleDebug?: () => void;
  /** Rendered at the top of the rail (firmware status + Build & Update). */
  railTop?: ReactNode;
  /** Rendered under the editor, full width (build errors, device logs). */
  belowEditor?: ReactNode;
}

export default function SketchPanel({
  deviceId, boards, readOnly, isWide, saveRef, showDebug, onToggleDebug, railTop, belowEditor,
}: SketchPanelProps) {
  const [source, setSource] = useState('');
  const [saved, setSaved] = useState('');
  const [board, setBoard] = useState('');
  const [mode, setMode] = useState<'managed' | 'custom'>('managed');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncAvailable, setSyncAvailable] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [vim, setVim] = useState(false);
  const [railOpen, setRailOpen] = useState(true);

  const dirty = source !== saved;

  useEffect(() => { setVim(localStorage.getItem('nexora.vim') === '1'); }, []);
  const toggleVim = () => setVim(v => { localStorage.setItem('nexora.vim', v ? '0' : '1'); return !v; });

  // Rail starts open on desktop, closed on narrow screens; the user's choice sticks.
  useEffect(() => {
    const stored = localStorage.getItem('nexora.sketchRail');
    setRailOpen(stored === null ? !!isWide : stored === '1');
  }, [isWide]);
  const toggleRail = () => setRailOpen(o => {
    localStorage.setItem('nexora.sketchRail', o ? '0' : '1');
    return !o;
  });

  // Load this device's source.
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setErr(null);
    getSketch(deviceId)
      .then(s => {
        if (cancelled) return;
        setSource(s.source); setSaved(s.source);
        setBoard(s.board); setMode(s.mode);
        if (s.mode === 'managed') {
          mergeSketchPreview(deviceId)
            .then(r => { if (!cancelled) setSyncAvailable(r.changed); })
            .catch(() => {});
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const st = (e as { response?: { status?: number } }).response?.status;
        setErr(st === 404
          ? 'This backend has no /sketch endpoint yet — rebuild & restart the backend.'
          : `Failed to load firmware source${st ? ` (HTTP ${st})` : ''}.`);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [deviceId]);

  const doSave = async () => {
    if (!dirty || saving) return;
    setSaving(true); setErr(null);
    try {
      await saveSketch(deviceId, source);
      setSaved(source);
    } catch (e) {
      const msg = (e as { response?: { data?: { error?: string } } }).response?.data?.error;
      setErr(msg || 'Save failed');
    } finally { setSaving(false); }
  };

  // Expose the save fn to the parent (for save-before-build).
  const saveLatest = useRef(doSave);
  saveLatest.current = doSave;
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = () => saveLatest.current();
    return () => { if (saveRef) saveRef.current = null; };
  }, [saveRef]);

  const doSync = async () => {
    if (syncing) return;
    setSyncing(true); setErr(null);
    try {
      const { source: merged } = await mergeSketchPreview(deviceId);
      setSource(merged);
      setSyncAvailable(false);
    } catch {
      setErr('Sync failed');
    } finally { setSyncing(false); }
  };

  const changeBoard = (b: string) => {
    setBoard(b);
    setSketchSettings(deviceId, { board: b }).catch(() => {});
  };

  const doCopy = () => {
    navigator.clipboard.writeText(source).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  const chevron: CSSProperties = {
    background: '#1b1e26', border: '2px solid #2c313c', color: '#9aa1ad',
    borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 800,
    fontSize: 13, padding: '8px 10px', lineHeight: 1, flexShrink: 0,
  };

  return (
    <div>
      {err && <div style={{ marginBottom: 10, color: '#ef7a6e', fontSize: 12.5, fontWeight: 600 }}>{err}</div>}

      {syncAvailable && mode === 'managed' && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10, padding: '10px 14px', borderRadius: 10, background: 'rgba(167,139,250,0.10)', border: '2px solid #3a3358' }}>
          <span style={{ fontSize: 12.5, color: '#cdc4f0' }}>Components changed since this file was last synced. Sync inserts the new code without touching your edits.</span>
          <button onClick={doSync} disabled={syncing} style={{ background: '#a78bfa', color: '#16181f', border: 'none', borderRadius: 9, padding: '7px 14px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>{syncing ? 'Syncing…' : 'Sync now'}</button>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        {/* ── Main panel: the editor ─────────────────────────────────────── */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#6f7787', fontSize: 13, border: '2px solid #21242c', borderRadius: 12 }}>Loading source…</div>
          ) : (
            <div style={{ border: '2px solid #21242c', borderRadius: 12, overflow: 'hidden' }}>
              <SketchEditor
                value={source}
                onChange={setSource}
                vimMode={vim}
                readOnly={readOnly}
                height={isWide ? '64vh' : '52vh'}
              />
            </div>
          )}
          {belowEditor}
          <div style={{ marginTop: 8, fontSize: 11.5, color: '#5f6675' }}>
            {mode === 'managed'
              ? 'Tinted lines are auto-generated. Edit anything — adding a component inserts its code without touching your edits.'
              : 'Custom mode: you own the whole file. Adding components no longer inserts code automatically.'}
          </div>
        </div>

        {/* ── Collapsible action rail ────────────────────────────────────── */}
        {railOpen ? (
          <aside style={{ width: RAIL_WIDTH, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 12, border: '2px solid #21242c', background: '#131720' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: '#c6cad4', fontWeight: 700 }}>Actions</span>
              <button onClick={toggleRail} style={chevron} title="Collapse panel" aria-label="Collapse panel">›</button>
            </div>

            {railTop && (
              <>
                {railTop}
                <div style={divider} />
              </>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{
                fontSize: 10, fontWeight: 800, letterSpacing: 0.3, textTransform: 'uppercase',
                padding: '3px 7px', borderRadius: 6,
                background: mode === 'custom' ? 'rgba(251,191,36,0.14)' : 'rgba(94,208,197,0.13)',
                color: mode === 'custom' ? '#fbbf24' : '#5ed0c5',
              }}>{mode}</span>
              {dirty && <span style={{ fontSize: 11, color: '#fbbf24', fontWeight: 700 }}>● unsaved</span>}
            </div>

            <button
              onClick={doSave}
              disabled={!dirty || saving}
              style={{
                background: dirty && !saving ? '#a78bfa' : '#2a2e38',
                color: dirty && !saving ? '#16181f' : '#6f7787',
                border: 'none', borderRadius: 10, padding: '10px 12px', fontSize: 13, fontWeight: 800,
                cursor: dirty && !saving ? 'pointer' : 'not-allowed', fontFamily: 'inherit', width: '100%',
              }}
            >{saving ? 'Saving…' : 'Save'}</button>

            {mode === 'managed' && (
              <button onClick={doSync} disabled={syncing} style={railBtn(false)}>
                {syncing ? 'Syncing…' : 'Sync components'}
              </button>
            )}

            <button onClick={doCopy} style={railBtn(copied)}>{copied ? 'Copied' : 'Copy'}</button>

            {boards.length > 0 && (
              <label style={{ display: 'block', marginTop: 2 }}>
                <span style={{ display: 'block', fontSize: 10.5, color: '#6f7787', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 4 }}>Board</span>
                <select
                  value={board}
                  onChange={e => changeBoard(e.target.value)}
                  style={{ width: '100%', background: '#1b1e26', border: '2px solid #2c313c', color: '#c6cad4', borderRadius: 10, padding: '8px 10px', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer' }}
                >
                  {boards.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </label>
            )}

            <div style={divider} />

            <button onClick={toggleVim} style={railBtn(vim, '#a78bfa')}>Vim {vim ? 'on' : 'off'}</button>
            {onToggleDebug && (
              <button onClick={onToggleDebug} style={railBtn(!!showDebug)}>Debug</button>
            )}
          </aside>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button onClick={toggleRail} style={chevron} title="Show panel actions" aria-label="Show panel actions">‹</button>
            {dirty && <span title="Unsaved changes" style={{ fontSize: 14, color: '#fbbf24', lineHeight: 1 }}>●</span>}
          </div>
        )}
      </div>
    </div>
  );
}
