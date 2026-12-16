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
}
