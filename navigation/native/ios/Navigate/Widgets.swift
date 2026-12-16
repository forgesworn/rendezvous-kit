import UIKit

// Views drawn in code: the design tokens, turn glyphs and the route map.

// MARK: - Palette

/// The design tokens as dynamic colours, with Increase Contrast variants where the design names them.
enum Palette {
    private static func hex(_ value: UInt32) -> UIColor {
        UIColor(red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }

    private static func dynamic(_ light: UInt32, _ dark: UInt32, high: UInt32? = nil) -> UIColor {
        UIColor { traits in
            if traits.userInterfaceStyle == .dark { return hex(dark) }
            if traits.accessibilityContrast == .high, let high { return hex(high) }
            return hex(light)
        }
    }

    static let accent = dynamic(0x006D8F, 0x4CC9F0, high: 0x005A75)
    static let onAccent = dynamic(0xFFFFFF, 0x04121F)
    static let accentContainer = dynamic(0xD7ECF4, 0x123A4F)
    static let outline = dynamic(0x5F7790, 0x6F87A0, high: 0x41566B)
    /// Secondary text where the system's secondary label (about 3.4:1 on white) is too faint: the spec's `muted`.
    static let muted = dynamic(0x41566B, 0xB6C3D1)
    static let surface = dynamic(0xE9F1F7, 0x13263A)
    static let danger = dynamic(0xB3261E, 0xFF8A80)
    static let guidePanel = dynamic(0x0D1B2A, 0x13263A)
    static let guideCanvas = dynamic(0xFFFFFF, 0x08121C)
    static let guideInk = hex(0xF1F5F9)
    static let guideMuted = hex(0xB6C3D1)
    static let guideArrow = hex(0xFFB627)
    static let guideCaution = hex(0xFF8A80)
    static let guideDivider = hex(0x2B4560)
    static let guideText = dynamic(0x0D1B2A, 0xF1F5F9)
    static let guideSubtle = dynamic(0x41566B, 0xB6C3D1)
    /// The Stop and Done edge: 2 wide in the outline colour at night, where the panel fill meets a near-black canvas; none by day.
    static let guideStopEdge = UIColor { $0.userInterfaceStyle == .dark ? hex(0x6F87A0) : .clear }
    static let guideAction = dynamic(0x005A75, 0x4CC9F0)
    static let guideOnAction = dynamic(0xFFFFFF, 0x04121F)
    static let mapLand = dynamic(0xD4E2EC, 0x1D3349)
    static let mapRoute = dynamic(0xC26A00, 0xFFB627)
    static let mapRouteAlt = dynamic(0x5F7790, 0x6F87A0)
    static let mapWorks = dynamic(0x9A6A00, 0xFFD166)
    static let mapEvent = dynamic(0xB3261E, 0xFF6B6B)
    static let ink = UIColor.label
}

// MARK: - Field

/// A text field in the design's style: surface fill, a 1 pt outline edge (3:1), 2 pt accent when focused and 2 pt danger in error.
final class FieldView: UITextField {
    var invalid = false { didSet { restyle() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        borderStyle = .none
        backgroundColor = Palette.surface
        layer.cornerRadius = 12
        layer.cornerCurve = .continuous
        let inset = UIView(frame: CGRect(x: 0, y: 0, width: 16, height: 1))
        leftView = inset
        leftViewMode = .always
        restyle()
    }

    required init?(coder: NSCoder) { fatalError() }

    private func restyle() {
        let colour = invalid ? Palette.danger : (isFirstResponder ? Palette.accent : Palette.outline)
        layer.borderColor = colour.resolvedColor(with: traitCollection).cgColor
        layer.borderWidth = invalid || isFirstResponder ? 2 : 1
    }

    override func becomeFirstResponder() -> Bool {
        let result = super.becomeFirstResponder()
        restyle()
        return result
    }

    override func resignFirstResponder() -> Bool {
        let result = super.resignFirstResponder()
        restyle()
        return result
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        restyle()
    }
}

// MARK: - Turn glyph

/// A turn glyph on the 32 grid, scaled to its box. It never mirrors for a right-to-left layout.
/// The lanes at the junction ahead, left to right in the road's own order whatever the
/// language: preferred lanes filled in guideArrow, lanes also possible outlined in it, and the
/// rest outlined faintly with muted arrows. One image to VoiceOver, named by `show`.
final class LaneRowView: UIView {
    private var lanes: [Lane] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        semanticContentAttribute = .forceLeftToRight
        isOpaque = false
        contentMode = .redraw
        isAccessibilityElement = true
        accessibilityTraits = .image
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ lanes: [Lane], described: String) {
        guard lanes != self.lanes || described != accessibilityLabel else { return }
        self.lanes = lanes
        accessibilityLabel = described
        invalidateIntrinsicContentSize()
        setNeedsDisplay()
    }

