'use client';

import { useEffect, useState } from 'react';
import { Activity, AirVent, Clapperboard, Lightbulb, Moon, Power, Sun, Timer } from 'lucide-react';
import styles from './Landing.module.css';

// A self-contained copy of a room on the Home screen. Nothing here talks to a
// backend: it lets visitors feel the tiles before they sign up.

type DemoState = { lamp: boolean; ceiling: number; acOn: boolean; acTemp: number };

const INITIAL: DemoState = { lamp: true, ceiling: 70, acOn: false, acTemp: 23 };

const SCENES: { key: string; label: string; icon: typeof Sun; state: DemoState }[] = [
  { key: 'morning', label: 'Morning', icon: Sun, state: { lamp: true, ceiling: 100, acOn: false, acTemp: 23 } },
  { key: 'movie', label: 'Movie night', icon: Clapperboard, state: { lamp: false, ceiling: 15, acOn: true, acTemp: 22 } },
  { key: 'off', label: 'All off', icon: Moon, state: { lamp: false, ceiling: 0, acOn: false, acTemp: 23 } },
];

const AC_MIN = 16;
const AC_MAX = 30;
const HISTORY_POINTS = 24;

/** Gentle random walk around 23.4 °C so the sensor tile looks alive. */
function nextReading(prev: number): number {
  const drift = (23.4 - prev) * 0.15 + (Math.random() - 0.5) * 0.18;
  return Math.round((prev + drift) * 100) / 100;
}

function seedHistory(): number[] {
  const out: number[] = [];
  let v = 23.1;
  for (let i = 0; i < HISTORY_POINTS; i++) {
    v = nextReading(v);
    out.push(v);
  }
  return out;
}

function sparkPath(values: number[], w: number, h: number): string {
  const min = Math.min(...values) - 0.05;
  const max = Math.max(...values) + 0.05;
  const step = w / (values.length - 1);
  return values
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(h - ((v - min) / (max - min)) * h).toFixed(1)}`)
    .join(' ');
}

export default function LandingDemo() {
  const [s, setS] = useState<DemoState>(INITIAL);
  const [history, setHistory] = useState<number[]>(() => seedHistory());

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setInterval(() => {
      setHistory(h => [...h.slice(1), nextReading(h[h.length - 1])]);
    }, 2200);
    return () => window.clearInterval(t);
  }, []);

  const set = (patch: Partial<DemoState>) => setS(prev => ({ ...prev, ...patch }));
  const reading = history[history.length - 1];
  const lightsOn = Number(s.lamp) + Number(s.ceiling > 0);

  return (
    <div className={styles.demoFrame}>
      <div className={styles.demo}>
        <div className={styles.demoHead}>
          <h3 className={styles.demoRoom}>Living room</h3>
          <span className={styles.demoStatus}>Online</span>
          <span className={styles.demoLatency}>{lightsOn} {lightsOn === 1 ? 'light' : 'lights'} on · via LAN</span>
        </div>

        <div className={styles.chips} role="group" aria-label="Commands">
          {SCENES.map(({ key, label, icon: Icon, state }) => (
            <button key={key} type="button" className={styles.chip} onClick={() => setS(state)}>
              <Icon size={14} strokeWidth={2} aria-hidden />
              {label}
            </button>
          ))}
        </div>

        <div className={styles.tiles}>
          <button
            type="button"
            aria-pressed={s.lamp}
            className={`${styles.tile} ${s.lamp ? styles.tileLit : ''}`}
            onClick={() => set({ lamp: !s.lamp })}
          >
            <span className={styles.tileIcon}><Lightbulb size={18} strokeWidth={1.9} aria-hidden /></span>
            <span>
              <div className={styles.tileLabel}>Floor lamp</div>
              <div className={styles.tileState}>{s.lamp ? 'On' : 'Off'}</div>
            </span>
          </button>

          <div className={`${styles.tile} ${s.ceiling > 0 ? styles.tileLit : ''}`}>
            <span className={styles.tileIcon}><Lightbulb size={18} strokeWidth={1.9} aria-hidden /></span>
            <span>
              <div className={styles.tileLabel}>Ceiling</div>
              <div className={styles.tileState}>{s.ceiling > 0 ? `${s.ceiling}%` : 'Off'}</div>
              <div className={styles.dimTrack}>
                <span className={styles.dimFill} style={{ width: `${s.ceiling}%` }} />
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={s.ceiling}
                  aria-label="Ceiling brightness"
                  className={styles.dimInput}
                  onChange={e => set({ ceiling: Number(e.target.value) })}
                />
              </div>
            </span>
          </div>

          <div className={styles.tile}>
            <span className={styles.tileIcon}><Activity size={18} strokeWidth={1.9} aria-hidden /></span>
            <span className={styles.tileValue} aria-live="off">{reading.toFixed(1)}<small>°</small></span>
            <span>
              <div className={styles.tileLabel}>Temperature</div>
              <svg className={styles.spark} viewBox="0 0 200 34" preserveAspectRatio="none" aria-hidden>
                <path d={sparkPath(history, 200, 30)} fill="none" stroke="#d6d3de" strokeWidth="1.6" vectorEffect="non-scaling-stroke" transform="translate(0 2)" />
              </svg>
            </span>
          </div>

          <div className={`${styles.tile} ${s.acOn ? styles.tileLit : ''}`}>
            <span className={styles.tileIcon}><AirVent size={18} strokeWidth={1.9} aria-hidden /></span>
            {s.acOn && <span className={styles.tileValue}>{s.acTemp}<small>°</small></span>}
            <span>
              <div className={styles.tileLabel}>Air conditioner</div>
              <div className={styles.tileState}>{s.acOn ? 'Cool · Auto fan' : 'Off'}</div>
              <div className={styles.acRow}>
                <button type="button" className={styles.acBtn} aria-label="Lower temperature" disabled={!s.acOn}
                  onClick={() => set({ acTemp: Math.max(AC_MIN, s.acTemp - 1) })}>−</button>
                <button type="button" className={styles.acBtn} aria-label="Raise temperature" disabled={!s.acOn}
                  onClick={() => set({ acTemp: Math.min(AC_MAX, s.acTemp + 1) })}>+</button>
                <button type="button" className={`${styles.acBtn} ${styles.acPower}`} aria-pressed={s.acOn}
                  aria-label={s.acOn ? 'Turn air conditioner off' : 'Turn air conditioner on'}
                  onClick={() => set({ acOn: !s.acOn })}>
                  <Power size={14} strokeWidth={2.2} aria-hidden style={{ display: 'block', margin: '0 auto' }} />
                </button>
              </div>
            </span>
          </div>
        </div>

        <div className={styles.demoAuto}>
          <Timer size={15} strokeWidth={2} aria-hidden />
          <span>Next: <b>Bedtime</b> at 23:30 turns everything off</span>
        </div>

        <p className={styles.demoCaption}>Go ahead, tap it. These are the same tiles you get at home.</p>
      </div>
    </div>
  );
}
