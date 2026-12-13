use std::collections::BTreeSet;

fn project([lat, lon]: [f64; 2], n: i64) -> Result<[f64; 2], &'static str> {
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err("Invalid route point");
    }
    let clip = |v: f64| v.clamp(0., 1. - f64::EPSILON) * n as f64;
    Ok([
        clip((lon + 180.) / 360.),
        clip((1. - lat.to_radians().tan().asinh() / std::f64::consts::PI) * 0.5),
    ])
}

/// Sorted unique XYZ [x,y] tiles along a latitude-first route, or None above
/// the limit. Margin 1 includes all neighbours, wrapping at the date line.
pub fn route_tiles(
    path: &[[f64; 2]],
    zoom: u8,
    margin: u8,
    limit: usize,
) -> Result<Option<Vec<[u32; 2]>>, &'static str> {
    if path.is_empty() || zoom > 24 || margin > 1 || limit == 0 {
        return Err("Invalid route tile options");
    }
    let n = 1_i64 << zoom;
    let m = margin as i64;
    let mut tiles = BTreeSet::new();
    let mut add = |x: i64, y: i64| {
        for i in x - m..=x + m {
            for j in 0.max(y - m)..=(n - 1).min(y + m) {
                tiles.insert([i.rem_euclid(n) as u32, j as u32]);
                if tiles.len() > limit {
                    return false;
                }
            }
        }
        true
    };
    let [mut a, mut b] = project(path[0], n)?;
    if !add(a as i64, b as i64) {
        return Ok(None);
    }
    for &point in &path[1..] {
        let [u, v] = project(point, n)?;
        let half = n as f64 / 2.;
        let shift = if u - a > half {
            -n
        } else if u - a < -half {
            n
        } else {
            0
        };
        let (dx, dy) = (u + shift as f64 - a, v - b);
        let (mut x, mut y) = (a as i64, b as i64);
        let (end_x, end_y) = (u as i64 + shift, v as i64);
        let (sx, sy) = ((end_x - x).signum(), (end_y - y).signum());
        // Traverse fractional tile space, stepping both axes at a corner.
        while x != end_x || y != end_y {
            let tx = if x == end_x {
                f64::INFINITY
            } else {
                (((x + i64::from(sx > 0)) as f64 - a) * dy).abs()
            };
            let ty = if y == end_y {
                f64::INFINITY
            } else {
                (((y + i64::from(sy > 0)) as f64 - b) * dx).abs()
            };
            if tx <= ty {
                x += sx;
            }
            if ty <= tx {
                y += sy;
            }
            if !add(x, y) {
                return Ok(None);
            }
        }
        [a, b] = [u, v];
    }
    Ok(Some(tiles.into_iter().collect()))
}

#[test]
fn invalid_route() {
    assert!(route_tiles(&[[0., f64::NAN]], 3, 0, 3).is_err());
    assert!(route_tiles(&[], 3, 0, 3).is_err());
    assert!(route_tiles(&[[0., 0.]], 3, 2, 3).is_err());
}
