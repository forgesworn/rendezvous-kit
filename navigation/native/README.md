# Native bindings

The navigation core for Android, Apple platforms and any other C host. Each binding is thin: it passes UTF-8 bytes into the core's C interface and returns its JSON text, and makes no routing, guidance, traffic or search decisions of its own. The web host does the same through WebAssembly (`../web/core.js`).

| Path | What it is |
|---|---|
| `nav.h` | The C interface to `core/src/ffi.rs`, written by hand. `scripts/native-abi.mjs` checks it against the Rust exports. |
| `jni/nav_jni.c` | The JNI bridge for `dev.forgesworn.navigation.NavCore`. It copies `byte[]` in and out and never uses JNI strings, whose modified UTF-8 would damage characters outside the Basic Multilingual Plane. |
| `kotlin/NavCore.kt` | The Kotlin binding, for Android and the JVM. It needs only `android.jar` and the Kotlin standard library. |
| `apple/` | A Swift package with the `NavCore` library, for iOS 16 and macOS 13 and later. |
| `c/replay.c` | The C replay harness. |
| `android/` | The Android app, the counterpart of `../web/`. |
| `ios/` | The iOS app, from the same screens. |
| `vectors.tsv` | 1,170 recorded calls and the WebAssembly core's answers, from `scripts/native-vectors.mjs`. |

## Using it

Both bindings expose the same calls as `web/core.js`: `routeRequest`, `plan` (then `summary`, `traffic` and `journey`), `guide` (then `info`, `fix` and `reset`), `towns` (then `search`), `directory` (towns, landmarks and RVS1 streets, and whether they are the full lists; then `search` with `{"text", "near"}`), `postcodeArea` and `postcodeMatch`. A refused call returns `{"error":"..."}`. A refused constructor throws, with that JSON as its message (Kotlin `IllegalArgumentException`, Swift `NavError.refused`). Close plans, guides and directories when finished; Swift also closes them when they go out of scope. A closed one refuses further calls. Calls on one are taken one at a time, so sharing one across threads is safe but not parallel.

On Android, put `libnavjni.so` for each ABI in `jniLibs`, compile `kotlin/NavCore.kt`, and keep `dev.forgesworn.navigation.NavCore` and its native methods when shrinking. The library is built for API 26 and later with 16 KB pages, and needs only `libc`, `libm`, `libdl` and `liblog`.

On Apple platforms, add the `apple` package. It links `libforgesworn_navigation.a` by path from `../core/target/release`, or from the folder `NAV_CORE_LIB` names; for iPhone that is `core/target/aarch64-apple-ios/release`. Build the library with `node navigation/scripts/native.mjs swift` (or `ios`), which remaps local paths out of it; a plain `cargo build` leaves your home folder in its panic messages. The linker setting means SwiftPM accepts the package as a local one only, not as a dependency fetched by URL; distributing it will need an XCFramework.

## Checks

```sh
node navigation/scripts/native.mjs                 # c, jvm, swift, android and ios
node navigation/scripts/native.mjs jvm             # c first, then jvm, as CI runs on Linux
IOS_SIMULATOR=<id> node navigation/scripts/native.mjs simulator   # C and Swift on a booted iOS simulator
ANDROID_SERIAL=emulator-5584 node navigation/scripts/native.mjs android device
node navigation/scripts/native-vectors.mjs         # re-record after changing the core
```

The C harness replays `vectors.tsv` and compares each output with the WebAssembly core's. Fractional numbers may differ in their last digits, because each platform's maths library rounds differently, so they are compared to within one part in a thousand million. Whole numbers, such as times, text, structure and every decision must match exactly. It then writes the platform's own outputs, and the Kotlin and Swift replays must match those byte for byte.

