import UIKit

// iOS host for the navigation core: three screens wired to the core, consent
// and platform services. It makes no routing or guidance decisions.

// MARK: - Plan

final class PlanController: UIViewController, UITextFieldDelegate {
    private let trip: Trip
    private let toField = UITextField()
    private let fromField = UITextField()
    private let toResults = stack(spacing: 8)
    private let fromResults = stack(spacing: 8)
    private let driveOptions = stack(spacing: 4)
    private let modes = UISegmentedControl(items: ["Car", "Bike", "On foot"])
    private var find: UIButton!
    private let statusLine = status()
    private var pending: [UITextField: DispatchWorkItem] = [:]
    /// Bumped whenever a field is typed in or set, so a late answer cannot overwrite a newer choice.
    private var edits: [UITextField: Int] = [:]

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Navigate"
        view.backgroundColor = .systemBackground
        configure(toField, "to", "Where to?")
        configure(fromField, "from", "From")
        modes.selectedSegmentIndex = 0
        modes.accessibilityLabel = "Travel by"
        modes.addAction(UIAction { [unowned self] _ in
            trip.mode = ["drive", "cycle", "walk"][modes.selectedSegmentIndex]
            driveOptions.isHidden = trip.mode != "drive"
        }, for: .valueChanged)
        for (value, text) in [("tolls", "Avoid tolls"), ("motorways", "Avoid motorways"), ("ferries", "Avoid ferries")] {
            let toggle = UISwitch()
            toggle.isOn = trip.avoid.contains(value)
            toggle.accessibilityLabel = text
            toggle.addAction(UIAction { [unowned self] _ in
                trip.avoid.removeAll { $0 == value }
                if toggle.isOn { trip.avoid.append(value) }
            }, for: .valueChanged)
            let row = UIStackView(arrangedSubviews: [label(text), toggle])
            row.alignment = .center
            row.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            driveOptions.addArrangedSubview(row)
        }
        find = button("Find routes", prominent: true) { [unowned self] in findRoutes() }
        let note = label("Guidance positions stay on this device. Postcodes and routes are requested from \(Service.host) only after you agree: a route request carries its start and destination, which may be your location, and every request reveals your IP address. No account, advertising, analytics or tracking.", style: .footnote, quiet: true)
        note.accessibilityIdentifier = "privacy"
        let credits = label("Town names and postcodes from GeoNames (CC BY 4.0); contains Royal Mail data © Royal Mail copyright and database right 2022. Road routes are calculated by Valhalla from © OpenStreetMap contributors data (ODbL 1.0). App code is MIT licensed.", style: .caption2, quiet: true)
        let headings = ["Where to?", "From", "Travel by"].map { text in
            let heading = label(text, style: .headline)
            heading.accessibilityTraits = .header
            return heading
        }
        modes.setTitleTextAttributes([.font: UIFont.preferredFont(forTextStyle: .body)], for: .normal)
        modes.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        _ = column(stack([
            headings[0], toField, toResults,
            headings[1], fromField,
            button("Use my location") { [unowned self] in useLocation() }, fromResults,
            headings[2], modes, driveOptions,
            find, statusLine, note, credits,
        ]))
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: Trip.paused, object: trip, queue: .main) { [weak self] _ in
                // No location in the background: a pending "Use my location" ends.
                guard let self, trip.session == nil, trip.locator.watching else { return }
                trip.locator.stop()
                statusLine.text = ""
            },
            center.addObserver(forName: Trip.expired, object: trip, queue: .main) { [weak self] _ in
                // A long absence may have dropped a location start.
                guard let self, trip.from == nil, fromField.text?.hasPrefix("Your location at ") == true else { return }
                fromField.text = ""
            },
        ]
    }

    private var observers: [NSObjectProtocol] = []

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    private func configure(_ field: UITextField, _ which: String, _ name: String) {
        field.placeholder = "Town, postcode or coordinates"
        field.accessibilityLabel = name
        field.accessibilityIdentifier = which
        field.borderStyle = .roundedRect
        field.font = UIFont.preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartInsertDeleteType = .no
        field.autocapitalizationType = .words
        field.textContentType = .none
        field.returnKeyType = .done
        field.clearButtonMode = .whileEditing
        field.delegate = self
        field.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        field.addAction(UIAction { [unowned self] _ in
            edits[field, default: 0] += 1
            pending[field]?.cancel()
            let item = DispatchWorkItem { [weak self] in self?.search(field) }
            pending[field] = item
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: item)
        }, for: .editingChanged)
    }

    func textFieldShouldReturn(_ field: UITextField) -> Bool {
        field.resignFirstResponder()
        return true
    }

    private func results(_ field: UITextField) -> UIStackView { field === toField ? toResults : fromResults }

    private func clear(_ list: UIStackView) {
        for view in list.arrangedSubviews { view.removeFromSuperview() }
    }

    private func choose(_ field: UITextField, _ place: Place) {
        edits[field, default: 0] += 1
        if field === toField { trip.to = place } else { trip.from = place }
        field.text = place.name
        clear(results(field))
    }

    private func search(_ field: UITextField) {
        let list = results(field)
        let q = (field.text ?? "").trimmingCharacters(in: .whitespaces)
        if field === toField { trip.to = nil } else { trip.from = nil }
        clear(list)
        guard q.count >= 2 else { return }
        if let area = (try? parsed(NavCore.postcodeArea(q))) as? String {
            list.addArrangedSubview(button("Look up postcode \(q.uppercased())") { [unowned self] in lookUpPostcode(field, area, q) })
            return
        }
        let edit = edits[field, default: 0]
        trip.work.async { [trip] in
            let outcome = Result { try parsed(trip.directory().search(q)) }
            DispatchQueue.main.async { [weak self] in
                guard let self, edits[field, default: 0] == edit else { return }
                clear(list)
                switch outcome {
                case let .failure(error): statusLine.text = error.localizedDescription
                case let .success(value):
                    let hits = value as? [[String: Any]] ?? []
                    if hits.isEmpty { list.addArrangedSubview(label("No match in the local directory.", style: .subheadline)) }
                    for hit in hits {
                        guard let name = hit["name"] as? String, let lat = hit["lat"] as? Double, let lon = hit["lon"] as? Double else { continue }
                        let hint = hit["hint"] as? String ?? ""
                        let option = button(hint.isEmpty ? name : "\(name)\n\(hint)") { [unowned self] in self.choose(field, Place(name: name, lat: lat, lon: lon)) }
                        list.addArrangedSubview(option)
                    }
                }
            }
        }
    }

    private func lookUpPostcode(_ field: UITextField, _ area: String, _ q: String) {
        ask(trip, "postcode", area, refused: { [weak self] in self?.statusLine.text = "Postcode not looked up. Try a town or coordinates." }) { [unowned self] in
            statusLine.text = "Looking up the postcode…"
            let edit = edits[field, default: 0]
            // Unpacking and matching a postcode area is heavy: off the main thread.
            Task.detached { [weak self] in
                let outcome: Result<[[String: Any]], Error>
                do {
                    let pack = try gunzip(await Service.request("postal/\(area).json.gz", limit: 8 << 20))
                    outcome = .success(try parsed(NavCore.postcodeMatch(pack: String(decoding: pack, as: UTF8.self), query: q)) as? [[String: Any]] ?? [])
                } catch { outcome = .failure(error) }
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    guard edits[field, default: 0] == edit else { return statusLine.text = "" }
                    switch outcome {
                    case let .failure(error): statusLine.text = "Postcode lookup failed: \(error.localizedDescription)"
                    case let .success(hits):
                        guard let hit = hits.first, let name = hit["name"] as? String, let lat = hit["lat"] as? Double, let lon = hit["lon"] as? Double else {
                            statusLine.text = "That postcode is not in the list."
                            return
                        }
                        choose(field, Place(name: name, lat: lat, lon: lon))
                        statusLine.text = ""
                    }
                }
            }
        }
    }

    private func useLocation() {
        ask(trip, "location", refused: {}) { [unowned self] in
            trip.locator.permit { [weak self] granted in
                guard let self else { return }
                guard granted else { return statusLine.text = "Precise location is off for Navigate. You can allow it in Settings, or search for a start instead." }
                trip.locator.use(mode: trip.mode)
                statusLine.text = "Finding your position…"
                let edit = edits[fromField, default: 0]
                trip.locator.once { [weak self] point in
                    guard let self else { return }
                    guard edits[fromField, default: 0] == edit else { return statusLine.text = "" }
                    guard let point else { return statusLine.text = "No accurate position available. Search for a start instead." }
                    let now = Date()
                    choose(fromField, Place(name: "Your location at \(clock(now))", lat: point.latitude, lon: point.longitude, at: now))
                    statusLine.text = "Start set to your location."
                }
            }
        }
    }

    /// The chosen points, if both are set and the start is not an old position.
    private func points() -> (from: Place, to: Place)? {
        guard let to = trip.to else {
            statusLine.text = "Choose a destination from the matches first."
            return nil
        }
        guard let from = trip.from else {
            statusLine.text = "Choose a start, or use your location."
            return nil
        }
        if let at = from.at, Date().timeIntervalSince(at) > Limits.staleStart {
            trip.from = nil
            fromField.text = ""
            statusLine.text = "Your location from \(clock(at)) is out of date. Use your location again, or search for a start."
            return nil
        }
        return (from, to)
    }

    private func findRoutes() {
        guard points() != nil else { return }
        ask(trip, "route", refused: { [weak self] in self?.statusLine.text = "No request sent. Routes need a connection to \(Service.host)." }) { [unowned self] in
            // The points may have changed, or aged, while the question was open.
            guard let (from, to) = points() else { return }
            let mode = trip.mode
            var request = "{\"from\":{\"lat\":\(number(from.lat)),\"lon\":\(number(from.lon))},\"to\":{\"lat\":\(number(to.lat)),\"lon\":\(number(to.lon))},\"mode\":\"\(trip.mode)\",\"alternates\":true"
            if trip.mode == "drive", !trip.avoid.isEmpty { request += ",\"avoid\":[" + trip.avoid.map { "\"\($0)\"" }.joined(separator: ",") + "]" }
            request += "}"
            statusLine.text = "Finding routes…"
            find.isEnabled = false
            // Reading a large answer into the core is heavy: off the main thread.
            Task.detached { [weak self, request] in
                let outcome: Result<NavCore.Plan, Error>
                do {
                    let body = NavCore.routeRequest(request)
                    _ = try parsed(body)
                    let bytes = try await Service.request("api/route", body: body, limit: 16 << 20, timeout: 30)
                    outcome = .success(try NavCore.plan(request: request, response: String(decoding: bytes, as: UTF8.self)))
                } catch { outcome = .failure(error) }
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    find.isEnabled = true
                    switch outcome {
                    case let .success(plan):
                        statusLine.text = ""
                        open(plan, to: to, mode: mode)
                    case let .failure(error as Service.Offline):
                        statusLine.text = "\(error.message) Finding a route needs a connection."
                    case let .failure(error):
                        statusLine.text = "No route: \(reason(error))"
                    }
                }
            }
        }
    }

    private func open(_ plan: NavCore.Plan, to: Place, mode: String) {
        trip.closePlan()
        trip.plan = plan
        trip.planTo = to
        trip.planMode = mode
        trip.summary = ((try? parsed(plan.summary())) as? [[String: Any]]) ?? []
        trip.selected = 0
        navigationController?.pushViewController(RoutesController(trip), animated: true)
    }
}

