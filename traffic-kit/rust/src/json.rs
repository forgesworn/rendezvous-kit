//! A strict, bounded JSON reader and writer. Router responses and saved
//! journeys are the only structured inputs, so the core needs no serde.

/// A parsed JSON value. Objects keep their key order.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

const MAX_DEPTH: usize = 64;

impl Value {
    /// The first value under `key`, when this is an object.
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(fields) => fields.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn num(&self) -> Option<f64> {
        match self {
            Value::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn arr(&self) -> Option<&[Value]> {
        match self {
            Value::Arr(items) => Some(items),
            _ => None,
        }
    }
    pub fn bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn is_obj(&self) -> bool {
        matches!(self, Value::Obj(_))
    }
    /// JavaScript truthiness, used where the planner tests optional flags.
    pub fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Num(n) => *n != 0. && !n.is_nan(),
            Value::Str(s) => !s.is_empty(),
            _ => true,
        }
    }
}

/// Look up an optional field, treating JSON null like an absent key.
pub fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key).filter(|v| !matches!(v, Value::Null))
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

/// Parse a complete UTF-8 JSON document.
pub fn parse(bytes: &[u8]) -> Result<Value, &'static str> {
    let mut reader = Reader { bytes, at: 0 };
    let value = reader.value(0)?;
    reader.space();
    if reader.at != bytes.len() {
        return Err("Unexpected data after JSON");
    }
    Ok(value)
}

/// Parse a document that must be one JSON array, handing each element to
/// `each` as soon as it is read, so a long list never exists as one tree.
/// The document is checked as strictly as by [`parse`]; on an error, the
/// elements already handed over stay with the caller.
pub fn each_element(bytes: &[u8], mut each: impl FnMut(Value)) -> Result<(), &'static str> {
    let mut reader = Reader { bytes, at: 0 };
    reader.space();
    if reader.bytes.get(reader.at) != Some(&b'[') {
        return Err("Expected an array");
    }
    reader.at += 1;
    reader.space();
    if reader.bytes.get(reader.at) == Some(&b']') {
        reader.at += 1;
    } else {
        loop {
            each(reader.value(1)?);
            reader.space();
            match reader.bytes.get(reader.at) {
                Some(b',') => reader.at += 1,
                Some(b']') => {
                    reader.at += 1;
                    break;
                }
                _ => return Err("Expected , or ]"),
            }
        }
    }
    reader.space();
    if reader.at != bytes.len() {
        return Err("Unexpected data after JSON");
    }
    Ok(())
}

