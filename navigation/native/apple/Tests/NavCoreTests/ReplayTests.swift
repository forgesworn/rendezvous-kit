import XCTest
@testable import NavCore

/// Replays the vectors through ``NavCore`` and compares every output byte for
/// byte with the C harness's on this platform (navigation/native/build/native.tsv),
/// which in turn agrees with the WebAssembly core.
/// Binary arguments travel as lower-case hex.
private func hex(_ text: Substring) -> Data {
    let digits = Array(text.utf8)
    return Data(stride(from: 0, to: digits.count, by: 2).map { UInt8(String(decoding: digits[$0 ..< $0 + 2], as: UTF8.self), radix: 16)! })
}

final class ReplayTests: XCTestCase {
    func testEveryCallMatchesTheCHarness() throws {
        // This platform's C outputs: NAV_NATIVE_TSV on a simulator, else the host's.
        let path = ProcessInfo.processInfo.environment["NAV_NATIVE_TSV"].map(URL.init(fileURLWithPath:))
            ?? URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../build/native.tsv").standardized
        guard let text = try? String(contentsOf: path, encoding: .utf8) else {
            return XCTFail("Run node navigation/scripts/native.mjs first, which writes \(path.lastPathComponent)")
        }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).dropLast()
        var open: [String: NavCore.Owned] = [:]
        var checked = 0, failures = 0
        func expect(_ line: Int, _ got: String, _ want: Substring) {
            checked += 1
            // Bytes, not Swift's String equality, which treats canonically equivalent text as equal.
            if !got.utf8.elementsEqual(want.utf8) {
                failures += 1
                if failures <= 5 { XCTFail("line \(line) differs\n  got:  \(got.prefix(160))\n  want: \(want.prefix(160))") }
            }
        }
        func made(_ line: Int, _ name: Substring, _ want: Substring, _ make: () throws -> NavCore.Owned) {
            do {
                open[String(name)] = try make()
                expect(line, "ok", want)
            } catch NavError.refused(let json) {
                expect(line, json, want)
            } catch {
                XCTFail("line \(line): \(error)")
            }
        }
        func plan(_ name: Substring) -> NavCore.Plan { open[String(name)] as! NavCore.Plan }
        func guide(_ name: Substring) -> NavCore.Guide { open[String(name)] as! NavCore.Guide }
        func trip(_ name: Substring) -> NavCore.Trip { open[String(name)] as! NavCore.Trip }
        for (i, row) in lines.enumerated() {
            let f = row.split(separator: "\t", omittingEmptySubsequences: false)
            let line = i + 1
            let n = { (k: Int) in Double(f[k])! }
            switch f[0] {
            case "route_request": expect(line, NavCore.routeRequest(String(f[1])), f[2])
            case "plan_new": made(line, f[1], f[4]) { try NavCore.plan(request: String(f[2]), response: String(f[3])) }
            case "plan_summary": expect(line, try plan(f[1]).summary(), f[2])
            case "plan_traffic": expect(line, try plan(f[1]).traffic(String(f[2]), now: n(3), code: UInt32(f[4])!), f[5])
            case "plan_journey": expect(line, try plan(f[1]).journey(UInt32(f[2])!, name: String(f[3])), f[4])
            case "plan_walk_request": expect(line, try plan(f[1]).walkRequest(UInt32(f[2])!, code: UInt32(f[3])!), f[4])
            case "plan_walk": expect(line, try plan(f[1]).walk(UInt32(f[2])!, code: UInt32(f[3])!, response: String(f[4])), f[5])
            case "trip_new": made(line, f[1], f[2]) { try NavCore.trip() }
            case "trip_set": expect(line, try trip(f[1]).set(UInt32(f[2])!, plan: plan(f[3]), index: UInt32(f[4])!), f[5])
            case "trip_summary": expect(line, try trip(f[1]).summary(stays: String(f[2])), f[3])
            case "trip_record": expect(line, try trip(f[1]).record(names: String(f[2]), stays: String(f[3]), index: UInt32(f[4])!), f[5])
            case "trip_saved_summary": expect(line, NavCore.savedTripSummary(record: String(f[1])), f[2])
            case "guide_new": made(line, f[1], f[3]) { try NavCore.guide(journey: String(f[2])) }
            case "guide_open": made(line, f[1], f[4]) { try NavCore.guide(journey: String(f[2]), code: UInt32(f[3])!) }
            case "guide_open_part": made(line, f[1], f[5]) { try NavCore.guide(record: String(f[2]), part: UInt32(f[3])!, code: UInt32(f[4])!) }
            case "guide_info": expect(line, try guide(f[1]).info(), f[2])
            case "guide_reroute": expect(line, try guide(f[1]).reroute(lat: n(2), lon: n(3)), f[4])
            case "guide_replace": expect(line, try guide(f[1]).replace(request: String(f[2]), response: String(f[3])), f[4])
            case "guide_fix": expect(line, try guide(f[1]).fix(lat: n(2), lon: n(3), accuracy: n(4), time: n(5)), f[6])
            case "guide_reset": try guide(f[1]).reset()
            case "towns_new": made(line, f[1], f[3]) { try NavCore.towns(rows: String(f[2])) }
            case "towns_search": expect(line, try (open[String(f[1])] as! NavCore.Towns).search(String(f[2])), f[3])
            case "directory_new":
                made(line, f[1], f[6]) { try NavCore.directory(towns: Data(f[2].utf8), landmarks: Data(f[3].utf8), streets: hex(f[4]), complete: f[5] == "1") }
            case "directory_search": expect(line, try (open[String(f[1])] as! NavCore.Directory).search(String(f[2])), f[3])
            case "plan_free", "trip_free", "guide_free", "towns_free", "directory_free": open.removeValue(forKey: String(f[1]))!.close()
            case "postcode_area": expect(line, NavCore.postcodeArea(String(f[1])), f[2])
            case "map_corridor": expect(line, NavCore.mapCorridor(String(f[1])), f[2])
            case "map_follow": expect(line, NavCore.mapFollow(String(f[1])), f[2])
            case "pairing": expect(line, NavCore.pairing(String(f[2]), loopback: f[1] == "1"), f[3])
            case "postcode_match": expect(line, NavCore.postcodeMatch(pack: String(f[1]), query: String(f[2])), f[3])
            default: return XCTFail("line \(line): unknown operation \(f[0])")
            }
        }
        XCTAssertTrue(open.isEmpty, "Handles left open: \(open.keys)")
        // A released handle refuses further use instead of reaching freed memory.
        let released = try NavCore.towns(rows: #"[["Cardiff","GB",51.48,-3.18]]"#)
        released.close()
        XCTAssertThrowsError(try released.search("Cardiff")) { XCTAssertEqual($0 as? NavError, .released) }
        released.close()
        print("Swift: \(checked - failures) of \(checked) outputs match the C harness byte for byte over \(lines.count) calls, from \(path.deletingLastPathComponent().lastPathComponent)/\(path.lastPathComponent)")
        XCTAssertEqual(failures, 0)
    }
}
