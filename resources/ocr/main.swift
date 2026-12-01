import Foundation
import AppKit
import Vision
import ApplicationServices
import CoreGraphics

// hts-helper — macOS native bridge for Hts.
// Commands:
//   ax-text            Read the selected text of the focused UI element via Accessibility.
//   copy               Post a Cmd+C keyboard event (clipboard fallback).
//   trusted            Report whether this process is trusted for Accessibility.
//   ocr <image-path> [langs]  Vision text recognition; optional comma-separated
//                             ordered language tags (e.g. ja-JP,zh-Hans,en-US).

func emit(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
          let text = String(data: data, encoding: .utf8) else {
        print("{}")
        return
    }
    print(text)
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

// MARK: - Accessibility

func readSelectedText() -> String? {
    let system = AXUIElementCreateSystemWide()
    var focusedRef: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(
        system,
        kAXFocusedUIElementAttribute as CFString,
        &focusedRef
    )
    guard status == .success, let ref = focusedRef else { return nil }

    let element = unsafeBitCast(ref, to: AXUIElement.self)
    var selectedRef: CFTypeRef?
    let readStatus = AXUIElementCopyAttributeValue(
        element,
        kAXSelectedTextAttribute as CFString,
        &selectedRef
    )
    guard readStatus == .success else { return nil }
    return selectedRef as? String
}

func postCmdC() {
    let source = CGEventSource(stateID: .hidSystemState)
    let command: CGKeyCode = 0x37 // kVK_Command
    let c: CGKeyCode = 0x08       // kVK_ANSI_C

    let cmdDown = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: true)
    let cDown = CGEvent(keyboardEventSource: source, virtualKey: c, keyDown: true)
    let cUp = CGEvent(keyboardEventSource: source, virtualKey: c, keyDown: false)
    let cmdUp = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: false)

    cmdDown?.flags = .maskCommand
    cDown?.flags = .maskCommand
    cUp?.flags = .maskCommand
    cmdUp?.flags = []

    cmdDown?.post(tap: .cghidEventTap)
    cDown?.post(tap: .cghidEventTap)
    cUp?.post(tap: .cghidEventTap)
    cmdUp?.post(tap: .cghidEventTap)
}

// MARK: - Vision OCR

func recognize(imagePath: String, languages: [String]) {
    guard let image = NSImage(contentsOfFile: imagePath),
          let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        fail("cannot open image: \(imagePath)")
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if #available(macOS 12.0, *) {
        // Vision treats recognitionLanguages as a PRIORITY list: putting
        // Chinese/English first makes pure Japanese come back empty, and
        // putting Japanese first turns simplified Chinese into wrong kanji.
        // The caller supplies the ordered list for this capture. Keep only
        // languages this macOS actually supports, then fall back to CJK+EN.
        let supported = (try? VNRecognizeTextRequest.supportedRecognitionLanguages(
            for: .accurate, revision: request.revision)) ?? []
        let chosen = languages.filter { supported.contains($0) }
        request.recognitionLanguages = chosen.isEmpty ? ["zh-Hans", "en-US"] : chosen
    }

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
    } catch {
        fail("vision failed: \(error.localizedDescription)")
    }

    let observations = request.results ?? []
    // Vision uses a bottom-left origin. Sort top-to-bottom, then left-to-right.
    let sorted = observations.sorted { a, b in
        if abs(a.boundingBox.origin.y - b.boundingBox.origin.y) > 0.008 {
            return a.boundingBox.origin.y > b.boundingBox.origin.y
        }
        return a.boundingBox.origin.x < b.boundingBox.origin.x
    }

    var lines: [String] = []
    for observation in sorted {
        if let candidate = observation.topCandidates(1).first {
            let line = candidate.string.trimmingCharacters(in: .whitespaces)
            if !line.isEmpty { lines.append(line) }
        }
    }

    emit([
        "text": lines.joined(separator: "\n"),
        "lines": lines,
        "engine": "vision"
    ])
}

// MARK: - Dispatch

let args = CommandLine.arguments
guard args.count >= 2 else {
    fail("usage: hts-helper <ax-text|copy|trusted|ocr> [image-path]")
}

switch args[1] {
case "ax-text":
    emit(["text": readSelectedText() ?? ""])
case "copy":
    postCmdC()
    emit(["ok": true])
case "trusted":
    emit(["trusted": AXIsProcessTrusted()])
case "ocr":
    guard args.count >= 3 else { fail("ocr requires an image path") }
    // Optional third argument: comma-separated, ordered Vision language tags.
    let languages = args.count >= 4
        ? args[3].split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }
        : []
    recognize(imagePath: args[2], languages: languages)
default:
    fail("unknown command: \(args[1])")
}
