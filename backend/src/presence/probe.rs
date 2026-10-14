//! Probe transport — issuing ARP commands to nodes and correlating the answers.
//!
//! Replies are asynchronous and probes overlap across several nodes, so every
//! reply is matched to an in-flight request by `req_id` and discarded otherwise.
//! Without that, a late reply from a previous cycle eventually lands on the
//! current request and manufactures a hit that never clears — the lights stay on
//! forever and nothing in the logs looks wrong.

use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nexora_types::presence::{ArpEntry, MacAddr, ProbeCmd, ProbeReply, probe_cmd_topic};
use rumqttc::{AsyncClient, QoS};
use tokio::sync::mpsc;
use tokio::time::{Duration, Instant};

// ── Registry ──────────────────────────────────────────────────────────────────

struct Slot {
    tx: mpsc::UnboundedSender<ProbeReply>,
    expires_at: Instant,
}

#[derive(Default)]
struct Inner {
    in_flight: HashMap<u32, Slot>,
    /// Last time each node answered anything. Used only to rank the fan-out so
    /// live nodes are preferred; never to decide presence.
    node_seen: HashMap<String, Instant>,
}

/// Correlates probe replies arriving on the MQTT event loop with the tasks
/// waiting for them.
pub struct ProbeRegistry {
    inner: Mutex<Inner>,
    next_id: AtomicU32,
}

impl Default for ProbeRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ProbeRegistry {
    pub fn new() -> Self {
        // Seeded from the clock rather than starting at 0: after a restart the
        // ids would otherwise replay from the beginning, and a reply still in
        // flight from the previous process could match a fresh request.
        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(1);
        Self {
            inner: Mutex::new(Inner::default()),
            next_id: AtomicU32::new(seed | 1),
        }
    }

    /// Registers a request and returns the handle that will receive its replies.
    /// The slot is released when the handle drops, so a caller that returns
    /// early cannot leak one.
    fn open(self: &Arc<Self>, ttl: Duration) -> ProbeHandle {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        let mut inner = self.inner.lock().unwrap();
        let now = Instant::now();
        // Opportunistic sweep of anything a panicking caller left behind.
        inner.in_flight.retain(|_, s| s.expires_at > now);
        inner.in_flight.insert(
            req_id,
            Slot {
                tx,
                expires_at: now + ttl,
            },
        );
        drop(inner);
        ProbeHandle {
            req_id,
            rx,
            registry: Arc::clone(self),
        }
    }

    /// Routes one reply from the MQTT event loop. Unknown or expired `req_id`s
    /// are dropped — that is the correlation guarantee, not an error path.
    pub fn deliver(&self, reply: ProbeReply) {
        let mut inner = self.inner.lock().unwrap();
        inner
            .node_seen
            .insert(reply.node.clone(), Instant::now());
        match inner.in_flight.get(&reply.req_id) {
            Some(slot) => {
                let _ = slot.tx.send(reply);
            }
            None => {
                log::debug!(
                    "[probe] discarded reply from {} for stale req_id={}",
                    reply.node,
                    reply.req_id
                );
            }
        }
    }

    fn close(&self, req_id: u32) {
        self.inner.lock().unwrap().in_flight.remove(&req_id);
    }

    /// Orders `nodes` most-recently-responsive first and truncates to `max`.
    ///
    /// Nodes never heard from still make the list — on a cold start nothing has
    /// answered yet, and a node that has been quiet is exactly the one worth
    /// re-testing. This only shapes the fan-out; it never gates a result.
    fn rank(&self, mut nodes: Vec<String>, max: usize) -> Vec<String> {
        let inner = self.inner.lock().unwrap();
        nodes.sort_by(|a, b| {
            let sa = inner.node_seen.get(a);
            let sb = inner.node_seen.get(b);
            sb.cmp(&sa).then_with(|| a.cmp(b))
        });
        nodes.truncate(max);
        nodes
    }
}

/// A live request. Dropping it releases the correlation slot.
pub struct ProbeHandle {
    req_id: u32,
    rx: mpsc::UnboundedReceiver<ProbeReply>,
    registry: Arc<ProbeRegistry>,
}

impl ProbeHandle {
    async fn recv_until(&mut self, deadline: Instant) -> Option<ProbeReply> {
        tokio::time::timeout_at(deadline, self.rx.recv())
            .await
            .ok()
            .flatten()
    }
}

impl Drop for ProbeHandle {
    fn drop(&mut self) {
        self.registry.close(self.req_id);
    }
}

// ── Outcomes ──────────────────────────────────────────────────────────────────

/// The result of one probe cycle against all fanned-out nodes.
///
/// `Miss` means every node answered empty, or did not answer at all, within the
/// window. A single node having a bad moment must never produce one — that is
/// why the fan-out ORs results rather than trusting any one node.
#[derive(Debug, Clone)]
pub enum CycleOutcome {
    Hit { node: String, entry: ArpEntry },
    Miss,
}

impl CycleOutcome {
    pub fn is_hit(&self) -> bool {
        matches!(self, CycleOutcome::Hit { .. })
    }
}

