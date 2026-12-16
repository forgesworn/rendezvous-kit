import UIKit

/// A bundled town's name and position, for the picker's labels.
struct TownLabel {
    let name: String
    let lat: Double
    let lon: Double
}

/// The bundled towns in Great Britain and Ireland, largest first, read once.
enum TownLabels {
    static let all: [TownLabel] = {
        guard let url = Bundle.main.url(forResource: "cities.json", withExtension: "gz"),
              let data = try? gunzip(Data(contentsOf: url), limit: 32 << 20),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[Any]] else { return [] }
        return rows.compactMap { row in
            guard row.count >= 4, let name = row[0] as? String, let country = row[1] as? String, ["GB", "IE"].contains(country),
                  let lat = (row[2] as? NSNumber)?.doubleValue, let lon = (row[3] as? NSNumber)?.doubleValue else { return nil }
            return TownLabel(name: name, lat: lat, lon: lon)
        }
    }()
}

/// Choosing a point on the tile-free map: the land outline and the bundled
/// town names, drawn on the device, so moving it sends nothing. The pin stays
/// in the middle; the map moves under it. Same projection as web/picker.js.
final class PickerMapView: UIView {
    /// The pin can be used once the view is this narrow: a point is then a few metres.
    static let usableAcross = 4000.0
    static let metresPerDegree = 111_320.0
    private static let narrowest = 150.0
    /// Great Britain and Ireland: the widest view fits these in both directions.
    private static let isles = (south: 49.8, north: 60.9, west: -10.6, east: 1.8)

    /// Points per degree of latitude that fit the isles in a `size` view.
    static func fitIsles(_ size: CGSize) -> Double {
        let scaleX = cos((isles.south + isles.north) / 2 * .pi / 180)
        return min(Double(size.width) / ((isles.east - isles.west) * scaleX), Double(size.height) / (isles.north - isles.south))
    }

    var towns: [TownLabel] = [] { didSet { setNeedsDisplay() } }
    /// Points already chosen, and whether each is the start.
    var marks: [(lat: Double, lon: Double, start: Bool)] = [] { didSet { setNeedsDisplay() } }
    /// The centre, and points per degree of latitude; 0 until the first layout.
    var lat = (isles.south + isles.north) / 2
    var lon = (isles.west + isles.east) / 2
    var k = 0.0
    /// Metres to show across on the first layout; none for the whole isles.
    var startAcross: Double?
    var onMove: (() -> Void)?

    /// The names drawn last, nearest the pin first, for the readout.
    private(set) var near: [String] = []

