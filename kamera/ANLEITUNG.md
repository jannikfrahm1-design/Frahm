# Tapo-Kameras in der Frahm-App

So kommt das Livebild eurer Tapo-Kameras in die Frahm-App, ohne Raspberry Pi und ohne Portfreigabe.

## So funktioniert es

```
Tapo-Kameras ── FRITZ!Box ══ sichere VPN-Verbindung ══ Kameraserver (gemietet) ── Frahm-App
```

- Ein kleiner gemieteter Server im Internet holt die Bilder über eine verschlüsselte Verbindung von eurer FRITZ!Box.
- Die FRITZ!Box baut diese Verbindung selbst auf. Ihr müsst in der FRITZ!Box keine Ports freigeben.
- Die App zeigt die Bilder nur, wenn auf dem Handy die geheime Server-Adresse eingetragen ist. Diese Adresse steht nicht im Code und nicht in der Datenbank.

## Was geht

| Kamera | Livebild in der App |
|---|---|
| Kameras mit Netzteil | Ja, normalerweise |
| Klingel mit Kabel und Dauerstrom (z. B. D225, D235, TD25) | Meistens |
| Akku-Kameras, Akku-Klingel | Meist nicht, weil Tapo das nicht freigibt. Das Skript probiert es trotzdem. Klappt es nicht, führt in der App ein Knopf zur Tapo-App. |

Über Alexa geht es leider nicht besser: Alexa gibt die Kamerabilder an keine andere App weiter.

## Was ihr braucht

- FRITZ!Box mit **FRITZ!OS 7.50 oder neuer** (steht auf der Startseite von fritz.box)
- Einen kleinen Server mit **Ubuntu 24.04** bei einem beliebigen Anbieter (das kleinste Paket reicht, meist ein paar Euro im Monat)
- Das Passwort eures Tapo-Kontos

## Einrichtung (etwa 15 Minuten)

1. **Server mieten.** Ubuntu 24.04 auswählen. Nach dem Bestellen bekommt ihr eine IP-Adresse und ein root-Passwort.
2. **Auf dem Server anmelden.** Viele Anbieter haben dafür im Browser eine „Konsole“. Am Computer geht auch: `ssh root@IP-ADRESSE`
3. **Diesen einen Befehl einfügen** und Enter drücken:

   ```
   bash <(curl -fsSL https://raw.githubusercontent.com/jannikfrahm1-design/frahm/main/kamera/einrichten.sh)
   ```

4. Das Skript installiert alles und zeigt dann einen **Download-Link für die FRITZ!Box-Datei**. Diese Datei in der FRITZ!Box hochladen:
   Internet → Freigaben → VPN (WireGuard) → Verbindung hinzufügen → Netzwerke koppeln → „Gegenstelle schon eingerichtet: Ja“ → Datei auswählen.
5. Sobald die FRITZ!Box verbunden ist, fragt das Skript nach den **Kameras**: Name, IP-Adresse (Tapo-App → Kamera → Zahnrad → Geräteinfo) und ob sie mit Akku läuft. Es testet jede Kamera sofort.
6. Am Ende zeigt das Skript die **Adresse für die App**. In der Frahm-App: Einstellungen → Kameras → Verbinden → Adresse einfügen. Das auf jedem Handy einmal machen.

Tipp: In der FRITZ!Box bei jeder Kamera „Immer die gleiche IPv4-Adresse zuweisen“ anhaken (Heimnetz → Netzwerk → Kamera bearbeiten). Sonst kann sich die Adresse ändern.

## Später

Auf dem Server einfach `frahm-kamera` eingeben. Dann gibt es ein Menü: Kamera hinzufügen, entfernen, Adresse anzeigen, aktualisieren.

## Sicherheit

- Nur wer die geheime Adresse kennt, sieht die Bilder. Bitte nicht weitergeben.
- Der Server spielt Sicherheits-Updates automatisch ein.
- Auf dem Server sind nur die Bilder erreichbar, keine Einstellungen.
- Soll das Ganze wieder weg: in der FRITZ!Box die VPN-Verbindung „Kameraserver“ löschen und den Server kündigen.
