import CoreLocation
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        #if DEBUG
        // The gallery holds fixtures in memory and never reads or seeds a stored service.
        if UserDefaults.standard.string(forKey: "NavGallery") != nil {
            Service.inject(nil, nil, nil)
            return true
        }
        #endif
        // The service is read before anything can ask for it. A check build can start with none seeded.
        Service.start(seed: !(Service.loopback && UserDefaults.standard.bool(forKey: "NavNoSeed")))
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let trip = Trip()
    private var waiting: Timer?

    func sceneDidEnterBackground(_ scene: UIScene) {
        trip.left()
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        trip.returned()
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let navigation = UINavigationController(rootViewController: PlanController(trip))
        navigation.navigationBar.prefersLargeTitles = true
        window.rootViewController = navigation
        window.makeKeyAndVisible()
        self.window = window
        #if DEBUG
        Gallery.run(trip, navigation)
        #endif
        // A pairing link that launched the app: read, then asked about. Nothing is sent unasked.
        if let url = options.urlContexts.first?.url { receive(url) }
    }

    /// A pairing link while the app is running.
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url { receive(url) }
    }

    /// Only the app's own scheme is a pairing link here: an https link needs an associated domain, which this app has
    /// none for, so it opens in the browser, and its text is pasted into Your service instead.
    private func receive(_ url: URL) {
        guard url.scheme?.lowercased() == "evenway", url.host?.lowercased() == "pair" else { return }
        // A second link replaces a waiting one. The link, with its key, is held in memory only.
        trip.pendingLink = url.absoluteString
        deliver()
    }

    /// Open the waiting link when nothing is in the way: never during guidance, over a dialog or sheet, or while a trip is found.
    private func deliver() {
        guard let text = trip.pendingLink else {
            waiting?.invalidate()
            waiting = nil
            return
        }
        guard let navigation = window?.rootViewController as? UINavigationController, let plan = navigation.viewControllers.first as? PlanController else { return poll() }
        let busy = trip.session != nil || navigation.topViewController is GuideController || navigation.presentedViewController != nil || plan.isFinding
        guard !busy else { return poll() }
        trip.pendingLink = nil
        waiting?.invalidate()
        waiting = nil
        plan.openService(animated: false)?.receive(text, typed: false)
    }

    /// Look again shortly: the link waits for guidance, a dialog or a trip search to end.
    private func poll() {
        guard waiting == nil else { return }
        waiting = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.deliver() }
    }
}

// Formatting helpers (distance, duration, clock) live in Glyphs.swift.

/// A number for JSON, in Swift's shortest form.
func number(_ value: Double) -> String { value.isFinite ? "\(value)" : "null" }

// MARK: - Views

func label(_ text: String = "", style: UIFont.TextStyle = .body, bold: Bool = false, quiet: Bool = false) -> UILabel {
    let label = UILabel()
    label.text = text
    var font = UIFont.preferredFont(forTextStyle: style)
    if bold, let heavier = font.fontDescriptor.withSymbolicTraits(.traitBold) { font = UIFont(descriptor: heavier, size: 0) }
    label.font = font
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.textColor = quiet ? .secondaryLabel : .label
    return label
}

/// A status line that VoiceOver reads when it changes.
final class StatusLabel: UILabel {
    override var text: String? {
        didSet {
            guard text != oldValue, let text, !text.isEmpty else { return }
            UIAccessibility.post(notification: .announcement, argument: text)
        }
    }
}

func status() -> StatusLabel {
    let label = StatusLabel()
    label.font = UIFont.preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.textColor = .label
    return label
}

func button(_ title: String, prominent: Bool = false, _ action: @escaping () -> Void) -> UIButton {
    var config: UIButton.Configuration = prominent ? .filled() : .tinted()
    config.title = title
    config.titleAlignment = .center
    config.buttonSize = .large
    let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
    return button
}

func stack(_ views: [UIView] = [], spacing: CGFloat = 12) -> UIStackView {
    let stack = UIStackView(arrangedSubviews: views)
    stack.axis = .vertical
    stack.spacing = spacing
    return stack
}

