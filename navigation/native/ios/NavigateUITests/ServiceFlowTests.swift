import CoreLocation
import UIKit
import XCTest

/**
 * The service setting, against the mocked services that scripts/ios-app.mjs runs on this Mac: the app
 * starts with none, connects by a pairing link or by hand, tests, changes and forgets it, and a pairing
 * link opens the consent cold and warm. Run it only through that script, on a fresh install.
 */
final class ServiceFlowTests: XCTestCase {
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

    /// The service's file and Keychain flag as the app keeps them: the address, whether a key is held (never the key), and the backup flag.
    private func stored() throws -> [String: Any] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + "__stored")!)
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

    override func setUp() {
        continueAfterFailure = false
    }

    private func any(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    private func label(containing fragment: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch
    }

    /// A control endpoint of the mocked service: /__service?key=rotated&features=partial&info=401&redirect=1&other=401.
    @discardableResult
    private func control(_ query: String) throws -> [String: Any] {
        let data = try Data(contentsOf: URL(string: try setting("NAV_MOCK") + "__service?" + query)!)
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    private var serviceHost: String {
        let mock = URL(string: env["NAV_MOCK"] ?? "")
        return "\(mock?.host ?? ""):\(mock?.port ?? 0)"
    }

    private func link(for base: String, key: String) -> String {
        "evenway://pair#service=" + (base.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "") + "&key=" + key
    }

    /// Every label, value and placeholder on screen: the key must be in none of them.
    private func screenText() throws -> String {
        var out: [String] = []
        func walk(_ s: XCUIElementSnapshot) {
            out += [s.label, s.title, s.placeholderValue ?? "", (s.value as? String) ?? ""]
            for child in s.children { walk(child) }
        }
        walk(try app.snapshot())
        return out.joined(separator: "\n")
    }

    private func requests(since n: Int) throws -> [[String: Any]] {
        try received().dropFirst(n).filter { ($0["path"] as? String)?.hasPrefix("/rendezvous/") == true }
    }

    private func typeCoordinates(_ id: String, _ pin: String) {
        let field = app.textFields[id]
        wait(field, "the field " + id)
        field.tap()
        if field.buttons["Clear text"].exists { field.buttons["Clear text"].tap() }
        field.typeText(pin)
        let match = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Typed coordinates'")).firstMatch
        wait(match, "the match for " + id)
        match.tap()
    }

    private func fix(_ point: [Double]) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: point[0], longitude: point[1]),
            altitude: 10, horizontalAccuracy: 5, verticalAccuracy: 5, timestamp: Date()))
        Thread.sleep(forTimeInterval: 1.1)
    }

    /// Put `text` on the pasteboard and tap the paste control, as a person does with a copied link.
    private func paste(_ text: String) {
        UIPasteboard.general.string = text
        let control = any("paste-link")
        wait(control, "the paste control")
        control.tap()
    }

    /// A public build, or a check build that starts with nothing seeded, reaches Plan without a crash, a prompt or a request.
    func testLaunchWithoutService() throws {
        let before = try received().count
        app.launchArguments = ["-NavNoSeed", "YES"]
        app.launch()
        wait(app.textFields["to"], "the plan screen with no service")
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "No permission prompt at launch")
        XCTAssertEqual(app.staticTexts["privacy"].label, "No service is connected, so nothing is sent. No account, ads, analytics or tracking.", "The privacy line names no host")
        XCTAssertEqual(try received().count, before, "Nothing is requested at launch")
        let held = try stored()
        XCTAssertNil(held["address"] as? String, "No service is stored")
        XCTAssertTrue(held["keychain"] as? Bool != true, "No key is held")
        try shot("s1-plan-no-service")
        pass("a check build with nothing seeded reaches Plan with no service, no request and no prompt")
    }

    /// No service: the card, Find routes with nothing sent, the postcode hint; then Your service, by paste and by hand.
    func testYourService() throws {
        let host = serviceHost
        let base = "http://" + host + "/rendezvous/"
        let otherBase = try setting("NAV_OTHER")
        let otherHost = try XCTUnwrap(URL(string: otherBase)?.host) + ":\(try XCTUnwrap(URL(string: otherBase)?.port))"
        let key = try setting("NAV_KEY")
        let rotated = try setting("NAV_KEY_ROTATED")
        try control("key=fixture&features=full&info=200&redirect=0&other=200")

        // First run, no service: the card heads Plan and the destination field is still on screen.
        var n = try received().count
        app.launch()
        wait(app.textFields["to"], "the plan screen")
        XCTAssertEqual(any("service-card-title").label, "Connect your service")
        XCTAssertTrue(app.textFields["to"].isHittable, "The destination field is on screen with the card above it")
        XCTAssertTrue(any("service-card-not-now").exists, "A first-run card offers Not now")
        try shot("s3-plan-no-service")
        // Find routes with nothing filled in sends nothing, asks nothing, explains in place, and moves the card.
        app.buttons["Find routes"].tap()
        wait(label(containing: "Finding routes needs your own service. Connect one below."), "the no-service status")
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "No consent for a request that cannot be made")
        XCTAssertFalse(any("service-card-not-now").exists, "The card has moved to the footer")
        XCTAssertEqual(try received().count, n, "Find routes with no service sends nothing")
        app.terminate()
        app.launch()
        wait(app.textFields["to"], "the plan screen again")
        XCTAssertTrue(any("service-card-title").exists && !any("service-card-not-now").exists, "After a relaunch the card is still in the footer")
        // A postcode is a hint, not a button, with no service.
        app.textFields["to"].tap()
        app.textFields["to"].typeText("CF10 3NQ")
        wait(label(containing: "Postcodes are looked up on your service, and none is connected. Try a place, a street or coordinates."), "the postcode hint")
        XCTAssertFalse(label(containing: "Look up postcode").exists, "No postcode button with no service")
        XCTAssertFalse(any("full-lists").exists, "No full-lists offer with no service")
        XCTAssertEqual(try received().count, n, "Searching sends nothing")
        try shot("s3-plan-no-service-postcode")
        pass("with no service the card is on Plan, Find routes sends nothing and says why, a postcode is a hint, and a relaunch keeps the card in the footer")

        // Your service, from the card: the paste control, a refusal that sends nothing, then one request on Connect.
        any("service-card-connect").tap()
        wait(app.staticTexts["Your service"], "the Your service screen")
        XCTAssertTrue(any("paste-link").exists, "Paste pairing link is there")
        try shot("s2-service-none")
        paste(link(for: base, key: key))
        wait(app.staticTexts["consent-title"], "the connect consent")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Connect to " + host)
        XCTAssertEqual(try received().count, n, "Nothing is sent before Connect")
        try shot("s2-consent-connect")
        app.buttons["consent-no"].tap()
        wait(label(containing: "Not connected. Nothing was sent."), "the refusal status")
        XCTAssertEqual(try received().count, n, "Refusing Connect sends nothing")
        XCTAssertNil(try stored()["address"] as? String, "Nothing is stored after a refusal")
        paste(link(for: base, key: key))
        wait(app.staticTexts["consent-title"], "the connect consent again")
        XCTAssertFalse(label(containing: "Your current service").exists, "Nothing is replaced when none is set")
        app.buttons["consent-yes"].tap()
        wait(label(containing: "Connected to " + host + "."), "the connection")
        var sent = try requests(since: n)
        XCTAssertEqual(sent.count, 1, "Connect sends one request")
        XCTAssertEqual(sent.first?["path"] as? String, "/rendezvous/info.json")
        XCTAssertEqual((sent.first?["headers"] as? [String: Any])?["authorization"] as? String, "Bearer " + key, "The request carries the key")
        wait(label(containing: "ending 0000"), "the key, by its last four")
        XCTAssertTrue(label(containing: "Address: " + base).exists)
        XCTAssertTrue(label(containing: "Name: Home").exists)
        XCTAssertFalse(try screenText().contains("fixture-key"), "The key is not on screen")
        var held = try stored()
        XCTAssertEqual(held["address"] as? String, base)
        XCTAssertEqual(held["keychain"] as? Bool, true, "The key is in the Keychain")
        XCTAssertEqual(held["excluded"] as? Bool, true, "The service file is left out of backups")
        XCTAssertEqual(held["leaksKey"] as? Bool, false, "The key is not in the file")
        try shot("s2-service-connected")
        pass("paste opens the Connect consent, refusal sends nothing, Connect sends one request with the key, and the key shows only by its last four")

        // Test connection: one request each, what the service offers follows it, and a failed test changes nothing stored.
        n = try received().count
        any("service-test").tap()
        wait(label(containing: "Connected. Checked at "), "the test result")
        sent = try requests(since: n)
        XCTAssertEqual(sent.count, 1, "Test sends one request")
        XCTAssertEqual((sent.first?["headers"] as? [String: Any])?["authorization"] as? String, "Bearer " + key)
        wait(label(containing: "Postcodes, offered. GeoNames, "), "postcodes offered, with its date")
        wait(label(containing: "Welsh traffic reports, offered. Last updated "), "Welsh reports offered")
        try control("features=partial")
        any("service-test").tap()
        wait(label(containing: "Postcodes, not offered. Not offered by this service"), "postcodes not offered, in words")
        wait(label(containing: "Scottish road works, not offered. Not offered by this service"), "Scottish road works not offered, in words")
        try shot("s2-service-partial")
        // Back on Plan the postcode hint follows the service.
        app.navigationBars.buttons.firstMatch.tap()
        wait(label(containing: "Your service does not look up postcodes. Try a place, a street or coordinates."), "the postcode hint when not offered")
        XCTAssertFalse(label(containing: "Look up postcode").exists)
        try control("features=full&key=rotated")
        // A rotated key: Test says so in words, keeps the stored key, and Plan offers to pair again.
        app.buttons["your-service"].tap()
        n = try received().count
        any("service-test").tap()
        wait(label(containing: host + " did not accept this key. If the key was changed, open the new pairing link."), "the key refusal")
        wait(label(containing: "ending 0000"), "the stored key, unchanged by a failed test")
        XCTAssertEqual(try requests(since: n).first?["authorized"] as? Bool, false)
        app.navigationBars.buttons.firstMatch.tap()
        wait(any("service-card-title"), "the pair-again card")
        XCTAssertEqual(any("service-card-title").label, "Pair again with your service")
        try shot("s5-plan-key-refused")
        pass("a refused key is named in words, leaves the stored key as it was, and Plan offers to pair again")

        // The new key arrives as a link: asked first, with what it replaces; nothing sent on refusal; one request on yes.
        any("service-card-connect").tap()
        wait(any("paste-link"), "Your service from Pair again")
        n = try received().count
        paste(link(for: base, key: rotated))
        wait(app.staticTexts["consent-title"], "the connect consent")
        wait(label(containing: "Your current service, " + host), "what Connect replaces")
        try shot("s2-consent-connect-replaces")
        app.buttons["consent-no"].tap()
        wait(label(containing: "Not connected. Nothing was sent."), "the refusal status")
        XCTAssertEqual(try received().count, n, "Refusing Connect sends nothing")
        paste(link(for: base, key: rotated))
        wait(app.staticTexts["consent-title"], "the connect consent again")
        app.buttons["consent-yes"].tap()
        wait(label(containing: "Connected to " + host + "."), "the connection")
        sent = try requests(since: n)
        XCTAssertEqual(sent.count, 1, "Connect sends one request")
        XCTAssertEqual((sent.first?["headers"] as? [String: Any])?["authorization"] as? String, "Bearer " + rotated)
        wait(label(containing: "ending 1111"), "the new key, by its last four")
        XCTAssertFalse(try screenText().contains("fixture-key"), "The new key is not on screen")
        pass("a pairing link asks before it sends, replaces the key with one request, and never shows the key")

        // A redirect is refused and its target is never contacted.
        let third = try control("redirect=1")["third"] as? Int ?? -1
        any("service-test").tap()
        wait(label(containing: host + " tried to send this request on to localhost:" + (try setting("NAV_THIRD")) + ". This app does not follow redirects, so nothing was sent there."), "the redirect refusal")
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(try control("redirect=0")["third"] as? Int, third, "The redirect target was not contacted")
        pass("a redirect to another host is named and refused, and its target is not contacted")

        // Change service: the old one stays until the new one passes its test, and answers are asked again.
        any("service-change").tap()
        wait(label(containing: "Connecting to another service replaces " + host + ". Questions you answered for it are asked again."), "the change lede")
        try control("other=401")
        n = try received().count
        let others = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(string: try setting("NAV_MOCK") + "__other")!)) as? [[String: Any]])?.count ?? 0
        paste(link(for: otherBase, key: rotated))
        wait(app.staticTexts["consent-title"], "the connect consent for another service")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Connect to " + otherHost)
        app.buttons["consent-yes"].tap()
        wait(label(containing: otherHost + " did not accept this key. If the key was changed, open the new pairing link."), "the key refusal from the other service")
        XCTAssertEqual(try stored()["address"] as? String, base, "Still connected to the first service")
        wait(label(containing: "ending 1111"), "the first service's facts are unchanged")
        _ = others
        try control("other=200")
        paste(link(for: otherBase, key: rotated))
        wait(app.staticTexts["consent-title"], "the connect consent again")
        app.buttons["consent-yes"].tap()
        wait(label(containing: "Connected to " + otherHost + "."), "the other service")
        XCTAssertEqual(try stored()["address"] as? String, otherBase)
        XCTAssertTrue(label(containing: "Name: Other").exists)
        try shot("s2-service-changed")
        pass("a failed change keeps the old service, and a good one replaces it")

        // Consent is keyed by host: Plan on the other service names it.
        app.navigationBars.buttons.firstMatch.tap()
        wait(app.textFields["to"], "Plan")
        typeCoordinates("to", try setting("NAV_TO"))
        typeCoordinates("from", try setting("NAV_FROM"))
        n = try received().count
        app.buttons["Find routes"].tap()
        wait(app.staticTexts["consent-title"], "the route consent")
        wait(label(containing: "Sent to: " + otherHost), "the other service named in the consent")
        app.buttons["consent-no"].tap()
        XCTAssertEqual(try received().count, n, "Refusing sends nothing")
        pass("the route consent names the service it is for")

        // Forget: a confirmation, then nothing is left, and the plan says so.
        app.buttons["your-service"].tap()
        any("service-forget").tap()
        wait(app.alerts["Forget this service"], "the forget confirmation")
        try shot("s2-forget-confirm")
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(label(containing: "ending 1111").exists, "The service stays after Cancel")
        any("service-forget").tap()
        app.alerts.buttons["Forget"].tap()
        wait(label(containing: "Service forgotten."), "the forgotten status")
        held = try stored()
        XCTAssertNil(held["address"] as? String, "No address is left")
        XCTAssertEqual(held["keychain"] as? Bool, false, "No key is left in the Keychain")
        app.navigationBars.buttons.firstMatch.tap()
        wait(app.staticTexts["privacy"], "Plan")
        XCTAssertEqual(app.staticTexts["privacy"].label, "No service is connected, so nothing is sent. No account, ads, analytics or tracking.")
        pass("Forget asks first, then removes the address and the Keychain key, and the plan says no service is connected")

        // The typed form: a short key is refused in words with nothing sent, the field hides the key, and a good entry connects.
        try control("key=fixture&other=200")
        n = try received().count
        any("service-card-connect").tap()
        wait(any("service-toggle"), "the toggle")
        any("service-toggle").tap()
        let keyField = app.secureTextFields["service-key"]
        wait(keyField, "the key field, secure")
        keyField.tap()
        keyField.typeText("abc")
        any("service-connect").tap()
        wait(label(containing: "This key is not complete. Paste it again, or open the pairing link."), "the key shape error")
        XCTAssertEqual(try received().count, n, "A short key sends nothing")
        try shot("s2-service-form-error")
        let addressField = app.textFields["service-address"]
        addressField.tap()
        addressField.typeText("http://" + host + "/rendezvous/?a=1")
        keyField.tap()
        if let value = keyField.value as? String, !value.isEmpty { keyField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count)) }
        keyField.typeText(key)
        any("service-connect").tap()
        wait(label(containing: "Enter the address as setup shows it"), "the address error")
        XCTAssertEqual(try received().count, n, "A bad address sends nothing")
        addressField.tap()
        addressField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
        any("service-connect").tap()
        wait(app.staticTexts["consent-title"], "the connect consent from the form")
        app.buttons["consent-yes"].tap()
        wait(label(containing: "Connected to " + host + "."), "the connection from the form")
        XCTAssertEqual(try requests(since: n).count, 1, "One request")
        pass("a short key and a bad address are refused in words with nothing sent, and the typed form connects")
    }

    /// Stage 4: a pairing link opens the Connect consent naming its host, cold and warm, and waits out guidance.
    func testYourServiceLinks() throws {
        let host = serviceHost
        let base = "http://" + host + "/rendezvous/"
        let key = try setting("NAV_KEY")
        let track = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: try setting("NAV_TRACK")))) as? [String: [[Double]]])
        try control("key=fixture&features=full&info=200&redirect=0")
        let url = try XCTUnwrap(URL(string: link(for: base, key: key)))
        var n = try received().count

        // Cold: the app is not running. The consent names the host and nothing is sent before it.
        app.terminate()
        app.open(url)
        wait(app.staticTexts["consent-title"], "the connect consent, from a cold start", 30)
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Connect to " + host)
        XCTAssertTrue(label(containing: "One request with your service key").exists, "The consent says what is sent")
        XCTAssertEqual(try received().count, n, "A link sends nothing before the consent")
        try shot("s4-consent-link-cold")
        app.buttons["consent-no"].tap()
        wait(label(containing: "Not connected. Nothing was sent."), "the refusal status")
        XCTAssertEqual(try received().count, n, "Refusing sends nothing")

        // Warm: the app is running, on Your service.
        app.open(url)
        wait(app.staticTexts["consent-title"], "the connect consent, with the app running")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Connect to " + host)
        XCTAssertEqual(try received().count, n, "A link sends nothing before the consent")
        app.buttons["consent-no"].tap()
        // Warm again, now on Plan.
        app.navigationBars.buttons.firstMatch.tap()
        wait(app.textFields["to"], "Plan")
        app.open(url)
        wait(app.staticTexts["consent-title"], "the connect consent, from Plan")
        app.buttons["consent-no"].tap()
        XCTAssertEqual(try received().count, n, "Refusing sends nothing")
        // An https link is not opened by the app (no associated domain): only the app's own scheme is.
        pass("an evenway link opens the Connect consent naming the host, cold and warm, and sends nothing")

        // A link that arrives during guidance waits, and opens when guidance ends.
        typeCoordinates("to", try setting("NAV_TO"))
        typeCoordinates("from", try setting("NAV_FROM"))
        app.buttons["Find routes"].tap()
        wait(app.staticTexts["consent-title"], "the route consent")
        app.buttons["consent-yes"].tap()
        wait(app.buttons["Start"], "the routes screen")
        if let start = track["first"]?.first { fix(start) }
        app.buttons["Start"].tap()
        wait(app.staticTexts["consent-title"], "the guidance consent")
        app.buttons["consent-yes"].tap()
        let allow = springboard.alerts.buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        wait(app.buttons["Stop"], "the guidance screen")
        for point in track["first"] ?? [] { fix(point) }
        n = try received().count
        app.open(url)
        wait(any("link-waiting"), "the waiting note")
        XCTAssertEqual(any("link-waiting").label, "A pairing link is waiting. It opens when guidance ends.")
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertFalse(app.staticTexts["consent-title"].exists, "No dialog over guidance")
        XCTAssertEqual(try received().count, n, "Nothing is sent")
        try shot("s4-link-waiting")
        app.buttons["Stop"].tap()
        wait(app.staticTexts["consent-title"], "the connect consent after Stop")
        XCTAssertEqual(app.staticTexts["consent-title"].label, "Connect to " + host)
        app.buttons["consent-no"].tap()
        XCTAssertEqual(try received().count, n, "Nothing was sent")
        pass("a link during guidance waits, says so, and opens its consent after Stop")
    }
}
