'use client';

// Self-contained firmware-source editing panel.
//
// Layout: the editor is the main panel and every control lives in a collapsible
// rail on the right, so the code gets the full width when you don't need them.
// The device page fills two slots: `railTop` (firmware status + Build & Update)
// and `belowEditor` (build/device logs, which need the full width).
//
// On phones the rail would eat half the screen, so the layout changes: firmware
// status + Build on top, a Code | Log switch with Save and a "More" sheet for
// the rest, the editor sized to the screen, and a key row for the symbols a
// phone keyboard hides (plus Tab, undo and redo).
//
// This is deliberately isolated from the device page's high-frequency re-renders
// (MQTT ticks, status polls): those would otherwise reset the controlled
// CodeMirror document mid-keystroke and make the editor feel un-editable. All
// sketch state lives here and its props (deviceId/boards/readOnly) only change
// on real user actions, so typing is stable.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import type { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { MoreHorizontal, Redo2, Undo2 } from 'lucide-react';
import { Sheet } from './AutomationUI';
import {
  BoardInfo, getSketch, saveSketch, mergeSketchPreview, setSketchSettings,
} from '@/lib/api';

const SketchEditor = dynamic(() => import('./SketchEditor'), { ssr: false });

const RAIL_WIDTH = 232;

// Full-width rail button.
function railBtn(active: boolean, activeColor = '#5ed0c5'): CSSProperties {
  return {
    background: active ? '#1c2e2b' : '#25242b',
    border: `1px solid ${active ? activeColor : '#2d2c33'}`,
    color: active ? activeColor : '#938f9e',
    borderRadius: 10, padding: '9px 12px', fontSize: 12.5, fontWeight: 600,
    cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
    width: '100%', textAlign: 'left',
  };
}

const divider: CSSProperties = { height: 1, background: '#27262d', margin: '2px 0' };

// What a phone keyboard buries on its second and third pages.
const KEYS = ['{', '}', '(', ')', ';', '=', '<', '>', '[', ']', '"', "'", '/', '&', '|', '!', '+', '-', '*', '#', ':', ',', '.', '_'];

/** On-screen key row for the editor on phones. Keeps the editor's focus. */
function KeyRow({ view }: { view: EditorView | null }) {
  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault();
  const insert = (text: string) => {
    if (!view) return;
    view.dispatch(view.state.replaceSelection(text));
    view.focus();
  };
  const key: CSSProperties = {
    minWidth: 38, height: 38, flexShrink: 0, borderRadius: 9, border: '1px solid #2d2c33',
    background: '#25242b', color: '#e6e4ec', fontSize: 15, fontWeight: 600,
    fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace", cursor: 'pointer', padding: '0 8px',
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  };
  return (
    <div style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: '8px 2px 2px', scrollbarWidth: 'none' }}>
      <button type="button" aria-label="Undo" onPointerDown={keep} onMouseDown={keep} onClick={() => view && undo(view)} style={key}><Undo2 size={16} aria-hidden /></button>
      <button type="button" aria-label="Redo" onPointerDown={keep} onMouseDown={keep} onClick={() => view && redo(view)} style={key}><Redo2 size={16} aria-hidden /></button>
      <button type="button" aria-label="Indent" onPointerDown={keep} onMouseDown={keep} onClick={() => insert('  ')} style={{ ...key, fontSize: 12 }}>Tab</button>
      {KEYS.map(k => (
        <button key={k} type="button" onPointerDown={keep} onMouseDown={keep} onClick={() => insert(k)} style={key}>{k}</button>
      ))}
    </div>
  );
}

