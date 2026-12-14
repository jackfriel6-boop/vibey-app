/* Vibey companion app. Steps 1 and 2: voice, screens, pretend cap, maps and guiding.
   Plain JavaScript, no build step. Sections:
   1 settings  2 screens  3 voice out  4 cap + pretend cap  5 voice in
   6 commands  7 actions  8 guiding  9 first run  10 settings screen  11 wiring */
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 1. Settings (kept on this phone) ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('vibey.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('vibey.' + k, JSON.stringify(v)); } catch { /* private mode */ } }
};
const S = Object.assign({
  strength: 3,      // 1..5, sent to the cap as 20..100
  range: 2,         // obstacle range in metres, 1..4
  speed: 3,         // voice speed 1..5
  volume: 4,        // voice loudness 1..5
  speak: true,      // spoken replies (turn off when VoiceOver or a braille display reads the status line)
  wake: true,       // "Hey Vibey"
  capSays: false,   // pretend cap speaks motor names (off by default: it made the app too chatty)
  ai: true,         // understand free speech with OpenRouter when no fixed command matches
  natural: true,    // ElevenLabs voice through the relay (falls back to the phone voice)
  voice: '',        // which of the relay's voices to use ('' = its default)
  click: 'tick',    // the sound a button makes: off | tick | pop | drop | wood | chime | soft | bubble
  wakeAlts: [],     // how this phone hears this person say "Hey Vibey" (Settings > Teach Hey Vibey)
  relay: '',        // address of the voice relay (see docs/VOICE-RELAY.md)
  places: [],       // [{name, lat, lon}]
  unchecked: false, // testing only: allow routes the hazard check could not verify
  setupDone: false,
  cap: 'none'       // last cap used: none | pretend | ble
}, store.get('settings', {}));
const save = () => store.set('settings', S);
const ANDROID = /Android/i.test(navigator.userAgent);
if (!S.calm) {            // one-off: calmer defaults for people who installed an earlier version
  S.calm = 1; S.capSays = false;
  if (ANDROID) S.wake = false;   // Chrome on Android beeps every time the microphone restarts, so always-listening is opt-in there
  save();
}
if (S.calm < 2) { S.calm = 2; S.wake = true; save(); }   // 14 Dec: Jack wants Hey Vibey to start a command on Android too

/* ---------- 2. Screens ---------- */
const app = $('#app');
let screen = 'start', prevScreen = 'home';
function show(name) {
  if (name === screen) return;
  if (!['listening', 'pad', 'settings', 'map'].includes(screen)) prevScreen = screen;
  screen = name;
  app.dataset.screen = name;
  const h = $(`[data-s="${name}"] h1`);
  if (h) h.focus({ preventScroll: true });
  if (name === 'settings') Settings.render();
  if (name === 'pad') renderPadPlaces();
}
function setStatus(t) { $('#status').textContent = t; }
/* With speech on, the status line is silent text, so VoiceOver does not talk over the app.
   With speech off, it becomes a live region, so VoiceOver and braille displays announce every message. */
function liveMode() { $('#status').setAttribute('aria-live', S.speak ? 'off' : 'assertive'); }
function wakeHint() {      // one line under the big button: how to talk to it right now
  const el = $('#wakeHint'); if (!el) return;
  el.textContent = !Ears.SR ? 'Voice control does not work in this browser. Use Buttons.'
    : S.wake && !Ears.wakeBroken ? 'Say “Hey Vibey”, or hold the button' : 'Hold the button and speak';
}
function showHeard(t) { $('#heard').textContent = t ? 'Heard: ' + t + (App.holdNote ? ' (' + App.holdNote + ')' : '') : ''; App.holdNote = ''; }

/* ---------- 3. Voice out ---------- */
const Voice = {
  speaking: false,
  recent: [],            // what the app said lately, for the echo guard
  gen: 0, chain: Promise.resolve(), keep: null,
  unlocked: false,
  unlock() {             // must run inside a tap on iPhone
    this.unlocked = true;      // nothing to do: all speech is played as audio by Natural
  },
  pick() {
    const vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    for (const want of ['en-IE', 'en-GB', 'en-US', 'en'])
      for (const local of [true, false]) {
        const v = vs.find(v => v.lang.replace('_', '-').startsWith(want) && v.localService === local);
        if (v) return v;
      }
    return null;
  },
  stop() { this.gen++; Natural.stop(); },
  /* say(text) queues a reply. say(text, {now:true}) drops anything queued first. */
  say(text, opts = {}) {
    if (opts.now) this.stop();
    const g = this.gen;
    this.speaking = true;                // guard 1: the microphone is off from now until the reply ends
    Ears.sync();
    this.chain = this.chain.then(() => g === this.gen ? this._one(text) : null);
    const mine = this.chain;
    return mine.then(async () => {
      if (this.chain !== mine) return;   // more speech is queued behind this one
      await sleep(500);                  // let the speaker ring out before the mic opens
      if (this.chain !== mine) return;
      this.speaking = false;
      Ears.sync();
    });
  },
  async _one(text) {
    const gen0 = this.gen;
    setStatus(text);
    if (text.split(' ').length > 2) this.last = text;
    const entry = { text: norm(text), t1: Infinity };
    this.recent.push(entry);
    if (this.recent.length > 8) this.recent.shift();
    if (!S.speak) return new Promise(done => setTimeout(() => { entry.t1 = Date.now(); done(); }, 400 + text.split(/\s+/).length * 380));   // time for VoiceOver to read it
    // Natural voice only. The phone's built-in voice is never used.
    let ok = await Natural.play(text, this.gen, 6000);
    if (!ok && gen0 === this.gen) { Sound.tone(220, 250, { type: 'sine', gain: 0.4 }); ok = await Natural.play(Natural.offline, this.gen, 0); }
    entry.t1 = Date.now();
  }
};

/* Natural voice. Everything the app says comes from ElevenLabs through the relay.
   Every fixed sentence in the app (phrases.js) is downloaded to the phone at start-up,
   so safety messages play instantly and with no signal. A sentence that is not on the phone,
   such as one with a new place name, is fetched live. If that takes more than 6 seconds the
   app plays a tone and a saved "cannot reach the voice service" message. It never falls back
   to the phone's built-in voice. */
const DEFAULT_RELAY = 'https://vibey-voice.jackfriel6.workers.dev';
const relay = () => (S.relay || DEFAULT_RELAY).trim().replace(/\/+$/, '');
const Natural = {
  el: null, mem: new Map(), finish: null,
  offline: 'I cannot reach the voice service. Read the screen, or try again when you have signal.',
  fixed: window.VIBEY_PHRASES || [],   // every fixed sentence, listed in phrases.js
  unlock() {                 // must run inside a tap on iPhone, like the other sounds
    if (this.el) return;
    try {
      const n = 800, b = new DataView(new ArrayBuffer(44 + n)), w = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); b.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
      b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); w(36, 'data'); b.setUint32(40, n, true);
      for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
      this.el = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
      this.el.play().catch(() => { });
    } catch { /* natural voice will fall back to the phone voice */ }
  },
  async get(text, waitMs) {  // a playable address for this sentence, or null if not ready in time
    if (this.mem.has(text)) return this.mem.get(text);
    const u = relay() + '/say?t=' + encodeURIComponent(text) + (S.voice ? '&v=' + encodeURIComponent(S.voice) : '');
    const load = (async () => {
      let store = null, r = null;
      try { store = await caches.open('vibey-voice-1'); r = await store.match(u); } catch { /* no storage */ }
      if (!r) {
        r = await fetch(u);
        if (!r.ok || !/^audio\//.test(r.headers.get('Content-Type') || '')) throw new Error('relay ' + r.status);   // never keep a non-audio answer
        if (store) store.put(u, r.clone()).catch(() => { });
      }
      const src = URL.createObjectURL(await r.blob()); this.mem.set(text, src); return src;
    })();
    return Promise.race([load.catch(() => null), sleep(waitMs).then(() => null)]);
  },
  async play(text, gen, waitMs) {
    const src = await this.get(text, waitMs);
    if (gen !== Voice.gen) return true;              // interrupted while loading: say nothing
    if (!src || !this.el) return false;
    return new Promise(done => {
      const a = this.el; let over = false;
      const end = ok => { if (over) return; over = true; clearTimeout(t); a.onended = a.onerror = null; this.finish = null; done(ok); };
      // Watchdog: if the phone never reports the end of the clip, carry on anyway so the microphone is not left off.
      let t = setTimeout(() => end(true), 12000);
      a.onloadedmetadata = () => { if (isFinite(a.duration)) { clearTimeout(t); t = setTimeout(() => end(true), a.duration * 1000 / a.playbackRate + 1200); } };
      this.finish = () => end(true);
      a.onended = () => end(true); a.onerror = () => end(false);
      a.src = src; a.playbackRate = [0.8, 0.9, 1, 1.15, 1.3][S.speed - 1];
      try { a.volume = [0.12, 0.28, 0.5, 0.75, 1][S.volume - 1]; } catch { /* iPhone ignores this: use the side buttons there */ }
      a.play().catch(() => end(false));
    });
  },
  stop() { if (this.el) { try { this.el.pause(); } catch { /* ignore */ } } if (this.finish) this.finish(); },
  names: [],                 // extra voices the relay offers (set up in Cloudflare as VOICES)
  async voices() {
    try { const j = await getJSON(relay() + '/voices', {}, 6000); this.names = Array.isArray(j.names) ? j.names.map(String).slice(0, 8) : []; }
    catch { this.names = []; }
    if (S.voice && !this.names.includes(S.voice)) { S.voice = ''; save(); }
    return this.names;
  },
  async warm() {             // fetch the fixed phrases once, quietly, so they work with no signal
    for (const t of [this.offline, ...this.fixed]) await this.get(t, 8000);
  }
};

/* Tones. Used for the listening cue and as the pretend cap's "motors". */
const Sound = {
  ctx: null,
  unlock() {
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state !== 'running') this.ctx.resume();
    } catch { /* no audio */ }
  },
  tone(freq, ms, { pan = 0, gain = 0.5, type = 'sawtooth', at = 0 } = {}) {
    const c = this.ctx; if (!c || c.state !== 'running') return;
    const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter();
    o.type = type; o.frequency.value = freq; f.type = 'lowpass'; f.frequency.value = freq * 3;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.setValueAtTime(gain, t + ms / 1000 - 0.02); g.gain.linearRampToValueAtTime(0, t + ms / 1000);
    let out = g;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; g.connect(p); out = p; }
    o.connect(f); f.connect(g); out.connect(c.destination);
    o.start(t); o.stop(t + ms / 1000 + 0.02);
  },
  /* Button sounds. Each is one or two short notes: [wave, start pitch, end pitch, length ms, loudness, delay s]. */
  clicks: {
    tick: [['sine', 1900, 1500, 28, 0.35]], pop: [['sine', 520, 170, 75, 0.5]], drop: [['sine', 700, 1500, 70, 0.4]],
    wood: [['triangle', 430, 380, 45, 0.5], ['sine', 860, 800, 25, 0.2]], chime: [['sine', 880, 880, 260, 0.3], ['sine', 1320, 1320, 200, 0.18, 0.03]],
    soft: [['sine', 330, 300, 110, 0.3]], bubble: [['sine', 300, 900, 90, 0.4]]
  },
  clickNames: { off: 'Off', tick: 'Tick', pop: 'Pop', drop: 'Water drop', wood: 'Wood block', chime: 'Chime', soft: 'Soft thud', bubble: 'Bubble' },
  click(kind = S.click) {
    const c = this.ctx, notes = this.clicks[kind]; if (!c || c.state !== 'running' || !notes) return;
    notes.forEach(([type, f0, f1, ms, gain, at = 0]) => {
      const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + ms / 1000);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + ms / 1000 + 0.02);
    });
  },
  listenCue() { this.tone(660, 90, { type: 'sine', gain: 0.4 }); this.tone(990, 120, { type: 'sine', gain: 0.4, at: 0.1 }); },
  doneCue() { this.tone(990, 90, { type: 'sine', gain: 0.3 }); this.tone(660, 120, { type: 'sine', gain: 0.3, at: 0.1 }); }
};

/* ---------- 4. The cap ----------
   The app only ever talks to the cap through Cap.send(text), using the short text
   messages written down in docs/BLUETOOTH.md. The pretend cap reads the very same
   messages, so anything that works on it will work on the real ESP32. */
const Cap = {
  kind: 'none', battery: null, motors: null, log: [],
  send(msg) {
    this.log.push('> ' + msg); if (this.log.length > 40) this.log.shift();
    if (this.kind === 'pretend') Pretend.rx(msg);
    if (this.kind === 'ble') { Ble.write(msg); if (msg[0] === 'P' || msg[0] === 'X') Pretend.rx(msg); }   // real cap: the screen still shows which motor fires, silently
  },
  onStatus(msg) {          // messages from the cap
    this.log.push('< ' + msg); if (this.log.length > 40) this.log.shift();
    const p = msg.split(',');
    if (p[0] === 'B') {
      this.battery = +p[1];
      if (this.kind === 'ble' && this.battery <= 15 && !this.lowTold) { this.lowTold = true; Voice.say('The cap battery is low.'); }
      if (this.battery > 25) this.lowTold = false;
    }
    if (p[0] === 'V') this.motors = +p[2];
    renderTop();
  },
  /* dir: F L R B FL FR ALL. count pulses of ms each. */
  pulse(dir, count = 1, ms = 150) { this.send(`P,${dir},${count},${ms},${S.strength * 20}`); },
  stop() { this.send('X'); },
  connect(kind) {
    this.kind = kind; S.cap = kind; save();
    $('#capstrip').hidden = kind === 'none';
    if (kind !== 'none') { this.send('H'); this.send('S,' + S.strength * 20); this.send('G,' + S.range * 100); }
    renderTop();
  }
};
/* The real cap over Bluetooth Low Energy (Web Bluetooth: Chrome on Android or desktop, Bluefy on iPhone).
   Protocol: docs/BLUETOOTH.md. One step to pair: tap "Look for my cap" and pick "Vibey". After that the app
   reconnects by itself whenever the cap comes back into range. */