    override var intrinsicContentSize: CGSize {
        CGSize(width: CGFloat(lanes.count) * 36 + CGFloat(max(0, lanes.count - 1)) * 4, height: 44)
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        let n = CGFloat(lanes.count)
        guard n > 0 else { return }
        let gap: CGFloat = 4
        // Tiles narrow when the row does not fit, and never widen.
        let w = min(36, (bounds.width - (n - 1) * gap) / n)
        let h = min(44, bounds.height)
        // The arrows' 32 x 36 grid in a 28 x 32 box, as on the web.
        let k = min(w * 28 / 36 / 32, h * 32 / 44 / 36)
        let colour = { (c: UIColor) in c.resolvedColor(with: self.traitCollection) }
        for (i, lane) in lanes.enumerated() {
            let x = CGFloat(i) * (w + gap)
            var box = CGRect(x: x, y: 0, width: w, height: h)
            let ink: UIColor
            switch laneKind(lane) {
            case "preferred":
                colour(Palette.guideArrow).setFill()
                UIBezierPath(roundedRect: box, cornerRadius: 8).fill()
                ink = colour(Palette.guidePanel)
            case "possible":
                box = box.insetBy(dx: 1, dy: 1)
                let edge = UIBezierPath(roundedRect: box, cornerRadius: 8)
                edge.lineWidth = 2
                colour(Palette.guideArrow).setStroke()
                edge.stroke()
                ink = colour(Palette.guideInk)
            default:
                box = box.insetBy(dx: 0.5, dy: 0.5)
                let edge = UIBezierPath(roundedRect: box, cornerRadius: 8)
                edge.lineWidth = 1
                colour(Palette.guideDivider).setStroke()
                edge.stroke()
                ink = colour(Palette.guideMuted)
            }
            ink.setStroke()
            for mark in laneMarks(lane) {
                guard let d = laneArrows[mark.shape] else { continue }
                let path = TurnView.path(d)
                if mark.mirror { path.apply(CGAffineTransform(translationX: 32, y: 0).scaledBy(x: -1, y: 1)) }
                path.apply(CGAffineTransform(translationX: x + (w - 32 * k) / 2, y: (h - 36 * k) / 2).scaledBy(x: k, y: k))
                path.lineWidth = (mark.thin ? 1.6 : 3.2) * k
                path.lineCapStyle = .round
                path.lineJoinStyle = .round
                path.stroke()
            }
        }
    }
}

final class TurnView: UIView {
    private let shapeLayer = CAShapeLayer()
    private let count = UILabel()
    private var shape: String?
    private var mirror = false
    private var colour: UIColor = Palette.guideArrow
    private var exit: Int?

    override init(frame: CGRect) {
        super.init(frame: frame)
        semanticContentAttribute = .forceLeftToRight
        isAccessibilityElement = false
        shapeLayer.fillColor = nil
        shapeLayer.lineCap = .round
        shapeLayer.lineJoin = .round
        layer.addSublayer(shapeLayer)
        count.textAlignment = .center
        count.adjustsFontSizeToFitWidth = true
        count.isAccessibilityElement = false
        addSubview(count)
    }

    required init?(coder: NSCoder) { fatalError() }

