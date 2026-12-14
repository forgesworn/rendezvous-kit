//! Local map matching on a latitude-first road shape. See prepareTrack in index.js.
use crate::{fraction, wrap};
const STRIDE: usize = 32;
const DEGREE: f64 = 6_371_000. * std::f64::consts::PI / 180.;

fn check([lat, lon]: [f64; 2]) -> Result<(), &'static str> {
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err("Invalid coordinates");
    }
    Ok(())
}

struct Vertex {
    lat: f64,
    lon: f64,
    // Scale of longitude on the segment ending here.
    scale: f64,
    metres: f64,
}

struct Bounds {
    south: f64,
    north: f64,
    west: f64,
    east: f64,
    scale: f64,
}
impl Bounds {
    fn distance_squared(&self, lat: f64, lon: f64) -> f64 {
        let dy = (self.south - lat).max(lat - self.north).max(0.);
        // A wrapped block must never be pruned on longitude.
        let dx = if self.east - self.west > 180. || (self.west..=self.east).contains(&lon) {
            0.
        } else {
            wrap(lon - self.west).abs().min(wrap(lon - self.east).abs()) * self.scale
        };
        (dx * dx + dy * dy) * DEGREE.powi(2)
    }
}

/// Projection on the original path. Distances are in metres.
#[derive(Debug, Clone, Copy)]
pub struct TrackPosition {
    /// Index of the first vertex of the segment.
    pub index: usize,
    /// Projected latitude and longitude.
    pub point: [f64; 2],
    /// Distance between the supplied location and the projection.
    pub offset_metres: f64,
    /// Distance from the first vertex along the route.
    pub metres: f64,
    /// Distance along the remaining route.
    pub remaining_metres: f64,
}

/// Reusable block index. A lookup allocates nothing and retains no location.
pub struct Track {
    vertices: Vec<Vertex>,
    blocks: Vec<Bounds>,
}

