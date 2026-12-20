import Cocoa
import WebKit
import CoreGraphics
import UniformTypeIdentifiers

struct DayActivity: Codable {
    var apps: [String: Int] = [:]
    var sites: [String: Int] = [:]
    var workSeconds: Int? = 0
    var personalSeconds: Int? = 0
    var workApps: [String: Int]? = [:]
    var personalApps: [String: Int]? = [:]
    var workSites: [String: Int]? = [:]
    var personalSites: [String: Int]? = [:]
}

struct TrackerSettings: Codable {
    var idleTimeoutSeconds: Int? = 300
    var ignoredApps: [String]? = ["Time Tracker"]
    var breakReminderMinutes: Int? = 90
    var distractionSites: [String]? = ["youtube.com", "instagram.com", "tiktok.com", "x.com", "twitter.com", "reddit.com"]
    var distractionAlertSeconds: Int? = 120
}

class ActivityMonitor {
    private let interval: TimeInterval = 1.0
    private var timer: Timer?
    private let dataDir: String
    private var store: [String: DayActivity] = [:]
    private var continuousWorkSeconds: Int = 0
    private var distractionStreakSeconds: Int = 0
    private var lastDistractionDomain: String = ""

    private let browserScripts: [String: String] = [
        "Google Chrome": "tell application \"Google Chrome\" to if (count of windows) > 0 then get URL of active tab of front window",
        "Brave Browser": "tell application \"Brave Browser\" to if (count of windows) > 0 then get URL of active tab of front window",
        "Microsoft Edge": "tell application \"Microsoft Edge\" to if (count of windows) > 0 then get URL of active tab of front window",
        "Arc": "tell application \"Arc\" to if (count of windows) > 0 then get URL of active tab of front window",
        "Dia": "tell application \"Dia\" to if (count of windows) > 0 then get URL of active tab of front window",
        "Safari": "tell application \"Safari\" to if (count of documents) > 0 then get URL of front document"
    ]

    init(dataDir: String) {
        self.dataDir = dataDir
        load()
    }

    private var jsonURL: URL {
        URL(fileURLWithPath: (dataDir as NSString).appendingPathComponent("activity.json"))
    }

    private var csvURL: URL {
        URL(fileURLWithPath: (dataDir as NSString).appendingPathComponent("activity.csv"))
    }

    private func todayKey() -> String {
        let df = DateFormatter()
        df.dateFormat = "yyyy-MM-dd"
        return df.string(from: Date())
    }

    private func formatHMS(_ seconds: Int) -> String {
        let h = seconds / 3600
        let m = (seconds % 3600) / 60
        let s = seconds % 60
        return String(format: "%02d:%02d:%02d", h, m, s)
    }