impl Reader<'_> {
    fn space(&mut self) {
        while let Some(b' ' | b'\n' | b'\r' | b'\t') = self.bytes.get(self.at) {
            self.at += 1;
        }
    }
    fn literal(&mut self, word: &[u8], value: Value) -> Result<Value, &'static str> {
        if self.bytes[self.at..].starts_with(word) {
            self.at += word.len();
            Ok(value)
        } else {
            Err("Invalid JSON literal")
        }
    }
    fn value(&mut self, depth: usize) -> Result<Value, &'static str> {
        if depth > MAX_DEPTH {
            return Err("JSON nested too deeply");
        }
        self.space();
        match self.bytes.get(self.at) {
            None => Err("Unexpected end of JSON"),
            Some(b'n') => self.literal(b"null", Value::Null),
            Some(b't') => self.literal(b"true", Value::Bool(true)),
            Some(b'f') => self.literal(b"false", Value::Bool(false)),
            Some(b'"') => self.string().map(Value::Str),
            Some(b'[') => {
                self.at += 1;
                let mut items = Vec::new();
                self.space();
                if self.bytes.get(self.at) == Some(&b']') {
                    self.at += 1;
                    return Ok(Value::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b']') => {
                            self.at += 1;
                            return Ok(Value::Arr(items));
                        }
                        _ => return Err("Expected , or ]"),
                    }
                }
            }
            Some(b'{') => {
                self.at += 1;
                let mut fields: Vec<(String, Value)> = Vec::new();
                // Large objects get a key index so repeated-key checks stay cheap.
                let mut index: Option<std::collections::BTreeMap<String, usize>> = None;
                self.space();
                if self.bytes.get(self.at) == Some(&b'}') {
                    self.at += 1;
                    return Ok(Value::Obj(fields));
                }
                loop {
                    self.space();
                    if self.bytes.get(self.at) != Some(&b'"') {
                        return Err("Expected a key");
                    }
                    let key = self.string()?;
                    self.space();
                    if self.bytes.get(self.at) != Some(&b':') {
                        return Err("Expected :");
                    }
                    self.at += 1;
                    let value = self.value(depth + 1)?;
                    // Match JSON.parse: a repeated key keeps the last value.
                    let found = match &index {
                        Some(map) => map.get(&key).copied(),
                        None => fields.iter().position(|(k, _)| *k == key),
                    };
                    if let Some(i) = found {
                        fields[i].1 = value;
                    } else {
                        if let Some(map) = &mut index {
                            map.insert(key.clone(), fields.len());
                        }
                        fields.push((key, value));
                        if index.is_none() && fields.len() > 16 {
                            index = Some(fields.iter().enumerate().map(|(i, (k, _))| (k.clone(), i)).collect());
                        }
                    }
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b'}') => {
                            self.at += 1;
                            return Ok(Value::Obj(fields));
                        }
                        _ => return Err("Expected , or }"),
                    }
                }
            }
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err("Unexpected character in JSON"),
        }
    }
    fn number(&mut self) -> Result<Value, &'static str> {
        let start = self.at;
        let digits = |r: &mut Self| {
            let s = r.at;
            while let Some(b'0'..=b'9') = r.bytes.get(r.at) {
                r.at += 1;
            }
            r.at - s
        };
        if self.bytes.get(self.at) == Some(&b'-') {
            self.at += 1;
        }
        let int_start = self.at;
        let n = digits(self);
        if n == 0 || (n > 1 && self.bytes[int_start] == b'0') {
            return Err("Invalid number");
        }
        if self.bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            if digits(self) == 0 {
                return Err("Invalid number");
            }
        }
        if let Some(b'e' | b'E') = self.bytes.get(self.at) {
            self.at += 1;
            if let Some(b'+' | b'-') = self.bytes.get(self.at) {
                self.at += 1;
            }
            if digits(self) == 0 {
                return Err("Invalid number");
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).map_err(|_| "Invalid number")?;
        text.parse::<f64>().map(Value::Num).map_err(|_| "Invalid number")
    }
    fn hex4(&mut self) -> Result<u32, &'static str> {
        let slice = self.bytes.get(self.at..self.at + 4).ok_or("Invalid escape")?;
        if !slice.iter().all(u8::is_ascii_hexdigit) {
            return Err("Invalid escape");
        }
        let text = std::str::from_utf8(slice).map_err(|_| "Invalid escape")?;
        let code = u32::from_str_radix(text, 16).map_err(|_| "Invalid escape")?;
        self.at += 4;
        Ok(code)
    }
    fn string(&mut self) -> Result<String, &'static str> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while let Some(&b) = self.bytes.get(self.at) {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.at += 1;
            }
            out.push_str(std::str::from_utf8(&self.bytes[start..self.at]).map_err(|_| "Invalid UTF-8")?);
            match self.bytes.get(self.at) {
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    let escape = *self.bytes.get(self.at).ok_or("Invalid escape")?;
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let first = self.hex4()?;
                            let code = if (0xD800..0xDC00).contains(&first)
                                && self.bytes[self.at..].starts_with(b"\\u")
                            {
                                let save = self.at;
                                self.at += 2;
                                let second = self.hex4()?;
                                if (0xDC00..0xE000).contains(&second) {
                                    0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00)
                                } else {
                                    self.at = save;
                                    0xFFFD
                                }
                            } else {
                                first
                            };
                            out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                        }
                        _ => return Err("Invalid escape"),
                    }
                }
                _ => return Err("Unterminated string"),
            }
        }
    }
}

/// Serialise a value. Non-finite numbers become null, as in JSON.stringify.
pub fn write(value: &Value) -> String {
    let mut out = String::new();
    write_into(&mut out, value);
    out
}

fn write_into(out: &mut String, value: &Value) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Num(n) => {
            if n.is_finite() {
                // Avoid "-0", which JSON.stringify prints as 0.
                let n = if *n == 0. { 0. } else { *n };
                out.push_str(&n.to_string())
            } else {
                out.push_str("null")
            }
        }
        Value::Str(s) => write_str(out, s),
        Value::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_into(out, item);
            }
            out.push(']');
        }
        Value::Obj(fields) => {
            out.push('{');
            for (i, (key, item)) in fields.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_str(out, key);
                out.push(':');
                write_into(out, item);
            }
            out.push('}');
        }
    }
}

