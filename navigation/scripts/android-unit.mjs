// Runs the Android host's pure helpers (Glyphs.kt, Stops.kt, ServiceRules.kt) as a plain JVM test.
//   node navigation/scripts/android-unit.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const out = resolve(here, 'native/build/android-unit')
mkdirSync(out, { recursive: true })
const jar = resolve(out, 'ui-test.jar')
execFileSync('kotlinc', ['-nowarn', '-include-runtime', '-d', jar, resolve(here, 'native/android/src/dev/forgesworn/navigation/app/Glyphs.kt'), resolve(here, 'native/android/src/dev/forgesworn/navigation/app/Stops.kt'), resolve(here, 'native/android/src/dev/forgesworn/navigation/app/ServiceRules.kt'), resolve(here, 'native/android-test/UiTest.kt')], { stdio: 'inherit' })
execFileSync('java', ['-cp', jar, 'dev.forgesworn.navigation.app.UiTestKt'], { stdio: 'inherit' })
