// Plain Swift test of Glyphs.swift: glyph choice for every manoeuvre type,
// leg distances, the announcement policy and haptic moments.
import Foundation

func check(_ ok: Bool, _ what: String) {
    if !ok { print("FAIL: " + what); exit(1) }
}

let none: Set<Int> = [0, 25, 30, 31, 32, 33, 34, 35, 36]
for type in 0...38 {
    let g = glyphFor(type)
    if none.contains(type) { check(g == nil, "type \(type) draws nothing") } else { check(g != nil && glyphPaths[g!.shape] != nil, "type \(type) has a glyph") }
}
check(glyphFor(nil) == nil, "an absent type draws nothing")
check(missedWay(0, 0) == nil, "a route that reaches both ends misses nothing")
check(missedWay(0, 120.2) == "Ends about 120 m from the destination", "a road that ends short")
check(missedWay(1234, 40) == "Starts about 1.2 km from your start and ends about 40 m from the destination", "both ends")
check(glyphFor(10) == Glyph(shape: "right", mirror: false, count: nil), "right")
check(glyphFor(15) == Glyph(shape: "right", mirror: true, count: nil), "left is the right glyph mirrored")
check(glyphFor(7)?.shape == "straight", "becomes shows straight")
check(glyphFor(26, roundaboutExit: 2) == Glyph(shape: "circle", mirror: false, count: 2), "a roundabout shows its exit")
check(glyphFor(27, roundaboutExit: 2)?.count == nil, "an exit shows no count")
check(glyphFor(25) == nil, "merge with no side draws nothing")

// The core's cumulative distances for bayDrives route 0.
let between = legs([0, 269.6, 1036.2, 1717.6, 2325.8, 2434.4]).map { $0.map(distance) }
check(between == ["270 m", "770 m", "680 m", "610 m", "110 m", nil], "leg distances: \(between)")

var heard: [String] = []
let announcer = Announcer { heard.append($0) }
announcer.prompt("Turn right.", voiceOn: false)
announcer.prompt("Turn left.", voiceOn: true)
check(heard == ["Turn right."], "announcements: \(heard)")

check(buzzFor(prompt: "now", deviation: false, arrived: false) == .now, "now buzzes")
check(buzzFor(prompt: nil, deviation: true, arrived: false) == .deviation, "deviation buzzes")
check(buzzFor(prompt: nil, deviation: false, arrived: true) == .arrived, "arrival buzzes")
check(buzzFor(prompt: "approach", deviation: false, arrived: false) == nil, "other prompts do not")
check(nearWords([]) == "", "no names, no words")
check(nearWords(["Butetown", "Atlantic Wharf", "Grangetown"]) == "Near Butetown and Atlantic Wharf", "the two nearest names")
// Lanes: the way to follow last and at full weight, left arrows mirrored, as web/glyphs.js.
check(laneMarks(Lane(directions: ["straight", "left"], active: true, selected: "left")) == [LaneMark(shape: "straight", mirror: false, thin: true), LaneMark(shape: "right", mirror: true, thin: false)], "the way to follow is drawn last")
check(laneMarks(Lane(directions: [], active: false, selected: nil)) == [LaneMark(shape: "none", mirror: false, thin: false)], "an unmarked lane is a dash")
check(laneMarks(Lane(directions: ["slight left", "uturn"], active: false, selected: nil)).map(\.shape) == ["slight right", "uturn"], "no thin arrows without a choice")
check([Lane(directions: [], active: true, selected: "left"), Lane(directions: [], active: false, selected: "left"), Lane(directions: [], active: false, selected: nil)].map(laneKind) == ["preferred", "possible", "other"], "lane kinds")
for d in ["sharp left", "left", "slight left", "straight", "slight right", "right", "sharp right", "uturn"] {
    check(laneArrows[d.replacingOccurrences(of: "left", with: "right")] != nil, "an arrow for \(d)")
}