    /// Show a glyph (or a named shape, such as the off-route mark) in a colour.
    func show(_ glyph: Glyph?, colour: UIColor, named: String? = nil) {
        shape = named ?? glyph?.shape
        mirror = named == nil && glyph?.mirror == true
        exit = glyph?.count
        self.colour = colour
        isHidden = false
        setNeedsLayout()
    }

    /// An absolute M, L, Q and C path, as the glyph tables write them.
    static func path(_ d: String) -> UIBezierPath {
        let path = UIBezierPath()
        var tokens: [String] = []
        var number = ""
        for c in d {
            if "MLQC".contains(c) {
                if !number.isEmpty { tokens.append(number); number = "" }
                tokens.append(String(c))
            } else if c == " " {
                if !number.isEmpty { tokens.append(number); number = "" }
            } else { number.append(c) }
        }
        if !number.isEmpty { tokens.append(number) }
        var i = 0
        func n() -> CGFloat { defer { i += 1 }; return CGFloat(Double(tokens[i]) ?? 0) }
        while i < tokens.count {
            let command = tokens[i]; i += 1
            switch command {
            case "M": path.move(to: CGPoint(x: n(), y: n()))
            case "L": path.addLine(to: CGPoint(x: n(), y: n()))
            case "Q": let c = CGPoint(x: n(), y: n()); path.addQuadCurve(to: CGPoint(x: n(), y: n()), controlPoint: c)
            case "C": let c1 = CGPoint(x: n(), y: n()); let c2 = CGPoint(x: n(), y: n()); path.addCurve(to: CGPoint(x: n(), y: n()), controlPoint1: c1, controlPoint2: c2)
            default: break
            }
        }
        return path
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let box = min(bounds.width, bounds.height)
        guard box > 0, let shape, let d = glyphPaths[shape] else { shapeLayer.path = nil; count.isHidden = true; return }
        let k = box / 32
        var transform = CGAffineTransform(translationX: (bounds.width - box) / 2, y: (bounds.height - box) / 2).scaledBy(x: k, y: k)
        let path = TurnView.path(d)
        if mirror { path.apply(CGAffineTransform(translationX: 32, y: 0).scaledBy(x: -1, y: 1)) }
        path.apply(transform)
        transform = .identity
        shapeLayer.path = path.cgPath
        shapeLayer.strokeColor = colour.resolvedColor(with: traitCollection).cgColor
        shapeLayer.lineWidth = 3 * k
        // The exit count shows only at boxes of 36 and above.
        count.isHidden = !(exit != nil && box >= 36)
        count.text = exit.map(String.init)
        // Sized by the glyph's box, so it does not follow Dynamic Type; scaledFont with the same maximum says so.
        count.font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: 0.36 * box, weight: .bold), maximumPointSize: 0.36 * box)
        count.adjustsFontForContentSizeCategory = true
        count.textColor = colour
        count.frame = bounds
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsLayout()
    }
}

// MARK: - Report mark

/// The colour of a report of this kind: works, or an event.
func reportColour(_ kind: String) -> UIColor { kind == "works" ? Palette.mapWorks : Palette.mapEvent }

/// A report's triangle, the shape of its pin on the map, for the chip and the list.
final class ReportMark: UIView {
    private let kind: String

    init(kind: String, size: CGFloat) {
        self.kind = kind
        super.init(frame: .zero)
        backgroundColor = .clear
        isAccessibilityElement = false
        translatesAutoresizingMaskIntoConstraints = false
        widthAnchor.constraint(equalToConstant: size).isActive = true
        heightAnchor.constraint(equalToConstant: size).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override func draw(_ rect: CGRect) {
        let k = min(bounds.width, bounds.height) / 20
        let path = UIBezierPath()
        path.move(to: CGPoint(x: 10 * k, y: 2 * k))
        path.addLine(to: CGPoint(x: 19 * k, y: 18 * k))
        path.addLine(to: CGPoint(x: 1 * k, y: 18 * k))
        path.close()
        reportColour(kind).resolvedColor(with: traitCollection).setFill()
        path.fill()
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }
}

// MARK: - Stop badge

/// The stop's number in a 28 point accent disc; with no number, the destination dot. Decorative: the
/// field and row names carry the number for assistive technology, so it is no element.
final class BadgeView: UIView {
    var number: Int? { didSet { setNeedsDisplay() } }

