# Vibey: context summary

This page explains the whole project to someone new. Read it top to bottom, or paste it into your own AI
assistant along with the file you are working on. It describes the code as of 30 December 2026 (app version 23).

## 1. What Vibey is

Vibey is a cap that helps blind and deafblind people get around using vibration. Five small motors sit across the
forehead. It is meant to work alongside a cane, never to replace it, and it is a prototype, not a safety device.

There are two ideas in it:

1. **Navigation.** You say where you want to go, and the cap buzzes on the side you should turn towards.
   This is what the app does, and it is built.
2. **Obstacle warning.** Distance sensors in the cap buzz when something is in the way, mainly at head and chest
   height, where a cane misses it. **This is not built yet.** The sensors are only at the wiring and testing stage.

## 2. The parts, and how they talk to each other

```mermaid
flowchart LR
  P["Person"] -- "speaks" --> A["App on the phone<br>(app.js)"]
  A -- "spoken replies" --> P
  A -- "Bluetooth text messages<br>e.g. P,L,2,200,60" --> H["Hat<br>(ESP32 board, 5 motors)"]
  H -- "vibration" --> P
  A -- "search and routes" --> M["Free OpenStreetMap<br>services"]
  A -- "/say and /ask" --> R["Voice relay<br>(relay/worker.js)"]
  R -- "text to speech" --> E["ElevenLabs"]
  R -- "unusual sentences" --> O["OpenRouter AI"]
```

| Part | What it does | Where it is |
| :- | :- | :- |
| **App** | Listens, finds places, plans the route, decides which way to buzz | `index.html`, `style.css`, `app.js`, `phrases.js` |
| **Voice relay** | A small Cloudflare Worker that holds the secret API keys, so they are never in this public repository | `relay/worker.js` |
| **Hat program** | Receives messages over Bluetooth and drives the motors | `firmware/vibey_cap_c6/`. See section 6 |
| **Android app** | A thin wrapper that opens the live website full screen. It has no app logic of its own | `android/`, `downloads/Vibey.apk` |

The app is a plain website: HTML, CSS and JavaScript, with no framework and no build step. GitHub Pages serves the
`main` branch at https://jackfriel6-boop.github.io/vibey-app/, so **anything merged into `main` goes live** within
several minutes.

## 3. What happens on one journey

Example: "Hey Vibey, take me to the nearest bus stop."

1. The browser's speech recognition turns the speech into text (`Ears`).
2. `parse()` matches it against a fixed list of commands. Only if nothing matches does the sentence go to the AI,
   which can only pick one of the same actions or give one short answer.
3. The app gets the GPS position (`Geo`) and searches for nearby bus stops (`Maps.find`).
4. It plans a walking route (`Maps.route`) and checks it for piers, water and railways (`Maps.hazards`).
5. It reads out the place, distance and any warning, and waits for a "yes" (`App.offer`).
6. While walking, `Guide.tick()` runs once a second. It compares the way the person faces with the route about
   15 metres ahead, then sends a pulse to the matching motor: front, front-left, left and so on.
7. Near the end of the path it says you are close, and stops.

"Where is the bus stop?" is a different mode (`Point`). The cap acts like a compass needle pointing straight at the
place. It is not a walking route, and the app says so.

## 4. File guide

| File | What is in it |
| :- | :- |
| `index.html` | Every screen, as one `<section data-s="...">` each. Only one shows at a time |
| `style.css` | The look: black, white, blue and grey |
| `app.js` | All the logic, in numbered sections (next table) |
| `phrases.js` | Every fixed sentence the app says. They are downloaded at start-up so they play without signal. If you add a fixed sentence to `app.js`, add it here too |
| `relay/worker.js` | The voice relay: `/say` (speech), `/voices` (list of voices) and `/ask` (AI) |
| `docs/BLUETOOTH.md` | The full list of messages between app and hat. The most useful page for hat work |
| `docs/VOICE-RELAY.md` | How to set up the relay and its keys |
| `firmware/vibey_cap_c6/` | The program on the hat |
| `firmware/vibey_cap_c6_lidar/` | The same program plus a lidar sensor test |
| `firmware/vibey_cap_test/` | An early test for any ESP32 board. `firmware/README.md` has the upload steps for all three |
| `android/`, `.github/workflows/android.yml` | The Android wrapper and its automatic build. The build comes out unsigned; the signing key is kept privately, outside this repository |
| `downloads/Vibey.apk` | The signed Android package for testers |
| `manifest.json`, `icons/` | Lets a phone install the website like an app |

Inside `app.js`:

| Section | Main names | Job |
| :- | :- | :- |
| 1 Settings | `S`, `store` | Preferences and saved places, kept on the phone only |
| 2 Screens | `show()` | Switches screens |
| 3 Voice out | `Voice`, `Natural`, `Sound` | Speech through the relay, and tones |
| 4 The cap | `Cap`, `Ble`, `Pretend`, `Pulse` | Sends messages to the real hat or the on-screen pretend one |
| 5 Voice in | `Ears` | Microphone, "Hey Vibey", hold to talk |
| 6 Commands | `parse()`, `confirmAnswer()` | Turns a sentence into an action |
| 7 Position and maps | `Geo`, `Maps`, `MapView` | GPS, compass, search, routes, hazard check |
| 7b Actions | `App` | What each command does |
| 8 Guiding | `Guide`, `Point`, `Practice` | Steering, pointing, and a simulated walk |
| 9 to 11 | `Setup`, `Settings`, wiring | First run, settings screen, button handlers |