// MARK: Trips with stops (the same rules as web/stops.js, over the core's bayStops figures)
check(missedWay(66, 42, from: "stop 1", to: "stop 2") == "Starts about 70 m from stop 1 and ends about 40 m from stop 2", "a leg between stops names its stops")
check(["No stay", "5 min", "20 min", "1 h", "1 h 30 min", "2 h"] == [0, 5, 20, 60, 90, 120].map(stayLabel), "stay labels")
check(stayOptions.count == 11 && stayOptions.first == 0 && stayOptions.last == 120, "eleven stays on offer")
let castle = Place(name: "Cardiff Castle", lat: 51.4821, lon: -3.1811)
let bay = Place(name: "Senedd", lat: 51.4637, lon: -3.1636)
let here = Place(name: "Your location at 12:00", lat: 51.4821, lon: -3.1811, at: Date())
check(canReverse(from: castle, to: bay), "a searched start and a destination can be reversed")
check(!canReverse(from: here, to: bay), "a location start is never reversed into a destination")
check(!canReverse(from: castle, to: nil) && !canReverse(from: nil, to: bay), "both ends must be chosen")
let a = Place(name: "A", lat: 51.1, lon: -3.1), b = Place(name: "B", lat: 51.2, lon: -3.2)
let s1 = Place(name: "S1", lat: 51.3, lon: -3.3), s2 = Place(name: "S2", lat: 51.4, lon: -3.4)
let flipped = reverseTrip(from: a, to: b, stops: [Stop(place: s1, stay: 20), Stop(place: s2, stay: 0)])
check(flipped.from?.name == "B" && flipped.to?.name == "A", "start and destination swap")
check(flipped.stops.map { $0.place?.name ?? "" } == ["S2", "S1"] && flipped.stops.map(\.stay) == [0, 20], "stops reverse and each keeps its stay")
let moved = moveStop([Stop(place: s1, stay: 20), Stop(place: s2, stay: 0)], 1, by: -1)
check(moved.map { $0.place?.name ?? "" } == ["S2", "S1"] && moved.map(\.stay) == [0, 20], "moving a stop earlier takes its stay with it")
check(moveStop(moved, 0, by: -1).map(\.stay) == [0, 20] && moveStop(moved, 1, by: 1).map(\.stay) == [0, 20], "the ends do not move")
check(stopProblem(from: a, [Stop(place: s1, stay: 0), Stop(place: nil, stay: 0)])?.index == 1, "an empty stop is named")
check(stopProblem(from: a, [Stop(place: nil, stay: 0)])?.text == "Choose stop 1 from the list, or remove it.", "empty stop wording")
check(stopProblem(from: a, [Stop(place: Place(name: "again", lat: 51.1, lon: -3.1), stay: 0)])?.text == "This is the same place as the one before it. Choose another, or remove it.", "a stop on the point before it")
check(stopProblem(from: a, [Stop(place: s1, stay: 0), Stop(place: s2, stay: 0)]) == nil, "two distinct stops are fine")
check(sentCount(1, 3) == "1 of 3 requests was sent" && sentCount(2, 3) == "2 of 3 requests were sent", "request counts")
check(tripStatus(.noRoute, leg: 2, legs: 3, sent: 2, host: "h", reason: "h refused this request (400)") == "No route for leg 2 of 3: h refused this request (400). 2 of 3 requests were sent.", "no route")
check(tripStatus(.unusable, leg: 2, legs: 3, sent: 2, host: "h") == "No usable route for leg 2 of 3. One of its points is too far from a road. 2 of 3 requests were sent.", "unusable")
check(tripStatus(.cancelled, leg: 0, legs: 3, sent: 2, host: "h") == "Cancelled. 2 of 3 requests were sent; the rest were not.", "cancelled")
check(tripStatus(.lost, leg: 2, legs: 3, sent: 2, host: "dl.example") == "Leg 2 of 3 could not reach dl.example. 2 of 3 requests were sent.", "lost")
check(tripStatus(.offline, leg: 1, legs: 3, sent: 1, host: "h") == "You are offline. Finding a route needs a connection. 1 of 3 requests was sent.", "offline")
// timeLinePrefixForTrips: the core's session fields for bayStops, part by part.
check(timeLinePrefix(["stage": "firstWalk", "part": 0, "next": "Next · Drive"]) == "First walk ends about ", "part 0 first walk")
check(timeLinePrefix(["stage": "road", "part": 0, "next": "Next · Final walk"]) == "Road route ends about ", "part 0 road, a final walk to follow")
check(timeLinePrefix(["stage": "walk", "part": 0, "stop": "Stop 1 of 2", "next": "Next · Harbour Road"]) == "Arrive at stop 1 about ", "part 0 final walk ends at stop 1")
check(timeLinePrefix(["stage": "road", "part": 1, "stop": "Stop 2 of 2", "next": "Next · Cardiff Castle"]) == "Arrive at stop 2 about ", "part 1 road ends at stop 2")
check(timeLinePrefix(["stage": "road", "part": 2]) == "Arrive about ", "the last part arrives")
check(timeLinePrefix(["stage": "road"]) == "Arrive about ", "a two-point journey arrives")
check(startLabel(resume: nil, legs: 3) == "Start" && startLabel(resume: 1, legs: 3) == "Start leg 2 of 3", "start labels")
check(stoppedStatus(["part": 1, "parts": 3], atStop: false) == "Guidance stopped on leg 2 of 3. Location is off.", "stopped on a leg")
check(stoppedStatus(["part": 0, "parts": 3], atStop: true) == "Guidance stopped at stop 1 of 2. Location is off.", "stopped at a stop")
// The core's trip summary for bayStops with stays [20, 0] (re-derived on 16 Dec 2026).
let bayTrip: [String: Any] = [
    "durationMinutes": 40.0, "distanceKm": 7.018356609518742, "waiting": 20.0, "ferry": true,
    "legs": [
        ["minutes": 10.0, "km": 2.751455060442428, "stay": 20.0, "warnings": [String](), "walks": "First walk · 161 m · 2 min · Final walk · 156 m · 2 min"],
        ["minutes": 3.0, "km": 1.0908774248876745, "stay": 0.0, "warnings": [String](), "access": "Unrouted · 66 m at start · 42 m at finish. Allow extra time."],
        ["minutes": 7.0, "km": 3.17602412418864, "warnings": ["Ferry", "Tolls", "Rough surface"]],
    ],
]
let words = describeTrip(bayTrip, names: ["Senedd", "Harbour Road", "Cardiff Castle"], choices: [1, 2, 1], selected: [0, 0, 0])
check(words.time == "40 min" && words.distance == "7.0 km", "totals: \(words.time) \(words.distance)")
check(words.stays == "Includes 20 min of stays" && words.ferry == "Includes a ferry. Check its times before you go.", "stays and ferry notes")
check(words.spoken == "Trip, 40 min, 7.0 km, includes 20 min of stays", "spoken totals: \(words.spoken)")
check(words.legs.map(\.time) == ["10 min", "3 min", "7 min"], "leg times")
check(words.legs.map(\.detail) == ["2.8 km · Stay 20 min", "1.1 km", "3.2 km"], "leg details: \(words.legs.map(\.detail))")
check(words.legs.map(\.choice) == ["Directions", "Route 1 of 2 · Change", "Directions"], "choice lines")
check(words.legs[0].label == "Leg 1 of 3, to stop 1, Senedd. 10 min, 2.8 km. Stay 20 min. First walk · 161 m · 2 min · Final walk · 156 m · 2 min. Directions.", "leg 1 label: \(words.legs[0].label)")
check(words.legs[1].label == "Leg 2 of 3, to stop 2, Harbour Road. 3 min, 1.1 km. Unrouted · 66 m at start · 42 m at finish. Allow extra time. Route 1 of 2. Change.", "leg 2 label: \(words.legs[1].label)")
check(words.legs[2].label == "Leg 3 of 3, to the destination, Cardiff Castle. 7 min, 3.2 km. Ferry, Tolls, Rough surface. Directions.", "leg 3 label: \(words.legs[2].label)")
// Choosing the second option for leg 2 (1.2 km): the row and the totals follow.
var chosen = bayTrip
var rows = chosen["legs"] as! [[String: Any]]
rows[1]["km"] = 1.19
chosen["legs"] = rows
chosen["distanceKm"] = 7.1
let after = describeTrip(chosen, names: ["Senedd", "Harbour Road", "Cardiff Castle"], choices: [1, 2, 1], selected: [0, 1, 0])
check(after.distance == "7.1 km" && after.legs[1].detail == "1.2 km" && after.legs[1].choice == "Route 2 of 2 · Change" && after.time == "40 min", "a changed option updates the row and the totals")
let chip = describeTrip(bayTrip, names: ["a", "b", "c"], choices: [1, 1, 1], selected: [0, 0, 0], traffic: [nil, "1 report nearby", nil])
check(chip.legs[1].chips == ["1 report nearby"] && chip.legs[1].time == words.legs[1].time && chip.time == words.time, "a traffic chip is added last and changes no figure")
check(chip.legs.map(\.traffic) == [false, true, false] && words.legs.allSatisfy { !$0.traffic }, "only the leg with a traffic chip says its last chip is traffic")
check(chip.legs[1].label.hasSuffix("1 report nearby. Directions."), "the traffic chip is spoken in the leg's name")

