// Builds the navigation core for this machine and replays the shared native
// vectors through each host binding: C, then the JVM through JNI, then Swift.
//
//   node navigation/scripts/native.mjs [c] [jvm] [swift] [android] [ios] [device] [simulator]
//
// With no steps it runs all but device and simulator. jvm and swift run c
// first, whose outputs they match; device runs android first, whose
// libraries it loads.
//
// Needs clang; the JVM step needs a JDK with kotlinc, the Swift step a Swift
// toolchain. The android step needs the Android SDK and NDK and the
// aarch64-linux-android and x86_64-linux-android Rust targets; it links the
// JNI library for each and compiles the Kotlin binding against android.jar.
// The ios step needs Xcode and the aarch64-apple-ios and aarch64-apple-ios-sim
// targets; it builds the core for both and links the C harness and the Swift
// binding for iPhone without running them.
//
// The simulator step runs the vectors on the booted iOS simulator that
// IOS_SIMULATOR names, and only that one: the C harness through simctl, then
// the Swift package's tests through xcodebuild against its outputs. It needs
// the aarch64-apple-ios-sim target.
//
// The device step runs the vectors on the Android device or emulator that
// ANDROID_SERIAL names, and only that one: the C harness on the device's own
// maths library, then the Kotlin binding through JNI against its outputs,
// under app_process with no app installed. It leaves nothing on the device.
//
// Build output stays in navigation/native/build, which git ignores. The core
// is built with local paths remapped, and every library for Android or iOS is
// checked for them; the host test binaries are not, as they never leave.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { leakedPaths } from './build.mjs'

const here = fileURLToPath(new URL('..', import.meta.url))
const native = resolve(here, 'native')
const build = resolve(native, 'build')
const vectors = resolve(native, 'vectors.tsv')
const steps = ['c', 'jvm', 'swift', 'android', 'ios', 'device', 'simulator']
const asked = process.argv.slice(2)
for (const step of asked) if (!steps.includes(step)) throw Error('Unknown step ' + step + '; choose from ' + steps.join(', '))
const needs = { jvm: 'c', swift: 'c', device: 'android' }
const want = (step) =>
  asked.includes(step) || (!asked.length && !['device', 'simulator'].includes(step)) || asked.some((other) => needs[other] === step)
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options })

mkdirSync(build, { recursive: true })
run('node', [resolve(here, 'scripts/native-abi.mjs')])
run('node', [resolve(here, 'scripts/native-vectors.mjs'), '--check'])

// The same path remapping as the WebAssembly build, so no binary names a
// machine or person.
const remap = ['--remap-path-prefix=' + homedir() + '=~', '--remap-path-prefix=' + resolve(here, '..') + '=rendezvous-kit']
// Encoded, so a path with a space stays one flag.
const env = {
  ...process.env,
  CARGO_ENCODED_RUSTFLAGS: [...(process.env.RUSTFLAGS ?? '').split(' ').filter(Boolean), ...remap].join('\x1f'),
}
delete env.RUSTFLAGS
run('cargo', ['build', '--release', '--locked', '--manifest-path', resolve(here, 'core/Cargo.toml')], { env })
const library = resolve(here, 'core/target/release/libforgesworn_navigation.a')
// The host C compiler (CC, or clang), and what a Rust static library needs
// from the system on Linux; macOS links its system library by default.
const cc = process.env.CC ?? 'clang'
const system = process.platform === 'linux' ? ['-lgcc_s', '-lutil', '-lrt', '-lpthread', '-lm', '-ldl', '-lc'] : []
const clean = (file) => {
  const leaks = leakedPaths(readFileSync(file))
  if (leaks.length) throw Error(file + ' names local paths: ' + leaks.join(', '))
}
// The core as a static library. Dependencies that also build as shared
// libraries need the target's linker, which `linker` names.
const staticFor = (target, linker) => {
  const linked = linker ? { ...env, ['CARGO_TARGET_' + target.toUpperCase().replaceAll('-', '_') + '_LINKER']: linker } : env
  run('cargo', ['rustc', '--release', '--locked', '--lib', '--crate-type', 'staticlib', '--target', target, '--manifest-path', resolve(here, 'core/Cargo.toml')], { env: linked })
  const lib = resolve(here, 'core/target', target, 'release/libforgesworn_navigation.a')
  clean(lib)
  return lib
}

