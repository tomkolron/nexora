//! The last lines each device published on its `log` topic (its system info
//! when asked over `debug`, and whatever else the firmware logs), kept in
//! memory for the monitoring panel. Gone when the server restarts: this is
//! for looking at a device now, not a history (that's health's device_events).

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use chrono::NaiveDateTime;
use serde::Serialize;

/// Lines kept per device.
pub const LINES_PER_DEVICE: usize = 200;
/// Longer lines are cut to this many characters.
const MAX_LINE: usize = 2000;
/// Devices kept; past this the one that logged least recently is dropped.
const MAX_DEVICES: usize = 10_000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LogLine {
    pub at: NaiveDateTime,
    pub text: String,
}

struct Buffer {
    lines: VecDeque<LogLine>,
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
    let buf = map.entry(k).or_insert_with(|| Buffer { lines: VecDeque::new(), last: at });
    if buf.lines.len() >= LINES_PER_DEVICE {
        buf.lines.pop_front();
    }
    buf.lines.push_back(LogLine { at, text });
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

pub fn forget(home_id: &str, device_id: &str) {
    if let Some(m) = LOGS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.remove(&key(home_id, device_id));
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
}
