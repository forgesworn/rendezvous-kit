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
        // The gallery shows fixtures: a service at an example host, held in memory and never stored.
        let serviceData = data["service"] as! [String: Any]
        func serviceInfo(_ which: String, host: String = "nav.example.org") -> ServiceInfo {
            try! ServiceRules.readInfo(JSONSerialization.data(withJSONObject: serviceData[which]!), host: host)
        }
        func connectedAs(_ which: String, host: String = "nav.example.org") {
            Service.inject(URL(string: "https://\(host)/rendezvous/"), "fixture-key-do-not-use-00000000000000000000", serviceInfo(which, host: host), serviceData["now"] as! Double)
        }
        func noService() { Service.inject(nil, nil, nil) }
        // Every state starts with the service card at the top, as on a first run.
        UserDefaults.standard.removeObject(forKey: "cardMoved")
        connectedAs("full")
        planScreen.renderService()
        trip.mode = "drive"
        trip.seam = nil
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

        func consent(_ kind: String, _ arg: String?, extra: [String: Any] = [:], over screen: UIViewController) {
            screen.present(ConsentSheet(disclosure(kind, arg, extra: extra), yes: {}, no: {}), animated: false)
        }

        // MARK: Trips with stops, from the fixtures' bayStops: each leg's request and the router's answers.
        let tripData = data["stops"] as! [String: Any]
        let legData = tripData["legs"] as! [[String: Any]]
        let stopNames = tripData["names"] as! [String]
        let tripStays = tripData["stays"] as! [Int]
        let routerErrors = tripData["errors"] as! [String: [String: Any]]
        func latlon(_ any: Any?) -> (Double, Double) {
            let d = any as! [String: Any]
            return (d["lat"] as! Double, d["lon"] as! Double)
        }
        /// The trip's places: the start, the two stops and the destination (or the long-named one).
        func tripPlaces(long: Bool = false) -> [Place] {
            let pins = [latlon((legData[0]["request"] as! [String: Any])["from"]), latlon((legData[0]["request"] as! [String: Any])["to"]),
                        latlon((legData[1]["request"] as! [String: Any])["to"]), latlon((legData[2]["request"] as! [String: Any])["to"])]
            let called = [names["from"]!, stopNames[0], stopNames[1], long ? names["toLong"]! : stopNames[2]]
            return zip(called, pins).map { Place(name: $0, lat: $1.0, lon: $1.1) }
        }
        /// The trip as the planner makes it: each leg's plan from its fixture answer, leg 1's walks checked, copied into the core's trip.
        func tripItinerary(legs n: Int = 3, walks: Bool = true, long: Bool = false, stays: [Int]? = nil) -> Itinerary {
            let p = tripPlaces(long: long)
            let it = Itinerary(core: try! NavCore.trip(), from: p[0], stops: Array(p[1..<n]), to: p[n], stays: Array((stays ?? tripStays).prefix(n - 1)), mode: "drive")
            for k in 0..<n {
                let plan = try! NavCore.plan(request: json(legData[k]["request"]!), response: json(legData[k]["response"]!))
                if k == 0, walks {
                    _ = try! plan.walk(0, stage: .walk, response: json(legData[0]["walk"]!))
                    _ = try! plan.walk(0, stage: .firstWalk, response: json(legData[0]["firstWalk"]!))
                }
                try! it.append(plan, from: p[k], to: p[k + 1])
            }
            return it
        }
        func tripScreen(_ it: Itinerary) -> TripController {
            planScreen.openTrip(it, animated: false)
            navigation.view.layoutIfNeeded()
            return navigation.topViewController as! TripController
        }
        /// Which leg a request body asks for, by both its ends.
        func legIndex(_ body: String) -> Int? {
            guard let sent = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any],
                  let at = sent["locations"] as? [[String: Any]], at.count == 2 else { return nil }
            let near = { (a: [String: Any], b: (Double, Double)) in abs((a["lat"] as! Double) - b.0) < 1e-4 && abs((a["lon"] as! Double) - b.1) < 1e-4 }
            return legData.firstIndex { leg in
                let request = leg["request"] as! [String: Any]
                return near(at[0], latlon(request["from"])) && near(at[1], latlon(request["to"]))
            }
        }
        /// The router's answers to the legs, for the trip request's seam; one leg can be refused or held back for good.
        func legSeam(fail: Int? = nil, hold: Int? = nil) -> (String) async -> (status: Int, data: Data) {
            { body in
                guard let k = legIndex(body) else { return (404, Data()) }
                if hold == k {
                    try? await Task.sleep(nanoseconds: 3_600_000_000_000)
                    return (503, Data())
                }
                if fail == k, let refusal = routerErrors["noPath"] { return (refusal["status"] as! Int, Data(json(refusal["body"]!).utf8)) }
                return (200, Data(json(legData[k]["response"]!).utf8))
            }
        }
        /// Plan filled in as a person would: the start and destination chosen, and the stops added in order.
        func fillTrip(stops count: Int = 2, emptySecond: Bool = false) {
            let p = tripPlaces()
            planScreen.chooseStart(p[0])
            planScreen.chooseDestination(p[3])
            let stays = [20, 0, 10, 5]
            for i in 0..<count {
                // Four stops repeat the two places, never the same one twice running.
                let place = i % 2 == 0 ? p[1] : p[2]
                planScreen.addStop(emptySecond && i == 1 ? nil : place, stay: stays[i])
            }
        }
        /// Follow a part of the trip with fixes along its stage's own path, which the core gives; `fraction` of the way,
        /// or all of it and its end when `arrive`, then `after`.
        func guideTrip(_ it: Itinerary, part: Int, stage: NavCore.Stage, fraction: Double = 0.4, arrive: Bool = false, stray: Bool = false, then after: ((GuideController) -> Void)? = nil) {
            let screen = tripScreen(it)
            let record = try! it.record()
            func start(_ attempt: Int) {
                guard screen.view.window != nil, attempt >= 3 else {
                    if attempt < 60 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { start(attempt + 1) } }
                    return
                }
                screen.beginTrip(trip, record: record, part: part, stage: stage, gallery: true)
                feed(0)
            }
            func feed(_ attempt: Int) {
                guard let guide = navigation.topViewController as? GuideController, guide.isViewLoaded, guide.view.window != nil else {
                    if attempt < 60 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { feed(attempt + 1) } }
                    return
                }
                guide.view.layoutIfNeeded()
                let path = trip.info["path"] as? [[Double]] ?? []
                let upTo = arrive ? path.count : max(2, Int(Double(path.count) * fraction))
                let step = max(1, upTo / 50)
                var points = Array(stride(from: 0, to: upTo, by: step).map { path[$0] })
                if arrive, let end = path.last { points += [end, end, end] }
                if stray, let last = points.last {
                    // Well east of the road, as the single route's off-route state is.
                    points += (0..<6).map { [last[0], last[1] + (250 + Double($0) * 10) / 69000] }
                }
                let now = Date().timeIntervalSince1970 * 1000
                for (i, f) in points.enumerated() {
                    guide.onFix(f[0], f[1], i >= points.count - 3 && arrive ? 4 : 5, now - Double(points.count - 1 - i) * 400)
                }
                after?(guide)
            }
            start(0)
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
        // Trips with stops
        case "plan-stops": fillTrip()
        case "plan-stops-full": fillTrip(stops: 4)
        case "plan-stops-error": fillTrip(emptySecond: true); planScreen.findRoutes()
        case "consent-stops": fillTrip(); planScreen.findRoutes()
        case "plan-stops-finding":
            fillTrip(); trip.seam = legSeam(hold: 1); planScreen.galleryFindTrip()
        case "plan-stops-failed":
            fillTrip(); trip.seam = legSeam(fail: 1); planScreen.galleryFindTrip()
        case "plan-stops-cancelled":
            fillTrip(); trip.seam = legSeam(hold: 1); planScreen.galleryFindTrip()
            // Once leg 1 has been answered and leg 2 is pending.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { planScreen.galleryCancel() }
        case "routes-stops": _ = tripScreen(tripItinerary())
        case "routes-stops-traffic", "routes-stops-traffic-leg":
            // The two shared files from the fixtures, judged for each leg by its own plan; leg 1's view lists its report.
            _ = tripScreen(tripItinerary())
            let files = tripData["traffic"] as! [String: Any]
            trip.galleryTraffic(wales: json(files["wales"]!), scotland: json(files["scotland"]!), at: files["now"] as! Double)
            navigation.view.layoutIfNeeded()
            if state == "routes-stops-traffic-leg" {
                let leg = RoutesController(trip, leg: 0)
                navigation.pushViewController(leg, animated: false)
                navigation.view.layoutIfNeeded()
                leg.galleryShowTraffic()
            }
        case "routes-stops-leg", "routes-stops-leg-walk":
            // Leg 2, its walks unchecked: the final walk is offered, and no first walk.
            _ = tripScreen(tripItinerary())
            let leg = RoutesController(trip, leg: 1)
            navigation.pushViewController(leg, animated: false)
            navigation.view.layoutIfNeeded()
            if state == "routes-stops-leg-walk" { leg.galleryShowWalks() }
        case "consent-walk-stop":
            _ = tripScreen(tripItinerary())
            let leg = RoutesController(trip, leg: 1)
            navigation.pushViewController(leg, animated: false)
            navigation.view.layoutIfNeeded()
            consent("walk", "42", extra: ["where": "stop 2"], over: leg)
        case "routes-stops-stopped":
            guideTrip(tripItinerary(), part: 1, stage: .road, fraction: 0.3) { $0.galleryStop() }
        case "consent-save-stops":
            saved()
            tripScreen(tripItinerary()).gallerySave()
        case "plan-saved-stops", "plan-offline-saved-stops", "routes-saved-stops", "delete-confirm-stops":
            try! Saved.write(record: try! tripItinerary().record())
            trip.offline = state == "plan-offline-saved-stops"
            trip.refreshSaved()
            if state == "plan-saved-stops" { planScreen.galleryScrollToEnd() }
            if state == "routes-saved-stops" { planScreen.openSaved(animated: false); navigation.view.layoutIfNeeded() }
            if state == "delete-confirm-stops" { planScreen.galleryScrollToEnd(); planScreen.confirmDelete() }
        // The first stop's leg, near its end, with no ferry ahead, so the core gives the minutes after it.
        case "guide-stop-leg": guideTrip(tripItinerary(legs: 2), part: 0, stage: .walk, fraction: 0.5)
        case "guide-stop-end": guideTrip(tripItinerary(), part: 0, stage: .walk, arrive: true)
        case "guide-stop-end-gap": guideTrip(tripItinerary(), part: 1, stage: .road, arrive: true)
        case "guide-stop-end-gap-long": guideTrip(tripItinerary(long: true, stays: [20, 20]), part: 1, stage: .road, arrive: true)
        case "guide-trip-arrived": guideTrip(tripItinerary(), part: 2, stage: .road, arrive: true)
        case "consent-reroute-stop":
            guideTrip(tripItinerary(), part: 1, stage: .road, fraction: 0.4, stray: true) { $0.galleryAskReroute() }
        case "privacy": navigation.pushViewController(PrivacyController(), animated: false)
        // Your service: no service, the typed form, each state of a connected one, and the questions asked about it.
        case "privacy-no-service": noService(); navigation.pushViewController(PrivacyController(), animated: false)
        case "plan-no-service": noService(); planScreen.renderService()
        case "plan-no-service-moved": noService(); UserDefaults.standard.set(true, forKey: "cardMoved"); planScreen.renderService()
        case "plan-no-service-find": noService(); planScreen.findRoutes()
        case "plan-no-service-saved": noService(); saved(); planScreen.renderService()
        case "plan-no-service-postcode": noService(); planScreen.type("CF10 3NQ", into: "to")
        case "plan-postcode-not-offered": connectedAs("partial"); planScreen.type("CF10 3NQ", into: "to")
        case "plan-key-refused": Service.refused = true; planScreen.renderService()
        case "routes-saved-no-service": saved(); planScreen.openSaved(animated: false); navigation.view.layoutIfNeeded(); noService()
        case "guide-away-no-service": noService(); guide("routes-2", "away")
        case "routes-traffic-wales": connectedAs("partial"); _ = plan("routes-2")
        case "routes-no-traffic": connectedAs("none"); _ = plan("routes-2")
        case "consent-traffic-wales": connectedAs("partial"); consent("traffic", nil, over: plan("routes-2"))
        case "service-none", "service-form", "service-form-error", "service-form-address", "service-clipboard", "service-form-keyboard":
            noService()
            let screen = planScreen.openService(animated: false)!
            navigation.view.layoutIfNeeded()
            switch state {
            case "service-form": screen.gallery(form: true)
            case "service-form-error": screen.gallery(form: true, error: ServiceRules.text(.keyShape))
            case "service-form-address": screen.gallery(form: true, error: ServiceRules.text(.https), address: "http://nav.example.org/rendezvous/")
            case "service-clipboard": screen.gallery(status: "The clipboard has no pairing link. Copy it from your service's setup, or enter the address and key.")
            case "service-form-keyboard": screen.gallery(form: true); screen.galleryFocusKey()
            default: break
            }
        case "service-connected", "service-partial", "service-stale", "service-long", "service-tested", "service-test-failed", "service-change", "forget-confirm":
            switch state {
            case "service-partial": connectedAs("partial")
            case "service-stale": connectedAs("stale")
            case "service-long": connectedAs("long", host: "navigation-service.home-lab.example.org")
            default: break
            }
            let screen = planScreen.openService(animated: false)!
            navigation.view.layoutIfNeeded()
            switch state {
            case "service-tested": screen.gallery(status: "Connected. Checked at 14:05.")
            case "service-test-failed": screen.gallery(status: "nav.example.org did not accept this key. If the key was changed, open the new pairing link.", failed: true)
            case "service-change": screen.gallery(change: true)
            case "forget-confirm": screen.confirmForget()
            default: break
            }
        case "consent-connect": noService(); consent("connect", "nav.example.org|", over: planScreen)
        case "consent-connect-replace": consent("connect", "nav.example.org|navigation-service.home-lab.example.org", over: planScreen)
        default: fatalError("Unknown gallery state \(state)")
        }
    }

    /// The selected option of the open plan, as a journey for the guide.
    private static func made(_ trip: Trip, name: String) throws -> String {
        try trip.plan!.journey(UInt32(trip.selected), name: name)
    }
}
#endif
