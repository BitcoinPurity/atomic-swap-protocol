#!/bin/bash
set -euo pipefail
export LANG=en_US.UTF-8
export NO_AT_BRIDGE=0
export XDG_RUNTIME_DIR="$(mktemp -d)"
python3 -c "from gi.repository import Gio; assert Gio.Settings.new('org.gnome.desktop.interface').set_boolean('toolkit-accessibility', True)"
pulseaudio --start --daemonize=yes --exit-idle-time=-1 --log-target=file:/evidence/pulse.log
pactl load-module module-null-sink sink_name=purity_qa rate=22050 channels=1 > /evidence/sink-id
pactl set-default-sink purity_qa
pactl list short sinks > /evidence/sinks.txt
mkdir -p /tmp/speech-configuration /evidence/dispatch
cp -r /etc/speech-dispatcher/modules /tmp/speech-configuration/
cat > /tmp/speech-configuration/speechd.conf <<'CONF'
AudioOutputMethod "pulse"
AddModule "espeak-ng" "sd_espeak-ng" "espeak-ng.conf"
DefaultModule espeak-ng
DefaultLanguage en
CONF
speech-dispatcher -d -c unix_socket -P "$XDG_RUNTIME_DIR/speechd.pid" \
  -C /tmp/speech-configuration -L /evidence/dispatch -l 3 -t 0
openbox > /evidence/openbox.log 2>&1 &
python3 -m http.server 18080 --bind 127.0.0.1 --directory /fixture > /evidence/http.log 2>&1 &
mkdir /tmp/orca-keyboard-preferences
cat > /tmp/orca-keyboard-preferences/user-settings.conf <<'PREF'
{"general":{"startingProfile":["Default","default"],"sayAllOnLoad":false},"profiles":{"default":{"profile":["Default","default"]}},"pronunciations":{},"keybindings":{}}
PREF
cat > /tmp/orca-keyboard-preferences/orca-customizations.py <<'PYTHON'
from orca import debug
debug.debugFile.reconfigure(line_buffering=True)
PYTHON
orca --user-prefs=/tmp/orca-keyboard-preferences --debug --debug-file=/evidence/orca.log > /evidence/orca-console.log 2>&1 &
orca_pid=$!
sleep 2
kill -0 "$orca_pid"
pactl list sink-inputs > /evidence/initial-speaker-streams.txt
speech_stream=$(awk '/^Sink Input #/ { id=substr($3,2) } /application.name = "speech-dispatcher-espeak-ng"/ { print id; exit }' /evidence/initial-speaker-streams.txt)
test -n "$speech_stream"
printf '%s\n' "$speech_stream" > /evidence/monitored-stream.txt
parec --raw --device=purity_qa.monitor --monitor-stream="$speech_stream" \
  --format=s16le --rate=22050 --channels=1 > /evidence/speech.pcm &
record_pid=$!
mkdir /tmp/test-profile
cat > /tmp/test-profile/user.js <<'PREF'
user_pref("accessibility.force_disabled", -1);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("startup.homepage_welcome_url", "");
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("browser.tabs.warnOnClose", false);
user_pref("marionette.port", 2828);
PREF
if [[ ${PURITY_ORCA_FLOW:-} == recovery ]]; then
  mkdir /evidence/downloads
  cat >> /tmp/test-profile/user.js <<'PREF'
user_pref("browser.download.folderList", 2);
user_pref("browser.download.dir", "/evidence/downloads");
user_pref("browser.download.useDownloadDir", true);
user_pref("browser.download.alwaysOpenPanel", false);
user_pref("browser.helperApps.neverAsk.saveToDisk", "application/json");
PREF
fi
firefox-esr --no-remote --profile /tmp/test-profile --marionette about:blank > /evidence/firefox.log 2>&1 &
firefox_pid=$!
trap 'kill "$record_pid" "$firefox_pid" "$orca_pid" 2>/dev/null || true' EXIT
python3 /scripts/observe.py