// ---------- The service's rules (ServiceRules.swift), with example.org values and no network ----------
let fixtureKey = "fixture-key-do-not-use-00000000000000000000"
check(fixtureKey.count == 43 && ServiceRules.isKey(fixtureKey), "the fixture key is 43 base64url characters")
check(!ServiceRules.isKey(String(fixtureKey.dropLast())), "a 42-character key is refused")
check(!ServiceRules.isKey(fixtureKey + "="), "a key with padding is refused")
check(!ServiceRules.isKey(String(fixtureKey.dropLast()) + "+"), "a key outside base64url is refused")
check(ServiceRules.ending(fixtureKey) == "Ending 0000", "the key is shown by its last four")
check(ServiceRules.consentKey("nav.example.org", "route") == "nav.example.org|route", "a consent is keyed by host and kind")
check(ServiceRules.consentKey("nav.example.org", "postcode", "CF") == "nav.example.org|postcode:CF", "a postcode consent adds its area")
check(ServiceRules.consentKey("nav.example.org", "route") != ServiceRules.consentKey("other.example.org", "route"), "another host is asked again")

func normalised(_ typed: String, loopback: Bool = false) -> String {
    do { return try ServiceRules.normalise(typed, loopback: loopback).absoluteString } catch { return (error as? ServiceFailure)?.message ?? "?" }
}
let httpsOnly = "This app connects only over HTTPS. Use an address that starts with https://."
let notAnAddress = "Enter the address as setup shows it, such as https://nav.example.org/rendezvous/."
check(normalised("nav.example.org/rendezvous") == "https://nav.example.org/rendezvous/", "a bare name gets https and the final slash")
check(normalised("https://nav.example.org") == "https://nav.example.org/rendezvous/", "no path gets the usual one")
check(normalised("https://Nav.Example.org:8443/a/b") == "https://nav.example.org:8443/a/b/", "host lower-cased, port kept")
check(normalised("https://nav.example.org:443/rendezvous/") == "https://nav.example.org/rendezvous/", "the scheme's own port is dropped")
check(normalised("https://nav.example.org/rendezvous/?a=1") == notAnAddress, "a query is refused")
check(normalised("https://nav.example.org/rendezvous/#x") == notAnAddress, "a fragment is refused")
check(normalised("https://user:pw@nav.example.org/rendezvous/") == notAnAddress, "credentials are refused")
check(normalised("ftp://nav.example.org/") == notAnAddress, "another scheme is refused")
check(normalised("https://nav.example.org/../x/") == notAnAddress, "dot segments are refused")
check(normalised("has space.example.org") == notAnAddress, "spaces are refused")
check(normalised("") == notAnAddress, "nothing is refused")
check(normalised("http://nav.example.org/rendezvous/") == httpsOnly, "plain http is refused")
check(normalised("http://127.0.0.1/rendezvous/") == httpsOnly, "plain http to loopback is refused outside the check build")
check(normalised("http://127.0.0.1:8080/rendezvous/", loopback: true) == "http://127.0.0.1:8080/rendezvous/", "the check build accepts loopback http")
check(normalised("http://localhost:9/rendezvous/", loopback: true) == "http://localhost:9/rendezvous/", "and localhost")
check(normalised("http://nav.example.org/rendezvous/", loopback: true) == httpsOnly, "another host's http is refused even in the check build")