    /// The map's own drag, which the page's scroll waits on, so a drag on the map moves the map.
    private(set) lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Palette.surface
        contentMode = .redraw
        isAccessibilityElement = true
        accessibilityLabel = "Map for choosing a point"
        accessibilityHint = "Swipe up or down to zoom. The actions move the map. Typing coordinates in the search field is another way."
        accessibilityTraits = .adjustable
        // A quarter of the view at a time; the new point is said after each move.
        accessibilityCustomActions = [("Move north", 0.0, 0.25), ("Move south", 0.0, -0.25), ("Move east", -0.25, 0.0), ("Move west", 0.25, 0.0)].map { name, dx, dy in
            UIAccessibilityCustomAction(name: name) { [weak self] _ in
                guard let self else { return false }
                pan(bounds.width * dx, bounds.height * dy)
                UIAccessibility.post(notification: .announcement, argument: accessibilityValue)
                return true
            }
        }
        addGestureRecognizer(pan)
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:))))
        let twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice(_:)))
        twice.numberOfTapsRequired = 2
        addGestureRecognizer(twice)
    }

    required init?(coder: NSCoder) { fatalError() }

    var across: Double { k > 0 ? Double(bounds.width) * Self.metresPerDegree / k : .greatestFiniteMagnitude }
    var ready: Bool { k > 0 && across <= Self.usableAcross }

    private func clamp() {
        guard bounds.width > 0, bounds.height > 0 else { return }
        k = min(max(k, Self.fitIsles(bounds.size)), Double(bounds.width) * Self.metresPerDegree / Self.narrowest)
        lat = min(max(lat, Self.isles.south), Self.isles.north)
        lon = min(max(lon, Self.isles.west), Self.isles.east)
    }

    private var scaleX: Double { cos(lat * .pi / 180) }
    func x(_ lon2: Double) -> CGFloat { CGFloat(Double(bounds.width) / 2 + (lon2 - lon) * scaleX * k) }
    func y(_ lat2: Double) -> CGFloat { CGFloat(Double(bounds.height) / 2 - (lat2 - lat) * k) }
    private func lonAt(_ x: CGFloat) -> Double { lon + (Double(x) - Double(bounds.width) / 2) / (scaleX * k) }
    private func latAt(_ y: CGFloat) -> Double { lat - (Double(y) - Double(bounds.height) / 2) / k }

    override func layoutSubviews() {
        super.layoutSubviews()
        if k == 0, bounds.width > 0, bounds.height > 0 { k = startAcross.map { Double(bounds.width) * Self.metresPerDegree / $0 } ?? Self.fitIsles(bounds.size) }
        clamp()
        moved()
    }

    /// Zoom by `factor`, keeping the point under `focus` where it is.
    func zoom(_ factor: Double, at focus: CGPoint? = nil) {
        let f = focus ?? CGPoint(x: bounds.midX, y: bounds.midY)
        let atLat = latAt(f.y)
        let atLon = lonAt(f.x)
        k *= factor
        clamp()
        lat += atLat - latAt(f.y)
        lon += atLon - lonAt(f.x)
        clamp()
        moved()
    }

    func pan(_ dx: CGFloat, _ dy: CGFloat) {
        let toLat = latAt(bounds.midY - dy)
        let toLon = lonAt(bounds.midX - dx)
        lat = toLat
        lon = toLon
        clamp()
        moved()
    }

    private func moved() {
        setNeedsDisplay()
        onMove?()
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        let t = g.translation(in: self)
        pan(t.x, t.y)
        g.setTranslation(.zero, in: self)
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        zoom(Double(g.scale), at: g.location(in: self))
        g.scale = 1
    }

    @objc private func tappedTwice(_ g: UITapGestureRecognizer) { zoom(2, at: g.location(in: self)) }

    override func accessibilityIncrement() { zoom(2) }
    override func accessibilityDecrement() { zoom(0.5) }

    override func draw(_ rect: CGRect) {
        guard k > 0 else { return }
        let south = latAt(bounds.height), north = latAt(0), west = lonAt(0), east = lonAt(bounds.width)
        Palette.mapLand.setFill()
        for polygon in Land.polygons where !(polygon.east < west || polygon.west > east || polygon.north < south || polygon.south > north) {
            let path = UIBezierPath()
            for ring in polygon.rings {
                for (i, point) in ring.enumerated() {
                    let p = CGPoint(x: x(point.0), y: y(point.1))
                    if i == 0 { path.move(to: p) } else { path.addLine(to: p) }
                }
                path.close()
            }
            path.fill()
        }
        // Larger towns first, fewer the wider the view; a name that would overlap one
        // already drawn, the pin or the zoom buttons, or run off the edge, is left out.
        // A name goes above its point, or else below it; a town under the pin is named
        // just below the pin: the place aimed at.
        // Names grow with the text size, up to a point: past it they would hide the map they name.
        let font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 13), maximumPointSize: 20, compatibleWith: traitCollection)
        let ink: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.label]
        let halo: [NSAttributedString.Key: Any] = [.font: font, .strokeColor: Palette.surface, .strokeWidth: 6]
        let mid = CGPoint(x: bounds.midX, y: bounds.midY)
        let pinBox = CGRect(x: mid.x - 14, y: mid.y - 36, width: 28, height: 40)
        var taken = [pinBox, CGRect(x: bounds.width - 72, y: 0, width: 72, height: 124)]
        let ranks = min(towns.count, Int(300 * pow(k / Self.fitIsles(bounds.size), 2)))
        var labels = 0
        // Some places share a name; the larger one, listed first, is the one named.
        var named = Set<String>()
        var drawn: [(String, CGFloat)] = []
        for town in towns.prefix(ranks) {
            if labels >= 40 { break }
            if named.contains(town.name) { continue }
            if town.lat < south || town.lat > north || town.lon < west || town.lon > east { continue }
            let tx = x(town.lon), ty = y(town.lat)
            let size = (town.name as NSString).size(withAttributes: ink)
            let under = pinBox.intersects(CGRect(x: tx - 3, y: ty - 3, width: 6, height: 6))
            // The top of each spot's text.
            let spots = under ? [mid.y + 6] : [ty - 6 - size.height, ty + 6]
            let edge = bounds.insetBy(dx: 2, dy: 2)
            let placed = spots.lazy.map { CGRect(x: tx - size.width / 2, y: $0, width: size.width, height: size.height) }
                .first { label in edge.contains(label) && !taken.contains { $0.intersects(label.insetBy(dx: -6, dy: -2)) } }
            guard let label = placed else { continue }
            taken.append(label.insetBy(dx: -6, dy: -2))
            named.insert(town.name)
            drawn.append((town.name, (tx - mid.x) * (tx - mid.x) + (ty - mid.y) * (ty - mid.y)))
            labels += 1
            UIColor.label.setFill()
            UIBezierPath(ovalIn: CGRect(x: tx - 3, y: ty - 3, width: 6, height: 6)).fill()
            (town.name as NSString).draw(in: label, withAttributes: halo)
            (town.name as NSString).draw(in: label, withAttributes: ink)
        }
        near = drawn.sorted { $0.1 < $1.1 }.map(\.0)
        for mark in marks {
            (mark.start ? Palette.accent : Palette.mapRoute).setFill()
            let r: CGFloat = mark.start ? 7 : 9
            UIBezierPath(ovalIn: CGRect(x: x(mark.lon) - r, y: y(mark.lat) - r, width: r * 2, height: r * 2)).fill()
        }
        // The pin, its point on the middle of the view.
        let c = CGPoint(x: bounds.midX, y: bounds.midY)
        let r: CGFloat = 11
        let head = CGPoint(x: c.x, y: c.y - r * 2)
        let pin = UIBezierPath()
        pin.move(to: c)
        pin.addArc(withCenter: head, radius: r, startAngle: .pi * 0.78, endAngle: .pi * 0.22, clockwise: true)
        pin.close()
        Palette.surface.setFill()
        UIBezierPath(ovalIn: CGRect(x: c.x - 3.5, y: c.y - 3.5, width: 7, height: 7)).fill()
        Palette.danger.setFill()
        pin.fill()
        Palette.surface.setFill()
        UIBezierPath(ovalIn: CGRect(x: head.x - r * 0.38, y: head.y - r * 0.38, width: r * 0.76, height: r * 0.76)).fill()
        UIColor.label.setFill()
        UIBezierPath(ovalIn: CGRect(x: c.x - 2, y: c.y - 2, width: 4, height: 4)).fill()
    }

    /// The distance shown across, in words: "120 km", "3.2 km", "800 m".
    var acrossText: String {
        let m = across
        return m >= 10000 ? "\(Int((m / 1000).rounded()))\u{00A0}km" : m >= 1000 ? String(format: "%.1f\u{00A0}km", m / 1000) : "\(Int(m.rounded()))\u{00A0}m"
    }
}

