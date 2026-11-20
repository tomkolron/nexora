//! Command icons for the wall panel, drawn by the server so the panel's
//! firmware doesn't have to carry them: a new icon in the app only needs this
//! table, not a panel update.
//!
//! The SVG paths are the app's (shared/ui/src/components/CommandIcons.tsx);
//! keep the two in step. Each is rendered as an alpha mask (LVGL's A8: one
//! byte of coverage per pixel), which the panel tints with the command's
//! colour, and sent base64 in the layout.

use base64::Engine;
use resvg::{tiny_skia, usvg};

/// Edge of a rendered icon, in pixels.
pub const SIZE: u32 = 28;

fn body(name: &str) -> Option<&'static str> {
    Some(match name {
        "moon" => r#"<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>"#,
        "power" => r#"<path d="M12 3v9"/><path d="M7.5 6.4a8 8 0 1 0 9 0"/>"#,
        "bolt" => r#"<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>"#,
        "home" => r#"<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M9.5 20v-6h5v6"/>"#,
        "sun" => r#"<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>"#,
        "film" => r#"<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"/>"#,
        _ => return None,
    })
}

/// The icon as an A8 mask, `SIZE`×`SIZE`, row by row. None for an unknown name.
pub fn mask(name: &str) -> Option<Vec<u8>> {
    // A slightly heavier stroke than the app's 1.75: the panel is read from
    // across a room, at a small size.
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{SIZE}" height="{SIZE}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{}</svg>"##,
        body(name)?
    );
    let tree = usvg::Tree::from_str(&svg, &usvg::Options::default()).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(SIZE, SIZE)?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    // RGBA, premultiplied: the alpha byte is the coverage.
    Some(pixmap.data().chunks_exact(4).map(|p| p[3]).collect())
}

/// `mask` as base64, for the layout.
pub fn encoded(name: &str) -> Option<String> {
    mask(name).map(|m| base64::engine::general_purpose::STANDARD.encode(m))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_app_icon_renders_to_a_visible_mask() {
        for name in ["moon", "power", "bolt", "home", "sun", "film"] {
            let m = mask(name).unwrap_or_else(|| panic!("{name} didn't render"));
            assert_eq!(m.len(), (SIZE * SIZE) as usize);
            let inked = m.iter().filter(|&&a| a > 128).count();
            assert!(inked > 40, "{name} is nearly empty ({inked} px)");
            assert!(inked < (SIZE * SIZE / 2) as usize, "{name} is mostly filled ({inked} px)");
        }
    }

    #[test]
    fn an_unknown_icon_is_none() {
        assert!(mask("rocket").is_none());
    }
}
