//! Screen-space geometry in pixels with the y axis pointing downwards.

/// A centred rectangle with cached axes and half-extents.
#[derive(Debug, Copy, Clone)]
pub struct LabelBox {
    centre: [f64; 2],
    size: [f64; 2],
    angle: f64,
    cos: f64,
    sin: f64,
    extent: [f64; 2],
}

fn valid_size(size: [f64; 2]) -> bool {
    size.into_iter().all(|v| v.is_finite() && v > 0.)
}

impl LabelBox {
    /// Create a label or an obstacle. Use positive dimensions including padding.
    pub fn new(centre: [f64; 2], size: [f64; 2], angle: f64) -> Option<Self> {
        if !centre.into_iter().all(f64::is_finite) || !valid_size(size) || !angle.is_finite() {
            return None;
        }
        let (sin, cos) = angle.sin_cos();
        let [w, h] = size;
        let extent = [
            (cos.abs() * w + sin.abs() * h) / 2.,
            (sin.abs() * w + cos.abs() * h) / 2.,
        ];
        Some(Self {
            centre,
            size,
            angle,
            cos,
            sin,
            extent,
        })
    }

    /// Screen coordinates of the centre.
    pub fn centre(&self) -> [f64; 2] {
        self.centre
    }

    /// Clockwise angle in radians.
    pub fn angle(&self) -> f64 {
        self.angle
    }

    /// Horizontal and vertical half-extents after rotation.
    pub fn extent(&self) -> [f64; 2] {
        self.extent
    }

    /// Check all four separating axes. Sharing an edge alone is allowed.
    pub fn overlaps(&self, b: &Self) -> bool {
        let x = b.centre[0] - self.centre[0];
        let y = b.centre[1] - self.centre[1];
        if x.abs() >= self.extent[0] + b.extent[0] || y.abs() >= self.extent[1] + b.extent[1] {
            return false;
        }
        let c = (self.cos * b.cos + self.sin * b.sin).abs();
        let s = (self.sin * b.cos - self.cos * b.sin).abs();
        let on_axes = |a: &Self, b: &Self| {
            2. * (x * a.cos + y * a.sin).abs() < a.size[0] + c * b.size[0] + s * b.size[1]
                && 2. * (y * a.cos - x * a.sin).abs() < a.size[1] + c * b.size[1] + s * b.size[0]
        };
        on_axes(self, b) && on_axes(b, self)
    }
}

/// Centre upright text on the visible part of a segment. Returns None if it cannot fit.
pub fn line_label(
    from: [f64; 2],
    to: [f64; 2],
    view: [f64; 2],
    size: [f64; 2],
) -> Option<LabelBox> {
    fit(from, to, view, size).map(|(label, _)| label)
}

fn fit(from: [f64; 2], to: [f64; 2], view: [f64; 2], size: [f64; 2]) -> Option<(LabelBox, f64)> {
    let [x, y] = [to[0] - from[0], to[1] - from[1]];
    let length = x.hypot(y);
    if !valid_size(view) || !length.is_finite() || length < size[0] {
        return None;
    }
    let angle = if x < 0. || (x == 0. && y < 0.) {
        (-y).atan2(-x)
    } else {
        y.atan2(x)
    };
    let mut label = LabelBox::new(from, size, angle)?;
    let mut lo = size[0] / (2. * length);
    let mut hi = 1. - lo;
    for i in 0..2 {
        let delta = to[i] - from[i];
        let inset = label.extent[i];
        if 2. * inset > view[i] {
            return None;
        }
        if delta == 0. {
            if from[i] < inset || from[i] > view[i] - inset {
                return None;
            }
        } else {
            let a = (inset - from[i]) / delta;
            let b = (view[i] - inset - from[i]) / delta;
            lo = lo.max(a.min(b));
            hi = hi.min(a.max(b));
        }
    }
    if lo > hi {
        return None;
    }
    let t = (lo + hi) / 2.;
    label.centre = [from[0] + x * t, from[1] + y * t];
    Some((label, t))
}

/// Centre as a fraction along the input segment, or -1 for invalid input or no fit.
#[no_mangle]
pub extern "C" fn map_label_fraction(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    w: f64,
    h: f64,
    width: f64,
    height: f64,
) -> f64 {
    fit([x1, y1], [x2, y2], [w, h], [width, height]).map_or(-1., |(_, t)| t)
}

/// Rotated box intersection. Returns 1 for overlap, 0 for disjoint, -1 for invalid input.
#[no_mangle]
pub extern "C" fn map_labels_overlap(
    x1: f64,
    y1: f64,
    w1: f64,
    h1: f64,
    a1: f64,
    x2: f64,
    y2: f64,
    w2: f64,
    h2: f64,
    a2: f64,
) -> i32 {
    match (
        LabelBox::new([x1, y1], [w1, h1], a1),
        LabelBox::new([x2, y2], [w2, h2], a2),
    ) {
        (Some(a), Some(b)) => i32::from(a.overlaps(&b)),
        _ => -1,
    }
}

/// Kotlin/JVM label placement.
#[cfg(not(target_arch = "wasm32"))]
#[no_mangle]
pub extern "system" fn Java_dev_forgesworn_map_MapKit_anchor(
    _: *mut std::ffi::c_void,
    _: *mut std::ffi::c_void,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    w: f64,
    h: f64,
    width: f64,
    height: f64,
) -> f64 {
    map_label_fraction(x1, y1, x2, y2, w, h, width, height)
}

/// Kotlin/JVM oriented box overlap.
#[cfg(not(target_arch = "wasm32"))]
#[no_mangle]
pub extern "system" fn Java_dev_forgesworn_map_MapKit_intersection(
    _: *mut std::ffi::c_void,
    _: *mut std::ffi::c_void,
    x1: f64,
    y1: f64,
    w1: f64,
    h1: f64,
    a1: f64,
    x2: f64,
    y2: f64,
    w2: f64,
    h2: f64,
    a2: f64,
) -> i32 {
    map_labels_overlap(x1, y1, w1, h1, a1, x2, y2, w2, h2, a2)
}

#[test]
fn shared_screen_vectors() {
    for line in include_str!("labels-vectors.txt").lines() {
        let mut fields = line.split_whitespace();
        let kind = fields.next().unwrap();
        let v: Vec<f64> = fields.map(|f| f.parse().unwrap()).collect();
        let pair = |i: usize| [v[i], v[i + 1]];
        match kind {
            "line" => {
                let label = line_label(pair(0), pair(2), pair(4), pair(6));
                assert_eq!(label.is_some(), v.len() == 11, "{line}");
                if let Some(label) = label {
                    let [x, y] = label.centre();
                    assert!((x - v[8]).abs() < 1e-8 && (y - v[9]).abs() < 1e-8, "{line}");
                    assert!((label.angle().to_degrees() - v[10]).abs() < 1e-8, "{line}");
                }
            }
            "box" => {
                let make =
                    |i: usize| LabelBox::new(pair(i), pair(i + 2), v[i + 4].to_radians()).unwrap();
                assert_eq!(make(0).overlaps(&make(5)), v[10] == 1., "{line}");
                assert_eq!(make(5).overlaps(&make(0)), v[10] == 1., "{line}");
            }
            _ => panic!("unknown vector"),
        }
    }
    assert!(LabelBox::new([0., 0.], [1., 1.], f64::NAN).is_none());
}
