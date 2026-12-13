/* Vibey voice relay. A Cloudflare Worker that turns text into ElevenLabs speech.
   The ElevenLabs key lives here as a secret, so it never appears in the public app.

   Settings to add in Cloudflare (Worker > Settings > Variables and Secrets):
     ELEVEN_KEY  (Secret)  your ElevenLabs API key
     VOICE_ID    (Text)    the ID of the voice you chose
     MODEL_ID    (Text, optional)  defaults to eleven_flash_v2_5

   The app calls:  GET /say?t=Turn%20left.
   Each sentence is generated once and then served from Cloudflare's cache. */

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
    if (url.pathname !== '/say' || request.method !== 'GET') return new Response('Not found', { status: 404, headers: cors });

    // Only the Vibey app may use this, so strangers cannot spend the credits from a web page.
    const from = origin || request.headers.get('Referer') || '';
    if (!ALLOWED.some(a => from.startsWith(a))) return new Response('Not allowed', { status: 403, headers: cors });

    const text = (url.searchParams.get('t') || '').trim();
    if (!text || text.length > MAX_CHARS) return new Response('Bad text', { status: 400, headers: cors });
    if (!env.ELEVEN_KEY || !env.VOICE_ID) return new Response('Relay is missing ELEVEN_KEY or VOICE_ID', { status: 500, headers: cors });

    const model = env.MODEL_ID || 'eleven_flash_v2_5';
    const cacheKey = new Request(`https://vibey-voice.cache/${env.VOICE_ID}/${model}/${encodeURIComponent(text)}`);
    const cache = caches.default;
    let audio = await cache.match(cacheKey);
    if (!audio) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${env.VOICE_ID}?output_format=mp3_44100_64`, {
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
