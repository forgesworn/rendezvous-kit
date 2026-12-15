//! Local place search over the fixed town directory and postcode packs.
//! Ported from matchCities in map-kit/index.js and towns, postcode and
//! fromPack in docs/places.js, which remain the oracles.

use crate::fold::FOLD;
use crate::geo::distance;
use crate::json::{obj, Value};

/// Accent- and case-insensitive form of a name. JavaScript applies NFD and
/// strips marks; this table covers Latin, Greek and Cyrillic letters.
pub fn fold(text: &str) -> String {
    crate::json::js_trim(&fold_chars(text)).to_string()
}

/// `localeCompare` at base sensitivity, as far as the fold table reaches:
/// case and accents are ignored, spaces and punctuation are not.
pub(crate) fn same_name(a: &str, b: &str) -> bool {
    fold_chars(a) == fold_chars(b)
}

fn fold_chars(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let code = c as u32;
        if matches!(code, 0x300..=0x36F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F) {
            continue;
        }
        let base = match FOLD.binary_search_by_key(&code, |(k, _)| *k) {
            Ok(i) => FOLD[i].1,
            Err(_) => c,
        };
        out.extend(base.to_lowercase());
    }
    out
}

/// One row of the town directory: name, country code, latitude, longitude.
#[derive(Debug, Clone)]
pub struct Town {
    pub name: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
    folded: String,
}

/// A search result.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    pub hint: Option<String>,
}

impl Place {
    pub fn json(&self) -> Value {
        obj(vec![
            ("name", Some(Value::Str(self.name.clone()))),
            ("lat", Some(Value::Num(self.lat))),
            ("lon", Some(Value::Num(self.lon))),
            ("hint", self.hint.clone().map(Value::Str)),
        ])
    }
}

/// Population-ordered towns, folded once.
pub struct Towns {
    rows: Vec<Town>,
}

const UK_SUFFIXES: [&str; 8] =
    ["uk", "gb", "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland"];

/// `q` without `suffix`, compared ignoring ASCII case. Never cuts inside a character.
fn strip_ascii_suffix<'a>(q: &'a str, suffix: &str) -> Option<&'a str> {
    let cut = q.len().checked_sub(suffix.len())?;
    (q.is_char_boundary(cut) && q[cut..].eq_ignore_ascii_case(suffix)).then(|| &q[..cut])
}

/// Split `Cardiff, UK` or `Cork, IE` into the place text and a country code.
/// Every cut is made on `q` itself, so no character can be split.
fn country_suffix(q: &str) -> (&str, Option<String>) {
    {
        for suffix in UK_SUFFIXES {
            if let Some(head) = strip_ascii_suffix(q, suffix) {
                let trimmed = head.trim_end_matches(|c: char| c.is_whitespace());
                let separated = trimmed.len() < head.len();
                let place = if let Some(before) = trimmed.strip_suffix(',') {
                    Some(before.len())
                } else if separated {
                    Some(trimmed.len())
                } else {
                    None
                };
                if let Some(end) = place {
                    return (&q[..end], Some("GB".into()));
                }
            }
        }
        // A two-letter country code after a comma.
        let bytes = q.as_bytes();
        if bytes.len() >= 3 && bytes[bytes.len() - 2..].iter().all(u8::is_ascii_alphabetic) {
            let head = q[..q.len() - 2].trim_end_matches(|c: char| c.is_whitespace());
            if let Some(before) = head.strip_suffix(',') {
                return (&q[..before.len()], Some(q[q.len() - 2..].to_ascii_uppercase()));
            }
        }
    }
    (q, None)
}

/// Remove a leading saint abbreviation, returning the rest of the name.
fn saint(text: &str) -> Option<&str> {
    let lower = text.to_ascii_lowercase();
    let rest = if lower.starts_with("saint") {
        &text[5..]
    } else if lower.starts_with("st.") {
        &text[3..]
    } else if lower.starts_with("st") {
        &text[2..]
    } else {
        return None;
    };
    let trimmed = rest.trim_start_matches(|c: char| c.is_whitespace());
    (trimmed.len() < rest.len()).then_some(trimmed)
}

pub(crate) fn same_town(name: &str, query: &str) -> bool {
    let canonical = |s: &str| match saint(s) {
        Some(rest) => fold(&format!("Saint {rest}")),
        None => fold(s),
    };
    canonical(name) == canonical(query)
}