/// The result of resolving one address during pairing.
///
/// `Silent` is kept apart from `NotFound` because they need opposite advice.
/// Nodes that answered and did not see the address say something about the
/// phone: it is on mobile data, behind a VPN, on a guest SSID. Nodes that never
/// answered say nothing about the phone at all — they say the nodes are offline
/// or too old to understand the command. Collapsing the two sends the user to
/// check their phone when the problem is on the wall.
#[derive(Debug, Clone)]
pub enum Resolution {
    Found(ArpEntry),
    NotFound,
    Silent,
}

// ── Prober ────────────────────────────────────────────────────────────────────

/// Issues probes and waits for correlated answers.
#[derive(Clone)]
pub struct Prober {
    mqtt: AsyncClient,
    registry: Arc<ProbeRegistry>,
}

/// Slack added to a probe's own timeout before the correlation slot expires,
/// covering broker latency and the node's own scheduling.
const REPLY_MARGIN: Duration = Duration::from_millis(1500);

impl Prober {
    pub fn new(mqtt: AsyncClient, registry: Arc<ProbeRegistry>) -> Self {
        Self { mqtt, registry }
    }

    pub fn registry(&self) -> &Arc<ProbeRegistry> {
        &self.registry
    }

    async fn publish(&self, user_id: &str, node: &str, cmd: &ProbeCmd) {
        let topic = probe_cmd_topic(user_id, node);
        let payload = match serde_json::to_vec(cmd) {
            Ok(p) => p,
            Err(e) => {
                log::error!("[probe] could not encode command: {e}");
                return;
            }
        };
        if let Err(e) = self
            .mqtt
            .publish(&topic, QoS::AtMostOnce, false, payload)
            .await
        {
            // A node that cannot be reached is a node that reports nothing,
            // which the OR across nodes already handles.
            log::warn!("[probe] publish to {node} failed: {e}");
        }
    }

    /// Asks every node whether `mac` is reachable at `ip`, returning as soon as
    /// any one of them says yes.
    ///
    /// Returns `Miss` only once every node has answered empty or the window has
    /// closed.
    pub async fn arp_cycle(
        &self,
        user_id: &str,
        nodes: &[String],
        ip: Ipv4Addr,
        mac: MacAddr,
        timeout_ms: u16,
        max_nodes: usize,
    ) -> CycleOutcome {
        let nodes = self.registry.rank(nodes.to_vec(), max_nodes);
        if nodes.is_empty() {
            log::warn!("[probe] no nodes available to probe");
            return CycleOutcome::Miss;
        }

        let ttl = Duration::from_millis(timeout_ms as u64) + REPLY_MARGIN;
        let mut handle = self.registry.open(ttl);
        let cmd = ProbeCmd::Arp {
            req_id: handle.req_id,
            ip,
            timeout_ms,
        };
        for node in &nodes {
            self.publish(user_id, node, &cmd).await;
        }

        let deadline = Instant::now() + ttl;
        let mut answered: HashSet<String> = HashSet::new();
        while let Some(reply) = handle.recv_until(deadline).await {
            if let Some(entry) = reply.find_mac(mac) {
                return CycleOutcome::Hit {
                    node: reply.node.clone(),
                    entry: entry.clone(),
                };
            }
            answered.insert(reply.node.clone());
            if answered.len() >= nodes.len() {
                break; // everyone reported in, nobody saw it
            }
        }
        CycleOutcome::Miss
    }

    /// Resolves one IP to whatever hardware address answers for it.
    ///
    /// Used during pairing, where the address being resolved is the app's own —
    /// so the answer is the phone by construction, with no list to disambiguate.
    pub async fn resolve(
        &self,
        user_id: &str,
        nodes: &[String],
        ip: Ipv4Addr,
        timeout_ms: u16,
        max_nodes: usize,
    ) -> Resolution {
        let nodes = self.registry.rank(nodes.to_vec(), max_nodes);
        if nodes.is_empty() {
            return Resolution::Silent;
        }

        let ttl = Duration::from_millis(timeout_ms as u64) + REPLY_MARGIN;
        let mut handle = self.registry.open(ttl);
        let cmd = ProbeCmd::Arp {
            req_id: handle.req_id,
            ip,
            timeout_ms,
        };
        for node in &nodes {
            self.publish(user_id, node, &cmd).await;
        }

        let deadline = Instant::now() + ttl;
        let mut answered = false;
        while let Some(reply) = handle.recv_until(deadline).await {
            answered = true;
            if let Some(entry) = reply.entries.iter().find(|e| e.ip == ip) {
                return Resolution::Found(entry.clone());
            }
        }

        if answered {
            Resolution::NotFound
        } else {
            log::warn!(
                "[probe] no node answered within {ttl:?} — {} node(s) were asked",
                nodes.len()
            );
            Resolution::Silent
        }
    }