/// The map picker, over the plan: title, a line on what it sends, the map with
/// its zoom buttons, where the pin is, then Cancel and Use this point. Beside the
/// map when the screen is wider than tall.
final class PickerController: UIViewController {
    private let map = PickerMapView()
    private let heading: UILabel
    private let lede = label("Move the map until the pin is on the place. The map is drawn on this device, so moving it sends nothing.")
    // The picker's result, so the spec's muted (7.6:1), not the system's fainter secondary label.
    private let readout = label("", style: .footnote)
    private var use: UIButton!
    private var cancel: UIButton!
    private let outer = UIStackView()
    /// Portrait scrolls as a page when the words are large; the map keeps a usable height.
    private let page = UIScrollView()
    private var fill: NSLayoutConstraint!
    private var portraitMap: NSLayoutConstraint!
    private var wideFit: NSLayoutConstraint!
    private var snug: NSLayoutConstraint!
    private let side = stack(spacing: 12)
    private let sideScroll = UIScrollView()
    /// Turned: the words scroll above the buttons, which stay in view.
    private let sideColumn = UIStackView()
    /// Always in view: pinned under the page upright, under the side column turned.
    private let buttons = UIStackView()
    private var pageToEdge: NSLayoutConstraint!
    private let mapBox = UIView()
    private var sideWidth: NSLayoutConstraint!
    private var arrangedWide: Bool?
    private var arrangedLarge: Bool?
    private let onUse: (Double, Double) -> Void