impl Towns {
    /// Read the directory's JSON rows. Rows that do not fit are skipped.
    pub fn read(data: &Value) -> Result<Towns, &'static str> {
        let rows = data.arr().ok_or("Invalid town directory")?;
        let rows = rows
            .iter()
            .filter_map(|row| {
                let row = row.arr()?;
                let name = row.first()?.str()?;
                Some(Town {
                    name: name.to_string(),
                    country: row.get(1)?.str()?.to_string(),
                    lat: row.get(2)?.num()?,
                    lon: row.get(3)?.num()?,
                    folded: fold(name),
                })
            })
            .collect();
        Ok(Towns { rows })
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }
    /// The rows in file order, which is population order.
    pub(crate) fn rows(&self) -> &[Town] {
        &self.rows
    }
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// Exact folded names first, then up to six prefix matches.
    fn match_cities(&self, country: Option<&str>, query: &str) -> Vec<Place> {
        let q = fold(query);
        if q.is_empty() {
            return Vec::new();
        }
        let (mut exact, mut prefix) = (Vec::new(), Vec::new());
        for row in self.rows.iter().filter(|r| country.is_none_or(|c| r.country == c)) {
            let is_exact = row.folded == q;
            if is_exact || (row.folded.starts_with(&q) && prefix.len() < 6) {
                let place = Place { name: format!("{}, {}", row.name, row.country), lat: row.lat, lon: row.lon, hint: None };
                if is_exact {
                    exact.push(place);
                    if exact.len() == 6 {
                        break;
                    }
                } else {
                    prefix.push(place);
                }
            }
        }
        exact.extend(prefix);
        exact.truncate(6);
        exact
    }

    /// Resolve a country suffix and give same-name settlements a nearby landmark.
    pub fn search(&self, query: &str) -> Vec<Place> {
        let q = crate::json::js_trim(query);
        let (text, country) = country_suffix(q);
        let mut hits = self.match_cities(country.as_deref(), text);
        if let Some(rest) = saint(text) {
            for prefix in ["Saint ", "St ", "St. "] {
                let variant = format!("{prefix}{rest}");
                if variant.to_lowercase() != text.to_lowercase() {
                    hits.extend(self.match_cities(country.as_deref(), &variant));
                }
            }
        }
        let strength = |hit: &Place| {
            let name = hit.name.get(..hit.name.len().saturating_sub(4)).unwrap_or(&hit.name);
            if !same_town(name, text) {
                0
            } else if hit.name.ends_with("GB") || hit.name.ends_with("IE") {
                2
            } else {
                1
            }
        };
        hits.sort_by_key(|hit| std::cmp::Reverse(strength(hit)));
        hits.truncate(6);
        let names: Vec<String> = hits.iter().map(|h| h.name.clone()).collect();
        for (i, hit) in hits.iter_mut().enumerate() {
            if !names.iter().enumerate().any(|(j, n)| j != i && *n == hit.name) {
                continue;
            }
            let mut nearest = 120.;
            let scale = (hit.lat * std::f64::consts::PI / 180.).cos();
            for row in self.rows.iter().take(15000) {
                if (row.lat - hit.lat).abs() > 1.1
                    || !hit.name.ends_with(&format!(", {}", row.country))
                    || hit.name == format!("{}, {}", row.name, row.country)
                {
                    continue;
                }
                let km = (row.lat - hit.lat).hypot((row.lon - hit.lon) * scale) * 111.2;
                if km < nearest {
                    nearest = km;
                    hit.hint = Some(format!("{:.1} km from {}", km, row.name));
                }
            }
            if hit.hint.is_none() {
                hit.hint = Some(format!("{:.3}, {:.3}", hit.lat, hit.lon));
            }
        }
        hits
    }
}

/// The broad postcode area to request from the map server, such as `CF`.
/// Only these letters leave the device; the full code is matched locally.
pub fn postcode_area(query: &str) -> Option<String> {
    let q: String = crate::json::js_trim(query).to_uppercase();
    let b = q.as_bytes();
    let letters = b.iter().take_while(|c| c.is_ascii_uppercase()).count();
    if !(1..=2).contains(&letters) {
        return None;
    }
    let mut i = letters;
    if !b.get(i).is_some_and(u8::is_ascii_digit) {
        return None;
    }
    i += 1;
    // Optional second district character, then optional spaces.
    let tail = |i: usize| -> bool {
        let mut j = i;
        while b.get(j).is_some_and(|c| c.is_ascii_whitespace()) {
            j += 1;
        }
        b.len() == j + 3 && b[j].is_ascii_digit() && b[j + 1].is_ascii_uppercase() && b[j + 2].is_ascii_uppercase()
    };
    let ok = tail(i) || (b.get(i).is_some_and(|c| c.is_ascii_alphanumeric()) && tail(i + 1));
    ok.then(|| q[..letters].to_string())
}

