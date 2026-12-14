// Conformance driver. Each path is followed by any number of sample locations.
use forgesworn_map::track::Track;
use std::io::{self, BufRead};

fn main() {
    let mut track = None;
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut fields = line.split_whitespace();
        let first = fields.next().unwrap();
        if first == "path" {
            let mut points = Vec::new();
            while let Some(lat) = fields.next() {
                points.push([
                    lat.parse().unwrap(),
                    fields.next().unwrap().parse().unwrap(),
                ]);
            }
            track = Some(Track::new(&points).unwrap());
            continue;
        }
        let road = track.as_ref().unwrap();
        let fix = [
            first.parse().unwrap(),
            fields.next().unwrap().parse().unwrap(),
        ];
        let prior = match fields.next().unwrap() {
            "-" => None,
            n => Some(n.parse().unwrap()),
        };
        let accuracy = fields.next().unwrap().parse().unwrap();
        let m = road.locate(fix, prior, accuracy).unwrap();
        let [ahead_y, ahead_x] = road.point_at(m.metres + 17.).unwrap();
        let [behind_y, behind_x] = road.point_at(m.metres - 6.).unwrap();
        println!(
            "{} {} {} {} {} {} {} {} {ahead_y} {ahead_x} {behind_y} {behind_x}",
            m.index,
            m.point[0],
            m.point[1],
            m.offset_metres,
            m.metres,
            m.remaining_metres,
            road.distance_at(m.index).unwrap(),
            road.length_metres()
        );
    }
}
