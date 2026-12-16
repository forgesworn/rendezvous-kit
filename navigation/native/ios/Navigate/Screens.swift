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

// MARK: - Stop row

/// One stop on Plan: its number, a field with its matches, Choose on the map, the stay, the two arrows and Remove.
/// The badge sits in a 40 point gutter, so the field, its matches and the controls share one left edge.
fileprivate final class StopRow {
    var stop = Stop(place: nil, stay: 0)
    let field = FieldView()
    let error = label("", style: .footnote)
    let results = stack(spacing: 4)
    let badge = BadgeView(number: 1)
    var pick: UIButton!
    var stayButton: UIButton!
    var up: UIButton!
    var down: UIButton!
    var remove: UIButton!
    private let stayCaption = label("Stay")
    private let stayLine = UIStackView()
    private let moveLine = UIStackView()
    private let controls = UIStackView()
    let view = UIStackView()

    func build() {
        stayLine.spacing = 8
        stayLine.alignment = .center
        for v in [stayCaption, stayButton!] { stayLine.addArrangedSubview(v) }
        moveLine.alignment = .center
        moveLine.spacing = 0
        for v in [up!, down!, remove!] { moveLine.addArrangedSubview(v) }
        controls.alignment = .center
        controls.spacing = 8
        controls.addArrangedSubview(stayLine)
        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        spacer.setContentCompressionResistancePriority(.defaultLow - 1, for: .horizontal)
        stayCaption.setContentCompressionResistancePriority(.required, for: .horizontal)
        stayLine.setContentCompressionResistancePriority(.required, for: .horizontal)
        moveLine.setContentCompressionResistancePriority(.required, for: .horizontal)
        controls.addArrangedSubview(moveLine)
        stayButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        let content = stack([field, error, results, pick, controls], spacing: 8)
        let gutter = UIView()
        gutter.translatesAutoresizingMaskIntoConstraints = false
        gutter.widthAnchor.constraint(equalToConstant: 40).isActive = true
        gutter.addSubview(badge)
        NSLayoutConstraint.activate([badge.topAnchor.constraint(equalTo: gutter.topAnchor, constant: 12), badge.leadingAnchor.constraint(equalTo: gutter.leadingAnchor)])
        view.addArrangedSubview(gutter)
        view.addArrangedSubview(content)
        view.alignment = .top
        view.spacing = 0
    }

    /// At accessibility sizes the stay takes a line and the arrows and Remove the next.
    func arrange(big: Bool) {
        // The stay takes a line and the arrows and Remove the next at every size: the row is too narrow for both beside each other on a phone.
        controls.axis = .vertical
        controls.alignment = .leading
        controls.distribution = .fill
        moveLine.distribution = .fill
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
    /// What the footer says about who is sent what, by whether a service is connected.
    private let privacyNote = label("", style: .footnote, quiet: true)
    private var yourService: UIButton!
    /// Whether a trip's legs are being requested, so a pairing link waits.
    var isFinding: Bool { finding != nil }
    // The service card: at the top on a first run, in the footer after that, asking to pair again when the key was refused.
    private let topSlot = stack(spacing: 8)
    private let footerSlot = stack(spacing: 8)
    private let card = UIView()
    private let cardTitle = label("Connect your service", style: .headline)
    private let cardBody = label("")
    private var cardConnect: UIButton!
    private var cardNotNow: UIButton!
    private let cardButtons = UIStackView()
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
    // Stops on the way: rows in travel order, numbered from 1.
    private var rows: [StopRow] = []
    private let stopsBox = stack(spacing: 8)
    private let stopList = stack(spacing: 16)
    private let stopsActions = UIStackView()
    private var addStop: UIButton!
    private var reverse: UIButton!
    private let stopsFull = label("Up to four stops.", style: .subheadline, quiet: true)
    private var cancelFind: UIButton!
    /// The trip being found, while its requests go out one at a time.
    private var finding: Finding?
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
        let note = privacyNote
        note.accessibilityIdentifier = "privacy"
        for e in [toError, fromError] { e.textColor = Palette.danger; e.isHidden = true }
        let fromHeading = heading("From")
        splitHeading.accessibilityTraits = .header
        splitHeading.isHidden = true
        a.addArrangedSubview(splitHeading); a.setCustomSpacing(16, after: splitHeading)
        buildCard()
        a.addArrangedSubview(topSlot)
        let pickTo = plainButton("Choose on the map", flush: true) { [unowned self] in pick(toField) }
        pickTo.accessibilityIdentifier = "pick-to"
        let pickFrom = plainButton("Choose on the map", flush: true) { [unowned self] in pick(fromField) }
        pickFrom.accessibilityIdentifier = "pick-from"
        a.addArrangedSubview(toField); a.addArrangedSubview(toError); a.addArrangedSubview(toResults); a.addArrangedSubview(pickTo)
        a.setCustomSpacing(20, after: pickTo)
        a.addArrangedSubview(fromHeading); a.addArrangedSubview(fromField); a.addArrangedSubview(fromError); a.addArrangedSubview(fromResults)
        a.addArrangedSubview(secondaryButton("Use my location") { [unowned self] in useLocation() })
        a.addArrangedSubview(pickFrom)
        // Stops on the way, under From, in travel order. The trailing slot beside the label is kept free.
        let stopsHeading = heading("Stops on the way")
        stopsBox.addArrangedSubview(stopsHeading)
        stopsBox.addArrangedSubview(stopList)
        stopsBox.isHidden = true
        stopsBox.setCustomSpacing(12, after: stopsHeading)
        addStop = plainButton("Add a stop", flush: true) { [unowned self] in addRow() }
        addStop.accessibilityIdentifier = "add-stop"
        reverse = plainButton("Reverse trip", flush: true) { [unowned self] in reverseStops() }
        reverse.accessibilityIdentifier = "reverse"
        reverse.isHidden = true
        stopsFull.isHidden = true
        stopsFull.accessibilityIdentifier = "stops-full"
        stopsActions.spacing = 24
        stopsActions.alignment = .center
        for v in [addStop!, stopsFull, reverse!, UIView()] { stopsActions.addArrangedSubview(v) }
        a.setCustomSpacing(24, after: pickFrom)
        a.addArrangedSubview(stopsBox)
        a.setCustomSpacing(16, after: stopsBox)
        a.addArrangedSubview(stopsActions)
        b.addArrangedSubview(heading("Travel by")); b.addArrangedSubview(modes); b.addArrangedSubview(driveOptions)
        cancelFind = secondaryButton("Cancel") { [unowned self] in cancelFinding() }
        cancelFind.accessibilityIdentifier = "cancel-find"
        cancelFind.isHidden = true
        b.addArrangedSubview(find); b.addArrangedSubview(cancelFind); b.addArrangedSubview(statusLine); b.addArrangedSubview(footerSlot); b.addArrangedSubview(note)
        renderSaved()
        renderService()
        yourService = plainButton("Your service", flush: true) { [unowned self] in openService() }
        yourService.accessibilityIdentifier = "your-service"
        b.addArrangedSubview(yourService)
        b.addArrangedSubview(plainButton("Privacy and data", flush: true) { [unowned self] in navigationController?.pushViewController(PrivacyController(), animated: true) })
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
        // With stops the plan is long: the large title collapses as it scrolls, rather than sitting over what scrolls beneath.
        setContentScrollView(scroll, for: .top)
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
                renderService()
            },
            center.addObserver(forName: Trip.expired, object: trip, queue: .main) { [weak self] _ in
                // A long absence may have dropped a location start.
                guard let self, trip.from == nil, fromField.text?.hasPrefix("Your location at ") == true else { return }
                fromField.text = ""
                updateActions()
            },
        ]
    }

    private var observers: [NSObjectProtocol] = []

    /// The footer's privacy line follows the service: the host when connected, else nothing is sent.
    func renderService() {
        renderCard()
        yourService?.accessibilityLabel = Service.connected ? "Your service, \(Service.host)" : "Your service, not connected"
        privacyNote.text = Service.connected
            ? "Routes and other online features come from your service, \(Service.host), only after you agree. Whoever runs it sees each request and your IP address. No account, ads, analytics or tracking."
            : "No service is connected, so nothing is sent. No account, ads, analytics or tracking."
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        renderService()
        // Matches shown before the service changed are drawn again for the one there is now.
        showListState()
    }

    private var cardMoved: Bool { UserDefaults.standard.bool(forKey: "cardMoved") }

    /// For good: Not now, Find routes or a saved route puts the card in the footer, and it never comes back to the top.
    private func moveCard() {
        UserDefaults.standard.set(true, forKey: "cardMoved")
        renderService()
    }

    private func buildCard() {
        cardTitle.accessibilityTraits = .header
        cardTitle.accessibilityIdentifier = "service-card-title"
        cardBody.accessibilityIdentifier = "service-card-body"
        cardConnect = secondaryButton("Connect") { [unowned self] in openService(paste: true) }
        cardConnect.accessibilityIdentifier = "service-card-connect"
        cardNotNow = plainButton("Not now") { [unowned self] in moveCard() }
        cardNotNow.accessibilityIdentifier = "service-card-not-now"
        cardButtons.spacing = 12
        cardButtons.alignment = .center
        cardButtons.addArrangedSubview(cardConnect)
        cardButtons.addArrangedSubview(cardNotNow)
        cardButtons.addArrangedSubview(UIView())
        let content = stack([cardTitle, cardBody, cardButtons], spacing: 4)
        content.setCustomSpacing(12, after: cardBody)
        content.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = Palette.surface
        card.layer.cornerRadius = 12
        card.layer.cornerCurve = .continuous
        card.layer.borderWidth = 1
        card.layer.borderColor = Palette.outline.resolvedColor(with: traitCollection).cgColor
        card.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: card.topAnchor, constant: 16), content.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12),
            content.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16), content.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
        ])
    }

    /// The card heads Plan on a first run, sits in the footer after that, and asks to pair again when the key was refused.
    private func renderCard() {
        guard isViewLoaded, cardConnect != nil else { return }
        let refused = Service.connected && Service.refused
        let show = !Service.connected || refused
        let top = show && !refused && !cardMoved && trip.saved == nil && !trip.savedLost
        card.removeFromSuperview()
        defer {
            topSlot.isHidden = topSlot.arrangedSubviews.isEmpty
            footerSlot.isHidden = footerSlot.arrangedSubviews.isEmpty
        }
        guard show else { return }
        let lead = "This app finds routes on a service you run, or one run by someone you trust."
        cardTitle.text = refused ? "Pair again with your service" : "Connect your service"
        // A phone on its side keeps the destination field on screen: the card's body is its first sentence only.
        cardBody.text = refused ? "\(Service.host) did not accept this device's key. If the key was changed, open the new pairing link."
            : shape == .columns ? lead : lead + " Search, the map and saved routes work without one."
        cardConnect.configuration?.title = refused ? "Pair again" : "Connect"
        cardConnect.accessibilityLabel = refused ? "Pair again with your service" : "Connect your service"
        cardNotNow.isHidden = !top
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        cardButtons.axis = big ? .vertical : .horizontal
        cardButtons.alignment = big ? .fill : .center
        (top ? topSlot : footerSlot).addArrangedSubview(card)
    }

    /// Nothing is sent and nothing is asked: the card moves under the status and says what to do.
    private func noService() {
        statusLine.text = "Finding routes needs your own service. Connect one below."
        moveCard()
    }

    /// Your service, pushed over whatever is open. `paste` puts the paste control first, as the card's Connect does.
    @discardableResult
    func openService(paste: Bool = false, animated: Bool = true) -> ServiceController? {
        guard let navigation = navigationController else { return nil }
        if let open = navigation.topViewController as? ServiceController { return open }
        let screen = ServiceController(trip)
        navigation.pushViewController(screen, animated: animated)
        if paste && !Service.connected { DispatchQueue.main.async { screen.focusPaste() } }
        return screen
    }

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
        // Offline, or with no service, a new route is impossible, so the saved one leads.
        if (trip.offline || !Service.connected), saved != nil { a.insertArrangedSubview(savedBox, at: 0) }
        else { b.insertArrangedSubview(savedBox, at: (b.arrangedSubviews.firstIndex(of: statusLine) ?? 0) + 1) }
        guard let saved else {
            savedBox.addArrangedSubview(label("The saved route could not be read and was removed.", style: .subheadline, quiet: true))
            return
        }
        let modeName = ["drive": "Car", "cycle": "Bike", "walk": "On foot"][saved.mode] ?? ""
        let open = secondaryButton("Open") { [unowned self] in openSaved() }
        open.accessibilityLabel = saved.isTrip ? "Open saved trip to \(saved.name)" : "Open saved route to \(saved.name)"
        open.accessibilityIdentifier = "open-saved"
        let delete = plainButton("Delete", destructive: true) { [unowned self] in confirmDelete() }
        delete.accessibilityLabel = saved.isTrip ? "Delete saved trip" : "Delete saved route"
        delete.accessibilityIdentifier = "delete-saved"
        let actions = UIStackView(arrangedSubviews: [open, UIView(), delete])
        actions.alignment = .center
        var lines = [label(saved.name, bold: true), label(saved.isTrip ? "\(modeName) · \(saved.stops) \(saved.stops == 1 ? "stop" : "stops") · saved \(savedDate(saved.savedAt))" : "\(modeName) · saved \(savedDate(saved.savedAt))", style: .subheadline, quiet: true)]
        // Offline at launch the card is at the top and says so itself, so the line is on screen without scrolling.
        if trip.offline {
            let offline = label("You are offline. Your saved \(saved.isTrip ? "trip" : "route") works; a new route needs a connection.", style: .subheadline)
            offline.accessibilityIdentifier = "offline-line"
            lines.append(offline)
        } else if !Service.connected {
            let none = label("No service is connected. Your saved \(saved.isTrip ? "trip" : "route") works; a new \(saved.isTrip ? "trip" : "route") needs a service.", style: .subheadline)
            none.accessibilityIdentifier = "no-service-line"
            lines.append(none)
        }
        let content = stack(lines + [actions], spacing: 4)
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
        navigationController?.pushViewController(trip.openedTrip != nil ? TripController(trip) : RoutesController(trip), animated: animated)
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
        let alert = UIAlertController(title: saved.isTrip ? "Delete the saved trip?" : "Delete the saved route?", message: saved.isTrip ? "The trip to \(saved.name), with its \(saved.stops) \(saved.stops == 1 ? "stop" : "stops"), is removed from this device." : "The route to \(saved.name) is removed from this device.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { [unowned self] _ in
            try? Saved.forget()
            trip.refreshSaved()
            statusLine.text = saved.isTrip ? "Saved trip deleted from this device." : "Saved route deleted from this device."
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
        DispatchQueue.main.async { [weak self] in self?.renderService() }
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
        if let row = row(of: field) {
            row.error.text = text
            row.error.isHidden = text.isEmpty
            row.field.invalid = !text.isEmpty
            return
        }
        let line = field === toField ? toError : fromError
        line.text = text
        line.isHidden = text.isEmpty
        (field as? FieldView)?.invalid = !text.isEmpty
    }

    func textFieldShouldReturn(_ field: UITextField) -> Bool {
        // Return moves down the form: destination, start, each stop in turn, then it finds routes.
        var next: UITextField?
        if field === toField {
            next = fromField
        } else if field === fromField {
            next = rows.first?.field
        } else if let row = row(of: field), let i = rows.firstIndex(where: { $0 === row }), i + 1 < rows.count {
            next = rows[i + 1].field
        }
        if let next { next.becomeFirstResponder() } else { field.resignFirstResponder(); findRoutes() }
        return true
    }

    private func results(_ field: UITextField) -> UIStackView { row(of: field)?.results ?? (field === toField ? toResults : fromResults) }

    private func row(of field: UITextField) -> StopRow? { rows.first { $0.field === field } }

    /// The place a field stands for, once chosen.
    private func place(of field: UITextField) -> Place? {
        if let row = row(of: field) { return row.stop.place }
        return field === toField ? trip.to : trip.from
    }

    /// The point before a stop: the start, or the stop ahead of it.
    private func before(_ row: StopRow) -> Place? {
        guard let i = rows.firstIndex(where: { $0 === row }) else { return nil }
        return i == 0 ? trip.from : rows[i - 1].stop.place
    }

    private func fieldName(_ field: UITextField) -> String {
        if let row = row(of: field), let i = rows.firstIndex(where: { $0 === row }) { return "Stop \(i + 1)" }
        return field === toField ? "Destination" : "Start"
    }

    private func clear(_ list: UIStackView) {
        for view in list.arrangedSubviews { view.removeFromSuperview() }
    }

    /// Choose a point on the map: drawn on the device, so moving it sends nothing. The
    /// town names are read off the main thread first. The gallery sets the first view.
    func pick(_ field: UITextField, centre: (lat: Double, lon: Double)? = nil, across: Double = 6000, animated: Bool = true) {
        let here = place(of: field) ?? (row(of: field).flatMap { before($0) } ?? trip.to) ?? (field === toField ? trip.from : trip.to)
        let marks = [trip.from.map { (lat: $0.lat, lon: $0.lon, start: true) }, trip.to.map { (lat: $0.lat, lon: $0.lon, start: false) }].compactMap { $0 }
        let title = field === toField ? "Choose the destination" : field === fromField ? "Choose the start" : "Choose \(fieldName(field).lowercased())"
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
                statusLine.text = fieldName(field) + " set to the point on the map."
            }
        }
    }

    func choose(_ field: UITextField, _ place: Place) {
        edits[field, default: 0] += 1
        if let row = row(of: field) { row.stop.place = place } else if field === toField { trip.to = place } else { trip.from = place }
        field.text = place.name
        showError(field, "")
        clear(results(field))
        updateActions()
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
        if let row = row(of: field) { row.stop.place = nil } else if field === toField { trip.to = nil } else { trip.from = nil }
        updateActions()
        clear(list)
        guard q.count >= 2 else { return }
        if let area = (try? parsed(NavCore.postcodeArea(q))) as? String {
            // A hint, not a button, when there is no service or it does not look postcodes up.
            if !Service.connected || !Service.offered("postcodes") {
                let hint = muted(Service.connected ? "Your service does not look up postcodes. Try a place, a street or coordinates." : "Postcodes are looked up on your service, and none is connected. Try a place, a street or coordinates.")
                hint.accessibilityIdentifier = "postcode-hint"
                list.addArrangedSubview(hint)
            } else {
                list.addArrangedSubview(row("Look up postcode \(q.uppercased())", "Asks first. Sends only \(area).") { [unowned self] in lookUpPostcode(field, area, q) })
            }
            return
        }
        let edit = edits[field, default: 0]
        // The other end, once chosen, ranks nearby matches first. It stays here.
        var query: [String: Any] = ["text": q]
        // For a stop, the point before it.
        let other: Place? = row(of: field).flatMap { before($0) } ?? (field === toField ? trip.from : trip.to)
        if let other { query["near"] = ["lat": other.lat, "lon": other.lon] }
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
                    if hits.isEmpty { list.addArrangedSubview(label((ready ? "Not in the full lists." : "Not in the built-in lists.") + (Service.offered("postcodes") ? " Try a town, a postcode or coordinates." : " Try a town or coordinates."), style: .subheadline, quiet: true)) }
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
                    if !hits.contains(where: { $0["kind"] as? String == "coordinates" }), Service.offered("fullLists") || ["loading", "ready"].contains(trip.fullLists) {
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
        for field in [toField, fromField] + rows.map(\.field) where place(of: field) == nil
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
            updateActions()
            statusLine.text = "Your location from \(clock(at)) is out of date. Use your location again, or search for a start."
            return nil
        }
        return (from, to)
    }

    /// The request for one leg, or a single route: only its two points, how to travel and what to avoid.
    private func routeRequest(from: Place, to: Place, mode: String, avoid: [String]) -> String {
        var request = "{\"from\":{\"lat\":\(number(from.lat)),\"lon\":\(number(from.lon))},\"to\":{\"lat\":\(number(to.lat)),\"lon\":\(number(to.lon))},\"mode\":\"\(mode)\",\"alternates\":true"
        if mode == "drive", !avoid.isEmpty { request += ",\"avoid\":[" + avoid.map { "\"\($0)\"" }.joined(separator: ",") + "]" }
        return request + "}"
    }

    func findRoutes() {
        // Checked before the fields, so nobody fills in places only to learn routes are impossible.
        guard Service.connected else { return noService() }
        guard points() != nil else { return }
        if !rows.isEmpty { return findTrip() }
        ask(trip, "route", refused: { [weak self] in self?.statusLine.text = "No request sent. Routes need a connection to \(Service.connected ? Service.host : "your service")." }) { [unowned self] in
            // The points may have changed, or aged, while the question was open.
            guard let (from, to) = points() else { return }
            let mode = trip.mode
            let request = routeRequest(from: from, to: to, mode: mode, avoid: trip.avoid)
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
                    case let .failure(error as ServiceFailure) where error.kind != .refused:
                        statusLine.text = error.message
                    case let .failure(error):
                        statusLine.text = "No route: \(reason(error))"
                    }
                    renderService()
                }
            }
        }
    }

    // MARK: Trip with stops

    /// A trip being found: how many requests have started, and whether it was cancelled or has ended.
    private final class Finding {
        var sent = 0
        var cancelled = false
        var ended = false
        var task: Task<Void, Never>?
        var itinerary: Itinerary?
    }

    /// One request for each leg, in travel order and one at a time. A leg counts as sent from the moment its
    /// request starts; nothing links one answer to the next request but the order.
    private func findTrip() {
        if let problem = stopProblem(from: trip.from, rows.map(\.stop)) {
            let row = rows[problem.index]
            showError(row.field, problem.text)
            row.field.becomeFirstResponder()
            return
        }
        let n = rows.count + 1
        ask(trip, "stops", String(n), refused: { [weak self] in self?.statusLine.text = "No request sent. Routes need a connection to \(Service.connected ? Service.host : "your service")." }) { [unowned self] in
            // The points and stops may have changed, or aged, while the question was open.
            guard let (from, to) = points(), finding == nil else { return }
            guard rows.count + 1 == n, stopProblem(from: from, rows.map(\.stop)) == nil else { return statusLine.text = "The stops changed. Find routes again." }
            let stops = rows.compactMap { $0.stop.place }
            let stays = rows.map { $0.stop.stay }
            runTrip(points: [from] + stops + [to], stays: stays, mode: trip.mode, avoid: trip.avoid)
        }
    }

    /// The answer to one leg's request body: the network, or in the gallery its fixture seam.
    private func answer(_ body: String) async throws -> Data {
        if let seam = trip.seam {
            let (status, data) = await seam(body)
            guard (200..<300).contains(status) else { throw Service.refusal(status) }
            return data
        }
        return try await Service.request("api/route", body: body, limit: 16 << 20, timeout: 30)
    }

    private func runTrip(points: [Place], stays: [Int], mode: String, avoid: [String]) {
        let find = Finding()
        finding = find
        self.find.isHidden = true
        cancelFind.isHidden = false
        UIAccessibility.post(notification: .layoutChanged, argument: cancelFind)
        let n = points.count - 1
        let host = Service.host
        let offline = trip.offline
        find.task = Task { @MainActor [weak self] in
            guard let self else { return }
            guard let core = try? NavCore.trip() else { return endFinding(find, "This trip cannot be planned.") }
            let it = Itinerary(core: core, from: points[0], stops: Array(points.dropFirst().dropLast()), to: points[n], stays: stays, mode: mode)
            find.itinerary = it
            var message: String?
            for k in 0..<n {
                if find.ended { return }
                let request = routeRequest(from: points[k], to: points[k + 1], mode: mode, avoid: avoid)
                statusLine.text = "Finding leg \(k + 1) of \(n)…"
                find.sent += 1
                let bytes: Data
                do {
                    let body = NavCore.routeRequest(request)
                    _ = try parsed(body)
                    bytes = try await answer(body)
                } catch {
                    if find.ended { return }
                    if error is Service.Offline {
                        message = tripStatus(offline ? .offline : .lost, leg: k + 1, legs: n, sent: find.sent, host: host)
                    } else if let failure = error as? ServiceFailure, failure.kind != .refused {
                        message = tripStatus(.service, leg: k + 1, legs: n, sent: find.sent, host: host, reason: failure.message)
                    } else {
                        message = tripStatus(.noRoute, leg: k + 1, legs: n, sent: find.sent, host: host, reason: reason(error))
                    }
                    break
                }
                if find.ended { return }
                // The core decides whether a leg has a usable option: an answer that does not fit, or a pin too far from a road.
                do {
                    let plan = try await Task.detached { try NavCore.plan(request: request, response: String(decoding: bytes, as: UTF8.self)) }.value
                    if find.ended { plan.close(); return }
                    do { try it.append(plan, from: points[k], to: points[k + 1]) } catch { plan.close(); throw error }
                } catch {
                    let text = reason(error)
                    message = text.contains("more than 500 m from a road") || text.hasPrefix("No usable route")
                        ? tripStatus(.unusable, leg: k + 1, legs: n, sent: find.sent, host: host)
                        : tripStatus(.noRoute, leg: k + 1, legs: n, sent: find.sent, host: host, reason: text)
                    break
                }
            }
            if let message { return endFinding(find, message) }
            guard !find.ended else { return }
            find.itinerary = nil
            endFinding(find, "")
            openTrip(it)
        }
    }

    /// Stop asking: the request in flight is aborted and counts as sent, and no more start.
    private func cancelFinding() {
        guard let find = finding, !find.ended else { return }
        find.cancelled = true
        find.task?.cancel()
        endFinding(find, tripStatus(.cancelled, leg: 0, legs: rows.count + 1, sent: find.sent, host: Service.host))
    }

    /// Show the end of a trip request: Find routes comes back, and what happened is said. Plans not adopted are freed.
    private func endFinding(_ find: Finding, _ message: String) {
        guard !find.ended else { return }
        find.ended = true
        if finding === find { finding = nil }
        let leftover = find.itinerary
        find.itinerary = nil
        trip.work.async { leftover?.close() }
        self.find.isHidden = false
        cancelFind.isHidden = true
        statusLine.text = message
        renderService()
        if !message.isEmpty { UIAccessibility.post(notification: .layoutChanged, argument: self.find) }
    }

    func openTrip(_ it: Itinerary, animated: Bool = true) {
        trip.closePlan()
        trip.itinerary = it
        trip.planMode = it.mode
        trip.planTo = it.to
        trip.planFrom = it.from
        navigationController?.pushViewController(TripController(trip), animated: animated)
    }

    // MARK: Stop rows

    private func addRow(_ stop: Stop? = nil, focus: Bool = true) {
        guard rows.count < maxStops else { return }
        let row = StopRow()
        configure(row.field, "stop", "Stop")
        row.field.returnKeyType = .next
        row.error.textColor = Palette.danger
        row.error.isHidden = true
        row.pick = plainButton("Choose on the map", flush: true) { [unowned self, unowned row] in pick(row.field) }
        row.stayButton = UIButton(configuration: .tinted(), primaryAction: nil)
        row.up = arrow("arrow.up") { [unowned self, unowned row] in move(row, by: -1) }
        row.down = arrow("arrow.down") { [unowned self, unowned row] in move(row, by: 1) }
        row.remove = plainButton("Remove") { [unowned self, unowned row] in removeRow(row) }
        if let stop {
            row.stop = stop
            row.field.text = stop.place?.name
        }
        row.build()
        rows.append(row)
        setStay(row, row.stop.stay)
        renumber()
        if focus { row.field.becomeFirstResponder() }
    }

    private func arrow(_ symbol: String, _ action: @escaping () -> Void) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .bold))
        config.baseForegroundColor = Palette.accent
        let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return button
    }

    /// The stay control: a pull-down over the eleven stays, its title the one chosen.
    private func setStay(_ row: StopRow, _ minutes: Int) {
        row.stop.stay = minutes
        var config = UIButton.Configuration.tinted()
        config.title = stayLabel(minutes)
        config.image = UIImage(systemName: "chevron.up.chevron.down", withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .bold))
        config.imagePlacement = .trailing
        config.imagePadding = 8
        config.baseBackgroundColor = Palette.accent
        config.baseForegroundColor = Palette.accent
        config.cornerStyle = .capsule
        row.stayButton.configuration = config
        row.stayButton.showsMenuAsPrimaryAction = true
        row.stayButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        row.stayButton.titleLabel?.numberOfLines = 1
        row.stayButton.menu = UIMenu(children: stayOptions.map { value in
            UIAction(title: stayLabel(value), state: value == minutes ? .on : .off) { [weak self, weak row] _ in
                guard let self, let row, row.stop.stay != value else { return }
                setStay(row, value)
                buzz(.select)
            }
        })
        row.stayButton.accessibilityValue = stayLabel(minutes)
    }

    /// Numbers, names, which arrows are live and which actions show, after any change to the rows.
    private func renumber() {
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        for (i, row) in rows.enumerated() {
            let number = i + 1
            row.badge.number = number
            row.field.accessibilityLabel = "Stop \(number)"
            row.field.accessibilityIdentifier = "stop-\(number)"
            row.pick.accessibilityIdentifier = "pick-stop-\(number)"
            row.stayButton.accessibilityLabel = "Stay at stop \(number)"
            row.stayButton.accessibilityIdentifier = "stay-\(number)"
            row.up.accessibilityLabel = "Move stop \(number) earlier"
            row.up.accessibilityIdentifier = "up-\(number)"
            row.up.isEnabled = i > 0
            row.down.accessibilityLabel = "Move stop \(number) later"
            row.down.accessibilityIdentifier = "down-\(number)"
            row.down.isEnabled = i < rows.count - 1
            // Both arrows are hidden with one stop; at the ends one is disabled, so the row never shifts.
            row.up.isHidden = rows.count < 2
            row.down.isHidden = rows.count < 2
            row.remove.accessibilityLabel = "Remove stop \(number)"
            row.remove.accessibilityIdentifier = "remove-\(number)"
            row.arrange(big: big)
        }
        stopList.arrangedSubviews.forEach { stopList.removeArrangedSubview($0); $0.removeFromSuperview() }
        for row in rows { stopList.addArrangedSubview(row.view) }
        stopsBox.isHidden = rows.isEmpty
        updateActions()
        let key: UIReturnKeyType = rows.isEmpty ? .go : .next
        if fromField.returnKeyType != key { fromField.returnKeyType = key; fromField.reloadInputViews() }
    }

    /// "Add a stop" until four, then the note; "Reverse trip" only when both ends are chosen and the start is not a position.
    private func updateActions() {
        addStop.isHidden = rows.count >= maxStops
        stopsFull.isHidden = rows.count < maxStops
        reverse.isHidden = !canReverse(from: trip.from, to: trip.to)
    }

    private func move(_ row: StopRow, by: Int) {
        guard let i = rows.firstIndex(where: { $0 === row }), rows.indices.contains(i + by) else { return }
        // The stay is part of the row, so it travels with it.
        rows.swapAt(i, i + by)
        renumber()
        buzz(.select)
        UIAccessibility.post(notification: .announcement, argument: "Stop moved. It is now stop \(i + by + 1).")
        // Focus stays on the same arrow in the row's new place, or goes to the other when that end is now disabled.
        let same = by < 0 ? row.up! : row.down!
        let other = by < 0 ? row.down! : row.up!
        UIAccessibility.post(notification: .layoutChanged, argument: same.isEnabled ? same : other)
    }

    private func removeRow(_ row: StopRow) {
        guard let i = rows.firstIndex(where: { $0 === row }) else { return }
        rows.remove(at: i)
        showError(row.field, "")
        renumber()
        UIAccessibility.post(notification: .announcement, argument: "Stop \(i + 1) removed.")
        // Focus goes to the next stop's field, else the previous one's, else Add a stop.
        let target: UIView = rows.indices.contains(i) ? rows[i].field : (rows.last?.field ?? addStop)
        UIAccessibility.post(notification: .layoutChanged, argument: target)
    }

    /// Start and destination swap, the stops run the other way and each keeps its stay.
    private func reverseStops() {
        guard canReverse(from: trip.from, to: trip.to) else { return }
        let flipped = reverseTrip(from: trip.from, to: trip.to, stops: rows.map(\.stop))
        trip.from = flipped.from
        trip.to = flipped.to
        let (to, from) = (toField.text, fromField.text)
        toField.text = from
        fromField.text = to
        rows.reverse()
        for field in [toField, fromField] + rows.map(\.field) { edits[field, default: 0] += 1; clear(results(field)) }
        renumber()
        UIAccessibility.post(notification: .announcement, argument: "Trip reversed.")
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if traitCollection.preferredContentSizeCategory != previous?.preferredContentSizeCategory {
            if !rows.isEmpty { renumber() }
            renderService()
        }
        card.layer.borderColor = Palette.outline.resolvedColor(with: traitCollection).cgColor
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

    /// A destination chosen as a tapped match would choose it, for the gallery.
    func chooseDestination(_ place: Place) { choose(toField, place) }

    /// A stop added and chosen as a person would, for the gallery; `place` nil leaves it empty.
    func addStop(_ place: Place?, stay: Int) {
        addRow(Stop(place: place, stay: stay), focus: false)
        if let row = rows.last { setStay(row, stay) }
    }

    /// The number of stops on Plan.
    var stopCount: Int { rows.count }

    #if DEBUG
    /// Gallery: find the trip as the consent's Find routes would, its requests through the trip's seam.
    func galleryFindTrip() {
        guard let (from, to) = points(), finding == nil else { return }
        runTrip(points: [from] + rows.compactMap { $0.stop.place } + [to], stays: rows.map { $0.stop.stay }, mode: trip.mode, avoid: trip.avoid)
    }

    /// Gallery: press Cancel.
    func galleryCancel() { cancelFinding() }
    #endif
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
        // The connected host, or "your service" when there is none.
        let svc = Service.connected ? Service.host : "your service"
        var rows: [UIView] = [heading("Privacy and data", .title1)]
        rows += [heading("What this app never does"), label("No account, advertising, analytics or tracking. No identifiers that follow you. No cloud voices: directions are spoken only by a voice on this device.")]
        rows += [heading("What leaves this device, and when"), label("You are asked first. Saying no sends nothing.")]
        rows += bullets([
            "A postcode lookup sends only the area letters to \(svc).",
            "Finding routes sends your start and destination to \(svc). If you set the start with Use my location, that start is your position.",
            "A trip with stops sends one request for each leg, carrying only that leg's two points. Requests from one IP address can be linked, so together they can show the whole trip.",
            "A new route from where you are sends your current position and the destination.",
            "Checking traffic downloads two shared files and sends nothing about your routes.",
            "Searching the full place lists downloads two shared files and sends nothing about your search. They are kept in memory only while the app runs.",
            "Choosing a point on the map sends nothing: the map is drawn on this device from the outline and town names it ships with.",
            "Every request carries your service key and shows \(svc) your IP address. Whoever runs it can see each request.",
            "Your service key is sent only to your service, with every request. It is not a device ID: every device paired with the service uses the same key.",
            "This app sends nothing to its makers. They run no service for it.",
            "While you follow a route, this app does not send your position, unless you ask for a new route from where you are. Location stops when you arrive or press Stop.",
            "A route or trip you save stays on this device until you delete it. The app leaves it out of device backups.",
            "The service address and key stay on this device until you forget the service, and are left out of device backups.",
        ])
        rows += [heading("Data")]
        rows += bullets([
            "Road routes are calculated by your service, with Valhalla, from © OpenStreetMap contributors data, under the Open Database Licence 1.0 (openstreetmap.org/copyright).",
            "Your service lists its own data and dates under Your service.",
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

/// What the traffic note says: before anything is checked, the hint for the sources the service offers.
func shownTrafficNote(_ trip: Trip) -> String {
    let prompts = [Trip.trafficPrompt, "Optional. Official reports for Wales.", "Optional. Road works in Scotland."]
    return trip.traffic == nil && !trip.trafficBusy && prompts.contains(trip.trafficNote) ? trafficHint() : trip.trafficNote
}

// MARK: - Trip routes

/// The Routes heading: the title size, bold; at short height the section-label size, semibold, so a card shows above the bar.
func routesHeadingFont(short: Bool) -> UIFont {
    UIFontMetrics(forTextStyle: short ? .title3 : .title1).scaledFont(for: .systemFont(ofSize: short ? 20 : 28, weight: short ? .semibold : .bold))
}

/// What guidance returns to when it ends: a screen that can say how it ended.
protocol GuideReturn: AnyObject {
    func stopped(_ message: String)
}

/// One leg of a trip as a row: the stop's number, its name and time, the core's notes and warnings, and the
/// choice. The whole row is one button that opens the leg, so VoiceOver reads it as one thing.
final class LegCard: UIControl {
    init(badge: Int?, words: LegWords, stacked: Bool, kind: String? = nil) {
        super.init(frame: .zero)
        layer.cornerRadius = 12
        layer.cornerCurve = .continuous
        layer.borderWidth = 1
        backgroundColor = .secondarySystemBackground
        let name = label(words.name, bold: true)
        let time = label(words.time, bold: true)
        time.textAlignment = stacked ? .natural : .right
        time.setContentHuggingPriority(.required, for: .horizontal)
        time.setContentCompressionResistancePriority(.required, for: .horizontal)
        let top = UIStackView(arrangedSubviews: [name, time])
        top.axis = stacked ? .vertical : .horizontal
        top.spacing = 8
        var lines: [UIView] = [top, label(words.detail, style: .subheadline, quiet: true)]
        for line in words.lines { lines.append(label(line, style: .subheadline, quiet: true)) }
        if !words.chips.isEmpty {
            let chips = ChipFlow()
            // The traffic chip is last, as on a route card, with its mark when there is a report.
            for (i, chip) in words.chips.enumerated() { chips.addSubview(RouteCard.chip(chip, filled: false, kind: words.traffic && i == words.chips.count - 1 ? kind : nil)) }
            lines.append(chips)
        }
        let choice = label(words.choice, style: .subheadline)
        choice.textColor = Palette.accent
        lines.append(choice)
        let body = stack(lines, spacing: 4)
        let mark = BadgeView(number: badge)
        let markBox = UIView()
        markBox.translatesAutoresizingMaskIntoConstraints = false
        markBox.widthAnchor.constraint(equalToConstant: 28).isActive = true
        markBox.addSubview(mark)
        NSLayoutConstraint.activate([mark.topAnchor.constraint(equalTo: markBox.topAnchor), mark.leadingAnchor.constraint(equalTo: markBox.leadingAnchor)])
        let row = UIStackView(arrangedSubviews: [markBox, body])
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
        accessibilityLabel = words.label
        accessibilityTraits = .button
        accessibilityHint = "Opens the leg's routes and directions."
        applyEdge()
    }

    required init?(coder: NSCoder) { fatalError() }

    private func applyEdge() { layer.borderColor = Palette.outline.resolvedColor(with: traitCollection).cgColor }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        applyEdge()
    }

    override var isHighlighted: Bool { didSet { alpha = isHighlighted ? 0.7 : 1 } }
}

/// A trip with stops, live or saved: its totals from the core, one button for each leg, and Start. A leg opens
/// in its own screen, with its options, walks and directions.
final class TripController: UIViewController, GuideReturn {
    private let trip: Trip
    private let heading = label("", style: .title1, bold: true)
    private let supporting = label("", style: .subheadline, quiet: true)
    private let statusLine = status()
    private let totals = UIStackView()
    private let totalTime = label("", style: .title2, bold: true)
    private let totalDistance = label("", quiet: true)
    private let staysNote = label("", style: .subheadline, quiet: true)
    private let ferryNote = label("", style: .subheadline, quiet: true)
    private let legList = stack(spacing: 12)
    private let savedNote = label("Saved trip. Traffic reports are not stored with it.", style: .subheadline, quiet: true)
    /// Traffic for the whole trip, on a car trip: one check, the two shared files, each leg judged by its own plan.
    private let trafficBox = stack(spacing: 4)
    private let trafficHeading = label("Traffic", style: .headline)
    private var trafficButton: UIButton!
    private let trafficNote = label("", style: .subheadline, quiet: true)
    private var observer: NSObjectProtocol?
    private let map = RouteMapView()
    private let scroll = UIScrollView()
    private let bar = UIView()
    private var actions: ActionPlacement!
    private var startButton: UIButton!
    private var saveButton: UIButton!
    private var cards: [LegCard] = []
    private var shape: Shape?
    private var mapHeight: NSLayoutConstraint!
    private var topPane: [NSLayoutConstraint] = []
    private var sidePane: [NSLayoutConstraint] = []
    /// The leg to put VoiceOver back on when its screen closes.
    private var returnTo: Int?

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }

    private var saved: Bool { trip.openedTrip != nil }
    private var legCount: Int { trip.itinerary?.legs.count ?? trip.openedTrip?.names.count ?? 0 }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = ""
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        heading.accessibilityIdentifier = "trip-heading"
        totalTime.accessibilityIdentifier = "trip-time"
        totalDistance.accessibilityIdentifier = "trip-distance"
        staysNote.accessibilityIdentifier = "trip-stays"
        ferryNote.accessibilityIdentifier = "trip-ferry"
        totals.spacing = 12
        totals.alignment = .firstBaseline
        totals.addArrangedSubview(totalTime)
        totals.addArrangedSubview(totalDistance)
        totals.addArrangedSubview(UIView())
        // The time and the distance read as one thing, in the order they show.
        totals.isAccessibilityElement = true
        totals.accessibilityIdentifier = "trip-totals"
        let attribution = label("Routes © OpenStreetMap contributors", style: .footnote, quiet: true)
        trafficHeading.accessibilityTraits = .header
        trafficButton = plainButton("Check traffic reports") { [unowned self] in checkTraffic() }
        trafficButton.accessibilityIdentifier = "check-traffic"
        trafficNote.accessibilityIdentifier = "traffic-note"
        for view in [trafficHeading, trafficButton!, trafficNote] { trafficBox.addArrangedSubview(view) }
        trafficBox.isHidden = trafficSources().isEmpty || saved || trip.itinerary?.mode != "drive"
        observer = NotificationCenter.default.addObserver(forName: Trip.trafficChanged, object: trip, queue: .main) { [weak self] _ in self?.render() }
        let content = stack([heading, supporting, statusLine, totals, staysNote, ferryNote, legList, trafficBox, savedNote, attribution], spacing: 8)
        content.setCustomSpacing(16, after: legList)
        content.setCustomSpacing(12, after: statusLine)
        content.setCustomSpacing(16, after: ferryNote)
        content.setCustomSpacing(24, after: trafficBox)
        savedNote.isHidden = !saved
        statusLine.accessibilityIdentifier = "trip-status"
        startButton = primaryButton("Start") { [unowned self] in start() }
        startButton.accessibilityIdentifier = "start"
        saveButton = secondaryButton("Save for offline") { [unowned self] in save() }
        saveButton.accessibilityIdentifier = "save"
        saveButton.isHidden = saved
        let buttons = UIStackView(arrangedSubviews: [saveButton, startButton])
        buttons.spacing = 12
        buttons.distribution = .fill
        saveButton.setContentHuggingPriority(.defaultHigh + 1, for: .horizontal)
        startButton.setContentHuggingPriority(.defaultLow, for: .horizontal)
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
        ])
        let pinnedButtons = [buttons.topAnchor.constraint(equalTo: bar.topAnchor, constant: 12), buttons.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
                             buttons.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
                             buttons.bottomAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.bottomAnchor, constant: -12)]
        NSLayoutConstraint.activate(pinnedButtons)
        actions = ActionPlacement(bar: bar, buttons: buttons, column: content, scroll: scroll, pinned: pinnedButtons)
        let modeName = ["drive": "Car", "cycle": "Bike", "walk": "On foot"][trip.planMode] ?? ""
        if let it = trip.itinerary {
            heading.text = "Trip to \(it.to.name)"
            supporting.text = "From \(it.from.name) · \(it.stops.count) \(it.stops.count == 1 ? "stop" : "stops") · \(modeName)"
        } else if let opened = trip.opened {
            heading.text = "Trip to \(opened.name)"
            supporting.text = "\(modeName) · \(opened.stops) \(opened.stops == 1 ? "stop" : "stops") · saved route"
        }
        render()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Back from a leg: VoiceOver returns to the row that opened it; otherwise to the heading.
        if let k = returnTo, cards.indices.contains(k) {
            UIAccessibility.post(notification: .layoutChanged, argument: cards[k])
        } else if returnTo == nil {
            UIAccessibility.post(notification: .screenChanged, argument: heading)
        }
        returnTo = nil
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if isViewLoaded { render() }
    }

    override func didMove(toParent parent: UIViewController?) {
        super.didMove(toParent: parent)
        // Going back to the plan ends this trip; a leg or guidance covering it does not.
        if parent == nil { trip.closePlan() }
    }

    func stopped(_ message: String) {
        statusLine.text = message
        render()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let next = Shape(view.bounds.size)
        let wide = next != .single
        if shape == nil || (shape != .single) != wide {
            NSLayoutConstraint.deactivate(wide ? topPane : sidePane)
            NSLayoutConstraint.activate(wide ? sidePane : topPane)
        }
        shape = next
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        if !wide {
            let band = view.bounds.height * (view.bounds.width >= 600 ? 0.35 : 0.30)
            mapHeight.constant = min(max(band, view.bounds.width >= 600 ? 200 : 160), view.bounds.width >= 600 ? 400 : 320)
            if big { mapHeight.constant = view.safeAreaInsets.top }
            map.isHidden = big
        } else {
            map.isHidden = false
        }
        // Under short height the heading drops to the section-label size and the status line stays near it.
        heading.font = routesHeadingFont(short: next == .columns)
        // At large text the time sits over the distance.
        totals.axis = big ? .vertical : .horizontal
        totals.alignment = big ? .leading : .firstBaseline
        actions.update(in: view)
    }

    /// The totals, the legs and the map, from the core's summary of the options as chosen.
    private func render() {
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        let words: TripWords
        var tags: [String?] = []
        var kinds: [String?] = []
        if let it = trip.itinerary {
            // Each leg's traffic chip is for the option chosen in it, from the reports as judged by its own plan.
            let now = trip.now()
            let judged = trip.traffic?.legs ?? []
            for (k, leg) in it.legs.enumerated() {
                let one = k < judged.count ? judged[k] : nil
                let reports = one.flatMap { leg.selected < $0.routes.count ? $0.routes[leg.selected] : nil } ?? []
                kinds.append(reports.first?["kind"] as? String)
                tags.append(one.flatMap { leg.selected < $0.cover.count ? reportTag(reports, $0.cover[leg.selected], now: now) : nil })
            }
            words = describeTrip(it.summary(), names: it.names, choices: it.legs.map { $0.summary.count }, selected: it.legs.map(\.selected), traffic: tags)
            let paths = it.legs.map { leg in (leg.summary[min(leg.selected, leg.summary.count - 1)]["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) } }
            map.data = MapData(start: (it.from.lat, it.from.lon), end: (it.to.lat, it.to.lon), legs: paths, stops: it.stops.map { ($0.lat, $0.lon) })
        } else if let opened = trip.openedTrip {
            words = describeTrip(opened.summary, names: opened.names, choices: opened.names.map { _ in 1 }, selected: opened.names.map { _ in 0 })
            let stops = opened.paths.dropLast().compactMap(\.last)
            map.data = MapData(start: opened.paths.first?.first, end: opened.paths.last?.last, legs: opened.paths, stops: stops)
        } else { return }
        totalTime.text = words.time
        totalDistance.text = words.distance
        totals.accessibilityLabel = words.spoken
        staysNote.text = words.stays
        staysNote.isHidden = words.stays == nil
        ferryNote.text = words.ferry
        ferryNote.isHidden = words.ferry == nil
        for card in cards { card.removeFromSuperview() }
        cards = []
        let last = words.legs.count - 1
        for (k, leg) in words.legs.enumerated() {
            let card = LegCard(badge: k == last ? nil : k + 1, words: leg, stacked: big, kind: k < kinds.count ? kinds[k] : nil)
            card.accessibilityIdentifier = "leg-\(k + 1)"
            card.addAction(UIAction { [unowned self] _ in openLeg(k) }, for: .touchUpInside)
            legList.addArrangedSubview(card)
            cards.append(card)
        }
        startButton.configuration?.title = startLabel(resume: trip.resume?.part, legs: words.legs.count)
        trafficButton.isEnabled = !trip.trafficBusy
        trafficButton.configuration?.title = trip.traffic != nil ? "Check again" : "Check traffic reports"
        trafficNote.text = shownTrafficNote(trip)
    }

    /// Check the traffic reports once for the whole trip: asked once a visit, and nothing is requested before the answer.
    private func checkTraffic() {
        ask(trip, "traffic", refused: { [weak self] in self?.trip.noteTraffic("Not checked. Routes are compared without reports.") }) { [unowned self] in
            trip.checkTraffic()
        }
    }

    private func openLeg(_ k: Int) {
        returnTo = k
        navigationController?.pushViewController(RoutesController(trip, leg: k), animated: true)
    }

    private func record() -> String? {
        if let record = trip.opened?.record { return record }
        do { return try trip.itinerary?.record() } catch {
            statusLine.text = "This trip could not be followed: \(reason(error))"
            return nil
        }
    }

    /// Follow the trip from where Stop left it, or from its first leg. Asked once a visit.
    private func start() {
        guard let record = record() else { return }
        let at = trip.resume ?? (0, nil)
        ask(trip, "follow", refused: { [weak self] in self?.statusLine.text = "Location not used. You can still read the directions below." }) { [unowned self] in
            trip.locator.permit { [weak self] granted in
                guard let self else { return }
                guard granted else { return statusLine.text = "Precise location is off for Navigate. You can allow it in Settings, and still read the directions below." }
                beginTrip(trip, record: record, part: at.part, stage: at.stage)
            }
        }
    }

    #if DEBUG
    /// Gallery: press Save for offline.
    func gallerySave() { save() }
    #endif

    /// Save the trip as chosen: asked every time, so the answer is never kept; nothing is written before it.
    private func save() {
        guard let record = record(), let it = trip.itinerary else { return }
        var extra: [String: Any] = ["stops": it.stops.count]
        if let saved = trip.saved {
            extra["replaces"] = saved.isTrip ? "Your saved trip to \(saved.name), with its \(saved.stops) \(saved.stops == 1 ? "stop" : "stops")" : "Your saved route to \(saved.name)"
        }
        ask(trip, "save", nil, extra: extra, refused: {}) { [unowned self] in
            do {
                try Saved.write(record: record)
                trip.refreshSaved()
                statusLine.text = "Saved on this device. Open it from the start screen, even without a connection."
            } catch { statusLine.text = "Not saved: \(reason(error))" }
        }
    }
}

extension UIViewController {
    /// Open a trip's part at a stage (its first walk when it has one, else its road) and follow it with guidance.
    /// `gallery` feeds fixes in place of the location service.
    func beginTrip(_ trip: Trip, record: String, part: Int, stage: NavCore.Stage?, gallery: Bool = false) {
        let session: NavCore.Guide
        do {
            if let stage, let found = try? NavCore.guide(record: record, part: UInt32(part), stage: stage) { session = found }
            else if let walk = try? NavCore.guide(record: record, part: UInt32(part), stage: .firstWalk) { session = walk }
            else { session = try NavCore.guide(record: record, part: UInt32(part), stage: .road) }
        } catch {
            (navigationController?.viewControllers.compactMap { $0 as? TripController }.first)?.stopped(reason(error))
            return
        }
        let info = ((try? session.info()).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
        trip.stopGuidance()
        trip.session = session
        trip.journey = nil
        trip.record = record
        trip.info = info
        trip.locator.use(mode: info["stage"] as? String == "road" ? trip.planMode : "walk")
        let screen = navigationController?.viewControllers.compactMap { $0 as? TripController }.first
        let guide = GuideController(trip, routes: screen)
        guide.gallery = gallery
        screen?.stopped("")
        navigationController?.pushViewController(guide, animated: !gallery)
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

    static func chip(_ text: String, filled: Bool, kind: String? = nil) -> UIView {
        let l = label(text, style: .subheadline)
        let inner: UIView = kind.map { kind in
            let row = UIStackView(arrangedSubviews: [ReportMark(kind: kind, size: 12), l])
            row.spacing = 6
            row.alignment = .center
            return row
        } ?? l
        let box = UIView()
        box.layer.cornerRadius = 12
        if filled { box.backgroundColor = .systemBackground } else { box.layer.borderWidth = 1; box.layer.borderColor = Palette.outline.cgColor }
        inner.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(inner)
        NSLayoutConstraint.activate([
            inner.topAnchor.constraint(equalTo: box.topAnchor, constant: 3), inner.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -3),
            inner.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 10), inner.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -10),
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

final class RoutesController: UIViewController, GuideReturn {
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
    private var actions: ActionPlacement!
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

    /// The leg of a trip this screen shows, or nil for a single route or a saved one.
    private let leg: Int?
    /// On a leg, how this leg is in the trip: its time and distance as the core counts them.
    private let legLine = label("", style: .subheadline, quiet: true)
    private var startButton: UIButton!

    init(_ trip: Trip, leg: Int? = nil) {
        self.trip = trip
        self.leg = leg
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    /// A live leg's own plan, as the leg screen's working set. The trip keeps them; leaving this screen puts them back.
    private var itineraryLeg: Itinerary.Leg? { leg.flatMap { k in trip.itinerary.flatMap { $0.legs.indices.contains(k) ? $0.legs[k] : nil } } }
    private var legCount: Int { trip.itinerary?.legs.count ?? trip.openedTrip?.names.count ?? 1 }
    /// Where a leg starts and ends, as its gaps are worded: "your start" or "stop 1", then "stop 2" or "the destination".
    private var legEnds: (from: String, to: String) {
        guard let leg else { return ("your start", "the destination") }
        return (leg == 0 ? "your start" : "stop \(leg)", leg == legCount - 1 ? "the destination" : "stop \(leg + 1)")
    }
    /// The stop a leg ends at, 0 for the destination or for no leg.
    private var legStop: Int { leg.map { $0 < legCount - 1 ? $0 + 1 : 0 } ?? 0 }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = ""
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        // A leg works on its own plan, chosen option and walks, as the single route does.
        if let it = trip.itinerary, let mine = itineraryLeg {
            trip.plan = mine.plan
            trip.summary = mine.summary
            trip.selected = mine.selected
            trip.planFrom = mine.from
            trip.planTo = mine.to
            trip.planMode = it.mode
        }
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
        let content = stack([heading, supporting, legLine, statusLine, options, walksBox, trafficBox, directions, steps, attribution], spacing: 8)
        legLine.isHidden = leg == nil
        legLine.accessibilityIdentifier = "leg-line"
        content.setCustomSpacing(12, after: statusLine)
        content.setCustomSpacing(24, after: options)
        content.setCustomSpacing(24, after: walksBox)
        content.setCustomSpacing(24, after: trafficBox)
        observer = NotificationCenter.default.addObserver(forName: Trip.trafficChanged, object: trip, queue: .main) { [weak self] _ in self?.updateTraffic() }
        let start = leg == nil ? primaryButton("Start") { [unowned self] in start() } : secondaryButton("Start from this leg") { [unowned self] in startLeg() }
        start.accessibilityIdentifier = leg == nil ? "start" : "start-leg"
        startButton = start
        saveButton = secondaryButton("Save for offline") { [unowned self] in save() }
        saveButton.accessibilityIdentifier = "save"
        saveButton.isHidden = trip.opened != nil || leg != nil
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
        ])
        let pinnedButtons = [buttons.topAnchor.constraint(equalTo: bar.topAnchor, constant: 12), buttons.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
                             buttons.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
                             buttons.bottomAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.bottomAnchor, constant: -12)]
        NSLayoutConstraint.activate(pinnedButtons)
        actions = ActionPlacement(bar: bar, buttons: buttons, column: content, scroll: scroll, pinned: pinnedButtons)
        let modeName = ["drive": "Car", "cycle": "Bike", "walk": "On foot"][trip.planMode] ?? ""
        if let leg {
            heading.text = "Leg \(leg + 1) of \(legCount)"
            let names = trip.itinerary.map { ($0.legs[leg].from.name, $0.legs[leg].to.name) }
                ?? (leg == 0 ? "Start" : trip.openedTrip?.names[leg - 1] ?? "", trip.openedTrip?.names[leg] ?? "")
            supporting.text = "\(names.0) to \(names.1) · \(modeName)"
        } else if let saved = trip.opened {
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
        heading.font = routesHeadingFont(short: next == .columns)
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
        actions.update(in: view)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // A leg opens at its top, with its heading read first, not where the trip's list was scrolled to.
        if leg != nil {
            scroll.setContentOffset(CGPoint(x: 0, y: -scroll.adjustedContentInset.top), animated: false)
            UIAccessibility.post(notification: .screenChanged, argument: heading)
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Going back to the plan ends this set of routes. Going back from a leg gives its plan back to the trip.
        if isMovingFromParent, leg == nil { trip.closePlan() }
    }

    override func didMove(toParent parent: UIViewController?) {
        super.didMove(toParent: parent)
        // A leg leaves its plan with the trip however it is left: back, or popped past by Stop on a leg's guidance,
        // which skips the appearance callbacks of a screen that is not showing.
        if parent == nil, leg != nil {
            trip.plan = nil
            trip.summary = []
            trip.selected = 0
        }
    }

    func stopped(_ message: String = "Guidance stopped. Location is off.") {
        statusLine.text = message
    }

    /// One card per route, made once so a selection keeps VoiceOver's place.
    private func makeOptions() {
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        // A leg of a saved trip is one card with no choice to make, from the core's figures for it.
        if let leg, let opened = trip.openedTrip {
            let row = (opened.summary["legs"] as? [[String: Any]] ?? [])[safe: leg] ?? [:]
            let time = duration(row["minutes"] as? Double ?? 0)
            let length = distance((row["km"] as? Double ?? 0) * 1000)
            let walks = row["walks"] as? String
            let spoken = [time, length, walks, "saved on this device"].compactMap { $0 }.joined(separator: ", ")
            let card = RouteCard(time: time, length: length, slower: nil, via: "Saved on this device", walks: walks, missed: row["access"] as? String, reasons: [], flags: [], spoken: spoken, index: 0, count: 1, single: true, stacked: big)
            options.addArrangedSubview(card)
            cards.append(card)
            return
        }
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
            let missed = missedWay(gaps.first ?? 0, gaps.last ?? 0, from: legEnds.from, to: legEnds.to)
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
                syncLeg()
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
        if let leg, let opened = trip.openedTrip, let record = trip.opened?.record {
            let path = opened.paths[safe: leg] ?? []
            map.data = MapData(routes: [path], selected: 0, start: path.first, end: path.last, startStop: leg > 0 ? leg : nil, endStop: leg < legCount - 1 ? leg + 1 : nil)
            for view in steps.arrangedSubviews { view.removeFromSuperview() }
            guard let guide = try? NavCore.guide(record: record, part: UInt32(leg), stage: .road) else { return }
            defer { guide.close() }
            showSteps(guide)
            return
        } else if let saved = trip.opened {
            let path = (trip.openedInfo["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) }
            map.data = MapData(routes: [path], selected: 0, start: path.first, end: path.last)
            journey = saved.journey
        } else {
            guard let plan = trip.plan else { return }
            map.data = MapData(
                routes: trip.summary.map { ($0["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) } },
                selected: trip.selected,
                start: trip.planFrom.map { ($0.lat, $0.lon) },
                end: trip.planTo.map { ($0.lat, $0.lon) },
                // A leg between stops shows the stops' own markers at its ends.
                startStop: leg.flatMap { $0 > 0 ? $0 : nil },
                endStop: leg.flatMap { $0 < legCount - 1 ? $0 + 1 : nil })
            if let leg, let it = trip.itinerary, let mine = (it.summary()["legs"] as? [[String: Any]])?[safe: leg] {
                legLine.text = "In this trip: \(duration(mine["minutes"] as? Double ?? 0)) · \(distance((mine["km"] as? Double ?? 0) * 1000))" + (mine["walks"] != nil ? ", with walks" : "")
            }
            guard let made = try? plan.journey(UInt32(trip.selected), name: trip.planTo?.name ?? "Destination") else { return }
            journey = made
        }
        for view in steps.arrangedSubviews { view.removeFromSuperview() }
        guard let guide = try? NavCore.guide(journey: journey) else { return }
        defer { guide.close() }
        showSteps(guide)
    }

    /// The directions: one row for each step, with the distance to the next.
    private func showSteps(_ guide: NavCore.Guide) {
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
        // Only the first leg of a trip starts at the traveller's own pin.
        let first = route["checkFirstWalk"] as? Bool == true && (leg ?? 0) == 0
        let last = route["checkWalk"] as? Bool == true
        let walks = route["walks"] as? String
        walksBox.isHidden = !Service.connected || !(first || last || walks != nil)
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
        // On a trip's leg the consent names where the leg ends.
        let extra: [String: Any] = leg == nil ? [:] : ["where": legEnds.to]
        ask(trip, stage.key, String(Int(gap)), extra: extra, refused: { [weak self] in self?.statusLine.text = "No request sent." }) { [unowned self] in
            trip.checkWalk(stage) { [weak self] error in
                guard let self else { return }
                if let error {
                    statusLine.text = (error as? Service.Offline).map { "\($0.message) Checking a walk needs a connection." }
                        ?? (error as? ServiceFailure).flatMap { $0.kind == .refused ? nil : $0.message }
                        ?? "Could not confirm a walking connection. Check access across the \(distance(gap)) gap."
                } else {
                    walked(stage)
                }
                renderWalks()
            }
            statusLine.text = first ? "Checking the path to the road…" : legStop > 0 ? "Checking the path to stop \(legStop)…" : "Checking the path to your destination…"
            renderWalks()
        }
    }

    /// A walk was added: the cards are made again with it, and the status names it.
    func walked(_ stage: NavCore.Stage) {
        syncLeg()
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
        // A trip's check is made on the trip screen; a leg lists the reports on it, once they have been checked.
        if leg != nil {
            trafficBox.isHidden = trafficSources().isEmpty || trip.traffic == nil
            trafficHeading.text = "Reports on this leg"
            trafficButton.isHidden = true
        } else {
            trafficBox.isHidden = trafficSources().isEmpty || !(saved || trip.planMode == "drive")
            trafficHeading.isHidden = saved
            trafficButton.isHidden = saved
        }
        trafficButton.isEnabled = !trip.trafficBusy
        trafficButton.configuration?.title = trip.traffic != nil ? "Check again" : "Check traffic reports"
        trafficNote.text = saved ? "Saved route. Traffic reports are not stored with it." : shownTrafficNote(trip)
        let now = trip.now()
        let judged = leg.flatMap { k in trip.traffic.flatMap { $0.legs.indices.contains(k) ? $0.legs[k] : nil } } ?? trip.traffic?.judged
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

    #if DEBUG
    /// Gallery: show the Traffic section, where a leg lists its reports.
    func galleryShowTraffic() {
        view.layoutIfNeeded()
        scroll.setContentOffset(CGPoint(x: 0, y: max(0, min(trafficBox.frame.minY - 16, scroll.contentSize.height - scroll.bounds.height))), animated: false)
    }

    /// Gallery: show the Walking section.
    func galleryShowWalks() {
        view.layoutIfNeeded()
        scroll.setContentOffset(CGPoint(x: 0, y: max(0, min(walksBox.frame.minY - 16, scroll.contentSize.height - scroll.bounds.height))), animated: false)
    }
    #endif

    /// This leg's chosen option and checked walks go back into the trip, which the core counts again.
    private func syncLeg() {
        guard let leg, let it = trip.itinerary else { return }
        it.sync(leg, summary: trip.summary, selected: trip.selected)
        // A change to this leg's option or walks can remove the stage a stopped trip would resume at.
        if trip.resume?.part == leg { trip.resume = (leg, nil) }
    }

    /// Follow the trip from this leg.
    private func startLeg() {
        guard let leg else { return }
        let record: String
        if let held = trip.opened?.record { record = held }
        else {
            do { record = try trip.itinerary?.record() ?? "" } catch { return statusLine.text = "This trip could not be followed: \(reason(error))" }
        }
        ask(trip, "follow", refused: { [weak self] in self?.statusLine.text = "Location not used. You can still read the directions below." }) { [unowned self] in
            trip.locator.permit { [weak self] granted in
                guard let self else { return }
                guard granted else { return statusLine.text = "Precise location is off for Navigate. You can allow it in Settings, and still read the directions below." }
                beginTrip(trip, record: record, part: leg, stage: nil)
            }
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
        trip.record = nil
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
    private weak var routes: GuideReturn?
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
    private var linkObserver: NSObjectProtocol?
    private let banner = UILabel()
    private let bannerBox = UIView()
    private let eta = UILabel()
    private let remaining = UILabel()
    private let arrival = UILabel()
    /// A pairing link that arrived during guidance waits here, and opens when guidance ends.
    private let linkWaiting = label("A pairing link is waiting. It opens when guidance ends.", style: .subheadline)
    /// Beneath the time to the end of this part of a trip: when the whole trip finishes, with its stays.
    private let finish = UILabel()
    private let voiceSwitch = UISwitch()
    private var stopButton: UIButton!
    /// Off route only, and asked about every time: it sends the current position.
    private var rerouteButton: UIButton!
    /// At the end of a stage with another to follow: opens it, starting location again.
    private var nextButton: UIButton!
    private var nextStage: NavCore.Stage?
    /// The part the next stage is in: the next part at a stop, else this part. Nil when nothing follows.
    private var nextPart: Int?
    /// At a stop, where the core says the next part opens.
    private var atStop = false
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

    init(_ trip: Trip, routes: GuideReturn?) {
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
        // A notice, not the instruction: it scales with the text but stays small enough to leave the instruction in view.
        banner.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 30)
        remaining.font = font(.body, base: s.then, cap: 99, bold: false)
        arrival.font = font(.body, base: s.then, cap: 99, bold: false)
        finish.font = font(.body, base: s.then, cap: 99, bold: false)
        glyphSize.constant = s.glyph
        thenSize.constant = s.thenGlyph
        for l in [turnDistance, turnText, then, lanesWhen, lanesChoice, banner, eta, remaining, finish, arrival] { l.adjustsFontForContentSizeCategory = true }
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
        for l in [remaining, finish, arrival] { l.numberOfLines = 0 }
        remaining.textColor = Palette.guideSubtle
        finish.textColor = Palette.guideSubtle
        finish.accessibilityIdentifier = "finish"
        finish.isHidden = true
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
        rerouteConfig.titleLineBreakMode = .byWordWrapping
        rerouteButton.configuration = rerouteConfig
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
        linkWaiting.accessibilityIdentifier = "link-waiting"
        linkWaiting.isHidden = trip.pendingLink == nil
        linkObserver = NotificationCenter.default.addObserver(forName: Trip.linkChanged, object: trip, queue: .main) { [weak self] _ in
            guard let self else { return }
            linkWaiting.isHidden = trip.pendingLink == nil
            if trip.pendingLink != nil { UIAccessibility.post(notification: .announcement, argument: linkWaiting.text) }
        }
        for v in [eta, remaining, finish, arrival, linkWaiting] { info.addArrangedSubview(v) }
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
            bannerTop, bannerBox.bottomAnchor.constraint(equalTo: bannerHolder.bottomAnchor, constant: -12),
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
                let message = ended(arrived: false, away: true)
                self.trip.stopGuidance()
                leave(message, animated: false)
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
        etaLabel = timeLinePrefix(trip.info)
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
        guard let stage = nextStage else { return }
        trip.locator.permit { [weak self] granted in
            guard let self, nextStage == stage else { return }
            guard granted else { return showBanner("Precise location is off for Navigate. Allow it in Settings to start the next part.") }
            let opened: NavCore.Guide?
            if let record = trip.record, let part = nextPart {
                // A trip: the core says where a stop leads; inside a part the next stage follows this one.
                opened = try? NavCore.guide(record: record, part: UInt32(part), stage: stage)
            } else if let journey = trip.journey {
                opened = try? NavCore.guide(journey: journey, stage: stage)
            } else { opened = nil }
            guard let session = opened else { return showBanner("This part of the journey cannot be followed.") }
            trip.session?.close()
            trip.session = session
            trip.info = ((try? session.info()).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
            trip.lastFix = nil
            nextStage = nil
            nextPart = nil
            atStop = false
            nextButton.isHidden = true
            nextButton.accessibilityHint = nil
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
    /// In the scrolling column the banner leads it, so it clears the status bar itself.
    private lazy var bannerTop = bannerBox.topAnchor.constraint(equalTo: bannerHolder.topAnchor, constant: 12)

    /// At accessibility sizes any banner, the panel and the arrival time scroll together, and only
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
            // The banner leads the scrolling column: under a panel that fills the screen at this size it would sit below the fold, cut off.
            flow.insertArrangedSubview(bannerHolder, at: 0)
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
        if let linkObserver { NotificationCenter.default.removeObserver(linkObserver) }
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = view.bounds.size
        let next: Shape = (size.width > size.height) ? .columns : .single
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        if big != bigFlow { arrange(big: big) }
        bannerTop.constant = 12 + view.safeAreaInsets.top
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
            let message = ended(arrived: arrived)
            trip.stopGuidance()
            routes?.stopped(message == "You arrived. Location is off." ? "Guidance stopped. Location is off." : message)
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
        // At large text the new-route button below says "Finding a new route…" itself, so the banner would only
        // push the instruction out of view.
        let shown = bigFlow && text == "Finding a new route…" ? "" : text
        banner.text = shown
        bannerBox.isHidden = shown.isEmpty
        bannerHolder.isHidden = shown.isEmpty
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
        // The finish of a trip with stops comes from the core's minutes after this stage, never from the host's sums.
        if let after = trip.info["afterMinutes"] as? Double, (trip.info["part"] as? Int ?? 0) + 1 < (trip.info["parts"] as? Int ?? 1) {
            finish.text = "Finish about \(clock(Date().addingTimeInterval((minutes + after) * 60))), with stays"
            finish.isHidden = false
        } else {
            finish.isHidden = true
        }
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
        // A fix still queued when location stopped, or after the end of a stage, is ignored.
        guard following, let session = trip.session, gallery || trip.locator.watching else { return }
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
            // With no service there is nothing to ask, so the hint is left out.
            showBanner(trip.rerouting ? "Finding a new route…" : noticed ? notice : Service.connected ? "You can ask for a new route from here. That sends your position." : "")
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
        rerouteButton.isHidden = !(away && following && !arrived && Service.connected)
        rerouteButton.isEnabled = !trip.rerouting
        rerouteButton.configuration?.title = trip.rerouting ? "Finding a new route…" : "New route from here"
    }

    /// Off route, ask for a new route from the last position; never sent unasked.
    private func reroute() {
        guard trip.rerouteRequest() != nil else { return }
        let staged = (trip.info["stages"] as? [String] ?? []).count > 1 || (trip.info["parts"] as? Int ?? 1) > 1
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
        case let .failure(error as ServiceFailure) where error.kind != .refused: show(error.message, until: .distantFuture)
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
    /// Gallery: press Stop; and ask for a new route as the button does, to show its consent.
    func galleryStop() { stop() }
    func galleryAskReroute() { reroute() }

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
        let part = trip.info["part"] as? Int ?? 0
        // At a stop the core says which part and stage come next; inside a part the next stage follows this one.
        atStop = next != nil && trip.info["nextPart"] != nil
        if atStop {
            nextPart = trip.info["nextPart"] as? Int
            nextStage = (trip.info["nextStage"] as? String).flatMap(NavCore.Stage.init(key:))
        } else {
            nextPart = next == nil ? nil : part
            nextStage = next.flatMap { _ in stages.firstIndex(of: trip.info["stage"] as? String ?? "") }.flatMap { $0 + 1 < stages.count ? NavCore.Stage(key: stages[$0 + 1]) : nil }
        }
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
        finish.isHidden = true
        arrival.isHidden = false
        arrival.text = "Location stopped. This app did not send your position while you followed the route, except with a new route you asked for."
        nextButton.configuration?.title = next
        nextButton.isHidden = next == nil
        nextButton.accessibilityHint = atStop ? "Starts leg \((nextPart ?? 0) + 1) of \(trip.info["parts"] as? Int ?? 1) and turns location on." : nil
        stopButton.configuration?.title = next == nil ? "Done" : "Stop"
        UIApplication.shared.isIdleTimerDisabled = false
        say(next != nil ? note : "You have arrived.")
        buzz(.arrived)
        showReroute()
        if next != nil { UIAccessibility.post(notification: .layoutChanged, argument: nextButton) }
    }

    /// What guidance leaves behind for the screen it returns to: for a trip, where Start resumes (the stage in
    /// progress, or what Next would have opened, held in memory only), and what to say.
    private func ended(arrived wasArrived: Bool, away: Bool = false) -> String {
        guard trip.record != nil else {
            return wasArrived ? "You arrived. Location is off." : away ? "Guidance ended after a long time away. Start again when you are ready." : "Guidance stopped. Location is off."
        }
        let info = trip.info
        let legs = info["parts"] as? Int ?? 1
        if wasArrived {
            trip.resume = nil
            return "You arrived. Location is off."
        }
        if let stage = nextStage, let part = nextPart {
            trip.resume = (part, stage)
        } else {
            trip.resume = (info["part"] as? Int ?? 0, (info["stage"] as? String).flatMap(NavCore.Stage.init(key:)))
        }
        if away { return "Guidance ended after a long time away. \(startLabel(resume: trip.resume?.part, legs: legs)) when you are ready." }
        return stoppedStatus(info, atStop: atStop)
    }

    /// Hand the screen back to what asked for guidance: a trip returns to its own screen, not a leg's.
    private func leave(_ message: String, animated: Bool) {
        routes?.stopped(message)
        if let nav = navigationController, let screen = routes as? UIViewController, nav.viewControllers.contains(screen) {
            nav.popToViewController(screen, animated: animated)
        } else {
            navigationController?.popViewController(animated: animated)
        }
    }

    private func stop() {
        let wasArrived = arrived
        following = false
        noFix?.cancel()
        setLanes(nil)
        let message = ended(arrived: wasArrived)
        trip.stopGuidance()
        leave(message, animated: true)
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
