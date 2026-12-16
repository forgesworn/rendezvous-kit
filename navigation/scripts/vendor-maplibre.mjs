// Fetches, checks and unpacks the third-party map libraries the native apps
// draw with. Nothing is committed: the files go under navigation/native/vendor,
// which git ignores, and each is checked against a pinned SHA-256 and against
// the checksum its publisher serves beside it.
//
//   node navigation/scripts/vendor-maplibre.mjs --fetch [android|ios]   download what is missing, then verify
//   node navigation/scripts/vendor-maplibre.mjs --verify [android|ios]  print each file's name, size and SHA-256 and check it
//   node navigation/scripts/vendor-maplibre.mjs --unpack                unpack the Android archives for the build
//
// With no platform, both are named. Only the addresses in the table below are
// ever requested, over HTTPS, and a file that does not match its pin is
// deleted from the download folder and refused.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
export const vendor = resolve(here, 'native/vendor')
const downloads = join(vendor, 'downloads')

const central = 'https://repo1.maven.org/maven2/'
const google = 'https://dl.google.com/android/maven2/'

// kind: how the publisher's own checksum is served beside the file. `sha256` is
// the file's own SHA-256; `sha1` is used only where the publisher serves no SHA-256.
export const files = [
  { id: 'maplibre', platform: 'android', url: central + 'org/maplibre/gl/android-sdk-opengl/13.8.0/android-sdk-opengl-13.8.0.aar', bytes: 15891139, sha256: '847e0bc7149254965064440f617c5a9c317dbd899870c8a77fb628ef3190d041', published: 'sha256' },
  { id: 'geojson', platform: 'android', url: central + 'org/maplibre/gl/android-sdk-geojson/6.0.1/android-sdk-geojson-6.0.1.jar', bytes: 70349, sha256: '0c4e4258ce258da9740c17c76f3ae90f89fcfa5822a797f5d466b35410571363', published: 'sha256' },
  { id: 'turf', platform: 'android', url: central + 'org/maplibre/gl/android-sdk-turf/6.0.1/android-sdk-turf-6.0.1.jar', bytes: 27945, sha256: 'c0fd543d17fbd3b7c2e946515caf2d53b602f0eac1438ad4dca731d9a508af79', published: 'sha256' },
  { id: 'gestures', platform: 'android', url: central + 'org/maplibre/gl/maplibre-android-gestures/0.0.4/maplibre-android-gestures-0.0.4.aar', bytes: 42725, sha256: '44ff4fc2dd8bfbcf54a06f219e7ab40a2062eb6b4a10dcbf1f4e02b4a30c61af', published: 'sha256' },
  { id: 'gson', platform: 'android', url: central + 'com/google/code/gson/gson/2.10.1/gson-2.10.1.jar', bytes: 283367, sha256: '4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593', published: 'sha1' },
  { id: 'okhttp', platform: 'android', url: central + 'com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar', bytes: 789531, sha256: 'b1050081b14bb7a3a7e55a4d3ef01b5dcfabc453b4573a4fc019767191d5f4e0', published: 'sha256' },
  { id: 'okio', platform: 'android', url: central + 'com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar', bytes: 359580, sha256: '67543f0736fc422ae927ed0e504b98bc5e269fda0d3500579337cb713da28412', published: 'sha256' },
  { id: 'timber', platform: 'android', url: central + 'com/jakewharton/timber/timber/5.0.1/timber-5.0.1.aar', bytes: 32329, sha256: 'c6edddfcc8eff42a1604c8577fcfa4b4ffd9f252122c52ea36cfe7967f512f71', published: 'sha256' },
  { id: 'coroutines', platform: 'android', url: central + 'org/jetbrains/kotlinx/kotlinx-coroutines-core-jvm/1.10.2/kotlinx-coroutines-core-jvm-1.10.2.jar', bytes: 1479317, sha256: '5ca175b38df331fd64155b35cd8cae1251fa9ee369709b36d42e0a288ccce3fd', published: 'sha256' },
  // AndroidX is published only on Google's Maven repository, not on Maven Central.
  { id: 'annotation', platform: 'android', url: google + 'androidx/annotation/annotation-jvm/1.8.2/annotation-jvm-1.8.2.jar', bytes: 56126, sha256: '9aab326d9492800991854360ac248f493ce7f7c3183519309b78ace9e240f6f6', published: 'sha256' },
  { id: 'collection', platform: 'android', url: google + 'androidx/collection/collection/1.1.0/collection-1.1.0.jar', bytes: 42953, sha256: '632a0e5407461de774409352940e292a291037724207a787820c77daf7d33b72', published: 'sha1' },
  { id: 'core', platform: 'android', url: google + 'androidx/core/core/1.13.1/core-1.13.1.aar', bytes: 1270406, sha256: '2c27de199535675005553066597a4b20fa1eea7c228ab4ef6b32b5fe39ca1f59', published: 'sha256' },
  { id: 'interpolator', platform: 'android', url: google + 'androidx/interpolator/interpolator/1.0.0/interpolator-1.0.0.aar', bytes: 7669, sha256: '33193135a64fe21fa2c35eec6688f1a76e512606c0fc83dc1b689e37add7732a', published: 'sha1' },
  { id: 'maplibre-ios', platform: 'ios', url: 'https://github.com/maplibre/maplibre-native/releases/download/ios-v7.1.0/MapLibre.dynamic.xcframework.zip', bytes: 166524092, sha256: 'a1b648c78f3a226fbf3c615da67a1abcafa793f7f66cf9835c51808499647e6b', published: 'pin' },
]

