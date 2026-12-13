//! Stream the street pins of an uncompressed RVS1 file in builder input order.
use forgesworn_map::streets::{Index, Invalid};
use std::io::{self, Read, Write};

fn malformed(_: Invalid) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid street index")
}

fn main() -> io::Result<()> {
    let mut bytes = Vec::new();
    io::stdin().read_to_end(&mut bytes)?;
    let index = Index::new(&bytes).map_err(malformed)?;
    let mut output = io::BufWriter::new(io::stdout().lock());
    for i in 0..index.len() {
        let (name, pins) = index.row(i).map_err(malformed)?;
        if name.contains(['\t', '\r', '\n']) {
            return Err(malformed(Invalid));
        }
        for result in pins {
            let (code, y, x) = result.map_err(malformed)?;
            if code != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Expected street pins",
                ));
            }
            writeln!(output, "{name}\t\t{y}\t{x}")?;
        }
    }
    output.flush()
}
