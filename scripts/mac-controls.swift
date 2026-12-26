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
let win = read(owner,"AXFocusedWindow") as! AXUIElement
let tree = elements(win)
// Clean hosted account only. Never log editable values or put keys on the clipboard.
if action == "ai" {
    guard CommandLine.arguments.count == 4,
          NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "app.plumb.desktop" else { exit(4) }
    let target = CommandLine.arguments[2]
    let labels = CommandLine.arguments[3].components(separatedBy: "|")
    let match = tree.first { el in
        let role = string(el,"AXRole")
        guard !rect(el).isEmpty else { return false }
        if target == "password" {
            return string(el,"AXSubrole") == "AXSecureTextField" || string(el,"AXDOMIdentifier") == "ai-api-key"
        }
        if target == "provider" && string(el,"AXDOMIdentifier") == "ai-provider" { return true }
        guard ["AXStaticText","AXButton","AXPopUpButton","AXRadioButton","AXTab","AXComboBox"].contains(role) else {return false}
        return ["AXTitle","AXDescription","AXValue"].contains { labels.contains(string(el,$0)) }
    }
    guard let el = match else {print("Missing AI control",target,labels);exit(2)}
    if target != "expect" {
        let box = rect(el)
        let point = CGPoint(x:box.midX,y:box.midY)
        send(.mouseMoved,point,0.2)
        send(.leftMouseDown,point,0.08)
        send(.leftMouseUp,point,0.6)
    }
    exit(0)
}
print("Tree",action,tree.count,rect(win))
let labels = ["settings":"Настройки","storage":"Хранилище","backup":"Создать копию","restore":"Восстановить копию","cancel":"Отмена","accept":"Восстановить","drag":"plumb-test.txt","wave":"sample.wav","play":"Воспроизвести аудио","pause":"Приостановить воспроизведение"]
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