## 5. Outside services

| Service | Used for |
| :- | :- |
| Overpass | Kinds of place ("pharmacy"), and the hazard check |
| Photon | Places by name. Nominatim is the spare for kinds of place, and also gives the "where am I" address |
| Valhalla | Walking routes. OSRM is the spare |
| Leaflet and OpenStreetMap tiles | The map on screen |
| ElevenLabs, through the relay | The voice |
| OpenRouter, through the relay | Understanding sentences that match no fixed command |

The map services are free public servers, fine for light testing only. A real product would need its own or paid
ones. The position is sent to them for searches and routes, and the browser may send speech to its maker to be
turned into text.

## 6. The hat

**What works.** On 16 December 2026 the app drove the motors on the real hat over Bluetooth, from an Android phone.

**The programs.** `firmware/vibey_cap_c6/vibey_cap_c6.ino` is the main one. `firmware/vibey_cap_c6_lidar/` is the same
program plus a sensor test: it finds the lidars and prints their distances, but does not buzz for obstacles yet. The
lidar version was the last one known to be uploaded to the hat, on 16 December.
`firmware/README.md` explains how to upload them.

**The board** is an ESP32-C6 Dev Module. An earlier Feather board in the hat no longer runs code and only passes
battery power through.

| Position (wearer's left to right) | Motor pin | Sensor | Sensor on/off (XSHUT) pin |
| :- | :- | :- | :- |
| Left | GPIO10 | VL53L1X | GPIO18 |
| Front-left | GPIO11 | VL53L1X | GPIO19 |
| Front | GPIO2 | VL53L5CX (8x8 zones) | none, always on |
| Front-right | GPIO3 | VL53L1X | GPIO20 |
| Right | GPIO0 | VL53L1X | GPIO21 |

- All five sensors are lidar (laser distance) and share SDA on GPIO6 and SCL on GPIO7. They run on 3.3 V.
- Each motor is switched by a transistor, never driven straight from a pin.
- The motors are 3 V parts on a battery of about 3.9 V, so the program caps strength at about 70%. **Keep that cap.**
- As of 16 December four of the five lidars were fitted. The sensor program ran on the hat but found none of them:
  meter checks showed no power and no ground reaching the sensors. No later result is recorded, so finding that wiring
  fault is the next step.
- Ultrasonic sensors and a control knob are planned, not fitted.

**The messages** are short lines of text. `P,L,2,200,60` means pulse the left motor twice, 200 ms each, at strength
60. `X` means stop. The app always names a direction, never a motor number, so the hat can change without changing
the app. `docs/BLUETOOTH.md` has the rest.

## 7. Run it yourself

**Just try it:** open the live link above in Chrome on Android, and choose "Use the pretend cap". No hat is needed.

**Run the code on a computer:**

```
git clone https://github.com/jackfriel6-boop/vibey-app
cd vibey-app
python3 -m http.server 8765
```

On Windows use `python` instead of `python3`. Then open http://localhost:8765 in Chrome. Use port 8765, because the
voice relay only accepts requests from the live site and that address. **Settings > Practice walk (no GPS)** plays a
short simulated walk indoors.

| Browser | Voice commands | Real hat over Bluetooth |
| :- | :- | :- |
| Chrome on Android | Yes | Yes |
| iPhone Safari | Yes, less tested | No, Safari has no web Bluetooth |
| Installed Android app | Yes, if Chrome is the phone's default browser | Yes, same condition |

If you host your own copy, it will be silent until you set up your own relay, add your site's address to `ALLOWED`
in `relay/worker.js`, and change `DEFAULT_RELAY` in `app.js`.

## 8. Rules to keep when changing things

- **Never say a road is safe to cross.** The app gives direction only.
- Point along the checked walking route, never straight at the destination. Pointing mode is the one exception, and
  it says so.
- If the position or the facing direction is uncertain, do not send a direction pulse.
- Refuse routes onto piers or slipways. If the hazard check cannot run, refuse the route.
- The AI never gives directions or judges safety.
- On the hat, obstacle warnings must be decided on the board itself and must win over navigation pulses.
- Never commit API keys or the Android signing key. This repository is public.
- Test before anything reaches `main`, because `main` is the live app.
- When you change `app.js`, `style.css` or `phrases.js`, raise the `?v=23` number in `index.html`, so phones load the
  new version.

## 9. What is not finished

- **Obstacle detection.** The app has a range setting and sends it, but the hat ignores it for now.
- **An outdoor test.** No full guided walk outdoors with the real hat is on record. Guiding has mostly been tested
  with simulated GPS.
- **A compass in the hat.** The app uses the phone's compass and GPS, so the phone has to be held facing forwards
  when standing still.
- **Battery level.** The hat cannot measure it, so the app shows "Battery --".
- **iPhone and the hat.** This would need a different browser (Bluefy was suggested, untested) or a native app.
- **Automated tests.** Test scripts exist but are not in this repository.
