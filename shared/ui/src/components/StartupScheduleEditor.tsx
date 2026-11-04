'use client';
import { useState } from 'react';
import {
  StartupRule, StartupSchedule,
  defaultStartupValue, emptySchedule, posixTimezone, validateRule,
} from '@/lib/startup';

/**
 * Editor for a component's baked-in startup states.
 *
 * These are not automations: they never run on a schedule, and nothing here
 * reaches the device at runtime. They are saved on the device (as settings, or
 * compiled into an older sketch) and read
 * once, at boot, before the device has a network — so the wording throughout
 * says "when it powers on", because that is the only moment they apply.
 */
export default function StartupScheduleEditor({
  type,
  value,
  onChange,
}: {
  type: string;
  value: StartupSchedule | null;
  onChange: (next: StartupSchedule | null) => void;
}) {
  const [showTz, setShowTz] = useState(false);

  const patch = (fields: Partial<StartupSchedule>) =>
    onChange({ ...(value ?? emptySchedule()), ...fields });

  const setRule = (i: number, fields: Partial<StartupRule>) => {
    const rules = (value?.rules ?? []).map((r, n) => (n === i ? { ...r, ...fields } : r));
    patch({ rules });
  };

  const addRule = () => {
    const rules = [...(value?.rules ?? []), { from: '18:00', to: '23:00', value: defaultStartupValue(type) }];
    patch({ rules });
  };

  const removeRule = (i: number) => {
    const rules = (value?.rules ?? []).filter((_, n) => n !== i);
    // Dropping the last rule with no fallback set clears the schedule entirely,
    // which is what removes the managed region from the sketch.
    if (rules.length === 0 && !value?.fallback) onChange(null);
    else patch({ rules });
  };

  if (!value) {
    return (
      <div style={sectionStyle}>
        <label style={labelStyle}>WHEN IT POWERS ON</label>
        <p style={helpStyle}>
          Saved on the device, so this still works after a power cut with the
          network down.
        </p>
        <button type="button" onClick={() => onChange({ ...emptySchedule(), rules: [
          { from: '18:00', to: '23:00', value: defaultStartupValue(type) },
        ] })} style={addBtnStyle}>
          + Set a startup state
        </button>
      </div>
    );
  }

  return (
    <div style={sectionStyle}>
      <label style={labelStyle}>WHEN IT POWERS ON</label>
      <p style={helpStyle}>
        Checked when the power comes back, in order — the first window that
        contains the current time wins. Saved on the device, so it works
        with the network down. A restart that keeps the power on, like a
        firmware update, leaves the output as it was.
      </p>

      {value.rules.map((rule, i) => {
        const error = validateRule(rule, type);
        return (
          // Two rows, not one: the edit modal is 344px wide and a single row of
          // two time fields plus a state control does not fit inside it.
          <div key={i} style={ruleCardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="time"
                value={rule.from}
                onChange={e => setRule(i, { from: e.target.value })}
                style={{ ...fieldStyle, flex: 1, minWidth: 0, marginBottom: 0 }}
                aria-label="From"
              />
              <span style={dashStyle}>to</span>
              <input
                type="time"
                value={rule.to}
                onChange={e => setRule(i, { to: e.target.value })}
                style={{ ...fieldStyle, flex: 1, minWidth: 0, marginBottom: 0 }}
                aria-label="To"
              />
              <button
                type="button"
                onClick={() => removeRule(i)}
                aria-label="Remove window"
                style={removeBtnStyle}
              >
                ✕
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <span style={dashStyle}>→</span>
              <ValueInput type={type} value={rule.value} onChange={v => setRule(i, { value: v })} />
            </div>
            {error && <div style={errorStyle}>{error}</div>}
          </div>
        );
      })}

      <button type="button" onClick={addRule} style={{ ...addBtnStyle, marginBottom: 14 }}>
        + Add window
      </button>

      <label style={labelStyle}>OTHERWISE</label>
      <p style={helpStyle}>
        {value.fallback
          ? 'Used outside every window above, and on a first-ever boot when the device has never known the time.'
          : 'Nothing set — outside those windows the output stays off, as it is on any cold boot.'}
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 14 }}>
        {value.fallback ? (
          <>
            <ValueInput type={type} value={value.fallback} onChange={v => patch({ fallback: v })} />
            <button
              type="button"
              onClick={() => (value.rules.length === 0 ? onChange(null) : patch({ fallback: '' }))}
              style={removeBtnStyle}
              aria-label="Clear"
            >
              ✕
            </button>
          </>
        ) : (
          <button type="button" onClick={() => patch({ fallback: defaultStartupValue(type) })} style={addBtnStyle}>
            + Set a default state
          </button>
        )}
      </div>

      <div style={{ fontSize: 12, color: '#6f7681' }}>
        Times are {showTz ? 'in' : ''}{' '}
        {showTz ? (
          <input
            value={value.tz}
            onChange={e => patch({ tz: e.target.value })}
            style={{ ...fieldStyle, marginBottom: 0, marginTop: 6, fontFamily: 'monospace', fontSize: 12 }}
            spellCheck={false}
          />
        ) : (
          <>
            local time.{' '}
            <button
              type="button"
              onClick={() => { setShowTz(true); if (!value.tz) patch({ tz: posixTimezone() }); }}
              style={linkBtnStyle}
            >
              Change timezone
            </button>
          </>
        )}
        {showTz && (
          <p style={{ ...helpStyle, marginTop: 6 }}>
            A POSIX TZ string, not a zone name — the device has no timezone
            database, so the daylight-saving rules have to be written out. Taken
            from this browser by default.
          </p>
        )}
      </div>
    </div>
  );
}

