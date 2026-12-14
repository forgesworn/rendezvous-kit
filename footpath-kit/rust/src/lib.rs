//! Bounded pedestrian distances for FPK1 networks. No I/O, decompressor or runtime dependencies.
//! Coordinates and distances use the same local projection as the web reader.
#![forbid(unsafe_code)]
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

/// A point in decimal degrees.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pin {
    pub lat: f64,
    pub lon: f64,
}
impl Pin {
    fn valid(self) -> bool {
        self.lat.abs() <= 80.0 && self.lon.abs() <= 180.0
    }
}

/// A read-only regional network. Cell ranges index contiguous vertices.
pub struct Network {
    nodes: Vec<(i32, i32)>,
    first: Vec<usize>,
    edges: Vec<(u32, u32)>,
    grid: HashMap<(i32, i32), (usize, usize)>,
}

#[derive(Clone, Copy)]
struct Match {
    u: u32,
    v: u32,
    t: f64,
    length: f64,
    gap: f64,
    flags: u32,
}

fn word(bytes: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap())
}
fn next(input: &mut std::slice::Iter<'_, u8>) -> Option<u32> {
    let mut n = 0;
    for shift in [0, 7, 14, 21] {
        let b = *input.next()?;
        n |= u32::from(b & 127) << shift;
        if b < 128 {
            return Some(n);
        }
    }
    None
}
fn delta(input: &mut std::slice::Iter<'_, u8>) -> Option<i32> {
    let v = next(input)? as i32;
    Some((v >> 1) ^ -(v & 1))
}
fn scale(y: f64) -> f64 {
    1.112 * (y * std::f64::consts::PI / 18000000.).cos()
}

impl Network {
    /// Decode an uncompressed FPK1 network, rejecting malformed lengths, indices and integer streams.
    /// The length-delimited attribution and street names are left for the host to display.
    pub fn open(bytes: &[u8]) -> Option<Self> {
        if !(20..=48000000).contains(&bytes.len()) || &bytes[..4] != b"FPK1" {
            return None;
        }
        let size = word(bytes, 4) as usize;
        let n = word(bytes, 8) as usize;
        let m = word(bytes, 12) as usize;
        let names = word(bytes, 16);
        if !(2..=2500000).contains(&n)
            || !(2..=6000000).contains(&m)
            || size > 6000000
            || names > 250000
            || bytes.len() < 20 + size + 3 * n + 2 * m
        {
            return None;
        }
        let mut nodes = Vec::with_capacity(n);
        let mut first = Vec::with_capacity(n + 1);
        let mut edges = Vec::with_capacity(m);
        let mut grid = HashMap::new();
        let mut input = bytes[20 + size..].iter();
        let (mut y, mut x) = (0, 0);
        let mut previous = None;
        for i in 0..n {
            y += delta(&mut input)?;
            x += delta(&mut input)?;
            if y.abs() > 8000000 || x.abs() > 18000000 {
                return None;
            }
            let key = (y.div_euclid(100), x.div_euclid(200));
            if previous.is_some_and(|k| key < k) {
                return None;
            }
            previous = Some(key);
            grid.entry(key).or_insert((i, i + 1)).1 = i + 1;
            nodes.push((y, x));
            first.push(edges.len());
            let count = next(&mut input)? as usize;
            if !(1..=128).contains(&count) || edges.len() + count > m {
                return None;
            }
            for _ in 0..count {
                let v = i as i32 + delta(&mut input)?;
                let flags = next(&mut input)?;
                if v < 0
                    || v as usize >= n
                    || v as usize == i
                    || flags & 3 == 0
                    || flags >> 3 >= names
                {
                    return None;
                }
                edges.push((v as u32, flags));
            }
        }
        first.push(edges.len());
        if edges.len() != m || !input.as_slice().is_empty() {
            return None;
        }
        Some(Self {
            nodes,
            first,
            edges,
            grid,
        })
    }
    fn arcs(&self, i: usize) -> &[(u32, u32)] {
        &self.edges[self.first[i]..self.first[i + 1]]
    }
    fn length(&self, a: usize, b: usize) -> f64 {
        let (y, x) = self.nodes[a];
        let (yy, xx) = self.nodes[b];
        let dx = f64::from(xx - x) * scale(f64::from(y + yy) * 0.5);
        let dy = f64::from(yy - y) * 1.112;
        (dx * dx + dy * dy).sqrt()
    }
    fn snap(&self, pin: Pin) -> Option<Match> {
        if !pin.valid() {
            return None;
        }
        let py = pin.lat * 1e5;
        let px = pin.lon * 1e5;
        let s = scale(py);
        let row = (py / 100.).floor() as i32;
        let col = (px / 200.).floor() as i32;
        let span = ((35. / s + 45.) / 200.).ceil() as i32;
        let mut result = None;
        let mut best = 35. * 35.;
        for a in row - 1..=row + 1 {
            for b in col - span..=col + span {
                let Some(&(start, end)) = self.grid.get(&(a, b)) else {
                    continue;
                };
                for u in start..end {
                    let (y, x) = self.nodes[u];
                    let dx = (px - f64::from(x)) * s;
                    let dy = (py - f64::from(y)) * 1.112;
                    if dx.abs() > 86. || dy.abs() > 86. {
                        continue;
                    }
                    for &(v, flags) in self.arcs(u) {
                        if (v as usize) < u {
                            continue;
                        }
                        let (yy, xx) = self.nodes[v as usize];
                        let east = f64::from(xx - x) * s;
                        let north = f64::from(yy - y) * 1.112;
                        let d = east * east + north * north;
                        let p = if d == 0. {
                            0.
                        } else {
                            (dx * east + dy * north) / d
                        };
                        let t = if p < 1e-8 {
                            0.
                        } else if p > 1. - 1e-8 {
                            1.
                        } else {
                            p
                        };
                        let error = (dx - east * t).powi(2) + (dy - north * t).powi(2);
                        if error >= best {
                            continue;
                        }
                        best = error;
                        result = Some(Match {
                            u: u as u32,
                            v,
                            t,
                            length: self.length(u, v as usize),
                            gap: error.sqrt(),
                            flags,
                        });
                    }
                }
            }
        }
        result
    }
    fn search(&self, s: Match, limit: f64, mask: u32) -> HashMap<u32, f64> {
        let mut best = HashMap::new();
        let mut heap = BinaryHeap::new();
        // Non-negative finite metre values have the same ordering as their IEEE bits.
        if s.t == 0. || s.flags & (3 ^ mask) != 0 {
            heap.push(Reverse(((s.gap + s.t * s.length).to_bits(), s.u)));
        }
        if s.t == 1. || s.flags & mask != 0 {
            heap.push(Reverse(((s.gap + (1. - s.t) * s.length).to_bits(), s.v)));
        }
        while let Some(Reverse((bits, a))) = heap.pop() {
            let cost = f64::from_bits(bits);
            if cost > limit {
                break;
            }
            if best.contains_key(&a) {
                continue;
            }
            best.insert(a, cost);
            for &(b, flags) in self.arcs(a as usize) {
                if flags & mask == 0 || best.contains_key(&b) {
                    continue;
                }
                let next = cost + self.length(a as usize, b as usize);
                if next <= limit {
                    heap.push(Reverse((next.to_bits(), b)))
                }
            }
        }
        best
    }

