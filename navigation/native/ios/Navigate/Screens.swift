import UIKit

// iOS host for the navigation core: the screens wired to the core, consent
// and platform services. It makes no routing or guidance decisions.

/// How a screen is laid out for its size: one column, two columns (a phone on
/// its side), or a list pane beside the map (iPad and wide windows).
enum Shape {
    case single, columns, split

    init(_ size: CGSize) {
        if size.width >= 840 && size.height >= 480 { self = .split }
        else if size.width > size.height && size.height < 480 { self = .columns }
        else { self = .single }
    }
}

// MARK: - Plan

final class PlanController: UIViewController, UITextFieldDelegate {
    private let trip: Trip
    private let toField = FieldView()
    private let fromField = FieldView()
    private let toResults = stack(spacing: 4)
    private let fromResults = stack(spacing: 4)
    /// Beside the map the title is this heading in the list, not the navigation bar's.
    private let splitHeading = label("Where to?", style: .largeTitle, bold: true)
    private let toError = label("", style: .footnote)
    private let fromError = label("", style: .footnote)
    private let driveOptions = stack(spacing: 8)
    private let modes = UISegmentedControl(items: ["Car", "Bike", "On foot"])
    private var find: UIButton!
    private let statusLine = status()
    private var pending: [UITextField: DispatchWorkItem] = [:]
    /// Bumped whenever a field is typed in or set, so a late answer cannot overwrite a newer choice.
    private var edits: [UITextField: Int] = [:]
    private let a = stack(spacing: 8)
    private let b = stack(spacing: 12)
    private let outer = UIStackView()
    private let scroll = UIScrollView()
    private let map = RouteMapView()
    /// The saved route's card, or the note that it could not be read.
    private let savedBox = stack(spacing: 8)
    private var shape: Shape?
    private var scrollTrailing: NSLayoutConstraint!
    private var scrollWidth: NSLayoutConstraint!
    private var side: [NSLayoutConstraint] = []

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Where to?"
        navigationItem.largeTitleDisplayMode = .always
        view.backgroundColor = .systemBackground
        configure(toField, "to", "Destination")
        configure(fromField, "from", "From")
        modes.selectedSegmentIndex = ["drive", "cycle", "walk"].firstIndex(of: trip.mode) ?? 0
        modes.accessibilityLabel = "Travel by"
        modes.selectedSegmentTintColor = Palette.accentContainer
        // Segment titles cannot wrap, so they stop growing at 28 pt rather than truncate at accessibility sizes.
        let segmentFont = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 28)
        modes.setTitleTextAttributes([.font: segmentFont, .foregroundColor: UIColor.label], for: .normal)
        modes.setTitleTextAttributes([.font: segmentFont, .foregroundColor: UIColor.label], for: .selected)
        modes.apportionsSegmentWidthsByContent = true
        modes.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        modes.addAction(UIAction { [unowned self] _ in
            trip.mode = ["drive", "cycle", "walk"][modes.selectedSegmentIndex]
            driveOptions.isHidden = trip.mode != "drive"
        }, for: .valueChanged)
        let chips = UIStackView()
        chips.spacing = 8
        for (value, text) in [("tolls", "Tolls"), ("motorways", "Motorways"), ("ferries", "Ferries")] {
            var config = UIButton.Configuration.bordered()
            config.title = text
            config.cornerStyle = .capsule
            config.baseForegroundColor = .label
            config.baseBackgroundColor = .clear
            let chip = UIButton(configuration: config)
            chip.changesSelectionAsPrimaryAction = true
            chip.isSelected = trip.avoid.contains(value)
            chip.accessibilityLabel = "Avoid \(text)"
            chip.configurationUpdateHandler = { button in
                button.configuration?.image = button.isSelected ? UIImage(systemName: "checkmark") : nil
                button.configuration?.background.backgroundColor = button.isSelected ? Palette.accentContainer : .clear
                button.configuration?.background.strokeColor = button.isSelected ? Palette.accent : Palette.outline
                button.configuration?.background.strokeWidth = button.isSelected ? 2 : 1
                button.accessibilityValue = button.isSelected ? "On" : "Off"
            }
            chip.addAction(UIAction { [unowned self] _ in
                trip.avoid.removeAll { $0 == value }
                if chip.isSelected { trip.avoid.append(value) }
            }, for: .valueChanged)
            chip.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            chips.addArrangedSubview(chip)
        }
        chips.addArrangedSubview(UIView())
        driveOptions.addArrangedSubview(heading("Avoid"))
        driveOptions.addArrangedSubview(chips)
        driveOptions.isHidden = trip.mode != "drive"
        find = primaryButton("Find routes") { [unowned self] in findRoutes() }
        find.accessibilityIdentifier = "find"
        let note = label("Postcodes, routes, traffic reports and the full place lists are requested from \(Service.host) only after you agree, and each request shows \(Service.host) your IP address. No account, ads, analytics or tracking.", style: .footnote, quiet: true)
        note.accessibilityIdentifier = "privacy"
        for e in [toError, fromError] { e.textColor = Palette.danger; e.isHidden = true }
        let fromHeading = heading("From")
        splitHeading.accessibilityTraits = .header
        splitHeading.isHidden = true
        a.addArrangedSubview(splitHeading); a.setCustomSpacing(16, after: splitHeading)
        let pickTo = plainButton("Choose on the map") { [unowned self] in pick(toField) }
        pickTo.accessibilityIdentifier = "pick-to"
        let pickFrom = plainButton("Choose on the map") { [unowned self] in pick(fromField) }
        pickFrom.accessibilityIdentifier = "pick-from"
        a.addArrangedSubview(toField); a.addArrangedSubview(toError); a.addArrangedSubview(toResults); a.addArrangedSubview(pickTo)
        a.setCustomSpacing(20, after: pickTo)
        a.addArrangedSubview(fromHeading); a.addArrangedSubview(fromField); a.addArrangedSubview(fromError); a.addArrangedSubview(fromResults)
        a.addArrangedSubview(secondaryButton("Use my location") { [unowned self] in useLocation() })
        a.addArrangedSubview(pickFrom)
        b.addArrangedSubview(heading("Travel by")); b.addArrangedSubview(modes); b.addArrangedSubview(driveOptions)
        b.addArrangedSubview(find); b.addArrangedSubview(statusLine); b.addArrangedSubview(note)
        renderSaved()
        b.addArrangedSubview(plainButton("Privacy and data") { [unowned self] in navigationController?.pushViewController(PrivacyController(), animated: true) })
        outer.axis = .vertical
        outer.spacing = 24
        outer.addArrangedSubview(a)
        outer.addArrangedSubview(b)
        scroll.alwaysBounceVertical = true
        scroll.keyboardDismissMode = .interactive
        scroll.contentInsetAdjustmentBehavior = .always
        for v in [scroll, map, outer] { v.translatesAutoresizingMaskIntoConstraints = false }
        view.addSubview(map)
        view.addSubview(scroll)
        scroll.addSubview(outer)
        scrollTrailing = scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        scrollWidth = scroll.widthAnchor.constraint(equalToConstant: 420)
        side = [outer.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
                outer.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16)]
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scrollTrailing,
            outer.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 8),
            outer.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            map.topAnchor.constraint(equalTo: view.topAnchor),
            map.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            map.leadingAnchor.constraint(equalTo: scroll.trailingAnchor),
            map.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ] + side)
        map.data = MapData(land: true)
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: Trip.paused, object: trip, queue: .main) { [weak self] _ in
                // No location in the background: a pending "Use my location" ends.
                guard let self, trip.session == nil, trip.locator.watching else { return }
                trip.locator.stop()
                statusLine.text = ""
            },
            center.addObserver(forName: Trip.savedChanged, object: trip, queue: .main) { [weak self] _ in
                guard let self else { return }
                renderSaved()
                // Offline at launch, with a saved route: say so, unless something else is being said.
                if trip.saved != nil, trip.offline, statusLine.text?.isEmpty ?? true { statusLine.text = "You are offline. Your saved route works; a new route needs a connection." }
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

    private func savedDate(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM yyyy"
        return f.string(from: date)
    }

    /// The saved route on Plan: under the heading when offline, else below the status line.
    private func renderSaved() {
        savedBox.removeFromSuperview()
        for view in savedBox.arrangedSubviews { view.removeFromSuperview() }
        let saved = trip.saved
        guard saved != nil || trip.savedLost else { return }
        if trip.offline, saved != nil { a.insertArrangedSubview(savedBox, at: 0) }
        else { b.insertArrangedSubview(savedBox, at: (b.arrangedSubviews.firstIndex(of: statusLine) ?? 0) + 1) }
        guard let saved else {
            savedBox.addArrangedSubview(label("The saved route could not be read and was removed.", style: .subheadline, quiet: true))
            return
        }
        let modeName = ["drive": "Car", "cycle": "Bike", "walk": "On foot"][saved.mode] ?? ""
        let open = secondaryButton("Open") { [unowned self] in openSaved() }
        open.accessibilityLabel = "Open saved route to \(saved.name)"
        open.accessibilityIdentifier = "open-saved"
        let delete = plainButton("Delete", destructive: true) { [unowned self] in confirmDelete() }
        delete.accessibilityLabel = "Delete saved route"
        delete.accessibilityIdentifier = "delete-saved"
        let actions = UIStackView(arrangedSubviews: [open, UIView(), delete])
        actions.alignment = .center
        let content = stack([label(saved.name, bold: true), label("\(modeName) · saved \(savedDate(saved.savedAt))", style: .subheadline, quiet: true), actions], spacing: 4)
        content.translatesAutoresizingMaskIntoConstraints = false
        let card = UIView()
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 12
        card.layer.cornerCurve = .continuous
        card.layer.borderWidth = 1
        card.layer.borderColor = Palette.outline.resolvedColor(with: traitCollection).cgColor
        card.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: card.topAnchor, constant: 12), content.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -8),
            content.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16), content.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
        ])
        savedBox.addArrangedSubview(heading("Saved route"))
        savedBox.addArrangedSubview(card)
    }

    func openSaved(animated: Bool = true) {
        guard trip.openSaved() else { return }
        navigationController?.pushViewController(RoutesController(trip), animated: animated)
    }

    #if DEBUG
    /// Gallery hook: show the foot of the column, where the saved route's card sits.
    func galleryScrollToEnd() {
        view.layoutIfNeeded()
        scroll.setContentOffset(CGPoint(x: 0, y: max(0, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)), animated: false)
        // A programmatic scroll leaves the large title where it was, over the fields; show it collapsed, as a person's scroll would.
        navigationItem.largeTitleDisplayMode = .never
        navigationController?.navigationBar.setNeedsLayout()
        navigationController?.view.layoutIfNeeded()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.6))
    }
    #endif

    /// Delete asks first, and only then removes the file.
    func confirmDelete() {
        guard let saved = trip.saved else { return }
        let alert = UIAlertController(title: "Delete the saved route?", message: "The route to \(saved.name) is removed from this device.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { [unowned self] _ in
            try? Saved.forget()
            trip.refreshSaved()
            statusLine.text = "Saved route deleted from this device."
        })
        present(alert, animated: true)
    }

    private func heading(_ text: String) -> UILabel {
        let h = label(text, style: .headline)
        h.accessibilityTraits = .header
        return h
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let next = Shape(view.bounds.size)
        // Beside the map the title is a heading in the list: the navigation bar's, collapsed by scrolling,
        // would sit over the middle of the map.
        let split = next == .split
        if splitHeading.isHidden == split { splitHeading.isHidden = !split }
        let wanted: String? = split ? nil : "Where to?"
        if title != wanted { title = wanted }
        guard next != shape else { return }
        shape = next
        outer.axis = next == .columns ? .horizontal : .vertical
        outer.alignment = next == .columns ? .top : .fill
        outer.distribution = next == .columns ? .fillEqually : .fill
        outer.spacing = next == .columns ? 24 : 24
        map.isHidden = next != .split
        scrollTrailing.isActive = next != .split
        scrollWidth.isActive = next == .split
        // A single column keeps to a readable width.
        let readable = max(16, (view.bounds.width - 560) / 2)
        side[0].constant = next == .single ? readable : 16
        side[1].constant = next == .single ? -readable : -16
        // Two columns, or the list beside the map (which has its own heading), keep the bar compact.
        navigationItem.largeTitleDisplayMode = next == .single ? .always : .never
    }

    private func configure(_ field: UITextField, _ which: String, _ name: String) {
        field.placeholder = "Place, street or postcode"
        field.accessibilityLabel = name
        field.accessibilityIdentifier = which
        field.font = UIFont.preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartInsertDeleteType = .no
        field.autocapitalizationType = .words
        field.textContentType = .none
        field.returnKeyType = which == "to" ? .next : .go
        field.clearButtonMode = .whileEditing
        field.delegate = self
        field.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
        field.addAction(UIAction { [unowned self] _ in
            edits[field, default: 0] += 1
            showError(field, "")
            pending[field]?.cancel()
            let item = DispatchWorkItem { [weak self] in self?.search(field) }
            pending[field] = item
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: item)
        }, for: .editingChanged)
    }

    /// An error belongs under its field, with the field edge in the danger colour.
    private func showError(_ field: UITextField, _ text: String) {
        let line = field === toField ? toError : fromError
        line.text = text
        line.isHidden = text.isEmpty
        (field as? FieldView)?.invalid = !text.isEmpty
    }

    func textFieldShouldReturn(_ field: UITextField) -> Bool {
        // Return in the destination moves to the start; in the start it finds routes.
        if field === toField { fromField.becomeFirstResponder() } else { field.resignFirstResponder(); findRoutes() }
        return true
    }

    private func results(_ field: UITextField) -> UIStackView { field === toField ? toResults : fromResults }

    private func clear(_ list: UIStackView) {
        for view in list.arrangedSubviews { view.removeFromSuperview() }
    }

    /// Choose a point on the map: drawn on the device, so moving it sends nothing. The
    /// town names are read off the main thread first. The gallery sets the first view.
    func pick(_ field: UITextField, centre: (lat: Double, lon: Double)? = nil, across: Double = 6000, animated: Bool = true) {
        let here = (field === toField ? trip.to : trip.from) ?? (field === toField ? trip.from : trip.to)
        let marks = [trip.from.map { (lat: $0.lat, lon: $0.lon, start: true) }, trip.to.map { (lat: $0.lat, lon: $0.lon, start: false) }].compactMap { $0 }
        let title = field === toField ? "Choose the destination" : "Choose the start"
        let show = { [weak self] (towns: [TownLabel]) in
            guard let self else { return }
            let picker = PickerController(title: title, towns: towns, centre: centre ?? here.map { (lat: $0.lat, lon: $0.lon) }, across: across, marks: marks) { [weak self] lat, lon in
                self?.usePoint(field, lat, lon)
            }
            present(picker, animated: animated)
        }
        if !animated { return show(TownLabels.all) }
        DispatchQueue.global(qos: .userInitiated).async {
            let towns = TownLabels.all
            DispatchQueue.main.async { show(towns) }
        }
    }

    func pick(_ which: String, centre: (lat: Double, lon: Double)?, across: Double) {
        pick(which == "to" ? toField : fromField, centre: centre, across: across, animated: false)
    }

    /// Name the chosen point as typed coordinates are named, by the core, then use it.
    private func usePoint(_ field: UITextField, _ lat: Double, _ lon: Double) {
        let text = String(decoding: (try? JSONSerialization.data(withJSONObject: ["text": String(format: "%.5f, %.5f", lat, lon)])) ?? Data(), as: UTF8.self)
        let edit = edits[field, default: 0]
        trip.work.async { [trip] in
            let hits = (try? parsed(trip.directory().search(text))) as? [[String: Any]] ?? []
            let hit = hits.first { $0["kind"] as? String == "coordinates" }
            DispatchQueue.main.async { [weak self] in
                guard let self, edits[field, default: 0] == edit else { return }
                guard let hit, let name = hit["name"] as? String, let lat = hit["lat"] as? Double, let lon = hit["lon"] as? Double else {
                    statusLine.text = "That point could not be used. Try typing coordinates."
                    return
                }
                choose(field, Place(name: name, lat: lat, lon: lon))
                statusLine.text = (field === toField ? "Destination" : "Start") + " set to the point on the map."
            }
        }
    }

    func choose(_ field: UITextField, _ place: Place) {
        edits[field, default: 0] += 1
        if field === toField { trip.to = place } else { trip.from = place }
        field.text = place.name
        showError(field, "")
        clear(results(field))
    }

    private func row(_ name: String, _ hint: String, accent: Bool = false, _ action: @escaping () -> Void) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = name
        config.subtitle = hint.isEmpty ? nil : hint
        config.titleAlignment = .leading
        config.baseForegroundColor = accent ? Palette.accent : .label
        config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4)
        let row = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
        row.contentHorizontalAlignment = .leading
        row.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
        row.accessibilityLabel = hint.isEmpty ? name : "\(name) \(hint)"
        return row
    }

    func search(_ field: UITextField) {
        let list = results(field)
        let q = (field.text ?? "").trimmingCharacters(in: .whitespaces)
        if field === toField { trip.to = nil } else { trip.from = nil }
        clear(list)
        guard q.count >= 2 else { return }
        if let area = (try? parsed(NavCore.postcodeArea(q))) as? String {
            list.addArrangedSubview(row("Look up postcode \(q.uppercased())", "Asks first. Sends only \(area).") { [unowned self] in lookUpPostcode(field, area, q) })
            return
        }
        let edit = edits[field, default: 0]
        // The other end, once chosen, ranks nearby matches first. It stays here.
        var query: [String: Any] = ["text": q]
        if let other = field === toField ? trip.from : trip.to { query["near"] = ["lat": other.lat, "lon": other.lon] }
        let text = String(decoding: (try? JSONSerialization.data(withJSONObject: query)) ?? Data(), as: UTF8.self)
        trip.work.async { [trip] in
            let outcome = Result { try parsed(trip.directory().search(text)) }
            DispatchQueue.main.async { [weak self] in
                guard let self, edits[field, default: 0] == edit else { return }
                clear(list)
                switch outcome {
                case let .failure(error): statusLine.text = error.localizedDescription
                case let .success(value):
                    let hits = value as? [[String: Any]] ?? []
                    let ready = trip.fullLists == "ready"
                    if hits.isEmpty { list.addArrangedSubview(label((ready ? "Not in the full lists." : "Not in the built-in lists.") + " Try a town, a postcode or coordinates.", style: .subheadline, quiet: true)) }
                    for hit in hits {
                        guard let name = hit["name"] as? String, let lat = hit["lat"] as? Double, let lon = hit["lon"] as? Double else { continue }
                        // A landmark with one main entrance routes there, and says so.
                        let place = Place(name: hit["label"] as? String ?? name, lat: lat, lon: lon)
                        list.addArrangedSubview(row(name, keepUnits(hit["hint"] as? String ?? "")) { [unowned self] in self.choose(field, place) })
                    }
                    if hits.contains(where: { ["place", "street"].contains($0["kind"] as? String) }) {
                        list.addArrangedSubview(label("Places © OpenStreetMap contributors", style: .footnote, quiet: true))
                    }
                    // Coordinates need no list, so the offer stays away from them.
                    if !hits.contains(where: { $0["kind"] as? String == "coordinates" }) {
                        switch trip.fullLists {
                        case "loading": list.addArrangedSubview(label("Downloading the full lists…", style: .subheadline, quiet: true))
                        case "ready": break
                        default:
                            let failed = trip.fullLists == "failed"
                            let offer = row(failed ? "Try the full lists again" : "Search the full lists",
                                            failed ? "The download failed. \(trip.fullListsError)" : "The planner's full street and place lists. Downloads 16\u{00A0}MB, after asking.",
                                            accent: true) { [unowned self] in self.searchFullLists(field) }
                            offer.accessibilityIdentifier = "full-lists"
                            list.addArrangedSubview(offer)
                        }
                    }
                }
            }
        }
    }

    /// Download the planner's full lists after consent, then search them on the device.
    private func searchFullLists(_ field: UITextField) {
        ask(trip, "lists", refused: { [weak self] in self?.statusLine.text = "Full lists not downloaded. The built-in lists stay in use." }) { [unowned self] in
            guard trip.fullLists != "loading", trip.fullLists != "ready" else { return }
            trip.fullLists = "loading"
            trip.fullListsError = ""
            statusLine.text = "Downloading the full lists…"
            showListState()
            let trip = self.trip
            Task.detached { [weak self] in
                let outcome: Result<Void, Error>
                do {
                    async let venues = Service.request("map/venues.json.gz", limit: 24 << 20, timeout: 120)
                    async let streets = Service.request("map/streets.bin.gz", limit: 24 << 20, timeout: 120)
                    let files = try (gunzip(await venues, limit: 48 << 20), gunzip(await streets, limit: 48 << 20))
                    outcome = await withCheckedContinuation { done in
                        trip.work.async { done.resume(returning: Result { try trip.useFullLists(venues: files.0, streets: files.1) }) }
                    }
                } catch { outcome = .failure(error) }
                await MainActor.run { [weak self] in
                    switch outcome {
                    case .success:
                        trip.fullLists = "ready"
                        self?.statusLine.text = "The full lists are ready. Searches stay on this device."
                    case let .failure(error):
                        trip.fullLists = "failed"
                        trip.fullListsError = error.localizedDescription
                        self?.statusLine.text = "The full lists could not be downloaded. \(error.localizedDescription)"
                    }
                    self?.showListState()
                }
            }
        }
    }

    /// Search both fields again, so each shows the lists' state; a chosen match stays.
    private func showListState() {
        for field in [toField, fromField] where (field === toField ? trip.to : trip.from) == nil
            && (field.text ?? "").trimmingCharacters(in: .whitespaces).count >= 2 {
            search(field)
        }
    }

    private func lookUpPostcode(_ field: UITextField, _ area: String, _ q: String) {
        ask(trip, "postcode", area, refused: { [weak self] in self?.statusLine.text = "Postcode not looked up. Try a place, a street or coordinates." }) { [unowned self] in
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
            showError(toField, "Choose a destination from the list.")
            toField.becomeFirstResponder()
            return nil
        }
        guard let from = trip.from else {
            showError(fromField, "Choose a start from the list, or use your location.")
            fromField.becomeFirstResponder()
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

    func findRoutes() {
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
            find.configuration?.title = "Finding routes…"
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
                    find.configuration?.title = "Find routes"
                    switch outcome {
                    case let .success(plan):
                        statusLine.text = ""
                        open(plan, to: to, from: from, mode: mode)
                    case let .failure(error as Service.Offline):
                        statusLine.text = "\(error.message) Finding a route needs a connection."
                    case let .failure(error):
                        statusLine.text = "No route: \(reason(error))"
                    }
                }
            }
        }
    }

    func open(_ plan: NavCore.Plan, to: Place, from: Place, mode: String, animated: Bool = true) {
        trip.closePlan()
        trip.plan = plan
        trip.planTo = to
        trip.planFrom = from
        trip.planMode = mode
        trip.summary = ((try? parsed(plan.summary())) as? [[String: Any]]) ?? []
        trip.selected = 0
        navigationController?.pushViewController(RoutesController(trip), animated: animated)
    }

    /// Gallery hook: type into a field as a person would.
    func type(_ text: String, into which: String) {
        let field = which == "to" ? toField : fromField
        field.text = text
        search(field)
    }

    /// Keep a distance with its unit when a hint wraps: "15 m", "1.8 km".
    private func keepUnits(_ text: String) -> String {
        text.replacingOccurrences(of: #"(\d) (k?m)\b"#, with: "$1\u{00A0}$2", options: .regularExpression)
    }

    /// A start chosen as a tapped match would choose it, for the gallery.
    func chooseStart(_ place: Place) { choose(fromField, place) }
}

