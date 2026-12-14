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
3. Press "Test the voice".

Send the Worker address to whoever maintains the app, so it can be built in
and nobody else has to type it. The address is not a secret.

## How it behaves

- Every sentence is generated once and then cached, so repeated phrases cost
  no more credits.
- The safety phrases ("Stop", "GPS is weak" and so on) are downloaded to the
  phone the first time, so they play instantly and with no signal.
- If a new sentence cannot be fetched within 6 seconds, the app plays a tone and a saved
  "cannot reach the voice service" message. The phone voice is never used.
- The relay only answers the Vibey app's web address.

## Optional: free speech with OpenRouter

With this on, a sentence that matches none of the fixed commands ("I need to
get some milk") is sent to an AI model, which may only pick one of the app's
existing actions or give one short answer. Routes and all safety checks stay in
the app's fixed code.

1. Make an account at openrouter.ai and create an API key (Keys > Create key).
2. Paste the newest `relay/worker.js` into the Worker and deploy.
3. In the Worker's Variables and Secrets add `OPENROUTER_KEY`, type Secret.
   Optionally add `OPENROUTER_MODEL`, type Text. The default, `openrouter/free`,
   picks a free model for each request.

Free models allow 50 requests a day, or 1,000 a day once the account has ever
bought 10 dollars of credit. The app only calls the AI when the fixed commands
do not match, so normal use spends very few.

## More than one voice

The app can offer a choice of voices (Settings > Voice, or say "change voice" or "use the female voice").

1. In ElevenLabs, open Voices, pick a voice, and copy its Voice ID. On the free plan only ElevenLabs' own default voices work through the relay.
2. In Cloudflare, open the Worker, then Settings > Variables and Secrets, and add a **Text** variable named `VOICES`.
   Its value is a list of `Name=VoiceID` pairs separated by commas, for example `Female=xxxxxxxxxxxxxxxxxxxx, Deep=yyyyyyyyyyyyyyyyyyyy`.
   The names are what people see and say. `VOICE_ID` stays as the first voice.
3. Deploy. The app reads the list the next time it opens.

Each voice has to generate the app's fixed sentences once, about 5,000 characters. The free ElevenLabs plan has 10,000 characters a month, so one extra voice can use about half of it.
