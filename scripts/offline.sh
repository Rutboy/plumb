set -euo pipefail
test "$ACCEPTANCE_HOST" = github-hosted
test "$GITHUB_REPOSITORY" = Rutboy/plumb
test "$GITHUB_REF" = refs/heads/qa/alpha-0.2.6
test "$RUNNER_OS" = macOS
app=/Applications/Plumb.app
db="$HOME/Library/Application Support/app.plumb.desktop/plumb.sqlite3"
test ! -e "$app" && test ! -e "$db" || exit 1
uname -m
sw_vers
probe() { curl --noproxy '*' --fail --silent --head --max-time 4 https://github.com/ -o /dev/null; }
probe
device=$(route -n get default | awk '/interface:/ {print $2}')
[[ "$device" =~ ^en[0-9]+$ ]]
restore() {
  sudo ifconfig "$device" up
  for i in {1..15}; do
    if probe; then echo 'Network restored on disposable VM'; return 0; fi
    sleep 2
  done
  echo 'Network did not return'
  exit 1
}
trap restore EXIT
sudo ifconfig "$device" down
offline() {
  if probe; then echo 'Network available during test'; exit 1; fi
  if ifconfig "$device" | head -1 | grep -qw UP; then echo 'Adapter is up'; exit 1; fi
  echo 'OS adapter down, Internet probe failed as expected'
}
offline
mount="$(mktemp -d)"
hdiutil attach candidate/installer-artifacts/*.dmg -nobrowse -readonly -mountpoint "$mount" <<< Y
ditto "$mount/Plumb.app" "$app"
hdiutil detach "$mount"
open "$app"
sleep 12
offline
test -s "$db"
test "$(sqlite3 -readonly "$db" 'select count(*) from workspaces')" = 1
test "$(sqlite3 -readonly "$db" 'select count(*) from notes')" = 0
osascript <<'APPLESCRIPT'
tell application "Plumb" to activate
delay 1
tell application "System Events"
  set activeApp to name of (first application process whose frontmost is true)
  if activeApp is not "plumb" then error "Wrong focus"
  keystroke "n" using command down
  delay 2
  keystroke "offline"
  repeat 5 times
    key code 48
    delay 0.7
    tell process "plumb"
      set targetControl to value of attribute "AXFocusedUIElement"
      if (role of targetControl) is "AXTextArea" then exit repeat
    end tell
  end repeat
  keystroke "desktop"
  delay 1
  keystroke "b" using command down
  delay 0.5
  keystroke "test"
  delay 3
  keystroke "q" using command down
end tell
APPLESCRIPT
sleep 5
if pgrep -ix plumb; then exit 1; fi
check_note() {
  sqlite3 -readonly "$db" "select revision,title,markdown from notes"
  test "$(sqlite3 -readonly "$db" "select count(*) from notes where lower(title)='offline' and lower(markdown) like '%desktop**test**%'")" = 1
  test "$(sqlite3 -readonly "$db" 'pragma quick_check')" = ok
}
check_note
open "$app"
sleep 10
pgrep -ix plumb
check_note
offline
osascript -e 'tell application "System Events" to tell process "plumb" to keystroke "q" using command down'
sleep 5
if pgrep -ix plumb; then exit 1; fi
echo 'Offline install, first launch, WKWebView keyboard and persisted Markdown passed'