// MARK: - Privacy and data

final class PrivacyController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        view.backgroundColor = .systemBackground
        func heading(_ text: String, _ style: UIFont.TextStyle = .headline) -> UILabel {
            let h = label(text, style: style, bold: style != .headline)
            h.accessibilityTraits = .header
            return h
        }
        func bullets(_ lines: [String]) -> [UIView] { lines.map { label("•  " + $0) } }
        let host = Service.host
        var rows: [UIView] = [heading("Privacy and data", .title1)]
        rows += [heading("What this app never does"), label("No account, advertising, analytics or tracking. No identifiers that follow you. No cloud voices: directions are spoken only by a voice on this device.")]
        rows += [heading("What leaves this device, and when"), label("You are asked first. Saying no sends nothing.")]
        rows += bullets([
            "A postcode lookup sends only the area letters to \(host).",
            "Finding routes sends your start and destination to \(host). If you set the start with Use my location, that start is your position.",
            "A new route from where you are sends your current position and the destination.",
            "Checking traffic downloads two shared files and sends nothing about your routes.",
            "Searching the full place lists downloads two shared files and sends nothing about your search. They are kept in memory only while the app runs.",
            "Choosing a point on the map sends nothing: the map is drawn on this device from the outline and town names it ships with.",
            "Every request shows \(host) your IP address.",
            "While you follow a route, this app does not send your position, unless you ask for a new route from where you are. Location stops when you arrive or press Stop.",
            "A route you save stays on this device until you delete it. The app leaves it out of device backups.",
        ])
        rows += [heading("Data")]
        rows += bullets([
            "Road routes are calculated by Valhalla from © OpenStreetMap contributors data, under the Open Database Licence 1.0 (openstreetmap.org/copyright).",
            "Town names and postcodes from GeoNames, CC BY 4.0.",
            "Street and place names © OpenStreetMap contributors, under the Open Database Licence 1.0, from Geofabrik's Great Britain and Ireland (including Northern Ireland) extracts dated 12 December 2026. The built-in lists are subsets of the planner's street and place databases.",
            "Contains Royal Mail data © Royal Mail copyright and database right 2022.",
            "Land outline from Natural Earth (public domain).",
            "Welsh traffic reports: Traffic Wales © Crown copyright, Open Government Licence v3.0. Scottish road works: contains Scottish Road Works Register data, Open Government Licence v3.0.",
            "App code is MIT licensed.",
        ])
        let content = stack(rows, spacing: 12)
        content.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.contentInsetAdjustmentBehavior = .always
        view.addSubview(scroll)
        scroll.addSubview(content)
        let width = content.widthAnchor.constraint(lessThanOrEqualToConstant: 640)
        let fill = content.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 8),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            content.centerXAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerXAnchor),
            content.leadingAnchor.constraint(greaterThanOrEqualTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            width,
        ])
        _ = fill
        let fillWidth = content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -32)
        fillWidth.priority = .defaultHigh
        fillWidth.isActive = true
    }
}

