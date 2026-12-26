set -euo pipefail
node scripts/require-hosted.mjs installed darwin
test ! -e "$HOME/Library/Application Support/app.plumb.desktop"
app=/Applications/Plumb.app
control="$RUNNER_TEMP/ai-controls"
swiftc scripts/mac-controls.swift -o "$control"

open_settings() {
  open "$app"
  sleep 12
  osascript -e 'tell application "Plumb" to activate'
  sleep 1
  "$control" ai click 'Settings|Настройки'
  "$control" ai click 'AI|ИИ'
}
quit_app() {
  osascript -e 'tell application "Plumb" to quit'
  sleep 5
  if pgrep -ix plumb; then exit 1; fi
}
select_provider() {
  "$control" ai provider "$1"
  # Confirm both the resulting form and the visible provider after selection.
  "$control" ai option "$2"
  "$control" ai expect "$3"
  "$control" ai expect "$2"
}
save_fixture() {
  "$control" ai password 'API key'
  osascript <<'APPLESCRIPT'
  set fixture to do shell script "uuidgen"
  tell application "System Events"
    tell process "plumb"
      if not frontmost then error "Lost Plumb focus"
      set focusedControl to value of attribute "AXFocusedUIElement"
      if (subrole of focusedControl) is not "AXSecureTextField" then error "Not a password field"
      keystroke fixture
    end tell
  end tell
APPLESCRIPT
  "$control" ai click "$1"
  "$control" ai expect 'Key saved. Its validity has not been checked.|Ключ сохранён. Его действительность не проверялась.'
}
open_settings
previous='None|Не выбрано'
for provider in OpenAI OpenRouter; do
  select_provider "$previous" "$provider" 'Save key|Сохранить ключ'
  save_fixture 'Save key|Сохранить ключ'
  save_fixture 'Replace key|Заменить ключ'
  previous="$provider"
done
quit_app
open_settings
"$control" ai expect OpenRouter
"$control" ai expect 'Delete key|Удалить ключ'
for provider in OpenRouter OpenAI; do
  "$control" ai click 'Delete key|Удалить ключ'
  "$control" ai expect 'Save key|Сохранить ключ'
  if [[ "$provider" == OpenRouter ]]; then select_provider OpenRouter OpenAI 'Delete key|Удалить ключ'; fi
done
select_provider OpenAI 'None|Не выбрано' 'AI settings saved|Настройки ИИ сохранены'
quit_app
echo 'Both synthetic provider profiles saved, replaced, reopened and deleted'
