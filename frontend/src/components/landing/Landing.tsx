'use client';

import { useEffect, useRef, useState } from 'react';
import NextLink from 'next/link';
import {
  Activity, ArrowRight, BellRing, Check, Cpu, DoorOpen, HeartPulse, House, LayoutGrid,
  Moon, QrCode, Sparkles, Sunrise, Timer, WifiOff,
} from 'lucide-react';
import NexoraLogo from '@/components/NexoraLogo';
import LandingDemo from './LandingDemo';
import LandingDay from './LandingDay';
import styles from './Landing.module.css';

const WORKS_WITH = ['Philips Hue', 'Govee', 'LIFX', 'SwitchBot', 'Shelly', 'ESP32'];

/** Temperature line for the room-climate card: a calm day with an afternoon peak. */
const DAY_CURVE = [21.2, 21.0, 20.8, 20.7, 20.9, 21.4, 22.1, 22.9, 23.6, 24.2, 24.6, 24.8, 24.5, 24.0, 23.4, 22.9, 22.4, 22.0, 21.7, 21.5];

function chartPath(values: number[], w: number, h: number, pad = 4): { line: string; area: string } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, pad + (1 - (v - min) / (max - min)) * (h - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return { line, area: `${line} L${w},${h} L0,${h} Z` };
}

/** Fades sections in as they scroll into view (everything shown at once with reduced motion). */
function useReveal() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = Array.from(root.current?.querySelectorAll<HTMLElement>(`.${styles.reveal}`) ?? []);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      els.forEach(el => el.classList.add(styles.in));
      return;
    }
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add(styles.in);
          io.unobserve(e.target);
        }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    els.forEach(el => io.observe(el));
    return () => io.disconnect();
  }, []);
  return root;
}

/** A QR-code-like pattern for the setup step. Decorative, not scannable. */
function QrArt() {
  const n = 17;
  const finder = (x: number, y: number) => {
    const fx = x < 7 ? x : x >= n - 7 ? x - (n - 7) : -1;
    const fy = y < 7 ? y : y >= n - 7 ? y - (n - 7) : -1;
    if (fx < 0 || fy < 0 || (x >= n - 7 && y >= n - 7)) return null;
    const edge = fx === 0 || fx === 6 || fy === 0 || fy === 6;
    const core = fx >= 2 && fx <= 4 && fy >= 2 && fy <= 4;
    return edge || core;
  };
  const cells: React.ReactNode[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const f = finder(x, y);
      // Deterministic "noise" for the data area.
      const on = f ?? ((x * 7 + y * 13 + x * y) % 5 < 2);
      if (on) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1.02" height="1.02" />);
    }
  }
  return (
    <svg viewBox={`-1.5 -1.5 ${n + 3} ${n + 3}`} className={styles.qrArt} aria-hidden>
      <rect x="-1.5" y="-1.5" width={n + 3} height={n + 3} fill="#f4f2f8" rx="1.6" />
      <g fill="#16141c">{cells}</g>
    </svg>
  );
}

type Level = 'use' | 'view' | 'hidden';

const MEMBERS: { initial: string; name: string; role: string; tone: string; note: string; rooms?: [string, Level][] }[] = [
  { initial: 'O', name: 'Olivia', role: 'Owner', tone: '#b197fc', note: 'Everything, including who else is in' },
  { initial: 'D', name: 'Dan', role: 'Admin', tone: '#7aa2f7', note: 'Adds devices, rooms and routines' },
  {
    initial: 'N', name: 'Noa, 9', role: 'Guest', tone: '#e3b341', note: 'Her own room, and nothing she can break',
    rooms: [['Noa’s room', 'use'], ['Living room', 'view'], ['Office', 'hidden']],
  },
];

const LEVEL_LABEL: Record<Level, string> = { use: 'Can use', view: 'View only', hidden: 'Hidden' };
const LEVEL_CLASS: Record<Level, string> = { use: styles.levelUse, view: styles.levelView, hidden: styles.levelHidden };

