//! Street and landmark search over the planner's fixed public files, so a
//! typed name never leaves the device. Ported from docs/map/names.js,
//! docs/map/streets.js, docs/directory.js, docs/lookup.js and
//! docs/entrances.js, which remain the oracles. `Directory::search` is the
//! app's own order: towns, then local matches, as the planner draws them.
//!
//! Only the small files are bundled (landmarks and town-centre streets), so
//! a miss never proves that a place does not exist.

use crate::geo::distance;
use crate::json::{each_element, js_len, js_slice, obj, Value};
use crate::name_fold::{DECOMPOSE, LETTER, MARK, NUMBER};
use crate::places::{coordinates, same_name, same_town, Place, Towns};
use forgesworn_map::streets::Index;
use std::cmp::Ordering;

// ---------- Text, as the planner's JavaScript sees it ----------

fn in_ranges(c: char, table: &[(u32, u32)]) -> bool {
    let c = c as u32;
    table
        .binary_search_by(|&(lo, hi)| {
            if hi < c {
                Ordering::Less
            } else if lo > c {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        })
        .is_ok()
}

/// `\p{L}`.
fn is_letter(c: char) -> bool {
    in_ranges(c, &LETTER)
}

/// JavaScript `\s`: WhiteSpace and LineTerminator, without U+0085.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{B}'
            | '\u{C}'
            | '\r'
            | ' '
            | '\u{A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// Characters a JavaScript `.` refuses.
fn line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// JavaScript `split(/\s+/)`.
fn split_space(s: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut chars = s.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if js_space(c) {
            parts.push(&s[start..at]);
            let mut end = at + c.len_utf8();
            while let Some(&(next, d)) = chars.peek() {
                if !js_space(d) {
                    break;
                }
                end = next + d.len_utf8();
                chars.next();
            }
            start = end;
        }
    }
    parts.push(&s[start..]);
    parts
}

/// JavaScript string order: UTF-16 code units.
fn cmp16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// JavaScript `/^the\s+/i`: the rest of the text after the article.
fn without_the(s: &str) -> Option<&str> {
    let head = s.get(..3)?;
    if !head.eq_ignore_ascii_case("the") {
        return None;
    }
    let rest = &s[3..];
    let tail = rest.trim_start_matches(js_space);
    (tail.len() < rest.len()).then_some(tail)
}

/// The planner's `foldName`: lower case, canonical decomposition without
/// marks, no apostrophes, `&` read as "and", and every run of characters
/// outside `\p{L}` and `\p{N}` as one space.
pub fn fold_name(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    for c in text.to_lowercase().chars() {
        if in_ranges(c, &MARK) {
            continue;
        }
        let code = c as u32;
        if (0xAC00..=0xD7A3).contains(&code) {
            let s = code - 0xAC00;
            let jamo = [0x1100 + s / 588, 0x1161 + (s % 588) / 28, 0x11A7 + s % 28];
            let count = if s.is_multiple_of(28) { 2 } else { 3 };
            plain.extend(jamo[..count].iter().filter_map(|&j| char::from_u32(j)));
            continue;
        }
        match DECOMPOSE.binary_search_by_key(&code, |&(k, _)| k) {
            Ok(i) => plain.push_str(DECOMPOSE[i].1),
            Err(_) => plain.push(c),
        }
    }
    let mut out = String::with_capacity(plain.len());
    let mut gap = false;
    let mut emit = |c: char, out: &mut String| {
        if in_ranges(c, &LETTER) || in_ranges(c, &NUMBER) {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        } else {
            gap = true;
        }
    };
    for c in plain.chars() {
        match c {
            '\'' | '\u{2019}' => {}
            '&' => " and ".chars().for_each(|c| emit(c, &mut out)),
            c => emit(c, &mut out),
        }
    }
    out
}

const ENDINGS: [(&str, &str); 15] = [
    ("st", "street"),
    ("rd", "road"),
    ("ave", "avenue"),
    ("av", "avenue"),
    ("ln", "lane"),
    ("pl", "place"),
    ("sq", "square"),
    ("dr", "drive"),
    ("cres", "crescent"),
    ("ct", "court"),
    ("gdns", "gardens"),
    ("blvd", "boulevard"),
    ("ter", "terrace"),
    ("tce", "terrace"),
    ("cl", "close"),
];

/// The planner's `streetKey`: a folded name with its last word written out.
pub fn street_key(text: &str) -> String {
    let mut key = fold_name(text);
    let tail = key.bytes().rev().take_while(u8::is_ascii_lowercase).count();
    let cut = key.len() - tail;
    if tail > 0 && cut > 0 && key.as_bytes()[cut - 1] == b' ' {
        if let Some((_, full)) = ENDINGS.iter().find(|(short, _)| *short == &key[cut..]) {
            key.truncate(cut);
            key.push_str(full);
        }
    }
    key
}

/// The planner's `postcode` test.
fn is_postcode(query: &str) -> bool {
    let q = trim(query).to_uppercase();
    let b = q.as_bytes();
    let letters = b.iter().take_while(|c| c.is_ascii_uppercase()).count();
    if !(1..=2).contains(&letters) || !b.get(letters).is_some_and(u8::is_ascii_digit) {
        return false;
    }
    let rest = |i: usize| {
        let mut j = i;
        while let Some(c) = q.get(j..).and_then(|s| s.chars().next()).filter(|&c| js_space(c)) {
            j += c.len_utf8();
        }
        b.len() == j + 3 && b[j].is_ascii_digit() && b[j + 1].is_ascii_uppercase() && b[j + 2].is_ascii_uppercase()
    };
    let i = letters + 1;
    rest(i) || (b.get(i).is_some_and(|c| c.is_ascii_digit() || c.is_ascii_uppercase()) && rest(i + 1))
}

