//! Sunrise, sunset and civil twilight, computed locally from the home's
//! approximate location. The standard "sunrise equation" (a reduced form of
//! the NOAA solar calculator): accurate to about a minute below the polar
//! circles, which is far more than a porch light needs, and needs no network.

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

/// A home's location, rounded to [`round_coord`] before it is stored.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geo {
    pub lat: f64,
    pub lng: f64,
}

/// Coordinates are kept to one decimal (~10 km): sunset moves by about 4 min
/// per degree of longitude, so this costs under half a minute and keeps the
/// exact address out of the database.
pub fn round_coord(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SunEvent {
    /// Civil dawn: the sun 6° below the horizon, morning.
    Dawn,
    Sunrise,
    Sunset,
    /// Civil dusk: the sun 6° below the horizon, evening.
    Dusk,
}

impl SunEvent {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "dawn" => Some(SunEvent::Dawn),
            "sunrise" => Some(SunEvent::Sunrise),
            "sunset" => Some(SunEvent::Sunset),
            "dusk" => Some(SunEvent::Dusk),
            _ => None,
        }
    }

    fn altitude(self) -> f64 {
        match self {
            // Refraction plus the sun's radius.
            SunEvent::Sunrise | SunEvent::Sunset => -0.833,
            SunEvent::Dawn | SunEvent::Dusk => -6.0,
        }
    }

    pub fn morning(self) -> bool {
        matches!(self, SunEvent::Dawn | SunEvent::Sunrise)
    }
}

const J2000: f64 = 2_451_545.0;
const UNIX_EPOCH_JD: f64 = 2_440_587.5;

/// What a sun event does on a given day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Sun {
    At(DateTime<Utc>),
    /// The sun stays above the event's altitude all day: midnight sun (for
    /// sunrise/sunset) or white nights (for dawn/dusk).
    AlwaysAbove,
    /// The sun stays below it all day: polar night.
    AlwaysBelow,
}

/// Solar noon (Julian date) and the sun's declination (sin, cos) for the
/// solar day `n` days after 2000-01-01 at `geo`.
fn solar_day(n: f64, geo: Geo) -> (f64, f64, f64) {
    let rad = f64::to_radians;
    // Mean solar noon, in days since J2000 (longitude east positive).
    let j_star = n - geo.lng / 360.0;
    let m = (357.5291 + 0.985_600_28 * j_star).rem_euclid(360.0);
    let c = 1.9148 * rad(m).sin() + 0.0200 * rad(2.0 * m).sin() + 0.0003 * rad(3.0 * m).sin();
    let lambda = (m + c + 180.0 + 102.9372).rem_euclid(360.0);
    let transit = J2000 + j_star + 0.0053 * rad(m).sin() - 0.0069 * rad(2.0 * lambda).sin();
    let sin_d = rad(lambda).sin() * rad(23.4397).sin();
    (transit, sin_d, sin_d.asin().cos())
}

fn jd_to_utc(jd: f64) -> Option<DateTime<Utc>> {
    Utc.timestamp_opt(((jd - UNIX_EPOCH_JD) * 86_400.0).round() as i64, 0).single()
}

/// `event` on local calendar date `date` in `tz` at `geo`. The solar day is
/// the one whose noon falls on that local date, so zones far from their
/// longitude (Samoa, Kiribati: UTC+13/+14 west of the date line) get the
/// right day. A sunset at high latitudes can still fall after local midnight;
/// the instant is the right one.
pub fn sun_event(event: SunEvent, date: NaiveDate, geo: Geo, tz: &Tz) -> Sun {
    let Some(epoch) = NaiveDate::from_ymd_opt(2000, 1, 1) else { return Sun::AlwaysBelow };
    let n0 = (date - epoch).num_days() as f64;
    let pick = [n0, n0 - 1.0, n0 + 1.0]
        .into_iter()
        .map(|n| solar_day(n, geo))
        .find(|(transit, ..)| jd_to_utc(*transit).is_some_and(|t| t.with_timezone(tz).date_naive() == date))
        .unwrap_or_else(|| solar_day(n0, geo));
    let (transit, sin_d, cos_d) = pick;
    let phi = geo.lat.to_radians();
    let cos_w = (event.altitude().to_radians().sin() - phi.sin() * sin_d) / (phi.cos() * cos_d);
    if cos_w > 1.0 {
        return Sun::AlwaysBelow;
    }
    if cos_w < -1.0 {
        return Sun::AlwaysAbove;
    }
    let half_day = cos_w.acos().to_degrees() / 360.0;
    let jd = if event.morning() { transit - half_day } else { transit + half_day };
    jd_to_utc(jd).map_or(Sun::AlwaysBelow, Sun::At)
}