    init(number: Int?) {
        self.number = number
        super.init(frame: .zero)
        backgroundColor = .clear
        contentMode = .redraw
        isAccessibilityElement = false
        translatesAutoresizingMaskIntoConstraints = false
        widthAnchor.constraint(equalToConstant: 28).isActive = true
        heightAnchor.constraint(equalToConstant: 28).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override func draw(_ rect: CGRect) {
        guard let g = UIGraphicsGetCurrentContext() else { return }
        let c = CGPoint(x: bounds.midX, y: bounds.midY)
        if let number {
            g.setFillColor(Palette.accent.resolvedColor(with: traitCollection).cgColor)
            g.fillEllipse(in: bounds)
            let text = NSAttributedString(string: "\(number)", attributes: [.font: UIFont.boldSystemFont(ofSize: 14), .foregroundColor: Palette.onAccent.resolvedColor(with: traitCollection)])
            let size = text.size()
            text.draw(at: CGPoint(x: c.x - size.width / 2, y: c.y - size.height / 2))
        } else {
            g.setFillColor(Palette.mapRoute.resolvedColor(with: traitCollection).cgColor)
            g.fillEllipse(in: CGRect(x: c.x - 9, y: c.y - 9, width: 18, height: 18))
        }
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }
}

// MARK: - Route map

/// Route data for the map; points are latitude first.
struct MapData {
    /// Traffic reports on the chosen route: where each meets it, and its kind.
    var pins: [(lat: Double, lon: Double, kind: String)] = []
    var routes: [[(Double, Double)]] = []
    var selected = 0
    var start: (Double, Double)?
    var end: (Double, Double)?
    var position: (Double, Double)?
    var away = false
    var follow = false
    var land = false
    /// A trip with stops: every leg's chosen route, in the one colour, with no alternatives.
    var legs: [[(Double, Double)]] = []
    /// The stops' markers on a trip, numbered from 1 in travel order.
    var stops: [(Double, Double)] = []
    /// On a leg between stops, the numbers of the stops at its ends, drawn in place of the start ring or destination dot.
    var startStop: Int?
    var endStop: Int?
}

/// The tile-free route map, drawn from the route geometry alone, so drawing it
/// reveals nothing. Same projection and layers as web/map.js.
final class RouteMapView: UIView {
    var data = MapData() { didSet { setNeedsDisplay() } }
    var guidance = false { didSet { setNeedsDisplay() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = true
        contentMode = .redraw
        isAccessibilityElement = true
        accessibilityLabel = "Route map"
        accessibilityTraits = .image
    }

    required init?(coder: NSCoder) { fatalError() }

    private func resolved(_ colour: UIColor) -> CGColor { colour.resolvedColor(with: traitCollection).cgColor }

    override func draw(_ rect: CGRect) {
        guard let g = UIGraphicsGetCurrentContext() else { return }
        let d = data
        let background = guidance ? Palette.guideCanvas : Palette.surface
        g.setFillColor(resolved(background))
        g.fill(bounds)
        var south = 90.0, north = -90.0, west = 180.0, east = -180.0
        var any = false
        func extend(_ lat: Double, _ lon: Double) {
            any = true
            south = min(south, lat); north = max(north, lat); west = min(west, lon); east = max(east, lon)
        }
        if d.follow, let p = d.position {
            // About 700 m across, centred on the position.
            let dLat = 0.0032
            let dLon = dLat / cos(p.0 * .pi / 180)
            extend(p.0 - dLat, p.1 - dLon)
            extend(p.0 + dLat, p.1 + dLon)
        } else {
            for r in d.routes + d.legs { for p in r { extend(p.0, p.1) } }
            for p in d.stops { extend(p.0, p.1) }
            if let s = d.start { extend(s.0, s.1) }
            if let e = d.end { extend(e.0, e.1) }
            if any, north - south < 0.01, east - west < 0.01 {
                extend(south - 0.005, west - 0.008)
                extend(north + 0.005, east + 0.008)
            }
        }
        if !any { south = 49.8; north = 59.5; west = -8.6; east = 2.1 }
        let w = bounds.width, h = bounds.height
        let midLat = (south + north) / 2
        let scaleX = cos(midLat * .pi / 180)
        let pad = 28.0
        let spanX = max(1e-6, (east - west) * scaleX)
        let spanY = max(1e-6, north - south)
        let k = min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY)
        let cx = (west + east) / 2
        func x(_ lon: Double) -> CGFloat { CGFloat(w / 2 + (lon - cx) * scaleX * k) }
        func y(_ lat: Double) -> CGFloat { CGFloat(h / 2 - (lat - midLat) * k) }

        if d.land, d.routes.isEmpty {
            g.setFillColor(resolved(Palette.mapLand))
            for polygon in Land.polygons {
                if polygon.east < west - 5 || polygon.west > east + 5 || polygon.north < south - 5 || polygon.south > north + 5 { continue }
                for ring in polygon.rings {
                    guard let first = ring.first else { continue }
                    g.move(to: CGPoint(x: x(first.0), y: y(first.1)))
                    for p in ring.dropFirst() { g.addLine(to: CGPoint(x: x(p.0), y: y(p.1))) }
                    g.closePath()
                }
                g.fillPath()
            }
        }
        func stroke(_ r: [(Double, Double)], _ colour: CGColor, _ width: CGFloat) {
            // At most 1,500 vertices, keeping both ends.
            let count = min(r.count, 1500)
            guard count > 1 else { return }
            let step = r.count <= 1500 ? 1.0 : Double(r.count - 1) / 1499
            g.setStrokeColor(colour)
            g.setLineWidth(width)
            g.setLineCap(.round)
            g.setLineJoin(.round)
            for n in 0..<count {
                let p = r[min(r.count - 1, Int((Double(n) * step).rounded()))]
                if n == 0 { g.move(to: CGPoint(x: x(p.1), y: y(p.0))) } else { g.addLine(to: CGPoint(x: x(p.1), y: y(p.0))) }
            }
            g.strokePath()
        }
        for (i, r) in d.routes.enumerated() where i != d.selected {
            stroke(r, resolved(Palette.mapRouteAlt).copy(alpha: 0.8) ?? resolved(Palette.mapRouteAlt), 5)
        }
        if d.routes.indices.contains(d.selected) {
            stroke(d.routes[d.selected], resolved(background), 11)
            stroke(d.routes[d.selected], resolved(Palette.mapRoute), 7)
        }
        for r in d.legs {
            stroke(r, resolved(background), 11)
            stroke(r, resolved(Palette.mapRoute), 7)
        }
        for pin in d.pins {
            // Pinned where the report meets the route, as the web draws it.
            let c = CGPoint(x: x(pin.lon), y: y(pin.lat))
            g.move(to: CGPoint(x: c.x, y: c.y - 11)); g.addLine(to: CGPoint(x: c.x + 10, y: c.y + 7)); g.addLine(to: CGPoint(x: c.x - 10, y: c.y + 7)); g.closePath()
            g.setFillColor(resolved(reportColour(pin.kind)))
            g.fillPath()
            g.move(to: CGPoint(x: c.x, y: c.y - 11)); g.addLine(to: CGPoint(x: c.x + 10, y: c.y + 7)); g.addLine(to: CGPoint(x: c.x - 10, y: c.y + 7)); g.closePath()
            g.setStrokeColor(resolved(background)); g.setLineWidth(2)
            g.strokePath()
        }
        /// A stop: one shape everywhere, an accent disc with its number, ringed in the map's background.
        func marker(_ number: Int, at c: CGPoint) {
            g.setFillColor(resolved(Palette.accent))
            g.fillEllipse(in: CGRect(x: c.x - 11, y: c.y - 11, width: 22, height: 22))
            g.setStrokeColor(resolved(background)); g.setLineWidth(3)
            g.strokeEllipse(in: CGRect(x: c.x - 11, y: c.y - 11, width: 22, height: 22))
            let text = NSAttributedString(string: "\(number)", attributes: [.font: UIFont.boldSystemFont(ofSize: 12), .foregroundColor: Palette.onAccent.resolvedColor(with: traitCollection)])
            let size = text.size()
            text.draw(at: CGPoint(x: c.x - size.width / 2, y: c.y - size.height / 2))
        }
        if let s = d.start, let number = d.startStop {
            marker(number, at: CGPoint(x: x(s.1), y: y(s.0)))
        } else if let s = d.start {
            let c = CGPoint(x: x(s.1), y: y(s.0))
            g.setFillColor(resolved(guidance ? background : Palette.surface))
            g.fillEllipse(in: CGRect(x: c.x - 7, y: c.y - 7, width: 14, height: 14))
            g.setStrokeColor(resolved(Palette.accent)); g.setLineWidth(4)
            g.strokeEllipse(in: CGRect(x: c.x - 7, y: c.y - 7, width: 14, height: 14))
        }
        for (i, p) in d.stops.enumerated() { marker(i + 1, at: CGPoint(x: x(p.1), y: y(p.0))) }
        if let e = d.end, let number = d.endStop {
            marker(number, at: CGPoint(x: x(e.1), y: y(e.0)))
        } else if let e = d.end {
            let c = CGPoint(x: x(e.1), y: y(e.0))
            g.setFillColor(resolved(Palette.mapRoute))
            g.fillEllipse(in: CGRect(x: c.x - 9, y: c.y - 9, width: 18, height: 18))
            g.setStrokeColor(resolved(background)); g.setLineWidth(3)
            g.strokeEllipse(in: CGRect(x: c.x - 9, y: c.y - 9, width: 18, height: 18))
        }
        if let p = d.position {
            let c = CGPoint(x: x(p.1), y: y(p.0))
            g.setFillColor(resolved(Palette.accent).copy(alpha: 0.25) ?? resolved(Palette.accent))
            g.fillEllipse(in: CGRect(x: c.x - 16, y: c.y - 16, width: 32, height: 32))
            g.setFillColor(resolved(d.away ? Palette.danger : Palette.accent))
            g.fillEllipse(in: CGRect(x: c.x - 8, y: c.y - 8, width: 16, height: 16))
            g.setStrokeColor(resolved(guidance ? background : Palette.surface)); g.setLineWidth(3)
            g.strokeEllipse(in: CGRect(x: c.x - 8, y: c.y - 8, width: 16, height: 16))
        }
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }
}

/// The land outline, from the bundled Natural Earth file, read once.
enum Land {
    struct Polygon {
        let rings: [[(Double, Double)]]
        let west: Double, south: Double, east: Double, north: Double
    }