const ROAD_WORDS: [&str; 44] = [
    "st", "str", "street", "rd", "road", "avenue", "ave", "av", "place", "pl", "lane", "ln", "way", "cres",
    "crescent", "gdns", "gardens", "drive", "dr", "terrace", "ter", "tce", "broadway", "parade", "square", "sq",
    "boulevard", "blvd", "ct", "court", "close", "cl", "quay", "row", "walk", "hill", "grove", "mews", "parkway",
    "esplanade", "strand", "highway", "bridge", "green",
];

/// The planner's `roadWord` test: a road word ends the name, perhaps with a
/// full stop and a compass word after it. ASCII case is ignored.
fn road_word(text: &str) -> bool {
    let ends_with = |s: &str, end: &str| {
        s.len() >= end.len() && s.is_char_boundary(s.len() - end.len()) && s[s.len() - end.len()..].eq_ignore_ascii_case(end)
    };
    let mut bodies = vec![text];
    for dir in ["east", "west", "north", "south", "upper", "lower"] {
        let suffix = format!(" {dir}");
        if ends_with(text, &suffix) {
            bodies.push(&text[..text.len() - suffix.len()]);
        }
    }
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    bodies.into_iter().any(|body| {
        let mut forms = vec![body];
        if let Some(stem) = body.strip_suffix('.') {
            forms.push(stem);
        }
        forms.into_iter().any(|s| {
            ROAD_WORDS.iter().any(|w| {
                ends_with(s, w) && {
                    let at = s.len() - w.len();
                    at == 0 || !word(s.as_bytes()[at - 1])
                }
            })
        })
    })
}

// ---------- The landmark list ----------

struct Entry {
    y: f64,
    x: f64,
    main: bool,
}

struct Landmark {
    name: String,
    kind: String,
    y: f64,
    x: f64,
    aliases: Vec<String>,
    /// `None` when the planner would offer no entrances at all.
    entries: Option<Vec<Entry>>,
}

impl Landmark {
    fn read(row: &Value) -> Option<Landmark> {
        let row = row.arr()?;
        let entries = row.get(4).and_then(Value::arr).filter(|list| list.len() <= 8).map(|list| {
            list.iter()
                .filter_map(|e| {
                    let e = e.arr()?;
                    let (y, x) = (e.first()?.num()?, e.get(1)?.num()?);
                    let kind = e.get(2)?.str()?;
                    let integer = |n: f64| n.is_finite() && n.fract() == 0.;
                    (integer(y) && integer(x) && matches!(kind, "main" | "entrance" | "gate"))
                        .then_some(Entry { y, x, main: kind == "main" })
                })
                .collect()
        });
        Some(Landmark {
            name: row.first()?.str()?.to_string(),
            kind: row.get(1)?.str()?.to_string(),
            y: row.get(2)?.num()?,
            x: row.get(3)?.num()?,
            aliases: row
                .get(6)
                .and_then(Value::arr)
                .map(|list| list.iter().filter_map(|n| n.str().map(str::to_string)).collect())
                .unwrap_or_default(),
            entries,
        })
    }
}

const NO_MATCH: u8 = u8::MAX;

struct NameHit {
    tier: u8,
    score: f64,
    i: u32,
    alias: Option<usize>,
}

/// Port of `createNameIndex`: one posting per distinct two-unit word prefix.
/// Postings are sorted (key, row) pairs, so each bucket lists rows in order.
struct NameIndex {
    prefixes: Vec<(u32, u32)>,
    initials: Vec<(Vec<u16>, u32)>,
    names: Vec<String>,
    aliases: Vec<Vec<String>>,
}

/// The first two UTF-16 units of a word of at least two.
fn prefix(word: &str) -> u32 {
    let mut units = word.encode_utf16();
    let a = units.next().unwrap_or(0);
    let b = units.next().unwrap_or(0);
    (u32::from(a) << 16) | u32::from(b)
}

fn bucket<'a, K: Ord, Q: ?Sized + Ord>(list: &'a [(K, u32)], key: &Q, borrow: impl Fn(&K) -> &Q) -> &'a [(K, u32)] {
    let lo = list.partition_point(|(k, _)| borrow(k) < key);
    let hi = lo + list[lo..].partition_point(|(k, _)| borrow(k) == key);
    &list[lo..hi]
}

impl NameIndex {
    fn new(rows: &[Landmark]) -> NameIndex {
        let mut index = NameIndex { prefixes: Vec::new(), initials: Vec::new(), names: Vec::with_capacity(rows.len()), aliases: Vec::with_capacity(rows.len()) };
        for (i, row) in rows.iter().enumerate() {
            let i = i as u32;
            let primary = index.index_name(&row.name, i);
            index.names.push(primary);
            let keys = row.aliases.iter().map(|name| index.index_name(name, i)).collect();
            index.aliases.push(keys);
        }
        index.prefixes.sort_unstable();
        index.prefixes.dedup();
        index.initials.sort_unstable();
        index.initials.dedup();
        index
    }

    fn index_name(&mut self, name: &str, i: u32) -> String {
        let key = fold_name(name);
        let mut indexed = false;
        for word in key.split(' ') {
            if js_len(word) < 2 {
                continue;
            }
            self.prefixes.push((prefix(word), i));
            indexed = true;
        }
        if !indexed && js_len(&key) >= 3 {
            self.initials.push((key.encode_utf16().collect(), i));
        }
        format!(" {key}")
    }