fn write_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Build an object from key and value pairs, skipping absent values.
pub fn obj(fields: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(
        fields
            .into_iter()
            .filter_map(|(k, v)| v.map(|v| (k.to_string(), v)))
            .collect(),
    )
}

pub fn num(n: f64) -> Option<Value> {
    Some(Value::Num(n))
}
pub fn text(s: &str) -> Option<Value> {
    Some(Value::Str(s.to_string()))
}
pub fn flag(b: bool) -> Option<Value> {
    Some(Value::Bool(b))
}

/// Length in UTF-16 code units, matching JavaScript string limits.
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// JavaScript `String.prototype.slice(0, n)` on UTF-16 code units. A split
/// surrogate pair is dropped rather than producing invalid UTF-8.
pub fn js_slice(s: &str, n: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in s.chars() {
        units += c.len_utf16();
        if units > n {
            break;
        }
        out.push(c);
    }
    out
}

/// JavaScript `String.prototype.trim` whitespace.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_need_four_hex_digits() {
        assert!(parse(br#""\u+041""#).is_err());
        assert!(parse(br#""\u-041""#).is_err());
        assert_eq!(parse(br#""\u0041""#).unwrap(), Value::Str("A".into()));
    }

    #[test]
    fn many_keys_parse_quickly_and_keep_the_last_value() {
        let mut text = String::from("{");
        for i in 0..200_000 {
            text.push_str(&format!("\"k{i}\":{i},"));
        }
        text.push_str("\"k7\":-1}");
        let value = parse(text.as_bytes()).unwrap();
        assert_eq!(field(&value, "k7").and_then(Value::num), Some(-1.));
        assert_eq!(field(&value, "k199999").and_then(Value::num), Some(199999.));
    }


    #[test]
    fn round_trips_nested_values() {
        let text = r#"{"a":[1,-2.5,3e2,true,null],"b":{"c":"x\"y\\z\n\u00e9\ud83d\ude00"}}"#;
        let value = parse(text.as_bytes()).unwrap();
        assert_eq!(value.get("a").unwrap().arr().unwrap()[2].num(), Some(300.));
        assert_eq!(value.get("b").unwrap().get("c").unwrap().str(), Some("x\"y\\z\né😀"));
        assert_eq!(parse(write(&value).as_bytes()).unwrap(), value);
    }

    #[test]
    fn rejects_malformed_input() {
        for bad in ["", "{", "[1,]", "01", "1.", "\"\\x\"", "nul", "{\"a\" 1}", "[1] 2", "\"\u{1}\""] {
            assert!(parse(bad.as_bytes()).is_err(), "{bad}");
        }
        let deep = "[".repeat(100) + &"]".repeat(100);
        assert!(parse(deep.as_bytes()).is_err());
    }

    #[test]
    fn elements_match_a_whole_parse() {
        for doc in ["[]", " [ 1 , [2, {\"a\": [3]}], \"x\" ] ", "[null,true,false,-0.5e3]"] {
            let mut seen = Vec::new();
            each_element(doc.as_bytes(), |v| seen.push(v)).unwrap();
            assert_eq!(Value::Arr(seen), parse(doc.as_bytes()).unwrap(), "{doc}");
        }
        for bad in ["", "{}", "1", "[1,]", "[1", "[1] 2", "[[[", "[1 2]"] {
            assert!(each_element(bad.as_bytes(), |_| {}).is_err(), "{bad}");
        }
        let deep = "[".repeat(100) + &"]".repeat(100);
        assert!(each_element(deep.as_bytes(), |_| {}).is_err());
    }

    #[test]
    fn repeated_keys_keep_the_last_value() {
        let value = parse(br#"{"a":1,"a":2}"#).unwrap();
        assert_eq!(value.get("a").unwrap().num(), Some(2.));
    }

    #[test]
    fn writes_numbers_like_json_stringify() {
        assert_eq!(write(&Value::Num(-0.)), "0");
        assert_eq!(write(&Value::Num(f64::NAN)), "null");
        assert_eq!(write(&Value::Num(1.5)), "1.5");
    }

    #[test]
    fn javascript_string_helpers() {
        assert_eq!(js_len("a😀"), 3);
        assert_eq!(js_slice("a😀b", 2), "a");
        assert_eq!(js_slice("abc", 2), "ab");
        assert_eq!(js_trim("\u{feff} x \n"), "x");
    }
}
