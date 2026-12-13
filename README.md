# Vibey companion app

Prototype web app for the Vibey cap. Open it in Safari on an iPhone:
https://jackfriel6-boop.github.io/vibey-app/

- `index.html`, `style.css`, `app.js`: the app. Plain files, no build step.
- `docs/BLUETOOTH.md`: the messages between app and cap, for the ESP32 firmware.

Progress: step 1 (voice, screens, pretend cap) is done. Step 2 is maps and
routes. Step 3 is real Bluetooth to the ESP32.

Safety: the app only gives directions. It never tells the user that it is safe
to cross a road.