// MARK: - Routes

final class RoutesController: UIViewController {
    private let trip: Trip
    private let heading = label("", style: .title2, bold: true)
    private let options = stack(spacing: 8)
    private var optionButtons: [UIButton] = []
    private let steps = stack(spacing: 8)
    private let statusLine = status()

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Routes"
        navigationItem.largeTitleDisplayMode = .never
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        let directions = label("Directions", style: .headline)
        directions.accessibilityTraits = .header
        _ = column(stack([heading, options, button("Start", prominent: true) { [unowned self] in start() }, statusLine, directions, steps]))
        heading.text = "Routes to \(destination)"
        makeOptions()
        render()
    }

    private var destination: String { trip.planTo?.name ?? "destination" }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Going back to the plan ends this set of routes.
        if isMovingFromParent { trip.closePlan() }
    }

    func stopped(_ message: String = "Guidance stopped. Location is off.") {
        statusLine.text = message
    }

    /// One button per route, made once so a selection keeps VoiceOver's place.
    private func makeOptions() {
        for (i, route) in trip.summary.enumerated() {
            let seconds = route["seconds"] as? Double ?? 0
            let slower = route["slowerSeconds"] as? Double ?? 0
            let via = route["via"] as? [String] ?? []
            var extra: [String] = []
            if slower >= 30 { extra.append("+" + duration(slower / 60)) }
            if !via.isEmpty { extra.append("via " + via.joined(separator: ", ")) }
            var tags = route["reasons"] as? [String] ?? []
            if route["toll"] as? Bool == true { tags.append("Toll") }
            if route["motorway"] as? Bool == true { tags.append("Motorway") }
            if route["ferry"] as? Bool == true { tags.append("Ferry") }
            let lines = [duration(seconds / 60) + " · " + distance(route["metres"] as? Double ?? 0), extra.joined(separator: " · "), tags.joined(separator: " · ")].filter { !$0.isEmpty }
            var config = UIButton.Configuration.plain()
            config.title = lines.joined(separator: "\n")
            config.titleAlignment = .leading
            config.baseForegroundColor = .label
            config.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16)
            config.background.cornerRadius = 10
            let option = UIButton(configuration: config, primaryAction: UIAction { [unowned self] _ in
                trip.selected = i
                render()
            })
            option.contentHorizontalAlignment = .leading
            options.addArrangedSubview(option)
            optionButtons.append(option)
        }
    }

    private func render() {
        guard let plan = trip.plan else { return }
        for (i, option) in optionButtons.enumerated() {
            let chosen = i == trip.selected
            option.configuration?.background.strokeWidth = chosen ? 3 : 1
            option.configuration?.background.strokeColor = chosen ? .tintColor : .separator
            option.accessibilityTraits = chosen ? [.button, .selected] : .button
        }
        for view in steps.arrangedSubviews { view.removeFromSuperview() }
        guard let journey = try? plan.journey(UInt32(trip.selected), name: trip.planTo?.name ?? "Destination"),
              let guide = try? NavCore.guide(journey: journey) else { return }
        defer { guide.close() }
        let info = ((try? guide.info()).flatMap { try? parsed($0) }) as? [String: Any]
        for step in info?["steps"] as? [[String: Any]] ?? [] {
            steps.addArrangedSubview(label("\((step["text"] as? String) ?? "")  \(distance(step["metres"] as? Double ?? 0))", style: .subheadline))
        }
    }

    private func start() {
        guard let plan = trip.plan, let journey = try? plan.journey(UInt32(trip.selected), name: trip.planTo?.name ?? "Destination"),
              (try? parsed(journey)) != nil else { return statusLine.text = "This route cannot be followed." }
        ask(trip, "follow", refused: { [weak self] in self?.statusLine.text = "Location not used. You can still read the directions below." }) { [unowned self] in
            trip.locator.permit { [weak self] granted in
                guard let self else { return }
                guard granted else { return statusLine.text = "Precise location is off for Navigate. You can allow it in Settings, and still read the directions below." }
                trip.locator.use(mode: trip.planMode)
                let session: NavCore.Guide
                do { session = try NavCore.guide(journey: journey) } catch { return statusLine.text = reason(error) }
                trip.stopGuidance()
                trip.session = session
                trip.info = ((try? session.info()).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
                statusLine.text = ""
                navigationController?.pushViewController(GuideController(trip, routes: self), animated: true)
            }
        }
    }
}

