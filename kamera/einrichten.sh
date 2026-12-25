#!/usr/bin/env bash
# Frahm-Kameraserver
# Holt die Livebilder der Tapo-Kameras über eine sichere VPN-Verbindung (WireGuard)
# von der FRITZ!Box und gibt sie nur über einen geheimen Link an die Frahm-App weiter.
# Keine Portfreigabe in der FRITZ!Box nötig: die FRITZ!Box baut die Verbindung selbst auf.
#
# Starten auf einem frischen Ubuntu-/Debian-Server (als root):
#   bash <(curl -fsSL https://raw.githubusercontent.com/jannikfrahm1-design/frahm/main/kamera/einrichten.sh)
# Später (Kamera hinzufügen, Adresse anzeigen …):
#   frahm-kamera
set -euo pipefail

SELF_URL=https://raw.githubusercontent.com/jannikfrahm1-design/frahm/main/kamera/einrichten.sh
DIR=/etc/frahm-kamera
WWW=/var/lib/frahm-kamera/www
CONF=$DIR/einstellungen
CAMS=$DIR/kameras.json
G2=$DIR/go2rtc.yaml

say(){ printf '\n\033[1;34m%s\033[0m\n' "$*"; }
ok(){ printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn(){ printf '\033[1;33m! %s\033[0m\n' "$*"; }
ask(){ local q=$1 d=${2-} a; if [ -n "$d" ]; then read -r -p "$q [$d]: " a </dev/tty; printf '%s' "${a:-$d}"; else read -r -p "$q: " a </dev/tty; printf '%s' "$a"; fi; }
askpw(){ local a; read -r -s -p "$1: " a </dev/tty; echo >&2; printf '%s' "$a"; }
yes_(){ case "$1" in j|J|ja|Ja|y|Y) return 0;; *) return 1;; esac; }

need_root(){ [ "$(id -u)" = 0 ] || { echo "Bitte als root starten (oder mit sudo)."; exit 1; }; }
load(){ [ -f "$CONF" ] && . "$CONF"; }
save_conf(){
  umask 077
  cat >"$CONF" <<EOF
SECRET='$SECRET'
DOMAIN='$DOMAIN'
PUBIP='$PUBIP'
FB_IP='$FB_IP'
NET='$NET'
EOF
}

# ---------- Erzeugen: go2rtc-Konfiguration und die öffentliche Kameraliste (nur Namen) ----------
render(){
  python3 - "$CAMS" "$G2" "$WWW/kameras.json" "$SECRET" "$PUBIP" <<'PY'
import json, sys
cams_f, g2_f, pub_f, secret, pubip = sys.argv[1:]
try: cams = json.load(open(cams_f))
except Exception: cams = []
j = json.dumps  # JSON-Texte sind gültiges YAML
y = ['# Wird von frahm-kamera erzeugt. Bitte nicht von Hand ändern.',
     'api:', '  listen: "127.0.0.1:1984"', '  base_path: ' + j('/' + secret), '  origin: "*"',
     'rtsp:', '  listen: ""',
     'webrtc:', '  listen: ":8555"', '  candidates: [ ' + j(pubip + ':8555') + ' ]',
     'exec:', '  allow_paths: [ ffmpeg ]',
     'streams:']
for c in cams:
    if c.get('src'):
        y.append('  ' + j(c['name']) + ':')
        for s in c['src']: y.append('    - ' + j(s))
if not any(c.get('src') for c in cams): y[-1] = 'streams: {}'
open(g2_f, 'w').write('\n'.join(y) + '\n')
json.dump({'kameras': [{'name': c['name'], 'akku': bool(c.get('akku')), 'live': bool(c.get('src'))} for c in cams]},
          open(pub_f, 'w'), ensure_ascii=False)
PY
  chown root:go2rtc "$G2"; chmod 640 "$G2"; chmod 644 "$WWW/kameras.json"
}

