// One conformance vector per line. Only the test driver uses text I/O.
use std::io::{self, BufRead};

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut fields = line.split_whitespace();
        let z = fields.next().unwrap().parse().unwrap();
        let margin = fields.next().unwrap().parse().unwrap();
        let limit = fields.next().unwrap().parse().unwrap();
        let mut points = Vec::new();
        while let Some(lat) = fields.next() {
            points.push([
                lat.parse().unwrap(),
                fields.next().unwrap().parse().unwrap(),
            ]);
        }
        match forgesworn_map::route_tiles(&points, z, margin, limit).unwrap() {
            Some(tiles) => println!("{tiles:?}"),
            None => println!("null"),
        }
    }
}
