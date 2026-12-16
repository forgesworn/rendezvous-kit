#if DEBUG
import UIKit

/// The debug state gallery, for check builds only: the whole file is compiled
/// out of Release. The UI test launches with `-NavGallery <state>` and the
/// fixture file's path in NAV_GALLERY. Every state is made by giving fixture
/// bytes to the real core: a route response to `NavCore.plan`, positions to a
/// `NavCore.Guide` through the guide screen. It never touches `Locator` or the
/// network, and it never sets text on a view.
enum Gallery {
    static func run(_ trip: Trip, _ navigation: UINavigationController) {
        guard let state = UserDefaults.standard.string(forKey: "NavGallery"),
              let path = ProcessInfo.processInfo.environment["NAV_GALLERY"],
              let bytes = FileManager.default.contents(atPath: path),
              let data = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any] else { return }
        // This simulator ignores a change of system appearance, so the walk asks for dark of the window
        // itself. Colours resolve exactly as under the system setting.
        if UserDefaults.standard.string(forKey: "NavGalleryStyle") == "dark" { navigation.view.window?.overrideUserInterfaceStyle = .dark }
        // Sheets cannot present until the window has appeared.
        DispatchQueue.main.async { build(state, data, trip, navigation) }
    }

    private static func build(_ state: String, _ data: [String: Any], _ trip: Trip, _ navigation: UINavigationController) {
        let names = data["names"] as! [String: String]
        let places = data["places"] as! [String: [String: Any]]
        let routes = data["routes"] as! [String: [String: Any]]
        let fixes = data["fixes"] as! [String: [[String: Any]]]
        guard let planScreen = navigation.viewControllers.first as? PlanController else { return }
        trip.mode = "drive"
        trip.allowed.removeAll()
        // Every state starts with no saved route, so one state's card never shows in another.
        try? Saved.forget()
        trip.offline = false
        trip.refreshSaved()

        func json(_ value: Any) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self) }

        /// Routes for a fixture, opened as the plan screen would after a request.
        func plan(_ key: String, to name: String = names["to"]!) -> RoutesController {
            let route = routes[key]!
            let made = try! NavCore.plan(request: json(route["request"]!), response: json(route["response"]!))
            let from = Place(name: names["from"]!, lat: places["castle"]!["lat"] as! Double, lon: places["castle"]!["lon"] as! Double)
            let to = Place(name: name, lat: places["senedd"]!["lat"] as! Double, lon: places["senedd"]!["lon"] as! Double)
            trip.from = from
            trip.to = to
            planScreen.open(made, to: to, from: from, mode: "drive", animated: false)
            navigation.view.layoutIfNeeded()
            return navigation.topViewController as! RoutesController
        }

        let answers = data["answers"] as! [String: Any]
        /// The walks plan with both walks checked, from the router's fixture answers.
        func walks() -> RoutesController {
            let screen = plan("walks")
            try! trip.tookWalk(trip.plan!, 0, .walk, json(answers["walk"]!))
            try! trip.tookWalk(trip.plan!, 0, .firstWalk, json(answers["firstWalk"]!))
            screen.walked(.firstWalk)
            return screen
        }

        func guide(_ key: String, _ list: String, stage: NavCore.Stage? = nil, then after: ((GuideController) -> Void)? = nil) {
            let routesScreen = key == "walks" ? walks() : plan(key)
            let journey = try! made(trip, name: names["to"]!)
            let sequence = fixes[list] ?? []
            // The routes screen must have appeared before guidance covers it: UIKit ends a
            // screen that is covered before it ever showed, and that would close the plan.
            func start(_ attempt: Int) {
                guard routesScreen.view.window != nil, routesScreen.viewIfLoaded?.superview != nil, attempt >= 3 else {
                    if attempt < 60 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { start(attempt + 1) } }
                    return
                }
                routesScreen.begin(journey, gallery: true, stage: stage)
                feed(0)
            }
            // The push completes a turn later; the fixes go in once the guide screen has laid out.
            func feed(_ attempt: Int) {
                guard let guide = navigation.topViewController as? GuideController, guide.isViewLoaded, guide.view.window != nil else {
                    if attempt < 60 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { feed(attempt + 1) } }
                    return
                }
                guide.view.layoutIfNeeded()
                let now = Date().timeIntervalSince1970 * 1000
                // Each fix is a little older than the next, so none is rejected as stale.
                for (i, f) in sequence.enumerated() {
                    guide.onFix(f["lat"] as! Double, f["lon"] as! Double, f["accuracy"] as! Double, now - Double(sequence.count - 1 - i) * 400)
                }
                after?(guide)
            }
            start(0)
        }

        /// A route saved from the fixture plan, as the Save button would write it.
        func saved(offline: Bool = false) {
            let route = routes["routes-2"]!
            let made = try! NavCore.plan(request: json(route["request"]!), response: json(route["response"]!))
            try! Saved.write(try! made.journey(0, name: names["to"]!))
            made.close()
            trip.offline = offline
            trip.refreshSaved()
        }

        /// The two shared traffic files from the fixtures, and the time they were built at.
        func trafficFixtures() -> (now: Double, apply: (Trip) -> Void) {
            let files = data["traffic"] as! [String: Any]
            let now = files["now"] as! Double
            return (now, { $0.galleryTraffic(wales: json(files["wales"]!), scotland: json(files["scotland"]!), at: now) })
        }

        func consent(_ kind: String, _ arg: String?, over screen: UIViewController) {
            screen.present(ConsentSheet(disclosure(kind, arg), yes: {}, no: {}), animated: false)
        }

        switch state {
        case "plan": break
        case "plan-matches": planScreen.type("Card", into: "to")
        // Landmarks from the built-in lists, ranked near the chosen start, with their credit.
        case "plan-places":
            planScreen.chooseStart(Place(name: names["from"]!, lat: places["castle"]!["lat"] as! Double, lon: places["castle"]!["lon"] as! Double))
            planScreen.type("Cardiff C", into: "to")
        case "plan-error": planScreen.findRoutes()
        case "consent-route": consent("route", nil, over: planScreen)
        case "consent-follow": consent("follow", nil, over: plan("routes-2"))
        case "consent-postcode": consent("postcode", "CF", over: planScreen)
        case "consent-location": consent("location", nil, over: planScreen)
        case "consent-reroute": consent("reroute", nil, over: planScreen)
        case "consent-walk": consent("walk", "127", over: plan("walks"))
        case "plan-saved": saved(); planScreen.galleryScrollToEnd()
        case "plan-offline-saved": saved(offline: true)
        case "consent-save": saved(); consent("save", trip.saved?.name, over: plan("routes-2"))
        case "routes-saved": saved(); planScreen.openSaved(animated: false); navigation.view.layoutIfNeeded()
        case "delete-confirm": saved(); planScreen.galleryScrollToEnd(); planScreen.confirmDelete()
        case "consent-traffic": consent("traffic", nil, over: plan("routes-2"))
        // The map picker: the whole country first, then aimed at the Senedd, close enough to use.
        case "picker-wide": planScreen.pick("to", centre: nil, across: 6000)
        case "picker-ready":
            planScreen.chooseStart(Place(name: names["from"]!, lat: places["castle"]!["lat"] as! Double, lon: places["castle"]!["lon"] as! Double))
            planScreen.pick("to", centre: (lat: places["senedd"]!["lat"] as! Double, lon: places["senedd"]!["lon"] as! Double), across: 2500)
        case "consent-lists":
            planScreen.type("Wales Millennium Centre", into: "to")
            consent("lists", nil, over: planScreen)
        case "routes-traffic": _ = plan("routes-2"); trafficFixtures().apply(trip)
        // Judged once inside the Welsh reports' lifetime, then again past it, as the device would.
        case "routes-traffic-stale": _ = plan("routes-2"); let f = trafficFixtures(); f.apply(trip); trip.galleryLater(at: f.now + 21 * 60_000)
        case "routes-1": _ = plan("routes-1")
        case "routes-2": _ = plan("routes-2")
        case "routes-3": _ = plan("routes-3", to: names["toLong"]!)
        case "routes-gap": _ = plan("gap")
        case "routes-walks": _ = walks()
        case "guide-waiting": guide("routes-2", "waiting")
        case "guide-following": guide("routes-2", "following")
        case "guide-then": guide("routes-2", "then")
        case "guide-roundabout": guide("routes-2", "roundabout")
        case "guide-lanes": guide("lanes", "lanes")
        case "guide-uncertain": guide("routes-2", "uncertain")
        case "guide-away": guide("routes-2", "away")
        case "guide-rerouting": guide("routes-2", "away") { $0.galleryReroute(nil) }
        case "guide-rerouted": guide("routes-2", "away") { $0.galleryReroute(json(answers["rerouted"]!)) }
        case "guide-arrived": guide("routes-2", "arrived")
        case "guide-arrived-gap": guide("gap", "arrived")
        case "guide-first-walk-end": guide("walks", "firstWalkEnd")
        case "guide-road-end": guide("walks", "arrived", stage: .road)
        case "privacy": navigation.pushViewController(PrivacyController(), animated: false)
        default: fatalError("Unknown gallery state \(state)")
        }
    }

    /// The selected option of the open plan, as a journey for the guide.
    private static func made(_ trip: Trip, name: String) throws -> String {
        try trip.plan!.journey(UInt32(trip.selected), name: name)
    }
}
#endif