extension UIViewController {
    /// A scrolling column that stays above the keyboard.
    func column(_ content: UIStackView) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.alwaysBounceVertical = true
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        content.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(content)
        let margins = scroll.contentLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            content.topAnchor.constraint(equalTo: margins.topAnchor, constant: 16),
            content.bottomAnchor.constraint(equalTo: margins.bottomAnchor, constant: -24),
            content.leadingAnchor.constraint(equalTo: view.readableContentGuide.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: view.readableContentGuide.trailingAnchor),
        ])
        return scroll
    }

    /// Explain each kind of disclosure before its first use in this visit, in a sheet:
    /// title, lede, labelled facts, then a verb.
    /// A new route is asked about every time, so its answer is never kept.
    func ask(_ trip: Trip, _ kind: String, _ arg: String? = nil, extra: [String: Any] = [:], refused: @escaping () -> Void, then: @escaping () -> Void) {
        // A remembered answer is for one service: the host is part of its key.
        let key = ServiceRules.consentKey(Service.host, kind, kind == "postcode" ? arg ?? "" : nil)
        let everyTime = everyTimeDisclosures.contains(kind)
        if !everyTime, trip.allowed.contains(key) { return then() }
        present(ConsentSheet(disclosure(kind, arg, extra: extra), yes: { if !everyTime { trip.allowed.insert(key) }; then() }, no: refused), animated: true)
    }
}

/// Disclosures asked about every time, whose answer is never kept.
/// A trip with stops is never covered by the route consent, and never covers it.
let everyTimeDisclosures: Set<String> = ["reroute", "save", "firstWalk", "walk", "stops", "connect"]

/// What each consent says: title, lede, labelled facts and the verb.
struct Disclosure {
    let title: String
    let lede: String
    let facts: [(String, String)]
    let verb: String
}