    /// Longitude then latitude, as the file has them.
    static let polygons: [Polygon] = {
        guard let url = Bundle.main.url(forResource: "land", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let features = root["features"] as? [[String: Any]] else { return [] }
        var out: [Polygon] = []
        for feature in features {
            guard let geometry = feature["geometry"] as? [String: Any], let type = geometry["type"] as? String else { continue }
            let box = feature["bbox"] as? [Double] ?? [-180, -90, 180, 90]
            let polygons: [[[[Double]]]]
            if type == "Polygon" { polygons = [geometry["coordinates"] as? [[[Double]]] ?? []] } else { polygons = geometry["coordinates"] as? [[[[Double]]]] ?? [] }
            for rings in polygons {
                out.append(Polygon(rings: rings.map { $0.map { ($0[0], $0[1]) } }, west: box[0], south: box[1], east: box[2], north: box[3]))
            }
        }
        return out
    }()
}

// MARK: - Controls

func primaryButton(_ title: String, _ action: @escaping () -> Void) -> UIButton {
    var config = UIButton.Configuration.filled()
    config.title = title
    config.buttonSize = .large
    config.cornerStyle = .capsule
    config.baseBackgroundColor = Palette.accent
    config.baseForegroundColor = Palette.onAccent
    config.titleLineBreakMode = .byWordWrapping
    let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
    return button
}

func secondaryButton(_ title: String, _ action: @escaping () -> Void) -> UIButton {
    var config = UIButton.Configuration.tinted()
    config.title = title
    config.buttonSize = .large
    config.cornerStyle = .capsule
    config.baseBackgroundColor = Palette.accent
    config.baseForegroundColor = Palette.accent
    config.titleLineBreakMode = .byWordWrapping
    let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
    return button
}

/// A text button. `flush` takes away the side padding, so its words sit on the edge of the field above it.
func plainButton(_ title: String, destructive: Bool = false, flush: Bool = false, _ action: @escaping () -> Void) -> UIButton {
    var config = UIButton.Configuration.plain()
    config.title = title
    if flush { config.contentInsets = NSDirectionalEdgeInsets(top: config.contentInsets.top, leading: 0, bottom: config.contentInsets.bottom, trailing: config.contentInsets.trailing) }
    config.baseForegroundColor = destructive ? .systemRed : Palette.accent
    let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
    button.contentHorizontalAlignment = .leading
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    return button
}

/// A light haptic for a card, or the felt moments of guidance. Only while the app is in front.
func buzz(_ kind: Buzz) {
    guard UIApplication.shared.applicationState == .active else { return }
    switch kind {
    case .select: UISelectionFeedbackGenerator().selectionChanged()
    case .now: UIImpactFeedbackGenerator(style: .light).impactOccurred()
    case .deviation: UINotificationFeedbackGenerator().notificationOccurred(.warning)
    case .arrived: UINotificationFeedbackGenerator().notificationOccurred(.success)
    }
}

// MARK: - Action bar

/**
 * The Save and Start buttons of a trip or a route: pinned under the list in a bar, or, when pinned they would take
 * more than a third of the pane's height (large text on a phone held sideways), at the end of the scrolling content,
 * so the route, the legs and the heading can all be reached.
 */
final class ActionPlacement {
    private let bar: UIView
    private let buttons: UIStackView
    private let column: UIStackView
    private let scroll: UIScrollView
    private let pinned: [NSLayoutConstraint]
    private let collapsed: NSLayoutConstraint
    private(set) var inline = false

