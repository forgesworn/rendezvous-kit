//! Allocation-free RVS1 reader. Labels are sorted by the builder's folded key.
//! Validate the header once, then decode only the rows selected by the caller.

/// A malformed file, invalid row number or truncated point.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct Invalid;

/// A borrowed, uncompressed RVS1 index.
pub struct Index<'a> {
    bytes: &'a [u8],
    count: usize,
}

fn word(bytes: &[u8], at: usize) -> Result<usize, Invalid> {
    let slice = bytes
        .get(at..)
        .and_then(|tail| tail.get(..4))
        .ok_or(Invalid)?;
    Ok(u32::from_le_bytes(slice.try_into().map_err(|_| Invalid)?) as usize)
}

impl<'a> Index<'a> {
    /// Check the signature, size of the table and its first and last boundaries.
    pub fn new(bytes: &'a [u8]) -> Result<Self, Invalid> {
        if !bytes.starts_with(b"RVS1") {
            return Err(Invalid);
        }
        let count = word(bytes, 4)?;
        if count > (bytes.len().saturating_sub(12)) / 4
            || word(bytes, 8)? != 12 + 4 * count
            || word(bytes, 8 + 4 * count)? != bytes.len()
        {
            return Err(Invalid);
        }
        Ok(Self { bytes, count })
    }
    /// Number of distinct printed labels.
    pub fn len(&self) -> usize {
        self.count
    }
    /// True if there are no rows.
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    /// Return the UTF-8 label and a lazy iterator over its points.
    pub fn row(&self, i: usize) -> Result<(&'a str, Pins<'a>), Invalid> {
        if i >= self.count {
            return Err(Invalid);
        }
        let start = word(self.bytes, 8 + 4 * i)?;
        let end = word(self.bytes, 12 + 4 * i)?;
        if start < 12 + 4 * self.count {
            return Err(Invalid);
        }
        let row = self.bytes.get(start..end).ok_or(Invalid)?;
        let (&size, body) = row.split_first().ok_or(Invalid)?;
        if size == 0 || body.len() <= size as usize {
            return Err(Invalid);
        }
        let (label, bytes) = body.split_at(size as usize);
        let name = std::str::from_utf8(label).map_err(|_| Invalid)?;
        Ok((name, Pins { bytes, y: 0, x: 0 }))
    }
}

/// Each item is (house code, latitude, longitude) in 1e-5 degrees.
/// Zero marks a street. Other codes are 1 + 27 * number + suffix (A=1 to Z=26).
pub struct Pins<'a> {
    bytes: &'a [u8],
    y: i32,
    x: i32,
}

impl Pins<'_> {
    fn read(&mut self) -> Result<u32, Invalid> {
        let mut value = 0;
        for shift in (0..=28).step_by(7) {
            let (&b, tail) = self.bytes.split_first().ok_or(Invalid)?;
            self.bytes = tail;
            if shift == 28 && b > 7 {
                return Err(Invalid);
            }
            value |= u32::from(b & 127) << shift;
            if b < 128 {
                return Ok(value);
            }
        }
        Err(Invalid)
    }
    fn delta(&mut self) -> Result<i32, Invalid> {
        let n = self.read()? as i32;
        Ok((n >> 1) ^ -(n & 1))
    }
    fn pin(&mut self) -> Result<(u32, i32, i32), Invalid> {
        let code = self.read()?;
        self.y += self.delta()?;
        self.x += self.delta()?;
        if code > 27000000 || self.y.abs() > 9000000 || self.x.abs() > 18000000 {
            return Err(Invalid);
        }
        Ok((code, self.y, self.x))
    }
}

impl Iterator for Pins<'_> {
    type Item = Result<(u32, i32, i32), Invalid>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.bytes.is_empty() {
            return None;
        }
        let point = self.pin();
        if point.is_err() {
            self.bytes = &[]
        }
        Some(point)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_web_vectors() {
        for (i, line) in include_str!("streets-vectors.txt").lines().enumerate() {
            let bytes: Vec<u8> = (0..line.len())
                .step_by(2)
                .map(|j| u8::from_str_radix(&line[j..j + 2], 16).unwrap())
                .collect();
            for end in 0..bytes.len() {
                assert!(Index::new(&bytes[..end]).is_err())
            }
            let index = Index::new(&bytes).unwrap();
            assert_eq!(index.len(), 2);
            assert!(index.row(2).is_err());
            let (label, pins) = index.row(0).unwrap();
            assert_eq!(label, "Árden");
            let expected = if i == 0 {
                [(0, 4980000, -111000), (0, -5100000, 13000000)]
            } else {
                [(219, -222222, 11111), (27000000, 345678, -654321)]
            };
            assert_eq!(pins.collect::<Result<Vec<_>, _>>().unwrap(), expected);
            let (name, mut points) = index.row(1).unwrap();
            assert_eq!(name, "Beacon");
            assert_eq!(points.next(), Some(Ok((i as u32, 0, 0))));
            assert_eq!(points.next(), None);
            let mut invalid = bytes;
            *invalid.last_mut().unwrap() = 0x80;
            assert!(Index::new(&invalid)
                .unwrap()
                .row(1)
                .unwrap()
                .1
                .next()
                .unwrap()
                .is_err())
        }
    }
}