# ---------- Grundinstallation ----------
install_base(){
  . /etc/os-release
  case "${ID:-}" in ubuntu|debian) ;; *) echo "Dieses Skript ist für Ubuntu oder Debian."; exit 1;; esac
  say "1/5 · Programme installieren (dauert 1–3 Minuten) …"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q wireguard-tools ffmpeg curl python3 gnupg ca-certificates unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https iproute2 >/dev/null
  if ! command -v caddy >/dev/null; then
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -q && apt-get install -y -q caddy >/dev/null
  fi
  # Sicherheits-Updates automatisch einspielen
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades
  install_go2rtc
  id go2rtc >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin go2rtc
  curl -fsSL "$SELF_URL" -o /usr/local/bin/frahm-kamera && chmod 755 /usr/local/bin/frahm-kamera || true
  ok "Programme installiert"
}
install_go2rtc(){
  local arch; arch=$(dpkg --print-architecture)
  case "$arch" in amd64|arm64) ;; armhf) arch=arm;; *) echo "Unbekannter Prozessor: $arch"; exit 1;; esac
  curl -fsSL "https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_linux_$arch" -o /usr/local/bin/go2rtc.neu
  chmod 755 /usr/local/bin/go2rtc.neu && mv /usr/local/bin/go2rtc.neu /usr/local/bin/go2rtc
}

public_ip(){
  local ip
  ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}')
  case "$ip" in ''|10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.*) ip=$(curl -4 -fsS https://api.ipify.org);; esac
  printf '%s' "$ip"
}