| Platform | Result | Byte for byte with WebAssembly |
|---|---|---|
| macOS arm64: C, JVM (JDK 21) and Swift 6 | All 1,160 outputs agree | 1,023 |
| Linux arm64 (Debian 12, glibc): C and JVM (OpenJDK 17) | All 1,160 outputs agree | 1,136 |
| Android 15 (API 35) arm64 emulator: C and Kotlin through JNI | All 1,160 outputs agree | 1,160 |
| iOS 26.5 arm64 simulator: C and Swift 6 | All 1,160 outputs agree, identical to macOS | 1,023 |
| Linux x86_64 (CI) | Not yet run: the branch is not pushed | |
| Android x86_64 | Linked and inspected, not run | |
| iOS arm64: C harness and Swift binding | Linked, not run: needs a device or the `aarch64-apple-ios-sim` target | |

The device step needs `ANDROID_SERIAL` and touches only that device. It runs under `app_process` from `/data/local/tmp`, installs no app, and removes its files afterwards. It does not start an emulator.

## Android app

`android/` holds the Android host: a manifest, a few resources and Kotlin files over `kotlin/NavCore.kt` (`Visit.kt` holds the state, `MainActivity.kt` draws it, `GuidanceService.kt` keeps guidance going out of sight, `Host.kt` holds requests, location and speech, `Picker.kt` draws the map for choosing a point). Like the web host, it makes no routing or guidance decisions. The visit's state and the guidance itself live in one object, so the screen can be rebuilt at any time (a theme, language or text size change) without losing a route or leaving location running.