/// `extra` carries what a trip changes: `where` ("stop 2", "the destination" or "") for a walk check on a trip's leg,
/// `replaces` and `stops` for a save.
func disclosure(_ kind: String, _ arg: String?, extra: [String: Any] = [:]) -> Disclosure {
    let permission: [(String, String)] = CLLocationManager().authorizationStatus == .notDetermined ? [("Permission", "Your device asks for permission next.")] : []
    switch kind {
    case "postcode":
        return Disclosure(title: "Look up postcode area \(arg ?? "")", lede: "Your full postcode is matched on this device, from a list for its area.",
                          facts: [("Sent to", Service.host), ("What is sent", "Only the area letters, \(arg ?? "")."), ("Whoever runs this service sees", "Your IP address and the area.")], verb: "Look up")
    case "location":
        return Disclosure(title: "Use your location", lede: "Your position is read once, to set the start.",
                          facts: [("Sent to", "Nowhere now."), ("Later", "If you find routes from it, your position is sent as the start of that request."), ("Positioning", "iOS may also use nearby Wi-Fi to find it.")] + permission, verb: "Use location")
    case "route":
        return Disclosure(title: "Find routes online", lede: "Routes are calculated on a server.",
                          facts: [("Sent to", Service.host), ("What is sent", "Your start and destination, how you travel and any roads to avoid. Nothing else."),
                                  ("Whoever runs this service sees", "Your IP address and these two points. Repeated requests can reveal your movement."), ("On this device", "Comparing the routes.")], verb: "Find routes")
    case "stops":
        // `arg` is the number of legs, and so of requests.
        return Disclosure(title: "Find routes with stops", lede: "Each leg of the trip is calculated on a server, one leg at a time.",
                          facts: [("Sent to", Service.host),
                                  ("What is sent", "\(arg ?? "0") requests, one for each leg. Each carries only its leg's two points, how you travel and any roads to avoid. Nothing else."),
                                  ("Whoever runs this service sees", "Your IP address and the points of each request. Requests from one IP address can be linked, so together they can show your whole trip."),
                                  ("On this device", "Your stay times, and putting the legs together into one trip."),
                                  ("If you cancel", "Legs already requested have been sent. The rest are not.")], verb: "Find routes")
    case "reroute":
        // `arg` is "staged" when the journey has walks or stops, so a new route runs to this part's end.
        let what = arg == "staged" ? "Your current position and where this part of the journey ends." : "Your current position and the destination."
        return Disclosure(title: "New route from here", lede: "A new route is calculated on the server.",
                          facts: [("Sent to", Service.host), ("What is sent", what), ("Whoever runs this service sees", "Your IP address and where you are now.")], verb: "Find new route")
    case "firstWalk", "walk":
        // `arg` is the straight-line gap in metres. On a trip's leg, `where` names where the leg ends:
        // "stop 2", or "the destination" on the last leg; "" for a single route.
        let first = kind == "firstWalk"
        let gap = distance(Double(arg ?? "") ?? 0)
        let leg = extra["where"] as? String
        let stop = leg.flatMap { $0.hasPrefix("stop") ? $0 : nil }
        return Disclosure(title: first ? "Check the first walk" : "Check the final walk",
                          lede: first ? "The road route starts about \(gap) from your start, in a straight line." : "The road route ends about \(gap) from \(stop ?? "the destination"), in a straight line.",
                          facts: [("Sent to", Service.host),
                                  ("What is sent", first ? "Your start and where the road route begins, nothing else." : "Where the road route ends and \(stop ?? "your destination"), nothing else."),
                                  ("Whoever runs this service sees", "Your IP address and these two points."),
                                  ("Then", "A walk that reaches both points is added to this \(leg == nil ? "route" : "leg"). Check parking and access.")], verb: "Check walk")
    case "traffic":
        let wales = trafficSources().contains { $0.core == .wales }
        let scotland = trafficSources().contains { $0.core == .scotland }
        let kept = wales && scotland ? "Matching reports to your routes. Welsh reports expire after 20 minutes, and each Scottish entry when its works end."
            : wales ? "Matching reports to your routes. Welsh reports expire after 20 minutes." : "Matching reports to your routes. Each Scottish entry expires when its works end."
        return Disclosure(title: "Check traffic reports", lede: wales && scotland ? "Two shared files, the same for everyone." : "One shared file, the same for everyone.",
                          facts: [("Sent to", Service.host), ("What is sent", "Nothing about your routes."), ("Whoever runs this service sees", "Your IP address."),
                                  ("On this device", kept)], verb: "Check reports")
    case "connect":
        // `arg` is "{new host}|{old host}", the old one empty when no service is set.
        let host = (arg ?? "").components(separatedBy: "|").first ?? ""
        let old = (arg ?? "").components(separatedBy: "|").dropFirst().joined(separator: "|")
        return Disclosure(title: "Connect to \(host)", lede: "Routes you find will be calculated by this service.",
                          facts: [("Sent to", host), ("What is sent now", "One request with your service key, to read what the service offers."),
                                  ("Whoever runs this service sees", "Your IP address now. Later, the points of each route you ask for, and when. Choose a service you run, or one run by someone you trust."),
                                  ("On this device", "The address and key, until you forget the service. The key is not shown again in full.")]
                              + (old.isEmpty ? [] : [("Replaces", "Your current service, \(old). Questions you answered for it are asked again.")]), verb: "Connect")
    case "lists":
        return Disclosure(title: "Download the full place lists", lede: "The planner's full street and place lists for Great Britain and Ireland, searched on this device.",
                          facts: [("Sent to", Service.host), ("What is sent", "Nothing about your search. Two shared files, the same for everyone, 16 MB in all."), ("Whoever runs this service sees", "Your IP address."),
                                  ("On this device", "The lists are kept in memory while the app runs, and never saved.")], verb: "Download")
    case "save":
        // `arg` is the name of the route already saved, when there is one. For a trip, `stops` is its number
        // of stops; `replaces` names what is saved, whatever it is.
        let stops = extra["stops"] as? Int
        let replaces = extra["replaces"] as? String
        return Disclosure(title: "Save for offline use", lede: "",
                          facts: [("Kept on", "This device, until you delete it."), ("Not backed up", "The app leaves it out of device backups.")]
                              + (stops.map { [("Includes", "Your start, \($0) \($0 == 1 ? "stop" : "stops") and destination, the stay times, and the chosen route for each leg.")] } ?? [])
                              + (replaces.map { [("Replaces", $0)] } ?? arg.map { [("Replaces", "Your saved route to \($0)")] } ?? [])
                              + [("Not covered", "A different route still needs a connection.")], verb: "Save")
    default:
        return Disclosure(title: "Follow with your location", lede: "Your position guides you turn by turn.",
                          facts: [("On this device", "This app does not send your position while you follow the route. Asking for a new route sends it, and you are asked first."), ("Positioning", "iOS may also use nearby Wi-Fi to find it."),
                                  ("In the background", "Guidance continues if you switch apps or lock the screen. iOS shows a blue location indicator while it does."),
                                  ("Stops", "When you arrive or press Stop.")] + permission, verb: "Start guidance")
    }
}