    /// Enumerates the subnet across all nodes, accumulating everything reported
    /// until the window closes.
    ///
    /// Nodes answer a sweep with several messages sharing one `req_id` (the ARP
    /// cache is far smaller than a /24), so this always waits out the full
    /// window rather than returning on the first reply.
    pub async fn sweep(
        &self,
        user_id: &str,
        nodes: &[String],
        first: u8,
        last: u8,
        window: Duration,
        max_nodes: usize,
    ) -> Vec<ArpEntry> {
        let nodes = self.registry.rank(nodes.to_vec(), max_nodes);
        if nodes.is_empty() {
            return Vec::new();
        }

        let mut handle = self.registry.open(window + REPLY_MARGIN);
        let cmd = ProbeCmd::Sweep {
            req_id: handle.req_id,
            first,
            last,
        };
        for node in &nodes {
            self.publish(user_id, node, &cmd).await;
        }

        // Keyed by IP so the same host seen from several nodes collapses to one
        // row rather than appearing repeatedly in the picker.
        let mut found: HashMap<Ipv4Addr, ArpEntry> = HashMap::new();
        let deadline = Instant::now() + window;
        while let Some(reply) = handle.recv_until(deadline).await {
            for entry in reply.entries {
                found.insert(entry.ip, entry);
            }
        }

        let mut out: Vec<ArpEntry> = found.into_values().collect();
        // Randomized MACs set the locally-administered bit and resolve to no
        // vendor, so they are the likely phones — the infrastructure all carries
        // real burned-in OUIs. Surface them first.
        out.sort_by(|a, b| {
            b.mac
                .is_locally_administered()
                .cmp(&a.mac.is_locally_administered())
                .then_with(|| a.ip.cmp(&b.ip))
        });
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(ip: [u8; 4], mac: &str) -> ArpEntry {
        ArpEntry {
            ip: Ipv4Addr::from(ip),
            mac: mac.parse().unwrap(),
        }
    }

    #[tokio::test]
    async fn delivers_replies_to_the_matching_request() {
        let reg = Arc::new(ProbeRegistry::new());
        let mut handle = reg.open(Duration::from_secs(5));
        let req_id = handle.req_id;

        reg.deliver(ProbeReply {
            req_id,
            node: "a".into(),
            entries: vec![entry([192, 168, 1, 5], "a2:00:00:00:00:01")],
        });

        let got = handle
            .recv_until(Instant::now() + Duration::from_secs(1))
            .await
            .expect("reply should be routed to the open request");
        assert_eq!(got.node, "a");
    }

    /// The phantom-`Home` failure from §7: a late reply from a previous cycle
    /// must not satisfy the current one.
    #[tokio::test]
    async fn discards_replies_for_unknown_request_ids() {
        let reg = Arc::new(ProbeRegistry::new());
        let mut handle = reg.open(Duration::from_secs(5));
        let stale = handle.req_id.wrapping_sub(1);

        reg.deliver(ProbeReply {
            req_id: stale,
            node: "a".into(),
            entries: vec![entry([192, 168, 1, 5], "a2:00:00:00:00:01")],
        });

        let got = handle
            .recv_until(Instant::now() + Duration::from_millis(50))
            .await;
        assert!(got.is_none(), "stale req_id must not satisfy a live request");
    }

    #[tokio::test]
    async fn dropping_a_handle_releases_the_slot() {
        let reg = Arc::new(ProbeRegistry::new());
        let handle = reg.open(Duration::from_secs(5));
        let req_id = handle.req_id;
        assert_eq!(reg.inner.lock().unwrap().in_flight.len(), 1);
        drop(handle);
        assert!(reg.inner.lock().unwrap().in_flight.is_empty());

        // Delivering afterwards is a no-op rather than a panic.
        reg.deliver(ProbeReply {
            req_id,
            node: "a".into(),
            entries: vec![],
        });
    }

    #[tokio::test]
    async fn request_ids_are_unique_across_concurrent_requests() {
        let reg = Arc::new(ProbeRegistry::new());
        let a = reg.open(Duration::from_secs(5));
        let b = reg.open(Duration::from_secs(5));
        assert_ne!(a.req_id, b.req_id);
    }

    #[test]
    fn ranking_prefers_nodes_that_recently_answered() {
        let reg = Arc::new(ProbeRegistry::new());
        reg.deliver(ProbeReply {
            req_id: 0,
            node: "quiet".into(),
            entries: vec![],
        });
        std::thread::sleep(std::time::Duration::from_millis(5));
        reg.deliver(ProbeReply {
            req_id: 0,
            node: "chatty".into(),
            entries: vec![],
        });

        let ranked = reg.rank(
            vec!["quiet".into(), "chatty".into(), "unheard".into()],
            3,
        );
        assert_eq!(ranked[0], "chatty");
        assert_eq!(ranked[1], "quiet");
        // Never-heard nodes stay in the fan-out — on a cold start nothing has
        // answered yet, and dropping them would make presence unrecoverable.
        assert!(ranked.contains(&"unheard".to_string()));
    }

    #[test]
    fn ranking_truncates_to_the_configured_fan_out() {
        let reg = Arc::new(ProbeRegistry::new());
        let ranked = reg.rank(
            vec!["a".into(), "b".into(), "c".into(), "d".into(), "e".into()],
            3,
        );
        assert_eq!(ranked.len(), 3);
    }
}
