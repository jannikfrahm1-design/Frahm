# Mitgelieferte Fremddateien

Liegen hier, damit die App auch ohne Internet vollständig startet und nichts von anderen Servern nachladen muss.

- `firebase-*-compat-10.12.2.js`: Firebase JavaScript SDK 10.12.2 (npm-Paket `firebase`), Lizenz Apache 2.0
- `inter-*.woff2`: Schrift Inter, Lizenz SIL Open Font License 1.1
- `fraunces-*.woff2`: Schrift Fraunces, Lizenz SIL Open Font License 1.1

Neue Version: neue Datei mit neuer Versionsnummer im Namen ablegen, in `index.html` und `sw.js` eintragen
und in `sw.js` den Cache-Namen hochzählen.
