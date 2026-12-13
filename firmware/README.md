# Vibey cap test program (ESP32)

`vibey_cap_test/vibey_cap_test.ino` makes an ESP32 board show up over Bluetooth as **Vibey** and obey the app's
messages (see `../docs/BLUETOOTH.md`). With no motors wired it blinks the board's own light and prints each
message, which is enough to prove the app and the board are talking.

This program has not yet been compiled or run on a board. Expect to report the first error back.

## Upload it (Windows)

1. Install the **Arduino IDE** from arduino.cc.
2. In the IDE open **Tools > Board > Boards Manager**, search for **esp32** and install "esp32 by Espressif Systems".
3. Download `vibey_cap_test.ino`, and open it in the IDE. Say yes when it offers to make a folder for it.
4. Plug the board in with a USB **data** cable. Choose your exact board under **Tools > Board > esp32**, and its port under **Tools > Port**.
5. Click **Upload** (the arrow). If it cannot connect, hold the board's BOOT button while it says "Connecting".
6. Open **Tools > Serial Monitor** at **115200 baud**. It should print `Vibey cap test is running`.

## Pair it with the app

Use Chrome on an Android phone (or the installed Vibey app with Chrome as the default browser). iPhone Safari has no Bluetooth for web apps.

1. Turn on Bluetooth and Location on the phone.
2. In Vibey say "connect", or open Buttons and press Connect.
3. Press **Look for my cap**, pick **Vibey** in the list, and press Pair.
4. The top of the screen shows "Cap connected". Open Settings and press **Test pulses**: the board's light blinks and the Serial Monitor lists each message.

After the first pairing the app reconnects by itself when the cap comes back into range.

## Wiring motors

Set the five pin numbers in `MOTOR_PINS` at the top of the program (left to right across the forehead). Drive each
motor through a transistor or motor driver, never straight from a pin. The board must have Bluetooth:
ESP32, ESP32-S3 and ESP32-C3 do, ESP32-S2 does not.
