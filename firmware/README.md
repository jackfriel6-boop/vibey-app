# Programs for the hat (ESP32)

| Folder | What it is | Tried on the real hat? |
| :- | :- | :- |
| `vibey_cap_c6/` | **The main hat program.** The app drives the five motors over Bluetooth, and test commands work over USB | Yes, 16 December 2026 |
| `vibey_cap_c6_lidar/` | The same program, plus finding the lidar sensors and printing their distances. It does not buzz for obstacles yet | Yes, 16 December 2026, but it found no sensors: no power or ground was reaching them. Reading real distances is still unproven |
| `vibey_cap_test/` | An early test for any ESP32 board, with no motor pins set | No |

## The hat programs (ESP32-C6)

1. In the **Arduino IDE**, open **Tools > Board > Boards Manager** and install "esp32 by Espressif Systems", version 3 or newer.
2. For the lidar version only, open the **Library Manager** and install "VL53L1X" by Pololu.
3. Open the `.ino` file. It must stay in a folder of the same name.
4. Choose **Tools > Board > esp32 > ESP32C6 Dev Module**, then the board's port.
5. Set **Tools > USB CDC On Boot** to **Enabled** and plug a USB data cable into the port marked USB.
6. Click **Upload**, then open the **Serial Monitor** at **115200 baud**, line ending "Newline".
7. Type `find`. The motors should buzz from left to right. Type `help` for the other commands. In the lidar version,
   `lidar` looks for the sensors and `watch` prints live distances.

The pins and wiring are in the notes at the top of each program and in section 6 of [CONTEXT.md](../CONTEXT.md).
Keep the strength cap (`MAX_LEVEL`): the motors are 3 V parts on a battery of about 3.9 V.

## The early test program (any ESP32)

`vibey_cap_test/vibey_cap_test.ino` makes an ESP32 board show up over Bluetooth as **Vibey** and obey the app's
messages (see `../docs/BLUETOOTH.md`). With no motors wired it blinks the board's own light and prints each
message, which is enough to prove the app and the board are talking.

This program has not yet been compiled or run on a board. Expect to report the first error back.

### Upload it (Windows)

1. Install the **Arduino IDE** from arduino.cc.
2. In the IDE open **Tools > Board > Boards Manager**, search for **esp32** and install "esp32 by Espressif Systems".
3. Download `vibey_cap_test.ino`, and open it in the IDE. Say yes when it offers to make a folder for it.
4. Plug the board in with a USB **data** cable. Choose your exact board under **Tools > Board > esp32**, and its port under **Tools > Port**.
5. Click **Upload** (the arrow). If it cannot connect, hold the board's BOOT button while it says "Connecting".
6. Open **Tools > Serial Monitor** at **115200 baud**. It should print `Vibey cap test is running`.

## Pair a hat with the app

Use Chrome on an Android phone (or the installed Vibey app with Chrome as the default browser). iPhone Safari has no Bluetooth for web apps.

1. Turn on Bluetooth and Location on the phone.
2. In Vibey say "connect", or open Buttons and press Connect.
3. Press **Connect my cap**, pick **Vibey** in the list, and press Pair.
4. The top of the screen shows "Cap connected". Open Settings and press **Test every motor**: the motors pulse. On the early test program, the board's light blinks and the Serial Monitor lists each message.

After the first pairing the app reconnects by itself when the cap comes back into range.

## Wiring motors for the early test program

Set the five pin numbers in `MOTOR_PINS` at the top of the program (left to right across the forehead). Drive each
motor through a transistor or motor driver, never straight from a pin. The board must have Bluetooth:
ESP32, ESP32-S3 and ESP32-C3 do, ESP32-S2 does not.
