# Vibey companion app

Prototype web app for the Vibey cap. Open it in Safari on an iPhone:
https://jackfriel6-boop.github.io/vibey-app/

**New here? Start with [CONTEXT.md](CONTEXT.md).** It explains what Vibey is, what each file does, how the app, voice
relay and hat talk to each other, how to run it, and what is unfinished.

- `index.html`, `style.css`, `app.js`: the app. Plain files, no build step.
- `docs/BLUETOOTH.md`: the messages between app and cap, for the ESP32 firmware.

Progress: step 1 (voice, screens, pretend cap) and step 2 (maps, routes,
direction pulses) are built. Step 3, real Bluetooth to the ESP32, is in: the app pairs with a cap called "Vibey" from Chrome on Android, and `firmware/` holds a test program for the board (an early version; the hat itself runs a newer one, see CONTEXT.md). An Android package is in `downloads/Vibey.apk`.

Map data © OpenStreetMap contributors. Search uses Overpass and Photon,
routes use Valhalla and OSRM on the FOSSGIS servers. These free servers are
for light testing only.

Safety rules built into the guiding code (see section 8 of `app.js`):

1. Direction only. It never says a road is safe to cross.
2. It points along the mapped walking route only, never straight at the destination.
3. Weak or old GPS: it says stop and gives no direction.
4. Unsure which way the person faces: no left or right pulses.
5. Off the route: it quietly finds and re-checks a new route, and stops the pulses if the person is more than 60 metres from the path.
6. Routes onto piers or slipways, or that need a boat, are refused. Routes near
   water, railways or tram lines carry a spoken warning before the person says yes.

The map can be wrong or out of date. The cane and the person's own judgement
always come first.