// MARK: - Guidance

final class GuideController: UIViewController {
    private let trip: Trip
    private weak var routes: RoutesController?
    private let turnDistance = label("", style: .largeTitle, bold: true)
    private let turnText = label("", style: .title2, bold: true)
    private let then = label("", style: .title3)
    private let eta = label("", style: .title3)
    private let remaining = label("", style: .title3)
    private let statusLine = status()
    private var voiceButton: UIButton!
    private var noFix: DispatchWorkItem?
    /// Following until arrival or Stop, also in the background.
    private var following = true

    init(_ trip: Trip, routes: RoutesController) {
        self.trip = trip
        self.routes = routes
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Guidance"
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.hidesBackButton = true
        view.backgroundColor = .systemBackground
        voiceButton = button(trip.voiceOn ? "Voice on" : "Voice off") { [unowned self] in toggleVoice() }
        let buttons = UIStackView(arrangedSubviews: [voiceButton, button("Stop", prominent: true) { [unowned self] in stop() }])
        buttons.distribution = .fillEqually
        buttons.spacing = 12
        _ = column(stack([turnDistance, turnText, then, eta, remaining, statusLine, buttons]))
        let steps = trip.info["steps"] as? [[String: Any]] ?? []
        turnText.text = steps.first?["text"] as? String
        eta.text = "Arrive about " + clock(Date().addingTimeInterval((trip.info["minutes"] as? Double ?? 0) * 60))
        remaining.text = distance(trip.info["metres"] as? Double ?? 0)
        statusLine.text = "Waiting for your position…"
        trip.following = true
        trip.locator.background(true)
        watch()
        let center = NotificationCenter.default
        // Guidance carries on in the background; the app returning needs nothing
        // unless location was lost meanwhile.
        observers = [
            // Posted before resumed, with guidance already stopped.
            center.addObserver(forName: Trip.expired, object: trip, queue: .main) { [weak self] _ in
                guard let self, following else { return }
                following = false
                noFix?.cancel()
                routes?.stopped("Guidance ended after a long time away. Start again when you are ready.")
                navigationController?.popViewController(animated: false)
            },
            center.addObserver(forName: Trip.resumed, object: trip, queue: .main) { [weak self] _ in
                guard let self, following, trip.session != nil, !trip.locator.watching else { return }
                watch()
            },
        ]
    }