    fn matches(&self, text: &str, limit: usize, rank: impl Fn(usize) -> f64) -> Vec<NameHit> {
        let query = fold_name(text);
        let words: Vec<&str> = query.split(' ').collect();
        let mut pool: Option<Vec<u32>> = None;
        for word in &words {
            if js_len(word) < 2 {
                continue;
            }
            let found = bucket(&self.prefixes, &prefix(word), |k| k);
            if found.is_empty() {
                return Vec::new();
            }
            if pool.as_ref().is_none_or(|p| found.len() < p.len()) {
                pool = Some(found.iter().map(|&(_, i)| i).collect());
            }
        }
        if pool.is_none() && js_len(&query) >= 3 {
            let key: Vec<u16> = query.encode_utf16().collect();
            let found = bucket(&self.initials, key.as_slice(), |k| k.as_slice());
            if !found.is_empty() {
                pool = Some(found.iter().map(|&(_, i)| i).collect());
            }
        }
        let Some(pool) = pool else { return Vec::new() };
        let start = format!(" {query}");
        let tokens: Vec<String> = words.iter().map(|w| format!(" {w}")).collect();
        let tier_of = |name: &str| {
            if name == start {
                0
            } else if name.starts_with(&start) {
                2
            } else if tokens.iter().all(|t| name.contains(t.as_str())) {
                4
            } else {
                NO_MATCH
            }
        };
        let mut hits: Vec<NameHit> = Vec::new();
        for i in pool {
            let Some(primary) = self.names.get(i as usize) else { continue };
            let mut tier = tier_of(primary);
            let mut alias = None;
            if tier != 0 {
                for (j, key) in self.aliases[i as usize].iter().enumerate() {
                    let order = tier_of(key).saturating_add(1);
                    if order < tier {
                        tier = order;
                        alias = Some(j);
                    }
                }
            }
            if tier == NO_MATCH || (hits.len() == limit && hits[limit - 1].tier < tier) {
                continue;
            }
            let score = rank(i as usize);
            if !score.is_finite() {
                continue;
            }
            let mut at = hits.len();
            while at > 0 {
                let other = &hits[at - 1];
                if other.tier < tier || (other.tier == tier && other.score <= score) {
                    break;
                }
                at -= 1;
            }
            if at == limit {
                continue;
            }
            hits.insert(at, NameHit { tier, score, i, alias });
            if hits.len() > limit {
                hits.pop();
            }
        }
        hits
    }
}

// ---------- Results ----------

/// A centre for ranking and hints: a chosen place or a named town.
#[derive(Clone)]
struct Centre {
    name: Option<String>,
    lat: f64,
    lon: f64,
}

/// One search result. Landmark and street fields are kept for merging.
#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    pub kind: &'static str,
    pub name: String,
    pub hint: Option<String>,
    pub lat: f64,
    pub lon: f64,
    /// For a landmark with one tagged main entrance: the entrance, and the
    /// place name that says so.
    pub door: Option<(f64, f64, String)>,
    venue_type: Option<String>,
    alias: Option<String>,
    station: bool,
    street: Option<String>,
}

impl Hit {
    fn place(p: &Place) -> Hit {
        Hit {
            kind: "town",
            name: p.name.clone(),
            hint: p.hint.clone(),
            lat: p.lat,
            lon: p.lon,
            door: None,
            venue_type: None,
            alias: None,
            station: false,
            street: None,
        }
    }

    /// The JSON a host draws. `lat` and `lon` are where to route.
    pub fn json(&self) -> Value {
        let (lat, lon, label) = match &self.door {
            Some((lat, lon, label)) => (*lat, *lon, Some(Value::Str(label.clone()))),
            None => (self.lat, self.lon, None),
        };
        obj(vec![
            ("kind", Some(Value::Str(self.kind.into()))),
            ("name", Some(Value::Str(self.name.clone()))),
            ("hint", self.hint.clone().map(Value::Str)),
            ("lat", Some(Value::Num(lat))),
            ("lon", Some(Value::Num(lon))),
            ("label", label),
        ])
    }
}

fn kilometres(km: f64, precise: bool) -> String {
    if km < 1. {
        format!("{} m", (km * 1000.).round())
    } else if precise || km < 100. {
        format!("{km:.1} km")
    } else {
        format!("{km:.0} km")
    }
}

/// A parsed street query, as `streetQuery` returns it.
struct StreetQuery {
    query: String,
    number: Option<String>,
    centre: Option<Centre>,
    metres: Option<f64>,
    likely: bool,
}

struct Pin {
    name: String,
    lat: f64,
    lon: f64,
}

/// The town directory with a landmark list and an RVS1 street list: the
/// bundled subsets, or the planner's full lists once downloaded.
pub struct Directory {
    towns: Towns,
    landmarks: Vec<Landmark>,
    index: NameIndex,
    streets: Vec<u8>,
    /// The full venue and street lists, which the planner joins differently.
    complete: bool,
    by_latitude: Vec<usize>,
    /// Town centres with complete street coverage, first row wins.
    radius: Vec<((u64, u64), f64)>,
}

fn point_key(lat: f64, lon: f64) -> (u64, u64) {
    ((lat + 0.).to_bits(), (lon + 0.).to_bits())
}

