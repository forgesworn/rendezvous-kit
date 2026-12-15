// Rebuild traffic.wasm from the Rust crate with the C ABI. Repository tooling;
// not part of the package.
//   node traffic-kit/build.mjs
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { leakedPaths } from '../navigation/scripts/build.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
// Map the checkout and home directory to fixed names, as for the navigation core.
const remap = ['--remap-path-prefix=' + homedir() + '=~', '--remap-path-prefix=' + resolve(here, '..') + '=rendezvous-kit']
const env = { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, ...remap].filter(Boolean).join(' ') }
execFileSync('cargo', ['build', '--release', '--locked', '--features', 'ffi', '--target', 'wasm32-unknown-unknown', '--manifest-path', resolve(here, 'rust/Cargo.toml')], { stdio: 'inherit', env })
const out = resolve(here, 'rust/target/wasm32-unknown-unknown/release/forgesworn_traffic.wasm')
const leaks = leakedPaths(readFileSync(out))
if (leaks.length) throw Error('The Wasm build names local paths: ' + leaks.join(', '))
copyFileSync(out, resolve(here, 'traffic.wasm'))
console.log('Updated traffic-kit/traffic.wasm. Run node traffic-kit/test.mjs next.')
