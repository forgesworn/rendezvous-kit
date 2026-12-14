use forgesworn_itinerary::{schedule, visit_order};
use std::io::{self, BufRead};
fn main() {
    for row in io::stdin().lock().lines().map_while(Result::ok) {
        let mut ints = row.split_whitespace().map(|s| s.parse::<i64>().unwrap());
        let n = ints.next().unwrap() as usize;
        let matrix: Vec<Vec<_>> = (0..n)
            .map(|_| {
                ints.by_ref()
                    .take(n)
                    .map(|i| u32::try_from(i).ok())
                    .collect()
            })
            .collect();
        if let Some((cost, order)) = visit_order(&matrix) {
            print!("{cost}");
            for i in order {
                print!(" {i}");
            }
        } else {
            print!("-1");
        }
        let times: Vec<_> = ints.by_ref().take(2 * n - 3).map(|i| i as u32).collect();
        let t = schedule(&times[..n - 1], &times[n - 1..], ints.next()).unwrap();
        print!(" {} {} {}", t.start, t.end, t.duration);
        for (a, b) in t.legs {
            print!(" {a} {b}");
        }
        println!();
    }
}
