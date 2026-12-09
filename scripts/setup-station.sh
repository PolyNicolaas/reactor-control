#!/usr/bin/env bash
# Reactor Control station setup for Raspberry Pi OS (64-bit, Desktop, Bookworm/Trixie, labwc/Wayland)
# Run once as the normal desktop user (not root):   STATION_NAME=hephaestus bash setup-station.sh
# See docs/DESIGN.md: "Station names" (D38) and "Station setup" (D39).
# Re-running is safe; it overwrites its own files.
set -euo pipefail

# ---------- settings (edit or override via env vars) ----------
APP_URL="${APP_URL:-https://polynicolaas.github.io/reactor-control/}"
STATION_NAME="${STATION_NAME:-}"            # a forge name from docs/DESIGN.md "Station names", e.g. hephaestus ; blank = keep current hostname
WINDOW_MODE="${WINDOW_MODE:-app}"           # app = borderless window users can still leave; kiosk = full lock-down
HEADLESS_RES="${HEADLESS_RES:-1920x1080}"   # resolution forced when no monitor is attached ("" to skip)

if [[ $EUID -eq 0 ]]; then echo "Run as your desktop user, not root."; exit 1; fi
USER_HOME="$HOME"

echo "==> Station: ${STATION_NAME:-$(hostname)}  URL: $APP_URL"

# ---------- hostname ----------
if [[ -n "$STATION_NAME" ]]; then
  sudo raspi-config nonint do_hostname "$STATION_NAME"
fi

# ---------- Wi-Fi (optional, interactive) ----------
read -rp "Add a Wi-Fi network now? [y/N] " addwifi
if [[ "${addwifi,,}" == "y" ]]; then
  read -rp "SSID: " SSID
  read -rp "Enterprise (username+password, e.g. eduroam)? [y/N] " ent
  if [[ "${ent,,}" == "y" ]]; then
    read -rp "Identity (username): " WID
    read -rsp "Password: " WPW; echo
    sudo nmcli connection delete "$SSID" >/dev/null 2>&1 || true
    sudo nmcli connection add type wifi con-name "$SSID" ifname wlan0 ssid "$SSID" \
      wifi-sec.key-mgmt wpa-eap 802-1x.eap peap 802-1x.phase2-auth mschapv2 \
      802-1x.identity "$WID" 802-1x.password "$WPW" connection.autoconnect yes
  else
    read -rsp "Password: " WPW; echo
    sudo nmcli connection delete "$SSID" >/dev/null 2>&1 || true
    sudo nmcli connection add type wifi con-name "$SSID" ifname wlan0 ssid "$SSID" \
      wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$WPW" connection.autoconnect yes
  fi
  sudo nmcli connection up "$SSID" || echo "   (couldn't connect yet; it will retry on boot)"
fi

# ---------- desktop autologin, VNC, no screen blanking ----------
echo "==> Enabling desktop autologin, VNC, disabling blanking"
sudo raspi-config nonint do_boot_behaviour B4   # desktop, auto-login
sudo raspi-config nonint do_vnc 0               # wayvnc on Wayland
sudo raspi-config nonint do_blanking 1          # 1 = disable blanking

# ---------- VNC sign-in (D66; D40 for "off") ----------
# mac = classic 8-character VNC password, so macOS Screen Sharing (Finder > Go > Connect to Server,
#       vnc://<station>.local) works. Uses pi-wayvnc-macos (github.com/AndrianBdn/pi-wayvnc-macos):
#       newer wayvnc builds under /opt, stock wayvnc untouched; Raspberry Pi OS trixie, arm64 only.
#       The password is random per station: write it in the lab's station log, never in this repo.
#       DES VNC auth is weak and the session is not encrypted: trusted lab network only.
# off = no password (D40): anyone who can reach this Pi on the network can control it.
# on  = the Pi user's login (RealVNC/TigerVNC; macOS Screen Sharing can't do this one).
VNC_AUTH="${VNC_AUTH:-mac}"
MACVNC_VERSION="${MACVNC_VERSION:-1.1.0}"
WAYVNC_CFG=/etc/wayvnc/config
if [[ "$VNC_AUTH" == "mac" ]]; then
  CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"
  if [[ "$CODENAME" != "trixie" || "$(dpkg --print-architecture)" != "arm64" ]]; then
    echo "   !! macOS Screen Sharing mode needs Raspberry Pi OS trixie, 64-bit (this is ${CODENAME:-unknown}, $(dpkg --print-architecture))."
    echo "   !! Falling back to VNC without a password; use RealVNC Viewer."
    VNC_AUTH=off
  fi
fi
if [[ "$VNC_AUTH" == "mac" ]]; then
  echo "==> Setting up a VNC password for macOS Screen Sharing (pi-wayvnc-macos ${MACVNC_VERSION})"
  sudo mkdir -p /etc/wayvnc && sudo touch "$WAYVNC_CFG"
  sudo sed -i '/^enable_auth=false/d' "$WAYVNC_CFG"   # left by an earlier VNC_AUTH=off run
  DEB="pi-wayvnc-macos_${MACVNC_VERSION}-1_arm64.deb"
  TMPD="$(mktemp -d)"
  if curl -fL --retry 3 -o "$TMPD/$DEB" \
       "https://github.com/AndrianBdn/pi-wayvnc-macos/releases/download/v${MACVNC_VERSION}/${DEB}"; then
    sudo apt-get install -y "$TMPD/$DEB"
    sudo pi-wayvnc-macos-enable            # re-running keeps the existing password
    echo
    echo "   VNC password for this station (write it in the station log now):"
    sudo pi-wayvnc-macos-show-password
    echo
  else
    echo "   !! Couldn't download $DEB. VNC is left as it was; re-run this script, or use VNC_AUTH=off."
  fi
  rm -rf "$TMPD"
