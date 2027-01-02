import AppKit
import ApplicationServices

let env = ProcessInfo.processInfo.environment
guard env["GITHUB_ACTIONS"] == "true", env["ACCEPTANCE_HOST"] == "github-hosted",
      env["RUNNER_OS"] == "macOS", env["GITHUB_REPOSITORY"] == "Rutboy/plumb",
      env["GITHUB_REF"] == "refs/heads/main", env["GITHUB_EVENT_NAME"] == "workflow_dispatch",
      env["GITHUB_WORKFLOW_REF"] == "Rutboy/plumb/.github/workflows/installed.yml@refs/heads/main"
else { fatalError("Disposable CI only") }
let action = CommandLine.arguments[1]
guard AXIsProcessTrusted() else { fatalError("No existing accessibility permission") }
func app(_ id: String) -> AXUIElement {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: id)
    precondition(running.count == 1)
    return AXUIElementCreateApplication(running[0].processIdentifier)
}
func read(_ el: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success else { return nil }
    return value
}
func string(_ el: AXUIElement, _ key: String) -> String {
    read(el,key) as? String ?? ""
}
func rect(_ el: AXUIElement) -> CGRect {
    var point = CGPoint.zero
    var size = CGSize.zero
    if let v = read(el,"AXPosition") { AXValueGetValue(v as! AXValue, .cgPoint, &point) }
    if let v = read(el,"AXSize") { AXValueGetValue(v as! AXValue, .cgSize, &size) }
    return CGRect(origin: point, size:size)
}
func elements(_ el: AXUIElement, _ depth: Int = 0) -> [AXUIElement] {
    if depth > 24 {return []}
    let children = read(el,"AXChildren") as? [AXUIElement] ?? []
    return [el] + children.flatMap {elements($0, depth+1)}
}
func send(_ kind: CGEventType, _ point: CGPoint, _ seconds: Double) {
    let e = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)!
    e.setIntegerValueField(.mouseEventClickState,value:1)
    e.post(tap:.cghidEventTap)
    Thread.sleep(forTimeInterval:seconds)
}
let plumb = app("app.plumb.desktop")
if action == "target" {
    guard let focus = read(plumb,"AXFocusedUIElement") else { exit(3) }
    let editor = focus as! AXUIElement
    let bounds = rect(editor)
    guard string(editor,"AXRole") == "AXTextArea" && bounds.minX > 380 && !bounds.isEmpty else { exit(3) }
    print(Int(bounds.minX+min(60,bounds.width/2)),Int(bounds.minY+min(12,bounds.height/2)))
    exit(0)
}
let finder = action == "drag" || action == "wave"
let owner = finder ? app("com.apple.finder") : plumb
// Clean hosted account only. Never log editable values or put keys on the clipboard.
if action == "ai" {
    guard CommandLine.arguments.count == 4 else { exit(4) }
    let target = CommandLine.arguments[2]
    let labels = CommandLine.arguments[3].components(separatedBy: "|")
    print("Checking",target,labels)
    func press(_ code: CGKeyCode) {
        guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop" else {exit(3)}
        for down in [true,false] {
            CGEvent(keyboardEventSource:nil, virtualKey:code, keyDown:down)?.post(tap:.cghidEventTap)
        }
        Thread.sleep(forTimeInterval:0.3)
    }
    func focus(_ el: AXUIElement) -> Bool {
        _ = AXUIElementSetAttributeValue(el,"AXFocused" as CFString,kCFBooleanTrue)
        Thread.sleep(forTimeInterval:0.25)
        if let focused = read(plumb,"AXFocusedUIElement") {
            let item = focused as! AXUIElement
            print("Keyboard focus",string(item,"AXRole"))
            if CFEqual(item,el) {return true}
            let id = string(el,"AXDOMIdentifier")
            if !id.isEmpty && string(item,"AXDOMIdentifier") == id {return true}
        }
        return read(el,"AXFocused") as? Bool == true
    }
    if target == "option" {
        // Source order in ConnectionSection: None, OpenAI, OpenRouter.
        let index: Int
        switch labels.first {
        case "None": index = 0
        case "OpenAI": index = 1
        case "OpenRouter": index = 2
        default: exit(4)
        }
        guard let focused = read(plumb,"AXFocusedUIElement") else {exit(3)}
        let role = string(focused as! AXUIElement,"AXRole")
        print("Popup focus",role)
        guard !["AXTextField","AXTextArea"].contains(role) else {exit(3)}
        press(115) // Home
        for _ in 0..<index {press(125)} // Down
        press(36) // Return
        exit(0)
    }
    let deadline = Date().addingTimeInterval(12)
    while Date() < deadline {
        Thread.sleep(forTimeInterval:0.25)
        guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop" else {continue}
        // WKWebView can temporarily lose AXFocusedWindow while a popup closes.
        // Only search Plumb's own windows and reacquire all nodes after a render.
        let windows = read(plumb,"AXWindows") as? [AXUIElement] ?? []
        let tree = windows.flatMap { elements($0) }
        let match = tree.first { el in
            let role = string(el,"AXRole")
            let id = string(el,"AXDOMIdentifier")
            if target == "provider" {
                return id == "ai-provider" || (role == "AXComboBox" && !rect(el).isEmpty)
            }
            if target == "password" {
                return (string(el,"AXSubrole") == "AXSecureTextField" || id == "ai-api-key") && !rect(el).isEmpty
            }
            if role == "AXTextField" || role == "AXTextArea" || id == "ai-api-key" { return false }
            guard ["AXStaticText","AXButton","AXPopUpButton","AXRadioButton","AXTab","AXComboBox",
                   "AXListBoxOption","AXMenuItem","AXRow","AXGroup"].contains(role) else {return false}
            let attributes = role == "AXGroup" ? ["AXTitle","AXDescription"] : ["AXTitle","AXDescription","AXValue","AXValueDescription"]
            return attributes.contains { labels.contains(string(el,$0)) } && !rect(el).isEmpty
        }
        guard let el = match else {continue}
        print("Matched",target,string(el,"AXRole"),rect(el))
        if target == "expect" { exit(0) }
        let box = rect(el)
        guard !box.isEmpty && NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop" else {continue}
        if target == "provider" {
            // WKWebView reported a 915 x 350 trigger in CI. Clicking the
            // midpoint left focus on AXGroup instead of opening the list.
            // Focus the DOM control itself and open Radix with the keyboard.
            if read(el,"AXExpanded") as? Bool == true { exit(0) }
            if focus(el) {
                press(49)
                exit(0)
            }
            // If programmatic focus is unavailable, use the trigger's
            // trailing icon, never the center of the oversized AX rectangle.
            let icon = CGPoint(x:box.maxX-20,y:box.maxY-18)
            guard windows.contains(where:{rect($0).contains(icon)}) else {continue}
            send(.mouseMoved,icon,0.2)
            send(.leftMouseDown,icon,0.08)
            send(.leftMouseUp,icon,0.6)
            if read(el,"AXExpanded") as? Bool == true { exit(0) }
            if let focused = read(plumb,"AXFocusedUIElement") {
                let role = string(focused as! AXUIElement,"AXRole")
                if ["AXListBoxOption","AXList","AXListBox","AXRow","AXMenuItem"].contains(role) { exit(0) }
            }
            continue
        }
        if target == "password" && focus(el) {exit(0)}
        if string(el,"AXRole") == "AXButton" && box.height > 80 &&
            AXUIElementPerformAction(el,"AXPress" as CFString) == .success {
            Thread.sleep(forTimeInterval:0.6)
            exit(0)
        }
        let point = CGPoint(x:box.midX,y:box.midY)
        send(.mouseMoved,point,0.2)
        send(.leftMouseDown,point,0.08)
        send(.leftMouseUp,point,0.6)
        exit(0)
    }
    print("Timed out waiting for Plumb control",target,labels)
    exit(2)
}
let storageButtons = [
    "storage-ready": ["Analyze", "Анализировать"],
    "backup": ["Create backup", "Создать копию"],
    "restore": ["Restore backup", "Восстановить копию"],
]
if let names = storageButtons[action] {
    let deadline = Date().addingTimeInterval(12)
    while Date() < deadline {
        guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop" else { exit(3) }
        if let focused = read(plumb, "AXFocusedWindow"),
           let button = elements(focused as! AXUIElement).first(where: { el in
               string(el, "AXRole") == "AXButton" &&
               read(el, "AXEnabled") as? Bool == true &&
               ["AXTitle", "AXDescription", "AXValue"].contains { names.contains(string(el, $0)) }
           }) {
            // Analyze is enabled only after a complete storage report loads.
            if action == "storage-ready" {
                print("Verified complete storage report in Settings")
                exit(0)
            }
            // Storage details and transfer controls can push Backups outside
            // the scroll viewport. Activate the labeled control without using
            // its screen coordinates.
            let result = AXUIElementPerformAction(button, "AXPress" as CFString)
            guard result == .success else {
                print("AXPress failed for", action, result.rawValue)
                exit(2)
            }
            exit(0)
        }
        Thread.sleep(forTimeInterval: 0.25)
    }
    print("Timed out waiting for an enabled Storage button", action, names)
    exit(2)
}
guard let focused = read(owner,"AXFocusedWindow") else {print("No focused window for",action);exit(3)}
let win = focused as! AXUIElement
let tree = elements(win)
print("Tree",action,tree.count,rect(win))
let labels = ["settings":"Настройки","storage":"Хранилище","cancel":"Отмена","accept":"Восстановить","drag":"plumb-test.txt","wave":"sample.wav","play":"Воспроизвести аудио","pause":"Приостановить воспроизведение"]
if action == "panel" {
    let windows = read(plumb, "AXWindows") as? [AXUIElement] ?? []
    for w in windows {print("Window",string(w,"AXTitle"),string(w,"AXSubrole"))}
    precondition(windows.count > 1 || tree.contains { string($0,"AXRole") == "AXSheet" } || string(win,"AXSubrole") == "AXDialog")
    exit(0)
}
let name = labels[action]!
var matched: AXUIElement?
for el in tree {
    let role = string(el,"AXRole")
    if action == "pause" && role == "AXSlider" {
        print("Current seconds", read(el, "AXValue") ?? "unavailable" as CFString)
    }
    if !finder && !["AXButton","AXRadioButton","AXTab","AXStaticText","AXLink","AXPopUpButton"].contains(role) {continue}
    let values = ["AXTitle","AXDescription","AXValue","AXHelp"].map {string(el,$0)}
    if values.contains(name) || values.contains(where:{$0.hasPrefix(name + ",")}) {
        print("Match",name,role,rect(el))
        if !rect(el).isEmpty && matched == nil {matched=el}
    }
}
if matched == nil {
    print("Missing",name)
    for el in tree where ["AXButton","AXRadioButton","AXPopUpButton"].contains(string(el,"AXRole")) {
        print("Button",string(el,"AXTitle"),string(el,"AXDescription"))
    }
    exit(2)
}
let box = rect(matched!)
let point = CGPoint(x:box.midX,y:box.midY)
if finder {
    precondition(NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.finder")
    guard CommandLine.arguments.count == 4, let x = Double(CommandLine.arguments[2]), let y = Double(CommandLine.arguments[3]), x > 380 else {exit(4)}
    let end = CGPoint(x:x,y:y)
    print("Drop from",point,"to",end)
    send(.mouseMoved,point,0.3)
    send(.leftMouseDown,point,0.2)
    for i in 1...60 {
        let f = CGFloat(i)/60
        send(.leftMouseDragged,CGPoint(x:point.x+f*(end.x-point.x),y:point.y+f*(end.y-point.y)),0.025)
    }
    send(.leftMouseUp,end,0.5)
} else {
    precondition(NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop")
    send(.mouseMoved,point,0.2)
    send(.leftMouseDown,point,0.08)
    send(.leftMouseUp,point,0.5)
}
