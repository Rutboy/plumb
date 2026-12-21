import AppKit

guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop",
      CommandLine.arguments.count == 3,
      let x = Double(CommandLine.arguments[1]), let y = Double(CommandLine.arguments[2]) else {
    fatalError("Expected the installed Plumb window")
}
let point = CGPoint(x: x, y: y)
for kind: CGEventType in [.mouseMoved, .leftMouseDown, .leftMouseUp] {
    let event = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)!
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    event.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.1)
}
