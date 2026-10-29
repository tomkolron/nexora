'use client';

import { useEffect, useState } from 'react';
import NextLink from 'next/link';
import { ArrowRight } from 'lucide-react';
import NexoraLogo from '@/components/NexoraLogo';
import LandingDemo from './LandingDemo';
import styles from './Landing.module.css';

const WORKS_WITH = ['Philips Hue', 'Govee', 'LIFX', 'SwitchBot', 'Shelly', 'ESP32', 'ESP32‑C3'];

/** Temperature line for the sensor-history card: a calm day with an afternoon peak. */
const DAY_CURVE = [21.2, 21.0, 20.8, 20.7, 20.9, 21.4, 22.1, 22.9, 23.6, 24.2, 24.6, 24.8, 24.5, 24.0, 23.4, 22.9, 22.4, 22.0, 21.7, 21.5];

function chartPath(values: number[], w: number, h: number, pad = 4): { line: string; area: string } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, pad + (1 - (v - min) / (max - min)) * (h - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return { line, area: `${line} L${w},${h} L0,${h} Z` };
}

export default function Landing() {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const chart = chartPath(DAY_CURVE, 400, 92);

  return (
    <div className={styles.page}>
      <header className={`${styles.nav} ${scrolled ? styles.navScrolled : ''}`}>
        <div className={`${styles.wrap} ${styles.navInner}`}>
          <NextLink href="/" className={styles.navLogo} aria-label="Nexora home">
            <NexoraLogo />
          </NextLink>
          <nav className={styles.navLinks} aria-label="Sections">
            <a href="#how">How it works</a>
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
          <div className={`${styles.wrap} ${styles.heroGrid}`}>
            <div>
              <div className={styles.eyebrow}><span className={styles.liveDot} aria-hidden />Smart home, local first</div>
              <h1 className={styles.h1}>
                Design the room.<br /><em>Nexora writes the firmware.</em>
              </h1>
              <p className={styles.lede}>
                Lay out the switches, dimmers, sensors and AC in a room. Nexora builds the firmware for your ESP32,
                installs it over the air, and puts every device in one calm dashboard, next to your Hue, Govee and
                Shelly gear.
              </p>
              <div className={styles.heroCtas}>
                <NextLink href="/signup" className={`${styles.btn} ${styles.btnPrimary} ${styles.btnLg}`}>
                  Create your home <ArrowRight size={17} strokeWidth={2.2} aria-hidden />
                </NextLink>
                <NextLink href="/login" className={`${styles.btn} ${styles.btnGhost} ${styles.btnLg}`}>
                  Sign in
                </NextLink>
              </div>
              <p className={styles.heroNote}>Commands go over your Wi‑Fi first, and through the cloud only when you’re away.</p>
            </div>
            <LandingDemo />
          </div>
        </section>

        {/* ── Works with ── */}
        <div className={styles.strip}>
          <div className={`${styles.wrap} ${styles.stripInner}`}>
            <span className={styles.stripLabel}>Works with</span>
            <div className={styles.stripNames}>
              {WORKS_WITH.map(n => <span key={n}>{n}</span>)}
            </div>
          </div>
        </div>

        {/* ── How it works ── */}
        <section id="how" className={styles.section}>
          <div className={styles.wrap}>
            <div className={styles.sectionHead}>
              <div className={styles.kicker}>How it works</div>
              <h2 className={styles.h2}>From a bare board to a working room, without writing a line of C++.</h2>
              <p className={styles.sub}>
                Tell Nexora what’s wired to which pin. It handles the code, the build and the update, and you can
                still open the code and edit it yourself.
              </p>
            </div>

            <div className={styles.steps}>
              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>01</div>
                  <h3 className={styles.h3}>Draw the room</h3>
                  <p className={styles.p}>Add components and choose a pin for each. Toggles, dimmers, RGB strips, sensors, IR air conditioners and TVs.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.formRow}><b>Desk lamp</b><span>Toggle · GPIO 4</span></div>
                  <div className={styles.formRow}><b>Ceiling</b><span>Dimmer · GPIO 5</span></div>
                  <div className={styles.formRow}><b>Climate</b><span>SHTC3 · SDA 8 / SCL 9</span></div>
                </div>
              </article>

              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>02</div>
                  <h3 className={styles.h3}>Nexora writes the firmware</h3>
                  <p className={styles.p}>Your layout becomes an Arduino sketch, built on our servers for your board. Open the code and edit it whenever you like.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <pre className={styles.code}>
                    <span className={styles.k}>void</span> setup() {'{'}{'\n'}
                    {'  '}dev.addToggle(<span className={styles.s}>&quot;desk_lamp&quot;</span>, 4, false);{'\n'}
                    {'  '}dev.addDimmer(<span className={styles.s}>&quot;ceiling&quot;</span>, 5);{'\n'}
                    {'  '}<span className={styles.c}>{'// …'}</span>{'\n'}
                    {'}'}
                  </pre>
                </div>
              </article>

              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>03</div>
                  <h3 className={styles.h3}>Pair once, update over the air</h3>
                  <p className={styles.p}>Send Wi‑Fi details over Bluetooth from your phone. After that, every change you make reaches the device over the air.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.otaLine}><span>Office ESP32 · v14</span><span>64%</span></div>
                  <div className={styles.bar}><i /></div>
                  <div className={styles.muted}>Signed image · rolls back if it fails to boot</div>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* ── Features ── */}
        <section id="features" className={styles.section} style={{ paddingTop: 0 }}>
          <div className={styles.wrap}>
            <div className={styles.sectionHead}>
              <div className={styles.kicker}>Everything in one place</div>
              <h2 className={styles.h2}>A home that runs itself, and tells you when it can’t.</h2>
            </div>

            <div className={styles.bento}>
              <article className={`${styles.card} ${styles.cardWide}`}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Automations</h3>
                  <p className={styles.p}>One-off timers, weekly schedules, and rules for when someone arrives home or leaves. They run on the server, so they still fire when your phone is off.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.miniList}>
                    <div className={styles.miniRow}><span className={styles.when}>Mon–Fri</span>07:00 <span className={styles.arrow}>→</span> Bedroom lights on</div>
                    <div className={styles.miniRow}><span className={styles.when}>Arrive</span>Phone joins Wi‑Fi <span className={styles.arrow}>→</span> Hallway on</div>
                  </div>
                </div>
              </article>

              <article className={`${styles.card} ${styles.cardWide}`}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Home health</h3>
                  <p className={styles.p}>Nexora watches signal, restarts, power and memory on every device, and tells you what’s wrong in plain words before something stops working.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.issue}>
                    <span className={styles.issueDot} />
                    <div>
                      <strong>Kitchen ESP32 has a weak Wi‑Fi signal</strong>
                      <span>Signal strength is −81 dBm (above −75 dBm is reliable).</span>
                    </div>
                  </div>
                </div>
              </article>

              <article className={styles.card}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Commands</h3>
                  <p className={styles.p}>Group a set of devices and states into one tap, shown right on your Home screen.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.cmdGrid}>
                    <div className={styles.cmd}><i style={{ background: '#e3b341' }} />Morning</div>
                    <div className={styles.cmd}><i style={{ background: '#7aa2f7' }} />Movie</div>
                    <div className={styles.cmd}><i style={{ background: '#b197fc' }} />Bedtime</div>
                  </div>
                </div>
              </article>

              <article className={styles.card}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Sensor history</h3>
                  <p className={styles.p}>Every temperature and humidity reading is kept and charted, so you can see how a room behaves through the day.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <svg className={styles.chart} viewBox="0 0 400 92" preserveAspectRatio="none">
                    <defs>
                      <linearGradient id="landing-chart-fill" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0" stopColor="#b197fc" stopOpacity="0.28" />
                        <stop offset="1" stopColor="#b197fc" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <path d={chart.area} fill="url(#landing-chart-fill)" />
                    <path d={chart.line} fill="none" stroke="#b197fc" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                  </svg>
                  <div className={styles.chartMeta}><span>00:00</span><span>peak 24.8°</span><span>now</span></div>
                </div>
              </article>

              <article className={styles.card}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Keeps working offline</h3>
                  <p className={styles.p}>Your phone talks to devices directly on your Wi‑Fi. Power-on states are built into the firmware, so lights come back the way you want after a power cut.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.pathRow}>
                    <span className={`${styles.node} ${styles.nodeOn}`}>Phone</span>
                    <span className={styles.wire} />
                    <span className={`${styles.node} ${styles.nodeOn}`}>ESP32</span>
                  </div>
                  <div className={styles.pathRow} style={{ marginTop: 12 }}>
                    <span className={`${styles.node} ${styles.nodeOff}`}>Internet</span>
                    <span className={styles.muted}>not needed at home</span>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* ── Closing CTA ── */}
        <section className={styles.cta}>
          <div className={styles.wrap}>
            <div className={styles.ctaBox}>
              <div style={{ maxWidth: 560 }}>
                <h2 className={styles.h2}>Start with one room.</h2>
                <p className={styles.sub}>Create your home, add an ESP32 and a light, and switch it from your phone. Add the rest when you’re ready.</p>
              </div>
              <div className={styles.heroCtas} style={{ marginBottom: 0 }}>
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
          <NexoraLogo markOnly />
          <span>© {new Date().getFullYear()} Nexora</span>
          <nav aria-label="Footer">
            <a href="#how">How it works</a>
            <a href="#features">Features</a>
            <NextLink href="/login">Sign in</NextLink>
          </nav>
        </div>
      </footer>
    </div>
  );
}
