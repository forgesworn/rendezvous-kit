//! Stream street pins or (--numbers) addresses of an uncompressed RVS1 file in builder input order.
use forgesworn_map::streets::{Index, Invalid};
use std::io::{self, Read, Write};

fn malformed(_: Invalid) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid street index")
}

fn main() -> io::Result<()> {
    let numbers = std::env::args().nth(1).as_deref() == Some("--numbers");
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
            if (code != 0) != numbers {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Unexpected pin type",
                ));
            }
            write!(output, "{name}\t")?;
            if numbers {
                let n = code - 1;
                write!(output, "{}", n / 27)?;
                if n % 27 != 0 {
                    output.write_all(&[b'A' + (n % 27) as u8 - 1])?;
                }
            }
            writeln!(output, "\t{y}\t{x}")?;
        }
    }
    output.flush()
}