const Ble = {
  SVC: '7b1e0001-5a3c-4f0e-9d2b-56494245590a', CMD: '7b1e0002-5a3c-4f0e-9d2b-56494245590a', STA: '7b1e0003-5a3c-4f0e-9d2b-56494245590a',
  ok: !!navigator.bluetooth, dev: null, cmd: null, q: [], busy: false, wanted: false, retry: null, tries: 0, buf: '',
  async pair() {                       // must run from a tap: the browser shows its own device list
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'Vibey' }], optionalServices: [this.SVC] });
    this.adopt(dev); this.wanted = true;
    await this.open();
  },
  adopt(dev) {
    if (this.dev === dev) return;
    this.dev = dev;
    dev.addEventListener('gattserverdisconnected', () => this.lost());
  },
  open() {                             // one connection attempt at a time
    if (!this.opening) this.opening = this._open().finally(() => { this.opening = null; });
    return this.opening;
  },
  async _open() {
    // Android often fails the first connection to a device it has just found, so try three times.
    let gatt = null, err;
    for (let i = 0; i < 3 && !gatt; i++) {
      try {
        gatt = await Promise.race([this.dev.gatt.connect(), sleep(12000).then(() => null)]);
        if (!gatt) throw new Error('the cap did not answer');
      } catch (e) { err = e; await sleep(700); }
    }
    if (!gatt) throw err;
    const svc = await gatt.getPrimaryService(this.SVC);
    this.cmd = await svc.getCharacteristic(this.CMD);
    try {
      const sta = await svc.getCharacteristic(this.STA);
      if (sta !== this.sta) { this.sta = sta; sta.addEventListener('characteristicvaluechanged', e => this.rx(new TextDecoder().decode(e.target.value))); }
      await sta.startNotifications();
    } catch { /* a cap without the status channel still takes commands */ }
    this.tries = 0; this.q = []; this.busy = false;
    const again = Cap.kind !== 'ble' && this.everUp;
    this.everUp = true;
    Cap.connect('ble');
    if (Guide.on || Point.on) Cap.send('N,1');            // came back in the middle of a walk: tell the cap it is guiding
    if (again) { Pulse.ok(); Voice.say('Cap connected again.'); }
  },
  rx(text) {                           // status lines from the cap, newline separated
    this.buf += text;
    const lines = this.buf.split('\n'); this.buf = lines.pop();
    if (this.buf && !text.includes('\n')) { lines.push(this.buf); this.buf = ''; }   // caps that send one line per packet without a newline
    lines.map(l => l.trim()).filter(Boolean).forEach(l => Cap.onStatus(l));
  },
  write(msg) {
    if (!this.cmd) return;
    if (this.q.length > 8) this.q = this.q.filter(m => m[0] !== 'P');   // never queue stale direction pulses
    this.q.push(msg); this.pump();
  },
  async pump() {
    if (this.busy) return; this.busy = true;
    while (this.q.length && this.cmd) {
      const m = this.q.shift();
      try { await this.cmd.writeValue(new TextEncoder().encode(m + '\n')); } catch { break; }
    }
    this.busy = false;
  },
  lost() {
    this.cmd = null;
    if (Cap.kind === 'ble') {
      Cap.kind = 'pretend'; $('#capstrip').hidden = false; Cap.battery = null; renderTop();   // keep S.cap = 'ble' so we come back to it
      Sound.tone(180, 400, { gain: 0.3 });
      Voice.say(Guide.on || Point.on ? 'The cap has disconnected. I will keep speaking the directions.' : 'The cap has disconnected.');
    }
    if (this.wanted) this.again();
  },
  again() {                            // quiet reconnect with growing gaps: 2 s, 4 s, 8 s ... up to 30 s
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      if (!this.wanted || !this.dev || (this.dev.gatt && this.dev.gatt.connected)) return;
      this.open().catch(() => this.again());
    }, Math.min(30000, 2000 * 2 ** this.tries++));
  },
  async resume() {                     // on start-up: find the cap paired earlier, without a tap where the browser allows it
    if (!this.ok || !navigator.bluetooth.getDevices) return false;
    try {
      const dev = (await navigator.bluetooth.getDevices()).find(d => (d.name || '').startsWith('Vibey'));
      if (!dev) return false;
      this.adopt(dev); this.wanted = true; this.everUp = true;
      this.open().catch(() => this.again());
      return true;
    } catch { return false; }          // not allowed here: the Connect screen asks for one tap instead
  },
  forget() { this.wanted = false; clearTimeout(this.retry); try { this.dev && this.dev.gatt.disconnect(); } catch { /* ignore */ } this.cmd = null; }
};

/* The fixed pulse vocabulary. Every action gets one of these plus speech. */
const Pulse = {
  listening: () => Cap.pulse('F', 1, 80),
  ok: () => Cap.pulse('ALL', 2, 80),
  error: () => Cap.pulse('ALL', 3, 60),
  straight: () => Cap.pulse('F', 1, 200),
  left: () => Cap.pulse('L', 2, 200),
  right: () => Cap.pulse('R', 2, 200),
  stopped: () => Cap.pulse('ALL', 1, 400),
  arrived: () => Cap.pulse('ALL', 1, 1500)
};

const Pretend = {
  // five motors across the forehead, left to right
  map: { L: ['L'], FL: ['FL'], F: ['F'], FR: ['FR'], R: ['R'], B: ['L', 'R'], BL: ['L'], BR: ['R'], ALL: ['L', 'FL', 'F', 'FR', 'R'] },
  tone: { L: [150, -1], FL: [190, -0.5], F: [240, 0], FR: [300, 0.5], R: [370, 1] },
  names: { L: 'left', FL: 'front left', F: 'front', FR: 'front right', R: 'right', B: 'back', BL: 'back left', BR: 'back right', ALL: 'all motors' },
  battery: 82, timers: [],
  rx(msg) {
    const p = msg.trim().split(',');
    switch (p[0]) {
      case 'H': Cap.onStatus('V,1,5'); Cap.onStatus('B,' + this.battery); break;
      case 'P': this.pulse(p[1], +p[2] || 1, +p[3] || 150, +p[4] || 60); break;
      case 'X': this.clear(); break;
      default: break;        // S, G, N: nothing to show
    }
  },
  clear() { this.timers.forEach(clearTimeout); this.timers = []; $$('.motors circle').forEach(c => c.classList.remove('on')); },
  light(motors, on) { motors.forEach(m => $$(`.motors [data-m="${m}"]`).forEach(c => c.classList.toggle('on', on))); },
  pulse(dir, count, ms, strength) {
    const motors = this.map[dir]; if (!motors) return;
    this.clear();
    $('#capcap').textContent = $('#guideCap').textContent = `Cap: ${this.names[dir]}${count > 1 ? ' ×' + count : ''}${ms >= 1000 ? ' (long)' : ''}`;
    for (let i = 0; i < count; i++) {
      const at = i * ms * 2;
      this.timers.push(setTimeout(() => this.light(motors, true), at));
      this.timers.push(setTimeout(() => this.light(motors, false), at + Math.max(ms, 350)));   // stay lit long enough to see
      if (Cap.kind === 'pretend' && ms > 100) motors.forEach(m => Sound.tone(this.tone[m][0], ms, { pan: this.tone[m][1], gain: 0.12 + strength / 100 * 0.5 / Math.sqrt(motors.length), at: at / 1000 }));
    }
    if (navigator.vibrate && dir !== 'ALL' && Cap.kind === 'pretend') navigator.vibrate(Array.from({ length: count * 2 - 1 }, () => ms));   // Android only: directions, not confirmations
    // Speak the motor name, but only when the app is not already saying something.
    setTimeout(() => {
      if (!S.capSays || !S.speak || Voice.speaking || screen === 'listening' || Cap.kind !== 'pretend') return;
      if (dir === this.lastSaid && Date.now() - this.lastAt < 15000) return;
      this.lastSaid = dir; this.lastAt = Date.now(); Voice.say(this.names[dir]);
    }, 60);
  }
};
setInterval(() => { if (Cap.kind === 'pretend' && Pretend.battery > 5) { Pretend.battery--; Cap.onStatus('B,' + Pretend.battery); } }, 5 * 60e3);

function renderTop() {
  const c = $('#conn'), b = $('#batt');
  c.textContent = { none: 'No cap', pretend: 'Pretend cap', ble: 'Cap connected' }[Cap.kind];
  c.classList.toggle('on', Cap.kind !== 'none');
  b.textContent = 'Battery ' + (Cap.battery == null || Cap.kind === 'none' ? '--' : Cap.battery + '%');
}

/* ---------- 5. Voice in ----------
   Four guards stop the app hearing itself:
   1. The microphone is off whenever the app is speaking (Ears.want checks Voice.speaking).
   2. Anything that matches what the app just said is thrown away (isEcho).
   3. Only the fixed commands in parse() are accepted. Everything else is ignored.
   4. After one instruction it goes back to sleep and needs "Hey Vibey" or the button again. */
const norm = t => String(t).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function isEcho(t) {
  const now = Date.now(), w = t.split(' ');
  for (const r of Voice.recent) {
    if (now < r.t1) return true;                                   // still speaking
    const age = now - r.t1;
    if (age < 1200 && w.length >= 2 && (' ' + r.text + ' ').includes(' ' + t + ' ')) return true;   // tail of the reply
    if (age < 6000 && w.length >= 4) {
      const said = new Set(r.text.split(' '));
      if (w.filter(x => said.has(x)).length / w.length >= 0.7) return true;
    }
  }
  return false;
}

/* Ways the phone tends to spell "Hey Vibey". Add more here as testing finds them. */
/* "Hey Vibey" as phones tend to hear it. After "hey", any word shaped like vibey counts (vibe, bibi, phoebe, baby ...).
   Settings > "Teach Hey Vibey" adds whatever this phone hears when this person says it. */
const WAKE_BASE = String.raw`\b(?:hey|hay|hi|hate|eh|a|okay|ok)\s+(?:vibey|vibe e|vibie|viby|vibi|vibee|vibes|vibe|vybe|vibey s|bibi|vivi|veebee|v b|vb|wifey|phoebe|fibi|ivy|baby|wavy|bye bye)\b|\bheyvibey\b|\b(?:hey|hay|hi|heavy|hate)\s+(?:[vbfwp]h?[aeiouy]+[bvpf]+[a-z]*|tv|libby|debbie|v)\b|\bheavy\s?(?:b|be|bee|by)\b`;
let WAKE;
function buildWake() {
  const alts = (S.wakeAlts || []).map(a => String(a).replace(/[^a-z0-9 ]/g, '').trim()).filter(a => a.length >= 4);
  WAKE = new RegExp(WAKE_BASE + (alts.length ? '|\\b(?:' + alts.join('|') + ')\\b' : ''));
}
buildWake();

const Ears = {
  SR: window.SpeechRecognition || window.webkitSpeechRecognition || null,
  mode: 'off',            // off | wake (asleep, waiting for Hey Vibey) | command | confirm
  rec: null, running: false, gen: 0, deb: null, tmo: null,
  acc: '', micOK: null, wakeBroken: false, toldBroken: false, held: false, latest: null, inGesture: false, quickFails: 0,
  lastError: '', starts: 0, results: 0,
  langs: ['en-IE', 'en-GB', 'en-US'], li: 0,
  android: /Android/i.test(navigator.userAgent), haltedAt: 0,   // Chrome on Android: one sentence per listen, and it needs a pause between listens
  want() {
    if (!this.SR || Voice.speaking || document.hidden || this.closing) return false;
    if (this.mode === 'command' || this.mode === 'confirm' || this.mode === 'teach') return true;
    return this.mode === 'wake' && S.wake && !this.wakeBroken;
  },
  sync() { if (this.want()) this.start(); else this.halt(); wakeHint(); },
  halt() {
    this.gen++; clearTimeout(this.deb);
    if (this.rec) { try { this.rec.abort(); } catch { /* ignore */ } }
    if (this.rec) this.haltedAt = Date.now();
    this.rec = null; this.running = false;
  },
  start() {
    if (this.running) return;
    if (this.android && Date.now() - this.haltedAt < 450) { clearTimeout(this.wait); this.wait = setTimeout(() => this.sync(), 470); return; }
    const rec = new this.SR(), g = ++this.gen, t0 = Date.now(), gesture = this.inGesture;
    rec.lang = this.langs[this.li]; rec.continuous = !this.android; rec.interimResults = true; rec.maxAlternatives = 3;
    rec.onstart = () => { this.starts++; if (g === this.gen && this.cue && (this.mode === 'command' || this.mode === 'teach')) { this.cue = false; Sound.listenCue(); }   // the tone means: speak now
      if (g === this.gen) { this.micOK = true; if (gesture) this.wakeBroken = false; } };
    rec.onresult = e => {
      if (g !== this.gen) return;
      this.results++; this.fresh = false;
      let head = '';
      if (!this.android) for (let i = 0; i < e.results.length - 1; i++) head += e.results[i][0].transcript + ' ';   // Android repeats earlier words in each result
      const last = e.results[e.results.length - 1];
      if (this.android && this.acc) head = this.acc + ' ';        // sentences already finished during this hold
      const alts = []; for (let k = 0; k < last.length; k++) alts.push(head + last[k].transcript);
      this.latest = alts;
      clearTimeout(this.deb);
      if (this.held) { if (this.android && last.isFinal) this.acc = alts[0]; return; }   // wait for the finger to lift
      if (this.closing) { if (last.isFinal) this.finish(); return; }                      // finger lifted: this is the last of it
      if (last.isFinal) this.process(alts);
      else this.deb = setTimeout(() => this.process(alts), 1000);   // iPhone often never marks a result final
    };
    rec.onerror = e => {
      if (e.error !== 'aborted' && e.error !== 'no-speech') { this.lastError = `${e.error} (${gesture ? 'after a tap' : 'no tap'}, ${this.mode})`; showHeard(''); $('#heard').textContent = 'Mic: ' + this.lastError; }
      if (g !== this.gen) return;
      if (e.error === 'language-not-supported' && this.li < this.langs.length - 1) this.li++;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        if (gesture && this.mode !== 'wake') { this.micOK = false; App.micDenied(); }
        else { this.wakeBroken = true; App.wakeUnavailable(); }   // browser wants a tap for every listen
      }
    };
    rec.onend = () => {
      if (g !== this.gen) return;
      this.running = false; this.rec = null;
      if (this.closing) return this.finish();                 // finger lifted: the microphone stays off
      this.quickFails = Date.now() - t0 < 1000 ? this.quickFails + 1 : 0;
      if (this.quickFails > 5) { this.wakeBroken = true; App.wakeUnavailable(); }
      setTimeout(() => this.sync(), this.quickFails ? 800 : 250);
    };
    try { rec.start(); this.rec = rec; this.running = true; this.fresh = true; }
    catch (e) { this.lastError = 'start failed: ' + (e && e.message || e); setTimeout(() => this.sync(), 400); }
  },
  process(alts) {
    this.closing = false; this.halt(); this.latest = null; this.acc = '';
    if (Voice.speaking) return;                                   // guard 1 again
    const clean = alts.map(norm).filter(t => t && !isEcho(t));    // guard 2
    showHeard(alts[0] + (clean.length ? '' : ' (ignored, my own voice)'));
    if (clean.length) App.onHeard(clean);
    this.sync();
  },
  /* Open the microphone for one instruction. */
  listen(mode, seconds) {
    // If the microphone is already open waiting for "Hey Vibey" and has heard nothing yet, keep that session.
    // Restarting it costs about a second on Android, and the first words of the command were being lost.
    const reuse = mode === 'command' && this.mode === 'wake' && this.running && this.rec && this.fresh;
    this.mode = mode; clearTimeout(this.tmo); this.acc = ''; this.latest = null; this.closing = false;
    if (seconds) this.tmo = setTimeout(() => App.onSilence(mode), seconds * 1000);
    if (reuse) { this.cue = false; if (mode === 'command') Sound.listenCue(); return; }
    this.cue = mode === 'command' || mode === 'teach';
    this.halt(); this.sync();
  },
  sleep() { this.mode = 'wake'; this.held = false; this.closing = false; clearTimeout(this.tmo); this.halt(); this.sync(); },
  /* Finger lifted after hold-to-talk. The microphone is told to stop and is not opened again.
     Whatever it heard is acted on as soon as it hands over its last words, or after a short wait. */
  release() {
    this.held = false; this.closing = true;
    clearTimeout(this.deb); clearTimeout(this.tmo); clearTimeout(this.wait);
    if (this.rec && this.running) {
      try { this.rec.stop(); } catch { /* ignore */ }
      this.tmo = setTimeout(() => this.finish(), this.android ? 1800 : 1000);
    } else this.finish();
  },
  finish() {
    if (!this.closing) return;
    this.closing = false; clearTimeout(this.tmo);
    const a = this.latest || (this.acc ? [this.acc] : null);
    if (a) this.process(a); else { this.halt(); App.onSilence('command'); }
  }
};

