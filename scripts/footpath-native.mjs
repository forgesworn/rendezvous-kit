import { execFileSync } from 'node:child_process'
/** Pass the same network bytes and queries to the dependency-free Rust implementation. */
export function nativeDistances(bytes, cases) {
  const header = Buffer.alloc(4)
  header.writeUInt32LE(bytes.length)
  const rows = cases
    .map(({ pin, others, limit, reverse }) =>
      [pin.lat, pin.lon, Number(reverse), limit, ...others.flatMap((p) => [p.lat, p.lon])].join(' '),
    )
    .join('\n')
  const reply = execFileSync(
    'cargo',
    [
      'run',
      '--release',
      '--locked',
      '--quiet',
      '--manifest-path',
      'footpath-kit/rust/Cargo.toml',
      '--example',
      'check',
    ],
    { input: Buffer.concat([header, bytes, Buffer.from(rows)]) },
  )
  return reply.toString().trim().split('\n').map(Number)
}
