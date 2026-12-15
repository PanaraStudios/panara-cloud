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

/// Set by Traefik on the panel's own routers, with PANARA_CLOUD_VIA_SECRET as
/// its value. Traefik removes it, and the other internal headers, from every
/// request it receives, so only a request that came through one of those
/// routers carries it.
pub const VIA_HEADER: &str = "x-panara-via";
// Reserved for the Cloudflare edge proof; never passed on.
const EDGE_HEADERS: [&str; 2] = ["x-panara-edge", "x-panara-edge-verified"];

/// Headers about how the request reached this server, which nothing behind it
/// may see.
pub fn is_internal(name: &str) -> bool {
    name == VIA_HEADER || EDGE_HEADERS.contains(&name)
}

fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

fn came_through_traefik(headers: &HeaderMap, via: Option<&str>) -> bool {
    let Some(via) = via.filter(|v| !v.is_empty()) else {
        return false;
    };
    let mut values = headers.get_all(VIA_HEADER).iter();
    match (values.next(), values.next()) {
        (Some(value), None) => same_bytes(value.as_bytes(), via.as_bytes()),
        _ => false,
    }
}

/// The client's address. Through the panel's Traefik router (proven by
/// X-Panara-Via), it is the last X-Forwarded-For entry, the one Traefik
/// observed; earlier entries are whatever the client sent. Anything else
/// connected by itself (port 3000 in IP mode, or a container on the panel's
/// network), so its own address is used and its headers are ignored.
pub fn client_ip(headers: &HeaderMap, peer: IpAddr, via: Option<&str>) -> String {
    if came_through_traefik(headers, via)
        && let Some(last) = joined(headers, "x-forwarded-for")
            .and_then(|v| v.rsplit(',').next().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
    {
        return last;
    }
    peer_ip(peer)
}

/// Headers that tell Convex the client's address, proven with
/// PANARA_CLOUD_PROXY_SECRET; none without the secret.
pub fn client_ip_proof(
    headers: &HeaderMap,
    peer: IpAddr,
    secrets: &Secrets,
) -> Vec<(&'static str, String)> {
    match &secrets.proxy {
        Some(secret) => vec![
            (PROXY_SECRET_HEADER, secret.clone()),
            (
                CLIENT_IP_HEADER,
                client_ip(headers, peer, secrets.via.as_deref()),
            ),
        ],
        None => vec![],
    }
}

/// PANARA_CLOUD_PROXY_SECRET, shared with Convex, and PANARA_CLOUD_VIA_SECRET,
/// shared with Traefik.
#[derive(Default)]
pub struct Secrets {
    pub proxy: Option<String>,
    pub via: Option<String>,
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
    const VIA: Option<&str> = Some("via-s3cret");

    fn secrets() -> Secrets {
        Secrets {
            proxy: Some("s3cret".into()),
            via: VIA.map(String::from),
        }
    }

    #[test]
    fn through_traefik_the_client_is_the_last_forwarded_entry() {
        let h = map(&[
            ("x-forwarded-for", "10.0.0.1, 203.0.113.4"),
            ("x-panara-via", "via-s3cret"),
        ]);
        assert_eq!(client_ip(&h, PEER, VIA), "203.0.113.4");
        let h = map(&[
            ("x-forwarded-for", "10.0.0.1"),
            ("x-forwarded-for", "203.0.113.9"),
            ("x-panara-via", "via-s3cret"),
        ]);
        assert_eq!(client_ip(&h, PEER, VIA), "203.0.113.9");
    }

    #[test]
    fn without_proof_the_client_is_whoever_connected() {
        let forged = map(&[("x-forwarded-for", "198.51.100.77")]);
        for peer in [
            "10.0.1.7",
            "172.18.0.1",
            "192.168.1.2",
            "127.0.0.1",
            "::1",
            "fd00::7",
            "203.0.113.10",
            "2001:db8::10",
        ] {
            let peer: IpAddr = peer.parse().unwrap();
            assert_eq!(client_ip(&forged, peer, VIA), peer_ip(peer));
        }
        assert_eq!(client_ip(&HeaderMap::new(), PEER, VIA), "10.0.1.7");
        let mapped: IpAddr = "::ffff:198.51.100.2".parse().unwrap();
        assert_eq!(client_ip(&forged, mapped, VIA), "198.51.100.2");
    }

    #[test]
    fn a_wrong_or_repeated_via_header_proves_nothing() {
        for via in ["wrong", "via-s3cre", "via-s3cretx", ""] {
            let h = map(&[("x-forwarded-for", "198.51.100.77"), ("x-panara-via", via)]);
            assert_eq!(client_ip(&h, PEER, VIA), "10.0.1.7", "{via}");
        }
        let h = map(&[
            ("x-forwarded-for", "198.51.100.77"),
            ("x-panara-via", "via-s3cret"),
            ("x-panara-via", "via-s3cret"),
        ]);
        assert_eq!(client_ip(&h, PEER, VIA), "10.0.1.7");
    }

    #[test]
    fn without_a_via_secret_no_header_is_believed() {
        let h = map(&[
            ("x-forwarded-for", "198.51.100.77"),
            ("x-panara-via", "via-s3cret"),
        ]);
        assert_eq!(client_ip(&h, PEER, None), "10.0.1.7");
        let h = map(&[("x-forwarded-for", "198.51.100.77"), ("x-panara-via", "")]);
        assert_eq!(client_ip(&h, PEER, Some("")), "10.0.1.7");
    }

    #[test]
    fn in_ip_mode_the_published_port_sees_the_client_itself() {
        let client: IpAddr = "203.0.113.10".parse().unwrap();
        let h = map(&[
            ("x-forwarded-for", "198.51.100.77"),
            ("x-real-ip", "198.51.100.78"),
        ]);
        assert_eq!(client_ip(&h, client, VIA), "203.0.113.10");
        assert_eq!(client_ip(&HeaderMap::new(), client, None), "203.0.113.10");
    }

    #[test]
    fn a_proven_but_empty_forwarded_header_falls_back_to_the_peer() {
        let h = map(&[("x-forwarded-for", " "), ("x-panara-via", "via-s3cret")]);
        assert_eq!(client_ip(&h, PEER, VIA), "10.0.1.7");
    }

    #[test]
    fn the_address_goes_to_convex_only_with_the_secret() {
        let h = map(&[
            ("x-forwarded-for", "203.0.113.4"),
            ("x-panara-via", "via-s3cret"),
        ]);
        assert_eq!(
            client_ip_proof(&h, PEER, &secrets()),
            vec![
                (PROXY_SECRET_HEADER, "s3cret".to_string()),
                (CLIENT_IP_HEADER, "203.0.113.4".to_string())
            ]
        );
        let forged = map(&[("x-forwarded-for", "203.0.113.4")]);
        assert_eq!(
            client_ip_proof(&forged, PEER, &secrets())[1],
            (CLIENT_IP_HEADER, "10.0.1.7".to_string())
        );
        let no_proxy = Secrets {
            proxy: None,
            ..secrets()
        };
        assert!(client_ip_proof(&h, PEER, &no_proxy).is_empty());
    }

    #[test]
    fn the_internal_headers_are_named() {
        for name in ["x-panara-via", "x-panara-edge", "x-panara-edge-verified"] {
            assert!(is_internal(name), "{name}");
        }
        assert!(!is_internal("x-forwarded-for"));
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