/// The consent sheet: medium and large detents with a grabber; a form sheet on iPad.
final class ConsentSheet: UIViewController {
    private let content: Disclosure
    private let yes: () -> Void
    private let no: () -> Void
    private var answered = false

    init(_ content: Disclosure, yes: @escaping () -> Void, no: @escaping () -> Void) {
        self.content = content
        self.yes = yes
        self.no = no
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
        if let sheet = sheetPresentationController {
            // Large text needs the whole height, so the sheet opens at the large detent alone.
            sheet.detents = UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory ? [.large()] : [.medium(), .large()]
            sheet.prefersGrabberVisible = true
            sheet.prefersScrollingExpandsWhenScrolledToEdge = false
        }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let title = label(content.title, style: .title2, bold: true)
        title.accessibilityIdentifier = "consent-title"
        title.accessibilityTraits = .header
        var rows: [UIView] = [title] + (content.lede.isEmpty ? [] : [label(content.lede)])
        for (name, value) in content.facts {
            let fact = stack([label(name, style: .subheadline, bold: true, quiet: true), label(value)], spacing: 2)
            fact.isAccessibilityElement = true
            fact.accessibilityLabel = "\(name): \(value)"
            rows.append(fact)
        }
        let body = stack(rows, spacing: 14)
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        body.translatesAutoresizingMaskIntoConstraints = false
        let notNow = secondaryButton("Not now") { [unowned self] in answer(false) }
        notNow.accessibilityIdentifier = "consent-no"
        let verb = primaryButton(content.verb) { [unowned self] in answer(true) }
        verb.accessibilityIdentifier = "consent-yes"
        let buttons = UIStackView(arrangedSubviews: [notNow, verb])
        buttons.spacing = 12
        buttons.translatesAutoresizingMaskIntoConstraints = false
        // At accessibility sizes the buttons stack at full width and scroll with the text, so neither is
        // cramped, and each label stays whole. Otherwise they sit side by side, pinned under the text.
        let big = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        if big {
            buttons.axis = .vertical
            buttons.distribution = .fill
            body.addArrangedSubview(buttons)
            body.setCustomSpacing(24, after: body.arrangedSubviews[body.arrangedSubviews.count - 2])
        } else {
            buttons.distribution = .fillEqually
        }
        view.addSubview(scroll)
        if !big { view.addSubview(buttons) }
        scroll.addSubview(body)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor, constant: 28),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
            scroll.bottomAnchor.constraint(equalTo: big ? view.safeAreaLayoutGuide.bottomAnchor : buttons.topAnchor, constant: big ? 0 : -12),
            body.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            body.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            body.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor),
        ])
        if !big {
            NSLayoutConstraint.activate([
                buttons.leadingAnchor.constraint(equalTo: scroll.leadingAnchor),
                buttons.trailingAnchor.constraint(equalTo: scroll.trailingAnchor),
                buttons.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            ])
        }
    }

    private func answer(_ value: Bool) {
        answered = true
        dismiss(animated: true) { value ? self.yes() : self.no() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Swiping the sheet away is a refusal.
        if !answered { answered = true; no() }
    }
}