// MARK: - Routes

/// One route option: a single accessibility element, restyled on selection so VoiceOver keeps its place.
/// Chips in rows that wrap when the card is narrow, as on an iPad's side panel, so none is squeezed.
final class ChipFlow: UIView {
    private var height: CGFloat = 0

    private func lay(width: CGFloat, place: Bool) -> CGFloat {
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        for chip in subviews {
            let size = chip.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
            if x > 0, x + size.width > width { x = 0; y += row + 6; row = 0 }
            if place { chip.frame = CGRect(x: x, y: y, width: size.width, height: size.height) }
            x += size.width + 6
            row = max(row, size.height)
        }
        return y + row
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = lay(width: bounds.width, place: true)
        if h != height { height = h; invalidateIntrinsicContentSize() }
    }

    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: height) }
}

final class RouteCard: UIControl {
    private let mark = UIImageView()
    private let radius: CGFloat = 12
    private let body = stack(spacing: 4)
    private var trafficRow: UIView?
    private var spoken = ""

    init(time: String, length: String, slower: String?, via: String?, walks: String? = nil, missed: String? = nil, reasons: [String], flags: [String], spoken: String, index: Int, count: Int, single: Bool, stacked: Bool) {
        super.init(frame: .zero)
        layer.cornerRadius = radius
        layer.cornerCurve = .continuous
        mark.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 22)
        mark.setContentHuggingPriority(.required, for: .horizontal)
        let timeLabel = label(time, style: .title2, bold: true)
        let lengthLabel = label(length, quiet: true)
        lengthLabel.textAlignment = stacked ? .natural : .right
        let top = UIStackView(arrangedSubviews: [timeLabel, lengthLabel])
        top.axis = stacked ? .vertical : .horizontal
        top.distribution = .fill
        var lines: [UIView] = [top]
        if let slower { lines.append(label(slower, style: .subheadline, quiet: true)) }
        if let via { lines.append(label(via, style: .subheadline, quiet: true)) }
        if let walks { lines.append(label(walks, style: .subheadline, quiet: true)) }
        if let missed { lines.append(label(missed, style: .subheadline, quiet: true)) }
        if !reasons.isEmpty || !flags.isEmpty {
            let chips = ChipFlow()
            for text in reasons { chips.addSubview(RouteCard.chip(text, filled: true)) }
            for text in flags { chips.addSubview(RouteCard.chip(text, filled: false)) }
            lines.append(chips)
        }
        for line in lines { body.addArrangedSubview(line) }
        self.spoken = spoken
        let row = UIStackView(arrangedSubviews: single ? [body] : [mark, body])
        row.spacing = 12
        row.alignment = .top
        row.isUserInteractionEnabled = false
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: topAnchor, constant: 16), row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16), row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
        ])
        isAccessibilityElement = true
        accessibilityLabel = spoken
        accessibilityValue = single ? nil : "\(index + 1) of \(count)"
    }

    required init?(coder: NSCoder) { fatalError() }

    /// The traffic tag, always last in the card and in what it says. Made in place, so the card keeps VoiceOver's place.
    func showTraffic(_ tag: String?, kind: String?) {
        trafficRow?.removeFromSuperview()
        trafficRow = nil
        if let tag {
            let text = label(tag, style: .subheadline)
            let marks: [UIView] = kind.map { [ReportMark(kind: $0, size: 12)] } ?? []
            let box = UIStackView(arrangedSubviews: marks + [text])
            box.spacing = 6
            box.alignment = .center
            box.isLayoutMarginsRelativeArrangement = true
            box.layoutMargins = UIEdgeInsets(top: 3, left: 10, bottom: 3, right: 10)
            box.layer.cornerRadius = 12
            box.layer.borderWidth = 1
            box.layer.borderColor = Palette.outline.resolvedColor(with: traitCollection).cgColor
            // On its own line, left aligned, so a long tag wraps rather than pushing the card wider.
            let line = UIStackView(arrangedSubviews: [box, UIView()])
            body.addArrangedSubview(line)
            trafficRow = line
        }
        accessibilityLabel = tag.map { spoken + ", " + $0 } ?? spoken
    }

    private static func chip(_ text: String, filled: Bool) -> UIView {
        let l = label(text, style: .subheadline)
        let box = UIView()
        box.layer.cornerRadius = 12
        if filled { box.backgroundColor = .systemBackground } else { box.layer.borderWidth = 1; box.layer.borderColor = Palette.outline.cgColor }
        l.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(l)
        NSLayoutConstraint.activate([
            l.topAnchor.constraint(equalTo: box.topAnchor, constant: 3), l.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -3),
            l.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 10), l.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -10),
        ])
        return box
    }

    /// Selection is a mark, a fill and an edge, never the edge colour alone.
    func style(selected: Bool) {
        mark.image = UIImage(systemName: selected ? "checkmark.circle.fill" : "circle")
        mark.tintColor = selected ? Palette.accent : Palette.outline
        backgroundColor = selected ? Palette.accentContainer : .secondarySystemBackground
        layer.borderWidth = selected ? 2 : 1
        layer.borderColor = (selected ? Palette.accent : Palette.outline).resolvedColor(with: traitCollection).cgColor
        accessibilityTraits = selected ? [.button, .selected] : .button
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        style(selected: accessibilityTraits.contains(.selected))
    }
}