/* ---------- 6. The fixed commands (guard 3) ---------- */
/* Small words people add when they talk to it ("can you", "please", "for me").
   They are taken off before the sentence is matched, so natural wording works. */
function tidy(t) {
  t = String(t).replace(WAKE, ' ').replace(/\b(please|vibey|thanks|thank you|cheers|um|uh|erm)\b/g, ' ').replace(/\s+/g, ' ').trim();
  let prev;
  do {
    prev = t;
    t = t.replace(/^(and|then|so|ok|okay|now|hey|hi|well|just|also) (?=\S)/, '')
      .replace(/^(can|could|would|will) (you|we|i) (just )?/, '')
      .replace(/^(i|we) (want|need|would like|wanna|wish) (you )?to /, '')
      .replace(/^(id|i d|wed) like (you )?to /, '')
      .replace(/^(lets|let us|let s) /, '')
      .replace(/ (for me|right now|now|a bit|a little|a little bit|slightly|if you can)$/, '')
      .trim();
  } while (t !== prev);
  return t;
}
const UP = /\b(up|increase|raise|higher|more|boost|louder|stronger|max|maximum)\b/;
const DOWN = /\b(down|decrease|lower|reduce|less|drop|quieter|weaker|min|minimum)\b/;
const OPEN = '(?:open|open up|show|show me|go to|go into|take me to|bring me to|bring up|see|view|switch to|go back to|back to)';
const RX = {
  settings: new RegExp(`^(?:${OPEN} )?(?:the |my )?settings(?: page| screen| menu)?$`),
  buttons: new RegExp(`^(?:${OPEN} )?(?:the |my )?buttons?(?: page| screen| menu)?$`),
  map: new RegExp(`^(?:${OPEN} )?(?:the |my )?map(?: page| screen)?$`),
  homescreen: new RegExp(`^(?:go )?back$|^(?:${OPEN} )?(?:the )?(?:home|main|start|first|talk) (?:screen|page|menu)$|^(?:return|go back)$|^(?:return|go back) to (?:the )?(?:start|beginning)$|^(?:close|exit|leave|quit)(?: (?:the |this )?(?:settings|map|buttons|screen|page))?$`)
};
function cleanPlace(p) {
  return p.replace(/^(the|a|an|my|some|any) /, '').replace(/^(nearest|closest|nearby|local) /, '')
    .replace(/ (near me|nearby|near here|around here|close by|closest to me|from here)$/, '').trim();
}
function parse(raw) {
  const t = tidy(raw);
  if (!t) return null;
  let m;
  // Screens first, so that "go to settings" is not taken for a place.
  if (RX.settings.test(t)) return { c: 'settings' };
  if (RX.buttons.test(t)) return { c: 'buttons' };
  if (RX.map.test(t)) return { c: 'where' };
  if (RX.homescreen.test(t)) return { c: 'homescreen' };
  // Listening for "Hey Vibey" on or off. ("hey vibey" itself has already been taken out of the sentence.)
  const WK = '(?: (?:the |my )?(?:wake word|voice activation|voice control|listening|microphone|mic))?';
  if (new RegExp(`^(?:turn|switch) on${WK}$|^(?:turn|switch)${WK} on$|^(?:enable|activate)${WK}$|^(?:start|keep|resume) listening(?: for me| to me| for)?$|^listen for$|^listen (?:to|for) me$`).test(t)) return { c: 'wakeon' };
  if (new RegExp(`^(?:turn|switch) off${WK}$|^(?:turn|switch)${WK} off$|^(?:disable|deactivate)${WK}$|^(?:stop|dont|do not|quit) listen(?:ing)?(?: for me| to me| for)?$|^go to sleep$`).test(t)) return { c: 'wakeoff' };
  if (/\b(button|buttons|click|tap|press|key) (sound|sounds|noise|noises|tone)\b/.test(t)) {
    if (/\b(off|no|none|stop|remove|mute|silent)\b/.test(t)) return { c: 'click', name: 'off' };
    const k = Object.keys(Sound.clickNames).find(k => k !== 'off' && new RegExp('\\b(' + k + '|' + norm(Sound.clickNames[k]) + ')\\b').test(t));
    return { c: 'click', name: k || '' };
  }
  if (/^(stop|cancel|halt|end|abort|finish)\b/.test(t)) return { c: 'stop' };
  if (/^(take|bring|guide|get|walk|lead|direct|navigate) me (back )?(to )?(my )?(home|house)$|^(go|navigate|walk|head|get|directions|route) (back )?(to )?(my )?(home|house)$/.test(t)) return { c: 'home' };
  if (/^(yes |yeah |ok |okay )?(take|guide|bring|walk|lead|navigate) me (there|to it)$|^(go|walk|head|navigate) there$|^(start|begin) (the |a )?(route|navigation|walking|guiding)( there)?$/.test(t)) return { c: 'there' };
  if ((m = t.match(/^(?:take|bring|guide|get|walk|lead|direct|navigate|show) me (?:to|towards|the way to) (.+)$/) ||
           t.match(/^(?:go|navigate|directions|walk|head|get|route|travel|start navigation|start a route|start route|start navigating) (?:to|towards) (.+)$/) ||
           t.match(/^how (?:do|can|would) (?:i|we) (?:get|go|walk) to (.+)$/) ||
           t.match(/^(?:whats|what is) the (?:way|route) to (.+)$/))) {
    const place = cleanPlace(m[1]);
    if (place === 'home' || place === 'house') return { c: 'home' };
    if (place) return { c: 'go', place };
  }
  if (/^where am i$|^where are we$|^(tell me )?where i am$|^(whats|what is|tell me|say) (my|our|the) (location|position|address)$|^what (street|road) (am i|are we) on$|^(my )?location$/.test(t)) return { c: 'where' };
  if (/^(whats|what is) (the )?next( turn| step| direction)?$|^what next$|^next (turn|step|direction)$|^which way( (do|should) i go)?$|^where (do|should) i go( next)?$|^what (do|should) i do( next)?$/.test(t)) return { c: 'whatnext' };
  if (/^how (far|long|much further|much longer|many metres)\b|^distance$|^are we (nearly|almost) there$|^(whats|what is) the distance\b/.test(t)) return { c: 'howfar' };
  if ((m = t.match(/^(?:where is|wheres|where s|where are|which way is|which way to|which direction is|what direction is|point (?:me )?(?:to|at|towards)|find(?: me)?|look for|search for|locate|is there|are there) (.+)$/))) {
    const place = cleanPlace(m[1]);
    if (place) return { c: 'point', place };
  }
  if ((m = t.match(/^(?:save|remember|store|keep) (?:this|the|my|here)(?: (?:place|location|spot|position))?(?: as (?:my )?(.+))?$/))) return { c: 'save', name: m[1] || '' };
  if (/^(connect|reconnect|pair)( (to|with))?( (the|my))?( (cap|hat|bluetooth))?$/.test(t)) return { c: 'connect' };
  if (/^(repeat|repeat that|repeat it|say that again|say it again|say again|again|what did you say|what was that|pardon|come again|one more time)$/.test(t)) return { c: 'repeat' };
  if (/^(help|help me|what can i say|what do i say|what can you do|commands|list commands|what are the commands|instructions)$/.test(t)) return { c: 'help' };
  // Settings by voice. These match on key words, so "increase the volume of your voice" and "turn it up" both work.
  const loud = /\b(volume|loud|louder|quiet|quieter|speed|fast|faster|slow|slower|up|down)\b/.test(t);
  if (/\bvoice\b/.test(t) && !loud && /\b(change|switch|swap|use|set|try|pick|choose|want|give|next|another|different|other|new|female|male|woman|womans|man|mans|lady|girl|guy)\b/.test(t)) {
    const name = t.replace(/\b(change|switch|swap|use|set|try|pick|choose|want|give|me|i|to|the|your|a|an|voice|different|another|other|new|next|one|s)\b/g, ' ').replace(/\s+/g, ' ').trim();
    return { c: 'voice', name: name.replace(/^(woman|womans|lady|girl)$/, 'female').replace(/^(man|mans|guy)$/, 'male') };
  }
  if (/\btoo (slow|slowly)\b/.test(t)) return { c: 'faster' };
  if (/\btoo (fast|quick|quickly)\b/.test(t)) return { c: 'slower' };
  if (/\b(faster|quicker|quickly|speed up|speed it up)\b/.test(t)) return { c: 'faster' };
  if (/\b(slower|slowly|slow down|slow it down)\b/.test(t)) return { c: 'slower' };
  if (/\bspeed\b/.test(t)) { if (UP.test(t)) return { c: 'faster' }; if (DOWN.test(t)) return { c: 'slower' }; }
  const vib = /\b(vibration|vibrations|vibrate|vibrating|buzz|buzzing|buzzes|pulse|pulses|motor|motors|strength|intensity|cap|hat)\b/.test(t);
  if (/\b(cant|cannot|can not|can t) feel\b/.test(t)) return { c: 'stronger' };
  if (/^(stronger|harder)$/.test(t)) return { c: 'stronger' };
  if (/^(weaker|gentler|lighter)$/.test(t)) return { c: 'weaker' };
  if (vib) {
    if (/\btoo (strong|much|hard|rough)\b/.test(t)) return { c: 'weaker' };
    if (/\btoo (weak|soft|gentle|light|little)\b/.test(t)) return { c: 'stronger' };
    if (/\b(stronger|harder)\b/.test(t) || UP.test(t)) return { c: 'stronger' };
    if (/\b(weaker|gentler|softer|lighter)\b/.test(t) || DOWN.test(t)) return { c: 'weaker' };
  }
  if (/\btoo (quiet|low|soft)\b|\b(cant|cannot|can not|can t) hear\b/.test(t)) return { c: 'louder' };
  if (/\btoo loud\b/.test(t)) return { c: 'quieter' };
  if (/\b(louder|speak up)\b/.test(t)) return { c: 'louder' };
  if (/\b(quieter|quiet|softer|quietly)\b/.test(t)) return { c: 'quieter' };
  if (/\b(turn|volume|voice|sound|audio)\b/.test(t)) { if (UP.test(t)) return { c: 'louder' }; if (DOWN.test(t)) return { c: 'quieter' }; }
  return null;
}
/* Answers to "Shall I start?". Loose on purpose: "yes start route" and "ok go ahead" both mean yes.
   Anything with a no-word in it cancels, so a muddled answer never starts a walk. */
const NEXT = /\b(next|another|other|different|else)\b/;
const NO = /\b(no|nope|nah|not|dont|do not|cancel|stop|wrong|never mind|nevermind|forget it|wait|back)\b/;
const YES = /\b(yes|yeah|yep|yup|yea|aye|ok|okay|sure|correct|right|go|start|begin|do it|go ahead|thats it|thats the one|that one|take me|guide me|navigate|proceed|continue|sounds good|perfect|grand)\b/;
function confirmAnswer(clean) {
  const ts = clean.map(tidy).map(t => t.replace(/\b(bus|tram|luas|coach|taxi) stops?\b/g, 'place')).filter(t => t && t.split(' ').length <= 8);   // "bus stop" is not "stop"
  if (ts.some(t => NEXT.test(t))) return 'next';
  if (ts.some(t => NO.test(t))) return 'no';
  if (ts.some(t => YES.test(t))) return 'yes';
  return '';
}
const title = s => s.replace(/\b[a-z]/g, c => c.toUpperCase());

