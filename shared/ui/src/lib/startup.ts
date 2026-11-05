/**
 * Startup states — the time-of-day states a device applies at boot, from data
 * baked into its firmware.
 *
 * The point is a device that comes back from a power cut with no working
 * network still does the right thing: lights on if it is the evening, off if it
 * is 4am. Nothing here runs on the server or in the app at runtime — it is
 * sent to the device with its settings (backend/src/ota/settings.rs), saved
 * there, and evaluated on the
 * ESP32 before Wi-Fi is even attempted (firmware NexoraSchedule.{h,cpp}).
 *
 * Rules live in each component's `config` JSON under `startup`, which is the
 * only free-form per-component store there is; the timezone rides along in the
 * same object because it has nowhere better to live, and the backend takes the
 * first one it finds across the room's components.
 */

/** A half-open local-time window `[from, to)` and the state to apply in it. */
export interface StartupRule {
  /** "HH:MM", 24-hour, local time. */
  from: string;
  /** "HH:MM". Earlier than `from` wraps midnight; equal to `from` means all day. */
  to: string;
  /** Command payload: "ON"/"OFF" for a toggle, "0".."100" for a dimmer, "#RRGGBB" for RGB. */
  value: string;
}

export interface StartupSchedule {
  /** POSIX TZ string (not an IANA name) — see posixTimezone(). */
  tz: string;
  /** State when no rule matches, including when the clock is unknown. '' = leave alone. */
  fallback: string;
  /** Evaluated in order; the first matching window wins. */
  rules: StartupRule[];
}

/** Component types that can carry a startup state. */
export const STARTUP_CAPABLE = ['toggle', 'dimmer', 'rgb'] as const;
export type StartupCapableType = (typeof STARTUP_CAPABLE)[number];

export function supportsStartup(type: string): type is StartupCapableType {
  return (STARTUP_CAPABLE as readonly string[]).includes(type);
}

