import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let trip = Trip()

    func sceneDidEnterBackground(_ scene: UIScene) {
        trip.leftAt = Date()
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        // After a long absence, a new visit: consent is asked again and a location start is dropped.
        if let left = trip.leftAt, Date().timeIntervalSince(left) > 30 * 60 { trip.expire() }
        trip.leftAt = nil
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let navigation = UINavigationController(rootViewController: PlanController(trip))
        navigation.navigationBar.prefersLargeTitles = true
        window.rootViewController = navigation
        window.makeKeyAndVisible()
        self.window = window
    }
}

/** A chosen start or destination; `at` is when a location fix gave it. */
struct Place {
    let name: String
    let lat: Double
    let lon: Double
    var at: Date? = nil
}

/**
 * What one visit holds, for the life of the process only. Nothing is written
 * to storage, and a refusal is never remembered as consent.
 */
final class Trip {
    /// Core work that may take a moment runs here, in turn; screens update on the main queue.
    let work = DispatchQueue(label: "navigate.work", qos: .userInitiated)
    var to: Place?
    var from: Place?
    var mode = "drive"
    var avoid: [String] = []
    var towns: NavCore.Towns?
    var plan: NavCore.Plan?
    var summary: [[String: Any]] = []
    var selected = 0
    var session: NavCore.Guide?
    var info: [String: Any] = [:]
    let locator = Locator()
    lazy var voice = Voice()
    var voiceOn = false
    var allowed = Set<String>()
    var leftAt: Date?
    /// Called when a long absence ends the visit, for the screens to redraw.
    var onExpire: (() -> Void)?

    func expire() {
        allowed.removeAll()
        if from?.at != nil { from = nil }
        onExpire?()
    }

    /// The town directory shipped with the app, indexed on first use. Called on `work`.
    func directory() throws -> NavCore.Towns {
        if let towns { return towns }
        guard let url = Bundle.main.url(forResource: "cities.json", withExtension: "gz") else { throw Service.Failed(message: "The town list is missing.") }
        let data = try gunzip(Data(contentsOf: url), limit: 32 << 20)
        let made = try NavCore.towns(rows: String(decoding: data, as: UTF8.self))
        towns = made
        return made
    }

    func closePlan() {
        stopGuidance()
        let plan = self.plan
        self.plan = nil
        work.async { plan?.close() }
    }

    func stopGuidance() {
        locator.stop()
        let session = self.session
        self.session = nil
        session?.close()
        if voiceOn { voice.stop() }
    }
}

// MARK: - Formatting

func distance(_ m: Double) -> String {
    if m < 1000 { return "\(max(10, Int((m / 10).rounded()) * 10)) m" }
    return String(format: m < 10_000 ? "%.1f km" : "%.0f km", m / 1000)
}

func duration(_ minutes: Double) -> String {
    let total = max(1, Int(minutes.rounded()))
    return total >= 60 ? "\(total / 60) h \(total % 60) min" : "\(total) min"
}

func clock(_ date: Date) -> String {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_GB")
    format.dateFormat = "HH:mm"
    return format.string(from: date)
}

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

    /// Explain each kind of disclosure before its first use in this visit.
    func ask(_ trip: Trip, _ kind: String, _ arg: String? = nil, refused: @escaping () -> Void, then: @escaping () -> Void) {
        let key = kind == "postcode" ? "\(kind):\(arg ?? "")" : kind
        if trip.allowed.contains(key) { return then() }
        let (title, text): (String, String) = switch kind {
        case "postcode": ("Look up a postcode", "Download the postcode list for area \(arg ?? "") from \(Service.host). Only the area letters are sent; the full postcode is matched on this device. The server also sees your IP address.")
        case "location": ("Use your location", "Read this device’s position to set the start. It stays on this device unless you then ask for routes, which sends the start point.")
        case "route": ("Find routes online", "Send the start and destination to \(Service.host) to calculate road routes. The server receives your IP address and these two points. Repeated requests can reveal your movement. Comparing the routes then happens on this device.")
        default: ("Follow with your location", "Use this device’s position to guide you. Positions are processed on this device and never uploaded by this app. Location stops when you press Stop, arrive or leave the app.")
        }
        let alert = UIAlertController(title: title, message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { _ in refused() })
        alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in
            trip.allowed.insert(key)
            then()
        })
        present(alert, animated: true)
    }
}