elif [[ "$VNC_AUTH" == "off" ]]; then
  if command -v pi-wayvnc-macos-disable >/dev/null; then sudo pi-wayvnc-macos-disable || true; fi
  echo "==> Turning off VNC password"
  sudo mkdir -p /etc/wayvnc
  sudo touch "$WAYVNC_CFG"
  if sudo grep -q '^enable_auth=' "$WAYVNC_CFG"; then
    sudo sed -i 's/^enable_auth=.*/enable_auth=false/' "$WAYVNC_CFG"
  else
    echo 'enable_auth=false' | sudo tee -a "$WAYVNC_CFG" >/dev/null
  fi
  sudo systemctl restart wayvnc 2>/dev/null || true
else   # on: stock wayvnc with the Pi user's login
  if command -v pi-wayvnc-macos-disable >/dev/null; then sudo pi-wayvnc-macos-disable || true; fi
  [[ -f "$WAYVNC_CFG" ]] && sudo sed -i '/^enable_auth=false/d' "$WAYVNC_CFG"
  sudo systemctl restart wayvnc 2>/dev/null || true
fi

# ---------- serial port access for Web Serial ----------
sudo usermod -aG dialout "$USER"

# ---------- force a display when headless (VNC needs one to exist) ----------
if [[ -n "$HEADLESS_RES" ]]; then
  CMDLINE=/boot/firmware/cmdline.txt
  if ! grep -q "video=HDMI-A-1:" "$CMDLINE"; then
    echo "==> Forcing HDMI-A-1 at ${HEADLESS_RES} for headless VNC"
    sudo sed -i "1 s|\$| video=HDMI-A-1:${HEADLESS_RES}@60D|" "$CMDLINE"
  fi
fi

# ---------- browser launcher ----------
BROWSER="$(command -v chromium || command -v chromium-browser || true)"
if [[ -z "$BROWSER" ]]; then
  sudo apt-get update && sudo apt-get install -y chromium
  BROWSER="$(command -v chromium)"
fi

mkdir -p "$USER_HOME/.local/bin" "$USER_HOME/.config/labwc"
LAUNCHER="$USER_HOME/.local/bin/reactor-control-launch.sh"

FINAL_NAME="${STATION_NAME:-$(hostname)}"
SEP="?"; [[ "$APP_URL" == *\?* ]] && SEP="&"
STATION_URL="${APP_URL}${SEP}station=${FINAL_NAME}"

cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
# Opens Reactor Control and reopens it if the window is closed.
URL="$STATION_URL"
BROWSER="$BROWSER"
MODE="$WINDOW_MODE"
PROFILE="\$HOME/.config/reactor-control-browser"
LOG="\$HOME/.cache/reactor-control-launch.log"
mkdir -p "\$PROFILE" "\$(dirname "\$LOG")"

# wait for the network (up to ~2 min), then open anyway so the page can show its own error
for i in \$(seq 1 60); do
  curl -fsI --max-time 3 "\$URL" >/dev/null 2>&1 && break
  sleep 2
done

while true; do
  # clean up after power cuts so Chromium doesn't complain or show the "restore" bar
  rm -f "\$PROFILE"/Singleton* 2>/dev/null
  sed -i 's/"exit_type":"Crashed"/"exit_type":"Normal"/; s/"exited_cleanly":false/"exited_cleanly":true/' \
    "\$PROFILE/Default/Preferences" 2>/dev/null

  if [[ "\$MODE" == "kiosk" ]]; then WIN=(--kiosk "\$URL"); else WIN=(--app="\$URL" --start-maximized); fi

  "\$BROWSER" --user-data-dir="\$PROFILE" \\
    --noerrdialogs --disable-session-crashed-bubble --disable-infobars \\
    --no-first-run --password-store=basic --ozone-platform=wayland \\
    "\${WIN[@]}" >>"\$LOG" 2>&1

  echo "\$(date) browser exited; relaunching in 3 s" >>"\$LOG"
  sleep 3
done
EOF
chmod +x "$LAUNCHER"

# ---------- autostart in the labwc session ----------
AUTOSTART="$USER_HOME/.config/labwc/autostart"
touch "$AUTOSTART"
sed -i '/reactor-control-launch.sh/d' "$AUTOSTART"
echo "$LAUNCHER &" >> "$AUTOSTART"

echo
echo "==> Done. Reboot with:  sudo reboot"
VNC_HOW="with this user's login"
[[ "$VNC_AUTH" == "off" ]] && VNC_HOW="(no password)"
[[ "$VNC_AUTH" == "mac" ]] && VNC_HOW="with the VNC password above (macOS: Finder > Go > Connect to Server)"
echo "    VNC: vnc://${FINAL_NAME}.local $VNC_HOW."
echo "    Log: ~/.cache/reactor-control-launch.log"
