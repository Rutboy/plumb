set -euo pipefail
test "$ACCEPTANCE_HOST" = github-hosted
test "$GITHUB_REPOSITORY" = Rutboy/plumb
app=/Applications/Plumb.app
lib="$HOME/Library/Application Support/app.plumb.desktop"
db="$lib/plumb.sqlite3"
swiftc scripts/mac-controls.swift -o "$RUNNER_TEMP/controls"
control="$RUNNER_TEMP/controls"
sleep 4
open "$app"
sleep 12
export FIXTURE
FIXTURE=$(mktemp -d)
mkdir "$FIXTURE/copies"
printf 'Plumb synthetic content' > "$FIXTURE/plumb-test.txt"
osascript <<'APPLESCRIPT'
tell application "Plumb" to activate
delay 1
tell application "System Events"
  set activeApp to name of (first application process whose frontmost is true)
  if activeApp is not "plumb" then error "Wrong focus"
  keystroke "n" using command down
  delay 2
  keystroke "findertest"
  key code 48
  delay 1
  key code 48
  delay 1
  keystroke "test 123"
end tell
delay 2
APPLESCRIPT
"$control" target > editor.txt
osascript <<'APPLESCRIPT'
tell application "Finder"
  activate
  open (POSIX file (system attribute "FIXTURE") as alias)
  delay 1
  set current view of front window to list view
  set bounds of front window to {5, 70, 390, 510}
end tell
APPLESCRIPT
sleep 3
"$control" drag $(cat editor.txt)
sleep 5
sqlite3 -readonly "$db" "select revision,title,markdown from notes where title='findertest'"
file=$(sqlite3 -readonly "$db" "select filename from attachments where name='plumb-test.txt'")
if [[ -n "$file" ]]; then
  cmp "$lib/media/$file" "$FIXTURE/plumb-test.txt"
  echo 'Finder media bytes matched'
fi
osascript -e 'tell application "Plumb" to activate'
sleep 2
"$control" settings
sleep 2
"$control" storage
sleep 2
"$control" backup
sleep 3
"$control" panel
osascript <<'APPLESCRIPT'
set the clipboard to (system attribute "FIXTURE") & "/copies/"
tell application "System Events"
  set activeApp to name of (first application process whose frontmost is true)
  if activeApp is not "plumb" then error "Wrong dialog"
  keystroke "g" using {command down, shift down}
  delay 1
  keystroke "v" using command down
  delay 1
  key code 36
  delay 2
  key code 36
end tell
APPLESCRIPT
sleep 8
backup=$(find "$FIXTURE/copies" -name plumb.sqlite3 | head -1)
test -s "$backup"
sqlite3 -readonly "$backup" "pragma quick_check; select revision,title,markdown from notes where title='findertest'"
test -n "$file"
cmp "$(dirname "$backup")/media/$file" "$FIXTURE/plumb-test.txt"
test "$(sqlite3 -readonly "$backup" "select count(*) from notes where title='findertest' and markdown like '%/api/note-files/%'")" = 1
echo 'Native backup and Finder attachment verified'
osascript -e 'tell application "System Events" to key code 53'
sleep 1
osascript -e 'tell application "System Events" to tell process "plumb" to keystroke "n" using command down'
sleep 2
osascript -e 'tell application "System Events" to tell process "plumb" to keystroke "temporary"'
sleep 3
test "$(sqlite3 -readonly "$db" 'select count(*) from notes')" = 103
"$control" settings
sleep 2
"$control" storage
sleep 2
"$control" restore
sleep 2
"$control" cancel
sleep 2
test "$(sqlite3 -readonly "$db" 'select count(*) from notes')" = 103
"$control" restore
sleep 2
"$control" accept
sleep 3
"$control" panel
export COPY_PATH="$(dirname "$backup")/"
osascript <<'APPLESCRIPT'
set the clipboard to (system attribute "COPY_PATH")
tell application "System Events"
  set activeApp to name of (first application process whose frontmost is true)
  if activeApp is not "plumb" then error "Wrong dialog"
  keystroke "g" using {command down, shift down}
  delay 1
  keystroke "v" using command down
  delay 1
  key code 36
  delay 2
  key code 36
end tell
APPLESCRIPT
sleep 8
test "$(sqlite3 -readonly "$db" 'select count(*) from notes')" = 102
test "$(sqlite3 -readonly "$db" "select count(*) from notes where title='findertest' and markdown like '%/api/note-files/%'")" = 1
echo 'Native restoration verified'
osascript -e 'tell application "System Events" to tell process "plumb" to keystroke "q" using command down'
sleep 6
if pgrep -ix plumb; then exit 1; fi
open "$app"
sleep 12
test "$(sqlite3 -readonly "$db" 'select count(*) from notes')" = 102
python3 - "$FIXTURE/sample.wav" <<'PY'
import sys, wave
with wave.open(sys.argv[1], 'wb') as f:
    f.setparams((1,2,16000,0,'NONE','not compressed'))
    f.writeframes(bytes(16000*2*20))
PY
osascript <<'APPLESCRIPT'
tell application "Plumb" to activate
delay 1
tell application "System Events" to tell process "plumb"
  keystroke "n" using command down
  delay 2
  keystroke "audiotest"
  key code 48
  delay 1
  key code 48
  delay 1
  keystroke "test 456"
end tell
APPLESCRIPT
sleep 2
"$control" target > editor.txt
osascript -e 'tell application "Finder" to activate'
sleep 2
"$control" wave $(cat editor.txt)
sleep 5
audio=$(sqlite3 -readonly "$db" "select filename from attachments where name='sample.wav' and kind='audio'")
test -n "$audio"
cmp "$lib/media/$audio" "$FIXTURE/sample.wav"
osascript -e 'tell application "Plumb" to activate'
sleep 1
"$control" play
sleep 3
"$control" pause
echo 'Local WAV playback controls passed'
osascript -e 'tell application "System Events" to tell process "plumb" to keystroke "q" using command down'
