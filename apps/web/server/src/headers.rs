use hyper::HeaderMap;
use std::net::IpAddr;

// Must match packages/backend/convex/authLimits.ts.
pub const CLIENT_IP_HEADER: &str = "x-panara-cloud-client-ip";
pub const PROXY_SECRET_HEADER: &str = "x-panara-cloud-proxy-secret";

/// Every value of a header joined with ", ", as the Fetch API reads it.
pub fn joined(headers: &HeaderMap, name: &str) -> Option<String> {
    let values: Vec<&str> = headers
        .get_all(name)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .collect();
    if values.is_empty() {
        None
    } else {
        Some(values.join(", "))
    }
}

/// The first comma-separated entry, trimmed; None when empty.
pub fn first(value: Option<String>) -> Option<String> {
    value
        .and_then(|v| v.split(',').next().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
}

pub fn peer_ip(peer: IpAddr) -> String {
    match peer {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => v6.to_string(),
        },
        IpAddr::V4(v4) => v4.to_string(),
    }
}

/// X-Forwarded-For as the old Node server saw it: the header when a proxy
/// (Traefik) sent one, otherwise the address of whoever connected.
pub fn forwarded_for(headers: &HeaderMap, peer: IpAddr) -> String {
    joined(headers, "x-forwarded-for").unwrap_or_else(|| peer_ip(peer))
}

/// A proxy in front of this server connects from the panel's own network
/// (Traefik, over the overlay) or from the host. A peer with a public address
/// reached the published port by itself, so what it says about its address
/// is only a claim.
fn from_own_network(peer: IpAddr) -> bool {
    match peer {
        IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => from_own_network(IpAddr::V4(v4)),
            None => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
        },
    }
}

/// From the panel's own network, the last X-Forwarded-For entry is the one
/// our reverse proxy (Traefik) observed; earlier entries are whatever the
/// client sent. Behind Cloudflare that is a Cloudflare address. Any other
/// peer is the client: its address is used and its headers are ignored.
pub fn client_ip(headers: &HeaderMap, peer: IpAddr) -> String {
    if !from_own_network(peer) {
        return peer_ip(peer);
    }
    let forwarded = forwarded_for(headers, peer);
    let last = forwarded
        .rsplit(',')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if !last.is_empty() {
        return last;
    }
    joined(headers, "x-real-ip")
        .map(|v| v.trim().to_string())
        .unwrap_or_default()
}

/// Headers that tell Convex the client's address, proven with
/// PANARA_CLOUD_PROXY_SECRET; none without the secret.
pub fn client_ip_proof(
    headers: &HeaderMap,
    peer: IpAddr,
    secret: Option<&str>,
) -> Vec<(&'static str, String)> {
    let ip = client_ip(headers, peer);
    match secret {
        Some(secret) if !ip.is_empty() => vec![
            (PROXY_SECRET_HEADER, secret.to_string()),
            (CLIENT_IP_HEADER, ip),
        ],
        _ => vec![],
    }
}

/// A non-empty x-api-key or an `Authorization: Bearer <token>`.
pub fn has_api_key(headers: &HeaderMap) -> bool {
    let key = joined(headers, "x-api-key").is_some_and(|v| !v.trim().is_empty());
    let bearer = joined(headers, "authorization").is_some_and(|v| {
        let mut parts = v.splitn(2, char::is_whitespace);
        let scheme = parts.next().unwrap_or("");
        let token = parts.next().unwrap_or("").trim();
        scheme.eq_ignore_ascii_case("bearer") && !token.is_empty()
    });
    key || bearer
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::header::HeaderValue;

    fn map(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.append(*name, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    const PEER: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 1, 7));

    #[test]
    fn the_client_is_the_last_forwarded_entry() {
        let h = map(&[("x-forwarded-for", "10.0.0.1, 203.0.113.4")]);
        assert_eq!(client_ip(&h, PEER), "203.0.113.4");
        let h = map(&[
            ("x-forwarded-for", "10.0.0.1"),
            ("x-forwarded-for", "203.0.113.9"),
        ]);
        assert_eq!(client_ip(&h, PEER), "203.0.113.9");
    }

    #[test]
    fn without_a_proxy_the_client_is_whoever_connected() {
        assert_eq!(client_ip(&HeaderMap::new(), PEER), "10.0.1.7");
        let mapped: IpAddr = "::ffff:198.51.100.2".parse().unwrap();
        assert_eq!(client_ip(&HeaderMap::new(), mapped), "198.51.100.2");
    }

    #[test]
    fn a_forwarded_header_counts_only_from_the_panels_own_network() {
        let h = map(&[("x-forwarded-for", "198.51.100.77")]);
        for peer in ["203.0.113.10", "2001:db8::10", "::ffff:203.0.113.10"] {
            let peer: IpAddr = peer.parse().unwrap();
            assert_eq!(client_ip(&h, peer), peer_ip(peer));
            assert_eq!(
                client_ip_proof(&h, peer, Some("s3cret"))[1],
                (CLIENT_IP_HEADER, peer_ip(peer))
            );
        }
        let h = map(&[("x-forwarded-for", ""), ("x-real-ip", "198.51.100.77")]);
        let public: IpAddr = "203.0.113.10".parse().unwrap();
        assert_eq!(client_ip(&h, public), "203.0.113.10");
        let h = map(&[("x-forwarded-for", "198.51.100.77")]);
        for peer in [
            "10.0.1.7",
            "172.18.0.1",
            "192.168.1.2",
            "127.0.0.1",
            "::1",
            "fd00::7",
        ] {
            assert_eq!(client_ip(&h, peer.parse().unwrap()), "198.51.100.77");
        }
    }

    #[test]
    fn an_empty_forwarded_header_falls_back_to_x_real_ip() {
        let h = map(&[("x-forwarded-for", ""), ("x-real-ip", " 203.0.113.5 ")]);
        assert_eq!(client_ip(&h, PEER), "203.0.113.5");
    }

    #[test]
    fn the_address_goes_to_convex_only_with_the_secret() {
        let h = map(&[("x-forwarded-for", "203.0.113.4")]);
        assert_eq!(
            client_ip_proof(&h, PEER, Some("s3cret")),
            vec![
                (PROXY_SECRET_HEADER, "s3cret".to_string()),
                (CLIENT_IP_HEADER, "203.0.113.4".to_string())
            ]
        );
        assert!(client_ip_proof(&h, PEER, None).is_empty());
    }

    #[test]
    fn a_key_is_a_non_empty_x_api_key_or_a_bearer_token() {
        assert!(has_api_key(&map(&[("x-api-key", "pnr_x")])));
        assert!(has_api_key(&map(&[("authorization", "Bearer pnr_x")])));
        assert!(has_api_key(&map(&[("authorization", "bearer  pnr_x")])));
        assert!(!has_api_key(&map(&[("authorization", "Bearer ")])));
        assert!(!has_api_key(&map(&[("authorization", "Basic abc")])));
        assert!(!has_api_key(&map(&[("x-api-key", "  ")])));
        assert!(!has_api_key(&map(&[("cookie", "session=1")])));
    }
}
