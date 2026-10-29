'use client';

// CodeMirror-based firmware source editor.
//
// The whole file is editable — including the auto-generated component code inside
// `// >>> nexora:managed id=…` / `// <<< …` regions (matching
// backend/src/ota/regions.rs). Those regions are only *tinted* so you can see
// which lines the "Sync components" action manages; you can still edit them.
// Optional vim keybindings.

import { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { cpp } from '@codemirror/lang-cpp';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorState, StateField, RangeSetBuilder } from '@codemirror/state';
import { EditorView, Decoration, type DecorationSet } from '@codemirror/view';
import { vim } from '@replit/codemirror-vim';

const OPEN_PREFIX = '// >>> nexora:managed id=';
const CLOSE_PREFIX = '// <<< nexora:managed id=';

type Range = { from: number; to: number };

/** Character ranges (open line start → close line end) of every managed region. */
function managedRanges(state: EditorState): Range[] {
  const ranges: Range[] = [];
  let openFrom: number | null = null;
  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i);
    const text = line.text.trimStart();
    if (openFrom === null && text.startsWith(OPEN_PREFIX)) {
      openFrom = line.from;
    } else if (openFrom !== null && text.startsWith(CLOSE_PREFIX)) {
      ranges.push({ from: openFrom, to: line.to });
      openFrom = null;
    }
  }
  return ranges;
}

// Tint managed lines so it's clear which lines "Sync components" maintains — but
// they remain fully editable.
const managedLine = Decoration.line({ attributes: { class: 'cm-managed-line' } });
const managedDecorations = StateField.define<DecorationSet>({
  create: (state) => buildDecorations(state),
  update: (deco, tr) => (tr.docChanged ? buildDecorations(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f),
});
function buildDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const r of managedRanges(state)) {
    let pos = r.from;
    while (pos <= r.to) {
      const line = state.doc.lineAt(pos);
      builder.add(line.from, line.from, managedLine);
      if (line.to + 1 > r.to) break;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const managedTheme = EditorView.theme({
  '&': { fontSize: '13px', backgroundColor: '#0b0c10' },
  '.cm-scroller': {
    fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace",
    lineHeight: '1.55',
  },
  '.cm-gutters': { backgroundColor: '#0b0c10', borderRight: '1px solid #27262d' },
  '.cm-managed-line': { backgroundColor: 'rgba(94,208,197,0.06)' },
  '&.cm-focused': { outline: 'none' },
});

export interface SketchEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Enable vim keybindings. */
  vimMode?: boolean;
  /** Make the whole editor read-only (e.g. while saving/building). */
  readOnly?: boolean;
  height?: string;
  /** Bigger text for phones. */
  fontSize?: number;
  /** Receives the CodeMirror view, e.g. for an on-screen key row. */
  onView?: (view: EditorView) => void;
}

export default function SketchEditor({
  value,
  onChange,
  vimMode = false,
  readOnly = false,
  height = '64vh',
  fontSize = 13,
  onView,
}: SketchEditorProps) {
  const extensions = useMemo(() => {
    // vim() must come first so its keymap wins.
    const base = vimMode ? [vim(), cpp()] : [cpp()];
    return [
      ...base, managedDecorations, managedTheme, EditorView.lineWrapping,
      EditorView.theme({ '&': { fontSize: `${fontSize}px` } }),
    ];
  }, [vimMode, fontSize]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme={oneDark}
      height={height}
      extensions={extensions}
      editable={!readOnly}
      onCreateEditor={view => onView?.(view)}
      basicSetup={{
        lineNumbers: true,
        highlightActiveLine: !readOnly,
        foldGutter: false,
        autocompletion: false,
      }}
    />
  );
}