/// The instant of `event` on local date `date`, or None on a day it doesn't
/// happen (midnight sun, polar night, white nights for dawn and dusk).
pub fn sun_time(event: SunEvent, date: NaiveDate, geo: Geo, tz: &Tz) -> Option<DateTime<Utc>> {
    match sun_event(event, date, geo, tz) {
        Sun::At(t) => Some(t),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn local(event: SunEvent, date: &str, geo: Geo, tz: Tz) -> Option<(u32, u32)> {
        let d = NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap();
        sun_time(event, d, geo, &tz).map(|t| {
            let l = t.with_timezone(&tz);
            (l.hour(), l.minute())
        })
    }

    fn close(got: Option<(u32, u32)>, want: (u32, u32)) {
        let (g, w) = (got.unwrap(), want);
        let diff = (g.0 * 60 + g.1) as i32 - (w.0 * 60 + w.1) as i32;
        assert!(diff.abs() <= 2, "got {g:?}, want about {w:?}");
    }

    #[test]
    fn washington_midsummer() {
        // Published: sunrise 5:42, sunset 20:37, dawn 5:10, dusk 21:10 (EDT).
        let dc = Geo { lat: 38.907, lng: -77.037 };
        let ny = Tz::America__New_York;
        close(local(SunEvent::Sunrise, "2026-06-21", dc, ny), (5, 42));
        close(local(SunEvent::Sunset, "2026-06-21", dc, ny), (20, 37));
        close(local(SunEvent::Dawn, "2026-06-21", dc, ny), (5, 10));
        close(local(SunEvent::Dusk, "2026-06-21", dc, ny), (21, 10));
    }

    #[test]
    fn tel_aviv_winter_and_sydney_summer() {
        let tlv = Geo { lat: 32.1, lng: 34.8 };
        // Published: sunrise 6:37, sunset 16:39 (IST) on 21 Dec.
        close(local(SunEvent::Sunrise, "2026-12-21", tlv, Tz::Asia__Jerusalem), (6, 37));
        close(local(SunEvent::Sunset, "2026-12-21", tlv, Tz::Asia__Jerusalem), (16, 39));
        // Southern hemisphere, east of Greenwich: 5:42 / 20:05 (AEDT).
        let syd = Geo { lat: -33.9, lng: 151.2 };
        close(local(SunEvent::Sunrise, "2026-12-21", syd, Tz::Australia__Sydney), (5, 42));
        close(local(SunEvent::Sunset, "2026-12-21", syd, Tz::Australia__Sydney), (20, 5));
    }

    #[test]
    fn polar_days_have_no_sunset() {
        let tromso = Geo { lat: 69.6, lng: 19.0 };
        let d = |s| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        // Midnight sun and polar night.
        let oslo = Tz::Europe__Oslo;
        assert_eq!(sun_event(SunEvent::Sunset, d("2026-06-21"), tromso, &oslo), Sun::AlwaysAbove);
        assert_eq!(sun_event(SunEvent::Sunrise, d("2026-12-21"), tromso, &oslo), Sun::AlwaysBelow);
        // White nights in Trondheim: the sun sets, but never gets 6° below.
        let trd = Geo { lat: 63.4, lng: 10.4 };
        assert!(sun_time(SunEvent::Sunset, d("2026-06-21"), trd, &oslo).is_some());
        assert_eq!(sun_event(SunEvent::Dusk, d("2026-06-21"), trd, &oslo), Sun::AlwaysAbove);
    }

    #[test]
    fn zones_far_from_their_longitude_get_the_right_day() {
        // Kiritimati: 157°W but UTC+14. Sunset on local Monday 2 Nov 2026 must
        // fall on that Monday evening, not on Tuesday.
        let kiri = Geo { lat: 1.9, lng: -157.4 };
        let tz = Tz::Pacific__Kiritimati;
        let d = NaiveDate::from_ymd_opt(2026, 11, 2).unwrap();
        let t = sun_time(SunEvent::Sunset, d, kiri, &tz).unwrap().with_timezone(&tz);
        assert_eq!(t.date_naive(), d);
        assert!((17..=19).contains(&t.hour()), "{t}");
        // Apia, Samoa (172°W, UTC+13).
        let apia = Geo { lat: -13.8, lng: -171.8 };
        let tz = Tz::Pacific__Apia;
        let t = sun_time(SunEvent::Sunrise, d, apia, &tz).unwrap().with_timezone(&tz);
        assert_eq!(t.date_naive(), d);
        assert!((5..=7).contains(&t.hour()), "{t}");
    }

    #[test]
    fn rounds_coordinates_to_about_ten_km() {
        assert_eq!(round_coord(32.0853), 32.1);
        assert_eq!(round_coord(-77.0369), -77.0);
    }
}
