# Natural voice: setting up the relay

The app can speak with an ElevenLabs voice. The ElevenLabs key must stay
secret, and this repository is public, so the key lives in a small free relay
on Cloudflare instead. Setting it up takes about ten minutes, once.

## 1. ElevenLabs

1. Make a free account at elevenlabs.io.
2. Pick a voice in the Voice Library and add it to "My Voices". Open the
   voice's menu and choose "Copy voice ID".
3. Go to Developers > API Keys, create a key, and copy it. Treat it like a
   password. Do not paste it into chat, email or this repository.

## 2. Cloudflare

1. Make a free account at dash.cloudflare.com.
2. Go to Workers & Pages > Create > Worker ("Hello World" template). Name it
   `vibey-voice` and press Deploy.
3. Press "Edit code". Delete everything, paste in the whole of
   `relay/worker.js` from this repository, and press Deploy.
4. Go to the Worker's Settings > Variables and Secrets and add:
   - `ELEVEN_KEY`, type Secret: the ElevenLabs API key
   - `VOICE_ID`, type Text: the voice ID. Jack's chosen voice is
     `MnXpgT0t34GbXS2z7PH2`.
   - `MODEL_ID`, type Text, optional: `eleven_flash_v2_5` is the default
5. Copy the Worker's address. It looks like
   `https://vibey-voice.YOURNAME.workers.dev`. Opening it in a browser should
   show "Vibey voice relay is running."

## 3. The app

1. Open the app > Settings.
2. Paste the Worker address into "Voice relay address" and press Save.
3. Turn on "Natural voice" and press "Test the natural voice".

Send the Worker address to whoever maintains the app, so it can be built in
and nobody else has to type it. The address is not a secret.

## How it behaves

- Every sentence is generated once and then cached, so repeated phrases cost
  no more credits.
- The safety phrases ("Stop", "GPS is weak" and so on) are downloaded to the
  phone the first time, so they play instantly and with no signal.
- If the relay is slow or there is no signal, the app uses the phone's own
  voice for that sentence. Nothing is ever left unsaid.
- The relay only answers the Vibey app's web address.
