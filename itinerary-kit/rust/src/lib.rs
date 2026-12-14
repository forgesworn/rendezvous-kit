//! Exact stop ordering with fixed endpoints and integer journey timing.
#![forbid(unsafe_code)]

/// Return the minimum cost and complete visit order, or None for invalid sizes
/// and infeasible routes. Missing directed links are None in the square matrix.
pub fn visit_order(matrix: &[Vec<Option<u32>>]) -> Option<(u64, Vec<usize>)> {
    let n = matrix.len();
    if !(2..=16).contains(&n) || matrix.iter().any(|row| row.len() != n) {
        return None;
    }
    let last = n - 1;
    let full = (1usize << (n - 2)) - 1;
    let mut cost = vec![u64::MAX; (full + 1) * last];
    let mut next = vec![0u8; cost.len()];
    for (i, row) in matrix.iter().take(last).enumerate() {
        if let Some(c) = row[last] {
            cost[i] = u64::from(c);
        }
    }
    for mask in 1..=full {
        for (from, row) in matrix.iter().take(last).enumerate() {
            if from > 0 && mask & (1 << (from - 1)) != 0 {
                continue;
            }
            let index = mask * last + from;
            let mut bits = mask;
            while bits != 0 {
                let j = bits.trailing_zeros() as usize;
                bits &= bits - 1;
                let to = j + 1;
                if let Some(edge) = row[to] {
                    let total = cost[(mask ^ (1 << j)) * last + to].saturating_add(u64::from(edge));
                    if total < cost[index] {
                        cost[index] = total;
                        next[index] = to as u8;
                    }
                }
            }
        }
    }
    let best = cost[full * last];
    if best == u64::MAX {
        return None;
    }
    let mut order = vec![0];
    let mut mask = full;
    while mask != 0 {
        let to = usize::from(next[mask * last + order[order.len() - 1]]);
        order.push(to);
        mask ^= 1 << (to - 1);
    }
    order.push(last);
    Some((best, order))
}

/// Departure and arrival times in the units supplied to schedule.
#[derive(Debug, PartialEq, Eq)]
pub struct Schedule {
    pub start: i64,
    pub end: i64,
    pub duration: i64,
    pub legs: Vec<(i64, i64)>,
}
/// Apply a stay after each leg except the last. With no deadline the trip starts at zero.
pub fn schedule(travel: &[u32], stays: &[u32], arrive_by: Option<i64>) -> Option<Schedule> {
    if !(1..=15).contains(&travel.len()) || stays.len() + 1 != travel.len() {
        return None;
    }
    let duration = travel.iter().chain(stays).map(|&n| i64::from(n)).sum();
    let end = arrive_by.unwrap_or(duration);
    let start = end.checked_sub(duration)?;
    const MAX: i64 = (1 << 53) - 1;
    if start < -MAX || end > MAX {
        return None;
    }
    let mut t = start;
    let mut legs = Vec::with_capacity(travel.len());
    for (i, &minutes) in travel.iter().enumerate() {
        let arrive = t + i64::from(minutes);
        legs.push((t, arrive));
        t = arrive + i64::from(*stays.get(i).unwrap_or(&0));
    }
    Some(Schedule {
        start,
        end,
        duration,
        legs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds() {
        assert!(visit_order(&[]).is_none());
        assert!(visit_order(&[vec![Some(0); 2], vec![]]).is_none());
        assert!(visit_order(&vec![vec![None; 16]; 16]).is_none());
        assert_eq!(
            visit_order(&vec![vec![Some(u32::MAX); 16]; 16]).unwrap(),
            (u64::from(u32::MAX) * 15, (0..16).collect())
        );
        assert!(schedule(&[10, 20], &[], None).is_none());
        assert!(schedule(&[1], &[], Some(i64::MIN)).is_none());
        assert_eq!(schedule(&[1], &[], None).unwrap().legs, vec![(0, 1)]);
    }
}