/** The state control for one rule, shaped by what the component actually is. */
function ValueInput({
  type,
  value,
  onChange,
}: {
  type: string;
  value: string;
  onChange: (v: string) => void;
}) {
  if (type === 'toggle') {
    return (
      <div style={{ display: 'flex', gap: 4 }}>
        {['ON', 'OFF'].map(v => (
          <button
            key={v}
            type="button"
            onClick={() => onChange(v)}
            style={{
              padding: '8px 12px', borderRadius: 8, fontSize: 12, fontWeight: 600,
              cursor: 'pointer', fontFamily: 'inherit',
              border: value === v ? '1px solid #b197fc' : '1px solid #2d2c33',
              background: value === v ? 'rgba(177,151,252,0.13)' : '#25242b',
              color: value === v ? '#f4f2f8' : '#c4c1cc',
            }}
          >
            {v}
          </button>
        ))}
      </div>
    );
  }

  if (type === 'rgb') {
    return (
      <input
        type="color"
        value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff'}
        onChange={e => onChange(e.target.value)}
        style={{ width: 44, height: 36, padding: 2, borderRadius: 8, border: '1px solid #2d2c33', background: '#25242b', cursor: 'pointer' }}
        aria-label="Colour"
      />
    );
  }

  // dimmer — brightness percent
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      <input
        value={value}
        onChange={e => onChange(e.target.value.replace(/[^0-9]/g, ''))}
        style={{ ...fieldStyle, width: 62, marginBottom: 0 }}
        aria-label="Brightness"
      />
      <span style={{ fontSize: 12, color: '#6f7681' }}>%</span>
    </div>
  );
}

// Everything here lives inside a 344px modal, so the section and every control
// in it has to stay inside its parent rather than widening the dialog.
const sectionStyle: React.CSSProperties = {
  marginBottom: 16, paddingTop: 14, borderTop: '1px solid #262a33',
  maxWidth: '100%', minWidth: 0,
};
const ruleCardStyle: React.CSSProperties = {
  marginBottom: 8, padding: 10, borderRadius: 10,
  border: '1px solid #262a33', background: '#171a21',
};
const labelStyle: React.CSSProperties = {
  fontSize: 12, fontWeight: 600, letterSpacing: '0.04em', color: '#938f9e',
  margin: '0 0 6px', display: 'block',
};
const helpStyle: React.CSSProperties = {
  fontSize: 12, color: '#6f7681', margin: '0 0 10px', lineHeight: 1.5,
};
const fieldStyle: React.CSSProperties = {
  // border-box or the padding and 2px border push a width:100% field past its
  // parent — which is what made the whole dialog scroll sideways.
  width: '100%', boxSizing: 'border-box',
  padding: '9px 11px', borderRadius: 10, border: '1px solid #2d2c33',
  background: '#25242b', color: '#e6e4ec', fontSize: 13, fontFamily: 'inherit',
  marginBottom: 16, outline: 'none',
};
const dashStyle: React.CSSProperties = { fontSize: 12, color: '#6f7681', flexShrink: 0 };
const addBtnStyle: React.CSSProperties = {
  background: '#25242b', border: '1px solid #2d2c33', color: '#c4c1cc',
  borderRadius: 10, padding: '8px 14px', fontSize: 12, fontWeight: 600,
  cursor: 'pointer', fontFamily: 'inherit',
};
const removeBtnStyle: React.CSSProperties = {
  background: 'transparent', border: 'none', color: '#938f9e', fontSize: 14,
  cursor: 'pointer', fontFamily: 'inherit', padding: '4px 6px', marginLeft: 'auto',
};
const linkBtnStyle: React.CSSProperties = {
  background: 'none', border: 'none', color: '#b197fc', fontSize: 12,
  cursor: 'pointer', fontFamily: 'inherit', padding: 0, textDecoration: 'underline',
};
const errorStyle: React.CSSProperties = {
  fontSize: 11, color: '#f08a7a', marginTop: 4, marginLeft: 2,
};