/** The state a newly-added rule starts at, per component type. */
export function defaultStartupValue(type: string): string {
  if (type === 'dimmer') return '100';
  if (type === 'rgb') return '#ffffff';
  return 'ON';
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTime(s: string): boolean {
  return HHMM.test(s);
}

/**
 * Why a rule can't be baked in, or null when it's fine. Mirrors what the
 * firmware will accept — a rule it rejects only shows up as a serial log line
 * on a device that is by definition hard to look at.
 */
export function validateRule(rule: StartupRule, type: string): string | null {
  if (!isValidTime(rule.from) || !isValidTime(rule.to)) return 'Times must be HH:MM';
  if (type === 'dimmer') {
    const n = Number(rule.value);
    if (!Number.isInteger(n) || n < 0 || n > 100) return 'Brightness must be 0–100';
  }
  if (type === 'rgb' && !/^#[0-9a-fA-F]{6}$/.test(rule.value)) return 'Colour must be #RRGGBB';
  if (type === 'toggle' && rule.value !== 'ON' && rule.value !== 'OFF') return 'State must be ON or OFF';
  return null;
}

export function emptySchedule(): StartupSchedule {
  return { tz: posixTimezone(), fallback: '', rules: [] };
}

/** Read a schedule out of a component's parsed config, tolerating anything. */
export function parseSchedule(config: unknown): StartupSchedule | null {
  if (!config || typeof config !== 'object') return null;
  const raw = (config as Record<string, unknown>).startup;
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;

  const rules = Array.isArray(o.rules)
    ? o.rules
        .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
        .map(r => ({
          from: typeof r.from === 'string' ? r.from : '',
          to: typeof r.to === 'string' ? r.to : '',
          value: typeof r.value === 'string' ? r.value : '',
        }))
        .filter(r => r.from && r.to)
    : [];

  return {
    tz: typeof o.tz === 'string' && o.tz ? o.tz : posixTimezone(),
    fallback: typeof o.fallback === 'string' ? o.fallback : '',
    rules,
  };
}

/**
 * Write a schedule into a config object, or strip it when there is nothing to
 * say. An empty `startup` key would be sent to the device as an empty
 * schedule, so absence is the right encoding for "none".
 */
export function applySchedule(
  config: Record<string, unknown>,
  schedule: StartupSchedule | null,
): Record<string, unknown> {
  const valid = schedule?.rules.filter(r => isValidTime(r.from) && isValidTime(r.to)) ?? [];
  if (!schedule || (valid.length === 0 && !schedule.fallback)) {
    delete config.startup;
    return config;
  }
  config.startup = { tz: schedule.tz, fallback: schedule.fallback, rules: valid };
  return config;
}

// ── Timezone ──────────────────────────────────────────────────────────────────

/**
 * The browser's zone as a POSIX TZ string, e.g. "GMT0BST,M3.5.0/1,M10.5.0".
 *
 * It has to be POSIX rather than an IANA name because newlib on the ESP32 has
 * no tz database — the DST transition rules have to travel with the string. So
 * this derives them: sample the UTC offset across the year, binary-search for
 * the transition instants, and encode each as `Mmonth.week.weekday/time`.
 *
 * The encoding is then **validated against the next 15 years of real
 * transitions**, because the obvious encoding is not always right. POSIX can
 * only say "the nth weekday of a month", and some zones don't work that way:
 * Israel switches on the Friday *before* the last Sunday of March, which reads
 * as the last Friday in most years but the second-to-last in the rest — wrong
 * by a week in 6 years out of 20. So candidates are generated by anchoring the
 * rule on each of the preceding 7 weekdays (with the hour carried past 24 to
 * compensate, exactly as the tz database's own `M3.4.4/26` does for Jerusalem)
 * and the first one that reproduces every real transition wins.
 *
 * The rules are still read off the current year and then applied by the device
 * indefinitely. That is what a POSIX TZ string is, and it is why a government
 * moving its DST dates is a firmware rebuild — an acceptable trade for not
 * shipping a tz database to a microcontroller.
 */
export function posixTimezone(now: Date = new Date()): string {
  const year = now.getFullYear();

  const jan = Date.UTC(year, 0, 1);
  const jul = Date.UTC(year, 6, 1);
  const janOff = offsetAt(jan);
  const julOff = offsetAt(jul);

  // DST always moves the clock forward, so it is whichever offset is further east.
  const stdOff = Math.min(janOff, julOff);
  const dstOff = Math.max(janOff, julOff);

  const stdName = abbreviation(stdOff === janOff ? jan : jul, 'STD');
  const plain = `${stdName}${posixOffset(stdOff)}`;
  if (stdOff === dstOff) return plain;

  const dstName = abbreviation(dstOff === janOff ? jan : jul, 'DST');

  const startRule = encodeRule(year, 'start');
  const endRule = encodeRule(year, 'end');
  if (!startRule || !endRule) return plain;

  return `${plain}${dstName}${posixOffset(dstOff)},${startRule},${endRule}`;
}

/** Minutes east of UTC, which is the negation of what getTimezoneOffset gives. */
const offsetAt = (t: number) => -new Date(t).getTimezoneOffset();

const DAY_MS = 86_400_000;

interface RuleSpec {
  month: number; // 1-12
  week: number; // 1-4, or 5 for "last"
  dow: number; // 0=Sunday
  hour: number; // may exceed 24 — the anchor day plus a carry
  minute: number;
}

/** The two transition instants of a year, or null when the zone has no DST then. */
function transitionsForYear(y: number): { start: number; end: number } | null {
  const jan = Date.UTC(y, 0, 1);
  const jul = Date.UTC(y, 6, 1);
  const janOff = offsetAt(jan);
  const julOff = offsetAt(jul);
  if (janOff === julOff) return null;

  const springward = findTransition(jan, jul);
  const autumnward = findTransition(jul, Date.UTC(y + 1, 0, 1));
  if (springward === null || autumnward === null) return null;

  // Northern hemisphere: DST starts at the springward transition. Southern: the
  // reverse, and DST is the one running across January.
  return janOff < julOff
    ? { start: springward, end: autumnward }
    : { start: autumnward, end: springward };
}

/**
 * The transition's wall-clock reading in the offset in effect just before it —
 * which is the frame POSIX specifies the time in. Returned as a UTC-shifted
 * Date so the getUTC* accessors read local fields.
 */
function transitionWallClock(t: number): Date {
  return new Date(t + offsetAt(t - 60_000) * 60_000);
}

/** Day-of-month of the `week`th `dow` in a month; week 5 means the last one. */
function nthWeekdayOfMonth(year: number, month: number, week: number, dow: number): number {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const firstOccurrence = 1 + ((dow - first + 7) % 7);
  if (week < 5) return firstOccurrence + (week - 1) * 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let day = firstOccurrence;
  while (day + 7 <= daysInMonth) day += 7;
  return day;
}

/** What a rule resolves to in a given year, as a UTC-shifted wall clock. */
function resolveRule(spec: RuleSpec, year: number): number {
  const day = nthWeekdayOfMonth(year, spec.month, spec.week, spec.dow);
  return (
    Date.UTC(year, spec.month - 1, day) + spec.hour * 3_600_000 + spec.minute * 60_000
  );
}

/**
 * Encode one transition, choosing the anchor that survives 15 years of checking.
 * Returns null when no candidate reproduces the real transitions — better to
 * emit a fixed-offset zone than a rule that is confidently wrong.
 */
function encodeRule(year: number, which: 'start' | 'end'): string | null {
  const base = transitionsForYear(year);
  if (!base) return null;

  const local = transitionWallClock(base[which]);
  const month = local.getUTCMonth() + 1;
  const daysInMonth = new Date(Date.UTC(local.getUTCFullYear(), month, 0)).getUTCDate();

  // Anchor the rule on the transition day itself first, then walk backwards a
  // day at a time, carrying the difference into the hour field.
  for (let shift = 0; shift <= 6; shift++) {
    const anchor = new Date(local.getTime() - shift * DAY_MS);
    // The anchor has to name a weekday *of the same month* for M-notation to mean
    // anything; a shift that walks out of the month is not expressible.
    if (anchor.getUTCMonth() + 1 !== month) continue;

    const dom = anchor.getUTCDate();
    const ordinal = Math.floor((dom - 1) / 7) + 1;
    // "Last" and the plain ordinal can name the same day; try "last" first, since
    // that is what most real rules mean and it stays correct in 5-week months.
    const weeks = dom + 7 > daysInMonth ? [5, ordinal] : [ordinal];

    for (const week of weeks) {
      const spec: RuleSpec = {
        month,
        week,
        dow: anchor.getUTCDay(),
        hour: local.getUTCHours() + 24 * shift,
        minute: local.getUTCMinutes(),
      };
      if (ruleHolds(spec, which, year)) return formatRule(spec);
    }
  }
  return null;
}

/** True when `spec` reproduces every real transition in the next 15 years. */
function ruleHolds(spec: RuleSpec, which: 'start' | 'end', fromYear: number): boolean {
  let checked = 0;
  for (let y = fromYear; y < fromYear + 15; y++) {
    const t = transitionsForYear(y);
    if (!t) continue; // zone drops DST in a future year — nothing to contradict
    const actual = transitionWallClock(t[which]);
    if (resolveRule(spec, y) !== actual.getTime()) return false;
    checked++;
  }
  return checked > 0;
}

function formatRule(spec: RuleSpec): string {
  // 02:00 is the POSIX default and is left implicit.
  const time =
    spec.hour === 2 && spec.minute === 0
      ? ''
      : spec.minute
        ? `/${spec.hour}:${String(spec.minute).padStart(2, '0')}`
        : `/${spec.hour}`;
  return `M${spec.month}.${spec.week}.${spec.dow}${time}`;
}

/** POSIX offsets are west-positive, the opposite sign to everything else here. */
function posixOffset(eastMinutes: number): string {
  const west = -eastMinutes;
  const sign = west < 0 ? '-' : '';
  const abs = Math.abs(west);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m ? `${sign}${h}:${String(m).padStart(2, '0')}` : `${sign}${h}`;
}

/**
 * A zone abbreviation POSIX will accept. Intl gives "GMT"/"BST"/"EST", but for
 * zones without a letter abbreviation it gives things like "GMT+5:30", which is
 * not a valid TZ name. Those fall back to a placeholder: the name is decoration
 * — only the offset changes device behaviour, and nothing on the device ever
 * prints it.
 */
function abbreviation(t: number, fallback: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(
      new Date(t),
    );
    const name = parts.find(p => p.type === 'timeZoneName')?.value ?? '';
    if (/^[A-Za-z]{3,}$/.test(name)) return name;
  } catch {
    /* fall through */
  }
  return fallback;
}

/** First instant in (lo, hi] whose UTC offset differs from lo's, to the minute. */
function findTransition(lo: number, hi: number): number | null {
  const before = offsetAt(lo);
  if (offsetAt(hi) === before) return null;
  const MINUTE = 60_000;
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE) * MINUTE;
    if (mid <= lo) break;
    if (offsetAt(mid) === before) lo = mid;
    else hi = mid;
  }
  return hi;
}