    private func escapeCSV(_ value: String) -> String {
        if value.contains(",") || value.contains("\"") || value.contains("\n") {
            return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        return value
    }

    private func load() {
        try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        guard let data = try? Data(contentsOf: jsonURL),
              let decoded = try? JSONDecoder().decode([String: DayActivity].self, from: data) else {
            return
        }
        store = decoded
    }

    private func save() {
        try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? encoder.encode(store) {
            try? data.write(to: jsonURL, options: .atomic)
        }

        var lines = ["date,type,name,seconds,duration_hms"]
        for date in store.keys.sorted(by: >) {
            guard let day = store[date] else { continue }
            for (app, secs) in day.apps.sorted(by: { $0.value > $1.value }) {
                lines.append("\(date),app,\(escapeCSV(app)),\(secs),\(formatHMS(secs))")
            }
            for (site, secs) in day.sites.sorted(by: { $0.value > $1.value }) {
                lines.append("\(date),site,\(escapeCSV(site)),\(secs),\(formatHMS(secs))")
            }
        }
        let csv = lines.joined(separator: "\n") + "\n"
        try? csv.write(to: csvURL, atomically: true, encoding: .utf8)
    }

    private func activeDomain(for appName: String) -> String? {
        guard let source = browserScripts[appName],
              let script = NSAppleScript(source: source) else {
            return nil
        }
        var err: NSDictionary?
        let result = script.executeAndReturnError(&err)
        guard err == nil,
              let urlStr = result.stringValue,
              let url = URL(string: urlStr),
              let host = url.host, !host.isEmpty else {
            return nil
        }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    func start() {
        save()
        timer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            self?.tick()
        }
    }

    private var iconsDir: String {
        (dataDir as NSString).appendingPathComponent("icons")
    }

    private func sanitizeFileName(_ name: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let cleaned = name.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
        return String(cleaned)
    }

    private func ensureAppIcon(for app: NSRunningApplication, name: String) {
        let filePath = (iconsDir as NSString).appendingPathComponent(sanitizeFileName(name) + ".png")
        if FileManager.default.fileExists(atPath: filePath) { return }
        try? FileManager.default.createDirectory(atPath: iconsDir, withIntermediateDirectories: true)
        guard let icon = app.icon ?? (app.bundleURL.map { NSWorkspace.shared.icon(forFile: $0.path) }) else {
            return
        }
        let targetSize = NSSize(width: 64, height: 64)
        let resized = NSImage(size: targetSize)
        resized.lockFocus()
        icon.draw(in: NSRect(origin: .zero, size: targetSize))
        resized.unlockFocus()
        guard let tiff = resized.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else {
            return
        }
        try? png.write(to: URL(fileURLWithPath: filePath), options: .atomic)
    }

    private var entriesURL: URL {
        URL(fileURLWithPath: (dataDir as NSString).appendingPathComponent("entries.json"))
    }

    private var settingsURL: URL {
        URL(fileURLWithPath: (dataDir as NSString).appendingPathComponent("settings.json"))
    }

    private var reloadFlagURL: URL {
        URL(fileURLWithPath: (dataDir as NSString).appendingPathComponent(".activity_reload"))
    }

    private func loadSettings() -> TrackerSettings {
        guard let data = try? Data(contentsOf: settingsURL),
              let decoded = try? JSONDecoder().decode(TrackerSettings.self, from: data) else {
            return TrackerSettings()
        }
        return decoded
    }

    private func isIdle(timeout: Int) -> Bool {
        guard timeout > 0 else { return false }
        let secs = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
        let mouseMove = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .mouseMoved)
        let mouseClick = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
        let lastInput = min(secs, min(mouseMove, mouseClick))
        return lastInput >= Double(timeout)
    }

    func activeTimerStart() -> Double? {
        guard let data = try? Data(contentsOf: entriesURL),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let active = json["active"] as? [String: Any],
              let start = active["start"] as? Double else {
            return nil
        }
        return start
    }

    private func isTrackerRunning() -> Bool {
        return activeTimerStart() != nil
    }

    private func sendNotification(title: String, message: String) {
        let escapedTitle = title.replacingOccurrences(of: "\"", with: "\\\"")
        let escapedMsg = message.replacingOccurrences(of: "\"", with: "\\\"")
        let script = "display notification \"\(escapedMsg)\" with title \"\(escapedTitle)\""
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", script]
        try? proc.run()
    }

