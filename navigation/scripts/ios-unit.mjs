// Runs the iOS host's pure helpers (Glyphs.swift, ServiceRules.swift) as a plain Swift test.
//   node navigation/scripts/ios-unit.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const out = resolve(here, 'native/build/ios-unit')
mkdirSync(out, { recursive: true })
const exe = resolve(out, 'ui-test')
execFileSync('swiftc', ['-o', exe, resolve(here, 'native/ios/Navigate/Glyphs.swift'), resolve(here, 'native/ios/Navigate/ServiceRules.swift'), resolve(here, 'native/ios-test/main.swift')], { stdio: 'inherit' })
execFileSync(exe, [], { stdio: 'inherit' })
