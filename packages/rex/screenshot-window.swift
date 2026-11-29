import AppKit
import ApplicationServices
import ScreenCaptureKit
import Vision

struct ScreenshotError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

@main
struct ScreenshotWindow {
    static func main() async {
        do {
            try await run()
        } catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    static func run() async throws {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count >= 2, let id = UInt32(args[0]) else {
            throw ScreenshotError("Pass the Rex window ID (or 0 for the only window) and an operation.")
        }
        guard CGPreflightScreenCaptureAccess() else {
            throw ScreenshotError("Grant Screen Recording to the terminal running the screenshot command.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let windows = content.windows.filter {
            $0.windowLayer == 0 && ["com.superlogical.rex", "com.superlogical.rex.beta"].contains(
                $0.owningApplication?.bundleIdentifier ?? ""
            )
        }
        guard let window = id == 0
                ? (windows.count == 1 ? windows.first : nil)
                : windows.first(where: { $0.windowID == id }),
              let pid = window.owningApplication?.processID else {
            throw ScreenshotError("Specify one visible Rex window. Available IDs: \(windows.map(\.windowID)).")
        }
        let operation = args[1]
        if ["ready", "type", "click", "return"].contains(operation) {
            guard AXIsProcessTrusted() else {
                throw ScreenshotError("Grant Accessibility to the terminal running the screenshot command.")
            }
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)
                    .flatMap({ $0 as? [[String: Any]] })?
                    .first(where: {
                        ($0[kCGWindowOwnerPID as String] as? pid_t) == pid
                        && ($0[kCGWindowLayer as String] as? Int) == 0
                    })?[kCGWindowNumber as String] as? UInt32 == window.windowID else {
                throw ScreenshotError("Bring the selected Rex test window to the front.")
            }
        }
        if operation == "ready" {
            print(window.windowID)
            return
        }
        if operation == "type" || operation == "return" {
            guard operation == "return" || args.count == 3 else {
                throw ScreenshotError("Pass text to type.")
            }
            let keys = operation == "return" ? [[]] : args[2].map { Array(String($0).utf16) }
            for units in keys {
                for down in [true, false] {
                    let event = CGEvent(keyboardEventSource: nil, virtualKey: operation == "return" ? 36 : 0, keyDown: down)
                    if !units.isEmpty {
                        event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                    }
                    event?.postToPid(pid)
                }
            }
            return
        }

        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        config.width = Int(window.frame.width * CGFloat(filter.pointPixelScale))
        config.height = Int(window.frame.height * CGFloat(filter.pointPixelScale))
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = true
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let request = VNRecognizeTextRequest()
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        let lines = (request.results ?? []).compactMap { observation in
            observation.topCandidates(1).first.map { ($0.string, observation.boundingBox) }
        }

        if operation == "click" {
            guard args.count == 3 else { throw ScreenshotError("Pass the visible text to click.") }
            func normalized(_ text: String) -> String {
                text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "…", with: "...")
            }
            let matches = lines.filter { normalized($0.0) == normalized(args[2]) }
            guard matches.count == 1, let rect = matches.first?.1 else {
                throw ScreenshotError("Expected exactly one visible match for \(args[2]).")
            }
            let frame = window.frame
            let point = CGPoint(
                x: frame.minX + rect.midX * frame.width,
                y: frame.minY + (1 - rect.midY) * frame.height
            )
            for type in [CGEventType.leftMouseDown, .leftMouseUp] {
                CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?
                    .postToPid(pid)
            }
        } else {
            if operation == "shot", args.count == 3 {
                let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                guard let png else { throw ScreenshotError("Could not encode the Rex window as PNG.") }
                try png.write(to: URL(fileURLWithPath: args[2]), options: .atomic)
            } else if operation != "inspect" {
                throw ScreenshotError("Use inspect, shot, click, or type.")
            }
            let json = try JSONEncoder().encode(lines.map(\.0))
            print(String(decoding: json, as: UTF8.self))
        }
    }
}