/* ---------- 7. Position, compass and maps ---------- */
const R = 6371000, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
function metres(a, b) {            // distance between [lat, lon] pairs
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {           // compass bearing from a to b, 0 = north
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
const sayDist = m => m < 95 ? `${Math.max(5, Math.round(m / 5) * 5)} metres` : m < 950 ? `${Math.round(m / 10) * 10} metres` : `${(m / 1000).toFixed(1)} kilometres`;
const sayMins = s => { const n = Math.max(1, Math.round(s / 60)); return `${n} minute${n === 1 ? '' : 's'}`; };

const Geo = {
  pos: null, at: 0, watching: false, sim: false,
  compassDeg: null, compassAcc: null, beta: null,
  err: '',
  watch() {
    if (this.watching || !navigator.geolocation) return;
    this.watching = true;
    navigator.geolocation.watchPosition(p => { if (!this.sim) { this.pos = p.coords; this.at = Date.now(); this.err = ''; } },
      e => { this.err = ['', 'blocked', 'no position available', 'timed out'][e.code] || 'error'; if (e.code === 1) this.watching = false; },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  },
  /* The current position. Uses the running GPS watch if it has a fix from the last minute.
     Otherwise asks once precisely, and if that times out (common indoors) once more coarsely. */
  now() {
    const ask = (precise, ms) => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(
      p => { this.pos = p.coords; this.at = Date.now(); this.err = ''; ok(p.coords); }, no,
      { enableHighAccuracy: precise, timeout: ms, maximumAge: precise ? 5000 : 60000 }));
    if (this.pos && Date.now() - this.at < 60000) return Promise.resolve(this.pos);
    if (!navigator.geolocation) return Promise.reject({ code: 2 });
    this.watch();
    return ask(true, 12000).catch(e => e.code === 1 ? Promise.reject(e) : ask(false, 15000))
      .catch(e => { this.err = ['', 'blocked', 'no position available', 'timed out'][e.code] || 'error'; throw e; });
  },
  why(e) {                         // a spoken reason for a failed position
    if (e && e.code === 1) return ANDROID ? 'Location is blocked. In the phone Settings, open Apps, Chrome, Permissions, Location, and choose Allow. Then reopen Vibey.'
      : 'Location is blocked for this page. In iPhone Settings, open Apps, Safari, Location, and choose Allow. Then reload Vibey.';
    return 'I am still waiting for a GPS position. Go outside or stand by a window, then ask again.';
  },
  compass() {
    if (this.listening) return; this.listening = true;
    // Smooth the needle a little: phone compasses jitter by several degrees even when held still.
    const set = d => {
      if (this.compassDeg == null || Date.now() - (this.compassAt || 0) > 3000) this.compassDeg = d;
      else this.compassDeg = (this.compassDeg + ((((d - this.compassDeg) % 360) + 540) % 360 - 180) * 0.35 + 360) % 360;
      this.compassAt = Date.now();
    };
    window.addEventListener('deviceorientation', e => {
      this.beta = e.beta;
      if (e.webkitCompassHeading != null) { set(e.webkitCompassHeading); this.compassAcc = e.webkitCompassAccuracy; }   // iPhone
      else if (e.absolute && e.alpha != null) set(this.fromAngles(e.alpha, e.beta, e.gamma));
    });
    window.addEventListener('deviceorientationabsolute', e => { if (e.alpha != null && this.compassAcc == null) { this.beta = e.beta; set(this.fromAngles(e.alpha, e.beta, e.gamma)); } });
  },
  /* Android gives three raw angles. Lying flat, the top of the phone is the pointer. Held up in the hand
     (tilted more than about 35 degrees) the back of the phone is the pointer, which is the way the person
     faces when they hold the screen towards themselves. The second formula is the W3C one. */
  fromAngles(alpha, beta, gamma) {
    if (beta == null || Math.abs(beta) < 35) return (360 - alpha) % 360;
    const x = rad(beta), y = rad(gamma || 0), z = rad(alpha);
    const vx = -Math.cos(z) * Math.sin(y) - Math.sin(z) * Math.sin(x) * Math.cos(y);
    const vy = -Math.sin(z) * Math.sin(y) + Math.cos(z) * Math.sin(x) * Math.cos(y);
    return (deg(Math.atan2(vx, vy)) + 360) % 360;
  },
  /* Which way is the person facing? Returns null when we do not trust any source,
     and then the app gives no left or right pulses at all.
     Walking: the direction of travel from GPS (works with the phone in a pocket).
     Standing: the compass, only if it reports itself accurate and the phone is held
     roughly flat with its top pointing ahead. */
  heading() {
    const c = this.pos;
    if (c && c.speed != null && c.speed >= 0.7 && c.heading != null && !isNaN(c.heading)) return { deg: c.heading, src: 'walking' };
    const accOK = this.compassAcc == null || (this.compassAcc >= 0 && this.compassAcc <= 40);
    const flat = this.beta == null || (this.beta > -30 && this.beta < 110);   // any normal way of holding it; not face down or upside down
    if (this.compassDeg != null && accOK && flat) return { deg: this.compassDeg, src: 'compass' };
    return null;
  }
};

async function getJSON(url, opts = {}, ms = 14000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { ...opts, signal: ac.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
/* Overpass answers questions about map tags. The free servers are often busy, so try three in turn. */
async function overpass(q) {
  let err;
  for (const host of ['overpass.openstreetmap.fr', 'overpass-api.de', 'overpass.private.coffee']) {
    try {
      const j = await getJSON(`https://${host}/api/interpreter`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) }, 9000);
      if (j && Array.isArray(j.elements)) return j;
      throw new Error('bad answer');
    } catch (e) { err = e; }
  }
  throw err;
}

/* All map data is OpenStreetMap. Search: Overpass (kinds of place) and Photon (names).
   Routes: Valhalla walking routes, with OSRM walking as a spare. */
const Maps = {
  kinds: {
    supermarket: 'shop=supermarket', shop: 'shop~"^(convenience|supermarket)$"', 'corner shop': 'shop=convenience', shops: 'shop~"^(convenience|supermarket)$"',
    pharmacy: 'amenity=pharmacy', chemist: 'amenity=pharmacy', cafe: 'amenity=cafe', 'coffee shop': 'amenity=cafe', coffee: 'amenity=cafe',
    pub: 'amenity=pub', restaurant: 'amenity=restaurant', bank: 'amenity=bank', atm: 'amenity=atm', 'cash machine': 'amenity=atm',
    'post office': 'amenity=post_office', 'bus stop': 'highway=bus_stop', 'train station': 'railway~"^(station|halt)$"', station: 'railway~"^(station|halt)$"',
    'tram stop': 'railway=tram_stop', 'luas stop': 'railway=tram_stop', luas: 'railway=tram_stop', hospital: 'amenity=hospital', doctor: 'amenity~"^(doctors|clinic)$"', doctors: 'amenity~"^(doctors|clinic)$"',
    library: 'amenity=library', park: 'leisure=park', toilet: 'amenity=toilets', toilets: 'amenity=toilets', church: 'amenity=place_of_worship',
    bakery: 'shop=bakery', butcher: 'shop=butcher', gym: 'leisure=fitness_centre', hotel: 'tourism=hotel', dentist: 'amenity=dentist', 'taxi rank': 'amenity=taxi'
  },
  /* Nearest matches first. Each: {name, street, lat, lon, d}. */
  async find(q, c) {
    const here = [c.latitude, c.longitude], kind = this.kinds[q];
    let out = [];
    if (kind) {
      for (const radius of [1500, 5000]) {
        let j;
        try { j = await overpass(`[out:json][timeout:15];nwr(around:${radius},${here[0]},${here[1]})[${kind}];out center tags 40;`); } catch { break; }
        out = (j.elements || []).map(e => ({
          name: ((e.tags && e.tags.name) || title(q)) + (e.tags && e.tags.ref && /stop/.test(q) ? ', stop ' + e.tags.ref : ''), street: e.tags && e.tags['addr:street'],
          lat: e.lat != null ? e.lat : e.center && e.center.lat, lon: e.lon != null ? e.lon : e.center && e.center.lon
        }));
        if (out.length) break;
      }
    }
    if (kind && !out.length) { // spare for kinds of place when Overpass is busy: Nominatim, inside a box about 3 km each way
      const dLat = 3000 / 110540, dLon = 3000 / (111320 * Math.cos(rad(here[0])));
      try {
        const j = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&viewbox=${here[1] - dLon},${here[0] + dLat},${here[1] + dLon},${here[0] - dLat}&bounded=1&limit=20&addressdetails=1`, { headers: { 'Accept-Language': 'en' } });
        out = j.map(e => ({ name: e.name || title(q), street: e.address && e.address.road, lat: +e.lat, lon: +e.lon }));
      } catch { /* fall through to the name search */ }
    }
    for (const name of kind ? [q] : [q, q.replace(/ (shop|store|supermarket|pub|cafe|restaurant)$/, '')]) {         // names and addresses
      if (out.length) break;
      const j = await getJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(name)}&lat=${here[0]}&lon=${here[1]}&limit=10&lang=en&zoom=15&location_bias_scale=0.05`);
      out = (j.features || []).map(f => ({
        name: f.properties.name || [f.properties.housenumber, f.properties.street].filter(Boolean).join(' ') || title(q),
        street: f.properties.name ? f.properties.street : f.properties.city, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0]
      })).filter(p => metres(here, [p.lat, p.lon]) <= 8000);
    }
    out = out.filter(p => p.lat != null && p.lon != null);
    out.forEach(p => { p.d = metres(here, [p.lat, p.lon]); });
    return out.filter(p => p.d <= 8000).sort((a, b) => a.d - b.d).slice(0, 5);
  },
  decode(str, prec = 1e6) {        // Valhalla's packed route shape
    const pts = []; let i = 0, lat = 0, lon = 0;
    const next = () => { let r = 0, s = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
    while (i < str.length) { lat += next(); lon += next(); pts.push([lat / prec, lon / prec]); }
    return pts;
  },
  build(pts, mans, secs) {
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + metres(pts[i - 1], pts[i]));
    return { pts, cum, total: cum[cum.length - 1], secs, mans: mans.map(m => ({ s: cum[Math.min(m.i, cum.length - 1)], text: m.text })).filter(m => m.s > 5) };
  },
  /* Walking route between two [lat, lon] points. Throws {ferry:true} if the only way uses a boat. */
  async route(a, b) {
    try {
      const req = { locations: [{ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }], costing: 'pedestrian', costing_options: { pedestrian: { use_ferry: 0 } }, units: 'kilometers', language: 'en-GB' };
      const j = await getJSON('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(req)));
      const leg = j.trip.legs[0];
      if (leg.maneuvers.some(m => m.type === 28 || m.type === 29)) throw { ferry: true };
      const mans = leg.maneuvers.filter(m => m.type > 8 && m.type !== 22).map(m => ({ i: m.begin_shape_index, text: m.instruction }));   // skip start, arrive and plain "continue"
      return this.build(this.decode(leg.shape), mans, j.trip.summary.time);
    } catch (e) {
      if (e && e.ferry) throw e;
      const j = await getJSON(`https://routing.openstreetmap.de/routed-foot/route/v1/foot/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson&steps=true`);
      const r = j.routes[0], pts = r.geometry.coordinates.map(p => [p[1], p[0]]);
      let i = 0; const mans = [];
      for (const s of r.legs[0].steps) {
        if (s.mode === 'ferry') throw { ferry: true };
        const mv = s.maneuver;
        if (mv.type !== 'depart' && mv.type !== 'arrive' && mv.modifier && mv.modifier !== 'straight')
          mans.push({ i, text: `${mv.modifier === 'uturn' ? 'Turn around' : (mv.modifier.startsWith('slight') ? 'Bear ' : 'Turn ') + mv.modifier.replace(/slight |sharp /, '')}${s.name ? ' onto ' + s.name : ''}.` });
        i += s.geometry.coordinates.length - 1;
      }
      return this.build(pts, mans, r.duration);
    }
  },
  /* Look along the route for places a wrong step would be dangerous.
     refuse: the app will not guide this route. warn: spoken before the person says yes. */
  async hazards(route) {
    const step = Math.max(1, Math.ceil(route.pts.length / 70));
    const line = route.pts.filter((p, i) => i % step === 0 || i === route.pts.length - 1).map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(',');
    let j;
    try {
      j = await overpass(`[out:json][timeout:15];(
        way(around:6,${line})[man_made~"^(pier|breakwater|groyne)$"];
        way(around:6,${line})[leisure~"^(slipway|marina)$"];
        nwr(around:15,${line})[natural~"^(water|coastline|cliff|bay)$"];
        way(around:15,${line})[waterway~"^(river|canal|dock|stream)$"];
        way(around:15,${line})[man_made=quay];
        node(around:12,${line})[railway~"^(level_crossing|crossing|tram_level_crossing|tram_crossing)$"];
        way(around:8,${line})[railway=tram];
      );out tags 60;`);
    } catch {
      // No answer from the map: by default the app refuses, because it cannot rule out a pier.
      if (S.unchecked) return { checked: false, warn: ['I could not check this route for water or railways, so take extra care'] };
      return { checked: false, refuse: 'I could not check the route for water just now. Try again in a minute.', warn: [] };
    }
    const tags = (j.elements || []).map(e => e.tags || {});
    const has = f => tags.some(f);
    if (has(t => /^(pier|breakwater|groyne)$/.test(t.man_made) || /^(slipway|marina)$/.test(t.leisure)))
      return { checked: true, refuse: 'The route goes onto or beside a pier or slipway, with open water.', warn: [] };
    const warn = [];
    if (has(t => t.natural || t.waterway || t.man_made === 'quay')) warn.push('this route passes close to water');
    if (has(t => t.railway)) warn.push('this route crosses or follows a railway or tram line');
    return { checked: true, warn };
  }
};

/* The picture map. A visual extra for sighted helpers; everything it shows is also spoken. */
const MapView = {
  maps: {},
  get(id) {
    if (!window.L) return null;
    if (!this.maps[id]) {
      const m = L.map(id, { zoomControl: false, dragging: id === 'mapBig', touchZoom: id === 'mapBig', keyboard: false });
      m.setView([53.3498, -6.2603], 15);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(m);
      this.maps[id] = {
        m, line: null,
        acc: L.circle([0, 0], { radius: 1, color: '#1a63d8', weight: 1, fillOpacity: 0.15 }).addTo(m),
        me: L.circleMarker([0, 0], { radius: 10, color: '#fff', weight: 4, fillColor: '#1a63d8', fillOpacity: 1 }).addTo(m),
        end: null
      };
    }
    return this.maps[id];
  },
  here(id, c, zoom) {              // put the blue dot on the person
    const v = this.get(id); if (!v || !c) return;
    const p = [c.latitude, c.longitude];
    v.me.setLatLng(p); v.acc.setLatLng(p).setRadius(c.accuracy || 5);
    v.m.invalidateSize(); v.m.setView(p, zoom || v.m.getZoom() || 17, { animate: false });
  },
  fit(id) { const v = this.get(id); if (v && v.line) { v.m.invalidateSize(); v.m.fitBounds(v.line.getBounds(), { padding: [24, 24], animate: false }); } },
  route(id, pts, dashed) {         // draw the route (or, dashed, a straight pointing line) and its end point
    const v = this.get(id); if (!v) return;
    if (v.line) v.line.remove(); if (v.end) v.end.remove();
    v.line = L.polyline(pts, { color: '#1a63d8', weight: dashed ? 4 : 7, opacity: 0.9, dashArray: dashed ? '4 12' : null }).addTo(v.m);
    v.end = L.circleMarker(pts[pts.length - 1], { radius: 9, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(v.m);
    v.me.bringToFront();
  }
};
setInterval(() => { if (screen === 'map' && Geo.pos) MapView.here('mapBig', Geo.pos); }, 2000);

/* ---------- 7b. Actions ---------- */
const App = {
  pending: null, cands: [], ci: 0, job: 0,
  /* A cleaned-up phrase arrived from the microphone. */
  onHeard(clean) {
    const mode = Ears.mode;
    if (mode === 'wake') {
      const hit = clean.find(t => WAKE.test(t));
      if (!hit) return;                                 // not for us: stay asleep, say nothing
      const cmd = clean.map(parse).find(Boolean);       // "Hey Vibey, take me home" in one breath
      const rest = hit.replace(WAKE, ' ').trim();
      if (cmd) { Pulse.listening(); this.run(cmd); }
      else if (rest.split(' ').length >= 3) { Pulse.listening(); this.askAI(rest); }   // "Hey Vibey, I need to get some milk"
      else this.startListening(false);
    } else if (mode === 'command') {
      const cmd = clean.map(parse).find(Boolean);
      this.endListening();
      if (cmd) this.run(cmd);
      else this.askAI(clean[0]);
    } else if (mode === 'teach') { this.taught(clean);
    } else if (mode === 'confirm') {
      const a = confirmAnswer(clean);
      if (a === 'yes') this.answer(true);
      else if (a === 'no') this.answer(false);
      else if (a === 'next') this.nextPlace();
      else if (this.confirmAsks++ < 2) {                // heard something else: say what to say, then listen again
        const job = this.job; clearTimeout(Ears.tmo);
        Voice.say('Say yes to start, or no to cancel.').then(() => { if (screen === 'confirm' && job === this.job) Ears.listen('confirm', 15); });
      }
    }
  },
  /* A sentence that matched none of the fixed commands goes to the AI (OpenRouter, through the relay).
     The AI may only choose one of the app's existing actions or give one short answer. It cannot
     start a conversation: after its reply the app goes back to sleep like any other instruction.
     Routes, safety checks and every safety message stay in the fixed code above, never in the AI. */
  async askAI(text) {
    const sorry = () => { Pulse.error(); return Voice.say('Sorry, I did not understand.'); };
    if (!S.ai || !relay() || text.split(' ').length < 2) return sorry();
    setStatus('Thinking…'); Pulse.ok();
    let o;
    try { o = await getJSON(relay() + '/ask?t=' + encodeURIComponent(text), {}, 9000); } catch { return sorry(); }
    const ok = ['go', 'point', 'home', 'where', 'stop', 'save', 'louder', 'quieter', 'faster', 'slower', 'stronger', 'weaker', 'settings', 'buttons', 'homescreen', 'voice', 'wakeon', 'wakeoff', 'connect', 'repeat', 'howfar', 'whatnext', 'help'];
    if (ok.includes(o.action)) {
      if ((o.action === 'go' || o.action === 'point') && !norm(o.place)) return sorry();
      return this.run({ c: o.action, place: norm(o.place || ''), name: o.action === 'voice' ? norm(o.place || '').replace(/\b(voice|different|another|next|other|new)\b/g, '').trim() : norm(o.place || '') });
    }
    const say = String(o.say || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    // Belt and braces: the AI is told never to judge safety, and anything that sounds like it is thrown away here.
    if (!say || /\bsafe\b|\bcross (now|the)\b|\bturn (left|right)\b|\bmetres\b/i.test(say)) return sorry();
    return Voice.say(say);
  },
  onSilence(mode) {
    if (mode === 'command') {
      $('#heard').textContent = `Mic check: started ${Ears.starts}, heard ${Ears.results}${Ears.lastError ? ', ' + Ears.lastError : ''}`;
      this.endListening(); Pulse.error(); Voice.say('I did not hear anything.');
    }
    if (mode === 'confirm' && screen === 'confirm') this.answer(false, 'No answer, so I cancelled.');
    if (mode === 'teach') { Ears.sleep(); Voice.say('I did not hear anything.'); }
  },
  startListening(held) {
    Voice.stop(); Voice.speaking = false;
    this.cued = false;
    if (held && screen === 'home') {
      // Holding: the button stays under the finger and only changes colour. Nothing moves, so the lift is always seen.
      this.back = 'home'; this.holdLook(true); setStatus('Listening. Lift your finger when you have finished.');
    } else {
      if (screen !== 'listening') this.back = screen === 'confirm' ? 'home' : screen;
      this.holdLook(false); show('listening'); setStatus('Listening.');
    }
    Pulse.listening();
    Ears.held = held;
    Ears.listen('command', held ? 0 : 7);
    if (!Ears.SR) { this.endListening(); Voice.say('Voice control does not work in this browser. Use the Buttons screen.'); }
  },
  holdLook(on) {
    app.classList.toggle('holdtalk', on);
    $('#talkBtn').innerHTML = on ? 'Listening' : 'Hold<br>to talk';
  },
  lifted() {               // the finger has left the button: show and sound that listening is over, at once
    this.holdLook(false); setStatus('Working on it.');
    Sound.doneCue(); this.cued = true;
  },
  endListening() {
    if (!this.cued) Sound.doneCue();
    this.cued = false; this.holdLook(false);
    if (screen === 'listening') show(this.back && this.back !== 'listening' ? this.back : 'home');
    Ears.sleep();                                        // guard 4: back to sleep
  },
  micDenied() {
    if (Ears.held) { this.retryOnRelease = true; return; }      // iPhone may refuse the mic on touch-down: try again when the finger lifts
    if (screen === 'listening') this.endListening();
    Voice.say('The microphone is blocked. Allow it in Safari settings, or use the Buttons screen.');
  },
  wakeUnavailable() {
    if (this.toldWake) return; this.toldWake = true;
    setStatus('Hey Vibey is not available in this browser. Hold the button to talk.');
  },

  run(cmd) {
    switch (cmd.c) {
      case 'go': return this.go(cmd.place);
      case 'home': return this.go('home');
      case 'point': return this.point(cmd.place);
      case 'there': return this.cands.length && Point.t ? (Point.end(), this.offer()) : this.fail('Ask me where a place is first.');
      case 'where': return this.where();
      case 'stop': return this.stop();
      case 'save': return this.savePlace(cmd.name);
      case 'louder': case 'quieter': return this.loudness(cmd.c === 'louder' ? 1 : -1);
      case 'faster': case 'slower': return this.step('speed', cmd.c === 'faster' ? 1 : -1);
      case 'stronger': case 'weaker': return this.step('strength', cmd.c === 'stronger' ? 1 : -1);
      case 'settings': case 'buttons': {
        if (Guide.on || Point.on) return Voice.say('I am guiding you. Say stop first.');
        show(cmd.c === 'settings' ? 'settings' : 'pad'); return Voice.say(cmd.c === 'settings' ? 'Settings.' : 'Buttons.');
      }
      case 'homescreen': {
        if (Guide.on || Point.on) return Voice.say('I am guiding you. Say stop first.');
        if (screen === 'confirm') return this.answer(false);
        show('home'); return Voice.say('Home.');
      }
      case 'voice': return this.voice(cmd.name);
      case 'click': return this.clickSound(cmd.name);
      case 'wakeon': case 'wakeoff': {
        S.wake = cmd.c === 'wakeon'; save(); Pulse.ok(); if (S.wake) { Ears.wakeBroken = false; Ears.quickFails = 0; }
        if (screen === 'settings') Settings.render();
        return Voice.say(S.wake ? 'Listen for Hey Vibey, on.' : 'Listen for Hey Vibey, off. Hold the button to talk.');
      }
      case 'connect': return this.connect();
      case 'repeat': return Voice.say(Voice.last || 'Nothing to repeat.');
      case 'howfar': return Guide.on ? Voice.say(Guide.howFar()) : Voice.say('I am not guiding you anywhere.');
      case 'whatnext': return Guide.on ? Voice.say(Guide.whatNext()) : Voice.say('I am not guiding you anywhere.');
      case 'help': Pulse.ok(); return Voice.say('Ask me to take you to a place, or ask where a place is and I will point to it. Or say: where am I, how far, what is next, repeat, save this place, stop, louder, quieter, faster, slower, stronger, weaker, change voice, settings, go back, or connect.');
    }
  },
  fail(msg) { Pulse.error(); if (!['home', 'pad', 'settings'].includes(screen)) show('home'); return Voice.say(msg); },
  async go(place) {
    place = norm(place);
    if (Guide.on) Guide.end();
    const job = ++this.job;
    const saved = S.places.find(p => norm(p.name) === place);
    if (place === 'home' && !saved) return this.fail('Home is not saved yet. When you are at home, tell me: save this place as home.');
    Pulse.ok(); Voice.say(`Looking for ${saved ? saved.name : place}.`);
    let c;
    try { c = await Geo.now(); } catch (e) { return this.fail(Geo.why(e)); }
    if (c.accuracy > 80) return this.fail('The GPS signal is too weak here to plan a route. Go outside or stand by a window, then ask again.');
    let cands;
    if (saved) cands = [{ name: saved.name, lat: saved.lat, lon: saved.lon, d: metres([c.latitude, c.longitude], [saved.lat, saved.lon]) }];
    else {
      try { cands = await Maps.find(place, c); } catch { return this.fail('I could not reach the map. Check your internet connection.'); }
    }
    if (job !== this.job) return;
    if (!cands.length) return this.fail(`I could not find ${place} near you.`);
    this.cands = cands; this.ci = 0;
    return this.offer();
  },
  /* "Where is the bus stop?" Find the nearest one and point at it with the cap: the motor nearest
     its direction pulses, and moves round the cap as the person turns. This is a straight line
     through the air, not a walking route, and the app says so every time. */
  async point(place) {
    place = norm(place);
    if (Guide.on) Guide.end(); Point.end();
    const job = ++this.job;
    const saved = S.places.find(p => norm(p.name) === place);
    Pulse.ok(); Voice.say(`Looking for ${saved ? saved.name : place}.`);
    let c, cands;
    try { c = await Geo.now(); } catch (e) { return this.fail(Geo.why(e)); }
    if (saved) cands = [{ name: saved.name, lat: saved.lat, lon: saved.lon, d: metres([c.latitude, c.longitude], [saved.lat, saved.lon]) }];
    else { try { cands = await Maps.find(place, c); } catch { return this.fail('I could not reach the map. Check your internet connection.'); } }
    if (job !== this.job) return;
    if (!cands.length) return this.fail(`I could not find ${place} near you.`);
    this.cands = cands; this.ci = 0;
    const t = cands[0], h = Geo.heading();
    let rel = '';
    if (h) {
      const diff = ((bearing([c.latitude, c.longitude], [t.lat, t.lon]) - h.deg + 540) % 360) - 180, a = Math.abs(diff);
      rel = a <= 25 ? ', straight ahead' : a <= 65 ? `, ahead and to your ${diff < 0 ? 'left' : 'right'}` : a <= 135 ? `, to your ${diff < 0 ? 'left' : 'right'}` : `, behind you. Turn ${diff < 0 ? 'left' : 'right'}`;
    }
    Point.start(t);
    Voice.say(`${t.name}${t.street ? ', on ' + t.street : ''}, ${sayDist(t.d)} away${rel}. ${this.toldLine ? 'Straight line only.' : 'I am pointing in a straight line, not along a path. Say, take me there, for a walking route.'}`, { now: true }); this.toldLine = true;
  },
  /* Work out the route to the current candidate, check it, then ask yes or no. */
  async offer() {
    const job = ++this.job, d = this.cands[this.ci], more = this.cands.length - this.ci - 1;
    const tail = more ? ' Say next for another place.' : '';
    let c, route, hz;
    try {
      c = await Geo.now();
      if (d.d < 20) return this.fail(`You are already at ${d.name}.`);
      route = await Maps.route([c.latitude, c.longitude], [d.lat, d.lon]);
      hz = await Maps.hazards(route);
    } catch (e) {
      if (job !== this.job) return;
      return this.fail(e && e.ferry ? `I can only reach ${d.name} by boat, so I will not guide you there.` : `I could not find a walking route to ${d.name}.`);
    }
    if (job !== this.job) return;
    if (route.total > 6000) return this.fail(`${d.name} is ${sayDist(route.total)} away. That is too far for me to guide on foot.`);
    if (hz.refuse) {
      if (more) { Pulse.error(); Voice.say(`I will not guide you to ${d.name}. ${hz.refuse} Trying the next place.`); this.ci++; return this.offer(); }
      return this.fail(`I will not guide you to ${d.name}. ${hz.refuse}`);
    }
    const gap0 = metres([c.latitude, c.longitude], route.pts[0]);
    if (gap0 > 40) hz.warn.unshift(`the nearest mapped path is ${sayDist(gap0)} from where you are`);
    if (c.accuracy > 35) hz.warn.unshift(`your position is only known to about ${sayDist(c.accuracy)}, so the start of the route may be wrong`);
    const warn = hz.warn.length ? ` Warning: ${hz.warn.join(', and ')}.` : '';
    this.pending = { name: d.name, lat: d.lat, lon: d.lon, route };
    $('#confirmPlace').textContent = d.name + (d.street ? ', ' + d.street : '');
    $('#confirmTime').textContent = `${sayDist(route.total)}, about ${sayMins(route.secs)} on foot`;
    $('#confirmWarn').textContent = warn.trim();
    $('#nextBtn').hidden = !more;
    show('confirm'); Pulse.ok(); Ears.mode = 'confirm'; this.confirmAsks = 0;
    setTimeout(() => { MapView.route('mapConfirm', route.pts); const v = MapView.get('mapConfirm'); if (v) { v.me.setLatLng([c.latitude, c.longitude]); v.acc.setLatLng([c.latitude, c.longitude]).setRadius(c.accuracy || 5); } MapView.fit('mapConfirm'); }, 60);
    Voice.say(`${d.name}${d.street ? ', on ' + d.street : ''}. ${sayDist(route.total)}, about ${sayMins(route.secs)} on foot.${warn} Shall I start?${tail}`, { now: true })
      .then(() => { if (screen === 'confirm' && job === this.job) Ears.listen('confirm', 15); });
  },
  nextPlace() {
    if (this.ci >= this.cands.length - 1) return Voice.say('That was the last one. Shall I start?').then(() => Ears.listen('confirm', 15));
    Ears.sleep(); this.ci++; Pulse.ok(); Voice.say('Next place.'); this.offer();
  },
  answer(yes, why) {
    Ears.sleep(); this.job++;
    const dest = this.pending; this.pending = null;
    if (yes && dest) return Guide.start(dest);
    show('home'); Pulse.stopped(); Voice.say(why || 'Cancelled.');
  },
  stop() {
    this.job++;
    if (Guide.on || Point.on) { Guide.end(); Point.end(); show('home'); Pulse.stopped(); return Voice.say('Stopped.', { now: true }); }
    if (screen === 'confirm') return this.answer(false);
    Cap.stop(); Voice.say('Nothing to stop.');
  },
  async where() {
    Pulse.ok(); setStatus('Finding where you are.');
    let c;
    try { c = await Geo.now(); } catch (e) { return this.fail(Geo.why(e)); }
    const acc = c.accuracy > 25 ? ` The GPS is weak, so this may be wrong by ${sayDist(c.accuracy)}.` : '';
    if (!Guide.on) { show('map'); $('#mapText').textContent = 'Finding the street name…'; setTimeout(() => MapView.here('mapBig', c, 17), 60); }
    const tell = t => { $('#mapText').textContent = t; return Voice.say(t); };
    try {
      const j = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${c.latitude}&lon=${c.longitude}`, { headers: { 'Accept-Language': 'en' } });
      const a = j.address || {};
      const road = a.road || a.pedestrian || a.footway || a.neighbourhood;
      const area = a.suburb || a.village || a.town || a.city_district || a.city;
      if (!road && !area) throw 0;
      tell(`You are ${road ? 'on or near ' + road : 'in ' + area}${road && area ? ', ' + area : ''}.${acc}`);
    } catch {
      tell(`I have your position, to within about ${sayDist(c.accuracy)}, but I could not look up the street name.`);
    }
  },
  async savePlace(name) {
    let c;
    try { c = await Geo.now(); } catch { return this.fail('I cannot find your position, so I did not save it.'); }
    if (c.accuracy > 35) return this.fail('The GPS signal is too weak to save this place accurately. Try again out in the open.');
    name = title(norm(name)) || 'Place ' + (S.places.length + 1);
    S.places = S.places.filter(p => norm(p.name) !== norm(name));
    S.places.push({ name, lat: c.latitude, lon: c.longitude }); save();
    Pulse.ok(); Voice.say(`Saved as ${name}.`);
    if (screen === 'settings') Settings.render();
    if (screen === 'pad') renderPadPlaces();
  },
  step(k, d) {             // voice speed or vibration strength, by voice
    const s = Settings.steppers.find(s => s.k === k), v = Math.min(5, Math.max(1, S[k] + d));
    S[k] = v; save(); if (s.after) s.after(); else Pulse.ok();
    if (screen === 'settings') Settings.render();
    return Voice.say(`${s.label}, ${s.text(v)}.`);
  },
  async voice(want) {      // choose one of the relay's voices: by name, or the next one round
    const names = Natural.names.length ? Natural.names : await Natural.voices();
    if (!names.length) { Pulse.error(); return Voice.say('Only one voice is set up at the moment.'); }
    const all = ['', ...names], w = norm(want || '');
    let pick = w ? all.find(n => n && norm(n) === w) || all.find(n => n && norm(n).includes(w)) : undefined;
    if (pick === undefined) { if (w && w !== 'default' && w !== 'first') { Pulse.error(); return Voice.say(`I do not have that voice. I have: ${names.join(', ')}.`); } pick = w ? '' : all[(all.indexOf(S.voice) + 1) % all.length]; }
    S.voice = pick; save(); Natural.mem.clear(); Pulse.ok();
    if (screen === 'settings') Settings.render();
    await Voice.say(pick ? `This is the ${pick} voice.` : 'This is the first voice.');
    Natural.warm();
  },
  loudness(d) {
    const v = Math.min(5, Math.max(1, S.volume + d));
    const edge = v === S.volume; S.volume = v; save(); Pulse.ok();
    if (screen === 'settings') Settings.render();
    Voice.say(edge ? (d > 0 ? 'Already at the loudest.' : 'Already at the quietest.') : (d > 0 ? 'Louder.' : 'Quieter.'));
  },
  connect(again) {
    if (Guide.on) Guide.end();
    show('connect'); Pulse.ok();
    $('#scanBtn').textContent = !Ble.ok ? 'Real cap: needs Chrome on Android' : again ? 'Reconnect my cap' : 'Connect my cap';
    $('#connectHint').textContent = Ble.ok ? 'Switch the cap on first. Your phone then shows a list: choose Vibey.' : 'This browser has no Bluetooth. You can still try everything with the pretend cap.';
    Voice.say(!Ble.ok ? 'This browser cannot connect to the cap by Bluetooth. On Android, use Chrome. For now, tap the bottom half of the screen to use the pretend cap.'
      : again ? 'Switch your cap on, then tap the top half of the screen to reconnect it.'
      : 'Now connect your cap. Switch the cap on. Then tap the top half of the screen and choose Vibey from the list. Or tap the bottom half to try the app with a pretend cap.');
    if (Ble.ok && Ble.dev && !Ble.cmd) { Ble.wanted = true; Ble.tries = 0; Ble.again(); }
  },
  /* Learn how this phone hears this person say "Hey Vibey": three tries, each after a tone. */
  teach() {
    if (!Ears.SR) return Voice.say('Voice control does not work in this browser. Use the Buttons screen.', { now: true });
    this.teachN = 0; this.teachGot = [];
    Voice.say('I will learn how you say it. After each tone, say: Hey Vibey.', { now: true }).then(() => Ears.listen('teach', 8));
  },
  taught(clean) {
    clean.filter(t => t.split(' ').length >= 2 && t.split(' ').length <= 4 && !WAKE.test(t) && !parse(t)).slice(0, 2)
      .forEach(t => { if (!this.teachGot.includes(t)) this.teachGot.push(t); });
    clearTimeout(Ears.tmo);
    if (++this.teachN < 3) return Voice.say('Again.').then(() => { if (Ears.mode === 'teach') Ears.listen('teach', 8); });
    if (this.teachGot.length) { S.wakeAlts = this.teachGot.slice(0, 6); save(); buildWake(); }
    Ears.sleep(); Pulse.ok(); if (screen === 'settings') Settings.render();
    Voice.say(this.teachGot.length ? 'Thank you. I have learned how you say it.' : 'Thank you. I already understand how you say it.');
  },
  clickSound(want) {        // choose the button sound by voice: a name, off, or the next one round
    const keys = Object.keys(Sound.clickNames), w = norm(want || '');
    const pick = keys.find(k => k === w || norm(Sound.clickNames[k]) === w || (w && norm(Sound.clickNames[k]).includes(w))) || keys[(keys.indexOf(S.click) + 1) % keys.length];
    S.click = pick; save(); Sound.click(pick); if (screen === 'settings') Settings.render();
    return Voice.say(`Button sound: ${Sound.clickNames[pick]}.`);
  }
};

/* ---------- 8. Guiding ----------
   Safety rules, in order of importance:
   1. The app gives a direction only. It never says a road is safe to cross.
   2. It only ever points along the mapped walking route, never straight at the destination.
   3. If it is not sure where the person is (weak or old GPS) it says stop and gives no direction.
   4. If it is not sure which way the person faces, it gives no left or right pulses.
   5. If the person leaves the route it says stop, then finds a new checked route.
   6. Routes onto piers or slipways are refused; routes near water or rail carry a warning. */
const Guide = {
  on: false, timer: null, dest: null, route: null,
  start(dest) {
    Object.assign(this, { on: true, dest, route: dest.route, idx: 0, s: 0, n: 0, off: 0, state: 'go', zone: null, lastReroute: 0, noHead: 0, back: 0, turnSide: null,
      sm: null, jump: 0, weak: 0, fails: 0, rerouting: false, facing: 1, faced: 0 });
    Point.end(); show('guiding'); Cap.send('N,1'); this.draw(null, dest.route.total);
    setTimeout(() => { MapView.route('mapGuide', dest.route.pts); if (Geo.pos) MapView.here('mapGuide', Geo.pos, 18); }, 60);
    Voice.say(`Guiding to ${dest.name}. I give direction only. Use your cane, and you decide when to cross.`, { now: true });
    if (!Geo.heading()) Voice.say('Hold the phone in front of you, or start walking.');
    this.timer = setInterval(() => this.tick(), 1000);
  },
  /* Nearest point on the route: which segment, how far along, how far to the side. */
  project(p) {
    const { pts, cum } = this.route, kx = 111320 * Math.cos(rad(p[0])), ky = 110540, cur = this.s || 0;
    const scan = (a, b) => {
      let best = { d: Infinity, score: Infinity };
      for (let i = Math.max(0, a); i < Math.min(pts.length - 1, b); i++) {
        const ax = (pts[i][1] - p[1]) * kx, ay = (pts[i][0] - p[0]) * ky, bx = (pts[i + 1][1] - p[1]) * kx, by = (pts[i + 1][0] - p[0]) * ky;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        // Where a route passes close to itself (out and back along one street), prefer the part the person was already on.
        const s = cum[i] + t * Math.sqrt(L), score = d + (Math.abs(s - cur) > 80 ? 8 : 0);
        if (score < best.score) best = { d, i, s, score };
      }
      return best;
    };
    let b = scan(this.idx - 3, this.idx + 40);
    if (b.d > 40) b = scan(0, pts.length);
    return b;
  },
  pointAt(s) {
    const { pts, cum } = this.route;
    if (s >= this.route.total) return pts[pts.length - 1];
    let i = 0; while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const t = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
    return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
  },
  /* A steadier position. Phone GPS wanders by several metres from second to second, so each new reading
     only pulls the position part of the way, and a sudden leap is ignored unless it persists. */
  fix(c) {
    const p = [c.latitude, c.longitude];
    if (!this.sm) { this.sm = p; return p; }
    if (metres(this.sm, p) > Math.max(25, c.accuracy * 2) && this.jump < 3) { this.jump++; return this.sm; }
    this.jump = 0;
    const k = Math.max(0.3, Math.min(0.85, 10 / (c.accuracy || 10)));
    this.sm = [this.sm[0] + (p[0] - this.sm[0]) * k, this.sm[1] + (p[1] - this.sm[1]) * k];
    return this.sm;
  },
  hold(state, text, speech) {              // stop giving directions until things are trustworthy again
    if (this.state !== state) { this.state = state; Cap.stop(); Pulse.stopped(); Voice.say(speech, { now: true }); }
    this.draw(null, null, text);
  },
  tick() {
    const c = Geo.pos, r = this.route; this.n++;
    // A weak signal has to last five seconds before the app says anything: one bad reading is normal in a street.
    if (!c || Date.now() - Geo.at > 15000 || c.accuracy > 50) {
      if (!c || ++this.weak >= 5) return this.hold('weak', 'GPS weak. Stop.', 'The GPS signal is weak. Stop and wait.');
    } else this.weak = 0;
    const raw = this.fix(c), pr = this.project(raw);
    // Close to the route: lock the position onto the path, so the dot and the directions stay steady.
    const here = pr.d <= Math.max(15, c.accuracy) ? this.pointAt(pr.s) : raw;
    MapView.here('mapGuide', { latitude: here[0], longitude: here[1], accuracy: c.accuracy });
    // Off the route for eight seconds: find a new one quietly in the background. No announcement;
    // the cap keeps steering back towards the path meanwhile.
    if (pr.d > Math.max(30, c.accuracy * 1.5)) { if (++this.off >= 8) this.reroute(raw); }
    else { this.off = 0; this.fails = 0; }
    if (pr.d > 60) {                                   // too far from any checked path to steer safely: wait for the new route
      this.zone = null; Cap.stop();
      if (this.fails >= 3) { this.end(); show('home'); Pulse.stopped(); return Voice.say('I have lost the route, so I have stopped guiding. Ask again from where you are.', { now: true }); }
      return this.draw(null, null, 'Finding a new route');
    }
    if (this.state === 'weak') { Voice.say('The GPS is back.'); }
    this.state = 'go'; this.idx = pr.i; this.s = pr.s;
    const left = r.total - pr.s;
    // Arrived only when the person really is at the end of the path, not merely level with it from the side.
    if (left <= 12 && pr.d <= Math.max(15, Math.min(c.accuracy, 30))) return this.arrive(Math.max(left, pr.d, c.accuracy));

    // Spoken turn instructions, from the map.
    const m = r.mans.find(m => !m.done && m.s > pr.s - 5);
    if (m) {
      const to = m.s - pr.s;
      if (to <= 10) { m.done = true; Voice.say(m.text); }
      else if (to <= 35 && !m.pre) { m.pre = true; Voice.say(`In ${sayDist(to)}: ${m.text}`); }
    }

    // Direction pulses: compare where the person faces with the route just ahead.
    const h = Geo.heading();
    if (!h) {
      if (++this.noHead === 4 || this.noHead % 30 === 0) Voice.say('I cannot tell which way you are facing. Hold the phone flat, pointing ahead, or walk on.');
      this.zone = null;
      return this.draw(null, left, 'Direction unknown');
    }
    this.noHead = 0;
    const diff = ((bearing(here, this.pointAt(pr.s + 15)) - h.deg + 540) % 360) - 180;      // minus = left
    const a = Math.abs(diff), side = diff < 0 ? 'L' : 'R';
    // Facing away: pick the shorter way round and keep to it, so the pulse leads the person
    // round one side of the cap (side, then front-side, then front) instead of flipping sides.
    const away = a > 135;
    this.turnSide = away ? (this.turnSide || side) : null;
    const zone = a <= 25 ? 'F' : a <= 60 ? 'F' + side : away ? 'B' + this.turnSide : side;
    if (zone !== this.zone || this.n % (this.facing ? 2 : 4) === 0) {
      ({ F: Pulse.straight, FL: () => Cap.pulse('FL', 1, 200), FR: () => Cap.pulse('FR', 1, 200), L: Pulse.left, R: Pulse.right,
        BL: () => Cap.pulse('L', 3, 120), BR: () => Cap.pulse('R', 3, 120) })[zone]();
    }
    this.back = away ? this.back + 1 : 0;
    if (this.facing) {                                  // the start: turn on the spot until the route is in front
      if (zone === 'F') { if (++this.faced >= 2) { if (this.facing > 3) Voice.say('That is the way. Walk on.'); this.facing = 0; } }
      else {
        this.faced = 0;
        if (this.facing === 3) Voice.say(`Turn ${(away ? this.turnSide : side) === 'L' ? 'left' : 'right'} slowly until the front pulses.`);
        if (++this.facing > 40) this.facing = 0;         // moved on without it
      }
    } else if (this.back === 4) Voice.say(`You are facing away from the route. Turn ${this.turnSide === 'L' ? 'left' : 'right'} until the front pulses.`);
    this.zone = zone;
    this.draw(diff, left, { F: 'Straight on', FL: 'Bear left', FR: 'Bear right', L: 'Turn left', R: 'Turn right', BL: 'Turn round to the left', BR: 'Turn round to the right' }[zone]);
  },
  draw(diff, left, text) {
    $('#arrow').style.visibility = diff == null ? 'hidden' : 'visible';
    if (diff != null) $('#arrow').style.transform = `rotate(${Math.round(diff)}deg)`;
    if (text) { $('#guideText').textContent = text; if (!S.speak && text !== this.shown) setStatus(text); this.shown = text; }
    if (left != null) $('#guideDist').textContent = Math.round(left) + ' m';
  },
  /* A new route, found quietly. The person hears nothing unless there is something they must know:
     a new hazard warning, or a route the app refuses to follow. */
  async reroute(here) {
    if (this.rerouting || Date.now() - this.lastReroute < 20000) return;
    this.lastReroute = Date.now(); this.rerouting = true;
    const dest = this.dest;
    try {
      const route = await Maps.route(here, [dest.lat, dest.lon]), hz = await Maps.hazards(route);
      if (!this.on || this.dest !== dest) return;
      if (hz.refuse && hz.checked) { this.end(); show('home'); Pulse.stopped(); return Voice.say(`I have stopped guiding. ${hz.refuse}`, { now: true }); }
      if (hz.refuse) throw new Error('route not checked');          // the safety check could not run: keep the old route and try again
      Object.assign(this, { route, idx: 0, s: 0, off: 0, fails: 0, zone: null });
      MapView.route('mapGuide', route.pts);
      if (hz.warn.length) Voice.say(`Warning: ${hz.warn.join(', and ')}.`);
    } catch {
      if (this.on && this.dest === dest) this.fails++;
    } finally { this.rerouting = false; }
  },
  howFar() { const left = this.route.total - this.s; return `${sayDist(left)} to go, about ${sayMins(left / this.route.total * this.route.secs)}.`; },
  whatNext() {
    const m = this.route.mans.find(m => !m.done && m.s > this.s);
    return m ? `In ${sayDist(m.s - this.s)}: ${m.text}` : `No more turns. ${sayDist(this.route.total - this.s)} to go.`;
  },
  arrive(within) {
    const name = this.dest.name; this.end();
    // GPS cannot find a doorway, so the app says "close to", not "you are at".
    const end = this.route.pts[this.route.pts.length - 1], gap = metres(end, [this.dest.lat, this.dest.lon]);
    const msg = gap > 25 ? `The mapped path ends here. ${name} is about ${sayDist(gap)} from this spot. Guiding has ended.`
      : `You are close to ${name}, within about ${sayDist(Math.max(10, within))}. Guiding has ended.`;
    $('#arrivedText').textContent = 'Close to ' + name;
    show('arrived'); Pulse.arrived();
    Voice.say(msg, { now: true }).then(() => sleep(4000)).then(() => { if (screen === 'arrived') show('home'); });
  },
  end() { this.on = false; clearInterval(this.timer); Cap.send('N,0'); Practice.stop(); }
};

/* Pointing: "where is the bus stop?" The cap acts as a compass needle towards one place.
   Front motor = it is straight ahead. Front-left or front-right = slightly to that side.
   Left or right = to that side. Both outer motors together = behind.
   No motor fires unless the app trusts which way the person is facing. */
const Point = {
  on: false, timer: null, t: null,
  start(t) {
    Object.assign(this, { on: true, t, n: 0, noHead: 0, turnSide: null, zone: null });
    show('guiding'); $('#guideStop').textContent = 'Hold anywhere for 2 seconds to stop pointing';
    setTimeout(() => { if (Geo.pos) { MapView.route('mapGuide', [[Geo.pos.latitude, Geo.pos.longitude], [t.lat, t.lon]], true); MapView.fit('mapGuide'); } }, 60);
    this.timer = setInterval(() => this.tick(), 1000);
  },
  tick() {
    if (++this.n > 75) { this.end(); show('home'); Pulse.stopped(); return Voice.say('I have stopped pointing.'); }
    const c = Geo.pos, t = this.t;
    if (!c || Date.now() - Geo.at > 20000) return Guide.draw(null, null, 'Waiting for GPS');
    const here = [c.latitude, c.longitude], d = metres(here, [t.lat, t.lon]);
    const v = MapView.get('mapGuide'); if (v) { v.me.setLatLng(here); v.acc.setLatLng(here).setRadius(c.accuracy || 5); }
    const h = Geo.heading();
    if (!h) {
      if (++this.noHead === 4) Voice.say('I cannot tell which way you are facing. Hold the phone flat, pointing ahead, or walk on.');
      return Guide.draw(null, d, 'Direction unknown');
    }
    this.noHead = 0;
    const diff = ((bearing(here, [t.lat, t.lon]) - h.deg + 540) % 360) - 180, a = Math.abs(diff), side = diff < 0 ? 'L' : 'R';
    const away = a > 135;
    this.turnSide = away ? (this.turnSide || side) : null;
    const zone = a <= 20 ? 'F' : a <= 60 ? 'F' + side : away ? 'B' + this.turnSide : side;
    if (zone !== this.zone || this.n % 3 === 0) {
      if (away) Cap.pulse(this.turnSide, 3, 120);        // behind: three quick pulses on the side to turn towards
      else Cap.pulse(zone, zone === 'F' ? 2 : 1, 150);
    }
    this.zone = zone;
    Guide.draw(diff, d, { F: 'Straight ahead', FL: 'Ahead, to the left', FR: 'Ahead, to the right', L: 'To your left', R: 'To your right', BL: 'Behind you. Turn left', BR: 'Behind you. Turn right' }[zone]);
  },
  end() { if (!this.on) return; this.on = false; clearInterval(this.timer); Cap.stop(); $('#guideStop').textContent = 'Hold anywhere for 2 seconds to stop'; }
};

/* A pretend walk, for trying the app indoors. It feeds made-up GPS positions into the real guiding code. */
const Practice = {
  timer: null,
  start() {
    const o = [53.3067, -6.2210], mLat = 1 / 110540, mLon = 1 / (111320 * Math.cos(rad(o[0])));
    const pts = [o, [o[0] + 40 * mLat, o[1]], [o[0] + 40 * mLat, o[1] - 30 * mLon], [o[0] + 60 * mLat, o[1] - 30 * mLon]];
    const route = Maps.build(pts, [{ i: 1, text: 'Turn left.' }, { i: 2, text: 'Turn right.' }], 70);
    let s = 0; Geo.sim = true;
    const put = () => {
      let i = 0; while (i < route.cum.length - 2 && route.cum[i + 1] < s) i++;
      const t = Math.min(1, (s - route.cum[i]) / (route.cum[i + 1] - route.cum[i]));
      Geo.pos = { latitude: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, longitude: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, accuracy: 5, speed: 1.3, heading: bearing(pts[i], pts[i + 1]) };
      Geo.at = Date.now();
    };
    put();
    Guide.start({ name: 'the practice place', lat: pts[3][0], lon: pts[3][1], route });
    this.timer = setInterval(() => { if (!Voice.speaking || s > 0) s += 1.3; put(); }, 1000);
  },
  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; Geo.sim = false; Geo.pos = null; Geo.at = 0; } }
};

/* ---------- 9. First run: one question, then one permission at a time ---------- */
const Setup = {
  i: 0,
  steps: [
    {
      title: 'Voice', button: 'Speak to me', other: 'No speech. I use VoiceOver or braille.',
      say: 'Welcome to Vibey. I will set up this phone in four short steps, then connect your cap. First, should I speak to you? Tap the middle of the screen for yes.',
      run: async () => { S.speak = true; save(); liveMode(); return 'I will speak.'; },
      alt: async () => { S.speak = false; save(); liveMode(); return 'Speech is off. Messages go to VoiceOver and braille.'; }
    },
    {
      title: 'Microphone', button: 'Allow the microphone',
      say: 'Microphone. Tap the middle of the screen, then choose Allow.',
      run: () => new Promise(done => {
        if (!Ears.SR) return done('Voice control does not work in this browser. You can still use the buttons.');
        const r = new Ears.SR(); r.lang = 'en-IE'; let said = false;
        const fin = t => { if (said) return; said = true; try { r.abort(); } catch { /* ignore */ } done(t); };
        r.onstart = () => { Ears.micOK = true; setTimeout(() => fin('Microphone on.'), 300); };
        r.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { Ears.micOK = false; fin('The microphone is blocked. You can still use the buttons.'); } };
        r.onend = () => fin(Ears.micOK ? 'Microphone on.' : 'The microphone did not start. You can still use the buttons.');
        try { r.start(); } catch { fin('The microphone did not start. You can still use the buttons.'); }
      })
    },
    {
      title: 'Location', button: 'Allow location',
      say: 'Location. Tap the middle of the screen, then choose Allow.',
      run: () => Geo.now().then(() => 'Location on.', e => e && e.code === 1 ? 'Location is blocked. I cannot guide you until it is allowed.' : 'Location is allowed, but there is no GPS position yet.')
    },
    {
      title: 'Compass', button: 'Allow the compass',
      say: 'Compass. Tap the middle of the screen, then choose Allow.',
      run: async () => {
        const D = window.DeviceOrientationEvent;
        if (!D) return 'This device has no compass.';
        if (D.requestPermission) { try { if (await D.requestPermission() !== 'granted') return 'The compass is blocked.'; } catch { return 'The compass is blocked.'; } }
        Geo.compass(); store.set('compass', true); return 'Compass on.';
      }
    }
  ],
  begin() { this.i = 0; show('setup'); this.ask(); },
  ask() {
    const s = this.steps[this.i];
    $('#setupTitle').textContent = `Step ${this.i + 1} of ${this.steps.length}: ${s.title}`;
    $('#setupBtn').textContent = s.button; $('#setupSkip').textContent = s.other || 'Skip this step'; this.busy = false;
    Voice.say(s.say);
  },
  async press(skip) {
    if (this.busy) return; this.busy = true;
    Voice.stop();
    const s = this.steps[this.i];
    const msg = skip ? (s.alt ? await s.alt() : 'Skipped.') : await s.run();
    Pulse.ok(); await Voice.say(msg);
    this.i++;
    if (this.i < this.steps.length) return this.ask();
    S.setupDone = true; save();
    App.connect();
  }
};

/* ---------- 10. Settings screen ---------- */
const Settings = {
  steppers: [
    { k: 'strength', label: 'Vibration strength', text: v => `${v} of 5`, after: () => { Cap.send('S,' + S.strength * 20); Pulse.straight(); } },
    { k: 'range', label: 'Obstacle range', min: 1, max: 4, text: v => `${v} metre${v === 1 ? '' : 's'}`, after: () => Cap.send('G,' + S.range * 100) },
    { k: 'speed', label: 'Voice speed', text: v => ['Very slow', 'Slow', 'Normal', 'Fast', 'Very fast'][v - 1] },
    { k: 'volume', label: 'Voice loudness', text: v => `${v} of 5` }
  ],
  toggles: [
    { k: 'speak', label: 'Spoken replies (turn off for VoiceOver or braille only)' },
    { k: 'wake', label: 'Listen for Hey Vibey' },
    { k: 'ai', label: 'Understand free speech with AI' },
    { k: 'capSays', label: 'Pretend cap says motor names' },
    { k: 'unchecked', label: 'Testing only: guide even if the water check fails' }
  ],
  render() {
    $('#steppers').innerHTML = this.steppers.map(s => `<div class="step">
      <button data-step="${s.k}" data-d="-1" aria-label="${s.label} down">−</button>
      <p>${s.label}<b>${s.text(S[s.k])}</b></p>
      <button data-step="${s.k}" data-d="1" aria-label="${s.label} up">+</button></div>`).join('');
    $('#toggles').innerHTML = this.toggles.map(t =>
      `<button class="big toggle" data-toggle="${t.k}" aria-pressed="${S[t.k]}">${t.label.split(' (')[0]}: ${S[t.k] ? 'On' : 'Off'}</button>`).join('');
    $('#placeList').innerHTML = S.places.length ? S.places.map((p, i) => `<div class="place"><span>${esc(p.name)}</span>
      <button data-go="${i}" aria-label="Go to ${esc(p.name)}">Go</button>
      <button class="alt" data-del="${i}" aria-label="Delete ${esc(p.name)}">Delete</button></div>`).join('') : '<p>No saved places yet.</p>';
    const c = Geo.pos;
    $('#check').innerHTML = [
      'Voice recognition: ' + (Ears.SR ? (Ears.micOK === false ? 'blocked' : Ears.micOK ? 'working' : 'not tried yet') : 'not in this browser'),
      `Mic detail: started ${Ears.starts} times, heard ${Ears.results} results, mode ${Ears.mode}, ${Ears.running ? 'open now' : 'closed now'}, last error: ${Ears.lastError || 'none'}`,
      'Hey Vibey: ' + (!Ears.SR || Ears.wakeBroken ? 'not available here' : S.wake ? 'on' : 'off'),
      'Voice: ElevenLabs. Sentences saved on this phone: ' + Natural.mem.size,
      'GPS: ' + (c ? `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}, accurate to ${Math.round(c.accuracy)} m, ${Math.round((Date.now() - Geo.at) / 1000)} s old` : 'no position yet') + (Geo.err ? ` (last problem: ${Geo.err})` : ''),
      'Map check: ' + (Settings.mapCheck || 'not run yet'),
      'Compass: ' + (Geo.compassDeg == null ? 'no reading yet' : Math.round(Geo.compassDeg) + '°' + (Geo.compassAcc != null ? `, accurate to ${Math.round(Geo.compassAcc)}°` : '')),
      'Facing, as used for guiding: ' + (h => h ? `${Math.round(h.deg)}° from ${h.src}` : 'not trusted right now')(Geo.heading()),
      'Bluetooth: ' + (navigator.bluetooth ? 'available' : 'not in this browser (the real cap needs Chrome on Android)')
    ].map(t => `<li>${esc(t)}</li>`).join('');
    $('#clickList').innerHTML = Object.keys(Sound.clickNames).map(k => `<button class="toggle chip" data-click="${k}" aria-pressed="${S.click === k}">${Sound.clickNames[k]}</button>`).join('');
    $('#teachNote').textContent = (S.wakeAlts || []).length ? 'Learned: ' + S.wakeAlts.join(', ') : '';
    $('#voiceList').innerHTML = Natural.names.length
      ? ['', ...Natural.names].map(n => `<button class="big toggle" data-voice="${esc(n)}" aria-pressed="${S.voice === n}">${n ? esc(n) : 'First voice'}${S.voice === n ? ': in use' : ''}</button>`).join('')
      : '<p>One voice is set up.</p>';
  },
  click(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.step) {
      const s = this.steppers.find(s => s.k === b.dataset.step), v = Math.min(s.max || 5, Math.max(s.min || 1, S[s.k] + +b.dataset.d));
      S[s.k] = v; save(); if (s.after) s.after(); else Pulse.ok();
      Voice.say(`${s.label}, ${s.text(v)}.`, { now: true }); this.render();
      $(`[data-step="${s.k}"][data-d="${b.dataset.d}"]`).focus();
    } else if (b.dataset.toggle) {
      const k = b.dataset.toggle; S[k] = !S[k]; save(); Pulse.ok();
      const t = this.toggles.find(t => t.k === k);
      liveMode();
      Voice.say(`${t.label.split(' (')[0]}, ${S[k] ? 'on' : 'off'}.`, { now: true }); this.render(); Ears.sync();
      $(`[data-toggle="${k}"]`).focus();
    } else if (b.dataset.voice != null) { App.voice(b.dataset.voice || 'default'); }
    else if (b.dataset.click) { S.click = b.dataset.click; save(); Sound.click(); this.render(); $(`[data-click="${S.click}"]`).focus(); }
    else if (b.dataset.go) { App.go(S.places[+b.dataset.go].name); }
    else if (b.dataset.del) {
      const [p] = S.places.splice(+b.dataset.del, 1); save(); Pulse.ok(); Voice.say(`Deleted ${p.name}.`, { now: true }); this.render();
    }
  }
};
function renderPadPlaces() {
  $('#padPlaces').innerHTML = S.places.slice(0, 6)
    .map(p => `<button class="big" data-place="${esc(p.name)}">Go to ${esc(p.name)}</button>`).join('');
}

/* ---------- 11. Wiring ---------- */
function gesture(fn) { return e => { Ears.inGesture = true; Sound.unlock(); Voice.unlock(); Natural.unlock(); try { fn(e); } finally { setTimeout(() => { Ears.inGesture = false; }, 0); } }; }

$('#startBtn').addEventListener('click', gesture(() => {
  if (store.get('compass') && !(window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission)) Geo.compass();
  keepAwake(); Natural.voices().then(() => Natural.warm());
  if (!S.setupDone) return Setup.begin();
  // Returning visit: reconnect by itself and go straight to Home.
  Geo.watch();
  if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission && store.get('compass'))
    DeviceOrientationEvent.requestPermission().then(r => { if (r === 'granted') Geo.compass(); }).catch(() => { });
  const wasBle = S.cap === 'ble';
  Cap.connect('pretend');
  // The real cap was used last time: reconnect quietly, pretend cap until it answers. If this browser
  // will not reconnect without a tap, open the Connect screen so that one tap does it.
  if (wasBle) { S.cap = 'ble'; save(); Ble.resume().then(found => { if (!found && screen === 'home' && !Guide.on && !Point.on) App.connect(true); }); }
  show('home');
  Ears.mode = 'wake';
  Voice.say('Vibey is ready.');
}));

$('#setupBtn').addEventListener('click', gesture(() => Setup.press(false)));
$('#setupSkip').addEventListener('click', gesture(() => Setup.press(true)));

$('#scanBtn').addEventListener('click', gesture(async () => {
  if (!Ble.ok) { Pulse.error(); return Voice.say('Bluetooth does not work in this browser. Use Chrome on Android, or the pretend cap.', { now: true }); }
  setStatus('Looking for the cap…');
  try {
    await Ble.pair();
    show('home'); Cap.pulse('ALL', 2, 200); Ears.mode = 'wake';      // a clear double buzz on the cap itself
    Voice.say(`Cap connected. You should feel it buzz twice. Hold the screen to talk${S.wake && Ears.SR ? ', or say Hey Vibey' : ''}.`, { now: true });
  } catch (e) {
    Pulse.error();
    const picked = e && e.name !== 'NotFoundError';       // NotFoundError: the list was closed without choosing
    $('#heard').textContent = 'Bluetooth: ' + (e && (e.message || e.name) || e);
    Voice.say(picked ? 'I could not connect to the cap. Check it is switched on and close by, then try again.' : 'No cap chosen.', { now: true });
  }
}));
$('#pretendBtn').addEventListener('click', gesture(() => {
  Ble.forget(); Cap.connect('pretend'); show('home'); Pulse.ok(); Ears.mode = 'wake';
  Voice.say(`Pretend cap connected. Hold the screen to talk${S.wake && Ears.SR ? ', or say Hey Vibey' : ''}.`, { now: true });
}));

/* Hold to talk: listens while a finger is on the button and stops when it lifts.
   A quick tap (or a VoiceOver / TalkBack double tap) also works: tap, then speak.
   On a touch screen the hold is followed with touch events only. They stay tied to the finger that started
   them, whatever the browser does in between (long-press menus used to end the hold early on Android). */
{
  const b = $('#talkBtn'); let downAt = 0, endAt = 0, down = false, finger = null, limit = null;
  const begin = () => {
    if (down) return;
    down = true; downAt = Date.now();
    clearTimeout(limit); limit = setTimeout(() => end('30 second limit'), 30000);
    App.startListening(true);
  };
  const end = why => {
    if (!down) return;
    down = false; finger = null; clearTimeout(limit); endAt = Date.now();
    const held = endAt - downAt;
    App.holdNote = `hold ${(held / 1000).toFixed(1)} s, ${why}`;
    if (App.retryOnRelease) { App.retryOnRelease = false; App.holdLook(false); Ears.inGesture = true; App.startListening(false); setTimeout(() => { Ears.inGesture = false; }, 0); return; }
    if (Ears.mode !== 'command') { App.holdLook(false); return; }
    if (held < 400) {       // a tap: open the Listening screen and give seven seconds to speak
      Ears.held = false; App.holdLook(false); show('listening'); setStatus('Listening.');
      clearTimeout(Ears.tmo); Ears.tmo = setTimeout(() => App.onSilence('command'), 7000);
    } else { App.lifted(); Ears.release(); }
  };
  b.addEventListener('touchstart', gesture(e => {
    if (e.cancelable) e.preventDefault();                 // no long-press menu, no text selection, no pretend mouse click
    if (finger !== null || down) return;
    finger = e.changedTouches[0].identifier; begin();
  }), { passive: false });
  const touchOver = e => { if (finger === null) return; for (const t of e.changedTouches) if (t.identifier === finger) return end(e.type === 'touchend' ? 'finger lifted' : 'touch cancelled'); };
  b.addEventListener('touchend', touchOver); b.addEventListener('touchcancel', touchOver);
  window.addEventListener('touchend', e => { if (finger !== null && !e.touches.length) end('finger lifted'); }, true);
  window.addEventListener('touchcancel', e => { if (finger !== null && !e.touches.length) end('touch cancelled'); }, true);
  // Mouse and pen (a laptop). Touch is handled above, so touch pointers are left alone here.
  b.addEventListener('pointerdown', gesture(e => {
    if (e.pointerType === 'touch') return;
    e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    begin();
  }));
  const pointerOver = e => { if (e.pointerType !== 'touch' && finger === null) end('button released'); };
  window.addEventListener('pointerup', pointerOver, true); window.addEventListener('pointercancel', pointerOver, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) end('app left the screen'); });
  // A click with no press before it comes from a screen reader's double tap. The click that follows a real press is ignored.
  b.addEventListener('click', gesture(() => { if (!down && Date.now() - endAt > 1000 && screen === 'home') App.startListening(false); }));
  b.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('contextmenu', e => { if (down) e.preventDefault(); }, true);
  document.addEventListener('selectstart', e => { if (down) e.preventDefault(); }, true);
}
$('#homeBtn').addEventListener('click', gesture(() => {
  if (screen === 'confirm') return App.answer(false);
  if (screen === 'listening') App.endListening();
  show('home'); Voice.say('Home.', { now: true });
}));
$('#listenCancel').addEventListener('click', gesture(() => { App.endListening(); Voice.say('Cancelled.'); }));
$('#yesBtn').addEventListener('click', gesture(() => App.answer(true)));
$('#noBtn').addEventListener('click', gesture(() => App.answer(false)));
/* Pocket lock: while guiding, a brush against the screen must not stop the route.
   Stopping needs a finger held still anywhere on the screen for two seconds.
   With speech off (VoiceOver users), a VoiceOver double tap on the bottom bar stops. */
{
  const b = $('#guideStop'); let t = null, downAt = 0, hinted = 0, at = null;
  const busy = () => (Guide.on || Point.on) && screen === 'guiding';
  const clear = () => { if (t) { clearTimeout(t); t = null; } app.classList.remove('holding'); };
  app.addEventListener('pointerdown', gesture(e => {
    if (!busy()) return;
    downAt = Date.now(); at = [e.clientX, e.clientY]; clear(); app.classList.add('holding');
    t = setTimeout(() => { clear(); if (busy()) App.stop(); }, 2000);
  }));
  window.addEventListener('pointermove', e => { if (t && at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 30) clear(); }, true);
  const up = () => {
    if (!t) return; clear();
    if (busy() && Date.now() - downAt > 250 && Date.now() - hinted > 15000) { hinted = Date.now(); Voice.say('To stop, hold the screen for two seconds.'); }
  };
  window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
  b.addEventListener('click', gesture(() => { if (!S.speak && busy() && Date.now() - downAt > 800) App.stop(); }));
  app.addEventListener('contextmenu', e => { if (busy()) e.preventDefault(); });
}
$('#nextBtn').addEventListener('click', gesture(() => App.nextPlace()));
$('#practiceBtn').addEventListener('click', gesture(() => { Voice.say('Practice walk. No GPS is used.', { now: true }); Practice.start(); }));
$('#mapCheck').addEventListener('click', gesture(async () => {
  // Calls each map service once and shows what came back, so we can see what works on this phone.
  const o = [53.3067, -6.2210], res = [], t = async (n, f) => { try { res.push(n + ' ok (' + await f() + ')'); } catch (e) { res.push(n + ' FAILED: ' + (e && e.message || e)); } };
  Settings.mapCheck = 'running…'; Settings.render();
  await t('Search by kind', async () => (await Maps.find('supermarket', { latitude: o[0], longitude: o[1] })).map(p => p.name).slice(0, 2).join(', '));
  await t('Search by name', async () => (await Maps.find('ucd sports centre', { latitude: o[0], longitude: o[1] })).map(p => p.name).slice(0, 2).join(', '));
  let route;
  await t('Route', async () => { route = await Maps.route(o, [53.3090, -6.2160]); return Math.round(route.total) + ' m, ' + route.mans.length + ' turns'; });
  if (route) await t('Hazard check', async () => { const h = await Maps.hazards(route); if (!h.checked) throw new Error('no answer'); return h.refuse || h.warn.join('; ') || 'nothing found'; });
  Settings.mapCheck = res.join(' | '); Settings.render(); Voice.say(res.some(r => r.includes('FAILED')) ? 'Some map checks failed.' : 'All map checks passed.');
}));
$('#arrivedBtn').addEventListener('click', gesture(() => show('home')));
$('#mapBtn').addEventListener('click', gesture(() => App.where()));
$('#padBtn').addEventListener('click', gesture(() => { show('pad'); Voice.say('Buttons.', { now: true }); }));
$('#settingsBtn').addEventListener('click', gesture(() => { show('settings'); Voice.say('Settings.', { now: true }); }));
$$('[data-back]').forEach(b => b.addEventListener('click', gesture(() => { show('home'); Voice.say('Home.', { now: true }); })));
$('[data-s="pad"]').addEventListener('click', gesture(e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.cmd) App.run({ c: b.dataset.cmd, name: '' });
  if (b.dataset.place) App.go(b.dataset.place);
}));
$('#pointBtn').addEventListener('click', gesture(() => { const v = $('#goText').value.trim(); if (v) { $('#goText').value = ''; App.point(v); } }));
$('#goForm').addEventListener('submit', gesture(e => { e.preventDefault(); const v = $('#goText').value.trim(); if (v) { $('#goText').value = ''; App.go(v); } }));
$('[data-s="settings"]').addEventListener('click', gesture(e => Settings.click(e)));
$('#saveForm').addEventListener('submit', gesture(e => { e.preventDefault(); App.savePlace($('#saveName').value); $('#saveName').value = ''; }));
$('#relayForm').addEventListener('submit', gesture(e => {
  e.preventDefault(); S.relay = $('#relayText').value.trim(); if (S.relay === DEFAULT_RELAY) S.relay = ''; save(); Natural.mem.clear();
  Pulse.ok(); Voice.say(S.relay ? 'Relay address saved.' : 'Relay address removed.', { now: true }); Settings.render();
}));
$('#voiceTest').addEventListener('click', gesture(async () => {
  Voice.stop(); setStatus('Asking the relay…');
  try {
    const r = await fetch(relay() + '/say?t=' + encodeURIComponent('Hello. This is the natural Vibey voice.'));
    if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
    if (!/^audio\//.test(r.headers.get('Content-Type') || '')) throw new Error('the relay answered, but not with audio. Paste relay/worker.js into the Worker and deploy it.');
    Natural.warm();
    Voice.say('Hello. This is the natural Vibey voice.');
  } catch (e) { setStatus('Relay problem: ' + (e && e.message || e)); Voice.say('The voice relay did not answer. The message is on screen.'); }
}));
$('#rerun').addEventListener('click', gesture(() => Setup.begin()));
$('#teachBtn').addEventListener('click', gesture(() => App.teach()));
/* Every button makes the chosen button sound as it is pressed (the sound list itself plays the one picked). */
document.addEventListener('pointerdown', e => { const b = e.target.closest && e.target.closest('button'); if (b && b.id !== 'talkBtn' && !b.dataset.click && screen !== 'guiding') Sound.click(); }, true);
$('#testPulses').addEventListener('click', gesture(async () => {
  for (const d of ['L', 'FL', 'F', 'FR', 'R', 'ALL']) { Voice.stop(); Cap.pulse(d, 1, 300); await sleep(1400); }
}));

/* Keep the screen on: a web page cannot listen or guide once the phone locks. */
let wakeLock = null;
function keepAwake() { if (navigator.wakeLock && !document.hidden) navigator.wakeLock.request('screen').then(l => { wakeLock = l; }).catch(() => { }); }
document.addEventListener('visibilitychange', () => { Ears.sync(); if (S.setupDone) keepAwake(); });
liveMode();
renderTop();
window.Vibey = { Ble, Pretend, Point, Natural, S, Voice, Ears, Cap, App, Guide, Geo, Maps, Practice, parse, tidy, confirmAnswer, isEcho, norm, get WAKE() { return WAKE; }, buildWake, Sound, Settings };   // for testing in the console
