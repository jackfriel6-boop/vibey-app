# Vibey Bluetooth messages (draft v0.1)

This is the contract between the phone app and the cap. The pretend cap inside
the app already obeys it, so if the ESP32 follows this page it will behave the
same way. It is a draft until we test with a real board in step 3. Tell Jack
before changing anything here, because the app must change to match.

## Pairing

- The cap advertises as a Bluetooth Low Energy peripheral with the name `Vibey`.
- No PIN and no bonding. The app connects in one step.
- If the link drops, the cap starts advertising again straight away and the app
  reconnects by itself.

## Service and characteristics

| What | UUID | Properties |
| :- | :- | :- |
| Vibey service | `7b1e0001-5a3c-4f0e-9d2b-56494245590a` | |
| Command (app to cap) | `7b1e0002-5a3c-4f0e-9d2b-56494245590a` | Write, Write Without Response |
| Status (cap to app) | `7b1e0003-5a3c-4f0e-9d2b-56494245590a` | Notify, Read |

## Message format

Every message is a short line of plain text: a letter, then values separated by
commas. Example: `P,L,2,200,80`. No message is longer than 20 bytes, so each
fits in one Bluetooth packet. A trailing newline is allowed and ignored. Plain
text was chosen so you can type messages by hand from a phone app such as nRF
Connect while debugging.

### App to cap

| Message | Meaning | Example |
| :- | :- | :- |
| `H` | Hello. The cap answers with `V` and `B`. | `H` |
| `P,<dir>,<count>,<ms>,<strength>` | Pulse. Fire the motors for direction `dir`, `count` times, each `ms` long, with a gap of `ms` between pulses. `strength` is 0 to 100. | `P,F,1,200,60` |
| `X` | Stop all motors now. | `X` |
| `S,<strength>` | Default strength, 0 to 100, for the cap's own obstacle pulses. | `S,60` |
| `G,<cm>` | Obstacle range in centimetres, 100 to 400. | `G,200` |
| `N,<0 or 1>` | Navigation guidance is off or on. | `N,1` |

Directions (`dir`): `F` front, `L` left, `R` right, `B` back, `FL` front left,
`FR` front right, `ALL` every motor.

The app speaks in directions, never in motor numbers, so the cap can have any
number of motors. The firmware keeps one small table that maps each direction
to the motors it has. With 3 motors, `FL` can fire front and left together.
With no back motor, `B` fires left and right together (the pretend cap does
this).

### Cap to app

| Message | Meaning | Example |
| :- | :- | :- |
| `V,<version>,<motors>` | Reply to `H`: protocol version and number of motors. | `V,1,5` |
| `B,<percent>` | Battery level. Send after `H` and whenever it changes. | `B,82` |
| `O,<dir>,<cm>` | Optional: an obstacle was detected. For display only. | `O,F,120` |
| `E,<code>` | Optional: an error. | `E,2` |

## Pulse vocabulary the app uses

| Moment | Message |
| :- | :- |
| Listening | `P,F,1,80,s` |
| Understood | `P,ALL,2,80,s` |
| Not understood or problem | `P,ALL,3,60,s` |
| Straight on | `P,F,1,200,s` |
| Turn left | `P,L,2,200,s` |
| Turn right | `P,R,2,200,s` |
| Bear left or right (slightly off course) | `P,FL,1,200,s` or `P,FR,1,200,s` |
| Facing away: turn round to this side | `P,L,3,120,s` or `P,R,3,120,s` |
| Stopped or cancelled | `P,ALL,1,400,s` |
| Arrived | `P,ALL,1,1500,s` |

`s` is the strength from the app's settings (20, 40, 60, 80 or 100).

## Rules for the firmware

1. Obstacle warnings are decided on the cap and always win. If an obstacle
   pulse and a `P` message clash, play the obstacle pulse.
2. A new `P` replaces any pulse still playing.
3. Ignore anything you do not understand. Never crash on a bad message.
4. If the phone disconnects, stop navigation pulses, keep obstacle detection
   running, and advertise again.

## Open questions

- Which ESP32 board, and how many motors on the first cap? The pretend cap
  assumes 5 motors across the forehead.
- Battery: does the board have a way to measure it yet? If not, send `B,100`.