let host = "nav.example.org"
let serviceWords: [(ServiceKind, String)] = [
    (.unreachable, "nav.example.org cannot be reached. Check your connection, and that the service is running."),
    (.timeout, "nav.example.org did not answer in time. Try again in a minute."),
    (.key, "nav.example.org did not accept this key. If the key was changed, open the new pairing link."),
    (.redirect, "nav.example.org answered with a redirect. This app does not follow redirects, so nothing was sent on."),
    (.notService, "nav.example.org answered, but not as a navigation service does. Check the address."),
    (.incompatible, "nav.example.org runs a version of the service this app cannot use. Whoever runs it can update it."),
    (.busy, "nav.example.org is busy. Try again in a minute."),
    (.certificate, "The certificate of nav.example.org is not trusted, so nothing was sent. The service needs a certificate from a public authority, such as Let's Encrypt."),
    (.keyShape, "This key is not complete. Paste it again, or open the pairing link."),
    (.link, "This pairing link is not complete. Ask whoever runs the service for a new one."),
]
for (kind, text) in serviceWords { check(ServiceRules.text(kind, host: host) == text, "the words for \(kind)") }
check(ServiceRules.text(.redirectOther, host: host, target: "localhost:9") == "nav.example.org tried to send this request on to localhost:9. This app does not follow redirects, so nothing was sent there.", "a redirect to another host names it")
check(ServiceRules.text(.notFound, address: "https://nav.example.org/x/") == "No service answers at https://nav.example.org/x/. Check the address, including the part after the name, such as /rendezvous/.", "no service at the address")
check(ServiceRules.text(.server, host: host, status: 503) == "nav.example.org had a problem (503). Try again later.", "a 5xx names its status")
let statuses: [(Int, Bool, ServiceKind)] = [(401, false, .key), (403, true, .key), (404, true, .notFound), (404, false, .refused), (429, false, .busy), (500, false, .server), (503, true, .server), (400, false, .refused)]
for (status, info, kind) in statuses { check(ServiceRules.statusKind(status, info: info) == kind, "status \(status) is \(kind)") }
for kind in [ServiceKind.unreachable, .timeout, .key, .redirect, .redirectOther, .notFound, .notService, .incompatible, .busy, .server, .refused, .certificate, .https, .address, .keyShape, .link] {
    check(!ServiceRules.text(kind, host: host, status: 400).contains("Service unavailable ("), "no error says \"Service unavailable (\"")
}
check(ServiceRules.text(.refused, host: host, status: 400) == "nav.example.org refused this request (400).", "a router's own refusal")

