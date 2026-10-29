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
              <p className={styles.heroNote}>Works with Hue, Govee, LIFX, SwitchBot and Shelly, and keeps working when the internet doesn’t.</p>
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
              <h2 className={styles.h2}>Set it up once. Then forget about it.</h2>
              <p className={styles.sub}>
                No hub to buy and nothing to configure by hand. Your phone does the setup, and Nexora does the rest.
              </p>
            </div>

            <div className={styles.steps}>
              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>01</div>
                  <h3 className={styles.h3}>Connect your devices</h3>
                  <p className={styles.p}>Pair new devices from your phone over Bluetooth, or connect Hue, Govee and your other brands to bring in what you already own.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.formRow}><b>Philips Hue</b><span className={styles.ok}>6 lights found</span></div>
                  <div className={styles.formRow}><b>Living room switch</b><span className={styles.ok}>Connected</span></div>
                  <div className={styles.formRow}><b>Wi‑Fi</b><span>Home‑5G · sent securely</span></div>
                </div>
              </article>

              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>02</div>
                  <h3 className={styles.h3}>Put them in rooms</h3>
                  <p className={styles.p}>Group devices by room and arrange them how you like. Everything shows up on one Home screen, on your phone and on the web.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.formRow}><b>Living room</b><span>4 devices · 2 on</span></div>
                  <div className={styles.formRow}><b>Bedroom</b><span>3 devices · 23.1°</span></div>
                  <div className={styles.formRow}><b>Kitchen</b><span>2 devices · off</span></div>
                </div>
              </article>

              <article className={styles.step}>
                <div className={styles.stepBody}>
                  <div className={styles.stepNum}>03</div>
                  <h3 className={styles.h3}>Let it run</h3>
                  <p className={styles.p}>Add schedules, “when I get home” rules and one-tap commands. Nexora runs them on time, even when your phone is off.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.miniList}>
                    <div className={styles.miniRow}><span className={styles.when}>19:00</span>Porch light on</div>
                    <div className={styles.miniRow}><span className={styles.when}>23:30</span>Everything off</div>
                  </div>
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
              <h2 className={styles.h2}>Everyday routines, handled.</h2>
              <p className={styles.sub}>The things you do every day at the same time, done for you. And when something needs your attention, you’ll hear about it.</p>
            </div>

            <div className={styles.bento}>
              <article className={`${styles.card} ${styles.cardWide}`}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Automations</h3>
                  <p className={styles.p}>Weekly schedules, one-off timers, and rules for when someone arrives or leaves. Set them up in a few taps; they run in the cloud, so they happen even when your phone is off.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.miniList}>
                    <div className={styles.miniRow}><span className={styles.when}>Mon–Fri</span>07:00 <span className={styles.arrow}>→</span> Bedroom lights on</div>
                    <div className={styles.miniRow}><span className={styles.when}>Arrive</span>Dana gets home <span className={styles.arrow}>→</span> Hallway on</div>
                    <div className={styles.miniRow}><span className={styles.when}>Leave</span>Everyone’s out <span className={styles.arrow}>→</span> AC off</div>
                  </div>
                </div>
              </article>

              <article className={`${styles.card} ${styles.cardWide}`}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Home health</h3>
                  <p className={styles.p}>Nexora keeps an eye on every device and tells you in plain words when one needs attention, before it stops working.</p>
                </div>
                <div className={styles.vignette} aria-hidden>
                  <div className={styles.issue}>
                    <span className={styles.issueDot} />
                    <div>
                      <strong>Kitchen light switch has a weak Wi‑Fi signal</strong>
                      <span>Signal strength is −81 dBm (above −75 dBm is reliable).</span>
                    </div>
                  </div>
                </div>
              </article>

              <article className={styles.card}>
                <div className={styles.cardBody}>
                  <h3 className={styles.h3}>Commands</h3>
                  <p className={styles.p}>Set several devices at once with a single tap, right from your Home screen.</p>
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
                  <p className={styles.p}>See how warm or humid each room has been through the day, at a glance.</p>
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
                  <p className={styles.p}>At home, your phone talks to devices directly over Wi‑Fi. After a power cut, lights come back the way you want them.</p>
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

              <article className={`${styles.card} ${styles.cardFull}`}>
                <div className={`${styles.cardBody} ${styles.cardSplit}`}>
                  <div>
                    <div className={styles.kicker} style={{ marginBottom: 10 }}>For tinkerers</div>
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
        <section className={styles.cta}>
          <div className={styles.wrap}>
            <div className={styles.ctaBox}>
              <div style={{ maxWidth: 560 }}>
                <h2 className={styles.h2}>Start with one room.</h2>
                <p className={styles.sub}>Create your home, connect a light or two, and set your first routine. Add the rest whenever you like.</p>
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