    private var observers: [NSObjectProtocol] = []

    deinit {
        noFix?.cancel()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    private func watch() {
        trip.locator.watch { [weak self] lat, lon, accuracy, time in self?.onFix(lat, lon, accuracy, time) }
        waitForFix()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        navigationController?.interactivePopGestureRecognizer?.isEnabled = false
        UIApplication.shared.isIdleTimerDisabled = true
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        navigationController?.interactivePopGestureRecognizer?.isEnabled = true
        UIApplication.shared.isIdleTimerDisabled = false
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // However the screen was left, guidance and location end with it.
        if isMovingFromParent, trip.session != nil {
            following = false
            noFix?.cancel()
            trip.stopGuidance()
            routes?.stopped()
        }
    }

    /// The VoiceOver escape gesture stops guidance, as the Stop button does.
    override func accessibilityPerformEscape() -> Bool {
        stop()
        return true
    }

    /// Show the next instruction, and have VoiceOver read it when it changes.
    private func instruct(_ text: String?) {
        guard turnText.text != text else { return }
        turnText.text = text
        if let text, UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .announcement, argument: text) }
    }

    private func waitForFix() {
        noFix?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.statusLine.text = "Waiting for a fresh position. Directions are still listed after you stop." }
        noFix = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: item)
    }

    private func say(_ text: String) {
        if trip.voiceOn { trip.voice.say(text) }
    }

    private func onFix(_ lat: Double, _ lon: Double, _ accuracy: Double, _ time: Double) {
        // A fix still queued when location stopped is ignored.
        guard let session = trip.session, trip.locator.watching else { return }
        guard time.isFinite, abs(Date().timeIntervalSince1970 * 1000 - time) <= 20_000 else { return statusLine.text = "Waiting for a fresh position." }
        waitForFix()
        guard let out = (try? session.fix(lat: lat, lon: lon, accuracy: accuracy, time: time)).flatMap({ try? parsed($0) }) as? [String: Any],
              let state = out["state"] as? String else { return statusLine.text = "Waiting for a fresh position." }
        switch state {
        case "uncertain":
            statusLine.text = "Low accuracy. Waiting for a clearer position."
            if out["prompt"] != nil { say("Waiting for a clearer position.") }
        case "away":
            let direction = out["direction"] as? String ?? "back"
            turnDistance.text = "Off route"
            instruct("Head \(direction) to rejoin the route.")
            then.text = ""
            statusLine.text = "Head back to the route. A new route is not available in this version."
            if out["deviation"] as? Bool == true { say("Off route. Head \(direction) to rejoin.") }
        default:
            let until = out["until"] as? Double ?? 0
            turnDistance.text = until > 0 ? distance(until) : ""
            instruct(out["text"] as? String)
            then.text = ((out["next"] as? [String: Any])?["text"] as? String).map { "Then " + $0 } ?? ""
            eta.text = "Arrive about " + clock(Date().addingTimeInterval((out["minutes"] as? Double ?? 0) * 60))
            remaining.text = distance(out["remaining"] as? Double ?? 0) + " left"
            statusLine.text = ""
            if out["prompt"] != nil, let speech = out["speech"] as? String { say(speech) }
            if state == "arrived" { arrive() }
        }
    }

    private func arrive() {
        following = false
        trip.following = false
        trip.locator.stop()
        trip.locator.background(false)
        trip.endedAway()
        noFix?.cancel()
        let gap = trip.info["endGap"] as? Double ?? 0
        turnDistance.text = "Arrived"
        instruct(gap > 0 ? "The road ends about \(Int(gap)) m from the destination. Check the way in." : "You have arrived.")
        then.text = ""
        statusLine.text = "Location stopped. Your position was not sent while you followed the route."
        UIApplication.shared.isIdleTimerDisabled = false
        say("You have arrived.")
    }

    private func stop() {
        following = false
        noFix?.cancel()
        trip.stopGuidance()
        routes?.stopped()
        navigationController?.popViewController(animated: true)
    }

    private func toggleVoice() {
        if trip.voiceOn {
            trip.voiceOn = false
            trip.voice.stop()
            voiceButton.configuration?.title = "Voice off"
            return
        }
        guard trip.voice.usable else {
            voiceButton.configuration?.title = "No English voice"
            statusLine.text = "This device has no English voice installed, so directions stay on screen."
            return
        }
        trip.voiceOn = true
        voiceButton.configuration?.title = "Voice on"
    }
}
