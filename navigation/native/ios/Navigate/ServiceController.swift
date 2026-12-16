import UIKit
import UniformTypeIdentifiers

// Your service: connect with a pairing link or a typed address and key, see what
// the service offers, test it, change it, or forget it. The key is never shown in
// full and never kept in a view: it lives in the Keychain (see Service in Host.swift).

/// Receives plain text from the system's paste control, which asks no permission of the person.
private final class PasteTarget: UIView {
    var received: ((String?) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier])
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError() }

    override func paste(itemProviders: [NSItemProvider]) {
        guard let provider = itemProviders.first(where: { $0.canLoadObject(ofClass: NSString.self) }) else { return received?(nil) ?? () }
        _ = provider.loadObject(ofClass: NSString.self) { object, _ in
            DispatchQueue.main.async { self.received?(object as? String) }
        }
    }
}

final class ServiceController: UIViewController, UITextFieldDelegate {
    private let trip: Trip
    private let heading = label("Your service", style: .title1, bold: true)
    private let intro = label("This app finds routes on a service that you run, or that someone you trust runs for you. Whoever runs it can see the routes you ask for, so the choice is yours.")
    private let statusLine = StatusLabel()
    private let hint = muted("If your service is on your home network, allow Local Network for this app in Settings.")
    private let have = stack(spacing: 8)
    private let facts = stack(spacing: 8)
    private let features = stack(spacing: 4)
    private let testHint = muted("")
    private var testButton: UIButton!
    private let connect = stack(spacing: 12)
    private let changeLede = label("")
    private let connectHeading = sectionLabel("Connect")
    private let pasteTarget = PasteTarget(frame: .zero)
    private var pasteControl: UIPasteControl!
    private let pasteBox = UIView()
    private var toggle: UIButton!
    private let form = stack(spacing: 8)
    private let addressField = FieldView()
    private let keyField = FieldView()
    private var show: UIButton!
    private let keyRow = UIStackView()
    private let keyError = label("", style: .footnote)
    private var connectButton: UIButton!
    private let guide = stack(spacing: 8)
    private let sees = stack(spacing: 8)
    private let seesBody = label("")
    private let credits = stack(spacing: 4)
    private let scroll = UIScrollView()
    private let content = stack(spacing: 16)

    // What the screen holds between redraws. The key is never one of them.
    private var statusText = ""
    private var statusFailed = false
    private var unreachable = false
    private var formOpen = false
    private var changing = false
    private var typedAddress = ""
    private var errorText = ""
    private var busy = false
    private var keyVisible = false