    /// Return walking distances rounded up to metres. In reverse, each walk ends at the shared pin.
    /// Missing links, invalid pins and distances over the supplied limit (0 to 5000 metres) are None.
    pub fn distances(
        &self,
        pin: Pin,
        others: &[Pin],
        reverse: bool,
        limit: f64,
    ) -> Vec<Option<u32>> {
        if !pin.valid() || !(0.0..=5000.0).contains(&limit) {
            return vec![None; others.len()];
        }
        let mask = if reverse { 2 } else { 1 };
        let source = self.snap(pin);
        let mut tree = None;
        others
            .iter()
            .map(|&p| {
                if pin == p {
                    return Some(0);
                }
                let s = source?;
                let b = self.snap(p)?;
                let paths = tree.get_or_insert_with(|| self.search(s, limit, mask));
                let mut cost = f64::INFINITY;
                if b.t == 0. || b.flags & mask != 0 {
                    if let Some(dist) = paths.get(&b.u) {
                        cost = dist + b.t * b.length + b.gap;
                    }
                }
                if b.t == 1. || b.flags & (3 ^ mask) != 0 {
                    if let Some(dist) = paths.get(&b.v) {
                        cost = cost.min(dist + (1. - b.t) * b.length + b.gap);
                    }
                }
                if s.u == b.u
                    && s.v == b.v
                    && (s.t == b.t || b.flags & (if b.t > s.t { mask } else { 3 ^ mask }) != 0)
                {
                    cost = cost.min(s.gap + b.gap + (b.t - s.t).abs() * b.length);
                }
                (cost <= limit).then(|| cost.ceil() as u32)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_counts_and_encodings() {
        assert!(Network::open(b"FPK1").is_none());
        let mut bytes = [0xff; 40];
        bytes[..4].copy_from_slice(b"FPK1");
        assert!(Network::open(&bytes).is_none());
        assert_eq!(next(&mut bytes[4..].iter()), None);
    }
}