// The only hosts a request may go to (the release asset host is where GitHub sends a download).
const hosts = new Set(['repo1.maven.org', 'dl.google.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

const hash = (file, algorithm = 'sha256') => createHash(algorithm).update(readFileSync(file)).digest('hex')
const local = (f) => join(downloads, basename(f.url))

async function get(url, limit) {
  const target = new URL(url)
  if (target.protocol !== 'https:' || !hosts.has(target.hostname)) throw Error('Refusing ' + url)
  let at = target
  for (let hops = 0; hops < 4; hops++) {
    const res = await fetch(at, { redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      at = new URL(res.headers.get('location'), at)
      if (at.protocol !== 'https:' || !hosts.has(at.hostname)) throw Error('Refusing a redirect to ' + at.hostname)
      continue
    }
    if (!res.ok) throw Error(url + ' answered ' + res.status)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > limit) throw Error(url + ' is larger than expected')
    return bytes
  }
  throw Error('Too many redirects for ' + url)
}

/** Fetch what is missing, then check each file against its pin and its publisher's checksum. */
export async function fetchAll(list) {
  mkdirSync(downloads, { recursive: true })
  for (const f of list) {
    const file = local(f)
    if (!existsSync(file)) {
      writeFileSync(file + '.part', await get(f.url, f.bytes + 1024))
      renameSync(file + '.part', file)
    }
    // A file with no pin yet is checked against its publisher alone; verify then names the SHA-256 to pin.
    const problems = check(f).filter((p) => !p.startsWith('has no pinned'))
    if (f.published !== 'pin') {
      const ext = f.published
      const text = (await get(f.url + '.' + ext, 4096)).toString('utf8').trim().split(/\s+/)[0]
      if (hash(file, ext) !== text) problems.push('does not match the ' + ext + ' its publisher serves')
    }
    if (problems.length) {
      renameSync(file, join(homedir(), '.Trash', basename(file) + '.' + Date.now()))
      throw Error(basename(file) + ' ' + problems.join(', ') + '; moved to the Trash')
    }
  }
}

/** Problems with a downloaded file against the table: empty when it is exactly the pinned one. */
export function check(f) {
  const file = local(f)
  if (!existsSync(file)) return ['is missing']
  const out = []
  if (statSync(file).size !== f.bytes) out.push('is ' + statSync(file).size + ' bytes, not ' + f.bytes)
  if (f.sha256 && hash(file) !== f.sha256) out.push('has SHA-256 ' + hash(file) + ', not ' + f.sha256)
  if (!f.sha256) out.push('has no pinned SHA-256 yet (' + hash(file) + ')')
  return out
}

/** Unpack the Android archives: each library's classes and resources, and the native libraries for the two shipped ABIs. */
export function unpack() {
  const out = join(vendor, 'android')
  mkdirSync(join(out, 'jars'), { recursive: true })
  for (const abi of ['arm64-v8a', 'x86_64']) mkdirSync(join(out, 'jni', abi), { recursive: true })
  const unzip = (archive, dir) => execFileSync('unzip', ['-q', '-o', archive, '-d', dir], { stdio: 'inherit' })
  for (const f of files.filter((x) => x.platform === 'android')) {
    const file = local(f)
    if (f.url.endsWith('.jar')) {
      copyFileSync(file, join(out, 'jars', f.id + '.jar'))
      continue
    }
    const dir = join(out, f.id)
    mkdirSync(dir, { recursive: true })
    unzip(file, dir)
    copyFileSync(join(dir, 'classes.jar'), join(out, 'jars', f.id + '.jar'))
    for (const abi of ['arm64-v8a', 'x86_64'])
      if (existsSync(join(dir, 'jni', abi))) for (const so of readdirSync(join(dir, 'jni', abi))) copyFileSync(join(dir, 'jni', abi, so), join(out, 'jni', abi, so))
  }
}

export const platformFiles = (platform) => files.filter((f) => !platform || f.platform === platform)

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argv = process.argv.slice(2)
  const platform = argv.find((a) => a === 'android' || a === 'ios')
  const list = platformFiles(platform)
  if (argv.includes('--fetch')) await fetchAll(list)
  if (argv.includes('--fetch') || argv.includes('--verify')) {
    let bad = 0
    for (const f of list) {
      const file = local(f)
      const problems = check(f)
      const line = basename(file).padEnd(52) + (existsSync(file) ? String(statSync(file).size).padStart(10) + '  ' + hash(file) : '   missing')
      console.log(line + '  ' + (problems.length ? 'FAIL ' + problems.join(', ') : 'ok'))
      bad += problems.length
    }
    if (bad) process.exit(1)
  }
  if (argv.includes('--unpack')) unpack()
  if (!argv.some((a) => ['--fetch', '--verify', '--unpack'].includes(a))) throw Error('usage: vendor-maplibre.mjs --fetch|--verify|--unpack [android|ios]')
}
