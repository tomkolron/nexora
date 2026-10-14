//! Sun elevation, computed locally.
//!
//! Whether the sun is up is a function of date, time and coordinates — a few
//! lines of arithmetic. Reaching for a cloud API would add a network dependency,
//! an API key, a rate limit and a failure mode to an automation whose entire job
//! is to work reliably at the moment someone walks through the door.
//!
//! Implements the NOAA solar position equations, accurate to well within a
//! degree, which is far finer than the horizon test needs.

use chrono::{DateTime, Datelike, Timelike, Utc};
use std::f64::consts::PI;

/// The sun's elevation above the horizon, in degrees. Negative means below.
pub fn sun_elevation_deg(lat: f64, lon: f64, when: DateTime<Utc>) -> f64 {
    let day_of_year = when.ordinal() as f64;
    let hour = when.hour() as f64 + when.minute() as f64 / 60.0 + when.second() as f64 / 3600.0;

    // Fractional year, radians.
    let gamma = (2.0 * PI / 365.0) * (day_of_year - 1.0 + (hour - 12.0) / 24.0);

    // Equation of time, minutes.
    let eqtime = 229.18
        * (0.000075 + 0.001868 * gamma.cos()
            - 0.032077 * gamma.sin()
            - 0.014615 * (2.0 * gamma).cos()
            - 0.040849 * (2.0 * gamma).sin());

    // Solar declination, radians.
    let decl = 0.006918 - 0.399912 * gamma.cos() + 0.070257 * gamma.sin()
        - 0.006758 * (2.0 * gamma).cos()
        + 0.000907 * (2.0 * gamma).sin()
        - 0.002697 * (3.0 * gamma).cos()
        + 0.00148 * (3.0 * gamma).sin();

    // True solar time. `when` is UTC, so there is no timezone term — which also
    // means no timezone database and no DST edge cases.
    let true_solar_time = hour * 60.0 + eqtime + 4.0 * lon;
    let hour_angle = (true_solar_time / 4.0) - 180.0;

    let lat_r = lat.to_radians();
    let ha_r = hour_angle.to_radians();
    let cos_zenith =
        (lat_r.sin() * decl.sin() + lat_r.cos() * decl.cos() * ha_r.cos()).clamp(-1.0, 1.0);

    90.0 - cos_zenith.acos().to_degrees()
}

/// Whether the sun is below the horizon.
pub fn is_dark(lat: f64, lon: f64, when: DateTime<Utc>) -> bool {
    sun_elevation_deg(lat, lon, when) < 0.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    /// At solstice the noon elevation is 90 − |latitude| ± the axial tilt, which
    /// makes these checkable without trusting the implementation.
    #[test]
    fn solstice_noon_elevations_match_the_geometry() {
        let summer = sun_elevation_deg(51.5, 0.0, utc(2026, 6, 21, 12, 0));
        assert!(
            (summer - 61.9).abs() < 1.5,
            "London midsummer noon should be ~61.9°, got {summer}"
        );

        let winter = sun_elevation_deg(51.5, 0.0, utc(2026, 12, 21, 12, 0));
        assert!(
            (winter - 15.1).abs() < 1.5,
            "London midwinter noon should be ~15.1°, got {winter}"
        );
    }

    /// Not exactly 90°: the equation of time puts true solar noon at Greenwich
    /// around 12:07 UTC in late March, so 12:00 is a couple of degrees short.
    #[test]
    fn the_sun_is_almost_overhead_at_the_equator_at_equinox_noon() {
        let e = sun_elevation_deg(0.0, 0.0, utc(2026, 3, 20, 12, 0));
        assert!((87.0..=90.0).contains(&e), "expected just under 90°, got {e}");
    }

    #[test]
    fn midnight_is_dark_and_midday_is_not() {
        assert!(is_dark(51.5, 0.0, utc(2026, 6, 21, 0, 0)));
        assert!(!is_dark(51.5, 0.0, utc(2026, 6, 21, 12, 0)));
    }

    /// The longitude term must actually move solar noon, otherwise every
    /// location east or west of Greenwich gets the wrong answer near sunset —
    /// exactly when this gate is consulted.
    #[test]
    fn longitude_shifts_solar_noon() {
        // 18:00 UTC: past sunset in London midwinter, still daylight in Denver.
        let when = utc(2026, 12, 21, 18, 0);
        assert!(is_dark(51.5, -0.12, when), "London should be dark at 18:00 UTC");
        assert!(
            !is_dark(39.74, -104.99, when),
            "Denver is at 11:00 local — the longitude term was ignored"
        );
    }

    /// Polar night: the sun never rises, so the gate must hold all day rather
    /// than tracking a sunrise that does not happen.
    #[test]
    fn polar_night_stays_dark_around_the_clock() {
        for h in [0, 6, 12, 18] {
            assert!(
                is_dark(78.0, 15.0, utc(2026, 12, 21, h, 0)),
                "Svalbard should be dark at {h}:00 in midwinter"
            );
        }
    }

    #[test]
    fn southern_hemisphere_seasons_are_inverted() {
        // Sydney: December is summer.
        let dec = sun_elevation_deg(-33.87, 151.21, utc(2026, 12, 21, 1, 0));
        let jun = sun_elevation_deg(-33.87, 151.21, utc(2026, 6, 21, 1, 0));
        assert!(
            dec > jun,
            "December noon ({dec}) should be higher than June ({jun}) in Sydney"
        );
    }
}