export interface SketchPanelProps {
  deviceId: string;
  boards: BoardInfo[];
  /** Lock the editor (e.g. while a build/OTA is running). */
  readOnly?: boolean;
  isWide?: boolean;
  /** The device page sets this to a fn that saves the current buffer, so Build
   *  can persist edits before compiling. */
  saveRef?: { current: null | (() => Promise<void>) };
  /** Device-log panel toggle, hosted by the device page but driven from this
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
  // Parts whose code the user edited by hand, so the last sync left them alone.
  const [kept, setKept] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [vim, setVim] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const [view, setView] = useState<EditorView | null>(null);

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
      const { source: merged, kept: left } = await mergeSketchPreview(deviceId);
      setSource(merged);
      setSyncAvailable(false);
      // Region ids look like "cs:relay": show the part's key.
      setKept((left ?? []).map(id => id.slice(id.indexOf(':') + 1)));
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
    background: '#25242b', border: '1px solid #2d2c33', color: '#938f9e',
    borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
    fontSize: 13, padding: '8px 10px', lineHeight: 1, flexShrink: 0,
  };

  const errLine = err && <div style={{ marginBottom: 10, color: '#f08a7a', fontSize: 12.5, fontWeight: 600 }}>{err}</div>;
  const keptLine = kept.length > 0 && (
    <div style={{ marginBottom: 10, color: '#fbbf24', fontSize: 12.5 }}>
      Kept your hand edits to {kept.join(', ')}: changes made to {kept.length === 1 ? 'that part' : 'those parts'} in the component editor aren’t in this file. To follow the component again, delete {kept.length === 1 ? 'its' : 'their'} managed block and sync.
    </div>
  );
  const syncBanner = syncAvailable && mode === 'managed' && (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10, padding: '10px 14px', borderRadius: 10, background: 'rgba(177,151,252,0.10)', border: '1px solid #3a3358' }}>
      <span style={{ fontSize: 12.5, color: '#cdc4f0' }}>Components changed since this file was last synced. Sync inserts the new code without touching your edits.</span>
      <button onClick={doSync} disabled={syncing} style={{ background: '#b197fc', color: '#16141c', border: 'none', borderRadius: 9, padding: '7px 14px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>{syncing ? 'Syncing…' : 'Sync now'}</button>
    </div>
  );
  const modeChip = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={{
        fontSize: 10, fontWeight: 600, letterSpacing: 0.3, textTransform: 'uppercase',
        padding: '3px 7px', borderRadius: 6,
        background: mode === 'custom' ? 'rgba(251,191,36,0.14)' : 'rgba(94,208,197,0.13)',
        color: mode === 'custom' ? '#fbbf24' : '#5ed0c5',
      }}>{mode}</span>
      {dirty && <span style={{ fontSize: 11, color: '#fbbf24', fontWeight: 600 }}>● unsaved</span>}
    </div>
  );
  const boardPicker = boards.length > 0 && (
    <label style={{ display: 'block', marginTop: 2 }}>
      <span style={{ display: 'block', fontSize: 10.5, color: '#6a6775', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 4 }}>Board</span>
      <select
        value={board}
        onChange={e => changeBoard(e.target.value)}
        style={{ width: '100%', background: '#25242b', border: '1px solid #2d2c33', color: '#c4c1cc', borderRadius: 10, padding: '8px 10px', fontSize: isWide ? 12.5 : 15, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer' }}
      >
        {boards.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
      </select>
    </label>
  );

  if (!isWide) {
    const seg = (active: boolean): CSSProperties => ({
      padding: '8px 16px', borderRadius: 9, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
      fontSize: 13.5, fontWeight: 600, background: active ? '#2d2c33' : 'transparent', color: active ? '#fff' : '#938f9e',
    });
    const big: CSSProperties = { ...railBtn(false), padding: '13px 14px', fontSize: 14.5 };
    return (
      <div>
        {errLine}{keptLine}
        {syncBanner}
        {railTop && (
          <div style={{ padding: 12, borderRadius: 12, border: '1px solid #27262d', background: '#131720', marginBottom: 10 }}>{railTop}</div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          {onToggleDebug && (
            <div role="tablist" style={{ display: 'flex', padding: 3, borderRadius: 12, background: '#25242b', border: '1px solid #2d2c33' }}>
              <button role="tab" aria-selected={!showDebug} onClick={() => showDebug && onToggleDebug()} style={seg(!showDebug)}>Code</button>
              <button role="tab" aria-selected={!!showDebug} onClick={() => !showDebug && onToggleDebug()} style={seg(!!showDebug)}>Log</button>
            </div>
          )}
          <div style={{ flex: 1 }} />
          <button
            onClick={doSave}
            disabled={!dirty || saving}
            style={{
              background: dirty && !saving ? '#b197fc' : '#2a2e38', color: dirty && !saving ? '#16141c' : '#6a6775',
              border: 'none', borderRadius: 10, padding: '10px 16px', fontSize: 13.5, fontWeight: 600,
              cursor: dirty && !saving ? 'pointer' : 'default', fontFamily: 'inherit',
            }}
          >{saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}</button>
          <button onClick={() => setMoreOpen(true)} aria-label="More editor actions" style={{ ...chevron, padding: '8px 9px', display: 'inline-flex' }}>
            <MoreHorizontal size={18} aria-hidden />
          </button>
        </div>

        {!showDebug && (loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#6a6775', fontSize: 13, border: '1px solid #27262d', borderRadius: 12 }}>Loading source…</div>
        ) : (
          <>
            <div style={{ border: '1px solid #27262d', borderRadius: 12, overflow: 'hidden' }}>
              <SketchEditor
                value={source}
                onChange={setSource}
                vimMode={vim}
                readOnly={readOnly}
                fontSize={14}
                height="max(240px, calc(100dvh - 430px))"
                onView={setView}
              />
            </div>
            {!readOnly && <KeyRow view={view} />}
          </>
        ))}
        {belowEditor}

        <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Editor" maxWidth={420}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {modeChip}
            {mode === 'managed' && (
              <button onClick={() => { doSync(); setMoreOpen(false); }} disabled={syncing} style={big}>
                {syncing ? 'Syncing…' : 'Sync components'}
              </button>
            )}
            <button onClick={doCopy} style={{ ...big, ...(copied ? railBtn(true) : {}), padding: '13px 14px', fontSize: 14.5 }}>{copied ? 'Copied' : 'Copy the whole file'}</button>
            {boardPicker}
            <button onClick={toggleVim} style={{ ...railBtn(vim, '#b197fc'), padding: '13px 14px', fontSize: 14.5 }}>Vim keys {vim ? 'on' : 'off'}</button>
            <div style={{ fontSize: 12, color: '#6a6775', lineHeight: 1.5 }}>
              {mode === 'managed'
                ? 'Tinted lines are auto-generated. Edit anything — adding a component inserts its code without touching your edits.'
                : 'Custom mode: you own the whole file. Adding components no longer inserts code automatically.'}
            </div>
          </div>
        </Sheet>
      </div>
    );
  }

  return (
    <div>
      {errLine}{keptLine}

      {syncBanner}

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        {/* ── Main panel: the editor ─────────────────────────────────────── */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#6a6775', fontSize: 13, border: '1px solid #27262d', borderRadius: 12 }}>Loading source…</div>
          ) : (
            <div style={{ border: '1px solid #27262d', borderRadius: 12, overflow: 'hidden' }}>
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
          <aside style={{ width: RAIL_WIDTH, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 12, border: '1px solid #27262d', background: '#131720' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: '#c4c1cc', fontWeight: 600 }}>Actions</span>
              <button onClick={toggleRail} style={chevron} title="Collapse panel" aria-label="Collapse panel">›</button>
            </div>

            {railTop && (
              <>
                {railTop}
                <div style={divider} />
              </>
            )}

            {modeChip}

            <button
              onClick={doSave}
              disabled={!dirty || saving}
              style={{
                background: dirty && !saving ? '#b197fc' : '#2a2e38',
                color: dirty && !saving ? '#16141c' : '#6a6775',
                border: 'none', borderRadius: 10, padding: '10px 12px', fontSize: 13, fontWeight: 600,
                cursor: dirty && !saving ? 'pointer' : 'not-allowed', fontFamily: 'inherit', width: '100%',
              }}
            >{saving ? 'Saving…' : 'Save'}</button>

            {mode === 'managed' && (
              <button onClick={doSync} disabled={syncing} style={railBtn(false)}>
                {syncing ? 'Syncing…' : 'Sync components'}
              </button>
            )}

            <button onClick={doCopy} style={railBtn(copied)}>{copied ? 'Copied' : 'Copy'}</button>

            {boardPicker}

            <div style={divider} />

            <button onClick={toggleVim} style={railBtn(vim, '#b197fc')}>Vim {vim ? 'on' : 'off'}</button>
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
