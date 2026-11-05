//! Sunrise, sunset and civil twilight, computed locally from the home's
//! approximate location. The standard "sunrise equation" (a reduced form of
//! the NOAA solar calculator): accurate to about a minute below the polar
//! circles, which is far more than a porch light needs, and needs no network.

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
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

    fn morning(self) -> bool {
        matches!(self, SunEvent::Dawn | SunEvent::Sunrise)
    }
}

const J2000: f64 = 2_451_545.0;
const UNIX_EPOCH_JD: f64 = 2_440_587.5;

/// When `event` happens on the solar day of `date` (a local calendar date) at
/// `geo`. None when it doesn't happen that day: the sun stays up (midnight
/// sun) or down (polar night), or never gets that far below the horizon
/// (white nights, for dawn and dusk). A sunset at high latitudes can fall
/// after local midnight; the instant is still the right one.
pub fn sun_time(event: SunEvent, date: NaiveDate, geo: Geo) -> Option<DateTime<Utc>> {
    let epoch = NaiveDate::from_ymd_opt(2000, 1, 1)?;
    let n = (date - epoch).num_days() as f64;
    let rad = f64::to_radians;
    // Mean solar noon, in days since J2000 (longitude east positive).
    let j_star = n - geo.lng / 360.0;
    let m = (357.5291 + 0.985_600_28 * j_star).rem_euclid(360.0);
    let c = 1.9148 * rad(m).sin() + 0.0200 * rad(2.0 * m).sin() + 0.0003 * rad(3.0 * m).sin();
    let lambda = (m + c + 180.0 + 102.9372).rem_euclid(360.0);
    let transit = J2000 + j_star + 0.0053 * rad(m).sin() - 0.0069 * rad(2.0 * lambda).sin();
    let sin_d = rad(lambda).sin() * rad(23.4397).sin();
    let cos_d = sin_d.asin().cos();
    let phi = rad(geo.lat);
    let cos_w = (rad(event.altitude()).sin() - phi.sin() * sin_d) / (phi.cos() * cos_d);
    if !(-1.0..=1.0).contains(&cos_w) {
        return None;
    }
    let half_day = cos_w.acos().to_degrees() / 360.0;
    let jd = if event.morning() { transit - half_day } else { transit + half_day };
    let secs = ((jd - UNIX_EPOCH_JD) * 86_400.0).round() as i64;
    Utc.timestamp_opt(secs, 0).single()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;
    use chrono_tz::Tz;

    fn local(event: SunEvent, date: &str, geo: Geo, tz: Tz) -> Option<(u32, u32)> {
        let d = NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap();
        sun_time(event, d, geo).map(|t| {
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
        assert_eq!(sun_time(SunEvent::Sunset, d("2026-06-21"), tromso), None);
        assert_eq!(sun_time(SunEvent::Sunrise, d("2026-12-21"), tromso), None);
        // White nights in Trondheim: the sun sets, but never gets 6° below.
        let trd = Geo { lat: 63.4, lng: 10.4 };
        assert!(sun_time(SunEvent::Sunset, d("2026-06-21"), trd).is_some());
        assert_eq!(sun_time(SunEvent::Dusk, d("2026-06-21"), trd), None);
    }

    #[test]
    fn rounds_coordinates_to_about_ten_km() {
        assert_eq!(round_coord(32.0853), 32.1);
        assert_eq!(round_coord(-77.0369), -77.0);
    }
}