    init(_ trip: Trip) {
        self.trip = trip
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Your service"
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        statusLine.font = UIFont.preferredFont(forTextStyle: .body)
        statusLine.adjustsFontForContentSizeCategory = true
        statusLine.numberOfLines = 0
        statusLine.accessibilityIdentifier = "service-status"
        keyError.textColor = Palette.danger
        keyError.accessibilityIdentifier = "service-error"

        // Connected: facts, what it offers, Test, Change, Forget.
        testButton = secondaryButton("Test connection") { [unowned self] in test() }
        testButton.accessibilityIdentifier = "service-test"
        let change = plainButton("Change service", flush: true) { [unowned self] in
            changing.toggle()
            render()
        }
        change.accessibilityIdentifier = "service-change"
        let forget = plainButton("Forget this service", destructive: true, flush: true) { [unowned self] in confirmForget() }
        forget.configuration?.baseForegroundColor = Palette.danger
        forget.accessibilityIdentifier = "service-forget"
        have.addArrangedSubview(facts)
        have.addArrangedSubview(sectionLabel("What it offers"))
        have.addArrangedSubview(features)
        have.addArrangedSubview(testButton)
        have.addArrangedSubview(testHint)
        have.addArrangedSubview(change)
        have.addArrangedSubview(forget)
        have.setCustomSpacing(16, after: features)

        // Connect: the system's paste control is the one filled control; the address and key sit behind a toggle.
        var pasteConfig = UIPasteControl.Configuration()
        pasteConfig.baseBackgroundColor = Palette.accent
        pasteConfig.baseForegroundColor = Palette.onAccent
        pasteConfig.cornerStyle = .capsule
        pasteConfig.displayMode = .iconAndLabel
        let control = UIPasteControl(configuration: pasteConfig)
        pasteControl = control
        control.target = pasteTarget
        control.accessibilityLabel = "Paste pairing link"
        control.accessibilityIdentifier = "paste-link"
        pasteTarget.received = { [unowned self] text in
            statusText = ""
            if let text { receive(text.trimmingCharacters(in: .whitespacesAndNewlines), typed: false) } else { receive("", typed: false) }
        }
        pasteBox.addSubview(control)
        pasteBox.addSubview(pasteTarget)
        control.translatesAutoresizingMaskIntoConstraints = false
        pasteTarget.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            control.topAnchor.constraint(equalTo: pasteBox.topAnchor), control.bottomAnchor.constraint(equalTo: pasteBox.bottomAnchor),
            control.leadingAnchor.constraint(equalTo: pasteBox.leadingAnchor), control.trailingAnchor.constraint(equalTo: pasteBox.trailingAnchor),
            control.heightAnchor.constraint(greaterThanOrEqualToConstant: 56),
            pasteTarget.leadingAnchor.constraint(equalTo: pasteBox.leadingAnchor), pasteTarget.topAnchor.constraint(equalTo: pasteBox.topAnchor),
            pasteTarget.widthAnchor.constraint(equalToConstant: 1), pasteTarget.heightAnchor.constraint(equalToConstant: 1),
        ])
        toggle = plainButton("Enter the address and key", flush: true) { [unowned self] in
            formOpen.toggle()
            render()
            if formOpen { _ = addressField.becomeFirstResponder() }
        }
        toggle.accessibilityIdentifier = "service-toggle"
        configure(addressField, placeholder: "https://nav.example.org/rendezvous/", name: "Service address", id: "service-address")
        addressField.keyboardType = .URL
        addressField.textContentType = .URL
        addressField.returnKeyType = .next
        addressField.addAction(UIAction { [unowned self] _ in
            typedAddress = addressField.text ?? ""
            if !errorText.isEmpty { errorText = ""; showError() }
        }, for: .editingChanged)
        configure(keyField, placeholder: "", name: "Key", id: "service-key")
        keyField.isSecureTextEntry = true
        keyField.textContentType = .password
        keyField.returnKeyType = .go
        keyField.addAction(UIAction { [unowned self] _ in
            if !errorText.isEmpty { errorText = ""; showError() }
        }, for: .editingChanged)
        show = plainButton("Show") { [unowned self] in toggleKey() }
        show.accessibilityLabel = "Show key"
        show.accessibilityIdentifier = "service-show"
        connectButton = secondaryButton("Connect") { [unowned self] in submit() }
        connectButton.accessibilityIdentifier = "service-connect"
        keyRow.spacing = 12
        keyRow.alignment = .center
        keyRow.addArrangedSubview(keyField)
        keyRow.addArrangedSubview(show)
        let addressLabel = label("Service address", bold: true)
        let keyLabel = label("Key", bold: true)
        form.addArrangedSubview(addressLabel)
        form.addArrangedSubview(addressField)
        form.addArrangedSubview(keyLabel)
        form.addArrangedSubview(keyRow)
        form.addArrangedSubview(keyError)
        form.addArrangedSubview(connectButton)
        form.setCustomSpacing(16, after: addressField)
        connect.addArrangedSubview(changeLede)
        connect.addArrangedSubview(connectHeading)
        connect.addArrangedSubview(pasteBox)
        connect.addArrangedSubview(muted("Copy the link from your service's setup, or open it with your phone's camera."))
        connect.addArrangedSubview(toggle)
        connect.addArrangedSubview(form)
        connect.setCustomSpacing(4, after: pasteBox)

        // How to get one, only before there is one.
        guide.addArrangedSubview(sectionLabel("No service yet?"))
        let steps = [
            "Choose a computer that is always on: a home server, a Raspberry Pi 5 with an SSD, or a server you rent.",
            "Give it a web address with HTTPS.",
            "Install Docker and the Evenway service, then run its setup.",
            "Setup shows a pairing link and a QR code. Open it on this phone.",
        ]
        for (i, step) in steps.enumerated() {
            let number = label("\(i + 1)")
            number.setContentHuggingPriority(.required, for: .horizontal)
            number.widthAnchor.constraint(equalToConstant: 24).isActive = true
            number.isAccessibilityElement = false
            let line = UIStackView(arrangedSubviews: [number, label(step)])
            line.alignment = .firstBaseline
            guide.addArrangedSubview(line)
            line.isAccessibilityElement = true
            line.accessibilityLabel = "Step \(i + 1). \(step)"
        }
        guide.addArrangedSubview(muted("A rented server or a domain name costs money. The guide names no company."))
        if let url = URL(string: Service.guideURL), let host = url.host {
            let read = plainButton("Read the setup guide", flush: true) { UIApplication.shared.open(url) }
            read.accessibilityIdentifier = "service-guide"
            guide.addArrangedSubview(read)
            guide.addArrangedSubview(muted("Opens \(host) in your browser."))
        }

        sees.addArrangedSubview(sectionLabel("Who sees your routes"))
        sees.addArrangedSubview(seesBody)
        sees.addArrangedSubview(credits)

        for part in [heading, intro, statusLine, hint, have, connect, guide, sees] { content.addArrangedSubview(part) }
        content.setCustomSpacing(8, after: heading)

        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = true
        scroll.keyboardDismissMode = .interactive
        scroll.contentInsetAdjustmentBehavior = .always
        content.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(content)
        // One column, readable and no wider than 640, centred, with the keyboard's top as the scroll's foot.
        let width = content.widthAnchor.constraint(lessThanOrEqualToConstant: 640)
        let fill = content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -32)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 8),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            content.centerXAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerXAnchor),
            content.leadingAnchor.constraint(greaterThanOrEqualTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            width, fill,
        ])
        arrangeKeyRow()
        render()
    }

    private func configure(_ field: FieldView, placeholder: String, name: String, id: String) {
        field.placeholder = placeholder
        field.accessibilityLabel = name
        field.accessibilityIdentifier = id
        field.font = UIFont.preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.clearButtonMode = .never
        field.delegate = self
        field.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
    }

    /// Return in the address moves to the key; Return in the key connects.
    func textFieldShouldReturn(_ field: UITextField) -> Bool {
        if field === addressField { _ = keyField.becomeFirstResponder() } else { submit() }
        return false
    }

    /// The focused field stays above the keyboard, with Connect under it.
    func textFieldDidBeginEditing(_ field: UITextField) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self, field.isFirstResponder else { return }
            let rect = field.convert(field.bounds, to: scroll)
            let below = connectButton.convert(connectButton.bounds, to: scroll)
            scroll.scrollRectToVisible(rect.union(below).insetBy(dx: 0, dy: -8), animated: true)
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // At the short height of a phone on its side the heading drops to the section-label size.
        heading.font = routesHeadingFont(short: view.bounds.height < 480)
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        arrangeKeyRow()
    }

    /// At the largest text sizes "Show" goes under the key, at the field's right edge.
    private func arrangeKeyRow() {
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        keyRow.axis = big ? .vertical : .horizontal
        keyRow.alignment = big ? .trailing : .center
        keyRow.spacing = big ? 4 : 12
        if big { keyField.setContentHuggingPriority(.defaultLow, for: .horizontal); keyField.widthAnchor.constraint(equalTo: keyRow.widthAnchor).isActive = true }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        render()
    }

    // MARK: Drawing

    /// Say something on the screen. `failed` draws it as an error.
    func say(_ text: String, failed: Bool = false, unreachable: Bool = false) {
        statusText = text
        statusFailed = failed
        self.unreachable = unreachable
        render()
    }

    private func showError() {
        keyError.text = errorText
        keyError.isHidden = errorText.isEmpty
        keyField.invalid = !errorText.isEmpty
        addressField.invalid = !errorText.isEmpty && !typedAddress.isEmpty
        if !errorText.isEmpty { UIAccessibility.post(notification: .announcement, argument: errorText) }
    }

    private func render() {
        guard isViewLoaded else { return }
        let on = Service.connected
        intro.isHidden = on
        statusLine.text = statusText
        statusLine.textColor = statusFailed ? Palette.danger : .label
        statusLine.isHidden = statusText.isEmpty
        hint.isHidden = !(unreachable && !statusText.isEmpty)
        have.isHidden = !on
        connect.isHidden = on && !changing
        changeLede.isHidden = !on
        changeLede.text = "Connecting to another service replaces \(Service.host). Questions you answered for it are asked again."
        guide.isHidden = on
        sees.isHidden = !on
        form.isHidden = !formOpen
        toggle.accessibilityValue = formOpen ? "Expanded" : "Collapsed"
        if addressField.text != typedAddress { addressField.text = typedAddress }
        showError()
        for control in [testButton, connectButton] { control?.isEnabled = !busy }
        pasteBox.isUserInteractionEnabled = !busy
        pasteBox.alpha = busy ? 0.5 : 1
        guard on, let base = Service.base, let key = Service.key else { return }
        let info = Service.info
        facts.arrangedSubviews.forEach { $0.removeFromSuperview() }
        var rows: [(String, String, String)] = [("Address", base.absoluteString, "Address: \(base.absoluteString)")]
        if let name = info?.name, !name.isEmpty { rows.append(("Name", name, "Name: \(name)")) }
        rows.append(("Key", ServiceRules.ending(key), "Key, ending \(key.suffix(4))"))
        if Service.checked > 0 { rows.append(("Checked", ServiceRules.checkedAt(Service.checked), "Checked: \(ServiceRules.checkedAt(Service.checked))")) }
        for (name, value, spoken) in rows {
            let valueLabel = label(value)
            // A long address wraps at any character; "Ending 0000" holds together.
            if name == "Address" { valueLabel.lineBreakMode = .byCharWrapping }
            let fact = stack([label(name, style: .subheadline, bold: true, quiet: true).tinted(Palette.muted), valueLabel], spacing: 2)
            fact.isAccessibilityElement = true
            fact.accessibilityLabel = spoken
            facts.addArrangedSubview(fact)
        }
        features.arrangedSubviews.forEach { $0.removeFromSuperview() }
        if let info {
            for row in ServiceRules.featureRows(info, now: Date().timeIntervalSince1970 * 1000) {
                let mark = label(row.offered ? "✓" : "–", bold: true).tinted(row.offered ? Palette.accent : Palette.muted)
                mark.widthAnchor.constraint(equalToConstant: 28).isActive = true
                mark.setContentHuggingPriority(.required, for: .horizontal)
                let text = stack([label(row.name).tinted(row.offered ? .label : Palette.muted)] + (row.detail.isEmpty ? [] : [muted(row.detail)]), spacing: 0)
                let line = UIStackView(arrangedSubviews: [mark, text])
                line.alignment = .firstBaseline
                line.isAccessibilityElement = true
                line.accessibilityLabel = row.name + (row.offered ? ", offered" : ", not offered") + (row.detail.isEmpty ? "" : ". " + row.detail)
                features.addArrangedSubview(line)
            }
        } else {
            features.addArrangedSubview(muted("Use Test connection to see what this service offers."))
        }
        testHint.text = "Sends one request to \(Service.host)."
        seesBody.text = "Whoever runs \(Service.host) sees the start and end of each route you find, your IP address and when you asked. Every device paired with this service uses the same key."
        credits.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let lines = (info?.credits ?? []) + (info?.version.isEmpty == false ? ["Service software \(info!.version)"] : [])
        if !lines.isEmpty {
            credits.addArrangedSubview(sectionLabel("Credits from this service"))
            for line in lines { credits.addArrangedSubview(muted(line)) }
        }
    }

    // MARK: Actions

    private func toggleKey() {
        keyVisible.toggle()
        keyField.isSecureTextEntry = !keyVisible
        show.configuration?.title = keyVisible ? "Hide" : "Show"
        show.accessibilityLabel = keyVisible ? "Hide key" : "Show key"
        show.isSelected = keyVisible
    }

    /// The typed form: a key (or a whole link in the key field) with an address.
    private func submit() {
        let secret = (keyField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let address = (addressField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let linkLike = secret.range(of: "^(https?|evenway):", options: [.regularExpression, .caseInsensitive]) != nil
        guard !secret.isEmpty, ServiceRules.isKey(secret) || linkLike else {
            errorText = ServiceRules.text(.keyShape)
            return render()
        }
        if address.isEmpty, ServiceRules.isKey(secret), !Service.connected {
            errorText = "Enter the service address too."
            return render()
        }
        if ServiceRules.isKey(secret) {
            let base = address.isEmpty ? Service.base?.absoluteString ?? "" : address
            do { connectTo(try ServiceRules.normalise(base, loopback: Service.loopback), secret) }
            catch { errorText = (error as? ServiceFailure)?.message ?? ServiceRules.text(.address); render() }
            return
        }
        receive(secret, typed: true)
    }

    /// Read pasted, typed or opened text as a pairing link, then ask before anything is sent.
    func receive(_ text: String, typed: Bool) {
        let looks = text.range(of: "^(https?|evenway):", options: [.regularExpression, .caseInsensitive]) != nil
            || text.range(of: "^[A-Za-z0-9_=-]{32,}$", options: .regularExpression) != nil
        if text.isEmpty || (!typed && !looks) {
            return say("The clipboard has no pairing link. Copy it from your service's setup, or enter the address and key.", failed: true)
        }
        let link: [String: Any]
        do { link = try parsed(NavCore.pairing(text, loopback: Service.loopback)) as? [String: Any] ?? [:] }
        catch {
            let words = (error as? Service.Failed)?.message ?? ServiceRules.text(.link)
            if typed { errorText = words; return render() }
            return say(words, failed: true)
        }
        guard let secret = link["key"] as? String else { return say(ServiceRules.text(.link), failed: true) }
        let named = (link["service"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let address = named ?? (typedAddress.trimmingCharacters(in: .whitespaces).isEmpty ? nil : typedAddress) ?? Service.base?.absoluteString
        guard let address else {
            formOpen = true
            return say("This is only a key. Enter the service address with it.")
        }
        do { connectTo(try ServiceRules.normalise(address, loopback: Service.loopback), secret) }
        catch {
            formOpen = true
            errorText = (error as? ServiceFailure)?.message ?? ""
            render()
        }
    }

    /// Ask, then read the service's information file with the new key. The old service stays until the new one answers.
    private func connectTo(_ url: URL, _ secret: String) {
        let host = ServiceRules.hostOf(url)
        let old = Service.connected ? Service.host : ""
        errorText = ""
        let trip = self.trip
        ask(trip, "connect", "\(host)|\(old)", refused: { [weak self] in self?.say("Not connected. Nothing was sent.") }) { [weak self] in
            guard let self else { return }
            busy = true
            say("Connecting to \(host)…")
            Task { @MainActor [weak self] in
                let outcome = await Task.detached { () -> Result<ServiceInfo, Error> in
                    do { return .success(try ServiceRules.readInfo(try await Service.fetch(url, secret, "info.json", limit: 16 * 1024, timeout: 15), host: host)) }
                    catch { return .failure(error) }
                }.value
                guard let self else { return }
                busy = false
                switch outcome {
                case let .success(info):
                    Service.keep(url, secret, info, Date().timeIntervalSince1970 * 1000)
                    trip.dropServiceData()
                    changing = false
                    formOpen = false
                    typedAddress = ""
                    keyField.text = ""
                    keyVisible = false
                    keyField.isSecureTextEntry = true
                    show.configuration?.title = "Show"
                    trip.refreshSaved()
                    buzzSuccess()
                    say("Connected to \(host).")
                    UIAccessibility.post(notification: .screenChanged, argument: heading)
                case let .failure(error):
                    failed(error)
                    if (error as? ServiceFailure)?.kind == .key { keyField.text = "" }
                }
            }
        }
    }

    /// The words for an error, and the local-network hint under an unreachable one.
    private func failed(_ error: Error) {
        let words = (error as? ServiceFailure)?.message ?? (error as? Service.Offline)?.message ?? "Not connected."
        say(words, failed: true, unreachable: (error as? Service.Offline)?.kind == .unreachable)
    }

    private func buzzSuccess() {
        guard UIApplication.shared.applicationState == .active else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    /// One request to the service's information file. A failed test changes nothing that is stored.
    private func test() {
        guard Service.connected, !busy else { return }
        busy = true
        let host = Service.host
        say("Checking \(host)…")
        Task { @MainActor [weak self] in
            let outcome = await Task.detached { () -> Result<ServiceInfo, Error> in
                do { return .success(try ServiceRules.readInfo(try await Service.request("info.json", limit: 16 * 1024, timeout: 15), host: host)) }
                catch { return .failure(error) }
            }.value
            guard let self else { return }
            busy = false
            switch outcome {
            case let .success(info):
                let at = Date().timeIntervalSince1970 * 1000
                Service.refresh(info, at)
                say("Connected. Checked at \(ServiceRules.clock(at)).")
            case let .failure(error): failed(error)
            }
        }
    }

    /// Remove the address and key after a plain confirmation, not a consent.
    func confirmForget() {
        let alert = UIAlertController(title: "Forget this service", message: "The address and key of \(Service.host) are removed from this device. Your saved route stays. To find routes again, connect a service.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Forget", style: .destructive) { [unowned self] _ in forget() })
        present(alert, animated: true)
    }

    private func forget() {
        Service.clear()
        trip.dropServiceData()
        changing = false
        trip.refreshSaved()
        let saved = trip.saved.map { "Service forgotten. Your saved \($0.isTrip ? "trip" : "route") stays on this device." } ?? "Service forgotten."
        say(saved)
        UIAccessibility.post(notification: .layoutChanged, argument: connectHeading)
    }

    /// Focus the paste control, as arriving from the Plan card's Connect does.
    func focusPaste() {
        UIAccessibility.post(notification: .layoutChanged, argument: pasteControl)
    }

    /// ⌘V with no field focused pastes the pairing link, as the paste control does.
    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(title: "Paste pairing link", action: #selector(pasteFromKeyboard), input: "v", modifierFlags: .command)]
    }

    @objc private func pasteFromKeyboard() {
        guard !addressField.isFirstResponder, !keyField.isFirstResponder, !Service.connected || changing else { return }
        statusText = ""
        receive((UIPasteboard.general.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines), typed: false)
    }

    #if DEBUG
    /// Gallery: the state a design shot shows, set as a person's own steps would leave it.
    func gallery(form: Bool = false, change: Bool = false, status: String = "", failed: Bool = false, error: String = "", address: String = "", unreachable: Bool = false) {
        formOpen = form
        changing = change
        statusText = status
        statusFailed = failed
        self.unreachable = unreachable
        errorText = error
        typedAddress = address
        busy = false
        render()
    }

    func galleryFocusKey() { _ = keyField.becomeFirstResponder() }
    #endif
}

/// A section label: 16 bold, a heading to VoiceOver.
func sectionLabel(_ text: String) -> UILabel {
    let l = label(text, style: .headline)
    l.accessibilityTraits = .header
    return l
}

/// Plain text in the muted token, 14 pt.
func muted(_ text: String) -> UILabel {
    label(text, style: .subheadline).tinted(Palette.muted)
}

extension UILabel {
    /// The same label in another colour.
    func tinted(_ colour: UIColor) -> UILabel {
        textColor = colour
        return self
    }
}
