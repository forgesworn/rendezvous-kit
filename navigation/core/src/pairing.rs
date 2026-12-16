//! Pairing links: the one parser every host uses to read a service address and
//! key from text a person pastes or a phone opens. It does no I/O.
//!
//! Three shapes are accepted:
//! - the https link a service prints, `https://host[:port]/#pair=KEY[&service=%2Fpath%2F]`,
//!   where `service` is a path only, so a link can never send its key to a host
//!   other than the one it names;
//! - the hand-off link, `evenway://pair#service=<url-encoded base>&key=KEY`;
//! - a bare key, which carries no address.
//!
//! Plain http is refused unless the host asks for loopback (check builds), and
//! then only for 127.0.0.1 and localhost.

use crate::json::{obj, Value};

/// The path the apps request under when a link names none.
pub const DEFAULT_PATH: &str = "/rendezvous/";

const NOT_HTTPS: &str = "This app connects only over HTTPS. Use an address that starts with https://.";
const LINK: &str = "This pairing link is not complete. Ask whoever runs the service for a new one.";
const KEY: &str = "This key is not complete. Paste it again, or open the pairing link.";

/// Whether `key` is 32 random bytes as 43 base64url characters.
pub fn is_key(key: &str) -> bool {
    key.len() == 43 && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A service path: slashes around plain segments, none of them `.` or `..`.
fn path_ok(path: &str) -> bool {
    if !path.starts_with('/') || !path.ends_with('/') {
        return false;
    }
    let inner = &path[1..path.len() - 1];
    inner.is_empty()
        || inner.split('/').all(|s| {
            !s.is_empty() && s != "." && s != ".." && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
        })
}

/// `host[:port]`, lowercased, with the default port dropped.
fn authority(text: &str, https: bool) -> Option<String> {
    let (host, port) = match text.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (text, None),
    };
    let label = |l: &str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if host.is_empty() || host.len() > 253 || !host.split('.').all(label) {
        return None;
    }
    let mut out = host.to_ascii_lowercase();
    if let Some(p) = port {
        if p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let n: u32 = p.parse().ok()?;
        if n == 0 || n > 65535 {
            return None;
        }
        if !(https && n == 443) && !(!https && n == 80) {
            out.push(':');
            out.push_str(&n.to_string());
        }
    }
    Some(out)
}

fn loopback_host(authority: &str) -> bool {
    let host = authority.split(':').next().unwrap_or("");
    host == "127.0.0.1" || host == "localhost"
}

/// `scheme://rest` split into (https, rest), or None for any other scheme.
/// Plain http passes only for loopback hosts when `loopback` is set.
fn scheme(text: &str) -> Option<(bool, &str)> {
    let lower = |n: usize| text.get(..n).map(|s| s.to_ascii_lowercase());
    if lower(8).as_deref() == Some("https://") {
        Some((true, &text[8..]))
    } else if lower(7).as_deref() == Some("http://") {
        Some((false, &text[7..]))
    } else {
        None
    }
}

fn params(fragment: &str) -> Result<Vec<(&str, &str)>, &'static str> {
    let mut out: Vec<(&str, &str)> = Vec::new();
    for part in fragment.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = part.split_once('=').ok_or(LINK)?;
        if out.iter().any(|(seen, _)| *seen == k) {
            return Err(LINK);
        }
        out.push((k, v));
    }
    Ok(out)
}

fn find<'a>(list: &[(&'a str, &'a str)], name: &str) -> Option<&'a str> {
    list.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
}

/// A full base URL as the hand-off link carries it: https (or loopback http),
/// no credentials, query or fragment; the path defaults and gains a final slash.
fn base(text: &str, loopback: bool) -> Result<String, &'static str> {
    let (https, rest) = scheme(text).ok_or(LINK)?;
    if rest.contains(['?', '#', '@', '\\']) {
        return Err(if https { LINK } else { NOT_HTTPS });
    }
    let (host, path) = match rest.find('/') {
        Some(at) => (&rest[..at], rest[at..].to_string()),
        None => (rest, String::new()),
    };
    let host = authority(host, https).ok_or(LINK)?;
    if !https && !(loopback && loopback_host(&host)) {
        return Err(NOT_HTTPS);
    }
    let path = if path.is_empty() || path == "/" {
        DEFAULT_PATH.to_string()
    } else if path.ends_with('/') {
        path
    } else {
        path + "/"
    };
    if !path_ok(&path) {
        return Err(LINK);
    }
    Ok(format!("{}://{}{}", if https { "https" } else { "http" }, host, path))
}

fn done(service: Option<String>, key: &str) -> Result<Value, &'static str> {
    if !is_key(key) {
        return Err(KEY);
    }
    Ok(obj(vec![("service", service.map(Value::Str)), ("key", Some(Value::Str(key.to_string())))]))
}