export default function Landing() {
  const [scrolled, setScrolled] = useState(false);
  const root = useReveal();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const chart = chartPath(DAY_CURVE, 400, 92);
  const tone = (c: string) => ({ '--tone': c }) as React.CSSProperties;

  return (
    <div className={styles.page} ref={root}>
      <header className={`${styles.nav} ${scrolled ? styles.navScrolled : ''}`}>
        <div className={`${styles.wrap} ${styles.navInner}`}>
          <NextLink href="/" className={styles.navLogo} aria-label="Nexora home">
            <NexoraLogo />
          </NextLink>
          <nav className={styles.navLinks} aria-label="Sections">
            <a href="#day">A day with Nexora</a>
            <a href="#setup">Setup</a>
            <a href="#family">Family</a>
            <a href="#features">Features</a>
          </nav>
          <div className={styles.navActions}>
            <NextLink href="/login" className={`${styles.btn} ${styles.btnText} ${styles.navSignIn}`}>Sign in</NextLink>
            <NextLink href="/signup" className={`${styles.btn} ${styles.btnPrimary}`}>Get started</NextLink>
          </div>
        </div>
      </header>

      <main>
        {/* ── Hero ── */}
        <section className={styles.hero}>
          <div className={styles.heroGlow} aria-hidden />
          <div className={`${styles.wrap} ${styles.heroGrid}`}>
            <div className={styles.heroCopy}>
              <div className={styles.eyebrow}><span className={styles.liveDot} aria-hidden />Smart home, made simple</div>
              <h1 className={styles.h1}>
                Your home,<br /><em>on autopilot.</em>
              </h1>
              <p className={styles.lede}>
                Lights that come on when you walk in, an AC that cools the house before you’re back, and one tap
                for movie night. Nexora puts every device in one simple app and runs your routines for you.
              </p>
              <div className={styles.heroCtas}>
                <NextLink href="/signup" className={`${styles.btn} ${styles.btnPrimary} ${styles.btnLg}`}>
                  Create your home <ArrowRight size={17} strokeWidth={2.2} aria-hidden />
                </NextLink>
                <NextLink href="/login" className={`${styles.btn} ${styles.btnGhost} ${styles.btnLg}`}>
                  Sign in
                </NextLink>
              </div>
              <ul className={styles.trust}>
                <li><Check size={15} strokeWidth={2.6} aria-hidden />No hub to buy</li>
                <li><Check size={15} strokeWidth={2.6} aria-hidden />Set up from your phone</li>
                <li><Check size={15} strokeWidth={2.6} aria-hidden />Works when the internet doesn’t</li>
              </ul>
            </div>

            <div className={styles.heroStage}>
              <div className={`${styles.toast} ${styles.toastTop}`} aria-hidden>
                <span className={styles.toastAvatar} style={{ background: '#7aa2f7' }}>D</span>
                <span><b>Dana got home</b><small>Hallway light on · AC cooling to 23°</small></span>
              </div>
              <LandingDemo />
              <div className={`${styles.toast} ${styles.toastBottom}`} aria-hidden>
                <span className={styles.toastIcon}><Moon size={15} strokeWidth={2.2} /></span>
                <span><b>Bedtime in 10 minutes</b><small>6 devices will turn off</small></span>
              </div>
            </div>
          </div>
        </section>

        {/* ── Works with ── */}
        <div className={styles.strip}>
          <div className={`${styles.wrap} ${styles.stripInner}`}>
            <span className={styles.stripLabel}>Brings in what you already own</span>
            <div className={styles.stripNames}>
              {WORKS_WITH.map(n => <span key={n}>{n}</span>)}
            </div>
          </div>
        </div>

        {/* ── A day on autopilot ── */}
        <section id="day" className={`${styles.section} ${styles.reveal}`}>
          <div className={styles.wrap}>
            <div className={styles.sectionHead}>
              <div className={styles.kicker}>A day with Nexora</div>
              <h2 className={styles.h2}>You live your day. The house keeps up.</h2>
              <p className={styles.sub}>
                Set your routines once. From the first light in the morning to the last one at night, Nexora does them
                on time, whether your phone is in your pocket or switched off.
              </p>
            </div>
            <LandingDay />
          </div>
        </section>

        {/* ── Setup ── */}
        <section id="setup" className={`${styles.section} ${styles.sectionTint} ${styles.reveal}`}>
          <div className={styles.wrap}>
            <div className={`${styles.sectionHead} ${styles.sectionHeadCenter}`}>
              <div className={styles.kicker}>Setup</div>
              <h2 className={styles.h2}>From the box to your Home screen in a minute.</h2>
              <p className={styles.sub}>No hub, no wiring diagrams, no settings to type. Your phone does the setup.</p>
            </div>

            <div className={styles.flow}>
              <article className={styles.flowStep}>
                <div className={styles.flowArt}>
                  <div className={styles.qrCard}>
                    <QrArt />
                    <div>
                      <b>Smart Socket</b>
                      <span>Scan to set up</span>
                    </div>
                  </div>
                </div>
                <div className={styles.flowNum}>1</div>
                <h3 className={styles.h3}>Plug it in and scan</h3>
                <p className={styles.p}>Point your phone at the code on the box. Sign in, and it finds the device by itself.</p>
              </article>

              <article className={styles.flowStep}>
                <div className={styles.flowArt}>
                  <div className={styles.roomPick}>
                    {['Living room', 'Kitchen', 'Bedroom'].map((r, i) => (
                      <span key={r} className={i === 0 ? styles.roomPicked : undefined}>
                        {i === 0 && <Check size={13} strokeWidth={3} aria-hidden />}{r}
                      </span>
                    ))}
                  </div>
                </div>
                <div className={styles.flowNum}>2</div>
                <h3 className={styles.h3}>Pick a room, add your Wi‑Fi</h3>
                <p className={styles.p}>Tell it where it lives and which network to join. That’s all the typing you’ll do.</p>
              </article>

              <article className={styles.flowStep}>
                <div className={styles.flowArt}>
                  <div className={styles.miniTile}>
                    <span className={styles.miniTileIcon}><House size={16} strokeWidth={2} aria-hidden /></span>
                    <span className={styles.miniTileText}><b>Floor lamp</b><small>On · Living room</small></span>
                    <span className={styles.miniSwitch} aria-hidden />
                  </div>
                </div>
                <div className={styles.flowNum}>3</div>
                <h3 className={styles.h3}>It’s ready</h3>
                <p className={styles.p}>It’s on your Home screen, ready to tap, schedule, or add to a routine.</p>
              </article>
            </div>
            <p className={styles.flowFoot}>
              Already have Philips Hue, Govee, LIFX, SwitchBot or Shelly? Connect your account and they show up alongside everything else.
            </p>
          </div>
        </section>

        {/* ── Family ── */}
        <section id="family" className={`${styles.section} ${styles.reveal}`}>
          <div className={`${styles.wrap} ${styles.split}`}>
            <div>
              <div className={styles.kicker}>For everyone at home</div>
              <h2 className={styles.h2}>Share the home, not the keys.</h2>
              <p className={styles.sub}>
                Invite your family with a link. Grown-ups can change things, kids can switch their own lights,
                and guests only see what you show them.
              </p>
              <ul className={styles.checks}>
                <li><Check size={16} strokeWidth={2.6} aria-hidden />Admin, Member or Guest for each person</li>
                <li><Check size={16} strokeWidth={2.6} aria-hidden />Room by room: can use, view only, or hidden</li>
                <li><Check size={16} strokeWidth={2.6} aria-hidden />Arrive and leave routines know who’s home</li>
              </ul>
            </div>

            <div className={styles.people} aria-hidden>
              <div className={styles.peopleHead}>
                <b>People</b><span>Olivia’s Home</span>
              </div>
              {MEMBERS.map(m => (
                <div key={m.name} className={styles.person}>
                  <span className={styles.personAvatar} style={{ background: m.tone }}>{m.initial}</span>
                  <div className={styles.personMain}>
                    <div className={styles.personTop}><b>{m.name}</b><span className={styles.rolePill}>{m.role}</span></div>
                    <small>{m.note}</small>
                    {m.rooms && (
                      <div className={styles.levels}>
                        {m.rooms.map(([room, level]) => (
                          <span key={room} className={`${styles.level} ${LEVEL_CLASS[level]}`}>
                            {room}<i>{LEVEL_LABEL[level]}</i>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div className={styles.inviteRow}>+ Invite someone</div>
            </div>
          </div>
        </section>

        {/* ── Features ── */}
        <section id="features" className={`${styles.section} ${styles.reveal}`} style={{ paddingTop: 0 }}>
          <div className={styles.wrap}>
            <div className={styles.sectionHead}>
              <div className={styles.kicker}>Everything in one place</div>
              <h2 className={styles.h2}>Less to think about.</h2>
              <p className={styles.sub}>The everyday things, done for you. And when something needs your attention, you’ll hear about it in plain words.</p>
            </div>

            <div className={styles.bento}>
              <article className={`${styles.card} ${styles.cardWide}`} style={tone('#b197fc')}>
                <div className={styles.cardBody}>
                  <span className={styles.cardIcon}><Timer size={18} strokeWidth={2} aria-hidden /></span>
                  <h3 className={styles.h3}>Automations</h3>
                  <p className={styles.p}>Weekly schedules, one-off timers, and rules for when someone arrives or leaves. They run on our servers, so they happen even when your phone is off.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.miniList}>
                    <div className={styles.miniRow}><span className={styles.when}>Mon–Fri</span>07:00 <span className={styles.arrow}>→</span> Bedroom lights on</div>
                    <div className={styles.miniRow}><span className={styles.when}>Arrive</span>Dana gets home <span className={styles.arrow}>→</span> Hallway on</div>
                    <div className={styles.miniRow}><span className={styles.when}>Leave</span>Everyone’s out <span className={styles.arrow}>→</span> AC off</div>
                  </div>
                </div>
              </article>

              <article className={`${styles.card} ${styles.cardWide}`} style={tone('#e8c172')}>
                <div className={styles.cardBody}>
                  <span className={styles.cardIcon}><HeartPulse size={18} strokeWidth={2} aria-hidden /></span>
                  <h3 className={styles.h3}>Home health</h3>
                  <p className={styles.p}>Nexora keeps an eye on every device and tells you, in plain words, when one needs attention, before it stops working.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.issue}>
                    <span className={styles.issueDot} />
                    <div>
                      <strong>Kitchen light switch has a weak Wi‑Fi signal</strong>
                      <span>Move it closer to the router, or add a Wi‑Fi extender.</span>
                    </div>
                  </div>
                </div>
              </article>

              <article className={styles.card} style={tone('#7ccf9a')}>
                <div className={styles.cardBody}>
                  <span className={styles.cardIcon}><Sparkles size={18} strokeWidth={2} aria-hidden /></span>
                  <h3 className={styles.h3}>One-tap commands</h3>
                  <p className={styles.p}>Set several devices at once, right from your Home screen.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.cmdGrid}>
                    <div className={styles.cmd}><i style={{ background: '#e3b341' }} />Morning</div>
                    <div className={styles.cmd}><i style={{ background: '#7aa2f7' }} />Movie</div>
                    <div className={styles.cmd}><i style={{ background: '#b197fc' }} />Bedtime</div>
                  </div>
                </div>
              </article>

              <article className={styles.card} style={tone('#7aa2f7')}>
                <div className={styles.cardBody}>
                  <span className={styles.cardIcon}><Activity size={18} strokeWidth={2} aria-hidden /></span>
                  <h3 className={styles.h3}>Room climate</h3>
                  <p className={styles.p}>See how warm or humid each room has been through the day, at a glance.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <svg className={styles.chart} viewBox="0 0 400 92" preserveAspectRatio="none">
                    <defs>
                      <linearGradient id="landing-chart-fill" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0" stopColor="#7aa2f7" stopOpacity="0.3" />
                        <stop offset="1" stopColor="#7aa2f7" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <path d={chart.area} fill="url(#landing-chart-fill)" />
                    <path d={chart.line} fill="none" stroke="#7aa2f7" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                  </svg>
                  <div className={styles.chartMeta}><span>00:00</span><span>peak 24.8°</span><span>now</span></div>
                </div>
              </article>

              <article className={styles.card} style={tone('#f2a7a7')}>
                <div className={styles.cardBody}>
                  <span className={styles.cardIcon}><WifiOff size={18} strokeWidth={2} aria-hidden /></span>
                  <h3 className={styles.h3}>Keeps working offline</h3>
                  <p className={styles.p}>At home, your phone talks to devices directly. After a power cut, lights come back the way you want them.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.pathRow}>
                    <span className={`${styles.node} ${styles.nodeOn}`}>Phone</span>
                    <span className={styles.wire} />
                    <span className={`${styles.node} ${styles.nodeOn}`}>Lamp</span>
                  </div>
                  <div className={styles.pathRow} style={{ marginTop: 12 }}>
                    <span className={`${styles.node} ${styles.nodeOff}`}>Internet</span>
                    <span className={styles.muted}>not needed at home</span>
                  </div>
                </div>
              </article>

              <article className={`${styles.card} ${styles.cardFull}`} style={tone('#938f9e')}>
                <div className={`${styles.cardBody} ${styles.cardSplit}`}>
                  <div>
                    <span className={styles.cardIcon}><Cpu size={18} strokeWidth={2} aria-hidden /></span>
                    <div className={styles.kicker} style={{ marginBottom: 8 }}>For tinkerers</div>
                    <h3 className={styles.h3}>Building your own devices?</h3>
                    <p className={styles.p}>Wire an ESP32, tell Nexora which pin does what, and it writes the firmware and installs updates over the air. Prefer code? Open it and edit it yourself.</p>
                  </div>
                  <pre className={`${styles.code} ${styles.codeCard}`} aria-hidden>
                    <span className={styles.k}>void</span> setup() {'{'}{'\n'}
                    {'  '}dev.addToggle(<span className={styles.s}>&quot;desk_lamp&quot;</span>, 4, false);{'\n'}
                    {'  '}dev.addDimmer(<span className={styles.s}>&quot;ceiling&quot;</span>, 5);{'\n'}
                    {'}'}
                  </pre>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* ── Closing CTA ── */}
        <section className={`${styles.cta} ${styles.reveal}`}>
          <div className={styles.wrap}>
            <div className={styles.ctaBox}>
              <div className={styles.ctaGlow} aria-hidden />
              <div className={styles.ctaIcons} aria-hidden>
                <span><Sunrise size={18} /></span>
                <span><DoorOpen size={18} /></span>
                <span><QrCode size={18} /></span>
                <span><BellRing size={18} /></span>
                <span><LayoutGrid size={18} /></span>
              </div>
              <h2 className={`${styles.h2} ${styles.ctaTitle}`}>Start with one room.</h2>
              <p className={`${styles.sub} ${styles.ctaSub}`}>Create your home, connect a light or two, and set your first routine. Add the rest whenever you like.</p>
              <div className={`${styles.heroCtas} ${styles.ctaActions}`}>
                <NextLink href="/signup" className={`${styles.btn} ${styles.btnPrimary} ${styles.btnLg}`}>
                  Create your home <ArrowRight size={17} strokeWidth={2.2} aria-hidden />
                </NextLink>
                <NextLink href="/login" className={`${styles.btn} ${styles.btnGhost} ${styles.btnLg}`}>Sign in</NextLink>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={`${styles.wrap} ${styles.footerInner}`}>
          <div className={styles.footerBrand}>
            <NexoraLogo />
            <span>Your home, on autopilot.</span>
          </div>
          <nav aria-label="Footer">
            <a href="#day">A day with Nexora</a>
            <a href="#setup">Setup</a>
            <a href="#family">Family</a>
            <a href="#features">Features</a>
            <NextLink href="/download">Get the app</NextLink>
            <NextLink href="/login">Sign in</NextLink>
          </nav>
          <span className={styles.footerCopy}>© {new Date().getFullYear()} Nexora</span>
        </div>
      </footer>
    </div>
  );
}