final class RoutesController: UIViewController {
    private let trip: Trip
    private let heading = label("", style: .title1, bold: true)
    private let supporting = label("", style: .subheadline, quiet: true)
    private let options = stack(spacing: 12)
    private var cards: [RouteCard] = []
    private let steps = stack(spacing: 0)
    private let statusLine = status()
    private let map = RouteMapView()
    private let scroll = UIScrollView()
    private let bar = UIView()
    private var saveButton: UIButton!
    /// Traffic: a heading, the check button, the note, and the chosen route's reports.
    private let trafficBox = stack(spacing: 4)
    private let trafficHeading = label("Traffic", style: .headline)
    private var trafficButton: UIButton!
    private let trafficNote = label("", style: .subheadline, quiet: true)
    private let alerts = stack(spacing: 4)
    /// Walks across the gaps between the road and the pins: optional, each asked about every time.
    private let walksBox = stack(spacing: 4)
    private let walksNote = label("", style: .subheadline, quiet: true)
    private var firstWalkButton: UIButton!
    private var walkButton: UIButton!
    private var observer: NSObjectProtocol?
    private var shape: Shape?
    private var mapHeight: NSLayoutConstraint!
    private var topPane: [NSLayoutConstraint] = []
    private var sidePane: [NSLayoutConstraint] = []

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = ""
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        let directions = label("Directions", style: .headline)
        directions.accessibilityTraits = .header
        let attribution = label("Routes © OpenStreetMap contributors", style: .footnote, quiet: true)
        trafficHeading.accessibilityTraits = .header
        trafficButton = plainButton("Check traffic reports") { [unowned self] in checkTraffic() }
        trafficButton.accessibilityIdentifier = "check-traffic"
        trafficNote.accessibilityIdentifier = "traffic-note"
        for view in [trafficHeading, trafficButton!, trafficNote, alerts] { trafficBox.addArrangedSubview(view) }
        let walksHeading = label("Walking", style: .headline)
        walksHeading.accessibilityTraits = .header
        walksNote.accessibilityIdentifier = "walks-note"
        firstWalkButton = plainButton("Check the first walk") { [unowned self] in checkWalk(.firstWalk) }
        firstWalkButton.accessibilityIdentifier = "check-first-walk"
        walkButton = plainButton("Check the final walk") { [unowned self] in checkWalk(.walk) }
        walkButton.accessibilityIdentifier = "check-walk"
        for view in [walksHeading, walksNote, firstWalkButton!, walkButton!] { walksBox.addArrangedSubview(view) }
        let content = stack([heading, supporting, statusLine, options, walksBox, trafficBox, directions, steps, attribution], spacing: 8)
        content.setCustomSpacing(12, after: statusLine)
        content.setCustomSpacing(24, after: options)
        content.setCustomSpacing(24, after: walksBox)
        content.setCustomSpacing(24, after: trafficBox)
        observer = NotificationCenter.default.addObserver(forName: Trip.trafficChanged, object: trip, queue: .main) { [weak self] _ in self?.updateTraffic() }
        let start = primaryButton("Start") { [unowned self] in start() }
        start.accessibilityIdentifier = "start"
        saveButton = secondaryButton("Save for offline") { [unowned self] in save() }
        saveButton.accessibilityIdentifier = "save"
        saveButton.isHidden = trip.opened != nil
        // Save for offline beside Start; stacked at large text. A saved route offers Start alone.
        // Save takes the width of its label and Start the rest. Proportional filling would size the bar,
        // and with it the side panel, to the two labels.
        let buttons = UIStackView(arrangedSubviews: [saveButton, start])
        buttons.spacing = 12
        buttons.distribution = .fill
        saveButton.setContentHuggingPriority(.defaultHigh + 1, for: .horizontal)
        start.setContentHuggingPriority(.defaultLow, for: .horizontal)
        if traitCollection.preferredContentSizeCategory.isAccessibilityCategory { buttons.axis = .vertical }
        let divider = UIView()
        divider.backgroundColor = .separator
        for v in [map, scroll, bar, content, buttons, divider] { v.translatesAutoresizingMaskIntoConstraints = false }
        bar.backgroundColor = .systemBackground
        bar.addSubview(divider)
        bar.addSubview(buttons)
        view.addSubview(map)
        view.addSubview(scroll)
        view.addSubview(bar)
        scroll.addSubview(content)
        scroll.contentInsetAdjustmentBehavior = .never
        mapHeight = map.heightAnchor.constraint(equalToConstant: 200)
        topPane = [map.topAnchor.constraint(equalTo: view.topAnchor), map.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                   map.trailingAnchor.constraint(equalTo: view.trailingAnchor), mapHeight,
                   scroll.topAnchor.constraint(equalTo: map.bottomAnchor), scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                   scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor), bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                   bar.trailingAnchor.constraint(equalTo: view.trailingAnchor)]
        // Below required only so a narrow window can take half its width; nothing inside may shrink it.
        let paneWidth = scroll.widthAnchor.constraint(equalToConstant: 420)
        paneWidth.priority = .required - 1
        sidePane = [map.topAnchor.constraint(equalTo: view.topAnchor), map.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                    map.trailingAnchor.constraint(equalTo: view.trailingAnchor), map.leadingAnchor.constraint(equalTo: scroll.trailingAnchor),
                    scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
                    paneWidth, scroll.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, multiplier: 0.5),
                    bar.leadingAnchor.constraint(equalTo: scroll.leadingAnchor), bar.trailingAnchor.constraint(equalTo: scroll.trailingAnchor)]
        NSLayoutConstraint.activate([
            scroll.bottomAnchor.constraint(equalTo: bar.topAnchor), bar.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            content.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            content.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
            divider.topAnchor.constraint(equalTo: bar.topAnchor), divider.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            divider.trailingAnchor.constraint(equalTo: bar.trailingAnchor), divider.heightAnchor.constraint(equalToConstant: 1),
            buttons.topAnchor.constraint(equalTo: bar.topAnchor, constant: 12), buttons.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
            buttons.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
            buttons.bottomAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
        let modeName = ["drive": "Car", "cycle": "Bike", "walk": "On foot"][trip.planMode] ?? ""
        if let saved = trip.opened {
            heading.text = "Saved route to \(saved.name)"
            supporting.text = "\(modeName) · saved \(savedDate(saved.savedAt))"
        } else {
            heading.text = "Routes to \(destination)"
            supporting.text = "From \(trip.planFrom?.name ?? "start") · \(modeName)"
        }
        makeOptions()
        render()
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    private var destination: String { trip.planTo?.name ?? "destination" }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let next = Shape(view.bounds.size) == .single ? Shape.single : (Shape(view.bounds.size))
        let wide = next != .single
        if shape == nil || (shape != .single) != wide {
            NSLayoutConstraint.deactivate(wide ? topPane : sidePane)
            NSLayoutConstraint.activate(wide ? sidePane : topPane)
        }
        shape = next
        if !wide {
            let band = view.bounds.height * (view.bounds.width >= 600 ? 0.35 : 0.30)
            mapHeight.constant = min(max(band, view.bounds.width >= 600 ? 200 : 160), view.bounds.width >= 600 ? 400 : 320)
            // At accessibility sizes the map repeats nothing essential, so the list takes its height.
            if traitCollection.preferredContentSizeCategory.isAccessibilityCategory { mapHeight.constant = view.safeAreaInsets.top }
            map.isHidden = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        } else {
            map.isHidden = false
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Going back to the plan ends this set of routes.
        if isMovingFromParent { trip.closePlan() }
    }

    func stopped(_ message: String = "Guidance stopped. Location is off.") {
        statusLine.text = message
    }

    /// One card per route, made once so a selection keeps VoiceOver's place.
    private func makeOptions() {
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        // A saved route is one card with no choice to make.
        if trip.opened != nil {
            let time = duration(trip.openedInfo["minutes"] as? Double ?? 0)
            let length = distance(trip.openedInfo["metres"] as? Double ?? 0)
            let walks = trip.openedInfo["walks"] as? String
            let spoken = [time, length, walks, "saved on this device"].compactMap { $0 }.joined(separator: ", ")
            let card = RouteCard(time: time, length: length, slower: nil, via: "Saved on this device", walks: walks, reasons: [], flags: [], spoken: spoken, index: 0, count: 1, single: true, stacked: big)
            options.addArrangedSubview(card)
            cards.append(card)
            return
        }
        for (i, route) in trip.summary.enumerated() {
            let seconds = route["seconds"] as? Double ?? 0
            let slowerSeconds = route["slowerSeconds"] as? Double ?? 0
            let via = route["via"] as? [String] ?? []
            let time = duration(seconds / 60)
            let length = distance(route["metres"] as? Double ?? 0)
            let slower = slowerSeconds >= 30 ? duration(slowerSeconds / 60) + " slower" : nil
            let viaText = via.isEmpty ? nil : "via " + via.prefix(2).joined(separator: " and ")
            let reasons = route["reasons"] as? [String] ?? []
            let gaps = route["gaps"] as? [Double] ?? [0, 0]
            let missed = missedWay(gaps.first ?? 0, gaps.last ?? 0)
            let walks = route["walks"] as? String
            var flags: [String] = []
            if route["toll"] as? Bool == true { flags.append("Tolls") }
            if route["motorway"] as? Bool == true { flags.append("Motorway") }
            if route["ferry"] as? Bool == true { flags.append("Ferry") }
            let spoken = ([time, length] + reasons.map { $0.lowercased() } + flags.map { $0.lowercased() } + [slower, viaText, walks, missed?.lowercased()].compactMap { $0 }).joined(separator: ", ")
            let card = RouteCard(time: time, length: length, slower: slower, via: viaText, walks: walks, missed: missed, reasons: reasons, flags: flags, spoken: spoken, index: i, count: trip.summary.count, single: trip.summary.count == 1, stacked: big)
            card.addAction(UIAction { [unowned self] _ in
                if trip.selected != i { buzz(.select) }
                trip.selected = i
                render()
            }, for: .touchUpInside)
            options.addArrangedSubview(card)
            cards.append(card)
        }
    }

    private func savedDate(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM yyyy"
        return f.string(from: date)
    }

    private func render() {
        for (i, card) in cards.enumerated() { card.style(selected: i == trip.selected) }
        renderWalks()
        let journey: String
        if let saved = trip.opened {
            let path = (trip.openedInfo["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) }
            map.data = MapData(routes: [path], selected: 0, start: path.first, end: path.last)
            journey = saved.journey
        } else {
            guard let plan = trip.plan else { return }
            map.data = MapData(
                routes: trip.summary.map { ($0["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) } },
                selected: trip.selected,
                start: trip.planFrom.map { ($0.lat, $0.lon) },
                end: trip.planTo.map { ($0.lat, $0.lon) })
            guard let made = try? plan.journey(UInt32(trip.selected), name: trip.planTo?.name ?? "Destination") else { return }
            journey = made
        }
        for view in steps.arrangedSubviews { view.removeFromSuperview() }
        guard let guide = try? NavCore.guide(journey: journey) else { return }
        defer { guide.close() }
        let info = ((try? guide.info()).flatMap { try? parsed($0) }) as? [String: Any]
        let list = info?["steps"] as? [[String: Any]] ?? []
        let between = legs(list.map { $0["metres"] as? Double ?? 0 })
        for (i, step) in list.enumerated() {
            let glyph = TurnView()
            glyph.show(glyphFor(step["type"] as? Int, roundaboutExit: step["roundaboutExit"] as? Int), colour: .label)
            glyph.translatesAutoresizingMaskIntoConstraints = false
            glyph.widthAnchor.constraint(equalToConstant: 32).isActive = true
            glyph.heightAnchor.constraint(equalToConstant: 32).isActive = true
            let text = (step["text"] as? String) ?? ""
            let leg = between[i].map(distance)
            let row = UIStackView(arrangedSubviews: [glyph, label(text, style: .subheadline), label(leg ?? "", style: .subheadline, quiet: true)])
            row.spacing = 12
            row.alignment = .top
            row.isLayoutMarginsRelativeArrangement = true
            row.layoutMargins = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
            row.isAccessibilityElement = true
            row.accessibilityLabel = leg.map { "\(text) \($0.replacingOccurrences(of: " m", with: " metres").replacingOccurrences(of: " km", with: " kilometres"))" } ?? text
            steps.addArrangedSubview(row)
        }
        updateTraffic()
    }

    /// The Walking section: offered for the chosen route while a gap is unchecked, then its walks.
    private func renderWalks() {
        let route = trip.opened == nil && trip.selected < trip.summary.count ? trip.summary[trip.selected] : [:]
        let first = route["checkFirstWalk"] as? Bool == true
        let last = route["checkWalk"] as? Bool == true
        let walks = route["walks"] as? String
        walksBox.isHidden = !(first || last || walks != nil)
        firstWalkButton.isHidden = !first
        walkButton.isHidden = !last
        firstWalkButton.isEnabled = !trip.checkingWalk
        walkButton.isEnabled = !trip.checkingWalk
        let access = trip.planMode == "cycle" ? "Check cycle parking and access." : "Check parking and access."
        walksNote.text = walks.map { "\($0). \(access)" } ?? "Optional. A walking route across the gap, asked for separately."
    }

    /// Check a walk for the chosen route; asked about every time, as it sends two points.
    private func checkWalk(_ stage: NavCore.Stage) {
        guard !trip.checkingWalk, trip.selected < trip.summary.count else { return }
        let first = stage == .firstWalk
        let gap = (trip.summary[trip.selected]["gaps"] as? [Double] ?? [0, 0])[first ? 0 : 1]
        ask(trip, stage.key, String(Int(gap)), refused: { [weak self] in self?.statusLine.text = "No request sent." }) { [unowned self] in
            trip.checkWalk(stage) { [weak self] error in
                guard let self else { return }
                if let error {
                    statusLine.text = (error as? Service.Offline).map { "\($0.message) Checking a walk needs a connection." }
                        ?? "Could not confirm a walking connection. Check access across the \(distance(gap)) gap."
                } else {
                    walked(stage)
                }
                renderWalks()
            }
            statusLine.text = first ? "Checking the path to the road…" : "Checking the path to your destination…"
            renderWalks()
        }
    }

    /// A walk was added: the cards are made again with it, and the status names it.
    func walked(_ stage: NavCore.Stage) {
        for card in cards { card.removeFromSuperview() }
        cards = []
        makeOptions()
        render()
        statusLine.text = stage == .firstWalk ? "First walk added." : "Final walk added."
    }

    /// Check the traffic reports: asked once a visit, and nothing is requested before the answer.
    private func checkTraffic() {
        ask(trip, "traffic", refused: { [weak self] in self?.trip.noteTraffic("Not checked. Routes are compared without reports.") }) { [unowned self] in
            trip.checkTraffic()
        }
    }

    /// The Traffic section, the cards' traffic tags, the chosen route's reports and their pins. A saved route says its reports are not kept.
    private func updateTraffic() {
        let saved = trip.opened != nil
        trafficBox.isHidden = !(saved || trip.planMode == "drive")
        trafficHeading.isHidden = saved
        trafficButton.isHidden = saved
        trafficButton.isEnabled = !trip.trafficBusy
        trafficButton.configuration?.title = trip.traffic != nil ? "Check again" : "Check traffic reports"
        trafficNote.text = saved ? "Saved route. Traffic reports are not stored with it." : trip.trafficNote
        let now = trip.now()
        let judged = trip.traffic?.judged
        if !saved {
            for (i, card) in cards.enumerated() {
                let reports = judged.flatMap { i < $0.routes.count ? $0.routes[i] : nil } ?? []
                let cover = judged.flatMap { i < $0.cover.count ? $0.cover[i] : nil }
                card.showTraffic(judged == nil ? nil : reportTag(reports, cover, now: now), kind: reports.first?["kind"] as? String)
            }
        }
        for row in alerts.arrangedSubviews { row.removeFromSuperview() }
        let chosen = judged.flatMap { trip.selected < $0.routes.count ? $0.routes[trip.selected] : nil } ?? []
        for r in chosen {
            let kind = r["kind"] as? String ?? "event"
            let head = reportLabel(r, now: now) + " · " + distance(r["metres"] as? Double ?? 0) + " along"
            let text = reportText(r, now: now)
            let lines = stack([label(head, style: .subheadline, bold: true), label(text, style: .subheadline)], spacing: 2)
            let row = UIStackView(arrangedSubviews: [ReportMark(kind: kind, size: 14), lines])
            row.spacing = 10
            row.alignment = .top
            row.isLayoutMarginsRelativeArrangement = true
            row.layoutMargins = UIEdgeInsets(top: 6, left: 0, bottom: 6, right: 0)
            alerts.addArrangedSubview(row)
        }
        map.data.pins = chosen.map { r in
            let at = r["at"] as? [Double]
            return (at?[0] ?? r["lat"] as? Double ?? 0, at?[1] ?? r["lon"] as? Double ?? 0, r["kind"] as? String ?? "event")
        }
    }

    /// The route in view as a journey: the saved one, or the chosen option.
    private func currentJourney() -> String? {
        if let saved = trip.opened { return saved.journey }
        return try? trip.plan?.journey(UInt32(trip.selected), name: trip.planTo?.name ?? "Destination")
    }

    /// Save the chosen route. Asked every time, so the answer is never kept; nothing is written before it.
    private func save() {
        guard let journey = currentJourney(), (try? parsed(journey)) != nil else { return statusLine.text = "Not saved: This route cannot be saved." }
        ask(trip, "save", trip.saved?.name, refused: {}) { [unowned self] in
            do {
                try Saved.write(journey)
                trip.refreshSaved()
                statusLine.text = "Saved on this device. Open it from the start screen, even without a connection."
            } catch { statusLine.text = "Not saved: \(reason(error))" }
        }
    }

    func start() {
        guard let journey = currentJourney(), (try? parsed(journey)) != nil else { return statusLine.text = "This route cannot be followed." }
        ask(trip, "follow", refused: { [weak self] in self?.statusLine.text = "Location not used. You can still read the directions below." }) { [unowned self] in
            trip.locator.permit { [weak self] granted in
                guard let self else { return }
                guard granted else { return statusLine.text = "Precise location is off for Navigate. You can allow it in Settings, and still read the directions below." }
                begin(journey)
            }
        }
    }

    /// Start guiding a journey from its first stage (the first walk when it has one), with the
    /// location service or, in the gallery, with fed fixes.
    func begin(_ journey: String, gallery: Bool = false, stage: NavCore.Stage? = nil) {
        let open = stage ?? ((((try? parsed(journey)) as? [String: Any])?["firstWalk"]) != nil ? .firstWalk : .road)
        let session: NavCore.Guide
        do { session = try NavCore.guide(journey: journey, stage: open) } catch { return statusLine.text = reason(error) }
        trip.locator.use(mode: open == .road ? trip.planMode : "walk")
        trip.stopGuidance()
        trip.session = session
        trip.journey = journey
        trip.info = ((try? session.info()).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
        statusLine.text = ""
        let guide = GuideController(trip, routes: self)
        guide.gallery = gallery
        navigationController?.pushViewController(guide, animated: !gallery)
    }
}

// MARK: - Guidance

final class GuideController: UIViewController {
    private let trip: Trip
    private weak var routes: RoutesController?
    private let panel = UIView()
    private let glyph = TurnView()
    private let turnDistance = UILabel()
    private let turnText = UILabel()
    private let thenGlyph = TurnView()
    private let then = UILabel()
    private let thenRow = UIStackView()
    /// Lanes ahead: when and which lanes, then the diagram; stacked when it would squeeze the words.
    private let lanesBox = UIStackView()
    private let lanesRule = UIView()
    private let lanesWhen = UILabel()
    private let lanesChoice = UILabel()
    private let lanesRow = LaneRowView()
    private var laneExpiry: DispatchWorkItem?
    private let head = UIStackView()
    private let controls = UIStackView()
    /// The arrival time and the distance left. Below the map at normal sizes; with the panel when large text scrolls them.
    private let info = UIStackView()
    private let flow = UIStackView()
    private let bannerHolder = UIView()
    private var bannerOverMap: [NSLayoutConstraint] = []
    private var bannerInFlow: [NSLayoutConstraint] = []
    private var bigFlow = false
    private let panelScroll = UIScrollView()
    private let tripScroll = UIScrollView()
    private let caution = UIView()
    private let banner = UILabel()
    private let bannerBox = UIView()
    private let eta = UILabel()
    private let remaining = UILabel()
    private let arrival = UILabel()
    private let voiceSwitch = UISwitch()
    private var stopButton: UIButton!
    /// Off route only, and asked about every time: it sends the current position.
    private var rerouteButton: UIButton!
    /// At the end of a stage with another to follow: opens it, starting location again.
    private var nextButton: UIButton!
    private var nextStage: NavCore.Stage?
    /// The road's own gap to the destination as its stage opened, kept through a new route to the road's end.
    private var stageGap = 0.0
    /// What the time line says: the end of this stage when another follows it.
    private var etaLabel = "Arrive about "
    /// A new route's outcome, kept over the fixes that follow it until `noticeUntil`.
    private var notice = ""
    private var noticeUntil = Date.distantPast
    private let map = RouteMapView()
    private var noFix: DispatchWorkItem?
    /// Following until arrival or Stop, also in the background.
    private var following = true
    /// Set by the gallery, which feeds fixes without the location service.
    var gallery = false
    private var arrived = false
    private var away = false
    private var uncertain = false
    private var position: (Double, Double)?
    private var shape: Shape?
    private var portrait: [NSLayoutConstraint] = []
    private var landscape: [NSLayoutConstraint] = []
    private var glyphSize: NSLayoutConstraint!
    private var thenSize: NSLayoutConstraint!
    private let announcer = Announcer { UIAccessibility.post(notification: .announcement, argument: $0) }

    init(_ trip: Trip, routes: RoutesController) {
        self.trip = trip
        self.routes = routes
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    /// Guidance text: the distance is capped at 1.3 times and the instruction at 1.6 times the system size.
    private func font(_ style: UIFont.TextStyle, base: CGFloat, cap: CGFloat, bold: Bool = true) -> UIFont {
        let font = UIFont.systemFont(ofSize: base, weight: bold ? .bold : .regular)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font, maximumPointSize: base * cap)
    }

    private func setFonts(_ s: Sizes) {
        turnDistance.font = UIFont.monospacedDigitSystemFont(ofSize: s.dist, weight: .bold).withScaling(.largeTitle, cap: 1.3)
        turnText.font = font(.title1, base: s.instruction, cap: 1.6)
        then.font = font(.body, base: s.then, cap: 99, bold: false)
        lanesWhen.font = font(.body, base: s.then, cap: 99, bold: false)
        lanesChoice.font = font(.body, base: s.then, cap: 99)
        banner.font = font(.body, base: s.then, cap: 99, bold: false)
        remaining.font = font(.body, base: s.then, cap: 99, bold: false)
        arrival.font = font(.body, base: s.then, cap: 99, bold: false)
        glyphSize.constant = s.glyph
        thenSize.constant = s.thenGlyph
        for l in [turnDistance, turnText, then, lanesWhen, lanesChoice, banner, eta, remaining, arrival] { l.adjustsFontForContentSizeCategory = true }
    }

    struct Sizes { let glyph: CGFloat, dist: CGFloat, instruction: CGFloat, then: CGFloat, thenGlyph: CGFloat }

    private func sizes(_ size: CGSize) -> Sizes {
        if size.width > size.height && size.height < 480 { return Sizes(glyph: 96, dist: 56, instruction: 24, then: 18, thenGlyph: 36) }
        if size.width >= 840 { return Sizes(glyph: 160, dist: 80, instruction: 34, then: 22, thenGlyph: 48) }
        if size.width >= 600 { return Sizes(glyph: 136, dist: 72, instruction: 32, then: 22, thenGlyph: 44) }
        return Sizes(glyph: 112, dist: 64, instruction: 28, then: 20, thenGlyph: 40)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationController?.setNavigationBarHidden(true, animated: false)
        navigationItem.hidesBackButton = true
        view.backgroundColor = Palette.guideCanvas
        panel.backgroundColor = Palette.guidePanel
        panel.layer.cornerRadius = 24
        panel.layer.cornerCurve = .continuous
        panel.clipsToBounds = true
        for l in [turnDistance, turnText, then] { l.numberOfLines = 0; l.textColor = Palette.guideInk }
        then.textColor = Palette.guideMuted
        turnText.accessibilityIdentifier = "turn-text"
        turnDistance.textColor = Palette.guideInk
        glyph.accessibilityElementsHidden = true
        thenGlyph.accessibilityElementsHidden = true
        let texts = stack([turnDistance, turnText], spacing: 2)
        head.addArrangedSubview(glyph)
        head.addArrangedSubview(texts)
        head.spacing = 16
        head.alignment = .center
        thenRow.axis = .horizontal
        thenRow.spacing = 12
        thenRow.alignment = .center
        thenRow.addArrangedSubview(thenGlyph)
        thenRow.addArrangedSubview(then)
        for l in [lanesWhen, lanesChoice] { l.numberOfLines = 0 }
        lanesWhen.textColor = Palette.guideMuted
        lanesChoice.textColor = Palette.guideInk
        let lanesText = stack([lanesWhen, lanesChoice], spacing: 2)
        lanesBox.addArrangedSubview(lanesText)
        lanesBox.addArrangedSubview(lanesRow)
        lanesBox.spacing = 16
        lanesBox.alignment = .center
        lanesRow.setContentCompressionResistancePriority(.required, for: .horizontal)
        lanesRow.setContentHuggingPriority(.required, for: .horizontal)
        lanesRule.backgroundColor = Palette.guideDivider
        lanesRule.heightAnchor.constraint(equalToConstant: 1).isActive = true
        lanesBox.isHidden = true
        lanesRule.isHidden = true
        let divider = UIView()
        divider.backgroundColor = Palette.guideDivider
        divider.heightAnchor.constraint(equalToConstant: 1).isActive = true
        let inner = stack([head, lanesRule, lanesBox, divider, thenRow], spacing: 16)
        caution.backgroundColor = Palette.guideCaution
        caution.isHidden = true
        caution.heightAnchor.constraint(equalToConstant: 6).isActive = true
        let panelStack = stack([inner, caution], spacing: 0)
        panelStack.isLayoutMarginsRelativeArrangement = true
        inner.isLayoutMarginsRelativeArrangement = true
        inner.layoutMargins = UIEdgeInsets(top: 8, left: 20, bottom: 20, right: 20)
        panelStack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(panelStack)
        NSLayoutConstraint.activate([
            panelStack.topAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.topAnchor),
            panelStack.bottomAnchor.constraint(equalTo: panel.bottomAnchor),
            panelStack.leadingAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.leadingAnchor),
            panelStack.trailingAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.trailingAnchor),
        ])
        glyphSize = glyph.widthAnchor.constraint(equalToConstant: 112)
        thenSize = thenGlyph.widthAnchor.constraint(equalToConstant: 40)
        glyph.heightAnchor.constraint(equalTo: glyph.widthAnchor).isActive = true
        thenGlyph.heightAnchor.constraint(equalTo: thenGlyph.widthAnchor).isActive = true
        glyphSize.isActive = true
        thenSize.isActive = true
        banner.numberOfLines = 0
        banner.textColor = Palette.guideInk
        banner.textAlignment = .center
        banner.translatesAutoresizingMaskIntoConstraints = false
        bannerBox.backgroundColor = Palette.guidePanel
        bannerBox.layer.cornerRadius = 12
        bannerBox.addSubview(banner)
        bannerBox.isHidden = true
        NSLayoutConstraint.activate([
            banner.topAnchor.constraint(equalTo: bannerBox.topAnchor, constant: 10), banner.bottomAnchor.constraint(equalTo: bannerBox.bottomAnchor, constant: -10),
            banner.leadingAnchor.constraint(equalTo: bannerBox.leadingAnchor, constant: 16), banner.trailingAnchor.constraint(equalTo: bannerBox.trailingAnchor, constant: -16),
        ])
        map.guidance = true
        map.accessibilityElementsHidden = true
        eta.numberOfLines = 0
        for l in [remaining, arrival] { l.numberOfLines = 0 }
        remaining.textColor = Palette.guideSubtle
        arrival.textColor = Palette.guideText
        arrival.isHidden = true
        let voiceLabel = label("Voice")
        voiceLabel.textColor = Palette.guideText
        voiceSwitch.onTintColor = Palette.guideAction
        // The off track is the outline colour, which meets 3:1 on the guidance canvas.
        voiceSwitch.backgroundColor = Palette.outline
        voiceSwitch.layer.cornerRadius = voiceSwitch.intrinsicContentSize.height / 2
        voiceSwitch.isOn = trip.voiceOn
        voiceSwitch.accessibilityLabel = "Voice"
        voiceSwitch.addAction(UIAction { [unowned self] _ in toggleVoice() }, for: .valueChanged)
        var stopConfig = UIButton.Configuration.filled()
        stopConfig.title = "Stop"
        stopConfig.buttonSize = .large
        stopConfig.cornerStyle = .capsule
        stopConfig.baseBackgroundColor = Palette.guidePanel
        stopConfig.baseForegroundColor = Palette.guideInk
        stopConfig.background.strokeColor = Palette.guideStopEdge
        stopConfig.background.strokeWidth = 2
        stopButton = UIButton(configuration: stopConfig, primaryAction: UIAction { [unowned self] _ in stop() })
        stopButton.accessibilityIdentifier = "stop"
        stopButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
        var rerouteConfig = UIButton.Configuration.filled()
        rerouteConfig.title = "New route from here"
        rerouteConfig.buttonSize = .large
        rerouteConfig.cornerStyle = .capsule
        rerouteConfig.baseBackgroundColor = Palette.guideAction
        rerouteConfig.baseForegroundColor = Palette.guideOnAction
        rerouteButton = UIButton(configuration: rerouteConfig, primaryAction: UIAction { [unowned self] _ in reroute() })
        rerouteButton.accessibilityIdentifier = "reroute"
        rerouteButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
        rerouteButton.isHidden = true
        var nextConfig = rerouteConfig
        nextConfig.title = ""
        nextButton = UIButton(configuration: nextConfig, primaryAction: UIAction { [unowned self] _ in openNext() })
        nextButton.accessibilityIdentifier = "next-stage"
        nextButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
        nextButton.isHidden = true
        let voiceRow = UIStackView(arrangedSubviews: [voiceLabel, voiceSwitch, UIView()])
        voiceRow.spacing = 12
        voiceRow.alignment = .center
        controls.addArrangedSubview(voiceRow)
        controls.addArrangedSubview(stopButton)
        controls.spacing = 12
        controls.alignment = .center
        info.axis = .vertical
        info.spacing = 8
        for v in [eta, remaining, arrival] { info.addArrangedSubview(v) }
        let trip = stack([rerouteButton, nextButton, info, controls], spacing: 8)
        trip.isLayoutMarginsRelativeArrangement = true
        trip.layoutMargins = UIEdgeInsets(top: 12, left: 20, bottom: 12, right: 20)
        // The manoeuvre panel and the trip block each scroll when large text makes them taller than
        // the space they have, so nothing truncates and Stop stays reachable. At normal sizes each
        // is exactly as tall as its content, and the map takes what is left.
        let tripHeight = fit(trip, in: tripScroll, priority: 745)
        flow.axis = .vertical
        flow.addArrangedSubview(panel)
        let panelHeight = fit(flow, in: panelScroll, priority: 740)
        _ = (tripHeight, panelHeight)
        for v in [panelScroll, map, bannerBox, tripScroll] { v.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(v) }
        tripStack = trip
        let g = view.safeAreaLayoutGuide
        let mapRoom = map.heightAnchor.constraint(greaterThanOrEqualToConstant: 0)
        portrait = [
            panelScroll.topAnchor.constraint(equalTo: view.topAnchor), panelScroll.leadingAnchor.constraint(equalTo: view.leadingAnchor), panelScroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            map.topAnchor.constraint(equalTo: panelScroll.bottomAnchor), map.leadingAnchor.constraint(equalTo: view.leadingAnchor), map.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            map.bottomAnchor.constraint(equalTo: tripScroll.topAnchor), mapRoom,
            tripScroll.leadingAnchor.constraint(equalTo: g.leadingAnchor), tripScroll.trailingAnchor.constraint(equalTo: g.trailingAnchor), tripScroll.bottomAnchor.constraint(equalTo: g.bottomAnchor),
        ]
        landscape = [
            panelScroll.topAnchor.constraint(equalTo: view.topAnchor), panelScroll.leadingAnchor.constraint(equalTo: view.leadingAnchor), panelScroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            panelScroll.widthAnchor.constraint(equalTo: view.widthAnchor, multiplier: 0.55),
            map.topAnchor.constraint(equalTo: view.topAnchor), map.leadingAnchor.constraint(equalTo: panelScroll.trailingAnchor), map.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            map.bottomAnchor.constraint(equalTo: tripScroll.topAnchor), mapRoom,
            tripScroll.leadingAnchor.constraint(equalTo: panelScroll.trailingAnchor), tripScroll.trailingAnchor.constraint(equalTo: g.trailingAnchor), tripScroll.bottomAnchor.constraint(equalTo: g.bottomAnchor),
        ]
        bannerOverMap = [
            bannerBox.topAnchor.constraint(equalTo: map.topAnchor, constant: 12), bannerBox.centerXAnchor.constraint(equalTo: map.centerXAnchor),
            bannerBox.leadingAnchor.constraint(greaterThanOrEqualTo: map.leadingAnchor, constant: 16), bannerBox.trailingAnchor.constraint(lessThanOrEqualTo: map.trailingAnchor, constant: -16),
        ]
        bannerInFlow = [
            bannerBox.topAnchor.constraint(equalTo: bannerHolder.topAnchor, constant: 12), bannerBox.bottomAnchor.constraint(equalTo: bannerHolder.bottomAnchor),
            bannerBox.leadingAnchor.constraint(equalTo: bannerHolder.leadingAnchor, constant: 16), bannerBox.trailingAnchor.constraint(equalTo: bannerHolder.trailingAnchor, constant: -16),
        ]
        bannerHolder.isHidden = true
        NSLayoutConstraint.activate(bannerOverMap)
        showStage()
        self.trip.following = true
        if !gallery {
            self.trip.locator.background(true)
            watch()
        }
        let center = NotificationCenter.default
        // Guidance carries on in the background; the app returning needs nothing
        // unless location was lost meanwhile.
        observers = [
            // Posted before resumed, with guidance already stopped.
            center.addObserver(forName: Trip.expired, object: self.trip, queue: .main) { [weak self] _ in
                // Waiting at a stage end counts too: its journey has gone with the visit.
                guard let self, following || nextStage != nil else { return }
                following = false
                noFix?.cancel()
                routes?.stopped("Guidance ended after a long time away. Start again when you are ready.")
                navigationController?.popViewController(animated: false)
            },
            center.addObserver(forName: Trip.resumed, object: self.trip, queue: .main) { [weak self] _ in
                guard let self, following, self.trip.session != nil, !self.trip.locator.watching, !gallery else { return }
                watch()
            },
        ]
    }

    /// The opening state of the stage in `trip.info`: its first step, the planned time, and a wait for a position.
    private func showStage() {
        let stage = trip.info["stage"] as? String
        stageGap = stage == "road" ? trip.info["endGap"] as? Double ?? 0 : 0
        etaLabel = stage == "firstWalk" ? "First walk ends about " : trip.info["next"] != nil ? "Road route ends about " : "Arrive about "
        let first = (trip.info["steps"] as? [[String: Any]])?.first
        glyph.show(glyphFor(first?["type"] as? Int, roundaboutExit: first?["roundaboutExit"] as? Int), colour: Palette.guideArrow)
        turnDistance.text = ""
        turnDistance.isHidden = true
        turnText.text = first?["text"] as? String
        setThen(0, nil)
        setTrip(minutes: trip.info["minutes"] as? Double ?? 0, text: duration(trip.info["minutes"] as? Double ?? 0) + " · " + distance(trip.info["metres"] as? Double ?? 0))
        showBanner("Waiting for your position…")
        position = nil
        drawMap()
    }

    /// Open the next stage. Location starts again only on this tap.
    private func openNext() {
        guard let stage = nextStage, let journey = trip.journey else { return }
        trip.locator.permit { [weak self] granted in
            guard let self, nextStage == stage else { return }
            guard granted else { return showBanner("Precise location is off for Navigate. Allow it in Settings to start the next part.") }
            guard let session = try? NavCore.guide(journey: journey, stage: stage) else { return showBanner("This part of the journey cannot be followed.") }
            trip.session?.close()
            trip.session = session
            trip.info = ((try? session.info()).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
            trip.lastFix = nil
            nextStage = nil
            nextButton.isHidden = true
            arrived = false
            away = false
            uncertain = false
            following = true
            showStage()
            trip.following = true
            trip.locator.use(mode: stage == .road ? trip.planMode : "walk")
            UIApplication.shared.isIdleTimerDisabled = true
            if !gallery {
                trip.locator.background(true)
                watch()
            }
            UIAccessibility.post(notification: .screenChanged, argument: turnText)
        }
    }

    /// Put a block in a scroll view that is as tall as the block unless something above or below it needs the room.
    /// The preference stays below a label's own resistance to compression (750), so text is never squeezed to fit.
    private func fit(_ block: UIView, in scroll: UIScrollView, priority: Float) -> NSLayoutConstraint {
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.alwaysBounceVertical = false
        scroll.showsVerticalScrollIndicator = false
        block.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(block)
        let height = scroll.heightAnchor.constraint(equalTo: block.heightAnchor)
        height.priority = UILayoutPriority(priority)
        NSLayoutConstraint.activate([
            block.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), block.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            block.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor), block.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor),
            height,
        ])
        return height
    }

    private var tripStack: UIStackView!

    /// At accessibility sizes the panel, any banner and the arrival time scroll together, and only
    /// Voice and Stop are pinned, so Stop stays in view and nothing is squeezed. Otherwise the banner
    /// floats over the map and the arrival time sits under it.
    private func arrange(big: Bool) {
        bigFlow = big
        if big {
            tripStack.removeArrangedSubview(info)
            info.removeFromSuperview()
            info.isLayoutMarginsRelativeArrangement = true
            info.layoutMargins = UIEdgeInsets(top: 12, left: 20, bottom: 12, right: 20)
            NSLayoutConstraint.deactivate(bannerOverMap)
            bannerBox.removeFromSuperview()
            bannerBox.translatesAutoresizingMaskIntoConstraints = false
            bannerHolder.addSubview(bannerBox)
            NSLayoutConstraint.activate(bannerInFlow)
            flow.addArrangedSubview(bannerHolder)
            flow.addArrangedSubview(info)
        } else {
            flow.removeArrangedSubview(bannerHolder)
            bannerHolder.removeFromSuperview()
            flow.removeArrangedSubview(info)
            info.removeFromSuperview()
            NSLayoutConstraint.deactivate(bannerInFlow)
            bannerBox.removeFromSuperview()
            view.addSubview(bannerBox)
            NSLayoutConstraint.activate(bannerOverMap)
            info.isLayoutMarginsRelativeArrangement = false
            tripStack.insertArrangedSubview(info, at: 0)
        }
    }
    private var observers: [NSObjectProtocol] = []

    deinit {
        noFix?.cancel()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = view.bounds.size
        let next: Shape = (size.width > size.height) ? .columns : .single
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        if big != bigFlow { arrange(big: big) }
        setFonts(sizes(size))
        // At accessibility sizes in portrait the glyph stacks above the distance, so the text has the full width.
        // At accessibility sizes Voice sits above a full-width Stop, so neither is squeezed.
        controls.axis = big ? .vertical : .horizontal
        controls.alignment = big ? .fill : .center
        head.axis = big && next == .single ? .vertical : .horizontal
        head.alignment = big && next == .single ? .leading : .center
        // At accessibility sizes the map repeats nothing essential, so it goes first.
        map.isHidden = big || (next == .single && size.height < 640)
        if shape != next {
            shape = next
            NSLayoutConstraint.deactivate(next == .single ? landscape : portrait)
            NSLayoutConstraint.activate(next == .single ? portrait : landscape)
        }
        panel.layer.maskedCorners = next == .single ? [.layerMinXMaxYCorner, .layerMaxXMaxYCorner] : [.layerMaxXMinYCorner, .layerMaxXMaxYCorner]
    }

    private func watch() {
        trip.locator.watch { [weak self] lat, lon, accuracy, time in self?.onFix(lat, lon, accuracy, time) }
        trip.locator.onDenied = { [weak self] in
            self?.noFix?.cancel()
            self?.showBanner("Location permission denied. Stop guidance to read the directions.")
        }
        waitForFix()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        navigationController?.interactivePopGestureRecognizer?.isEnabled = false
        UIApplication.shared.isIdleTimerDisabled = true
        UIAccessibility.post(notification: .screenChanged, argument: turnDistance)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        navigationController?.interactivePopGestureRecognizer?.isEnabled = true
        navigationController?.setNavigationBarHidden(false, animated: animated)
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

    private func showBanner(_ text: String) {
        banner.text = text
        bannerBox.isHidden = text.isEmpty
        bannerHolder.isHidden = text.isEmpty
    }

    private func setThen(_ step: Int, _ next: [String: Any]?) {
        let steps = trip.info["steps"] as? [[String: Any]] ?? []
        guard step + 1 < steps.count else { thenRow.isHidden = true; return }
        let following = steps[step + 1]
        let text = following["text"] as? String ?? ""
        let after = next.flatMap { $0["metres"] as? Double }.map { " after " + distance($0) } ?? ""
        let words = NSMutableAttributedString(string: "Then ", attributes: [.font: then.font.withBold()])
        words.append(NSAttributedString(string: text + after))
        then.attributedText = words
        then.accessibilityLabel = "Then: \(text)\(after)"
        let g = glyphFor(following["type"] as? Int, roundaboutExit: nil)
        thenGlyph.show(g, colour: Palette.guideArrow)
        thenGlyph.isHidden = g == nil
        thenRow.isHidden = false
    }

    /// The core's lane cue, or nil. A cue lasts 5 s from its fix, so a lost signal never leaves an old
    /// junction up; the gallery keeps it, so a shot taken later still shows the state it built.
    private func setLanes(_ cue: LaneCue?) {
        laneExpiry?.cancel()
        lanesBox.isHidden = cue == nil
        lanesRule.isHidden = cue == nil
        guard let cue else { return }
        // At the turn itself the turn's own distance says when; "In N m" would repeat it.
        lanesWhen.text = cue.atTurn ? "" : "In " + distance(cue.until)
        lanesWhen.isHidden = cue.atTurn
        lanesChoice.text = cue.choice
        lanesRow.show(cue.lanes, described: cue.described)
        // Beside the words up to four lanes; more, or large text, go underneath.
        let stacked = traitCollection.preferredContentSizeCategory.isAccessibilityCategory || cue.lanes.count > 4
        lanesBox.axis = stacked ? .vertical : .horizontal
        lanesBox.alignment = stacked ? .leading : .center
        lanesBox.spacing = stacked ? 8 : 16
        guard !gallery else { return }
        let item = DispatchWorkItem { [weak self] in self?.setLanes(nil) }
        laneExpiry = item
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, 5 - abs(Date().timeIntervalSince1970 * 1000 - cue.at) / 1000), execute: item)
    }

    private func laneCue(_ lane: [String: Any]?, at time: Double) -> LaneCue? {
        guard let lane, let rows = lane["lanes"] as? [[String: Any]], let order = lane["order"] as? Int else { return nil }
        let lanes = rows.map { Lane(directions: $0["directions"] as? [String] ?? [], active: $0["active"] as? Bool ?? false, selected: $0["selected"] as? String) }
        return LaneCue(order: order, lanes: lanes, until: lane["until"] as? Double ?? 0, choice: lane["choice"] as? String ?? "", described: lane["described"] as? String ?? "", at: time, atTurn: lane["atTurn"] as? Bool == true)
    }

    private func setTrip(minutes: Double, text: String) {
        let time = clock(Date().addingTimeInterval(minutes * 60))
        let words = NSMutableAttributedString(string: etaLabel, attributes: [.font: font(.body, base: sizes(view.bounds.size).then, cap: 99, bold: false), .foregroundColor: Palette.guideSubtle])
        words.append(NSAttributedString(string: time, attributes: [.font: font(.title1, base: sizes(view.bounds.size).instruction, cap: 1.6), .foregroundColor: away || uncertain ? Palette.guideSubtle : Palette.guideText]))
        eta.attributedText = words
        remaining.text = text
        eta.isHidden = false
        remaining.isHidden = false
        arrival.isHidden = true
    }

    private func drawMap() {
        let path = (trip.info["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) }
        map.data = MapData(routes: path.isEmpty ? [] : [path], start: path.first, end: path.last, position: position, away: away, follow: position != nil)
    }

    private func waitForFix() {
        noFix?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.showBanner("Still waiting for a position. Check that location is on.") }
        noFix = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: item)
    }

    private func say(_ text: String) {
        if trip.voiceOn { trip.voice.say(text) }
        announcer.prompt(text, voiceOn: trip.voiceOn)
    }

    /// Feed one fix, as the location service would. The gallery uses this; so does the watch.
    func onFix(_ lat: Double, _ lon: Double, _ accuracy: Double, _ time: Double) {
        // A fix still queued when location stopped is ignored.
        guard let session = trip.session, gallery || trip.locator.watching else { return }
        guard time.isFinite, abs(Date().timeIntervalSince1970 * 1000 - time) <= 20_000 else {
            setLanes(nil)
            return showBanner("Waiting for a fresh position.")
        }
        waitForFix()
        guard let out = (try? session.fix(lat: lat, lon: lon, accuracy: accuracy, time: time)).flatMap({ try? parsed($0) }) as? [String: Any],
              let state = out["state"] as? String else {
            setLanes(nil)
            return showBanner("Waiting for a fresh position.")
        }
        setLanes(state == "following" ? laneCue(out["lane"] as? [String: Any], at: time) : nil)
        trip.lastFix = (lat, lon, Date(timeIntervalSince1970: time / 1000))
        away = state == "away"
        uncertain = state == "uncertain"
        if let p = out["point"] as? [Double], p.count == 2 { position = (p[0], p[1]) }
        caution.isHidden = !away
        switch state {
        case "uncertain":
            showBanner("Position unclear. Waiting for a better signal.")
            if out["prompt"] != nil { say("Waiting for a clearer position.") }
        case "away":
            let direction = out["direction"] as? String ?? "back"
            glyph.show(nil, colour: Palette.guideCaution, named: "offroute")
            turnDistance.text = "Off route"
            turnDistance.isHidden = false
            instruct("Head \(direction) to rejoin the route.")
            thenRow.isHidden = true
            showBanner(trip.rerouting ? "Finding a new route…" : noticed ? notice : "You can ask for a new route from here. That sends your position.")
            if out["deviation"] as? Bool == true {
                say("Off route. Head \(direction) to rejoin.")
                buzz(.deviation)
            }
        default:
            let until = out["until"] as? Double ?? 0
            turnDistance.text = until > 0 ? distance(until) : ""
            turnDistance.isHidden = until <= 0
            glyph.show(glyphFor(out["type"] as? Int, roundaboutExit: out["roundaboutExit"] as? Int), colour: Palette.guideArrow)
            instruct(out["text"] as? String)
            setThen(out["step"] as? Int ?? 0, out["next"] as? [String: Any])
            let minutes = out["minutes"] as? Double ?? 0
            setTrip(minutes: minutes, text: duration(minutes) + " · " + distance(out["remaining"] as? Double ?? 0) + " left")
            // Back on a route: a failure no longer applies; "New route ready." stays its 4 seconds.
            if !(notice == "New route ready." && noticed) { notice = "" }
            showBanner(notice)
            if out["prompt"] != nil, let speech = out["speech"] as? String { say(speech) }
            if let kind = buzzFor(prompt: out["prompt"] as? String, deviation: false, arrived: false) { buzz(kind) }
            if state == "arrived" { arrive() }
        }
        showReroute()
        drawMap()
    }

    private var noticed: Bool { !notice.isEmpty && Date() < noticeUntil }

    private func show(_ text: String, until: Date) {
        notice = text
        noticeUntil = until
        showBanner(text)
    }

    /// The new-route button: off route while following, and busy while a new route is found.
    private func showReroute() {
        rerouteButton.isHidden = !(away && following && !arrived)
        rerouteButton.isEnabled = !trip.rerouting
        rerouteButton.configuration?.title = trip.rerouting ? "Finding a new route…" : "New route from here"
    }

    /// Off route, ask for a new route from the last position; never sent unasked.
    private func reroute() {
        guard trip.rerouteRequest() != nil else { return }
        let staged = (trip.info["stages"] as? [String] ?? []).count > 1
        ask(trip, "reroute", staged ? "staged" : nil, refused: {}) { [weak self] in
            guard let self, following else { return }
            // The position may have moved, or aged, while the question was open.
            guard let request = trip.rerouteRequest() else { return showBanner("Waiting for a fresh position.") }
            notice = ""
            trip.reroute(request) { [weak self] outcome in self?.rerouted(outcome) }
            showBanner("Finding a new route…")
            showReroute()
        }
    }

    private func rerouted(_ outcome: Result<[String: Any], Error>) {
        switch outcome {
        case let .success(details): took(details)
        case let .failure(error as Service.Offline): show("\(error.message) Head back to the route; a new one needs a connection.", until: .distantFuture)
        case let .failure(error) where reason(error) == "No suitable replacement":
            show("No new route that keeps to this journey. Head back to the route.", until: .distantFuture)
        case let .failure(error): show("No new route: \(reason(error))", until: .distantFuture)
        }
        showReroute()
    }

    /// Show the new route's first step; location keeps running.
    private func took(_ details: [String: Any]) {
        away = false
        setLanes(nil)
        caution.isHidden = true
        let first = (details["steps"] as? [[String: Any]])?.first ?? [:]
        glyph.show(glyphFor(first["type"] as? Int, roundaboutExit: first["roundaboutExit"] as? Int), colour: Palette.guideArrow)
        turnDistance.text = ""
        turnDistance.isHidden = true
        instruct(first["text"] as? String)
        setThen(0, nil)
        let minutes = details["minutes"] as? Double ?? 0
        setTrip(minutes: minutes, text: duration(minutes) + " · " + distance(details["metres"] as? Double ?? 0))
        show("New route ready.", until: Date().addingTimeInterval(4))
        say("New route ready.")
        if !trip.voiceOn { UIAccessibility.post(notification: .announcement, argument: "New route ready.") }
        buzz(.arrived)
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.1) { [weak self] in
            guard let self, banner.text == "New route ready.", !noticed else { return }
            showBanner("")
        }
        drawMap()
    }

    #if DEBUG
    /// The gallery's reroute states: finding one, or the router's `response` taken.
    func galleryReroute(_ response: String?) {
        guard let response else {
            trip.rerouting = true
            showBanner("Finding a new route…")
            return showReroute()
        }
        guard let request = trip.rerouteRequest(), let session = trip.session else { return }
        do {
            let details = try parsed(session.replace(request: request, response: response)) as? [String: Any] ?? [:]
            trip.info = details
            rerouted(.success(details))
        } catch { rerouted(.failure(error)) }
    }
    #endif

    /// The end of this stage. Location stops; with another stage to follow, the end note
    /// says what to do and Next opens it, starting location again.
    private func arrive() {
        following = false
        trip.following = false
        trip.locator.stop()
        trip.locator.background(false)
        trip.endedAway()
        noFix?.cancel()
        setLanes(nil)
        let next = trip.info["next"] as? String
        let note = trip.info["endNote"] as? String ?? ""
        let stages = trip.info["stages"] as? [String] ?? []
        arrived = next == nil
        nextStage = next.flatMap { _ in stages.firstIndex(of: trip.info["stage"] as? String ?? "") }.flatMap { $0 + 1 < stages.count ? NavCore.Stage(key: stages[$0 + 1]) : nil }
        let rerouted = trip.info["rerouted"] as? Bool == true
        let endGap = trip.info["endGap"] as? Double ?? 0
        turnDistance.text = next == nil ? "Arrived" : ""
        turnDistance.isHidden = next != nil
        glyph.show(glyphFor(4), colour: Palette.guideArrow)
        instruct(next != nil ? note
            : rerouted && (stageGap > 0 || endGap > 0) ? "The new route ends near the original one. Check access to the destination."
            : stageGap > 0 ? "The road ends about \(Int(stageGap)) m from the destination. Check the way in." : "You have arrived.")
        thenRow.isHidden = true
        showBanner("")
        eta.isHidden = true
        remaining.isHidden = true
        arrival.isHidden = false
        arrival.text = "Location stopped. This app did not send your position while you followed the route, except with a new route you asked for."
        nextButton.configuration?.title = next
        nextButton.isHidden = next == nil
        stopButton.configuration?.title = next == nil ? "Done" : "Stop"
        UIApplication.shared.isIdleTimerDisabled = false
        say(next != nil ? note : "You have arrived.")
        buzz(.arrived)
        showReroute()
        if next != nil { UIAccessibility.post(notification: .layoutChanged, argument: nextButton) }
    }

    private func stop() {
        let wasArrived = arrived
        following = false
        noFix?.cancel()
        setLanes(nil)
        trip.stopGuidance()
        routes?.stopped(wasArrived ? "You arrived. Location is off." : "Guidance stopped. Location is off.")
        navigationController?.popViewController(animated: true)
    }

    private func toggleVoice() {
        if !voiceSwitch.isOn {
            trip.voiceOn = false
            trip.voice.stop()
            return
        }
        guard trip.voice.usable else {
            voiceSwitch.setOn(false, animated: true)
            showBanner("No English on-device voice, so directions stay on screen.")
            return
        }
        trip.voiceOn = true
    }
}

private extension UIFont {
    func withScaling(_ style: UIFont.TextStyle, cap: CGFloat) -> UIFont {
        UIFontMetrics(forTextStyle: style).scaledFont(for: self, maximumPointSize: pointSize * cap)
    }

    func withBold() -> UIFont {
        fontDescriptor.withSymbolicTraits(.traitBold).map { UIFont(descriptor: $0, size: pointSize) } ?? self
    }
}
