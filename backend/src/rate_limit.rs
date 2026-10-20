use std::net::IpAddr;

use actix_governor::{KeyExtractor, SimpleKeyExtractionError};
use actix_web::dev::ServiceRequest;

/// Rate-limit key: the real client IP.
///
/// In production every request reaches the backend from the nginx container, so
/// keying on the peer address (actix-governor's default) puts every user in one
/// shared bucket. nginx resolves the client address from Cloudflare's
/// CF-Connecting-IP and forwards it as X-Real-IP. That header is only trusted
/// when the peer is a private/loopback address (the proxy); anything that
/// reaches the backend directly from a public address is keyed on that address,
/// so a client can't pick its own bucket by sending the header itself.
#[derive(Debug, Clone, Copy)]
pub struct ClientIpKeyExtractor;

impl KeyExtractor for ClientIpKeyExtractor {
    type Key = IpAddr;
    type KeyExtractionError = SimpleKeyExtractionError<&'static str>;

    fn extract(&self, req: &ServiceRequest) -> Result<Self::Key, Self::KeyExtractionError> {
        let peer = req.peer_addr().map(|s| s.ip()).ok_or_else(|| {
            SimpleKeyExtractionError::new("Could not extract peer IP address from request")
        })?;
        let forwarded = req.headers().get("X-Real-IP").and_then(|v| v.to_str().ok());
        Ok(client_ip(peer, forwarded))
    }
}

/// The client IP for a request inside a handler, by the same rules as the
/// rate limiter. `None` when the peer address is unknown (only in tests).
pub fn request_client_ip(req: &actix_web::HttpRequest) -> Option<IpAddr> {
    let peer = req.peer_addr()?.ip();
    let forwarded = req.headers().get("X-Real-IP").and_then(|v| v.to_str().ok());
    Some(client_ip(peer, forwarded))
}

fn client_ip(peer: IpAddr, forwarded: Option<&str>) -> IpAddr {
    let ip = if is_trusted_proxy(peer) {
        forwarded
            .and_then(|v| v.trim().parse::<IpAddr>().ok())
            .unwrap_or(peer)
    } else {
        peer
    };
    // Customers commonly get a whole /56 for IPv6, so limit per prefix (same as
    // actix-governor's PeerIpKeyExtractor).
    match ip {
        IpAddr::V6(v6) => {
            let mut octets = v6.octets();
            octets[7..16].fill(0);
            IpAddr::V6(octets.into())
        }
        v4 => v4,
    }
}

fn is_trusted_proxy(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn proxied_requests_are_keyed_on_the_forwarded_client() {
        // Two users behind the same nginx container must land in different buckets.
        let nginx = ip("172.18.0.5");
        assert_eq!(client_ip(nginx, Some("203.0.113.7")), ip("203.0.113.7"));
        assert_eq!(client_ip(nginx, Some("198.51.100.9")), ip("198.51.100.9"));
    }

    #[test]
    fn public_peers_cannot_choose_their_bucket() {
        let direct = ip("203.0.113.7");
        assert_eq!(client_ip(direct, Some("198.51.100.9")), direct);
    }

    #[test]
    fn missing_or_garbage_header_falls_back_to_the_peer() {
        let nginx = ip("10.0.0.2");
        assert_eq!(client_ip(nginx, None), nginx);
        assert_eq!(client_ip(nginx, Some("not-an-ip")), nginx);
    }

    #[actix_web::test]
    async fn governor_gives_each_proxied_client_its_own_bucket() {
        use actix_governor::{Governor, GovernorConfigBuilder};
        use actix_web::{App, HttpResponse, test, web};

        let conf = GovernorConfigBuilder::default()
            .key_extractor(ClientIpKeyExtractor)
            .seconds_per_request(60)
            .burst_size(1)
            .finish()
            .unwrap();
        let app = test::init_service(
            App::new()
                .wrap(Governor::new(&conf))
                .route("/", web::get().to(HttpResponse::Ok)),
        )
        .await;
        let nginx: std::net::SocketAddr = "172.18.0.5:40000".parse().unwrap();
        let call = |client: &'static str| {
            test::TestRequest::get()
                .uri("/")
                .peer_addr(nginx)
                .insert_header(("X-Real-IP", client))
                .to_request()
        };

        assert_eq!(
            test::call_service(&app, call("203.0.113.7")).await.status(),
            200
        );
        // A different user through the same proxy is not affected by the first.
        assert_eq!(
            test::call_service(&app, call("198.51.100.9"))
                .await
                .status(),
            200
        );
        // The first user is still limited.
        assert_eq!(
            test::call_service(&app, call("203.0.113.7")).await.status(),
            429
        );
    }

    #[test]
    fn ipv6_clients_are_limited_per_prefix() {
        let nginx = ip("127.0.0.1");
        assert_eq!(
            client_ip(nginx, Some("2001:db8:1:2:3:4:5:6")),
            client_ip(nginx, Some("2001:db8:1:2:ffff:ffff:ffff:ffff")),
        );
    }
}