    init(title: String, towns: [TownLabel], centre: (lat: Double, lon: Double)?, across: Double = 6000,
         marks: [(lat: Double, lon: Double, start: Bool)], onUse: @escaping (Double, Double) -> Void) {
        heading = label(title, style: .title2, bold: true)
        self.onUse = onUse
        super.init(nibName: nil, bundle: nil)
        map.towns = towns
        map.marks = marks
        if let centre {
            map.lat = centre.lat
            map.lon = centre.lon
            map.startAcross = across
        }
        modalPresentationStyle = UIDevice.current.userInterfaceIdiom == .pad ? .pageSheet : .fullScreen
        // Dragging the map must never dismiss the sheet.
        isModalInPresentation = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        heading.accessibilityTraits = .header
        map.accessibilityIdentifier = "picker-map"
        readout.textColor = Palette.muted
        readout.accessibilityIdentifier = "picker-readout"
        use = primaryButton("Use this point") { [unowned self] in
            let (lat, lon) = (map.lat, map.lon)
            dismiss(animated: true) { [onUse] in onUse(lat, lon) }
        }
        use.accessibilityIdentifier = "picker-use"
        cancel = secondaryButton("Cancel") { [unowned self] in dismiss(animated: true) }
        let zoom = stack(spacing: 8)
        for (symbol, name, factor) in [("plus", "Zoom in", 2.0), ("minus", "Zoom out", 0.5)] {
            var config = UIButton.Configuration.plain()
            config.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold))
            config.baseForegroundColor = .label
            config.background.backgroundColor = .systemBackground
            config.background.strokeColor = Palette.outline
            config.background.strokeWidth = 1
            config.background.cornerRadius = 12
            let button = UIButton(configuration: config, primaryAction: UIAction { [unowned self] _ in map.zoom(factor) })
            button.accessibilityLabel = name
            button.widthAnchor.constraint(equalToConstant: 48).isActive = true
            button.heightAnchor.constraint(equalToConstant: 48).isActive = true
            zoom.addArrangedSubview(button)
        }
        mapBox.backgroundColor = Palette.surface
        mapBox.layer.cornerRadius = 12
        mapBox.clipsToBounds = true
        for v in [map, zoom, outer, mapBox, side, sideScroll, page, buttons] { v.translatesAutoresizingMaskIntoConstraints = false }
        sideColumn.axis = .vertical
        sideColumn.spacing = 12
        // The words give way and scroll; the buttons keep their size.
        sideScroll.setContentHuggingPriority(.init(1), for: .vertical)
        sideScroll.setContentCompressionResistancePriority(.init(1), for: .vertical)
        buttons.setContentHuggingPriority(.required, for: .vertical)
        buttons.setContentCompressionResistancePriority(.required, for: .vertical)
        mapBox.addSubview(map)
        mapBox.addSubview(zoom)
        mapBox.setContentHuggingPriority(.init(1), for: .vertical)
        mapBox.setContentHuggingPriority(.init(1), for: .horizontal)
        mapBox.setContentCompressionResistancePriority(.init(1), for: .vertical)
        sideScroll.addSubview(side)
        page.addSubview(outer)
        page.alwaysBounceVertical = false
        page.panGestureRecognizer.require(toFail: map.pan)
        view.addSubview(page)
        let guide = view.safeAreaLayoutGuide
        let frame = page.frameLayoutGuide
        let content = page.contentLayoutGuide
        sideWidth = sideColumn.widthAnchor.constraint(equalToConstant: 320)
        pageToEdge = page.bottomAnchor.constraint(equalTo: guide.bottomAnchor)
        // At least the screen's height, so the map takes what the words leave; more when they are large.
        fill = outer.heightAnchor.constraint(greaterThanOrEqualTo: frame.heightAnchor, constant: -32)
        portraitMap = mapBox.heightAnchor.constraint(greaterThanOrEqualTo: frame.heightAnchor, multiplier: 0.5)
        wideFit = outer.heightAnchor.constraint(equalTo: frame.heightAnchor, constant: -32)
        snug = outer.heightAnchor.constraint(equalTo: frame.heightAnchor, constant: -32)
        snug.priority = .defaultLow
        NSLayoutConstraint.activate([
            map.leadingAnchor.constraint(equalTo: mapBox.leadingAnchor), map.trailingAnchor.constraint(equalTo: mapBox.trailingAnchor),
            map.topAnchor.constraint(equalTo: mapBox.topAnchor), map.bottomAnchor.constraint(equalTo: mapBox.bottomAnchor),
            zoom.trailingAnchor.constraint(equalTo: mapBox.trailingAnchor, constant: -12), zoom.topAnchor.constraint(equalTo: mapBox.topAnchor, constant: 12),
            page.leadingAnchor.constraint(equalTo: guide.leadingAnchor), page.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            page.topAnchor.constraint(equalTo: guide.topAnchor),
            outer.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 16), outer.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -16),
            outer.topAnchor.constraint(equalTo: content.topAnchor, constant: 16), outer.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -16),
            outer.widthAnchor.constraint(equalTo: frame.widthAnchor, constant: -32),
            side.leadingAnchor.constraint(equalTo: sideScroll.contentLayoutGuide.leadingAnchor), side.trailingAnchor.constraint(equalTo: sideScroll.contentLayoutGuide.trailingAnchor),
            side.topAnchor.constraint(equalTo: sideScroll.contentLayoutGuide.topAnchor), side.bottomAnchor.constraint(equalTo: sideScroll.contentLayoutGuide.bottomAnchor),
            side.widthAnchor.constraint(equalTo: sideScroll.frameLayoutGuide.widthAnchor),
        ])
        map.onMove = { [weak self] in self?.moved() }
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        let wide = view.bounds.width > view.bounds.height
        let large = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        if wide != arrangedWide || large != arrangedLarge { arrange(wide, large: large) }
    }

    private func arrange(_ wide: Bool, large: Bool) {
        arrangedWide = wide
        arrangedLarge = large
        for v in outer.arrangedSubviews + side.arrangedSubviews + buttons.arrangedSubviews + sideColumn.arrangedSubviews { v.removeFromSuperview() }
        buttons.removeFromSuperview()
        buttons.spacing = 12
        // Stacked, Use first, when turned or at the largest sizes; side by side otherwise.
        let stacked = wide || large
        buttons.axis = stacked ? .vertical : .horizontal
        buttons.distribution = stacked ? .fill : .fillEqually
        for v: UIButton in stacked ? [use, cancel] : [cancel, use] { buttons.addArrangedSubview(v) }
        if wide {
            // The map beside the words and buttons, so a turned phone keeps a usable map.
            outer.axis = .horizontal
            outer.spacing = 16
            for v in [heading, readout, lede] { side.addArrangedSubview(v) }
            sideColumn.addArrangedSubview(sideScroll)
            sideColumn.addArrangedSubview(buttons)
            outer.addArrangedSubview(mapBox)
            outer.addArrangedSubview(sideColumn)
            sideWidth.constant = min(320, view.bounds.width * 0.42)
            sideWidth.isActive = true
            pageToEdge.isActive = true
        } else {
            sideWidth.isActive = false
            pageToEdge.isActive = false
            outer.axis = .vertical
            outer.spacing = 8
            if large {
                // At the largest sizes the explanation would fill the screen: the map comes first.
                for v in [heading, mapBox, readout, lede] { outer.addArrangedSubview(v) }
                outer.setCustomSpacing(12, after: readout)
            } else {
                for v in [heading, lede, mapBox, readout] { outer.addArrangedSubview(v) }
                outer.setCustomSpacing(12, after: lede)
            }
            view.addSubview(buttons)
            let guide = view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                page.bottomAnchor.constraint(equalTo: buttons.topAnchor),
                buttons.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
                buttons.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
                buttons.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
            ])
        }
        // Only once the map is back in the page: a constraint needs both ends in one hierarchy.
        // Turned, the page does not scroll: the side column does.
        if wide {
            NSLayoutConstraint.deactivate([fill, portraitMap, snug])
            wideFit.isActive = true
        } else {
            wideFit.isActive = false
            NSLayoutConstraint.activate([fill, portraitMap, snug])
        }
    }

    private func moved() {
        use.isEnabled = map.ready
        // Kept current, so VoiceOver reads the new point after a zoom or a move. Nothing here
        // announces by itself, so a drag is not spoken frame by frame. Drawn first, so the
        // names near the pin are the ones now on the map.
        map.layer.displayIfNeeded()
        let near = nearWords(map.near)
        let text = String(format: "%.5f, %.5f", map.lat, map.lon) + (near.isEmpty ? "" : ". \(near)") + (map.ready ? "" : ". Zoom in to place the pin. The view is \(map.acrossText) across.")
        readout.text = text
        map.accessibilityValue = text
    }
}
