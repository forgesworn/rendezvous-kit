#!/bin/sh
set -eu
cd "$(dirname "$0")/../map-kit"
out=rust/target
(cd rust && cargo build --release && SDKROOT="$(xcrun --sdk iphoneos --show-sdk-path)" cargo build --release --target aarch64-apple-ios)
ndk=${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/27.1.12297006}
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android24-clang"
(cd rust && cargo build --release --target aarch64-linux-android)
cat > "$out/main.swift" <<'END'
var count=0
while let line=readLine(){
 let s=line.split(separator:" ")
 if s.count == 9 || s.count == 11 {
    let d = s.map{Double($0)!}
    if d.count == 9 {
        let f = ForgeMapKit.labelFraction(d[0],d[1],d[2],d[3],d[4],d[5],d[6],d[7]) ?? -1
        precondition(abs(f-d[8]) < 1e-9)
    } else {
        let box = { (i: Int) in ForgeMapKit.LabelBox(x:d[i],y:d[i+1],width:d[i+2],height:d[i+3],angle:d[i+4]) }
        precondition(box(0).overlaps(box(5)) == (d[10] == 1))
    }
    count+=1
    continue
 }
 if s.count == 7 {
    let d=s.map{Double($0)!}
    let f=ForgeMapKit.projectFraction(d[0],d[1],d[2],d[3],d[4],d[5])!
    precondition(abs(f-d[6]) < 1e-9)
    count+=1
    continue
 }
 let v=ForgeMapKit.tileAt(Double(s[0])!,Double(s[1])!,Int32(s[2])!)!
 precondition(v.x==Int(s[3])! && v.y==Int(s[4])!)
 count+=1
}
precondition(ForgeMapKit.projectFraction(91,0,0,0,0,0)==nil)
precondition(ForgeMapKit.tileAt(91,0,2)==nil)
print(count)
END
swiftc -I mobile mobile/MapKit.swift "$out/main.swift" "$out/release/libforgesworn_map.a" -o "$out/swift-check"
sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
SDKROOT="$sdk" xcrun --sdk iphoneos swiftc -sdk "$sdk" -target arm64-apple-ios15.0 -I mobile -module-name ForgeMaps -emit-library mobile/MapKit.swift "$out/aarch64-apple-ios/release/libforgesworn_map.a" -o "$out/libForgeMaps.dylib"
cat > "$out/Test.kt" <<'END'
import dev.forgesworn.map.MapKit
fun main() {
 var count=0
 generateSequence(::readlnOrNull).forEach { line ->
 val s=line.split(" ")
 if(s.size==9 || s.size==11){
   val d=s.map{it.toDouble()}
   if (d.size==9) {
     val f=MapKit.labelFraction(d[0],d[1],d[2],d[3],d[4],d[5],d[6],d[7]) ?: -1.0
     check(kotlin.math.abs(f-d[8]) < 1e-9)
   } else {
     fun box(i:Int)=MapKit.LabelBox(d[i],d[i+1],d[i+2],d[i+3],d[i+4])
     check(box(0).overlaps(box(5)) == (d[10] == 1.0))
   }
   count++
   return@forEach
 }
 if(s.size==7){
   val d=s.map{it.toDouble()}
   val f=MapKit.projectFraction(d[0],d[1],d[2],d[3],d[4],d[5])
   check(kotlin.math.abs(f-d[6]) < 1e-9)
   count++
   return@forEach
 }
 val v=MapKit.tileAt(s[0].toDouble(),s[1].toDouble(),s[2].toInt())
 check(v==Pair(s[3].toInt(),s[4].toInt()))
 count++
 }
 check(runCatching {MapKit.projectFraction(91.0,0.0,0.0,0.0,0.0,0.0)}.isFailure)
 check(runCatching {MapKit.tileAt(91.0,0.0,2)}.isFailure)
 println(count)
}
END
kotlinc mobile/MapKit.kt "$out/Test.kt" -include-runtime -d "$out/map-check.jar"
cd ..
node scripts/map-conformance.mjs --mobile
dest=artifacts/map-kit-mobile
mkdir -p "$dest/ios-arm64" "$dest/android-arm64-v8a"
cp map-kit/rust/target/aarch64-apple-ios/release/libforgesworn_map.a map-kit/mobile/map.h map-kit/mobile/module.modulemap map-kit/mobile/MapKit.swift "$dest/ios-arm64/"
cp map-kit/rust/target/aarch64-linux-android/release/libforgesworn_map.so map-kit/mobile/MapKit.kt "$dest/android-arm64-v8a/"
cp map-kit/LICENSE map-kit/README.md map-kit/vectors.json "$dest/"
COPYFILE_DISABLE=1 tar -C artifacts -czf artifacts/map-kit-mobile-$(node -p "require('./map-kit/package.json').version").tar.gz map-kit-mobile
