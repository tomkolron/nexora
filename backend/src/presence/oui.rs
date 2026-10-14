//! A small OUI table for the fallback subnet picker.
//!
//! Deliberately partial. Its job is not to identify the phone — a randomized
//! MAC has no vendor at all, which is exactly what marks it as a candidate — but
//! to let the user *rule out* the obvious infrastructure on the list. Anything
//! unrecognised returns `None` and is shown without a label rather than with a
//! guess.

use nexora_types::presence::MacAddr;

/// Vendors common on a home LAN, keyed by the first three octets.
const OUI: &[([u8; 3], &str)] = &[
    // Espressif — the Nexora nodes themselves.
    ([0x24, 0x6f, 0x28], "Espressif"),
    ([0x30, 0xae, 0xa4], "Espressif"),
    ([0x7c, 0xdf, 0xa1], "Espressif"),
    ([0x84, 0xf3, 0xeb], "Espressif"),
    ([0xa4, 0xcf, 0x12], "Espressif"),
    ([0xb4, 0xe6, 0x2d], "Espressif"),
    ([0xbc, 0xdd, 0xc2], "Espressif"),
    ([0xc4, 0x4f, 0x33], "Espressif"),
    ([0xcc, 0x50, 0xe3], "Espressif"),
    ([0xec, 0xfa, 0xbc], "Espressif"),
    // Single-board computers and hubs.
    ([0xb8, 0x27, 0xeb], "Raspberry Pi"),
    ([0xdc, 0xa6, 0x32], "Raspberry Pi"),
    ([0xe4, 0x5f, 0x01], "Raspberry Pi"),
    // Routers and access points.
    ([0x18, 0xe8, 0x29], "Ubiquiti"),
    ([0x24, 0xa4, 0x3c], "Ubiquiti"),
    ([0x50, 0xc7, 0xbf], "TP-Link"),
    ([0x60, 0x32, 0xb1], "TP-Link"),
    ([0xa4, 0x2b, 0xb0], "TP-Link"),
    ([0xc0, 0x4a, 0x00], "TP-Link"),
    ([0x00, 0x1d, 0x7e], "Cisco-Linksys"),
    ([0x2c, 0x30, 0x33], "Netgear"),
    ([0xa0, 0x40, 0xa0], "Netgear"),
    ([0x00, 0x1e, 0x2a], "Netgear"),
    ([0x14, 0xcc, 0x20], "TP-Link"),
    // Phones, tablets and laptops — present only when MAC randomization is off.
    ([0x3c, 0x15, 0xc2], "Apple"),
    ([0x40, 0xa6, 0xd9], "Apple"),
    ([0x68, 0xa8, 0x6d], "Apple"),
    ([0x8c, 0x85, 0x90], "Apple"),
    ([0xa4, 0x83, 0xe7], "Apple"),
    ([0xf0, 0x18, 0x98], "Apple"),
    ([0x00, 0x16, 0x32], "Samsung"),
    ([0x34, 0x23, 0x87], "Samsung"),
    ([0x5c, 0x0a, 0x5b], "Samsung"),
    ([0x78, 0x1f, 0xdb], "Samsung"),
    ([0x3c, 0x5a, 0xb4], "Google"),
    ([0xf4, 0xf5, 0xd8], "Google"),
    ([0x54, 0x60, 0x09], "Google"),
    ([0x64, 0x09, 0x80], "Xiaomi"),
    ([0x8c, 0xbe, 0xbe], "Xiaomi"),
    ([0xf8, 0xa4, 0x5f], "Xiaomi"),
    ([0x00, 0x1a, 0x11], "Google"),
    ([0x34, 0x02, 0x86], "Intel"),
    ([0x7c, 0xb2, 0x7d], "Intel"),
    ([0x94, 0x65, 0x9c], "Intel"),
    // Common smart-home gear.
    ([0xb0, 0x4a, 0x39], "Shelly"),
    ([0x98, 0xcd, 0xac], "Espressif"),
    ([0xd8, 0xf1, 0x5b], "Espressif"),
    ([0x50, 0x02, 0x91], "TP-Link"),
];

/// The vendor for `mac`, or `None` when unknown or locally administered.
///
/// Locally-administered addresses short-circuit: their first three octets are
/// randomized and could collide with a real OUI, which would attach a confident
/// and completely wrong vendor name to the very entry the user is looking for.
pub fn vendor(mac: MacAddr) -> Option<&'static str> {
    if mac.is_locally_administered() {
        return None;
    }
    let prefix = [mac.0[0], mac.0[1], mac.0[2]];
    OUI.iter()
        .find(|(p, _)| *p == prefix)
        .map(|(_, name)| *name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_a_known_vendor() {
        assert_eq!(vendor("24:6f:28:aa:bb:cc".parse().unwrap()), Some("Espressif"));
        assert_eq!(
            vendor("b8:27:eb:11:22:33".parse().unwrap()),
            Some("Raspberry Pi")
        );
    }

    #[test]
    fn unknown_prefixes_return_nothing_rather_than_a_guess() {
        assert_eq!(vendor("00:00:00:00:00:01".parse().unwrap()), None);
    }

    #[test]
    fn randomized_macs_never_get_a_vendor() {
        // Locally-administered bit set on a prefix that is otherwise in the
        // table — labelling this "Espressif" would mislabel the phone itself.
        let m: MacAddr = "26:6f:28:aa:bb:cc".parse().unwrap();
        assert!(m.is_locally_administered());
        assert_eq!(vendor(m), None);
    }
}
