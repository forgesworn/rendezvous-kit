// Build the web app.
//   node navigation/scripts/build.mjs --wasm   rebuild web/core.wasm with Cargo
//   node navigation/scripts/build.mjs          assemble navigation/dist for hosting
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))

/** Build paths that must never appear in a published binary. */
export function leakedPaths(bytes) {
  const text = Buffer.from(bytes).toString('latin1')
  return [...new Set(text.match(/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\0\s"']{0,60}/g) ?? [])]
}

if (process.argv.includes('--wasm')) {
  // Panic locations carry source paths. Map the checkout and the home
  // directory to fixed names so the binary names no machine or person,
  // and the same toolchain gives the same bytes in any checkout.
  const remap = ['--remap-path-prefix=' + homedir() + '=~', '--remap-path-prefix=' + resolve(here, '..') + '=rendezvous-kit']
  const env = { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, ...remap].filter(Boolean).join(' ') }
  execFileSync('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '--manifest-path', resolve(here, 'core/Cargo.toml')], { stdio: 'inherit', env })
  const out = resolve(here, 'core/target/wasm32-unknown-unknown/release/forgesworn_navigation.wasm')
  const leaks = leakedPaths(readFileSync(out))
  if (leaks.length) throw Error('The Wasm build names local paths: ' + leaks.join(', '))
  copyFileSync(out, resolve(here, 'web/core.wasm'))
  console.log('Updated web/core.wasm. Run node navigation/scripts/conformance.mjs next.')
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = resolve(here, 'dist')
  rmSync(dist, { recursive: true, force: true })
  cpSync(resolve(here, 'web'), dist, { recursive: true })
  mkdirSync(resolve(dist, 'shared'))
  for (const file of ['cities.json.gz', 'landmarks.json.gz', 'centres.bin.gz', 'land.json']) copyFileSync(resolve(here, '../docs/map', file), resolve(dist, 'shared', file))
  // The street map's library, its licence and its glyph ranges, from the planner's copies.
  mkdirSync(resolve(dist, 'map/glyphs'), { recursive: true })
  for (const file of ['maplibre.js', 'maplibre-LICENSE.txt']) copyFileSync(resolve(here, '../docs/map', file), resolve(dist, 'map', file))
  cpSync(resolve(here, '../docs/map/glyphs'), resolve(dist, 'map/glyphs'), { recursive: true })
  // The shell list in sw.js must name only files that exist in the build.
  const shell = [...readFileSync(resolve(dist, 'sw.js'), 'utf8').matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean)
  for (const file of shell) readFileSync(resolve(dist, file))
  console.log('Built navigation/dist with ' + shell.length + ' offline files.')
}