/// Read pasted or opened text into `{"service", "key"}`. `service` is a full
/// base URL ending in a slash, and is left out for a bare key. Errors are the
/// strings hosts show.
pub fn pairing(text: &str, loopback: bool) -> Result<Value, &'static str> {
    let text = text.trim();
    if is_key(text) {
        return done(None, text);
    }
    if text.len() >= 32 && text.len() < 64 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_=".contains(&b)) {
        return Err(KEY);
    }
    if text.len() > 2048 {
        return Err(LINK);
    }
    if text.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("evenway:")) {
        let rest = &text[8..];
        let rest = rest.strip_prefix("//").ok_or(LINK)?;
        let (head, fragment) = rest.split_once('#').ok_or(LINK)?;
        if head != "pair" && head != "pair/" {
            return Err(LINK);
        }
        let list = params(fragment)?;
        let service = decode(find(&list, "service").ok_or(LINK)?).ok_or(LINK)?;
        let service = base(&service, loopback)?;
        return done(Some(service), find(&list, "key").ok_or(LINK)?);
    }
    let (https, rest) = scheme(text).ok_or(LINK)?;
    let (before, fragment) = rest.split_once('#').ok_or(LINK)?;
    if before.contains(['?', '@', '\\']) {
        return Err(if https { LINK } else { NOT_HTTPS });
    }
    let (host, path) = match before.find('/') {
        Some(at) => (&before[..at], &before[at..]),
        None => (before, ""),
    };
    let host = authority(host, https).ok_or(LINK)?;
    if !https && !(loopback && loopback_host(&host)) {
        return Err(NOT_HTTPS);
    }
    if !path.is_empty() && path != "/" {
        return Err(LINK);
    }
    let list = params(fragment)?;
    let key = find(&list, "pair").ok_or(LINK)?;
    let service = match find(&list, "service") {
        None => DEFAULT_PATH.to_string(),
        Some(v) => decode(v).filter(|p| path_ok(p)).ok_or(LINK)?,
    };
    done(Some(format!("{}://{}{}", if https { "https" } else { "http" }, host, service)), key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::write;

    const KEY: &str = "fixture-key-do-not-use-00000000000000000000";

    fn run(text: &str, loopback: bool) -> String {
        match pairing(text, loopback) {
            Ok(v) => write(&v),
            Err(e) => e.to_string(),
        }
    }

    #[test]
    fn reads_the_link_a_service_prints() {
        let want = format!(r#"{{"service":"https://nav.example.org/rendezvous/","key":"{KEY}"}}"#);
        assert_eq!(run(&format!("https://nav.example.org/#pair={KEY}"), false), want);
        assert_eq!(run(&format!("  https://nav.example.org/#pair={KEY}&service=%2Frendezvous%2F\n"), false), want);
        let other = run(&format!("https://nav.example.org:8443/#pair={KEY}&service=%2Fa%2Fb%2F"), false);
        assert!(other.contains("https://nav.example.org:8443/a/b/"));
    }

    #[test]
    fn refuses_another_host_in_service() {
        for s in ["https%3A%2F%2Fevil.example.org%2F", "%2F%2Fevil.example.org%2F", "evil.example.org%2F", "%2F..%2F", "%2Fa%2F..%2Fb%2F", "%2Fa"] {
            assert_eq!(run(&format!("https://nav.example.org/#pair={KEY}&service={s}"), false), LINK, "{s}");
        }
    }

    #[test]
    fn refuses_bad_links() {
        assert_eq!(run("https://nav.example.org/#service=%2Frendezvous%2F", false), LINK);
        assert_eq!(run(&format!("https://nav.example.org/?a=1#pair={KEY}"), false), LINK);
        assert_eq!(run(&format!("https://user:pw@nav.example.org/#pair={KEY}"), false), LINK);
        assert_eq!(run(&format!("https://nav.example.org/x/#pair={KEY}"), false), LINK);
        assert_eq!(run(&format!("https://nav.example.org/#pair={KEY}&pair={KEY}"), false), LINK);
        assert_eq!(run("https://nav.example.org/", false), LINK);
        assert_eq!(run("hello", false), LINK);
        assert_eq!(run("", false), LINK);
    }

    #[test]
    fn checks_the_key_shape() {
        assert_eq!(run(&format!("https://nav.example.org/#pair={}", &KEY[..42]), false), super::KEY);
        assert_eq!(run(&format!("https://nav.example.org/#pair={}=", &KEY[..42]), false), super::KEY);
        assert_eq!(run(&KEY[..42], false), super::KEY);
        assert_eq!(run("short", false), LINK);
    }

    #[test]
    fn http_only_for_loopback_when_asked() {
        let https_only = "This app connects only over HTTPS. Use an address that starts with https://.";
        assert_eq!(run(&format!("http://nav.example.org/#pair={KEY}"), false), https_only);
        assert_eq!(run(&format!("http://127.0.0.1:9/#pair={KEY}"), false), https_only);
        assert_eq!(run(&format!("http://nav.example.org/#pair={KEY}"), true), https_only);
        assert_eq!(
            run(&format!("http://127.0.0.1:9/#pair={KEY}"), true),
            format!(r#"{{"service":"http://127.0.0.1:9/rendezvous/","key":"{KEY}"}}"#)
        );
    }

    #[test]
    fn reads_the_hand_off_link_and_a_bare_key() {
        let svc = "https%3A%2F%2Fnav.example.org%2Frendezvous%2F";
        let want = format!(r#"{{"service":"https://nav.example.org/rendezvous/","key":"{KEY}"}}"#);
        assert_eq!(run(&format!("evenway://pair#service={svc}&key={KEY}"), false), want);
        assert_eq!(run(&format!("evenway://pair#key={KEY}&service=https%3A%2F%2Fnav.example.org"), false), want);
        assert_eq!(run(&format!("evenway://pair#service=http%3A%2F%2Fnav.example.org%2F&key={KEY}"), false).starts_with("This app connects only"), true);
        assert_eq!(run(&format!("evenway://pair#service=https%3A%2F%2Fa%3Ab%40nav.example.org%2F&key={KEY}"), false), LINK);
        assert_eq!(run(&format!("evenway://pair#key={KEY}"), false), LINK);
        assert_eq!(run(KEY, false), format!(r#"{{"key":"{KEY}"}}"#));
    }
}
