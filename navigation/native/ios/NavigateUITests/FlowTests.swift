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
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label BEGINSWITH 'Turn right onto Westgate Street'")).firstMatch, "the turn onto Westgate Street")
        wait(app.staticTexts.matching(NSPredicate(format: "label MATCHES '^[0-9]+ m$'")).firstMatch, "the distance to the turn")
        wait(text(" left"), "the remaining distance")
        try shot("4-guidance")
        for point in track["second"] ?? [] { fix(point) }
        wait(app.staticTexts.containing(NSPredicate(format: "identifier == 'turn-text' AND label CONTAINS 'take the 2nd exit onto Bute Street'")).firstMatch, "the roundabout")
        pass("guidance follows positions and names the next turn")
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

        XCTAssertEqual(try received().count, 3, "Following sent nothing: the routes, and the two new routes asked for")
        pass("following sent nothing; the only requests were the routes and the two new routes asked for")
    }
}
