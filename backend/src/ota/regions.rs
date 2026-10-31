//! Managed-region merge engine.
//!
//! A device's canonical sketch is a normal Arduino `.ino` in which the
//! auto-generated parts live inside sentinel-delimited **managed regions**:
//!
//! ```text
//! // >>> nexora:managed id=setup
//!   dev.addToggle("led", 4, false);
//!   dev.begin();
//! // <<< nexora:managed id=setup
//! ```
//!
//! Everything *outside* a managed region is user-owned and preserved verbatim.
//! `merge()` rewrites only the bodies of managed regions from freshly generated
//! content, so adding/removing a component never disturbs the user's own code —
//! and because the editor makes managed regions read-only, edits can't collide.

pub const OPEN_PREFIX: &str = "// >>> nexora:managed id=";
pub const CLOSE_PREFIX: &str = "// <<< nexora:managed id=";

/// A freshly-generated managed region: its stable id and body (without sentinels).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Region {
    pub id: String,
    pub body: String,
}

impl Region {
    pub fn new(id: impl Into<String>, body: impl Into<String>) -> Self {
        Region {
            id: id.into(),
            body: body.into(),
        }
    }
}

/// Wrap a body in its open/close sentinels (no trailing newline).
pub fn wrap(id: &str, body: &str) -> String {
    if body.is_empty() {
        format!("{OPEN_PREFIX}{id}\n{CLOSE_PREFIX}{id}")
    } else {
        format!("{OPEN_PREFIX}{id}\n{body}\n{CLOSE_PREFIX}{id}")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Span {
    /// User-owned text, preserved verbatim (includes its own trailing newline).
    User(String),
    /// A managed region: the id and the raw body between the sentinels.
    Managed { id: String, body: String },
}

fn open_id(line: &str) -> Option<&str> {
    line.trim_start()
        .strip_prefix(OPEN_PREFIX)
        .map(|s| s.trim())
}
fn close_id(line: &str) -> Option<&str> {
    line.trim_start()
        .strip_prefix(CLOSE_PREFIX)
        .map(|s| s.trim())
}

/// Split a source file into an ordered list of user / managed spans.
/// Unterminated open sentinels are treated as user text (defensive).
fn parse(source: &str) -> Vec<Span> {
    let lines: Vec<&str> = source.split('\n').collect();
    let mut spans: Vec<Span> = Vec::new();
    let mut user_buf: Vec<&str> = Vec::new();
    let mut i = 0;

    let flush_user = |buf: &mut Vec<&str>, spans: &mut Vec<Span>| {
        if !buf.is_empty() {
            spans.push(Span::User(buf.join("\n")));
            buf.clear();
        }
    };

    while i < lines.len() {
        if let Some(id) = open_id(lines[i]) {
            // Find the matching close sentinel with the same id.
            let mut j = i + 1;
            let mut body: Vec<&str> = Vec::new();
            let mut closed = false;
            while j < lines.len() {
                if close_id(lines[j]) == Some(id) {
                    closed = true;
                    break;
                }
                body.push(lines[j]);
                j += 1;
            }
            if closed {
                flush_user(&mut user_buf, &mut spans);
                spans.push(Span::Managed {
                    id: id.to_string(),
                    body: body.join("\n"),
                });
                i = j + 1;
                continue;
            }
            // No matching close — fall through and treat the open line as user text.
        }
        user_buf.push(lines[i]);
        i += 1;
    }
    flush_user(&mut user_buf, &mut spans);
    spans
}

fn render_spans(spans: &[Span]) -> String {
    spans
        .iter()
        .map(|s| match s {
            Span::User(t) => t.clone(),
            Span::Managed { id, body } => wrap(id, body),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Ids of the managed regions present in `source`, in order.
pub fn managed_ids(source: &str) -> Vec<String> {
    parse(source)
        .into_iter()
        .filter_map(|s| match s {
            Span::Managed { id, .. } => Some(id),
            _ => None,
        })
        .collect()
}

/// Reconcile a user-edited source with freshly generated regions, **preserving
/// user edits**. This is the conflict-free "Sync components" operation:
///
/// - `structural(id)` regions (mechanical/credential content) are replaced in place.
/// - Component regions absent from the source are inserted at their anchor.
/// - Managed component regions whose component is gone (id not in `regions`) are removed.
/// - Every other managed region and all user text is left byte-for-byte intact.
///
/// Idempotent when the generated set is stable.
pub fn sync(source: &str, regions: &[Region], structural: impl Fn(&str) -> bool) -> String {
    let gen_ids: std::collections::HashSet<&str> =
        regions.iter().map(|r| r.id.as_str()).collect();
    let mut spans = parse(source);

    // 1. Replace structural bodies in place.
    for span in spans.iter_mut() {
        if let Span::Managed { id, body } = span {
            if structural(id) {
                if let Some(r) = regions.iter().find(|r| &r.id == id) {
                    *body = r.body.clone();
                }
            }
        }
    }

    // 2. Drop managed regions that are no longer generated — a deleted component,
    //    or a schedule the user emptied out. Structural-ness is deliberately not
    //    consulted here: it says *how* a region is updated, not whether it still
    //    belongs. (The always-present structural ids are in `regions` anyway.)
    spans.retain(|s| match s {
        Span::Managed { id, .. } => gen_ids.contains(id.as_str()),
        Span::User(_) => true,
    });

    // 3. Insert any generated region not already present.
    let present: std::collections::HashSet<String> = spans
        .iter()
        .filter_map(|s| match s {
            Span::Managed { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect();
    for r in regions {
        if !present.contains(&r.id) {
            insert_region(&mut spans, r);
        }
    }

    render_spans(&spans)
}

/// Replace one managed region's body, leaving everything else byte-for-byte
/// as it is (no region is added or dropped). Builds use it to put the current
/// login into a saved sketch.
pub fn replace_region(source: &str, id: &str, body: &str) -> String {
    let mut spans = parse(source);
    for span in spans.iter_mut() {
        if let Span::Managed { id: sid, body: b } = span {
            if sid == id {
                *b = body.to_string();
            }
        }
    }
    render_spans(&spans)
}

/// Anchor a not-yet-present region. Setup-scoped regions (`clock`, `bringup`,
/// `cs:*`) go inside `void setup() {` (everything lands just before `bringup`,
/// which is where `dev.begin()` lives); everything else goes just before
/// `void setup(`. Falls back to appending.
fn insert_region(spans: &mut Vec<Span>, r: &Region) {
    let new = Span::Managed {
        id: r.id.clone(),
        body: r.body.clone(),
    };
    let setup_scoped = r.id == "bringup"
        || r.id == "clock"
        || r.id.starts_with("cs:")
        || r.id.starts_with("cst:");

    if setup_scoped {
        // Prefer inserting right before the `bringup` region so registrations run
        // before device bring-up.
        if r.id != "bringup" {
            if let Some(idx) = spans
                .iter()
                .position(|s| matches!(s, Span::Managed { id, .. } if id == "bringup"))
            {
                spans.insert(idx, new);
                return;
            }
        }
        // Otherwise splice in just after `void setup() {`.
        for idx in 0..spans.len() {
            if let Span::User(text) = &spans[idx] {
                if let Some(pos) = text.find("void setup(") {
                    if let Some(brace) = text[pos..].find('{') {
                        let cut = pos + brace + 1;
                        let (before, after) = text.split_at(cut);
                        let before = before.to_string();
                        let after = after.to_string();
                        spans.splice(idx..=idx, [Span::User(before), new, Span::User(after)]);
                        return;
                    }
                }
            }
        }
    } else {
        // Top-of-file regions: insert before the user span that introduces setup().
        for idx in 0..spans.len() {
            if let Span::User(text) = &spans[idx] {
                if text.contains("void setup(") {
                    spans.insert(idx, new);
                    return;
                }
            }
        }
    }
    spans.push(new);
}

/// Rewrites the body of managed region `id` with `f`, leaving everything else
/// byte-for-byte intact. None if the source has no such region.
pub fn map_body(source: &str, id: &str, f: impl FnOnce(&str) -> String) -> Option<String> {
    let mut spans = parse(source);
    let body = spans.iter_mut().find_map(|s| match s {
        Span::Managed { id: rid, body } if rid == id => Some(body),
        _ => None,
    })?;
    *body = f(body);
    Some(render_spans(&spans))
}

/// Validate that every managed open sentinel has a matching close with the same
/// id, and nesting is flat. Used to reject corrupt saves from the editor.
pub fn validate_balanced(source: &str) -> Result<(), String> {
    let mut open: Option<&str> = None;
    for (n, line) in source.split('\n').enumerate() {
        if let Some(id) = open_id(line) {
            if let Some(prev) = open {
                return Err(format!(
                    "line {}: managed region '{id}' opened before '{prev}' was closed",
                    n + 1
                ));
            }
            open = Some(id);
        } else if let Some(id) = close_id(line) {
            match open {
                Some(o) if o == id => open = None,
                Some(o) => {
                    return Err(format!(
                        "line {}: close for '{id}' but '{o}' is open",
                        n + 1
                    ));
                }
                None => {
                    return Err(format!("line {}: close for '{id}' with none open", n + 1));
                }
            }
        }
    }
    match open {
        Some(id) => Err(format!("managed region '{id}' is never closed")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn structural(id: &str) -> bool {
        matches!(id, "includes" | "identity" | "bringup")
    }

    // Source seeded with a led toggle, then hand-edited by the user (both inside a
    // generated region and in their own code).
    const SRC: &str = "\
// >>> nexora:managed id=includes
#include <Old.h>
// <<< nexora:managed id=includes

// my helper
void helper() {}

void setup() {
  // >>> nexora:managed id=cs:led
  dev.addToggle(\"led\", 4);  // user tweaked this line
  // <<< nexora:managed id=cs:led
  // >>> nexora:managed id=bringup
  dev.begin();
  // <<< nexora:managed id=bringup
  myCustomInit();
}
";

    #[test]
    fn sync_preserves_edited_component_region() {
        // Regenerated led body differs, but sync must NOT overwrite the user's edit.
        let regs = vec![
            Region::new("includes", "#include <New.h>"),
            Region::new("cs:led", "  dev.addToggle(\"led\", 4);"),
            Region::new("bringup", "  dev.enableLan();\n  dev.begin();"),
        ];
        let out = sync(SRC, &regs, structural);
        assert!(out.contains("// user tweaked this line"), "component edit kept");
        assert!(out.contains("#include <New.h>"), "structural includes refreshed");
        assert!(!out.contains("#include <Old.h>"));
        assert!(out.contains("dev.enableLan();"), "structural bringup refreshed");
        assert!(out.contains("void helper() {}") && out.contains("myCustomInit();"));
    }

    #[test]
    fn sync_adds_new_component_without_touching_others() {
        let regs = vec![
            Region::new("includes", "#include <Old.h>"),
            Region::new("cs:led", "  dev.addToggle(\"led\", 9);"), // regen differs
            Region::new("cs:fan", "  dev.addDimmer(\"fan\", 7);"), // NEW
            Region::new("bringup", "  dev.begin();"),
        ];
        let out = sync(SRC, &regs, structural);
        assert!(out.contains("dev.addDimmer(\"fan\", 7);"), "new component inserted");
        assert!(out.contains("// user tweaked this line"), "existing edit untouched");
        // new registration lands before bringup
        assert!(out.find("dev.addDimmer").unwrap() < out.find("dev.begin();").unwrap());
    }

    #[test]
    fn sync_removes_deleted_component() {
        let regs = vec![
            Region::new("includes", "#include <Old.h>"),
            Region::new("bringup", "  dev.begin();"),
        ];
        let out = sync(SRC, &regs, structural);
        assert!(!out.contains("dev.addToggle"), "deleted component region removed");
        assert!(out.contains("myCustomInit();"), "user code kept");
    }

    #[test]
    fn sync_is_idempotent() {
        let regs = vec![
            Region::new("includes", "#include <Old.h>"),
            Region::new("cs:led", "  dev.addToggle(\"led\", 4);"),
            Region::new("bringup", "  dev.begin();"),
        ];
        let once = sync(SRC, &regs, structural);
        let twice = sync(&once, &regs, structural);
        assert_eq!(once, twice);
    }

    #[test]
    fn sync_leaves_sentinel_free_custom_file_untouched() {
        let src = "int main() { return 0; }\n";
        assert_eq!(sync(src, &[], structural), src);
    }

    #[test]
    fn validate_balanced_ok_and_errors() {
        assert!(validate_balanced(SRC).is_ok());
        assert!(validate_balanced("// >>> nexora:managed id=x\nfoo").is_err());
        assert!(validate_balanced("// <<< nexora:managed id=x").is_err());
    }
}
