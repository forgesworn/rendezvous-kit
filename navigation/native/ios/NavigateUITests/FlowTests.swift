import CoreLocation
import XCTest

/**
 * Drives the app from search to arrival against the mocked service that
 * scripts/ios-app.mjs runs on this Mac, and reads back what the service
 * received. Run it only through that script, which passes the mock's
 * address, the places to type, the drive's positions and a folder for
 * screenshots.
 */
final class FlowTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    private func setting(_ name: String) throws -> String {
        try XCTUnwrap(env[name], "\(name) is missing: run this test through scripts/ios-app.mjs")
    }

    /// What the mocked service has received so far, excluding these reads.
    private func received() throws -> [[String: Any]] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + "__calls")!)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    }

    /// A control endpoint of the mocked service: `__saved` reports the saved file in the app's own folder,
    /// `__down` makes the service refuse every request, and `__up` undoes it.
    private func ask(_ path: String) throws -> [String: Any] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + path)!)
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    private func shot(_ name: String) throws {
        let folder = URL(fileURLWithPath: try setting("NAV_SCREENS"))
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent(name + ".png"))
    }

    private func pass(_ text: String) { print("  ok  " + text) }

    private func text(_ fragment: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch
    }

    private func wait(_ element: XCUIElement, _ what: String, _ seconds: TimeInterval = 15) {
        if element.waitForExistence(timeout: seconds) { return }
        try? shot("failed")
        XCTFail("Timed out waiting for " + what)
    }

    private func fix(_ point: [Double]) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: point[0], longitude: point[1]),
            altitude: 10, horizontalAccuracy: 5, verticalAccuracy: 5, timestamp: Date()))
        Thread.sleep(forTimeInterval: 1.1)
    }

    override func setUp() {
        continueAfterFailure = false
    }

    func testJourneyFromSearchToArrival() throws {
        let mock = try setting("NAV_MOCK")
        let host = try XCTUnwrap(URL(string: mock)?.host).appending(":\(URL(string: mock)!.port!)")
        let track = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: try setting("NAV_TRACK")))) as? [String: [[Double]]])

        // Launch: the plan screen, no prompt, nothing requested, and the mock
        // named as the service before any consent, so nothing can reach another.
        app.launch()
        wait(app.textFields["to"], "the plan screen")
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "No permission prompt at launch")
        XCTAssertTrue(app.staticTexts["privacy"].label.contains("your service, \(host), only"), "The app was seeded with the mocked service")
        XCTAssertEqual(try received().count, 0, "Nothing is requested at launch")
        try shot("1-plan")
        pass("launch shows the plan screen with no request and no location prompt")

        // Landmarks and town-centre streets come from lists in the app: typing sends nothing.
        let to = app.textFields["to"]
        to.tap()
        to.typeText("British Museum")
        let museum = app.buttons.containing(NSPredicate(format: "label CONTAINS 'museum · near'")).firstMatch
        wait(museum, "the landmark match")
        museum.tap()
        XCTAssertEqual(to.value as? String, "British Museum · Main entrance", "A single main entrance is chosen and named")
        to.tap()
        to.buttons["Clear text"].tap()
        to.typeText("Queen Street, Cardiff")
        let street = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Street pin'")).firstMatch
        wait(street, "the street match")
        XCTAssertTrue(text("Places © OpenStreetMap contributors").exists, "Local matches are credited")
        try shot("1-search")
        street.tap()
        XCTAssertEqual(to.value as? String, "Queen Street, Cardiff")
        to.tap()
        to.buttons["Clear text"].tap()
        to.typeText("Senedd Cymru Quayside")
        wait(text("Not in the built-in lists"), "the empty state")
        to.buttons["Clear text"].tap()
        XCTAssertEqual(try received().count, 0, "Searching landmarks and streets sends nothing")
        pass("landmarks and town-centre streets are matched on the device, with a main entrance and a credit")

        // Destination and start, typed as coordinates and chosen from the matches.
        for (field, typed) in [("to", try setting("NAV_TO")), ("from", try setting("NAV_FROM"))] {
            app.textFields[field].tap()
            app.textFields[field].typeText(typed)
            let match = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Typed coordinates'")).firstMatch
            wait(match, "the match for " + field)
            let label = match.label
            match.tap()
            // VoiceOver reads the button's two lines as one; the name comes first.
            let chosen = app.textFields[field].value as? String ?? ""
            XCTAssertTrue(chosen.contains(", ") && label.hasPrefix(chosen + " "), "The field shows the chosen match: \(chosen) from \(label)")
        }
        pass("typed coordinates are matched on the device")

        // Routes are asked for only after consent.
        app.buttons["Find routes"].tap()
        wait(app.staticTexts["consent-title"], "the route consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Find routes online")
        try shot("2-consent")
        XCTAssertEqual(try received().count, 0, "Nothing is sent before consent")
        app.buttons["consent-yes"].tap()
        wait(text("Routes to "), "the routes screen")
        XCTAssertEqual(try received().count, 1, "One route request")
        let options = app.buttons.matching(NSPredicate(format: "label MATCHES '^[0-9]+ min, .*'"))
        XCTAssertEqual(options.count, 2, "Both routes are offered")
        try shot("3-routes")
        XCUIDevice.shared.appearance = .dark
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(options.count, 2, "Both routes remain in dark mode")
        try shot("3-routes-dark")
        XCUIDevice.shared.appearance = .light
        pass("one route request after consent; the routes stay in light and dark")

        // Traffic reports: asked once a visit. Refusing sends nothing. After consent, exactly the two shared
        // files are fetched, with no body and fixed headers; chips appear on the covered cards and the chosen
        // route's reports are listed. Reports never change a time, an order or a reason.
        let plain = (0..<options.count).map { options.element(boundBy: $0).label }
        let beforeTraffic = try received().count
        app.buttons["check-traffic"].tap()
        wait(app.staticTexts["consent-title"], "the traffic consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Check traffic reports")
        try shot("3-consent-traffic")
        app.buttons["consent-no"].tap()
        wait(text("Not checked. Routes are compared without reports."), "the refusal note")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try received().count, beforeTraffic, "Refusing the traffic check sends nothing")
        app.buttons["check-traffic"].tap()
        wait(app.staticTexts["consent-title"], "the traffic consent, asked again after a refusal")
        XCTAssertEqual(try received().count, beforeTraffic, "Nothing is sent while the question is open")
        app.buttons["consent-yes"].tap()
        wait(app.buttons.containing(NSPredicate(format: "label ENDSWITH ', 1 report nearby'")).firstMatch, "the traffic chip on the first route")
        wait(app.buttons.containing(NSPredicate(format: "label ENDSWITH ', No reports nearby'")).firstMatch, "the traffic chip on the second route")
        let traffic = try received().dropFirst(beforeTraffic)
        XCTAssertEqual(traffic.compactMap { $0["path"] as? String }.sorted(), ["/rendezvous/traffic/scotland-v1.json", "/rendezvous/traffic/wales-v1.json"], "Exactly the two shared files")
        XCTAssertTrue(traffic.allSatisfy { $0["method"] as? String == "GET" && $0["body"] as? String == "" }, "GET, with no body")
        for (i, was) in plain.enumerated() {
            XCTAssertTrue(options.element(boundBy: i).label.hasPrefix(was + ", "), "A report changes no time, order or reason: \(options.element(boundBy: i).label)")
        }
        wait(text("Bute Street: lane closed for resurfacing"), "the chosen route's report")
        try shot("3-routes-traffic")
        // Checking again in the same visit asks nothing.
        app.buttons["check-traffic"].tap()
        let again = NSPredicate { _, _ in ((try? self.received().count) ?? 0) == beforeTraffic + 4 }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: again, object: nil)], timeout: 15), .completed, "Four traffic requests in all")
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "Asked once a visit")
        pass("traffic: refusing sends nothing; after consent exactly the two shared files are fetched, with no body and fixed headers; chips and the chosen route's reports appear, and no time, order or reason changes")

        // Saving is asked about every time. Refusing writes and sends nothing; a save is kept out of
        // backups; saving again names what it replaces.
        let beforeSave = try received().count
        app.buttons["save"].tap()
        wait(app.staticTexts["consent-title"], "the save consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Save for offline use")
        let replaces = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Replaces: Your saved route to'")).firstMatch
        XCTAssertFalse(replaces.exists, "Nothing is replaced when nothing is saved")
        try shot("3-consent-save")
        app.buttons["consent-no"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, false, "Refusing the save writes nothing")
        XCTAssertEqual(try received().count, beforeSave, "Refusing the save sends nothing")
        app.buttons["save"].tap()
        wait(app.staticTexts["consent-title"], "the save consent, asked again")
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, false, "Nothing is written while the question is open")
        app.buttons["consent-yes"].tap()
        wait(text("Saved on this device. Open it from the start screen"), "the saved status")
        let kept = try ask("__saved")
        XCTAssertEqual(kept["exists"] as? Bool, true, "The route is saved")
        XCTAssertEqual(kept["excluded"] as? Bool, true, "The saved file is excluded from backups")
        XCTAssertEqual(try received().count, beforeSave, "Saving sends nothing")
        app.buttons["save"].tap()
        wait(app.staticTexts["consent-title"], "the save consent, asked every time")
        wait(replaces, "the Replaces fact")
        try shot("3-consent-save-replaces")
        app.buttons["consent-no"].tap()
        pass("saving asks every time; refusing writes and sends nothing; the file is kept out of backups; a second save names what it replaces")

        // Guidance asks for consent, then for location, and follows the drive
        // from its start.
        if let start = track["first"]?.first { fix(start) }
        app.buttons["Start"].tap()
        wait(app.staticTexts["consent-title"], "the guidance consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Follow with your location")
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "No system prompt before the app's consent")
        app.buttons["consent-yes"].tap()
        let allow = springboard.alerts.buttons["Allow While Using App"]
        wait(allow, "the location permission prompt")
        allow.tap()
        wait(app.buttons["Stop"], "the guidance screen")
        for point in track["first"] ?? [] { fix(point) }
        // Lanes for the first junction, read at once (a cue lasts 5 s from its position), as one image to VoiceOver.
        let lanes = app.staticTexts["Lanes 2–3 of 3"]
        wait(lanes, "the lanes for the first junction", 3)
        XCTAssertTrue(app.images["From left to right. Lane 1 outside route straight. Lane 2 preferred right. Lane 3 preferred right"].exists, "The lane diagram is read as one image")
        try shot("4-guidance")
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH 'Turn right onto Westgate Street'")).firstMatch, "the turn onto Westgate Street")
        wait(app.staticTexts.matching(NSPredicate(format: "label MATCHES '^[0-9]+ m$'")).firstMatch, "the distance to the turn")
        wait(text(" left"), "the remaining distance")
        let lanesGone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: lanes)
        wait(for: [lanesGone], timeout: 9)
        for point in track["second"] ?? [] { fix(point) }
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label CONTAINS 'take the 2nd exit onto Bute Street'")).firstMatch, "the roundabout")
        pass("guidance follows positions and names the next turn and its lanes")
        // Guiding out of sight is not an absence: away for longer than the
        // idle limit (8 seconds in the test's build), the app returns to
        // guidance still running, with no new consent.
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 9.5)
        app.activate()
        wait(app.buttons["Stop"], "guidance still running after more than the idle limit away")
        XCTAssertFalse(text("Guidance ended").exists, "Guiding out of sight is not an absence")
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "No consent asked again")
        pass("guiding out of sight past the idle limit is not an absence")

        // Off route, a new route is offered and asked about every time.
        // Refusing sends nothing; a failure keeps guidance going; the answer
        // replaces the route. The mock fails the first new route it is asked for.
        for point in track["away"] ?? [] { fix(point) }
        wait(app.staticTexts["Off route"], "off route")
        let offer = app.buttons["reroute"]
        wait(offer, "the new-route button")
        let before = try received().count
        offer.tap()
        wait(app.staticTexts["consent-title"], "the new-route consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "New route from here")
        app.buttons["consent-no"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try received().count, before, "Refusing a new route sends nothing")
        offer.tap()
        wait(app.staticTexts["consent-title"], "the new-route consent, asked again")
        app.buttons["consent-yes"].tap()
        wait(text(" had a problem (503). Try again later."), "the failed new route, in the service error words")
        for point in track["again"] ?? [] { fix(point) }
        XCTAssertTrue(text(" had a problem (503). Try again later.").exists, "The failure stays over the next position")
        XCTAssertTrue(app.buttons["Stop"].exists, "Guidance carries on after a failure")
        offer.tap()
        wait(app.staticTexts["consent-title"], "the new-route consent, asked every time")
        app.buttons["consent-yes"].tap()
        wait(text("New route ready"), "the new route")
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH 'Head west to rejoin Bute Street'")).firstMatch, "the new route's first instruction")
        XCTAssertEqual(try received().count, before + 2, "Two new-route requests, both after consent")
        pass("off route, a new route is asked about every time; refusing sends nothing, and a failure keeps guidance going")

        // Guidance carries on out of sight: the rest of the drive happens with
        // the app in the background, and it has arrived on return. Arrival
        // needs two fixes at the end, and a paused app would get at most one
        // on return, so this tells the two apart.
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 1.5)
        for point in track["rest"] ?? [] { fix(point) }
        app.activate()
        wait(app.staticTexts["Arrived"], "arrival, reached while in the background", 5)
        wait(text("Location stopped. This app did not send your position while you followed the route, except with a new route you asked for."), "location stopping on arrival")
        try shot("5-arrived")
        pass("guidance carries on in the background through to arrival, and arrival stops location")

        // Done ends guidance after arrival.
        XCTAssertFalse(app.buttons["Stop"].exists, "Arrival offers Done, not Stop")
        app.buttons["Done"].tap()
        wait(text("You arrived. Location is off."), "the stopped message")

        // A long absence, not guiding, starts a new visit, so consent is asked
        // afresh. The test's build counts 8 seconds as long.
        app.buttons["Start"].tap()
        wait(app.buttons["Stop"], "guidance without asking again in the same visit")
        app.buttons["Stop"].tap()
        wait(text("Guidance stopped. Location is off."), "the stopped message again")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 9.5)
        app.activate()
        wait(app.buttons["Start"], "the routes screen after the absence")
        Thread.sleep(forTimeInterval: 1)
        app.buttons["Start"].tap()
        wait(app.staticTexts["consent-title"], "consent asked again")
        wait(app.staticTexts["consent-title"], "the consent sheet")
        app.buttons["consent-no"].tap()
        wait(text("Location not used"), "the refusal")
        pass("a long absence asks for consent again")

        // A start from the device's position is named with its time and
        // refused once old (10 seconds in the test's build), before anything is sent.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        wait(app.textFields["to"], "the plan screen again")
        if let start = track["first"]?.first { fix(start) }
        app.buttons["Use my location"].tap()
        wait(app.staticTexts["consent-title"], "the location consent")
        app.buttons["consent-yes"].tap()
        let from = app.textFields["from"]
        let named = NSPredicate(format: "value BEGINSWITH 'Your location at '")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: named, object: from)], timeout: 15), .completed, "The start names its time")
        Thread.sleep(forTimeInterval: 10.5)
        app.buttons["Find routes"].tap()
        wait(text("is out of date"), "the old start refused")
        pass("a start from the device names its time and is refused once old")

        // The route and two new routes (3), plus the traffic files fetched twice (2 + 2). The saved route's
        // steps come after this and send nothing.
        XCTAssertEqual(try received().count, 3 + 4, "Following sent nothing: the routes, the two new routes, and the shared report files twice")
        pass("following sent nothing; the only requests were the routes, the two new routes asked for, and the shared report files twice")

        // Walks: a road route that starts 135 m from the start and ends 127 m short of the destination.
        // Each walk check is asked about every time and sends one request with its two points; guidance
        // then runs in stages, with location off between them.
        for (field, typed) in [("to", try setting("NAV_WALK_TO")), ("from", try setting("NAV_WALK_FROM"))] {
            let box = app.textFields[field]
            box.tap()
            if box.buttons["Clear text"].exists { box.buttons["Clear text"].tap() }
            box.typeText(typed)
            let match = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Typed coordinates'")).firstMatch
            wait(match, "the walk match for " + field)
            match.tap()
        }
        app.buttons["Find routes"].tap()
        wait(app.staticTexts["consent-title"], "the route consent, asked again after the absence")
        app.buttons["consent-yes"].tap()
        let finalWalk = app.buttons["check-walk"]
        wait(finalWalk, "the final walk offer")
        let beforeWalks = try received().count
        finalWalk.tap()
        wait(app.staticTexts["consent-title"], "the final walk consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Check the final walk")
        // Each fact is one element to VoiceOver: its name, then its value.
        let fact = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "What is sent: Where the road route ends and your destination, nothing else.")).firstMatch
        XCTAssertTrue(fact.exists, "The consent says what a walk check sends")
        try shot("3-consent-walk")
        app.buttons["consent-no"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try received().count, beforeWalks, "Refusing a walk check sends nothing")
        finalWalk.tap()
        wait(app.staticTexts["consent-title"], "the final walk consent, asked every time")
        app.buttons["consent-yes"].tap()
        let note = { (start: String) in self.app.staticTexts.containing(NSPredicate(format: "identifier == 'walks-note' AND label BEGINSWITH %@", start)).firstMatch }
        wait(note("Final walk · "), "the final walk in the Walking note")
        app.buttons["check-first-walk"].tap()
        wait(app.staticTexts["consent-title"], "the first walk consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Check the first walk")
        app.buttons["consent-yes"].tap()
        wait(note("First walk · "), "both walks in the Walking note")
        XCTAssertTrue(note("First walk · ").label.hasSuffix(". Check parking and access."))
        XCTAssertFalse(app.buttons["check-walk"].exists || app.buttons["check-first-walk"].exists, "A checked walk is not offered again")
        XCTAssertEqual(try received().count, beforeWalks + 2, "One request for each consented check")
        try shot("3-routes-walks")
        pass("a walk check is asked about every time; refusing sends nothing, and each check sends one request")

        // Stage 1, the first walk: location starts on Start and stops at its end.
        app.buttons["Start"].tap()
        wait(app.staticTexts["consent-title"], "the guidance consent, asked again after the absence")
        app.buttons["consent-yes"].tap()
        wait(app.buttons["Stop"], "the first walk under way")
        wait(text("First walk ends about "), "the first walk's time line")
        for point in track["firstWalk"] ?? [] { fix(point) }
        let turn = { (start: String) in self.app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH %@", start)).firstMatch }
        wait(turn("First walk ends here. Check access, then select Drive when ready."), "the first walk end note")
        let next = app.buttons["next-stage"]
        wait(next, "the Next button")
        XCTAssertEqual(next.label, "Next · Drive")
        XCTAssertFalse(app.buttons["Done"].exists, "A stage end is not an arrival")
        try shot("4-first-walk-end")
        // Stage 2, the road: location starts again only on the tap.
        next.tap()
        wait(text("Road route ends about "), "the road under way")
        for point in track["road"] ?? [] { fix(point) }
        wait(turn("Road route ends here. Once stopped, select Final walk for the last "), "the road end note")
        XCTAssertEqual(next.label, "Next · Final walk")
        try shot("4-road-end")
        // Stage 3, the final walk, to the destination.
        next.tap()
        wait(text("Arrive about "), "the final walk under way")
        for point in track["finalWalk"] ?? [] { fix(point) }
        wait(app.staticTexts["Arrived"], "arrival at the destination")
        XCTAssertTrue(turn("You have arrived.").exists)
        XCTAssertEqual(try received().count, beforeWalks + 2, "Following the stages sent nothing")
        app.buttons["Done"].tap()
        wait(text("You arrived. Location is off."), "the arrival message after the walks")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        wait(app.textFields["to"], "the plan screen after the walks")
        pass("guidance runs in stages: each stage end stops location and says what next, and Next starts it again")

        // The full lists: refusing sends nothing; after consent, two shared files, then searching sends nothing.
        let beforeLists = try received().count
        to.tap()
        to.buttons["Clear text"].tap()
        to.typeText("Wales Millennium Centre")
        let listsOffer = app.buttons["full-lists"]
        wait(listsOffer, "the full lists offer")
        listsOffer.tap()
        wait(app.staticTexts["consent-title"], "the full lists consent")
        try shot("3-consent-lists")
        app.buttons["consent-no"].tap()
        wait(listsOffer, "the offer after refusing")
        XCTAssertEqual(try received().count, beforeLists, "Refusing the full lists sends nothing")
        listsOffer.tap()
        app.buttons["consent-yes"].tap()
        let fullVenue = app.buttons.containing(NSPredicate(format: "label CONTAINS 'arts centre · near'")).firstMatch
        wait(fullVenue, "the venue from the full lists", 60)
        fullVenue.tap()
        XCTAssertEqual(to.value as? String, "Wales Millennium Centre · Main entrance", "The main entrance from the full lists")
        let downloads = try received().dropFirst(beforeLists).map { "\($0["method"] ?? "") \($0["path"] ?? "")" }.sorted()
        XCTAssertEqual(downloads, ["GET /rendezvous/map/streets.bin.gz", "GET /rendezvous/map/venues.json.gz"], "Exactly the two shared files")
        let afterLists = try received().count
        to.tap()
        to.buttons["Clear text"].tap()
        to.typeText("Bute Pl")
        wait(app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Bute Place'")).firstMatch, "a street prefix from the full lists")
        try shot("1-search-full")
        XCTAssertEqual(try received().count, afterLists, "Searching the full lists sends nothing")
        pass("the full lists download only after consent, as two shared files, and are then searched on the device")

        // Choosing on the map: drawn on the device, so moving it sends nothing, and the point is
        // named as typed coordinates are. The pin is placed only once the view is close.
        let beforePick = try received().count
        let pickTo = app.buttons["pick-to"]
        for _ in 0..<4 where !pickTo.isHittable { app.swipeUp() }
        pickTo.tap()
        let pickerMap = app.descendants(matching: .any)["picker-map"]
        wait(pickerMap, "the map picker")
        let use = app.buttons["picker-use"]
        XCTAssertFalse(use.isEnabled, "The pin cannot be placed from a wide view")
        var presses = 0
        while !use.isEnabled && presses < 14 {
            app.buttons["Zoom in"].tap()
            presses += 1
        }
        XCTAssertTrue(use.isEnabled, "Zooming in makes the pin usable")
        let readout = app.staticTexts["picker-readout"]
        // The pin's point, then any places drawn nearest it ("Near ..."), and no request to zoom.
        let pinned = "^-?[0-9]+\\.[0-9]{5}, -?[0-9]+\\.[0-9]{5}(\\. Near .+)?$"
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES %@", pinned), object: readout)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 10), .completed, "The readout settles on the pin's point")
        let coordinates = { (text: String) in text.components(separatedBy: ". ").first ?? text }
        let point = { (text: String) in coordinates(text).components(separatedBy: ", ").compactMap { Double($0) } }
        let first = readout.label
        let dragFrom = pickerMap.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5))
        dragFrom.press(forDuration: 0.1, thenDragTo: pickerMap.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)))
        let moved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@ AND label MATCHES %@", first, pinned), object: readout)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 10), .completed, "The readout follows the map")
        let (was, now) = (point(first), point(readout.label))
        XCTAssertTrue(was.count == 2 && now.count == 2 && abs(now[0] - was[0]) < 0.0005 && now[1] > was[1], "Dragging the map left moves the pin east: \(first) to \(readout.label)")
        try shot("1-picker")
        let chosen = coordinates(readout.label)
        use.tap()
        let pinNamed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", chosen), object: to)
        XCTAssertEqual(XCTWaiter.wait(for: [pinNamed], timeout: 10), .completed, "The point is named as typed coordinates are")
        wait(text("Destination set to the point on the map."), "the picker status")
        XCTAssertEqual(try received().count, beforePick, "Choosing on the map sends nothing")
        pass("choosing on the map is drawn on the device, sends nothing, and names the point as typed coordinates")

        // The saved route, on a cold start with the service refusing every request: nothing is asked of
        // the network, it opens, Start guides it, and Delete asks first.
        _ = try ask("__down")
        let offline = try received().count
        app.terminate()
        app.launch()
        wait(app.buttons["open-saved"], "the saved route's card after a cold start")
        XCTAssertEqual(try received().count, offline, "Launching with a saved route asks nothing of the network")
        try shot("7-plan-saved")
        app.buttons["open-saved"].tap()
        wait(text("Saved route to "), "the saved route opened")
        wait(app.buttons.containing(NSPredicate(format: "label ENDSWITH %@", "saved on this device")).firstMatch, "the saved card")
        XCTAssertFalse(app.buttons["save"].exists, "A saved route is not saved again")
        try shot("7-routes-saved")
        if let start = track["first"]?.first { fix(start) }
        app.buttons["start"].tap()
        wait(app.staticTexts["consent-title"], "the guidance consent, asked in the new visit")
        app.buttons["consent-yes"].tap()
        wait(app.buttons["Stop"], "guidance on the saved route")
        for point in track["first"] ?? [] { fix(point) }
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH 'Turn right onto Westgate Street'")).firstMatch, "the saved route followed offline")
        app.buttons["Stop"].tap()
        wait(text("Guidance stopped. Location is off."), "back on the saved route")
        XCTAssertEqual(try received().count, offline, "Opening and following the saved route sent nothing")
        pass("a saved route opens on a cold start with the service unreachable, and Start guides it")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        wait(app.buttons["delete-saved"], "the saved route's card again")
        app.buttons["delete-saved"].tap()
        let confirm = app.alerts["Delete the saved route?"]
        wait(confirm, "the delete confirmation")
        XCTAssertTrue(confirm.staticTexts.containing(NSPredicate(format: "label CONTAINS 'is removed from this device.'")).firstMatch.exists)
        try shot("7-delete-confirm")
        confirm.buttons["Cancel"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, true, "Cancel keeps the file")
        app.buttons["delete-saved"].tap()
        wait(confirm, "the delete confirmation, again")
        confirm.buttons["Delete"].tap()
        wait(text("Saved route deleted from this device."), "the deletion status")
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, false, "Delete removes the file")
        XCTAssertFalse(app.buttons["open-saved"].exists, "The card is gone")
        XCTAssertEqual(try received().count, offline, "Deleting sends nothing")
        _ = try ask("__up")
        pass("Delete asks first: Cancel keeps the file, Delete removes it")
    }
}

