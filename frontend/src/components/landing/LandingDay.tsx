'use client';

import { useEffect, useRef, useState } from 'react';
import { AirVent, Coffee, DoorClosed, House, Lamp, Lightbulb, Moon, Power, Sunrise, Tv } from 'lucide-react';
import styles from './Landing.module.css';

// Four moments of an ordinary day and what Nexora did at each, on a timeline
// whose sky goes from dawn to night. Steps through on its own until the
// visitor picks a moment.

type Change = { icon: typeof Lamp; device: string; to: string; on: boolean };

const MOMENTS: {
  time: string;
  label: string;
  icon: typeof Sunrise;
  title: string;
  trigger: string;
  sky: string;
  /** Where the sun (or moon) is, as % of the scene, and how it glows. */
  sun: { x: number; y: number; color: string; glow: string };
  changes: Change[];
}[] = [
  {
    time: '06:45', label: 'Wake up', icon: Sunrise, title: 'The bedroom brightens slowly',
    trigger: 'Weekdays at 06:45', sky: 'linear-gradient(180deg, #3a2a4f 0%, #8a5a6b 55%, #e8a978 100%)',
    sun: { x: 30, y: 46, color: '#ffd9a8', glow: 'rgba(255, 190, 120, 0.55)' },
    changes: [
      { icon: Lightbulb, device: 'Bedroom ceiling', to: '40%', on: true },
      { icon: Coffee, device: 'Kettle socket', to: 'On', on: true },
      { icon: AirVent, device: 'Bedroom AC', to: 'Off', on: false },
    ],
  },
  {
    time: '08:20', label: 'Leave', icon: DoorClosed, title: 'Last one out? Nothing left on',
    trigger: 'When everyone has left', sky: 'linear-gradient(180deg, #2c5a8c 0%, #5f8fc0 60%, #a9c8e6 100%)',
    sun: { x: 42, y: 30, color: '#fff6dc', glow: 'rgba(255, 244, 210, 0.55)' },
    changes: [
      { icon: Power, device: 'Everything', to: 'Off', on: false },
      { icon: AirVent, device: 'Living room AC', to: 'Off', on: false },
      { icon: Lamp, device: 'Porch light', to: 'Off', on: false },
    ],
  },
  {
    time: '18:05', label: 'Come home', icon: House, title: 'Cool, lit and ready when you walk in',
    trigger: 'When Dana gets home', sky: 'linear-gradient(180deg, #3b2f5c 0%, #9a5b7a 50%, #f0a66a 100%)',
    sun: { x: 58, y: 48, color: '#ffc58f', glow: 'rgba(255, 150, 90, 0.55)' },
    changes: [
      { icon: Lamp, device: 'Hallway light', to: 'On', on: true },
      { icon: AirVent, device: 'Living room AC', to: 'Cool 23°', on: true },
      { icon: Lightbulb, device: 'Kitchen lights', to: '80%', on: true },
    ],
  },
  {
    time: '23:30', label: 'Bedtime', icon: Moon, title: 'Lights out, without walking around',
    trigger: 'Every night at 23:30', sky: 'linear-gradient(180deg, #0f1024 0%, #1c1b3d 60%, #2e2856 100%)',
    sun: { x: 80, y: 32, color: '#e9e6ff', glow: 'rgba(200, 195, 255, 0.35)' },
    changes: [
      { icon: Tv, device: 'TV', to: 'Off', on: false },
      { icon: Lightbulb, device: 'All lights', to: 'Off', on: false },
      { icon: Lamp, device: 'Porch light', to: '10%', on: true },
    ],
  },
];

const STEP_MS = 4500;

export default function LandingDay() {
  const [active, setActive] = useState(0);
  const [auto, setAuto] = useState(true);
  const root = useRef<HTMLDivElement>(null);

  // Only step through while on screen, and never with reduced motion.
  useEffect(() => {
    if (!auto || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let visible = false;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0.3 });
    if (root.current) io.observe(root.current);
    const t = window.setInterval(() => {
      if (visible) setActive(a => (a + 1) % MOMENTS.length);
    }, STEP_MS);
    return () => { window.clearInterval(t); io.disconnect(); };
  }, [auto]);

  const m = MOMENTS[active];

  return (
    <div className={styles.day} ref={root}>
      <div className={styles.daySkies} aria-hidden>
        {MOMENTS.map((x, i) => (
          <div key={x.time} className={styles.daySky} style={{ background: x.sky, opacity: i === active ? 1 : 0 }} />
        ))}
        <div
          className={styles.daySun}
          style={{ left: `${m.sun.x}%`, top: `${m.sun.y}%`, background: m.sun.color, boxShadow: `0 0 60px 24px ${m.sun.glow}, 0 0 160px 80px ${m.sun.glow.replace(/[\d.]+\)$/, '0.18)')}` }}
        />
        <div className={styles.dayHorizon} />
      </div>

      <div className={styles.dayTrack} role="tablist" aria-label="Moments of the day">
        {MOMENTS.map((x, i) => {
          const Icon = x.icon;
          return (
            <button
              key={x.time}
              type="button"
              role="tab"
              aria-selected={i === active}
              className={`${styles.dayStop} ${i === active ? styles.dayStopOn : ''}`}
              onClick={() => { setActive(i); setAuto(false); }}
            >
              <span className={styles.dayStopIcon}><Icon size={16} strokeWidth={2.1} aria-hidden /></span>
              <span className={styles.dayStopTime}>{x.time}</span>
              <span className={styles.dayStopLabel}>{x.label}</span>
              {auto && i === active && <span className={styles.dayProgress} style={{ animationDuration: `${STEP_MS}ms` }} key={`p-${active}`} />}
            </button>
          );
        })}
      </div>

      <div className={styles.dayPanel} role="tabpanel" key={m.time}>
        <div className={styles.dayPanelHead}>
          <span className={styles.dayTrigger}>{m.trigger}</span>
          <h3 className={styles.dayTitle}>{m.title}</h3>
        </div>
        <ul className={styles.dayChanges}>
          {m.changes.map((c, i) => {
            const Icon = c.icon;
            return (
              <li key={c.device} style={{ animationDelay: `${120 + i * 110}ms` }}>
                <span className={`${styles.dayChangeIcon} ${c.on ? styles.dayChangeOn : ''}`}><Icon size={16} strokeWidth={2} aria-hidden /></span>
                <span className={styles.dayChangeName}>{c.device}</span>
                <span className={`${styles.dayChangeTo} ${c.on ? styles.dayChangeToOn : ''}`}>{c.to}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