func info(_ json: String) -> Result<ServiceInfo, ServiceFailure> {
    do { return .success(try ServiceRules.readInfo(Data(json.utf8), host: host)) } catch { return .failure(error as! ServiceFailure) }
}
let full = #"{"api":1,"name":"  Home <b>x</b>\n","software":{"version":"1.0.0"},"graph":{"date":"2026-12-12"},"features":{"routes":true,"postcodes":{"date":"2026-12-16"},"fullLists":{"date":"2026-12-12"},"trafficWales":{"updated":"2026-12-16T13:55:00.000Z"},"trafficScotland":{"updated":"2026-12-16T13:00:00.000Z"}},"credits":["© OpenStreetMap contributors"],"extra":1}"#
if case let .success(read) = info(full) {
    check(read.name == "Home b x /b", "a name is plain text: \(read.name)")
    check(read.postcodes == "2026-12-16" && read.fullLists != nil && read.trafficWales != nil && read.trafficScotland != nil, "every feature is read")
    check(read.credits == ["© OpenStreetMap contributors"] && read.version == "1.0.0", "credits and version are read")
    let rows = ServiceRules.featureRows(read, now: 1_797_440_000_000)
    check(rows.count == 5 && rows[1].detail == "GeoNames, 16 Dec 2026" && rows[2].detail == "12 Dec 2026" && rows[0].detail == "Map data from 12 Dec 2026", "the dated rows")
    check(rows[3].detail.hasPrefix("Not updated since ") && rows[3].offered, "a stale Welsh file says so in words")
} else { check(false, "the full information file reads") }
if case let .success(read) = info(#"{"api":1,"features":{"routes":true,"trafficWales":{"updated":"2026-12-16T13:55:00Z"}}}"#) {
    let rows = ServiceRules.featureRows(read, now: 1_797_440_000_000)
    check(rows.filter { !$0.offered }.count == 3 && rows.filter { $0.detail == "Not offered by this service" }.count == 3, "a partial service has three rows not offered, in words")
    check(!read.offers("postcodes") && read.offers("trafficWales") && read.offers("routes"), "offers follows the file")
} else { check(false, "the partial information file reads") }
func failed(_ json: String) -> ServiceKind? { if case let .failure(f) = info(json) { return f.kind } else { return nil } }
check(failed("not json") == .notService, "bad JSON is not a service")
check(failed(#"{"features":{"routes":true}}"#) == .notService, "no api is not a service")
check(failed(#"{"api":2,"features":{"routes":true}}"#) == .incompatible, "api 2 is incompatible")
check(failed(#"{"api":true,"features":{"routes":true}}"#) == .incompatible, "api true is not 1")
check(failed(#"{"api":1,"features":{}}"#) == .notService, "no routes is not a service")
print("iOS UI helpers passed: glyphs 0 to 38, leg distances, announcements, haptics, lanes, the service rules (key, address, consent key, errors, information file, features), trips with stops (reverse, move, problems, counts, statuses, time lines, totals, leg words)")