    private func tick() {
        // Reload if server performed a reset
        if FileManager.default.fileExists(atPath: reloadFlagURL.path) {
            try? FileManager.default.removeItem(at: reloadFlagURL)
            store = [:]
            load()
        }

        let settings = loadSettings()
        let timeout = settings.idleTimeoutSeconds ?? 300
        if isIdle(timeout: timeout) {
            return
        }

        guard let app = NSWorkspace.shared.frontmostApplication,
              let name = app.localizedName, !name.isEmpty else {
            return
        }

        let ignored = (settings.ignoredApps ?? ["Time Tracker"]).map { $0.lowercased() }
        if ignored.contains(name.lowercased()) {
            return
        }

        ensureAppIcon(for: app, name: name)
        let key = todayKey()
        var day = store[key] ?? DayActivity()
        let delta = Int(interval)
        let running = isTrackerRunning()

        day.apps[name, default: 0] += delta
        if running {
            day.workSeconds = (day.workSeconds ?? 0) + delta
            var wa = day.workApps ?? [:]
            wa[name, default: 0] += delta
            day.workApps = wa
        } else {
            day.personalSeconds = (day.personalSeconds ?? 0) + delta
            var pa = day.personalApps ?? [:]
            pa[name, default: 0] += delta
            day.personalApps = pa
        }

        if let domain = activeDomain(for: name) {
            day.sites[domain, default: 0] += delta
            if running {
                var ws = day.workSites ?? [:]
                ws[domain, default: 0] += delta
                day.workSites = ws

                // Gentle distraction alert during Work mode
                let list = (settings.distractionSites ?? ["youtube.com", "instagram.com", "tiktok.com", "x.com", "twitter.com", "reddit.com"]).map { $0.lowercased() }
                let threshold = max(15, settings.distractionAlertSeconds ?? 120)
                if list.contains(where: { domain.lowercased().contains($0) }) {
                    if lastDistractionDomain == domain {
                        distractionStreakSeconds += delta
                    } else {
                        lastDistractionDomain = domain
                        distractionStreakSeconds = delta
                    }
                    if distractionStreakSeconds == threshold {
                        sendNotification(title: "Focus Mode", message: "You've been on \(domain) while Work timer is active.")
                    }
                } else {
                    distractionStreakSeconds = 0
                    lastDistractionDomain = ""
                }
            } else {
                var ps = day.personalSites ?? [:]
                ps[domain, default: 0] += delta
                day.personalSites = ps
                distractionStreakSeconds = 0
                lastDistractionDomain = ""
            }
        }

        // Break & hydration reminder during continuous Work
        if running {
            continuousWorkSeconds += delta
            let breakSecs = max(60, (settings.breakReminderMinutes ?? 90) * 60)
            if (settings.breakReminderMinutes ?? 90) > 0 && continuousWorkSeconds > 0 && continuousWorkSeconds % breakSecs == 0 {
                let mins = settings.breakReminderMinutes ?? 90
                sendNotification(title: "Time for a break", message: "\(mins) min of focus! Stretch and drink some water.")
            }
        } else {
            continuousWorkSeconds = 0
        }

        store[key] = day
        save()
    }
}

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var activityMonitor: ActivityMonitor!
    var statusItem: NSStatusItem!
    var statusTimer: Timer?
    let targetURL = URL(string: "http://localhost:4400/")!

    func appDirectory() -> String {
        let bundlePath = Bundle.main.bundlePath
        return (bundlePath as NSString).deletingLastPathComponent
    }

    func resourceDirectory() -> String {
        if let resPath = Bundle.main.resourcePath {
            let embeddedServer = (resPath as NSString).appendingPathComponent("server.mjs")
            if FileManager.default.fileExists(atPath: embeddedServer) {
                return resPath
            }
        }
        return appDirectory()
    }

    func userDataDirectory() -> String {
        let fm = FileManager.default
        let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("TimeTracker", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.path
    }

    func isServerUp() -> Bool {
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        var req = URLRequest(url: targetURL)
        req.timeoutInterval = 0.6
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                ok = true
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 0.8)
        return ok
    }

    func ensureServerRunning() {
        if isServerUp() { return }
        let dir = resourceDirectory()
        let dataDir = userDataDirectory()
        let serverPath = (dir as NSString).appendingPathComponent("server.mjs")
        let nodeCandidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        let nodeBin = nodeCandidates.first(where: { FileManager.default.fileExists(atPath: $0) }) ?? "/usr/bin/env"

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        if nodeBin == "/usr/bin/env" {
            proc.arguments = ["node", serverPath]
        } else {
            proc.arguments = [serverPath]
        }
        var env = ProcessInfo.processInfo.environment
        env["TIMETRACKER_DATA_DIR"] = dataDir
        proc.environment = env
        proc.currentDirectoryURL = URL(fileURLWithPath: dir)
        try? proc.run()

        for _ in 0..<25 {
            if isServerUp() { break }
            Thread.sleep(forTimeInterval: 0.2)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        ensureServerRunning()

        let dataDir = userDataDirectory()
        activityMonitor = ActivityMonitor(dataDir: dataDir)
        activityMonitor.start()

        let frame = NSRect(x: 0, y: 0, width: 1080, height: 740)
        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Time Tracker"
        window.center()
        window.delegate = self

        let config = WKWebViewConfiguration()
        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]
        window.contentView?.addSubview(webView)
        webView.load(URLRequest(url: targetURL))

        window.isReleasedWhenClosed = false
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        setupMainMenu()
        setupMenuBar()
    }

    func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "Quit Time Tracker", action: #selector(quitApp), keyEquivalent: "q"))
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        let redoItem = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    func webView(_ webView: WKWebView,
                 runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        if #available(macOS 11.0, *) {
            panel.allowedContentTypes = [.image, .svg, .ico, .json]
        } else {
            panel.allowedFileTypes = ["png", "jpg", "jpeg", "webp", "gif", "svg", "ico", "json"]
        }
        panel.beginSheetModal(for: window) { response in
            if response == .OK {
                completionHandler(panel.urls)
            } else {
                completionHandler(nil)
            }
        }
    }

    func makeMenuBarIcon() -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let resPath = (resourceDirectory() as NSString).appendingPathComponent("logo.svg")
        if let svgData = try? Data(contentsOf: URL(fileURLWithPath: resPath)),
           let svgText = String(data: svgData, encoding: .utf8),
           let dRange = svgText.range(of: #"d="([^"]+)""#, options: .regularExpression) {
            let dAttr = String(svgText[dRange]).replacingOccurrences(of: "d=\"", with: "").replacingOccurrences(of: "\"", with: "")
            let minX: CGFloat = 265.50
            let minY: CGFloat = 99.14
            let vbW: CGFloat = 672.34
            let vbH: CGFloat = 667.67
            let pad: CGFloat = 1.0
            let scale = min((size.width - pad * 2) / vbW, (size.height - pad * 2) / vbH)
            let offX = (size.width - vbW * scale) / 2.0 - minX * scale
            let offY = (size.height - vbH * scale) / 2.0 - minY * scale
            let img = NSImage(size: size, flipped: true) { _ in
                NSColor.black.setFill()
                let compound = NSBezierPath()
                compound.windingRule = .evenOdd
                let numRegex = try! NSRegularExpression(pattern: #"[-+]?\d*\.?\d+"#)
                for part in dAttr.components(separatedBy: "M") {
                    let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty { continue }
                    let cleaned = trimmed.replacingOccurrences(of: "Z", with: "").replacingOccurrences(of: "L", with: " ")
                    let ns = cleaned as NSString
                    let matches = numRegex.matches(in: cleaned, range: NSRange(location: 0, length: ns.length))
                    if matches.count < 6 { continue }
                    var pts: [NSPoint] = []
                    for i in stride(from: 0, to: matches.count - 1, by: 2) {
                        let x = CGFloat(Double(ns.substring(with: matches[i].range)) ?? 0) * scale + offX
                        let y = CGFloat(Double(ns.substring(with: matches[i + 1].range)) ?? 0) * scale + offY
                        pts.append(NSPoint(x: x, y: y))
                    }
                    compound.move(to: pts[0])
                    for p in pts.dropFirst() { compound.line(to: p) }
                    compound.close()
                }
                compound.fill()
                return true
            }
            img.isTemplate = true
            return img
        }
        let fallback = NSImage(size: size)
        fallback.isTemplate = true
        return fallback
    }

    func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.image = makeMenuBarIcon()
        statusItem.button?.imagePosition = .imageLeading
        statusItem.button?.title = ""
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "Open Time Tracker", action: #selector(openWindow), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "Start / Stop Timer", action: #selector(toggleTimerFromMenu), keyEquivalent: "t"))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit", action: #selector(quitApp), keyEquivalent: "q"))
        statusItem.menu = menu

        statusTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.updateStatusBar()
        }
    }

    func updateStatusBar() {
        guard let button = statusItem?.button else { return }
        if let startMs = activityMonitor.activeTimerStart() {
            let elapsed = max(0, Int((Date().timeIntervalSince1970 * 1000.0 - startMs) / 1000.0))
            let h = elapsed / 3600
            let m = (elapsed % 3600) / 60
            let s = elapsed % 60
            button.title = String(format: " %02d:%02d:%02d", h, m, s)
        } else {
            button.title = ""
        }
    }

    @objc func openWindow() {
        window.isReleasedWhenClosed = false
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func toggleTimerFromMenu() {
        let entriesURL = URL(fileURLWithPath: ((appDirectory() as NSString).appendingPathComponent("data") as NSString).appendingPathComponent("entries.json"))
        guard let data = try? Data(contentsOf: entriesURL),
              var json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        if let active = json["active"] as? [String: Any] {
            var entries = (json["entries"] as? [[String: Any]]) ?? []
            var finished = active
            finished["end"] = nowMs
            entries.insert(finished, at: 0)
            json["entries"] = entries
            json["active"] = NSNull()
        } else {
            json["active"] = [
                "id": "mb-\(nowMs)",
                "task": "Focus session",
                "project": "",
                "tags": [],
                "start": nowMs
            ]
        }
        if let out = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted]) {
            try? out.write(to: entriesURL, options: .atomic)
        }
        webView.reload()
        updateStatusBar()
    }

    @objc func quitApp() {
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            window.isReleasedWhenClosed = false
        window.makeKeyAndOrderFront(nil)
        }
        return true
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