- **Screens:** search (towns, landmarks and town-centre streets from lists shipped in the app, the planner's full lists after a prompt, postcodes, typed coordinates and a point chosen on a map drawn on the device), compare up to three routes with their directions and, if asked, official traffic reports, and guidance with the next turn, the lanes for the junction ahead on drives where the routing service supplies them, arrival time and distance left. One route can be saved for use without a connection.
- **Consent:** each request is explained first, in the web host's words, and a refusal sends nothing. Android's location permission is asked for only when guidance or "Use my location" first needs it, never at launch. After 30 minutes away (not counting time guiding in the background) the next visit asks again, and guidance that was paused ends instead of resuming.
- **Location:** the satellite (GPS) provider only. Network location would send nearby Wi-Fi and cell details to a location service, so it is never used; the system's own assisted GNSS may still fetch satellite data, outside the app's control. Location stops on arrival, on Stop (in the app or the notification) and when the app is closed from recent apps. A start set from the device's position names its time and is refused after five minutes.
- **Background:** guidance carries on with the screen locked or another app in front, in a location foreground service started while the app is visible, so no background location permission is asked for. Its notification shows the next turn and a Stop button, and hides the turn on a lock screen set to hide sensitive content. Notification permission is asked for once, at the first guidance; if it is refused, or the channel is turned off, guidance pauses while the app is out of sight instead of running without a visible Stop. On Android 14 and later the notification can be swiped away; the next turn brings it back.
- **Voice:** on-device English voices only, and nothing is spoken if the engine will not keep the chosen voice. Other audio is lowered only while a direction is spoken. Without such a voice, directions stay on screen.
- **Storage and requests:** the only thing stored is one route you choose to save, in the app's no-backup folder, until you delete it; nothing is backed up or transferred. At launch the app reads the system's own record of whether the device is online (the install-time network state permission), so a saved route is offered first when it is not; that sends nothing. Every request header is a fixed value: no cookie, referrer, language or device name. A request is abandoned after its whole deadline, not only a silent read.
- **Credits:** the plan screen credits GeoNames, Royal Mail and OpenStreetMap data, as the web host does.
- **Build:** Android 8.0 (API 26) and later, targeting API 35, light and dark. The application id `dev.forgesworn.navigation.placeholder` waits for the product name.

`node navigation/scripts/android-app.mjs [--service URL]` builds a debug APK with the SDK's own tools (aapt2, d8, zipalign and apksigner) and `kotlinc`: no Gradle and no third-party plugin. It is signed with a throwaway key generated in `build/`, never a release key, and holds both ABIs in about 3.9 MB. With `--check` and `ANDROID_SERIAL` naming an emulator (it refuses a phone), it builds a separate APK for a mocked service on this machine, installs it, drives it with adb, saves a screenshot of each stage in `build/android-app/screens`, and uninstalls it, restoring the emulator's dark-mode and location settings. The check covers:

1. Launch makes no request, shows no location prompt and holds no location permission.
2. Typed coordinates are matched on the device.
3. The routes survive the screen being rebuilt, in light and dark mode.
4. One route request, only after consent, carries only the two points, and every header is pinned to a fixed value.
5. Traffic reports: refusing sends nothing; after consent exactly the two shared files are fetched, by GET with no body and fixed headers. Each route shows its reports, and no time, order or reason changes.
6. Saving asks every time, and a refusal writes and sends nothing. The file lands only in the no-backup folder, and a second save names the route it replaces.
7. Guidance asks for consent and then permission, shows the first junction's lanes as one image for TalkBack and drops them 5 s after the last position, and follows positions through the turns while the screen is rebuilt twice, with one location request from the satellite provider throughout.
8. With notifications refused, leaving the app removes the location request and returning resumes guidance; after a long absence the paused guidance ends and consent is asked again.
9. Off route, "New route from here" is asked about every time. Refusing sends nothing; a failed request keeps guidance and the one location request running, and its message stays over the next position; the new route starts from the last position and ends at the route's end, by the same mode, with no alternatives.
10. Arrival removes the location request, and rebuilding the screen afterwards does not start it again.
11. With notifications allowed, leaving the app keeps one location request, and the notification follows the drive. Guiding out of sight for longer than the idle limit is not an absence: the notification opens guidance still running, with no new consent. Arrival out of sight removes the request and the notification, as does the notification's Stop.
12. A long absence asks for consent again, and a start from the device's position is refused once old. The check builds with seconds for both time limits.
13. Following sends nothing to the service: the only requests are the routes, the new routes asked for, and the two report files each time traffic is checked.
14. In airplane mode, a cold start says the device is offline and offers the saved route, which opens and guides with the service unreachable, sending nothing. After arriving on it, a long absence returns to the saved route.
15. Delete asks first: Cancel keeps the file, Delete removes it.

Steps 7 to 12 read the system's location log, counting every request this install opened and closed, listener by listener.

The check sees what reaches the mocked service and what the system's location log records; it does not watch the emulator's other network traffic. Removing the stop on arrival, or letting a rebuild restart location after arrival, makes it fail. It passes on an Android 15 arm64 emulator (Pixel 7 profile, with a hardware keyboard so the on-screen one does not cover fields).

Not yet: a base map (the route is drawn on a plain canvas), checking the postcode path and the voice on a device, TalkBack, store packaging and signing, and any physical phone.

## iOS app

`ios/` holds the iOS host in UIKit: `Trip.swift` (the visit's state and time rules), `App.swift` (shared views and consent), `Screens.swift` (plan, routes and guidance), `Picker.swift` (choosing a point on the map) and `Host.swift` (requests, Core Location and speech). The app compiles the Swift binding from `apple/` and links the core's static library; it uses Apple frameworks only. It follows the Android app's screens, consent wording and rules, with these differences:

- **Your service:** the app carries no service of its own. Your service, on Plan, takes a pairing link (pasted, or opened as `evenway://pair#service=<address>&key=<key>`) or an address and key typed in. Connect asks first and names the host; the key goes in the Keychain for this device only (never synced) and shows by its last four characters; every request carries it as a bearer token, and `info.json` decides which features are offered. Test connection, Change and Forget are on the same screen. https pairing links need an associated domain, which the app does not have, so only the `evenway:` scheme opens it; an https link is pasted instead. A link that arrives during guidance waits until guidance ends.
- **Location:** Core Location cannot be limited to satellites, so iOS may use Apple's Wi-Fi positioning. The app sends a position only as the start of a route request you agree to, and asks for location only when guidance or "Use my location" first needs it, with "while using" permission. Guidance carries on in the background under iOS's blue location indicator; there is no notification. A "Use my location" start needs a fix within 50 m, or 200 m after 20 seconds.
- **Requests:** URLSession with no cookies, cache or redirects. Every header is a fixed value, with the language pinned to `en` instead of the device's list.
- **Screen:** dynamic type, light and dark, iPhone and iPad.
- **Saved route:** kept in Application Support with complete file protection and excluded from backups. Whether the device is online is read once at launch from the system's network path, which needs no permission and sends nothing.

`project.yml` is the source of `Navigate.xcodeproj` ([XcodeGen](https://github.com/yonaskolb/XcodeGen), a build-time generator, not linked into the app); both are committed, so Xcode alone can build it. There is no team or signing, and the bundle id is `dev.forgesworn.navigation.placeholder`.

`node navigation/scripts/ios-app.mjs [--service URL]` builds the core and the app for iPhone, unsigned. With `--check` and `IOS_SIMULATOR` naming a booted simulator, it runs the UI test in `NavigateUITests/` against a mocked service on the Mac, saves screenshots in `build/ios-app/screens`, and removes the app. The check covers:

1. Launch makes no request and shows no prompt, and the app names the mocked service before any consent, so it cannot reach another.
2. Typed coordinates are matched on the device.
3. One route request, only after consent, offering both routes, in light and dark.
4. Traffic reports: refusing sends nothing; after consent exactly the two shared files are fetched, with no body and fixed headers. Each route shows its reports, and no time, order or reason changes.
5. Saving asks every time, and a refusal writes and sends nothing. The file is kept out of backups, and a second save names the route it replaces.
6. Guidance asks for consent and then permission, shows the first junction's lanes as one image for VoiceOver and drops them 5 s after the last position, and follows simulated positions through the turns.
7. Guiding out of sight for longer than the idle limit is not an absence: the app returns to guidance still running, with no new consent.
8. Off route, "New route from here" is asked about every time. Refusing sends nothing, a failed request keeps guidance going and its message stays over the next position, and the new route replaces the old one.
9. Guidance carries on in the background: the rest of the drive, on the new route, is simulated with the app out of sight, and it has arrived on return. Arrival needs two fixes at the end, which a paused app would not get.
10. Arrival shows that location has stopped. This is the app's own state: unlike Android, the check has no system record of location requests to read.
11. A long absence asks for consent again, and a start from the device's position is refused once old. The check builds with seconds for both time limits.
12. Following sends nothing: the only requests are the routes, the two new routes asked for, each carrying only the last position and the route's end, and the two report files each time traffic is checked.
13. The route request carries only the two points, and every header is pinned to a fixed value. The check counts only requests that reach the mocked service.
14. A saved route opens on a cold start with the service refusing every request, and Start guides it without a request.
15. Delete asks first: Cancel keeps the file, Delete removes it.

It passes on an iOS 26.5 simulator (iPhone 17), with Xcode 27.3. Keeping the new-route consent for the visit makes step 8 fail. The check does not take the simulator offline, so the offline line at launch is shown only in the gallery. Not yet: a device, VoiceOver, a base map and the other features missing from Android.

### Design gallery

With `--gallery` after `--check`, each app's check build walks every design state, from the plan screen to the privacy screen, built from fixture bytes by the real core and photographed in portrait and landscape, light and dark, at two text sizes, on a phone and a tablet (`IOS_SIMULATOR_IPAD` names the iPad; `GALLERY_STATES` and its siblings narrow the walk). The gallery screens exist only in the check build. A run fails if:

- **Android:** a control is under 48 dp, or a pinned control meets the navigation bar. A control cut by the screen edge, the keyboard or the edge of a scrolling list is listed as clipped instead.
- **iOS:** the system accessibility audit reports an issue, other than the few kinds `GalleryTests.swift` names and records.
- **Both:** a guidance text pair measured from the screenshot's pixels is under 7:1, or the off-route mark is under 3:1 (`scripts/contrast-guidance.mjs`).
- **Both:** anything reaches the mocked service during the walk.
