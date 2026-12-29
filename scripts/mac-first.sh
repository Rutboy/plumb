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
  keystroke "firstmeeting"
  delay 1
  key code 36
  delay 3
  keystroke "n" using command down
  delay 2
  keystroke "firstnote"
  repeat 5 times
    key code 48
    delay 0.6
    if role of (value of attribute "AXFocusedUIElement") is "AXTextArea" then exit repeat
  end repeat
  keystroke "firsttask"
  delay 1
  key code 21 using {command down, option down}
  delay 3
end tell
APPLESCRIPT
"$control" ai click 'Chat|Чат'
osascript <<'APPLESCRIPT'
delay 2
tell application "System Events" to tell process "plumb"
  if not frontmost then error "Lost Plumb focus"
  keystroke "firstdraft"
end tell
delay 3
APPLESCRIPT
"$control" ai click 'Settings|Настройки'
"$control" ai expect 'Storage|Хранилище'
check_data() {
  test "$(sqlite3 -readonly "$db" 'pragma quick_check')" = ok
  test "$(sqlite3 -readonly "$db" "select count(*) from events where title='firstmeeting'")" = 1
  test "$(sqlite3 -readonly "$db" "select count(*) from notes where title='firstnote' and markdown like '%firsttask%' and json_array_length(checklist)=1")" = 1
  test "$(sqlite3 -readonly "$db" 'select draft from chat_settings')" = firstdraft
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
echo 'Meeting, note, checklist task and unsent Chat draft survived restart and app removal'