impl Directory {
    /// Index the lists: landmark rows as JSON and an RVS1 street index.
    /// `complete` says they are the planner's full lists rather than the
    /// bundled subsets. An empty landmark or street list is allowed; any
    /// other unreadable input is refused.
    pub fn new(towns: Towns, landmarks: &[u8], streets: Vec<u8>, complete: bool) -> Result<Directory, &'static str> {
        let mut rows = Vec::new();
        if !landmarks.is_empty() {
            // Row by row, so the full list never exists as one parsed tree.
            each_element(landmarks, |row| rows.extend(Landmark::read(&row))).map_err(|e| if e == "Expected an array" { "Invalid landmark list" } else { e })?;
        }
        if !streets.is_empty() {
            Index::new(&streets).map_err(|_| "Invalid street index")?;
        }
        let index = NameIndex::new(&rows);
        let mut by_latitude: Vec<usize> = (0..towns.rows().len()).collect();
        by_latitude.sort_by(|&a, &b| towns.rows()[a].lat.partial_cmp(&towns.rows()[b].lat).unwrap_or(Ordering::Equal));
        let mut radius: Vec<((u64, u64), f64)> = towns
            .rows()
            .iter()
            .filter(|r| r.country == "GB" || r.country == "IE")
            .enumerate()
            .map(|(rank, row)| {
                let metres = match rank {
                    0..8 => 2500.,
                    8..100 => 1000.,
                    100..700 => 500.,
                    700..2000 => 240.,
                    _ => 60.,
                };
                (point_key(row.lat, row.lon), metres)
            })
            .collect();
        radius.sort_by_key(|(key, _)| *key);
        radius.dedup_by_key(|(key, _)| *key);
        Ok(Directory { towns, landmarks: rows, index, streets, complete, by_latitude, radius })
    }

    // ----- lookup.js helpers -----

    fn exact_town(&self, text: &str) -> Option<Centre> {
        self.towns
            .search(text)
            .into_iter()
            .find(|p| (p.name.ends_with(", GB") || p.name.ends_with(", IE")) && same_town(&p.name[..p.name.len() - 4], text))
            .map(|p| Centre { name: Some(p.name), lat: p.lat, lon: p.lon })
    }

    fn nearby_town(&self, name: &str, lat: f64, lon: f64) -> String {
        let rows = self.towns.rows();
        let lo = self.by_latitude.partition_point(|&i| rows[i].lat < lat - 0.18);
        let mut closest: Option<&str> = None;
        let mut best = 20000.;
        for &i in &self.by_latitude[lo..] {
            let row = &rows[i];
            if row.lat > lat + 0.18 {
                break;
            }
            if row.name == name || (row.lon - lon).abs() > 0.4 {
                continue;
            }
            let d = distance(row.lat, row.lon, lat, lon);
            if d < best {
                best = d;
                closest = Some(&row.name);
            }
        }
        match closest {
            Some(town) if !town.is_empty() => format!("near {town}"),
            _ => format!("{lat:.3}, {lon:.3}"),
        }
    }

    fn centre_radius(&self, centre: &Centre) -> f64 {
        let key = point_key(centre.lat, centre.lon);
        self.radius.binary_search_by_key(&key, |(k, _)| *k).map_or(0., |i| self.radius[i].1)
    }

    // ----- directory.js, landmark branch -----

    fn landmark_point(&self, i: usize, alias: Option<String>, station: bool) -> Hit {
        let row = &self.landmarks[i];
        let (lat, lon) = (row.y / 1e5, row.x / 1e5);
        Hit {
            kind: "place",
            name: row.name.clone(),
            hint: None,
            lat,
            lon,
            door: self.main_entrance(row, lat, lon),
            venue_type: Some(row.kind.clone()),
            alias,
            station,
            street: None,
        }
    }

    /// `accessPoints` then `chooseAccess`: only an unambiguous tagged main
    /// entrance replaces the pin. The label is `selectedPoint`'s name later.
    fn main_entrance(&self, row: &Landmark, lat: f64, lon: f64) -> Option<(f64, f64, String)> {
        let entries = row.entries.as_ref()?;
        let mut points = vec![(lat, lon)];
        let mut mains = Vec::new();
        for e in entries {
            if !(4950000. ..=6110000.).contains(&e.y) || !(-1080000. ..=210000.).contains(&e.x) {
                continue;
            }
            let (y, x) = (e.y / 1e5, e.x / 1e5);
            if points.contains(&(y, x)) {
                continue;
            }
            if distance(lat, lon, y, x).round() > 1001. {
                continue;
            }
            points.push((y, x));
            if e.main {
                mains.push((y, x));
            }
        }
        match mains[..] {
            [(y, x)] => Some((y, x, String::new())),
            _ => None,
        }
    }

    fn rank_rows(&self, centre: Option<&Centre>, metres: Option<f64>, i: usize) -> f64 {
        let row = &self.landmarks[i];
        match centre {
            Some(c) => {
                let d = distance(c.lat, c.lon, row.y / 1e5, row.x / 1e5);
                if metres.is_some_and(|m| m != 0. && d > m) {
                    f64::INFINITY
                } else {
                    d
                }
            }
            None => {
                if matches!(row.kind.as_str(), "attraction" | "museum" | "station") {
                    0.
                } else {
                    1.
                }
            }
        }
    }

    fn station_matches(&self, query: &str, centre: Option<&Centre>, metres: Option<f64>) -> Vec<usize> {
        let tail = query.trim_end_matches(|c: char| c == '.' || js_space(c));
        if tail.len() < 7 || !tail.is_char_boundary(tail.len() - 7) || !tail[tail.len() - 7..].eq_ignore_ascii_case("station") {
            return Vec::new();
        }
        let folded = fold_name(query);
        let mut words: Vec<&str> = folded.split(' ').collect();
        if words.pop() != Some("station") {
            return Vec::new();
        }
        let mode = words.last().copied();
        let bus = matches!(mode, Some("bus" | "coach"));
        if bus || matches!(mode, Some("train" | "railway" | "rail")) {
            words.pop();
        }
        let base = words.join(" ");
        if js_len(&base) < 2 {
            return Vec::new();
        }
        self.index
            .matches(&base, 6, |i| {
                let row = &self.landmarks[i];
                let fits = if bus {
                    row.kind == "bus_station"
                } else {
                    matches!(row.kind.as_str(), "station" | "railway_station" | "train_station")
                };
                if !fits || self.index.names[i][1..] != base {
                    return f64::INFINITY;
                }
                self.rank_rows(centre, metres, i)
            })
            .into_iter()
            .map(|h| h.i as usize)
            .collect()
    }

    fn landmarks_named(&self, query: &str, centre: Option<&Centre>, metres: Option<f64>) -> Vec<Hit> {
        let results = self.index.matches(query, 6, |i| self.rank_rows(centre, metres, i));
        let stations = self.station_matches(query, centre, metres);
        let mut hits: Vec<usize> = results
            .iter()
            .filter(|r| !stations.contains(&(r.i as usize)) || r.tier < 2)
            .map(|r| r.i as usize)
            .collect();
        if !stations.is_empty() {
            let exact = results.iter().filter(|r| r.tier < 2).count().min(hits.len());
            let extra: Vec<usize> = stations.iter().copied().filter(|i| !hits.contains(i)).collect();
            hits.splice(exact..exact, extra);
        }
        hits.truncate(6);
        hits.into_iter()
            .map(|i| {
                let station = stations.contains(&i);
                let row = &self.landmarks[i];
                let alias = results.iter().find(|r| r.i as usize == i).and_then(|m| {
                    let name = match m.alias {
                        Some(j) => row.aliases.get(j)?,
                        None => &row.name,
                    };
                    (*name != row.name && (m.tier < 2 || !station)).then(|| name.clone())
                });
                self.landmark_point(i, alias, station)
            })
            .collect()
    }

    // ----- lookup.js namedPlaces -----

    fn named_places(&self, text: &str, near: Option<&Centre>, exact_only: bool) -> Vec<Hit> {
        if js_len(text) < 3 || is_postcode(text) {
            return Vec::new();
        }
        let search = |query: &str, centre: Option<&Centre>, metres: Option<f64>| {
            let mut hits = self.landmarks_named(query, centre, metres);
            if exact_only {
                let key = fold_name(query);
                hits.retain(|p| p.station || fold_name(p.alias.as_deref().unwrap_or(&p.name)) == key);
            }
            hits
        };
        let find = |name: &str, centre: Option<&Centre>, metres: Option<f64>| {
            let hits = search(name, centre, metres);
            let Some(short) = without_the(name) else { return hits };
            if hits.first().is_some_and(|h| h.name.to_lowercase() == name.to_lowercase()) {
                return hits;
            }
            let more = search(short, centre, metres);
            if hits.is_empty() {
                return more;
            }
            match more.into_iter().next() {
                Some(first) if first.name.to_lowercase() == short.to_lowercase() => {
                    let others: Vec<Hit> = hits
                        .into_iter()
                        .filter(|p| {
                            p.name != first.name || p.lat != first.lat || p.lon != first.lon || p.venue_type != first.venue_type
                        })
                        .collect();
                    std::iter::once(first).chain(others).take(6).collect()
                }
                _ => hits,
            }
        };
        let mut query = text;
        let mut centre = near.cloned();
        let mut metres = None;
        let comma = text.find(',');
        if let Some(at) = comma {
            query = trim(&text[..at]);
            let town = trim(&text[at + 1..]);
            if town.is_empty() || ["uk", "gb", "ie"].iter().any(|c| town.eq_ignore_ascii_case(c)) {
                return Vec::new();
            }
            let Some(found) = self.exact_town(town) else { return Vec::new() };
            centre = Some(found);
            metres = Some(25000.);
        }
        if js_len(query) < 2 {
            return Vec::new();
        }
        let mut items = find(query, centre.as_ref(), metres);
        if items.is_empty() && comma.is_none() {
            let words = split_space(query);
            for n in (1..=(words.len() - 1).min(3)).rev() {
                let Some(town) = self.exact_town(&words[words.len() - n..].join(" ")) else { continue };
                centre = Some(town);
                metres = Some(25000.);
                items = find(&words[..words.len() - n].join(" "), centre.as_ref(), metres);
                if !items.is_empty() {
                    break;
                }
            }
        }
        for p in &mut items {
            let mut hint = vec![p.venue_type.clone().unwrap_or_default().replace('_', " "), self.nearby_town(&p.name, p.lat, p.lon)];
            if let Some(alias) = &p.alias {
                hint.insert(0, alias.clone());
            }
            if let Some(c) = &centre {
                hint.push(kilometres(distance(c.lat, c.lon, p.lat, p.lon) / 1000., false));
            }
            p.hint = Some(hint.join(" · "));
        }
        items
    }

    // ----- lookup.js streetQuery -----

    fn street_query(&self, text: &str, near: Option<&Centre>) -> Option<StreetQuery> {
        if js_len(text) < 4 || is_postcode(text) {
            return None;
        }
        let mut whole = trim(text);
        if let Some(at) = whole.rfind(',') {
            let country = whole[at + 1..].trim_start_matches(js_space);
            if ["UK", "GB", "IE", "United Kingdom", "Ireland"].iter().any(|c| country.eq_ignore_ascii_case(c)) {
                whole = &whole[..at];
            }
        }
        let pieces: Vec<&str> = whole.split(',').collect();
        let last = pieces.len() - 1;
        let pieces: Vec<&str> = pieces
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let p = if i > 0 { p.trim_start_matches(js_space) } else { p };
                if i < last {
                    p.trim_end_matches(js_space)
                } else {
                    p
                }
            })
            .collect();
        let mut query = pieces[0];
        let parts = &pieces[1..];
        let number = house_number(query).map(|(number, rest)| {
            query = rest;
            number.to_uppercase()
        });
        let mut town = None;
        if !parts.is_empty() {
            town = Some(self.exact_town(&parts.join(", "))?);
        } else if !road_word(query) {
            let words = split_space(query);
            for n in (1..=(words.len() - 1).min(3)).rev() {
                let name = words[..words.len() - n].join(" ");
                if !road_word(&name) && number.is_none() {
                    continue;
                }
                if let Some(found) = self.exact_town(&words[words.len() - n..].join(" ")) {
                    town = Some(found);
                    return self.street_options(&name, number, town, near);
                }
            }
        }
        self.street_options(query, number, town, near)
    }

    fn street_options(&self, query: &str, number: Option<String>, town: Option<Centre>, near: Option<&Centre>) -> Option<StreetQuery> {
        if js_len(query) < 3 || !query.chars().any(is_letter) {
            return None;
        }
        Some(StreetQuery {
            query: query.to_string(),
            likely: number.is_some() || road_word(query),
            number,
            metres: town.as_ref().map(|_| 25000.),
            centre: town.or_else(|| near.cloned()),
        })
    }

    // ----- streets.js streetSearch and the street branch of directory.js -----

    fn street_search(&self, text: &str, rank: &dyn Fn(f64, f64) -> f64, limit: usize) -> Vec<Pin> {
        let Ok(index) = Index::new(&self.streets) else { return Vec::new() };
        let key = street_key(text);
        if js_len(&key) < 2 {
            return Vec::new();
        }
        let label = |i: usize| index.row(i).ok();
        let (mut lo, mut hi) = (0, index.len());
        while lo < hi {
            let mid = (lo + hi) / 2;
            let Some((name, _)) = label(mid) else { return Vec::new() };
            if cmp16(&street_key(name), &key) == Ordering::Less {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        struct Best {
            tier: u8,
            score: f64,
            pin: Pin,
        }
        let mut best: Vec<Best> = Vec::new();
        for i in lo..index.len() {
            let Some((name, pins)) = label(i) else { return Vec::new() };
            let full = street_key(name);
            let tier = if full == key { 0 } else { 1 };
            if tier == 1 && (js_len(&key) < 4 || !full.starts_with(&key)) {
                break;
            }
            if tier == 1 && best.len() == limit && best[limit - 1].tier == 0 {
                break;
            }
            for pin in pins {
                let Ok((code, y, x)) = pin else { return Vec::new() };
                if code != 0 {
                    continue;
                }
                let (lat, lon) = (f64::from(y) / 1e5, f64::from(x) / 1e5);
                let score = rank(lat, lon);
                if !score.is_finite() {
                    continue;
                }
                let mut at = best.len();
                while at > 0 {
                    let other = &best[at - 1];
                    if other.tier < tier || (other.tier == tier && other.score <= score) {
                        break;
                    }
                    at -= 1;
                }
                if at == limit {
                    continue;
                }
                best.insert(at, Best { tier, score, pin: Pin { name: name.to_string(), lat, lon } });
                if best.len() > limit {
                    best.pop();
                }
            }
        }
        best.into_iter().map(|b| b.pin).collect()
    }

    /// The town-centre list keeps only exact names; the full list keeps
    /// longer names that start with the query unless `exact_only`.
    fn find_streets(&self, query: &str, centre: Option<&Centre>, metres: Option<f64>, exact_only: bool) -> Vec<Pin> {
        let rank = |lat: f64, lon: f64| match centre {
            Some(c) => {
                let d = distance(c.lat, c.lon, lat, lon);
                if metres.is_some_and(|m| m != 0. && d > m) {
                    f64::INFINITY
                } else {
                    d
                }
            }
            None => 0.,
        };
        let key = street_key(query);
        let mut pins = self.street_search(query, &rank, 24);
        if !self.complete || exact_only {
            pins.retain(|p| street_key(&p.name) == key);
        }
        let other = if let Some(rest) = key.strip_prefix("st ") {
            format!("saint {rest}")
        } else if let Some(rest) = key.strip_prefix("saint ") {
            format!("st {rest}")
        } else if metres.is_some_and(|m| m != 0.) && key.starts_with("the ") {
            key[4..].to_string()
        } else {
            return pins;
        };
        let extra: Vec<Pin> = self.street_search(&other, &rank, 24).into_iter().filter(|p| street_key(&p.name) == other).collect();
        if extra.is_empty() {
            return pins;
        }
        let (mut exact, rest): (Vec<Pin>, Vec<Pin>) = pins.into_iter().partition(|p| street_key(&p.name) == key);
        exact.extend(extra);
        exact.sort_by(|a, b| rank(a.lat, a.lon).partial_cmp(&rank(b.lat, b.lon)).unwrap_or(Ordering::Equal));
        exact.extend(rest);
        exact.truncate(24);
        exact
    }

    // ----- lookup.js streetResults -----

    fn street_results(&self, options: &StreetQuery, pins: Vec<Pin>) -> Vec<Hit> {
        let mut hits: Vec<Hit> = Vec::new();
        for pin in pins {
            let same = |h: &Hit| h.street.as_deref() == Some(pin.name.as_str());
            if hits.iter().any(|h| same(h) && distance(pin.lat, pin.lon, h.lat, h.lon) < 2400.) {
                continue;
            }
            let near = self.nearby_town(&pin.name, pin.lat, pin.lon);
            let town = options.metres.and(options.centre.as_ref()).and_then(|c| c.name.as_deref()).map(|n| js_slice(n, js_len(n).saturating_sub(4)));
            let km = options.centre.as_ref().map(|c| distance(c.lat, c.lon, pin.lat, pin.lon) / 1000.);
            let locality = match (&town, km) {
                (Some(t), Some(km)) if km <= 5. && !hits.iter().any(same) => t.clone(),
                _ => near.strip_prefix("near ").unwrap_or(&near).to_string(),
            };
            let name = format!("{}, {locality}", pin.name);
            let mut details = vec![if options.number.is_some() { "Street only" } else { "Street pin" }.to_string()];
            if town.as_ref() == Some(&locality) {
                details.push(near.clone());
            }
            if let Some(km) = km {
                let from = match &town {
                    Some(t) => format!(" from {t}"),
                    None => " away".into(),
                };
                details.push(kilometres(km, true) + &from);
            }
            hits.push(Hit {
                kind: "street",
                name: js_slice(&name, 100),
                hint: Some(details.join(" · ")),
                lat: pin.lat,
                lon: pin.lon,
                door: None,
                venue_type: None,
                alias: None,
                station: false,
                street: Some(pin.name),
            });
            if hits.len() == 4 {
                break;
            }
        }
        hits
    }

    // ----- maps.js combine and firstMatches, small files only -----

    fn combine(&self, venues: Vec<Hit>, streets: Vec<Hit>, options: &StreetQuery, text: &str) -> Vec<Hit> {
        let centre = options.centre.as_ref();
        let away = |h: &Hit| centre.map_or(0., |c| distance(c.lat, c.lon, h.lat, h.lon));
        let preferred = |v: &Hit| {
            if options.number.is_some() || v.station || v.alias.as_deref().is_some_and(|a| same_name(a, &options.query)) {
                return true;
            }
            if options.metres.is_none() {
                return same_name(&v.name, text);
            }
            matches!(v.venue_type.as_deref(), Some("square" | "pedestrian_area"))
                && same_name(&v.name, &options.query)
                && streets.first().is_none_or(|s| away(v) <= away(s))
        };
        let (first, rest): (Vec<Hit>, Vec<Hit>) = venues.into_iter().partition(|v| preferred(v));
        first.into_iter().chain(streets).chain(rest).collect()
    }

    fn first_matches(&self, text: &str, near: Option<&Centre>, options: Option<&StreetQuery>, has_locality: bool) -> Vec<Hit> {
        let places = self.named_places(text, near, true);
        let Some(options) = options else { return places };
        let radius = options.metres.and(options.centre.as_ref()).map_or(0., |c| self.centre_radius(c));
        let roads = || {
            let pins = self.find_streets(&options.query, options.centre.as_ref(), Some(radius), true);
            self.street_results(options, pins)
        };
        if options.likely {
            if radius == 0. {
                return places;
            }
            let streets = roads();
            let centre = options.centre.as_ref();
            let square = places.iter().any(|v| {
                matches!(v.venue_type.as_deref(), Some("square" | "pedestrian_area"))
                    && centre.is_some_and(|c| distance(c.lat, c.lon, v.lat, v.lon) <= radius)
            });
            if streets.is_empty() && !square {
                return Vec::new();
            }
            return self.combine(places, streets, options, text);
        }
        if radius == 0. || has_locality {
            return places;
        }
        if let Some(short) = without_the(&options.query) {
            if places.first().is_some_and(|v| same_name(&v.name, short)) {
                return self.combine(places, roads(), options, text);
            }
        }
        if !places.is_empty() {
            return places;
        }
        roads()
    }

    // ----- maps.js localMatches, with both full lists loaded -----

    fn complete_matches(&self, text: &str, near: Option<&Centre>, options: Option<&StreetQuery>, has_locality: bool) -> Vec<Hit> {
        let places = self.named_places(text, near, false);
        let Some(options) = options else { return places };
        let use_street = options.likely
            || (!has_locality
                && match options.metres {
                    Some(m) if m != 0. => !places.iter().any(|v| v.station || same_name(v.alias.as_deref().unwrap_or(&v.name), &options.query)),
                    _ => places.is_empty(),
                });
        if !use_street {
            return places;
        }
        let pins = self.find_streets(&options.query, options.centre.as_ref(), options.metres, false);
        let streets = self.street_results(options, pins);
        self.combine(places, streets, options, text)
    }

    /// Towns first, then local matches. With the bundled subsets: exact
    /// matches, and without those, landmark names that start with or contain
    /// the typed words. With the full lists: places by name, then streets when
    /// the text reads as one. `near` is a point the traveller already chose,
    /// such as the other end of the journey.
    pub fn search(&self, text: &str, near: Option<(f64, f64)>) -> Vec<Hit> {
        let q = trim(text);
        if js_len(q) < 2 {
            return Vec::new();
        }
        if let Some(place) = coordinates(q) {
            let mut hit = Hit::place(&place);
            hit.kind = "coordinates";
            return vec![hit];
        }
        let near = near.map(|(lat, lon)| Centre { name: None, lat, lon });
        let towns: Vec<Hit> = self.towns.search(q).iter().map(Hit::place).collect();
        let options = self.street_query(q, near.as_ref());
        let mut items = if self.complete {
            self.complete_matches(q, near.as_ref(), options.as_ref(), !towns.is_empty())
        } else {
            let first = self.first_matches(q, near.as_ref(), options.as_ref(), !towns.is_empty());
            if first.is_empty() {
                self.named_places(q, near.as_ref(), false)
            } else {
                first
            }
        };
        for item in &mut items {
            if let Some((_, _, label)) = &mut item.door {
                // selectedPoint: the name, with the entrance, in 100 units.
                let extra = " · Main entrance";
                *label = js_slice(&item.name, 100 - js_len(extra)).trim_end_matches(js_space).to_string() + extra;
            }
        }
        towns.into_iter().chain(items).collect()
    }
}

/// `/^([0-9]{1,6}[a-z]?)\s+(.+)$/i`: the number and the rest of the text.
fn house_number(query: &str) -> Option<(&str, &str)> {
    let digits = query.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=6).contains(&digits) {
        return None;
    }
    let mut end = digits;
    if query.as_bytes().get(end).is_some_and(u8::is_ascii_alphabetic) {
        end += 1;
    }
    let number = &query[..end];
    let after = &query[end..];
    let rest = after.trim_start_matches(js_space);
    if rest.len() == after.len() {
        return None;
    }
    if !rest.is_empty() {
        return (!rest.chars().any(line_end)).then_some((number, rest));
    }
    // `\s+` gives one space back for `.+` when nothing else follows.
    let last = after.chars().next_back()?;
    let cut = after.len() - last.len_utf8();
    (cut > 0 && !line_end(last)).then(|| (number, &after[cut..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fold_name_matches_the_planner() {
        assert_eq!(fold_name("  St. Fagans’ Castle & Gardens "), "st fagans castle and gardens");
        assert_eq!(fold_name("Amgueddfa Genedlaethol Caerdydd"), "amgueddfa genedlaethol caerdydd");
        assert_eq!(fold_name("Ŵyddfa"), "wyddfa");
        assert_eq!(fold_name("서울"), "\u{1109}\u{1165}\u{110B}\u{116E}\u{11AF}");
        assert_eq!(fold_name("İstanbul"), "istanbul");
        assert_eq!(street_key("Queen St"), "queen street");
        assert_eq!(street_key("St"), "st");
        assert_eq!(street_key("High St."), "high street");
    }

    #[test]
    fn road_words_and_numbers() {
        assert!(road_word("Queen Street"));
        assert!(road_word("Queen St. East"));
        assert!(road_word("Broadway"));
        assert!(!road_word("Beast"));
        assert!(!road_word("Cardiff upper"));
        assert_eq!(house_number("10 Downing Street"), Some(("10", "Downing Street")));
        assert_eq!(house_number("12a  Bute St"), Some(("12a", "Bute St")));
        assert_eq!(house_number("1234567 Road"), None);
        assert_eq!(house_number("12  "), Some(("12", " ")));
        assert_eq!(house_number("12 \n"), None);
        assert_eq!(house_number("12 a\nb"), None);
    }

    fn directory(towns: &str, landmarks: &str) -> Directory {
        let towns = Towns::read(&crate::json::parse(towns.as_bytes()).unwrap()).unwrap();
        Directory::new(towns, landmarks.as_bytes(), Vec::new(), false).unwrap()
    }

    /// A minimal RVS1 file: labels in key order, one street pin each.
    fn rvs1(rows: &[(&str, i32, i32)]) -> Vec<u8> {
        fn varint(out: &mut Vec<u8>, mut n: u32) {
            while n >= 128 {
                out.push((n & 127) as u8 | 128);
                n >>= 7;
            }
            out.push(n as u8);
        }
        let zigzag = |n: i32| ((n << 1) ^ (n >> 31)) as u32;
        let bodies: Vec<Vec<u8>> = rows
            .iter()
            .map(|(label, y, x)| {
                let mut row = vec![label.len() as u8];
                row.extend(label.as_bytes());
                for n in [0, zigzag(*y), zigzag(*x)] {
                    varint(&mut row, n);
                }
                row
            })
            .collect();
        let mut out = b"RVS1".to_vec();
        out.extend((rows.len() as u32).to_le_bytes());
        let mut at = 12 + 4 * rows.len() as u32;
        for body in &bodies {
            out.extend(at.to_le_bytes());
            at += body.len() as u32;
        }
        out.extend(at.to_le_bytes());
        bodies.iter().for_each(|b| out.extend(b));
        out
    }

    // The full street list also offers longer names that start with the
    // text; the town-centre subset, and an exact-only search, never do.
    #[test]
    fn complete_lists_match_streets_by_prefix() {
        let streets = rvs1(&[("Bute Street", 5147555, -317307), ("Bute Terrace", 5147700, -317200)]);
        let towns = || Towns::read(&crate::json::parse(br#"[["Cardiff","GB",51.48,-3.18]]"#).unwrap()).unwrap();
        let names = |d: &Directory, exact| d.find_streets("Bute", None, None, exact).into_iter().map(|p| p.name).collect::<Vec<_>>();
        let complete = Directory::new(towns(), b"[]", streets.clone(), true).unwrap();
        let subset = Directory::new(towns(), b"[]", streets, false).unwrap();
        assert_eq!(names(&complete, false), ["Bute Street", "Bute Terrace"]);
        assert!(names(&complete, true).is_empty());
        assert!(names(&subset, false).is_empty());
        assert_eq!(names(&subset, false), names(&subset, true));
    }

    #[test]
    fn landmark_rows_are_read_one_at_a_time() {
        let towns = || Towns::read(&crate::json::parse(br#"[["Cardiff","GB",51.48,-3.18]]"#).unwrap()).unwrap();
        let d = Directory::new(towns(), br#" [["Hall","museum",5148000,-318000], 7, ["Bad"]] "#, Vec::new(), true).unwrap();
        assert_eq!(d.landmarks.len(), 1, "Unreadable rows are skipped, as before");
        assert_eq!(Directory::new(towns(), br#"{"rows":[]}"#, Vec::new(), false).err(), Some("Invalid landmark list"));
        assert_eq!(Directory::new(towns(), br#"[["Hall","museum",1,2],"#, Vec::new(), false).err(), Some("Unexpected end of JSON"));
    }

    // Edges the bundled files rarely reach, so the conformance sample cannot
    // pin them: the entrance reach, the longitude window and the street cap.
    #[test]
    fn edges_the_sample_misses() {
        let pin = 5150000.;
        let reach = |y: f64| distance(51.5, 0., y / 1e5, 0.).round();
        let near = (pin as i64..).find(|&y| reach(y as f64) == 1001.).unwrap();
        let far = (near..).find(|&y| reach(y as f64) == 1002.).unwrap();
        for (y, kept) in [(near, true), (far, false)] {
            let rows = format!(r#"[["Hall","museum",{pin},0,[[{y},0,"main"]]]]"#);
            let d = directory(r#"[["Ely","GB",52.4,0.26]]"#, &rows);
            assert_eq!(d.landmark_point(0, None, false).door.is_some(), kept, "{y}");
        }
        let d = directory(r#"[["Lerwick","GB",60.0,-1.35],["Far","GB",60.0,-1.45]]"#, "[]");
        assert_eq!(d.nearby_town("Unst", 60.0, -1.0), "near Lerwick");
        let pins = (0..6).map(|k| Pin { name: "High Street".into(), lat: 51. + f64::from(k) * 0.1, lon: 0. }).collect();
        let options = StreetQuery { query: "High Street".into(), number: None, centre: None, metres: None, likely: true };
        assert_eq!(d.street_results(&options, pins).len(), 4);
    }

    #[test]
    fn splits_like_javascript() {
        assert_eq!(split_space(" a  b "), ["", "a", "b", ""]);
        assert_eq!(split_space(""), [""]);
        assert!(is_postcode("cf10 3np"));
        assert!(!is_postcode("cf10"));
        assert_eq!(cmp16("\u{FFFD}", "\u{1F600}"), Ordering::Greater);
    }
}