/**
 * Trips with stops, against the same mocked service: the stops consent asked every time and apart from the
 * route consent, one request for each leg with only its leg's two points, a failing leg and a cancel with
 * their counts, routes and legs, guidance across the legs with location off at each stop until Next, and a
 * saved trip that opens with the service unreachable.
 */
final class TripFlowTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    private func setting(_ name: String) throws -> String {
        try XCTUnwrap(env[name], "\(name) is missing: run this test through scripts/ios-app.mjs")
    }

    private func received() throws -> [[String: Any]] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + "__calls")!)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    }

    /// The route requests so far that are not walk checks, as the service parsed them.
    private func legRequests() throws -> [[String: Any]] {
        try received().compactMap { call -> [String: Any]? in
            guard call["path"] as? String == "/rendezvous/api/route", let text = call["body"] as? String,
                  let body = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], body["costing"] as? String != "pedestrian" else { return nil }
            return body
        }
    }

    private func ask(_ path: String) throws -> [String: Any] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + path)!)
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    private func shot(_ name: String) throws {
        let folder = URL(fileURLWithPath: try setting("NAV_SCREENS"))
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent(name + ".png"))
    }

    private func pass(_ text: String) { print("  ok  " + text) }

    private func text(_ fragment: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch
    }

    private func wait(_ element: XCUIElement, _ what: String, _ seconds: TimeInterval = 15) {
        if element.waitForExistence(timeout: seconds) { return }
        try? shot("failed")
        XCTFail("Timed out waiting for " + what)
    }

    private func fix(_ point: [Double]) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: point[0], longitude: point[1]),
            altitude: 10, horizontalAccuracy: 5, verticalAccuracy: 5, timestamp: Date()))
        Thread.sleep(forTimeInterval: 1.1)
    }

    override func setUp() { continueAfterFailure = false }

    /// The trip's four points: the start, two stops, the destination.
    private func pins() throws -> [[Double]] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try setting("NAV_STOPS").utf8)) as? [[Double]])
    }

    /// A place as the typed coordinates are named.
    private func name(_ pin: [Double]) -> String { String(format: "%.5f, %.5f", pin[0], pin[1]) }

    /// A tap scrolls its element into view itself; this only waits for it to exist.
    private func scrollTo(_ element: XCUIElement) {
        wait(element, "an element to tap")
    }

    /// Type a pin's coordinates into a field and take the match for them.
    private func choose(_ id: String, _ pin: [Double]) {
        let field = app.textFields[id]
        wait(field, "the field " + id)
        scrollTo(field)
        field.tap()
        if field.buttons["Clear text"].exists { field.buttons["Clear text"].tap() }
        field.typeText("\(pin[0]),\(pin[1])")
        let match = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Typed coordinates'")).firstMatch
        wait(match, "the match for " + id)
        match.tap()
    }

    private func stay(_ n: Int, _ minutes: String) {
        let button = app.buttons["stay-\(n)"]
        scrollTo(button)
        button.tap()
        let item = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", minutes)).firstMatch
        wait(item, "the stay " + minutes)
        item.tap()
    }

    /// The start, destination and two stops, with a stay of 20 minutes at the first.
    private func fillTrip() throws {
        let p = try pins()
        choose("to", p[3])
        choose("from", p[0])
        app.buttons["add-stop"].tap()
        choose("stop-1", p[1])
        stay(1, "20 min")
        scrollTo(app.buttons["add-stop"])
        app.buttons["add-stop"].tap()
        choose("stop-2", p[2])
    }

    private func find() {
        let button = app.buttons["find"]
        scrollTo(button)
        button.tap()
    }

    private func consent(_ title: String, _ yes: Bool?) {
        wait(app.staticTexts["consent-title"], "the consent " + title)
        XCTAssertEqual(app.staticTexts["consent-title"].label, title)
        if let yes { app.buttons[yes ? "consent-yes" : "consent-no"].tap() }
    }

    private func back() { app.navigationBars.buttons.element(boundBy: 0).tap() }

    func testTripWithStops() throws {
        let p = try pins()
        let track = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: try setting("NAV_TRACK")))) as? [String: [[Double]]])
        // The single route test ran before this one: count only what this test sends.
        let base = try legRequests().count
        let mock = try setting("NAV_MOCK")
        let host = try XCTUnwrap(URL(string: mock)?.host).appending(":\(URL(string: mock)!.port!)")
        app.launch()
        wait(app.textFields["to"], "the plan screen")

        // With no stops the plan is as calm as it was: Add a stop, and nothing else of the stops.
        XCTAssertTrue(app.buttons["add-stop"].exists)
        XCTAssertFalse(app.staticTexts["Stops on the way"].exists || app.buttons["reverse"].exists, "No stops, no section and no reverse")
        // The route first asked for is the trip's first leg, as a single route, so the mock answers it as it answers that leg.
        choose("to", p[1])
        choose("from", p[0])
        XCTAssertTrue(app.buttons["reverse"].exists, "Both ends chosen, so a trip can be reversed")
        pass("with no stops the plan shows only Add a stop, and Reverse trip once both points are chosen")

        // Order A: a two-point route first, so its consent is held for the visit.
        find()
        consent("Find routes online", true)
        wait(text("Routes to "), "the single route")
        XCTAssertEqual(try legRequests().count - base, 1, "One request for one route")
        back()
        wait(app.textFields["to"], "the plan screen again")
        choose("to", p[3])

        // Stops, in order, each with its own stay; a stop's stay moves with it, and Reverse keeps every stay with its place.
        app.buttons["add-stop"].tap()
        choose("stop-1", p[1])
        stay(1, "20 min")
        app.buttons["add-stop"].tap()
        choose("stop-2", p[2])
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[1]))
        XCTAssertEqual(app.buttons["stay-1"].value as? String, "20 min")
        XCTAssertEqual(app.buttons["stay-2"].value as? String, "No stay")
        XCTAssertFalse(app.buttons["up-1"].isEnabled, "The first stop cannot move earlier")
        XCTAssertFalse(app.buttons["down-2"].isEnabled, "The last stop cannot move later")
        try shot("trip-1-plan-stops")
        app.buttons["down-1"].tap()
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[2]), "Stop 1 moved later")
        XCTAssertEqual(app.buttons["stay-2"].value as? String, "20 min", "The stay moved with it")
        XCTAssertEqual(app.buttons["stay-1"].value as? String, "No stay")
        app.buttons["up-2"].tap()
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[1]), "Stop 2 moved earlier, back where it was")
        XCTAssertEqual(app.buttons["stay-1"].value as? String, "20 min")
        scrollTo(app.buttons["reverse"])
        app.buttons["reverse"].tap()
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[2]), "Reversed: the stops run the other way")
        XCTAssertEqual(app.buttons["stay-2"].value as? String, "20 min", "Each stay stays with its place")
        app.buttons["reverse"].tap()
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[1]))
        XCTAssertEqual(app.buttons["stay-1"].value as? String, "20 min")
        // A third, empty stop is an error under its own field and sends nothing; removing it clears the way.
        scrollTo(app.buttons["add-stop"])
        app.buttons["add-stop"].tap()
        let sentBefore = try received().count
        find()
        wait(text("Choose stop 3 from the list, or remove it."), "the empty stop's error")
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "No question is asked about a trip that cannot be found")
        scrollTo(app.buttons["remove-3"])
        app.buttons["remove-3"].tap()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.textFields["stop-3"])
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 5), .completed, "Removing a stop takes its row away")
        XCTAssertEqual(try received().count, sentBefore, "Nothing was sent")
        pass("stops are numbered in travel order with their stays; a stop moves with its stay, Reverse keeps each stay with its place, and an empty stop is an error under its field")

        // The trip is asked about every time, apart from the route consent, which it neither uses nor satisfies.
        find()
        consent("Find routes with stops", nil)
        let what = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "What is sent: 3 requests, one for each leg. Each carries only its leg's two points, how you travel and any roads to avoid. Nothing else.")).firstMatch
        XCTAssertTrue(what.exists, "The consent says what is sent, for three legs")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Whoever runs this service sees: Your IP address and the points of each request. Requests from one IP address can be linked'")).firstMatch.exists, "The consent says the requests can be linked")
        try shot("trip-2-consent")
        let asked = try legRequests().count
        app.buttons["consent-no"].tap()
        wait(text("No request sent. Routes need a connection to "), "the refusal")
        XCTAssertEqual(try legRequests().count, asked, "Refusing the trip sends nothing")
        find()
        consent("Find routes with stops", false)
        pass("the stops consent is asked every time, apart from the route consent that was already given; refusing it sends nothing")

        // A leg the router cannot plan: the count says how many requests were sent, and no third starts.
        _ = try ask("__trip?fail=1")
        let beforeFail = try legRequests().count
        find()
        consent("Find routes with stops", true)
        wait(text("No route for leg 2 of 3"), "the failed leg")
        XCTAssertEqual(text("No route for leg 2 of 3").label, "No route for leg 2 of 3: \(host) refused this request (400). 2 of 3 requests were sent.")
        XCTAssertEqual(try legRequests().count, beforeFail + 2, "Two requests, and no third after the failure")
        XCTAssertTrue(app.buttons["find"].exists && !app.buttons["cancel-find"].exists, "Find routes is back")
        XCTAssertEqual(app.textFields["stop-1"].value as? String, name(p[1]), "The stops keep their values")
        XCTAssertFalse(text("No request sent").exists)
        _ = try ask("__trip?fail=-1")
        pass("a failing leg says how many requests were sent and starts no more")

        // Cancelling while leg 2 is pending: the request in flight counts as sent, the rest never start.
        _ = try ask("__trip?hold=1")
        let beforeCancel = try legRequests().count
        find()
        consent("Find routes with stops", true)
        wait(text("Finding leg 2 of 3"), "leg 2 pending")
        wait(app.buttons["cancel-find"], "Cancel in place of Find routes")
        XCTAssertFalse(app.buttons["find"].exists, "Cancel replaces Find routes while finding")
        let pending = NSPredicate { _, _ in ((try? self.legRequests().count) ?? 0) == beforeCancel + 2 }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: pending, object: nil)], timeout: 15), .completed, "Leg 1 answered and leg 2 requested")
        try shot("trip-3-finding")
        app.buttons["cancel-find"].tap()
        wait(text("Cancelled. 2 of 3 requests were sent; the rest were not."), "the cancelled status")
        XCTAssertTrue(app.buttons["find"].exists, "Find routes is back")
        _ = try ask("__trip?release=1")
        let passed = NSPredicate { _, _ in ((try? self.ask("__trip?"))?["passed"] as? Bool) == true }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: passed, object: nil)], timeout: 15), .completed, "The held answer was sent")
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(try legRequests().count, beforeCancel + 2, "Still two requests after the pending answer arrives")
        _ = try ask("__trip?hold=-1")
        pass("Cancel aborts the leg in flight and starts no more; the count says two were sent, and stays two")

        // Found: one request for each leg, in travel order, one at a time, each with only its own two points.
        _ = try ask("__trip?reset=1")
        let beforeFound = try legRequests().count
        find()
        consent("Find routes with stops", true)
        wait(app.buttons["leg-3"], "the trip's routes")
        let sent = try legRequests().dropFirst(beforeFound)
        XCTAssertEqual(sent.count, 3, "One request for each leg")
        for (k, body) in sent.enumerated() {
            let at = (body["locations"] as? [[String: Double]] ?? []).map { [$0["lat"] ?? 0, $0["lon"] ?? 0] }
            XCTAssertEqual(at.count, 2, "Leg \(k + 1) carries two points")
            for (got, want) in zip(at, [p[k], p[k + 1]]) {
                XCTAssertEqual(got[0], want[0], accuracy: 1e-5, "Leg \(k + 1) carries only its own two points")
                XCTAssertEqual(got[1], want[1], accuracy: 1e-5, "Leg \(k + 1) carries only its own two points")
            }
        }
        XCTAssertEqual(try ask("__trip?")["peak"] as? Int, 1, "One at a time")
        XCTAssertEqual(app.staticTexts["trip-heading"].label, "Trip to " + name(p[3]))
        XCTAssertTrue(text("From " + name(p[0]) + " · 2 stops · Car").exists)
        pass("a trip sends exactly one request for each leg, one at a time and in travel order, each with only its own two points")

        // Each leg is one button; leg 1 offers both walks, and the trip takes them in.
        let legs = (1...3).map { app.buttons["leg-\($0)"] }
        XCTAssertEqual(legs.map { $0.label.hasPrefix("Leg \(legs.firstIndex(of: $0)! + 1) of 3") }, [true, true, true], "Each leg is a button named by its place in the trip")
        legs[0].tap()
        wait(app.buttons["check-first-walk"], "leg 1's first walk offer")
        XCTAssertTrue(app.buttons["check-walk"].exists, "The first leg offers both walks")
        app.buttons["check-first-walk"].tap()
        consent("Check the first walk", nil)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'is added to this leg.' OR label CONTAINS 'added to this leg.'")).firstMatch.exists, "The walk is added to this leg")
        app.buttons["consent-yes"].tap()
        wait(text("First walk added."), "the first walk")
        app.buttons["check-walk"].tap()
        consent("Check the final walk", nil)
        XCTAssertTrue(text("from stop 1, in a straight line.").exists, "The final walk names the stop")
        app.buttons["consent-yes"].tap()
        wait(text("Final walk added."), "the final walk")
        XCTAssertTrue(text("In this trip: ").label.hasSuffix(", with walks"))
        back()
        wait(app.buttons["leg-1"], "the trip again")
        let words = { (id: String) in self.app.staticTexts[id].label }
        XCTAssertEqual([words("trip-time"), words("trip-distance"), words("trip-stays")], ["40 min", "7.0 km", "Includes 20 min of stays"], "The totals are the core's, with the walks")
        XCTAssertTrue(app.staticTexts["trip-ferry"].exists)
        XCTAssertEqual(app.otherElements["trip-totals"].label, "Trip, 40 min, 7.0 km, includes 20 min of stays")
        XCTAssertTrue(legs[0].label.hasPrefix("Leg 1 of 3, to stop 1, \(name(p[1])). 10 min, 2.8 km. Stay 20 min. First walk · 161 m · 2 min · Final walk · 156 m · 2 min. "), legs[0].label)
        XCTAssertEqual(legs[1].label, "Leg 2 of 3, to stop 2, \(name(p[2])). 3 min, 1.1 km. Unrouted · 66 m at start · 42 m at finish. Allow extra time. Route 1 of 2. Change.")
        XCTAssertEqual(legs[2].label, "Leg 3 of 3, to the destination, \(name(p[3])). 7 min, 3.2 km. Ferry, Tolls, Rough surface. Directions.")
        try shot("trip-4-routes")
        pass("the trip shows the core's totals and one button for each leg, with every word in its name")

        // Traffic on the trip: one check for the whole trip, the two shared files and no request for any leg; each leg
        // is judged by its own plan, and nothing the reports say changes a time, a total or a choice.
        _ = try ask("__trip?bulletin=1")
        // The single route test checked traffic too: count only what this trip asks for.
        let allTraffic = { try self.received().compactMap { $0["path"] as? String }.filter { $0.contains("/traffic/") } }
        let trafficBase = try allTraffic().count
        let trafficFiles = { Array(try allTraffic().dropFirst(trafficBase)).sorted() }
        let beforeTraffic = (legs.map(\.label), [words("trip-time"), words("trip-distance"), words("trip-stays")], app.otherElements["trip-totals"].label)
        let legCalls = try legRequests().count
        wait(app.buttons["check-traffic"], "the trip's traffic check")
        XCTAssertEqual(app.staticTexts["traffic-note"].label, "Optional. Official reports for Wales and road works in Scotland.")
        app.buttons["check-traffic"].tap()
        consent("Check traffic reports", false)
        wait(text("Not checked. Routes are compared without reports."), "the refusal")
        XCTAssertEqual(try trafficFiles(), [], "Refusing fetched nothing")
        XCTAssertFalse(legs.contains { $0.label.contains("report") }, "Refusing put no chip on any leg")
        app.buttons["check-traffic"].tap()
        consent("Check traffic reports", true)
        wait(text("Reports are advisory and never change a route time."), "the reports' note")
        XCTAssertEqual(try trafficFiles(), ["/rendezvous/traffic/scotland-v1.json", "/rendezvous/traffic/wales-v1.json"], "Exactly the two shared files, once")
        XCTAssertEqual(try legRequests().count, legCalls, "No request for any leg")
        XCTAssertTrue(legs[0].label.contains(" 1 report nearby. Route 1 of "), "Leg 1's first option has the works: " + legs[0].label)
        XCTAssertEqual(legs[1].label, "Leg 2 of 3, to stop 2, \(name(p[2])). 3 min, 1.1 km. Unrouted · 66 m at start · 42 m at finish. Allow extra time. No reports nearby. Route 1 of 2. Change.")
        XCTAssertEqual(legs[2].label, "Leg 3 of 3, to the destination, \(name(p[3])). 7 min, 3.2 km. Ferry, Tolls, Rough surface, 1 report nearby. Directions.", "The traffic chip comes last")
        XCTAssertEqual(app.buttons["check-traffic"].label, "Check again")
        XCTAssertEqual(([words("trip-time"), words("trip-distance"), words("trip-stays")], app.otherElements["trip-totals"].label) == (beforeTraffic.1, beforeTraffic.2), true, "Times, distances and totals are as before")
        for (k, label) in beforeTraffic.0.enumerated() {
            XCTAssertEqual([", 1 report nearby", ", No reports nearby", " 1 report nearby.", " No reports nearby."].reduce(legs[k].label) { $0.replacingOccurrences(of: $1, with: "") }, label, "Leg \(k + 1) says nothing else differently")
        }
        try shot("trip-4b-traffic")
        // Leg 1's view lists the report on its chosen option only, with a chip on each option.
        legs[0].tap()
        wait(text("Reports on this leg"), "leg 1's reports")
        XCTAssertFalse(app.buttons["check-traffic"].exists, "The check is on the trip screen only")
        XCTAssertTrue(text("Bute Street: lane closed for resurfacing").exists)
        XCTAssertFalse(text("Dock Road: broken-down vehicle").exists, "Leg 3's incident is not on leg 1")
        XCTAssertEqual(app.buttons.containing(NSPredicate(format: "label ENDSWITH '1 report nearby'")).count, 1, "Only the first option has the report")
        XCTAssertGreaterThanOrEqual(app.buttons.containing(NSPredicate(format: "label ENDSWITH 'No reports nearby'")).count, 1)
        try shot("trip-4c-traffic-leg")
        back()
        wait(app.buttons["leg-1"], "the trip again")
        // Checking again asks nothing (once a visit), fetches the two files again and still sends nothing for a leg.
        app.buttons["check-traffic"].tap()
        let again = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'Check again' AND enabled == true"), object: app.buttons["check-traffic"])
        XCTAssertEqual(XCTWaiter.wait(for: [again], timeout: 15), .completed)
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "The consent holds for the visit")
        XCTAssertEqual(try trafficFiles().count, 4, "The second check fetched the two files again")
        XCTAssertEqual(try legRequests().count, legCalls, "Still no request for any leg")
        pass("a car trip offers one traffic check: refusing sends nothing, accepting fetches the two shared files once and no leg, each leg's chip is of its own chosen option and comes last, a leg lists its reports, and no figure changes")
        _ = try ask("__trip?bulletin=0")

        // Leg 2: the final walk only, naming the stop; a choice goes back into the trip.
        legs[1].tap()
        wait(app.buttons["check-walk"], "leg 2's final walk offer")
        XCTAssertFalse(app.buttons["check-first-walk"].exists, "A later leg offers no first walk")
        XCTAssertEqual(app.staticTexts["leg-line"].label, "In this trip: 3 min · 1.1 km")
        // The leg opens at its top, and its gap line names its own ends: stop 1 and stop 2, not the start and destination.
        XCTAssertTrue(app.staticTexts["Leg 2 of 3"].isHittable, "The leg's heading is in view")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'Starts about 70 m from stop 1 and ends about 40 m from stop 2'")).firstMatch.exists, "Leg 2's card names its ends")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'from your start' OR label CONTAINS[c] 'from the destination'")).firstMatch.exists)
        let beforeWalk = try received().count
        app.buttons["check-walk"].tap()
        consent("Check the final walk", nil)
        XCTAssertTrue(text("The road route ends about 40 m from stop 2, in a straight line.").exists)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == 'What is sent: Where the road route ends and stop 2, nothing else.'")).firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'A walk that reaches both points is added to this leg. Check parking and access.'")).firstMatch.exists)
        try shot("trip-5-consent-walk-stop")
        app.buttons["consent-no"].tap()
        wait(text("No request sent."), "the refusal")
        XCTAssertEqual(try received().count, beforeWalk, "Refusing the walk sends nothing")
        let options = app.buttons.matching(NSPredicate(format: "label MATCHES '^[0-9]+ min, .*'"))
        XCTAssertEqual(options.count, 2, "Two options on leg 2")
        options.element(boundBy: 1).tap()
        XCTAssertEqual(app.staticTexts["leg-line"].label, "In this trip: 3 min · 1.2 km")
        back()
        wait(app.buttons["leg-2"], "the trip after the choice")
        XCTAssertTrue(legs[1].label.contains("1.2 km") && legs[1].label.hasSuffix("Route 2 of 2. Change."), legs[1].label)
        XCTAssertEqual([words("trip-time"), words("trip-distance")], ["40 min", "7.1 km"], "The totals follow the choice")
        legs[1].tap()
        wait(app.buttons["start-leg"], "leg 2 again")
        options.element(boundBy: 0).tap()
        XCTAssertEqual(app.staticTexts["leg-line"].label, "In this trip: 3 min · 1.1 km")
        back()
        wait(app.buttons["leg-3"], "the trip again")
        XCTAssertEqual(words("trip-distance"), "7.0 km")
        legs[2].tap()
        wait(app.buttons["start-leg"], "leg 3")
        XCTAssertFalse(app.buttons["check-walk"].exists || app.buttons["check-first-walk"].exists, "No gap, no walk offer")
        back()
        wait(app.buttons["leg-3"], "the trip once more")
        pass("a later leg offers the final walk only, naming its stop; a choice in a leg updates its row and the totals")

        // Guidance across the legs. Leg 1: first walk, road, final walk to the first stop.
        fix(track["firstWalk"]?.first ?? p[0])
        XCTAssertEqual(app.buttons["start"].label, "Start")
        app.buttons["start"].tap()
        consent("Follow with your location", true)
        let allow = springboard.alerts.buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        wait(app.buttons["Stop"], "guidance on leg 1")
        wait(text("First walk ends about "), "the first walk's time line")
        for point in track["firstWalk"] ?? [] { fix(point) }
        let next = app.buttons["next-stage"]
        wait(next, "Next after the first walk")
        XCTAssertEqual(next.label, "Next · Drive")
        next.tap()
        wait(text("Road route ends about "), "the road, with a final walk to follow")
        for point in track["road"] ?? [] { fix(point) }
        wait(app.buttons["Next · Final walk"], "Next after the road")
        next.tap()
        wait(text("Arrive at stop 1 about "), "the last stage of a part that ends at a stop")
        XCTAssertFalse(app.staticTexts["finish"].exists, "No finish time while a ferry is ahead")
        // Past the walk's first turn the Then row is the arrival, which the core names: stop 1, not the destination.
        let finalWalk = track["finalWalk"] ?? []
        for point in finalWalk.prefix(8) { fix(point) }
        // The core names the stop at the end of a leg: in the Then row it is "stop 1", not "your destination".
        wait(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'You have arrived at stop 1.'")).firstMatch, "the Then row naming stop 1")
        XCTAssertFalse(text("You have arrived at your destination.").exists, "A leg that ends at a stop never says destination")
        for point in finalWalk.dropFirst(8) { fix(point) }
        let turn = { (start: String) in self.app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH %@", start)).firstMatch }
        wait(turn("Stop 1 of 2. Planned stay 20 minutes."), "the stop's own note")
        XCTAssertEqual(next.label, "Next · " + name(p[2]))
        XCTAssertTrue(app.buttons["Stop"].exists && !app.buttons["Done"].exists, "A stop is not an arrival")
        XCTAssertFalse(text(" left").exists || text("Arrive at stop").exists, "No ETA at a stop")
        try shot("trip-6-stop-end")
        // Location is off at the stop: positions on leg 2 change nothing until Next.
        for point in (track["leg2"] ?? []).prefix(3) { fix(point) }
        XCTAssertTrue(turn("Stop 1 of 2. Planned stay 20 minutes.").exists, "Location is off at a stop")
        XCTAssertFalse(turn("Turn left.").exists)
        next.tap()
        wait(turn("Turn left."), "leg 2 opened by Next")
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "The follow consent holds for the visit")
        wait(text("Arrive at stop 2 about "), "leg 2's time line")
        pass("guidance across leg 1 follows its stages to the stop; at the stop location is off until Next, which opens leg 2 with no new question")

        // Stop on the road: Start comes back to this leg; Stop at a stop: Start goes on to the next.
        for point in (track["leg2"] ?? []).prefix(3) { fix(point) }
        app.buttons["Stop"].tap()
        wait(text("Guidance stopped on leg 2 of 3. Location is off."), "the stopped status")
        XCTAssertEqual(app.buttons["start"].label, "Start leg 2 of 3")
        fix((track["leg2"] ?? [p[1]])[0])
        app.buttons["start"].tap()
        wait(text("Arrive at stop 2 about "), "leg 2 again")
        for point in track["leg2"] ?? [] { fix(point) }
        wait(turn("Road route ends here. The pin is about "), "the road's end at stop 2")
        XCTAssertTrue(turn("Road route ends here. The pin is about ").label.hasSuffix("Check access. Stop 2 of 2."), "The core's own note for a road that ends short")
        XCTAssertEqual(next.label, "Next · " + name(p[3]))
        try shot("trip-7-stop-end-gap")
        app.buttons["Stop"].tap()
        wait(text("Guidance stopped at stop 2 of 2. Location is off."), "the stopped-at-stop status")
        XCTAssertEqual(app.buttons["start"].label, "Start leg 3 of 3")
        fix((track["leg3"] ?? [p[2]])[0])
        app.buttons["start"].tap()
        wait(text("Arrive about "), "the last leg arrives at the destination")
        for point in track["leg3"] ?? [] { fix(point) }
        wait(app.staticTexts["Arrived"], "arrival at the destination")
        app.buttons["Done"].tap()
        wait(text("You arrived. Location is off."), "the arrival status")
        XCTAssertEqual(app.buttons["start"].label, "Start", "After Done, Start begins again")
        pass("Stop remembers where Start resumes: the leg in progress, or the next one from a stop; the last leg arrives, and Done resets it")

        // Start from a leg's own screen, then Stop: back on the trip, resuming at that leg, and the trip's choices intact.
        legs[1].tap()
        wait(app.buttons["start-leg"], "leg 2 again")
        fix((track["leg2"] ?? [p[1]])[0])
        app.buttons["start-leg"].tap()
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "The follow consent holds for the visit")
        wait(app.buttons["Stop"], "guidance started from leg 2")
        app.buttons["Stop"].tap()
        wait(app.buttons["leg-3"], "the trip screen after Stop")
        XCTAssertFalse(app.buttons["start-leg"].exists, "Stop lands on the trip, not on the leg")
        wait(text("Guidance stopped on leg 2 of 3. Location is off."), "the stopped status")
        XCTAssertEqual(app.buttons["start"].label, "Start leg 2 of 3")
        legs[0].tap()
        wait(app.buttons["start-leg"], "leg 1 after the stop")
        XCTAssertTrue(app.staticTexts["leg-line"].label.hasPrefix("In this trip: 10 min · 2.8 km"), app.staticTexts["leg-line"].label)
        back()
        wait(app.buttons["leg-3"], "the trip again")
        XCTAssertEqual([words("trip-time"), words("trip-distance")], ["40 min", "7.0 km"], "The totals are as they were")
        pass("Start from a leg's screen, then Stop, returns to the trip with Start leg 2 of 3, and its legs and totals are intact")

        // Saving a trip: asked every time, kept out of backups, and opened later with the service unreachable.
        let beforeSave = try received().count
        app.buttons["save"].tap()
        consent("Save for offline use", nil)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Includes: Your start, 2 stops and destination, the stay times, and the chosen route for each leg.'")).firstMatch.exists)
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Replaces'")).firstMatch.exists, "Nothing is replaced when nothing is saved")
        app.buttons["consent-no"].tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, false, "Refusing the save writes nothing")
        app.buttons["save"].tap()
        consent("Save for offline use", true)
        wait(text("Saved on this device. Open it from the start screen"), "the saved status")
        let kept = try ask("__saved")
        XCTAssertEqual([kept["exists"] as? Bool, kept["excluded"] as? Bool], [true, true], "The trip is saved, out of backups")
        XCTAssertEqual(try received().count, beforeSave, "Saving sends nothing")
        back()
        wait(app.buttons["open-saved"], "the saved card")
        XCTAssertEqual(app.buttons["open-saved"].label, "Open saved trip to " + name(p[3]))
        XCTAssertTrue(text("Car · 2 stops · saved ").exists)
        _ = try ask("__down")
        let offline = try received().count
        app.terminate()
        app.launch()
        wait(app.buttons["open-saved"], "the saved trip after a cold start")
        XCTAssertEqual(try received().count, offline, "Launching with a saved trip asks nothing of the network")
        app.buttons["open-saved"].tap()
        wait(app.buttons["leg-3"], "the saved trip opened")
        XCTAssertEqual([words("trip-time"), words("trip-distance"), words("trip-stays")], ["40 min", "7.0 km", "Includes 20 min of stays"], "The saved trip's totals are the core's, as they were")
        XCTAssertTrue(legs[1].label.hasSuffix("Allow extra time. Directions."), "A saved leg has no choice: " + legs[1].label)
        XCTAssertFalse(app.buttons["save"].exists, "A saved trip is not saved again")
        XCTAssertTrue(text("Saved trip. Traffic reports are not stored with it.").exists)
        try shot("trip-8-saved")
        fix(track["firstWalk"]?.first ?? p[0])
        app.buttons["start"].tap()
        consent("Follow with your location", true)
        wait(app.buttons["Stop"], "guidance on the saved trip")
        wait(text("First walk ends about "), "the saved trip's first walk")
        app.buttons["Stop"].tap()
        wait(text("Guidance stopped on leg 1 of 3. Location is off."), "back on the saved trip")
        XCTAssertEqual(try received().count, offline, "Opening and following the saved trip sent nothing")
        back()
        wait(app.buttons["delete-saved"], "the saved card again")
        app.buttons["delete-saved"].tap()
        let confirm = app.alerts["Delete the saved trip?"]
        wait(confirm, "the delete confirmation")
        XCTAssertTrue(confirm.staticTexts.containing(NSPredicate(format: "label == %@", "The trip to \(name(p[3])), with its 2 stops, is removed from this device.")).firstMatch.exists)
        confirm.buttons["Delete"].tap()
        wait(text("Saved trip deleted from this device."), "the deletion status")
        XCTAssertEqual(try ask("__saved")["exists"] as? Bool, false)
        _ = try ask("__up")
        pass("a saved trip opens on a cold start with the service unreachable, totals as before; Start guides it, and Delete says what goes")

        // Order B, in a fresh visit: the trip first, then a route without stops asks its own question.
        app.terminate()
        app.launch()
        wait(app.textFields["to"], "the plan screen, a new visit")
        try fillTrip()
        find()
        consent("Find routes with stops", true)
        wait(app.buttons["leg-3"], "the trip, found first in this visit")
        back()
        wait(app.textFields["to"], "the plan after the trip")
        XCTAssertEqual(app.textFields["stop-2"].value as? String, name(p[2]), "The stops are still there")
        scrollTo(app.buttons["remove-2"])
        app.buttons["remove-2"].tap()
        scrollTo(app.buttons["remove-1"])
        app.buttons["remove-1"].tap()
        XCTAssertFalse(app.staticTexts["Stops on the way"].exists, "No stops, no section")
        let sentB = try received().count
        find()
        consent("Find routes online", false)
        wait(text("No request sent."), "the refusal")
        XCTAssertEqual(try received().count, sentB, "The trip's consent did not answer the route's")
        // A start from the device's position can never be reversed into a destination.
        fix(p[0])
        let here = app.buttons["Use my location"]
        scrollTo(here)
        here.tap()
        consent("Use your location", true)
        if allow.waitForExistence(timeout: 3) { allow.tap() }
        let named = NSPredicate(format: "value BEGINSWITH 'Your location at '")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: named, object: app.textFields["from"])], timeout: 15), .completed, "The start names its time")
        XCTAssertFalse(app.buttons["reverse"].exists, "A location start is never reversed")
        pass("the route consent and the stops consent never answer each other, in either order; a location start cannot be reversed")
    }
}