/// Find the full code in a downloaded area pack.
pub fn from_pack(pack: &Value, query: &str) -> Vec<Place> {
    let code: String = query.to_uppercase().chars().filter(|c| !c.is_whitespace()).collect();
    let Some(rows) = pack.arr() else { return Vec::new() };
    for row in rows {
        let Some(r) = row.arr() else { continue };
        let Some(name) = r.first().and_then(Value::str) else { continue };
        if name.chars().filter(|c| !c.is_whitespace()).collect::<String>() == code {
            let area = r.get(1).and_then(Value::str).unwrap_or("");
            if let (Some(lat), Some(lon)) = (r.get(2).and_then(Value::num), r.get(3).and_then(Value::num)) {
                return vec![Place { name: format!("{name}, {area}"), lat, lon, hint: None }];
            }
        }
    }
    Vec::new()
}

/// Read typed coordinates such as `51.4816, -3.1791`.
pub fn coordinates(query: &str) -> Option<Place> {
    let mut parts = query.split(|c: char| c == ',' || c.is_whitespace()).filter(|p| !p.is_empty());
    let lat: f64 = parts.next()?.parse().ok()?;
    let lon: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return None;
    }
    Some(Place { name: format!("{lat:.5}, {lon:.5}"), lat, lon, hint: Some("Typed coordinates".into()) })
}

/// Distance helper for ranking results near a chosen start.
pub fn metres_between(a: &Place, lat: f64, lon: f64) -> f64 {
    distance(a.lat, a.lon, lat, lon)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn country_suffix_never_splits_a_character() {
        // Lowercasing changes byte lengths here but keeps the total equal.
        assert_eq!(country_suffix("\u{23A}\u{23A},\u{A0}u\u{212A}").1, None);
        assert_eq!(country_suffix("Cardiff, UK"), ("Cardiff", Some("GB".into())));
        assert_eq!(country_suffix("Cardiff wales"), ("Cardiff", Some("GB".into())));
        assert_eq!(country_suffix("é, ie"), ("é", Some("IE".into())));
        for q in ["\u{A0}uk", "Ⱥ,\u{A0}gb", "\u{212A}", "ẞ uk", "ǅ, wales"] {
            let _ = country_suffix(q);
        }
    }

    use crate::json::parse;

    fn towns() -> Towns {
        let rows = r#"[["London","GB",51.50853,-0.12574],["Cardiff","GB",51.48,-3.18],["Newport","GB",51.58774,-2.99835],
          ["Newport","GB",50.70107,-1.29209],["Saint Davids","GB",51.88,-5.27],["Ystradgynlais","GB",51.78,-3.75],
          ["Cardiff","US",33.6,-83.3],["Bogotá","CO",4.6,-74.08]]"#;
        Towns::read(&parse(rows.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn folds_accents_and_case() {
        assert_eq!(fold(" Bogotá "), "bogota");
        assert_eq!(fold("Ŵyddgrug"), "wyddgrug");
        assert_eq!(fold("ĲSSEL"), "ĳssel");
    }

    #[test]
    fn prefers_local_exact_names() {
        let found = towns().search("cardiff");
        assert_eq!(found[0].name, "Cardiff, GB");
        assert_eq!(found[1].name, "Cardiff, US");
        let uk = towns().search("Cardiff, UK");
        assert_eq!(uk.len(), 1);
        assert_eq!(towns().search("bogota")[0].name, "Bogotá, CO");
        assert_eq!(towns().search("St Davids")[0].name, "Saint Davids, GB");
        assert_eq!(towns().search("Cardiff, us")[0].name, "Cardiff, US");
    }

    #[test]
    fn distinguishes_same_name_towns() {
        let found = towns().search("Newport");
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].hint.as_deref(), Some("17.4 km from Cardiff"));
        assert_eq!(found[1].hint.as_deref(), Some("50.701, -1.292"));
    }

    #[test]
    fn postcodes_stay_on_the_device() {
        assert_eq!(postcode_area("cf10 3np"), Some("CF".into()));
        assert_eq!(postcode_area("SW1A 0AA"), Some("SW".into()));
        assert_eq!(postcode_area("M1 1AE"), Some("M".into()));
        assert_eq!(postcode_area("Cardiff"), None);
        assert_eq!(postcode_area("CF10"), None);
        let pack = parse(br#"[["CF10 3NP","Cardiff",51.4816,-3.1791]]"#).unwrap();
        assert_eq!(from_pack(&pack, "cf103np")[0].name, "CF10 3NP, Cardiff");
        assert!(from_pack(&pack, "CF10 3NQ").is_empty());
    }

    #[test]
    fn reads_coordinates() {
        assert_eq!(coordinates("51.4816, -3.1791").unwrap().lat, 51.4816);
        assert!(coordinates("91, 0").is_none());
        assert!(coordinates("Cardiff").is_none());
    }
}
