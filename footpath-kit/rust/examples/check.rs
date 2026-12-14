// Shared test driver. A decompressed length-prefixed pack followed by queries.
use forgesworn_footpath::{Network, Pin};
use std::io::{self, BufRead, Read};
fn main() {
    let mut input = io::stdin().lock();
    let mut prefix = [0_u8; 4];
    input.read_exact(&mut prefix).unwrap();
    let size = u32::from_le_bytes(prefix) as usize;
    assert!(size <= 48000000);
    let mut data = vec![0; size];
    input.read_exact(&mut data).unwrap();
    let graph = Network::open(&data).expect("network");
    for line in input.lines() {
        let fields: Vec<f64> = line
            .unwrap()
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let pins: Vec<Pin> = fields[4..]
            .chunks_exact(2)
            .map(|p| Pin {
                lat: p[0],
                lon: p[1],
            })
            .collect();
        for metres in graph.distances(
            Pin {
                lat: fields[0],
                lon: fields[1],
            },
            &pins,
            fields[2] != 0.0,
            fields[3],
        ) {
            println!("{}", metres.map(i64::from).unwrap_or(-1));
        }
    }
}