if (want('c')) {
  const replay = resolve(build, 'replay')
  run(cc, ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', resolve(native, 'c/replay.c'), library, ...system, '-o', replay])
  run(replay, [vectors, resolve(build, 'native.tsv')])
}

// The JVM: the JNI bridge linked with the core, and the Kotlin binding
// replayed against the C harness's outputs on this machine.
if (want('jvm')) {
  // The JDK's headers, from JAVA_HOME or else the java on the path, which
  // prints its settings to standard error.
  const javaHome = process.env.JAVA_HOME ?? spawnSync('java', ['-XshowSettings:properties', '-version'], { encoding: 'utf8' }).stderr.match(/java\.home = (.+)/)?.[1]
  if (!javaHome) throw Error('Set JAVA_HOME to a JDK')
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux'
  const bridge = resolve(build, process.platform === 'darwin' ? 'libnavjni.dylib' : 'libnavjni.so')
  run(cc, ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-shared', '-fPIC', '-I', resolve(javaHome, 'include'), '-I', resolve(javaHome, 'include', platform),
    resolve(native, 'jni/nav_jni.c'), library, ...system,
    ...(process.platform === 'darwin' ? ['-Wl,-install_name,@rpath/libnavjni.dylib'] : []), '-o', bridge])
  const jar = resolve(build, 'replay.jar')
  run('kotlinc', [resolve(native, 'kotlin/NavCore.kt'), resolve(native, 'kotlin/Replay.kt'), '-include-runtime', '-d', jar, '-nowarn'])
  run('java', ['-Xcheck:jni', '-Djava.library.path=' + build, '-cp', jar, 'dev.forgesworn.navigation.ReplayKt', resolve(build, 'native.tsv')])
}

// Swift: the package's own tests replay the same outputs.
if (want('swift')) {
  run('swift', ['test', '--package-path', resolve(native, 'apple'), '--scratch-path', resolve(build, 'swift')])
  // The core must be linked in, not loaded from Cargo's folder at run time.
  if (process.platform === 'darwin') {
    const tests = execFileSync('find', [resolve(build, 'swift'), '-path', '*NavCoreTests.xctest/Contents/MacOS/NavCoreTests'], { encoding: 'utf8' }).trim().split('\n')[0]
    if (/forgesworn_navigation/.test(execFileSync('otool', ['-L', tests], { encoding: 'utf8' }))) throw Error('The Swift tests load the core as a dylib')
  }
}

// Android: one JNI library per ABI with the core linked in, 16 KB pages, and
// only the system's own libraries needed. API 26 (Android 8.0) and later.
const ABIS = [
  { abi: 'arm64-v8a', target: 'aarch64-linux-android', machine: 'AArch64' },
  { abi: 'x86_64', target: 'x86_64-linux-android', machine: 'Advanced Micro Devices X86-64' },
]
const newest = (dir) => readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)
const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
const androidTools = () => {
  const ndk = process.env.ANDROID_NDK_HOME ?? join(sdk, 'ndk', newest(join(sdk, 'ndk')))
  const prebuilt = join(ndk, 'toolchains/llvm/prebuilt')
  const bin = join(prebuilt, readdirSync(prebuilt)[0], 'bin')
  const platforms = join(sdk, 'platforms')
  return { bin, clang: (target) => join(bin, target + '26-clang'), androidJar: join(platforms, newest(platforms), 'android.jar') }
}

