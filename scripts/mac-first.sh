set -euo pipefail
node scripts/require-hosted.mjs installed darwin
app=/Applications/Plumb.app
db="$HOME/Library/Application Support/app.plumb.desktop/plumb.sqlite3"
control="$RUNNER_TEMP/first-controls"
swiftc scripts/mac-controls.swift -o "$control"
open "$app"
sleep 12
osascript -e 'tell application "Plumb" to activate'
"$control" ai click 'Create meeting|Создать встречу'
osascript <<'APPLESCRIPT'
delay 2
tell application "System Events" to tell process "plumb"
  if not frontmost then error "Lost Plumb focus"
  if role of (value of attribute "AXFocusedUIElement") is not "AXTextField" then error "Missing meeting title"
  keystroke "864259"
  delay 1
  key code 36
end tell
APPLESCRIPT
sleep 4
sqlite3 -readonly "$db" 'select title,start,end from events'
test "$(sqlite3 -readonly "$db" "select count(*) from events where title='864259'")" = 1
osascript <<'APPLESCRIPT'
tell application "System Events" to tell process "plumb"
  if not frontmost then error "Lost Plumb focus"
  keystroke "n" using command down
  delay 3
  log (value of attribute "AXFocusedUIElement")
  keystroke "251903"
  delay 1
  repeat 5 times
    key code 48
    delay 1
    log (value of attribute "AXFocusedUIElement")
    if role of (value of attribute "AXFocusedUIElement") is "AXTextArea" then exit repeat
  end repeat
  if role of (value of attribute "AXFocusedUIElement") is not "AXTextArea" then error "Missing note editor"
  keystroke "- "
  delay 0.5
  keystroke "[ ] "
  delay 0.5
  -- Numeric markers survive system spelling corrections when focus moves.
  keystroke "738219"
  delay 3
end tell
APPLESCRIPT
sqlite3 -readonly "$db" 'select title,markdown,checklist from notes'
"$control" ai click 'Chat|Чат'
osascript <<'APPLESCRIPT'
delay 2
tell application "System Events" to tell process "plumb"
  if not frontmost then error "Lost Plumb focus"
  log (value of attribute "AXFocusedUIElement")
  keystroke "972483"
end tell
delay 3
APPLESCRIPT
"$control" ai click 'Settings|Настройки'
"$control" ai expect 'Storage|Хранилище'
check_data() {
  sqlite3 -readonly "$db" 'select title from events; select title,markdown,checklist from notes; select length(draft) from chat_settings;'
  test "$(sqlite3 -readonly "$db" 'pragma quick_check')" = ok
  test "$(sqlite3 -readonly "$db" "select count(*) from events where title='864259'")" = 1
  test "$(sqlite3 -readonly "$db" "select count(*) from notes where title='251903' and markdown like '%[ ] 738219%' and json_array_length(checklist)=1")" = 1
  test "$(sqlite3 -readonly "$db" 'select draft from chat_settings')" = 972483
}
quit_plumb() {
  osascript -e 'tell application "Plumb" to quit'
  sleep 5
  if pgrep -ix plumb; then exit 1; fi
}
quit_plumb
check_data
open "$app"
sleep 12
pgrep -ix plumb
quit_plumb
check_data
mv "$app" "$(mktemp -d)/Removed.app"
test ! -e "$app"
check_data
(
  mount="$(mktemp -d)"
  hdiutil attach candidate/installer-artifacts/*.dmg -nobrowse -readonly -mountpoint "$mount" <<< Y
  trap 'hdiutil detach "$mount"' EXIT
  ditto "$mount/Plumb.app" "$app"
)
bash scripts/verify-macos-app.sh "$app"
open "$app"
sleep 12
pgrep -ix plumb
quit_plumb
check_data
echo 'Meeting, note, checklist task and unsent Chat draft survived restart, app removal and reinstall'