setup_all(){
  need_root
  mkdir -p "$DIR" "$WWW"; chmod 700 "$DIR"
  install_base

  say "2/5 · FRITZ!Box"
  FB_IP=$(ask "Adresse eurer FRITZ!Box im Heimnetz" "192.168.178.1")
  NET="${FB_IP%.*}.0/24"
  PUBIP=$(public_ip)
  DOMAIN="$(echo "$PUBIP" | tr . -).sslip.io"
  SECRET=${SECRET:-$(head -c 18 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')}
  save_conf
  [ -f "$CAMS" ] || { echo '[]' >"$CAMS"; chmod 600 "$CAMS"; }

  say "3/5 · Sichere Verbindung (WireGuard) vorbereiten …"
  umask 077
  local vk vp fk fp
  vk=$(wg genkey); vp=$(echo "$vk" | wg pubkey); fk=$(wg genkey); fp=$(echo "$fk" | wg pubkey)
  cat >/etc/wireguard/wg0.conf <<EOF
[Interface]
Address = 10.66.0.1/24
ListenPort = 51820
PrivateKey = $vk

[Peer]
# FRITZ!Box (baut die Verbindung selbst auf)
PublicKey = $fp
AllowedIPs = 10.66.0.2/32, $NET
PersistentKeepalive = 25
EOF
  cat >"$WWW/fritzbox.conf" <<EOF
[Interface]
PrivateKey = $fk
Address = $FB_IP/24

[Peer]
PublicKey = $vp
Endpoint = $PUBIP:51820
AllowedIPs = 10.66.0.0/24
PersistentKeepalive = 25
EOF
  chmod 644 "$WWW/fritzbox.conf"; umask 022
  systemctl enable -q wg-quick@wg0; systemctl restart wg-quick@wg0
  ok "Verbindung vorbereitet"

  say "4/5 · Kamera-Dienst und HTTPS einrichten …"
  render
  cat >/etc/systemd/system/go2rtc.service <<EOF
[Unit]
Description=go2rtc für die Frahm-Kameras
After=network-online.target wg-quick@wg0.service
Wants=network-online.target

[Service]
User=go2rtc
ExecStart=/usr/local/bin/go2rtc -config $G2
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
  [ -f /etc/caddy/Caddyfile ] && ! grep -q frahm-kamera /etc/caddy/Caddyfile && cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.vorher
  cat >/etc/caddy/Caddyfile <<EOF
# frahm-kamera: nur diese Adressen sind erreichbar, und nur mit dem geheimen Teil im Link.
$DOMAIN {
	@bild {
		method GET
		path /$SECRET/stream.html /$SECRET/video-rtc.js /$SECRET/video-stream.js /$SECRET/api/ws /$SECRET/api/frame.jpeg /$SECRET/api/hls/*
	}
	handle @bild {
		reverse_proxy 127.0.0.1:1984
	}
	@datei {
		method GET
		path /$SECRET/kameras.json /$SECRET/fritzbox.conf
	}
	handle @datei {
		uri strip_prefix /$SECRET
		root * $WWW
		header Access-Control-Allow-Origin "*"
		header Cache-Control "no-store"
		file_server
	}
	handle {
		respond 404
	}
}
EOF
  if command -v ufw >/dev/null && ufw status | grep -q active; then
    ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
    ufw allow 51820/udp >/dev/null; ufw allow 8555 >/dev/null
  fi
  systemctl daemon-reload
  systemctl enable -q go2rtc caddy; systemctl restart go2rtc caddy
  ok "Dienste laufen"

  say "5/5 · Jetzt die FRITZ!Box verbinden"
  cat <<EOF

  1. Am Computer diese Datei herunterladen:
       https://$DOMAIN/$SECRET/fritzbox.conf
     (Falls der Browser meckert: 1 Minute warten und neu laden.)
  2. http://fritz.box öffnen  →  Internet  →  Freigaben  →  VPN (WireGuard)
  3. „Verbindung hinzufügen“  →  „Netzwerke koppeln“  →  Weiter
  4. Frage „Wurde die Gegenstelle schon eingerichtet?“  →  „Ja“
  5. Name: Kameraserver  ·  Datei auswählen: fritzbox.conf  →  Fertigstellen
     (die FRITZ!Box will das evtl. per Taste oder Telefon bestätigt haben)

  Ich warte hier, bis die FRITZ!Box sich meldet (bis zu 30 Minuten) …
EOF
  local i hs=0
  for i in $(seq 1 360); do
    hs=$(wg show wg0 latest-handshakes 2>/dev/null | awk '{print $2}' | head -1)
    [ "${hs:-0}" != 0 ] && break
    sleep 5
  done
  if [ "${hs:-0}" != 0 ]; then
    rm -f "$WWW/fritzbox.conf"
    ok "Die FRITZ!Box ist verbunden. Die Download-Datei wurde wieder gelöscht."
    add_loop
  else
    warn "Die FRITZ!Box hat sich noch nicht gemeldet. Wenn sie verbunden ist, einfach 'frahm-kamera' starten."
  fi
  show_link
}

# ---------- Kameras ----------
test_cam(){ # $1 = Name. Holt ein Standbild über go2rtc.
  local n; n=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1")
  local out=/tmp/frahm-test.jpg
  rm -f "$out"
  curl -s -m 40 -o "$out" "http://127.0.0.1:1984/$SECRET/api/frame.jpeg?src=$n" || true
  [ -s "$out" ] && [ "$(head -c 2 "$out" | od -An -tx1 | tr -d ' ')" = "ffd8" ]
}
cam_set(){ # name ip akku src... → Kamera speichern (ersetzt gleichen Namen)
  python3 - "$CAMS" "$@" <<'PY'
import json, sys
f, name, ip, akku, *src = sys.argv[1:]
try: cams = json.load(open(f))
except Exception: cams = []
cams = [c for c in cams if c['name'] != name]
cams.append({'name': name, 'ip': ip, 'akku': akku == '1', 'src': src})
json.dump(cams, open(f, 'w'), ensure_ascii=False, indent=1)
PY
  chmod 600 "$CAMS"
}
tapo_src(){ # ip → mögliche Tapo-Quellen mit dem Passwort des Tapo-Kontos
  python3 - "$TAPO_PW" "$1" <<'PY'
import sys, hashlib, urllib.parse
pw, ip = sys.argv[1:]
q = urllib.parse.quote(pw, safe='')
print('tapo://%s@%s' % (q, ip))
print('tapo://admin:%s@%s' % (hashlib.sha256(pw.encode()).hexdigest().upper(), ip))
print('tapo://admin:%s@%s' % (hashlib.md5(pw.encode()).hexdigest().upper(), ip))
PY
}
add_cam(){
  load
  local name ip akku a=0 src u p
  say "Neue Kamera"
  echo "Die IP-Adresse steht in der Tapo-App: Kamera antippen → Zahnrad → Geräteinfo."
  echo "Tipp: In der FRITZ!Box bei der Kamera „Immer die gleiche IPv4-Adresse zuweisen“ anhaken."
  name=$(ask "Name (z. B. Garten, Haustür, Klingel)")
  [ -n "$name" ] || return 0
  ip=$(ask "IP-Adresse der Kamera" "${FB_IP%.*}.")
  akku=$(ask "Läuft sie nur mit Akku? (j/n)" "n"); yes_ "$akku" && a=1
  if [ -z "${TAPO_PW:-}" ]; then
    TAPO_PW=$(askpw "Passwort eures Tapo-Kontos (das, mit dem ihr euch in der Tapo-App anmeldet)")
  fi
  mapfile -t src < <(tapo_src "$ip")
  cam_set "$name" "$ip" "$a" "${src[@]}"; render; systemctl restart go2rtc; sleep 2
  echo "Teste das Livebild (bis zu 40 Sekunden) …"
  if test_cam "$name"; then ok "„$name“ liefert ein Bild!"; return 0; fi
  warn "Mit dem Tapo-Passwort kam kein Bild."
  echo "Zweiter Versuch mit dem Kamerakonto. Anlegen in der Tapo-App:"
  echo "  Kamera → Zahnrad → Erweiterte Einstellungen → Kamerakonto (Benutzername + Passwort ausdenken)"
  u=$(ask "Benutzername des Kamerakontos (leer = überspringen)")
  if [ -n "$u" ]; then
    p=$(askpw "Passwort des Kamerakontos")
    local ru rp; ru=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$u")
    rp=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$p")
    src=("rtsp://$ru:$rp@$ip:554/stream1" "${src[@]}")
    cam_set "$name" "$ip" "$a" "${src[@]}"; render; systemctl restart go2rtc; sleep 2
    echo "Teste noch einmal …"
    if test_cam "$name"; then ok "„$name“ liefert ein Bild!"; return 0; fi
  fi
  warn "„$name“ gibt kein Livebild für andere Apps frei."
  [ "$a" = 1 ] && echo "Das ist bei Tapo-Akku-Kameras leider normal. Ist sie per Kabel am Strom, hilft das oft."
  if yes_ "$(ask "Trotzdem in der App zeigen (mit Knopf zur Tapo-App)? (j/n)" "j")"; then
    cam_set "$name" "$ip" "$a"; render; systemctl restart go2rtc
    ok "„$name“ steht mit Knopf zur Tapo-App in der Frahm-App."
  else
    remove_named "$name"
  fi
}
add_loop(){
  while :; do
    add_cam
    yes_ "$(ask "Noch eine Kamera hinzufügen? (j/n)" "j")" || break
  done
  save_pw
}
save_pw(){ # Tapo-Passwort merken, damit es beim nächsten Mal nicht nochmal gefragt wird
  [ -n "${TAPO_PW:-}" ] || return 0
  grep -v '^TAPO_PW=' "$CONF" >"$CONF.neu" || true
  printf "TAPO_PW=%q\n" "$TAPO_PW" >>"$CONF.neu"; chmod 600 "$CONF.neu"; mv "$CONF.neu" "$CONF"
}
remove_named(){
  python3 - "$CAMS" "$1" <<'PY'
import json, sys
f, name = sys.argv[1:]
cams = [c for c in json.load(open(f)) if c['name'] != name]
json.dump(cams, open(f, 'w'), ensure_ascii=False, indent=1)
PY
  render; systemctl restart go2rtc
}
remove_cam(){
  load
  mapfile -t names < <(python3 -c 'import json,sys;[print(c["name"]) for c in json.load(open(sys.argv[1]))]' "$CAMS")
  [ ${#names[@]} -gt 0 ] || { echo "Noch keine Kameras."; return 0; }
  local i; for i in "${!names[@]}"; do echo "  $((i+1))) ${names[$i]}"; done
  i=$(ask "Welche entfernen? (Nummer, leer = keine)")
  [[ "$i" =~ ^[0-9]+$ ]] && [ "$i" -ge 1 ] && [ "$i" -le ${#names[@]} ] || return 0
  remove_named "${names[$((i-1))]}"; ok "Entfernt."
}
show_link(){
  load
  cat <<EOF

────────────────────────────────────────────────────────────
  Adresse für die Frahm-App (Einstellungen → Kameras):

    https://$DOMAIN/$SECRET/

  Wer diese Adresse hat, kann die Kameras sehen.
  Bitte nur in der Frahm-App eintragen und nicht weitergeben.
────────────────────────────────────────────────────────────
EOF
}

menu(){
  need_root; load
  while :; do
    cat <<EOF

Frahm-Kameraserver
  1) Kamera hinzufügen
  2) Kamera entfernen
  3) Adresse für die App anzeigen
  4) Kamera-Programm aktualisieren
  5) FRITZ!Box neu verbinden (alles neu einrichten, Kameras bleiben)
  0) Ende
EOF
    case "$(ask "Auswahl" "0")" in
      1) add_loop;;
      2) remove_cam;;
      3) show_link;;
      4) install_go2rtc; systemctl restart go2rtc; ok "Aktualisiert";;
      5) setup_all;;
      *) break;;
    esac
  done
}

if [ -f "$CONF" ] && [ "${1-}" != "neu" ]; then menu; else setup_all; fi