if (want('android')) {
  const { bin, clang, androidJar } = androidTools()
  const readelf = join(bin, 'llvm-readelf')
  for (const { abi, target, machine } of ABIS) {
    const lib = staticFor(target, clang(target))
    const out = resolve(build, 'android', abi)
    mkdirSync(out, { recursive: true })
    const so = join(out, 'libnavjni.so')
    run(clang(target), ['-std=c11', '-shared', '-fPIC', '-O2', '-Wall', '-Wextra', '-Werror', resolve(native, 'jni/nav_jni.c'), lib,
      '-lm', '-ldl', '-llog', '-Wl,--no-undefined', '-Wl,--gc-sections', '-Wl,-z,max-page-size=16384', '-s', '-o', so])
    clean(so)
    const text = (args) => execFileSync(readelf, [...args, so], { encoding: 'utf8' })
    if (!new RegExp('Machine:\\s+' + machine + '\\s*$', 'm').test(text(['-hW']))) throw Error(so + ' is not built for ' + abi)
    for (const load of text(['-lW']).split('\n').filter((l) => l.trim().startsWith('LOAD')))
      if (Number(load.trim().split(/\s+/).at(-1)) < 0x4000) throw Error(so + ' has a LOAD segment below 16 KB alignment')
    const needed = [...text(['-dW']).matchAll(/\(NEEDED\)\s+Shared library: \[(.+)\]/g)].map((m) => m[1])
    const extra = needed.filter((n) => !['libc.so', 'libdl.so', 'libm.so', 'liblog.so'].includes(n))
    if (extra.length) throw Error(so + ' needs ' + extra.join(', '))
    // Exactly the Kotlin binding's external functions, no more and no fewer.
    const exported = [...new Set(text(['--dyn-syms', '-W']).match(/Java_dev_forgesworn_navigation_NavCore_\w+/g) ?? [])].sort()
    const declared = [...readFileSync(resolve(native, 'kotlin/NavCore.kt'), 'utf8').matchAll(/private external fun (\w+)/g)]
      .map((m) => 'Java_dev_forgesworn_navigation_NavCore_' + m[1])
      .sort()
    if (exported.join() !== declared.join()) throw Error(so + ' exports ' + exported.join(', ') + ', not the binding\'s ' + declared.join(', '))
    console.log('Android ' + abi + ': libnavjni.so needs ' + needed.join(' ') + ' and exports the ' + exported.length + ' JNI functions NavCore.kt declares')
  }
  // Against android.jar alone, with no JDK, so the binding uses only what Android provides.
  run('kotlinc', ['-nowarn', '-no-jdk', '-jvm-target', '11', '-cp', androidJar, '-d', resolve(build, 'android', 'navcore.jar'), resolve(native, 'kotlin/NavCore.kt')])
  console.log('Android: the Kotlin binding compiles against android.jar from ' + basename(dirname(androidJar)))
}