impl Track {
    /// Snapshot a non-empty route, preserving repeated vertices for step indexing.
    pub fn new(path: &[[f64; 2]]) -> Result<Self, &'static str> {
        if path.len() < 2 {
            return Err("A route needs two points");
        }
        check(path[0])?;
        let mut vertices = Vec::with_capacity(path.len());
        let mut blocks = Vec::with_capacity((path.len() - 1).div_ceil(STRIDE));
        let mut metres = 0.;
        vertices.push(Vertex {
            lat: path[0][0],
            lon: path[0][1],
            scale: 0.,
            metres,
        });
        for (i, pair) in path.windows(2).enumerate() {
            let [lat, lon] = pair[1];
            check(pair[1])?;
            let [a, b] = pair[0];
            let scale = ((a + lat) * 0.5).to_radians().cos();
            metres += (lat - a).hypot(wrap(lon - b) * scale) * DEGREE;
            vertices.push(Vertex {
                lat,
                lon,
                scale,
                metres,
            });
            if i % STRIDE == 0 {
                blocks.push(Bounds {
                    south: a,
                    north: a,
                    west: b,
                    east: b,
                    scale,
                });
            }
            let bounds = &mut blocks[i / STRIDE];
            bounds.south = bounds.south.min(lat);
            bounds.north = bounds.north.max(lat);
            bounds.west = bounds.west.min(lon);
            bounds.east = bounds.east.max(lon);
            bounds.scale = bounds.scale.min(scale);
        }
        if metres == 0. {
            return Err("Empty route");
        }
        Ok(Self { vertices, blocks })
    }
    /// Entire route length in metres.
    pub fn length_metres(&self) -> f64 {
        self.vertices[self.vertices.len() - 1].metres
    }
    /// Cumulative distance at an original vertex.
    pub fn distance_at(&self, index: usize) -> Option<f64> {
        self.vertices.get(index).map(|v| v.metres)
    }
    /// Latitude and longitude at a distance in metres. Finite distances are
    /// clamped to the track. Seek in O(log n) without allocating.
    pub fn point_at(&self, metres: f64) -> Option<[f64; 2]> {
        if !metres.is_finite() {
            return None;
        }
        let d = metres.clamp(0., self.length_metres());
        let i = if d == self.length_metres() {
            self.vertices.len() - 1
        } else {
            self.vertices.partition_point(|v| v.metres < d)
        };
        let b = &self.vertices[i];
        if b.metres == d {
            return Some([b.lat, b.lon]);
        }
        let a = &self.vertices[i - 1];
        let t = (d - a.metres) / (b.metres - a.metres);
        Some([
            a.lat + t * (b.lat - a.lat),
            wrap(a.lon + t * wrap(b.lon - a.lon)),
        ])
    }
    /// Project a fix. Pass the last accepted distance for continuity and use
    /// zero accuracy to request the original four-metre continuity preference.
    pub fn locate(
        &self,
        [lat, lon]: [f64; 2],
        previous: Option<f64>,
        accuracy: f64,
    ) -> Result<TrackPosition, &'static str> {
        check([lat, lon])?;
        if previous.is_some_and(|v| !v.is_finite()) {
            return Err("Invalid progress");
        }
        if !accuracy.is_finite() || accuracy < 0. {
            return Err("Invalid accuracy");
        }
        let variance = accuracy.min(20.).powi(2);
        let mut seed = 0;
        let mut lower = f64::INFINITY;
        for (i, b) in self.blocks.iter().enumerate() {
            let distance = b.distance_squared(lat, lon);
            if distance < lower {
                seed = i;
                lower = distance
            }
        }
        let mut best = f64::INFINITY;
        let mut index = usize::MAX;
        let (mut along, mut offset, mut point) = (0., 0., [0.; 2]);
        for b in std::iter::once(seed).chain((0..self.blocks.len()).filter(|&i| i != seed)) {
            if self.blocks[b].distance_squared(lat, lon) > best {
                continue;
            }
            let end = ((b + 1) * STRIDE).min(self.vertices.len() - 1);
            for i in b * STRIDE..end {
                let (a, t) = (&self.vertices[i], &self.vertices[i + 1]);
                if a.metres == t.metres {
                    continue;
                }
                let (u, v) = (wrap(t.lon - a.lon), t.lat - a.lat);
                let (x, y) = (wrap(lon - a.lon) * t.scale, lat - a.lat);
                let f = fraction(x, y, u * t.scale, v);
                let square = ((x - f * u * t.scale).powi(2) + (y - f * v).powi(2)) * DEGREE.powi(2);
                let metres = a.metres + f * (t.metres - a.metres);
                let mut cost = square;
                if let Some(last) = previous {
                    let d = ((metres - last) / 80.).powi(2);
                    let mut penalty = 16. - 16. / (1. + d);
                    if variance > 16. {
                        penalty = penalty.max(variance - variance / (1. + d / 4.));
                    }
                    cost += penalty;
                }
                if cost > best || (cost == best && i >= index) {
                    continue;
                }
                best = cost;
                index = i;
                point = [a.lat + f * v, wrap(a.lon + f * u)];
                along = metres;
                offset = square;
            }
        }
        Ok(TrackPosition {
            index,
            point,
            offset_metres: offset.sqrt(),
            metres: along,
            remaining_metres: self.length_metres() - along,
        })
    }
}

#[test]
fn validate() {
    assert!(Track::new(&[]).is_err());
    assert!(Track::new(&[[90., 0.], [90., 0.]]).is_err());
    assert!(Track::new(&[[0., 0.], [0., 181.]]).is_err());
    let track = Track::new(&[[0., 0.], [0., 1.]]).unwrap();
    assert_eq!(track.distance_at(2), None);
    assert_eq!(track.point_at(f64::NAN), None);
    assert_eq!(track.point_at(-1.), Some([0., 0.]));
    assert_eq!(track.point_at(track.length_metres() / 2.), Some([0., 0.5]));
    assert_eq!(track.point_at(1e7), Some([0., 1.]));
    assert!(track.locate([0., 0.], None, -1.).is_err());
    assert!(track.locate([0., 0.], Some(f64::NAN), 5.).is_err());
    assert!(track.locate([95., 0.], None, 5.).is_err());
}
