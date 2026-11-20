//! Command icons for the wall panel, drawn by the server so the panel's
//! firmware doesn't have to carry them: a new icon in the app only needs this
//! table, not a panel update.
//!
//! The SVG paths are the app's: its command icons
//! (shared/ui/src/components/CommandIcons.tsx) and the Lucide icons its tiles
//! use (DeviceWidget.tsx); keep them in step. Each is rendered as an alpha mask (LVGL's A8: one
//! byte of coverage per pixel), which the panel tints with the command's
//! colour, and sent base64 in the layout.

use base64::Engine;
use resvg::{tiny_skia, usvg};

/// Edge of a rendered command icon, in pixels.
pub const SIZE: u32 = 28;
/// Edge of a rendered tile icon (in the tile's 36 px chip).
pub const TILE_SIZE: u32 = 20;

fn body(name: &str) -> Option<&'static str> {
    Some(match name {
        "moon" => r#"<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>"#,
        "power" => r#"<path d="M12 3v9"/><path d="M7.5 6.4a8 8 0 1 0 9 0"/>"#,
        "bolt" => r#"<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>"#,
        "home" => r#"<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M9.5 20v-6h5v6"/>"#,
        "sun" => r#"<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>"#,
        "film" => r#"<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"/>"#,
        // Lucide, as the app's tiles draw them.
        "lightbulb" => r#"<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>"#,
        "plug" => r#"<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>"#,
        "fan" => r#"<path d="M10.827 16.379a6.082 6.082 0 0 1-8.618-7.002l5.412 1.45a6.082 6.082 0 0 1 7.002-8.618l-1.45 5.412a6.082 6.082 0 0 1 8.618 7.002l-5.412-1.45a6.082 6.082 0 0 1-7.002 8.618l1.45-5.412Z"/><path d="M12 12v.01"/>"#,
        "flame" => r#"<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>"#,
        "air-vent" => r#"<path d="M18 17.5a2.5 2.5 0 1 1-4 2.03V12"/><path d="M6 12H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 8h12"/><path d="M6.6 15.572A2 2 0 1 0 10 17v-5"/>"#,
        "tv" => r#"<path d="m17 2-5 5-5-5"/><rect width="20" height="15" x="2" y="7" rx="2"/>"#,
        "activity" => r#"<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>"#,
        _ => return None,
    })
}

/// The icon a tile shows, as the app's DeviceWidget picks it.
pub fn tile_icon(component_type: &str, label: &str) -> &'static str {
    let l = label.to_lowercase();
    match component_type {
        "toggle" if l.contains("fan") => "fan",
        "toggle" if ["plug", "socket", "outlet"].iter().any(|w| l.contains(w)) => "plug",
        "toggle" if l.contains("heat") || l.contains("boiler") => "flame",
        "ac" => "air-vent",
        "tv" => "tv",
        "sensor" | "gauge" => "activity",
        _ => "lightbulb",
    }
}

/// The icon as an A8 mask, `size`×`size`, row by row. None for an unknown name.
pub fn mask(name: &str, size: u32) -> Option<Vec<u8>> {
    // A slightly heavier stroke than the app's 1.75: the panel is read from
    // across a room, at a small size.
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{}</svg>"##,
        body(name)?
    );
    let tree = usvg::Tree::from_str(&svg, &usvg::Options::default()).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(size, size)?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    // RGBA, premultiplied: the alpha byte is the coverage.
    Some(pixmap.data().chunks_exact(4).map(|p| p[3]).collect())
}

/// `mask` as base64, for the layout.
pub fn encoded(name: &str, size: u32) -> Option<String> {
    mask(name, size).map(|m| base64::engine::general_purpose::STANDARD.encode(m))
}

#[cfg(test)]
fn tiles_all_render() -> bool {
    ["toggle", "dimmer", "rgb", "ac", "tv", "sensor", "gauge"]
        .iter()
        .all(|t| mask(tile_icon(t, ""), TILE_SIZE).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_app_icon_renders_to_a_visible_mask() {
        let commands = ["moon", "power", "bolt", "home", "sun", "film"];
        let tiles = ["lightbulb", "plug", "fan", "flame", "air-vent", "tv", "activity"];
        for (names, size, min) in [(&commands[..], SIZE, 40), (&tiles[..], TILE_SIZE, 15)] {
            for name in names {
                let m = mask(name, size).unwrap_or_else(|| panic!("{name} didn't render"));
                assert_eq!(m.len(), (size * size) as usize);
                let inked = m.iter().filter(|&&a| a > 128).count();
                assert!(inked > min, "{name} is nearly empty ({inked} px)");
                assert!(inked < (size * size / 2) as usize, "{name} is mostly filled ({inked} px)");
            }
        }
    }

    #[test]
    fn tiles_pick_their_icon_like_the_app() {
        assert_eq!(tile_icon("toggle", "Ceiling Fan"), "fan");
        assert_eq!(tile_icon("toggle", "Desk socket"), "plug");
        assert_eq!(tile_icon("toggle", "Boiler"), "flame");
        assert_eq!(tile_icon("toggle", "Lamp"), "lightbulb");
        assert_eq!(tile_icon("dimmer", "Fan light"), "lightbulb");
        assert_eq!(tile_icon("ac", "AC"), "air-vent");
        assert_eq!(tile_icon("gauge", "Temp"), "activity");
        assert!(tiles_all_render());
    }

    #[test]
    fn an_unknown_icon_is_none() {
        assert!(mask("rocket", SIZE).is_none());
    }
}