if (want('device')) {
  const serial = process.env.ANDROID_SERIAL
  if (!serial) throw Error('Set ANDROID_SERIAL to the device or emulator to run on')
  const { clang, androidJar } = androidTools()
  const adb = (...args) => execFileSync(join(sdk, 'platform-tools/adb'), ['-s', serial, ...args], { encoding: 'utf8' }).trim()
  const abi = adb('shell', 'getprop', 'ro.product.cpu.abi')
  const api = adb('shell', 'getprop', 'ro.build.version.sdk')
  const entry = ABIS.find((a) => a.abi === abi)
  if (!entry) throw Error('No build for the device ABI ' + abi)
  const so = resolve(build, 'android', abi, 'libnavjni.so')
  if (!existsSync(so)) throw Error('Run the android step first')
  const out = resolve(build, 'device')
  mkdirSync(out, { recursive: true })
  const replay = join(out, 'replay')
  run(clang(entry.target), ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', resolve(native, 'c/replay.c'), staticFor(entry.target, clang(entry.target)), '-lm', '-s', '-o', replay])
  clean(replay)
  // The binding and the replay runner, with the Kotlin library, as one dex.
  const classes = join(out, 'classes.jar')
  run('kotlinc', ['-nowarn', '-no-jdk', '-jvm-target', '11', '-cp', androidJar, '-include-runtime', '-d', classes, resolve(native, 'kotlin/NavCore.kt'), resolve(native, 'kotlin/Replay.kt')])
  const dex = join(out, 'replay-dex.jar')
  run(join(sdk, 'build-tools', newest(join(sdk, 'build-tools')), 'd8'), ['--release', '--min-api', '26', '--lib', androidJar, '--output', dex, classes], {
    // Quiet: it warns about Kotlin metadata newer than it knows, which a dex does not need.
    stdio: ['ignore', 'ignore', 'pipe'],
    maxBuffer: 256 << 20,
  })
  const remote = '/data/local/tmp/forgesworn-nav-replay'
  adb('shell', 'rm', '-rf', remote)
  adb('shell', 'mkdir', '-p', remote)
  try {
    for (const file of [replay, vectors, so, dex]) adb('push', file, remote + '/' + basename(file))
    adb('shell', 'chmod', '755', remote + '/replay')
    console.log(adb('shell', 'cd ' + remote + ' && ./replay vectors.tsv native.tsv').split('\n').at(-1) + ' (Android API ' + api + ', ' + abi + ')')
    console.log(adb('shell', 'CLASSPATH=' + remote + '/replay-dex.jar app_process -Djava.library.path=' + remote + ' / dev.forgesworn.navigation.ReplayKt ' + remote + '/native.tsv').split('\n').at(-1).replace('JVM', 'Android JNI'))
  } finally {
    adb('shell', 'rm', '-rf', remote)
  }
}

// iPhone: the C harness and the Swift binding, each linked with the core.
if (want('ios')) {
  // The simulator's library too, which the app links when built for one.
  staticFor('aarch64-apple-ios-sim')
  const lib = staticFor('aarch64-apple-ios')
  const sdkPath = execFileSync('xcrun', ['--sdk', 'iphoneos', '--show-sdk-path'], { encoding: 'utf8' }).trim()
  const out = resolve(build, 'ios')
  mkdirSync(out, { recursive: true })
  run('xcrun', ['--sdk', 'iphoneos', 'clang', '-target', 'arm64-apple-ios16.0', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1',
    resolve(native, 'c/replay.c'), lib, '-o', join(out, 'replay')])
  run('xcrun', ['--sdk', 'iphoneos', 'swiftc', '-target', 'arm64-apple-ios16.0', '-sdk', sdkPath, '-O', '-parse-as-library',
    '-I', resolve(native, 'apple/Sources/CNav'), '-emit-library', '-module-name', 'NavCore', resolve(native, 'apple/Sources/NavCore/NavCore.swift'),
    lib, '-Xlinker', '-install_name', '-Xlinker', '@rpath/libNavCore.dylib',
    // No debug map, which would name the objects' paths.
    '-Xlinker', '-S', '-o', join(out, 'libNavCore.dylib')])
  clean(join(out, 'libNavCore.dylib'))
  const symbols = execFileSync('xcrun', ['nm', '-gU', join(out, 'libNavCore.dylib')], { encoding: 'utf8' })
  if (!/_nav_plan_new/.test(symbols)) throw Error('The iOS library does not contain the core')
  console.log('iOS arm64: the C harness and the Swift binding link with the core (run them with the simulator step)')
}

// iOS simulator: the C harness and the Swift binding run there, not only link.
if (want('simulator')) {
  const sim = process.env.IOS_SIMULATOR
  if (!sim) throw Error('Set IOS_SIMULATOR to the booted simulator to run on')
  if (!execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }).includes(sim)) throw Error('Simulator ' + sim + ' is not booted')
  const lib = staticFor('aarch64-apple-ios-sim')
  const out = resolve(build, 'ios-sim')
  mkdirSync(out, { recursive: true })
  const replay = join(out, 'replay')
  run('xcrun', ['--sdk', 'iphonesimulator', 'clang', '-target', 'arm64-apple-ios16.0-simulator', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1',
    resolve(native, 'c/replay.c'), lib, '-o', replay])
  const outputs = join(out, 'native.tsv')
  const said = execFileSync('xcrun', ['simctl', 'spawn', sim, replay, vectors, outputs], { encoding: 'utf8' }).trim()
  console.log(said + ' (iOS simulator)')
  // The package's tests on the simulator, against the outputs just written.
  const log = spawnSync('xcodebuild', ['test', '-scheme', 'NavCore', '-destination', 'id=' + sim, '-derivedDataPath', join(out, 'derived')], {
    cwd: resolve(native, 'apple'),
    env: { ...env, NAV_CORE_LIB: dirname(lib), TEST_RUNNER_NAV_NATIVE_TSV: outputs },
    encoding: 'utf8',
    maxBuffer: 256 << 20,
  })
  const line = (log.stdout + log.stderr).split('\n').find((l) => l.startsWith('Swift: '))
  // The tests must have read this step's outputs, not the host's.
  if (line && !line.endsWith('from ios-sim/native.tsv')) throw Error('The Swift tests on the simulator read the wrong outputs: ' + line)
  if (log.status !== 0 || !line) throw Error('The Swift tests failed on the simulator:\n' + (log.stdout + log.stderr).split('\n').slice(-30).join('\n'))
  console.log(line + ' (iOS simulator)')
}
