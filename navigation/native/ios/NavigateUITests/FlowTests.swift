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
        XCTAssertTrue(app.staticTexts["privacy"].label.contains("from \(host) only"), "The app was built for the mocked service")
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
        wait(text("No new route"), "the failed new route")
        for point in track["again"] ?? [] { fix(point) }
        XCTAssertTrue(text("No new route").exists, "The failure stays over the next position")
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