    init(bar: UIView, buttons: UIStackView, column: UIStackView, scroll: UIScrollView, pinned: [NSLayoutConstraint]) {
        self.bar = bar
        self.buttons = buttons
        self.column = column
        self.scroll = scroll
        self.pinned = pinned
        collapsed = bar.heightAnchor.constraint(equalToConstant: 0)
    }

    /// Place the buttons for the pane `view` now has. Called from layout; it only acts when the answer changes.
    func update(in view: UIView) {
        // What the bar would take: the buttons at the pane's width, their margins and the home indicator's space.
        let width = max(1, (scroll.bounds.width > 0 ? scroll.bounds.width : view.bounds.width) - 32)
        let fitted = buttons.systemLayoutSizeFitting(CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
                                                    withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
        let barHeight = fitted + 24 + view.safeAreaInsets.bottom + 1
        let paneHeight = view.bounds.height - view.safeAreaInsets.top
        let wanted = barHeight > paneHeight / 3
        if wanted != inline {
            inline = wanted
            if wanted {
                NSLayoutConstraint.deactivate(pinned)
                column.addArrangedSubview(buttons)
                column.setCustomSpacing(16, after: column.arrangedSubviews.dropLast().last ?? buttons)
                collapsed.isActive = true
            } else {
                collapsed.isActive = false
                buttons.removeFromSuperview()
                bar.addSubview(buttons)
                NSLayoutConstraint.activate(pinned)
            }
            bar.isHidden = wanted
        }
        // Inline, the end of the content clears the home indicator itself.
        let inset: CGFloat = inline ? view.safeAreaInsets.bottom : 0
        if scroll.contentInset.bottom != inset { scroll.contentInset.bottom = inset }
    }
}
