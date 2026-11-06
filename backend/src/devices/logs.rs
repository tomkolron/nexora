//! The last lines each device published on its `log` topic (its system info
//! when asked over `debug`, and whatever else the firmware logs), kept in
//! memory for the monitoring panel. Gone when the server restarts: this is
//! for looking at a device now, not a history (that's health's device_events).

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use chrono::NaiveDateTime;
use serde::Serialize;

/// Lines kept per device, and at most this many bytes of them, so the whole
/// buffer stays under MAX_DEVICES × MAX_BYTES (80 MB) however chatty devices are.
pub const LINES_PER_DEVICE: usize = 200;
pub const MAX_BYTES: usize = 16 * 1024;
/// Longer lines are cut to this many characters.
const MAX_LINE: usize = 1000;
/// Devices kept; past this the one that logged least recently is dropped (a
/// linear scan, only once the map is full: microseconds at this size).
const MAX_DEVICES: usize = 5_000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LogLine {
    pub at: NaiveDateTime,
    pub text: String,
}

struct Buffer {
    lines: VecDeque<LogLine>,
    bytes: usize,
    last: NaiveDateTime,
}

static LOGS: Mutex<Option<HashMap<String, Buffer>>> = Mutex::new(None);

/// Keyed by home too, so a device id reused in another home doesn't show the
/// old one's lines.
fn key(home_id: &str, device_id: &str) -> String {
    format!("{home_id}/{device_id}")
}

pub fn record(home_id: &str, device_id: &str, text: &str, at: NaiveDateTime) {
    let text: String = text.chars().take(MAX_LINE).collect();
    let mut guard = LOGS.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    let k = key(home_id, device_id);
    if !map.contains_key(&k) && map.len() >= MAX_DEVICES {
        if let Some(oldest) = map.iter().min_by_key(|(_, b)| b.last).map(|(k, _)| k.clone()) {
            map.remove(&oldest);
        }
    }
    let buf = map.entry(k).or_insert_with(|| Buffer { lines: VecDeque::new(), bytes: 0, last: at });
    buf.bytes += text.len();
    buf.lines.push_back(LogLine { at, text });
    while buf.lines.len() > LINES_PER_DEVICE || (buf.bytes > MAX_BYTES && buf.lines.len() > 1) {
        if let Some(old) = buf.lines.pop_front() {
            buf.bytes -= old.text.len();
        }
    }
    buf.last = at;
}

/// Oldest first.
pub fn lines(home_id: &str, device_id: &str) -> Vec<LogLine> {
    LOGS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(&key(home_id, device_id)))
        .map(|b| b.lines.iter().cloned().collect())
        .unwrap_or_default()
}

/// Called from inside the delete's transaction: if it rolls back, the device
/// just starts with an empty log, which is all a restart would do anyway.
pub fn forget(home_id: &str, device_id: &str) {
    if let Some(m) = LOGS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.remove(&key(home_id, device_id));
    }
}

/// Every device of a home that's being deleted.
pub fn forget_home(home_id: &str) {
    let prefix = format!("{home_id}/");
    if let Some(m) = LOGS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.retain(|k, _| !k.starts_with(&prefix));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_lines() {
        let at = chrono::Utc::now().naive_utc();
        for i in 0..LINES_PER_DEVICE + 5 {
            record("h-test", "d-test", &format!("line {i}"), at);
        }
        let l = lines("h-test", "d-test");
        assert_eq!(l.len(), LINES_PER_DEVICE);
        assert_eq!(l[0].text, "line 5");
        assert!(lines("other", "d-test").is_empty());
        forget("h-test", "d-test");
        assert!(lines("h-test", "d-test").is_empty());
    }

    #[test]
    fn a_chatty_device_is_held_to_its_byte_budget() {
        let at = chrono::Utc::now().naive_utc();
        let long = "x".repeat(900);
        for _ in 0..100 {
            record("h-bytes", "d", &long, at);
        }
        let l = lines("h-bytes", "d");
        assert!(l.iter().map(|l| l.text.len()).sum::<usize>() <= MAX_BYTES);
        assert_eq!(l.len(), MAX_BYTES / 900);
        record("h-bytes", "d2", "kept", at);
        record("h-other", "d", "kept", at);
        forget_home("h-bytes");
        assert!(lines("h-bytes", "d").is_empty() && lines("h-bytes", "d2").is_empty());
        assert_eq!(lines("h-other", "d").len(), 1);
    }
}
