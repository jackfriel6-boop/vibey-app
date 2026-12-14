/* Vibey voice relay. A Cloudflare Worker that turns text into ElevenLabs speech.
   The ElevenLabs key lives here as a secret, so it never appears in the public app.

   Settings to add in Cloudflare (Worker > Settings > Variables and Secrets):
     ELEVEN_KEY  (Secret)  your ElevenLabs API key
     VOICE_ID    (Text)    the ID of the voice you chose
     MODEL_ID    (Text, optional)  defaults to eleven_flash_v2_5

     VOICES      (Text, optional)  extra voices people can choose in the app, as Name=VoiceID pairs
                                   separated by commas, for example:  Female=abc123..., Deep=def456...

     OPENROUTER_KEY    (Secret, optional)  an OpenRouter API key, for understanding free speech
     OPENROUTER_MODEL  (Text, optional)    defaults to openrouter/free

   The app calls:  GET /say?t=Turn%20left.     speech, generated once then cached
                   GET /ask?t=I%20need%20milk   turns a free sentence into one app action */

const ACTIONS = ['go', 'point', 'home', 'where', 'stop', 'save', 'louder', 'quieter', 'faster', 'slower', 'stronger', 'weaker', 'settings', 'buttons', 'homescreen', 'voice', 'wakeon', 'wakeoff', 'connect', 'repeat', 'howfar', 'whatnext', 'help', 'answer', 'none'];
const KINDS = 'supermarket, shop, pharmacy, cafe, pub, restaurant, bank, atm, post office, bus stop, train station, tram stop, hospital, doctor, dentist, library, park, toilets, church, bakery, butcher, gym, hotel, taxi rank';
const BRAIN = `You are the language part of Vibey, a navigation aid for blind and deafblind pedestrians.
You receive ONE spoken request. Reply with ONLY a JSON object, no other text:
{"action": "...", "place": "...", "say": "..."}

Actions:
- "go": the person wants to walk somewhere. "place" is either one of these kinds of place (${KINDS}) or the exact name or address they said. If they describe a need, pick the kind that meets it: "I need milk" is supermarket, "I need cash" is atm, "I feel sick" is pharmacy.
- "point": the person asks where a place is or which way it is, without asking to be taken there ("where is the bus stop", "which way is the pharmacy"). "place" as for "go".
- "home": take them home.
- "where": they ask where they are.
- "stop": stop or cancel guiding.
- "save": save the current place. "place" is the name they gave, or "".
- "louder", "quieter": voice volume. "faster", "slower": how fast the voice speaks. "stronger", "weaker": how hard the cap vibrates.
- "settings", "buttons": open that screen. "homescreen": go back to the main screen (not the same as "home", which means walking home).
- "voice": change the speaking voice. "place" is the voice they named, or "" for the next one.
- "wakeon", "wakeoff": start or stop listening for the wake phrase "Hey Vibey".
- "connect": connect the cap.
- "repeat": say the last thing again.
- "howfar": how far or how long is left.
- "whatnext": what the next turn is.
- "help": what can I say.
- "answer": a simple question about Vibey or brief small talk. Put a reply of at most 25 words in "say".
- "none": unclear, or something Vibey cannot do. Put a short, kind request to rephrase in "say".

Rules you must never break:
- Never say or imply that it is safe to cross a road, to walk, or to go. Vibey gives direction only.
- Never give walking directions, distances or place names yourself. The map does that.
- Never invent a place. If unsure, use "none".
- "say" is plain spoken English, calm and short. No lists, no emoji.`;

async function ask(text, env, cors) {
  if (!env.OPENROUTER_KEY) return new Response('Relay has no OPENROUTER_KEY', { status: 501, headers: cors });
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + env.OPENROUTER_KEY, 'Content-Type': 'application/json', 'X-Title': 'Vibey' },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL || 'openrouter/free', temperature: 0, max_tokens: 800, reasoning: { effort: 'low', exclude: true },
      messages: [{ role: 'system', content: BRAIN }, { role: 'user', content: text }]
    })
  });
  if (!r.ok) return new Response('OpenRouter said: ' + (await r.text()).slice(0, 300), { status: 502, headers: cors });
  const j = await r.json();
  const raw = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  let out = { action: 'none', place: '', say: '' };
  try {
    const m = raw.match(/\{[\s\S]*\}/); const o = JSON.parse(m ? m[0] : raw);
    if (ACTIONS.includes(o.action)) out = { action: o.action, place: String(o.place || '').slice(0, 80), say: String(o.say || '').slice(0, 200) };
  } catch (e) { /* not JSON: treat as not understood */ }
  // model and raw are only for checking the relay; the app ignores them.
  out.model = String(j.model || ''); out.raw = String(raw).slice(0, 200);
  return new Response(JSON.stringify(out), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

// The extra voices from the VOICES setting: { Name: voiceId }
function voices(env) {
  const out = {};
  String(env.VOICES || '').split(',').forEach(pair => {
    const [name, id] = pair.split('=').map(x => (x || '').trim());
    if (name && /^[A-Za-z0-9 ]{1,20}$/.test(name) && /^[A-Za-z0-9]{10,40}$/.test(id || '')) out[name] = id;
  });
  return out;
}

const ALLOWED = ['https://jackfriel6-boop.github.io', 'http://localhost:8765'];
const MAX_CHARS = 300;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (url.pathname === '/') return new Response('Vibey voice relay is running.', { headers: cors });
    if (url.pathname === '/voices') return new Response(JSON.stringify({ names: Object.keys(voices(env)) }), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if ((url.pathname !== '/say' && url.pathname !== '/ask') || request.method !== 'GET') return new Response('Not found', { status: 404, headers: cors });

    // Only the Vibey app may use this, so strangers cannot spend the credits from a web page.
    const from = origin || request.headers.get('Referer') || '';
    if (!ALLOWED.some(a => from.startsWith(a))) return new Response('Not allowed', { status: 403, headers: cors });

    const text = (url.searchParams.get('t') || '').trim();
    if (!text || text.length > MAX_CHARS) return new Response('Bad text', { status: 400, headers: cors });
    if (url.pathname === '/ask') return ask(text, env, cors);
    if (!env.ELEVEN_KEY || !env.VOICE_ID) return new Response('Relay is missing ELEVEN_KEY or VOICE_ID', { status: 500, headers: cors });

    const voiceId = voices(env)[url.searchParams.get('v') || ''] || env.VOICE_ID;   // an unknown name falls back to the default voice
    const model = env.MODEL_ID || 'eleven_flash_v2_5';
    const cacheKey = new Request(`https://vibey-voice.cache/${voiceId}/${model}/${encodeURIComponent(text)}`);
    const cache = caches.default;
    let audio = await cache.match(cacheKey);
    if (!audio) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_64`, {
        method: 'POST',
        headers: { 'xi-api-key': env.ELEVEN_KEY, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: model })
      });
      if (!r.ok) return new Response('ElevenLabs said: ' + (await r.text()).slice(0, 300), { status: 502, headers: cors });
      audio = new Response(r.body, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=31536000' } });
      ctx.waitUntil(cache.put(cacheKey, audio.clone()));
    }
    const out = new Response(audio.body, audio);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  }
};
