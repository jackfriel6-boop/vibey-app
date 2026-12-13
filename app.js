/* Vibey companion app. Step 1: voice, screens and the pretend cap.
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
  capSays: true,    // pretend cap speaks motor names
  places: [],       // [{name, lat, lon}]
  setupDone: false,
  cap: 'none'       // last cap used: none | pretend | ble
}, store.get('settings', {}));
const save = () => store.set('settings', S);

/* ---------- 2. Screens ---------- */
const app = $('#app');
let screen = 'start', prevScreen = 'home';
function show(name) {
  if (name === screen) return;
  if (!['listening', 'pad', 'settings'].includes(screen)) prevScreen = screen;
  screen = name;
  app.dataset.screen = name;
  const h = $(`[data-s="${name}"] h1`);
  if (h) h.focus({ preventScroll: true });
  if (name === 'settings') Settings.render();
  if (name === 'pad') renderPadPlaces();
}
function setStatus(t) { $('#status').textContent = t; }
function showHeard(t) { $('#heard').textContent = t ? 'Heard: ' + t : ''; }

/* ---------- 3. Voice out ---------- */
const Voice = {
  speaking: false,
  recent: [],            // what the app said lately, for the echo guard
  gen: 0, chain: Promise.resolve(), keep: null,
  unlocked: false,
  unlock() {             // must run inside a tap on iPhone
    if (this.unlocked || !window.speechSynthesis) return;
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); this.unlocked = true; } catch { /* ignore */ }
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
  stop() { this.gen++; try { speechSynthesis.cancel(); } catch { /* ignore */ } },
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
      await sleep(350);                  // let the speaker ring out before the mic opens
      if (this.chain !== mine) return;
      this.speaking = false;
      Ears.sync();
    });
  },
  _one(text) {
    setStatus(text);
    const entry = { text: norm(text), t1: Infinity };
    this.recent.push(entry);
    if (this.recent.length > 8) this.recent.shift();
    return new Promise(done => {
      let over = false;
      const end = () => { if (over) return; over = true; clearTimeout(timer); entry.t1 = Date.now(); done(); };
      const words = text.split(/\s+/).length;
      const rate = [0.7, 0.85, 1, 1.2, 1.4][S.speed - 1];
      let timer;
      if (!S.speak || !window.speechSynthesis) { timer = setTimeout(end, 250); return; }
      timer = setTimeout(end, 2500 + words * 600 / rate);   // iPhone sometimes never fires "end"
      try {
        const u = this.keep = new SpeechSynthesisUtterance(text);
        const v = this.pick();
        if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-IE';
        u.rate = rate; u.volume = S.volume / 5;
        u.onend = end; u.onerror = end;
        speechSynthesis.speak(u);
      } catch { end(); }
    });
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
    // step 3: if (this.kind === 'ble') Ble.write(msg);
  },
  onStatus(msg) {          // messages from the cap
    this.log.push('< ' + msg); if (this.log.length > 40) this.log.shift();
    const p = msg.split(',');
    if (p[0] === 'B') this.battery = +p[1];
    if (p[0] === 'V') this.motors = +p[2];
    renderTop();
  },
  /* dir: F L R B FL FR ALL. count pulses of ms each. */
  pulse(dir, count = 1, ms = 150) { this.send(`P,${dir},${count},${ms},${S.strength * 20}`); },
  stop() { this.send('X'); },
  connect(kind) {
    this.kind = kind; S.cap = kind; save();
    $('#capstrip').hidden = kind !== 'pretend';
    if (kind !== 'none') { this.send('H'); this.send('S,' + S.strength * 20); this.send('G,' + S.range * 100); }
    renderTop();
  }
};
/* The fixed pulse vocabulary. Every action gets one of these plus speech. */
const Pulse = {
  listening: () => Cap.pulse('F', 1, 80),
  ok: () => Cap.pulse('ALL', 2, 80),
  error: () => Cap.pulse('ALL', 3, 60),
  straight: () => Cap.pulse('F', 1, 200),
  left: () => Cap.pulse('L', 2, 200),
  right: () => Cap.pulse('R', 2, 200),
  around: () => Cap.pulse('B', 3, 200),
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
  clear() { this.timers.forEach(clearTimeout); this.timers = []; $$('#motors circle').forEach(c => c.classList.remove('on')); },
  pulse(dir, count, ms, strength) {
    const motors = this.map[dir]; if (!motors) return;
    this.clear();
    $('#capcap').textContent = `Cap: ${this.names[dir]}${count > 1 ? ' ×' + count : ''}${ms >= 1000 ? ' (long)' : ''}`;
    for (let i = 0; i < count; i++) {
      const at = i * ms * 2;
      this.timers.push(setTimeout(() => motors.forEach(m => $(`#motors [data-m="${m}"]`).classList.add('on')), at));
      this.timers.push(setTimeout(() => motors.forEach(m => $(`#motors [data-m="${m}"]`).classList.remove('on')), at + ms));
      motors.forEach(m => Sound.tone(this.tone[m][0], ms, { pan: this.tone[m][1], gain: 0.12 + strength / 100 * 0.5 / Math.sqrt(motors.length), at: at / 1000 }));
    }
    if (navigator.vibrate) navigator.vibrate(Array.from({ length: count * 2 - 1 }, () => ms));   // Android only
    // Speak the motor name, but only when the app is not already saying something.
    setTimeout(() => { if (S.capSays && !Voice.speaking && screen !== 'listening') Voice.say(this.names[dir]); }, 60);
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
    if (age < 1200 && (' ' + r.text + ' ').includes(' ' + t + ' ')) return true;   // tail of the reply
    if (age < 6000 && w.length >= 4) {
      const said = new Set(r.text.split(' '));
      if (w.filter(x => said.has(x)).length / w.length >= 0.7) return true;
    }
  }
  return false;
}

/* Ways the phone tends to spell "Hey Vibey". Add more here as testing finds them. */
const WAKE = /\b(?:hey|hay|hi|hate|eh|a|okay|ok)\s+(?:vibey|vibe e|vibie|viby|vibi|vibee|vibes|vibe|vybe|vibey s|bibi|vivi|veebee|v b|vb|wifey|phoebe|fibi|ivy|baby|wavy|bye bye)\b|\bheyvibey\b/;

const Ears = {
  SR: window.SpeechRecognition || window.webkitSpeechRecognition || null,
  mode: 'off',            // off | wake (asleep, waiting for Hey Vibey) | command | confirm
  rec: null, running: false, gen: 0, deb: null, tmo: null,
  micOK: null, wakeBroken: false, toldBroken: false, held: false, latest: null, inGesture: false, quickFails: 0,
  langs: ['en-IE', 'en-GB', 'en-US'], li: 0,
  want() {
    if (!this.SR || Voice.speaking || document.hidden || this.micOK === false) return false;
    if (this.mode === 'command' || this.mode === 'confirm') return true;
    return this.mode === 'wake' && S.wake && !this.wakeBroken;
  },
  sync() { if (this.want()) this.start(); else this.halt(); },
  halt() {
    this.gen++; clearTimeout(this.deb);
    if (this.rec) { try { this.rec.abort(); } catch { /* ignore */ } }
    this.rec = null; this.running = false;
  },
  start() {
    if (this.running) return;
    const rec = new this.SR(), g = ++this.gen, t0 = Date.now(), gesture = this.inGesture;
    rec.lang = this.langs[this.li]; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 3;
    rec.onstart = () => { if (g === this.gen) { this.micOK = true; if (gesture) this.wakeBroken = false; } };
    rec.onresult = e => {
      if (g !== this.gen) return;
      let head = '';
      for (let i = 0; i < e.results.length - 1; i++) head += e.results[i][0].transcript + ' ';
      const last = e.results[e.results.length - 1];
      const alts = []; for (let k = 0; k < last.length; k++) alts.push(head + last[k].transcript);
      this.latest = alts;
      clearTimeout(this.deb);
      if (this.held) return;                       // wait for the finger to lift
      if (last.isFinal) this.process(alts);
      else this.deb = setTimeout(() => this.process(alts), 1000);   // iPhone often never marks a result final
    };
    rec.onerror = e => {
      if (g !== this.gen) return;
      if (e.error === 'language-not-supported' && this.li < this.langs.length - 1) this.li++;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        if (gesture) { this.micOK = false; App.micDenied(); }
        else { this.wakeBroken = true; App.wakeUnavailable(); }   // browser wants a tap for every listen
      }
    };
    rec.onend = () => {
      if (g !== this.gen) return;
      this.running = false; this.rec = null;
      this.quickFails = Date.now() - t0 < 1000 ? this.quickFails + 1 : 0;
      if (this.quickFails > 5) { this.wakeBroken = true; App.wakeUnavailable(); }
      setTimeout(() => this.sync(), this.quickFails ? 800 : 250);
    };
    try { rec.start(); this.rec = rec; this.running = true; }
    catch { setTimeout(() => this.sync(), 400); }
  },
  process(alts) {
    this.halt(); this.latest = null;
    if (Voice.speaking) return;                                   // guard 1 again
    const clean = alts.map(norm).filter(t => t && !isEcho(t));    // guard 2
    showHeard(alts[0] + (clean.length ? '' : ' (ignored, my own voice)'));
    if (clean.length) App.onHeard(clean);
    this.sync();
  },
  /* Open the microphone for one instruction. */
  listen(mode, seconds) {
    this.mode = mode; clearTimeout(this.tmo);
    if (seconds) this.tmo = setTimeout(() => App.onSilence(mode), seconds * 1000);
    this.halt(); this.sync();
  },
  sleep() { this.mode = 'wake'; this.held = false; clearTimeout(this.tmo); this.halt(); this.sync(); },
  release() {             // finger lifted after hold-to-talk
    this.held = false;
    try { this.rec && this.rec.stop(); } catch { /* ignore */ }
    clearTimeout(this.deb); clearTimeout(this.tmo);
    if (this.latest) { const a = this.latest; this.deb = setTimeout(() => this.process(a), 700); }
    else this.tmo = setTimeout(() => App.onSilence('command'), 1800);
  }
};

/* ---------- 6. The fixed commands (guard 3) ---------- */
function parse(t) {
  t = t.replace(WAKE, ' ').replace(/\b(please|vibey)\b/g, ' ').replace(/\s+/g, ' ').trim();
  let m;
  if (/^(stop|cancel|halt|end)( (it|now|guiding|navigation|the route|route))?$/.test(t)) return { c: 'stop' };
  if (/^(take|bring|guide|get|walk) me (back )?(to )?(my )?home$|^(go|navigate|walk) (back )?home$/.test(t)) return { c: 'home' };
  if ((m = t.match(/^(?:take|bring|guide|get|walk) me to (?:the |a |an |my )?(.+)$/) ||
           t.match(/^(?:go|navigate|directions|walk) to (?:the |a |an |my )?(.+)$/))) return { c: 'go', place: m[1] };
  if (/^where am i( now)?$|^where are we$|^whats my location$/.test(t)) return { c: 'where' };
  if ((m = t.match(/^save (?:this|the|my) (?:place|location|spot)(?: as (?:my )?(.+))?$/))) return { c: 'save', name: m[1] || '' };
  if (/^(louder|volume up|speak up|speak louder)$/.test(t)) return { c: 'louder' };
  if (/^(quieter|quiet|volume down|softer|speak quieter)$/.test(t)) return { c: 'quieter' };
  if (/^(connect|reconnect)( (to )?(the |my )?(cap|vibey))?$/.test(t)) return { c: 'connect' };
  if (/^(help|what can i say)$/.test(t)) return { c: 'help' };
  return null;
}
const YES = /^(yes|yeah|yep|yup|yes please|correct|go|start|ok|okay|sure)$/;
const NO = /^(no|nope|no thanks|cancel|stop|wrong)$/;
const title = s => s.replace(/\b[a-z]/g, c => c.toUpperCase());

/* ---------- 7. Actions ---------- */
const Geo = {
  pos: null, heading: null, watching: false,
  watch() {
    if (this.watching || !navigator.geolocation) return;
    this.watching = true;
    navigator.geolocation.watchPosition(p => { this.pos = p.coords; }, () => { this.watching = false; },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  },
  now() {
    return new Promise((ok, no) => {
      if (this.pos) return ok(this.pos);
      if (!navigator.geolocation) return no();
      navigator.geolocation.getCurrentPosition(p => { this.pos = p.coords; ok(p.coords); }, no, { enableHighAccuracy: true, timeout: 12000 });
    });
  },
  compass() {
    window.addEventListener('deviceorientationabsolute', e => { if (e.alpha != null && this.src !== 'webkit') this.heading = (360 - e.alpha) % 360; });
    window.addEventListener('deviceorientation', e => {
      if (e.webkitCompassHeading != null) { this.src = 'webkit'; this.heading = e.webkitCompassHeading; }   // iPhone
      else if (e.absolute && e.alpha != null) this.heading = (360 - e.alpha) % 360;
    });
  }
};

const App = {
  pending: null,
  /* A cleaned-up phrase arrived from the microphone. */
  onHeard(clean) {
    const mode = Ears.mode;
    if (mode === 'wake') {
      const hit = clean.find(t => WAKE.test(t));
      if (!hit) return;                                 // not for us: stay asleep, say nothing
      const cmd = clean.map(parse).find(Boolean);       // "Hey Vibey, take me home" in one breath
      if (cmd) { Pulse.listening(); this.run(cmd); } else this.startListening(false);
    } else if (mode === 'command') {
      const cmd = clean.map(parse).find(Boolean);
      this.endListening();
      if (cmd) this.run(cmd);
      else { Pulse.error(); Voice.say('Sorry, I did not understand.'); }
    } else if (mode === 'confirm') {
      if (clean.some(t => YES.test(t))) this.answer(true);
      else if (clean.some(t => NO.test(t))) this.answer(false);
    }
  },
  onSilence(mode) {
    if (mode === 'command') { this.endListening(); Pulse.error(); Voice.say('I did not hear anything.'); }
    if (mode === 'confirm' && screen === 'confirm') this.answer(false, 'No answer, so I cancelled.');
  },
  startListening(held) {
    Voice.stop(); Voice.speaking = false;
    if (screen !== 'listening') this.back = screen === 'confirm' ? 'home' : screen;
    show('listening'); setStatus('Listening.');
    Sound.listenCue(); Pulse.listening();
    Ears.held = held;
    Ears.listen('command', held ? 0 : 7);
    if (!Ears.SR) { this.endListening(); Voice.say('Voice control does not work in this browser. Use the Buttons screen.'); }
  },
  endListening() {
    Sound.doneCue();
    if (screen === 'listening') show(this.back && this.back !== 'listening' ? this.back : 'home');
    Ears.sleep();                                        // guard 4: back to sleep
  },
  micDenied() { if (screen === 'listening') this.endListening(); Voice.say('The microphone is blocked. Allow it in Safari settings, or use the Buttons screen.'); },
  wakeUnavailable() {
    if (this.toldWake) return; this.toldWake = true;
    setStatus('Hey Vibey is not available in this browser. Hold the button to talk.');
  },

  run(cmd) {
    switch (cmd.c) {
      case 'go': return this.go(cmd.place);
      case 'home': return this.goHome();
      case 'where': return this.where();
      case 'stop': return this.stop();
      case 'save': return this.savePlace(cmd.name);
      case 'louder': case 'quieter': return this.loudness(cmd.c === 'louder' ? 1 : -1);
      case 'connect': return this.connect();
      case 'help': Pulse.ok(); return Voice.say('You can ask me to guide you to a place or home, ask where you are, save this place, stop, louder, quieter, or connect.');
    }
  },
  go(place) {
    place = norm(place);
    if (place === 'home') return this.goHome();
    const saved = S.places.find(p => norm(p.name) === place);
    // Step 1 has no map yet: every destination gets the same short practice route.
    this.propose({ name: saved ? saved.name : title(place), mins: 1, practice: true });
  },
  goHome() {
    const home = S.places.find(p => norm(p.name) === 'home');
    if (!home) { Pulse.error(); return Voice.say('Home is not saved yet. When you are at home, tell me: save this place as home.'); }
    this.propose({ name: 'Home', mins: 1, practice: true });
  },
  propose(dest) {
    if (Guide.on) Guide.end();
    this.pending = dest;
    $('#confirmPlace').textContent = dest.name;
    $('#confirmTime').textContent = `About ${dest.mins} minute${dest.mins === 1 ? '' : 's'} on foot` + (dest.practice ? ' (practice route)' : '');
    show('confirm'); Pulse.ok();
    Ears.mode = 'confirm';
    Voice.say(`${dest.name}. ${dest.practice ? 'Practice route, about' : 'About'} ${dest.mins} minute${dest.mins === 1 ? '' : 's'} on foot. Shall I start?`)
      .then(() => { if (screen === 'confirm') Ears.listen('confirm', 12); });
  },
  answer(yes, why) {
    Ears.sleep();
    const dest = this.pending; this.pending = null;
    if (yes && dest) return Guide.start(dest);
    show('home'); Pulse.stopped(); Voice.say(why || 'Cancelled.');
  },
  stop() {
    if (Guide.on) { Guide.end(); show('home'); Pulse.stopped(); return Voice.say('Stopped.', { now: true }); }
    if (screen === 'confirm') return this.answer(false);
    Cap.stop(); Voice.say('Nothing to stop.');
  },
  async where() {
    Pulse.ok(); setStatus('Finding where you are.');
    let c;
    try { c = await Geo.now(); } catch { Pulse.error(); return Voice.say('I cannot find your position. Check that location is allowed.'); }
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${c.latitude}&lon=${c.longitude}`, { headers: { 'Accept-Language': 'en' } });
      const a = (await r.json()).address || {};
      const road = a.road || a.pedestrian || a.footway || a.neighbourhood;
      const area = a.suburb || a.village || a.town || a.city_district || a.city;
      if (!road && !area) throw 0;
      Voice.say(`You are ${road ? 'on or near ' + road : 'in ' + area}${road && area ? ', ' + area : ''}.`);
    } catch {
      Voice.say(`I have your position, accurate to about ${Math.round(c.accuracy)} metres, but I could not look up the street name.`);
    }
  },
  async savePlace(name) {
    let c;
    try { c = await Geo.now(); } catch { Pulse.error(); return Voice.say('I cannot find your position, so I did not save it.'); }
    name = title(norm(name)) || 'Place ' + (S.places.length + 1);
    S.places = S.places.filter(p => norm(p.name) !== norm(name));
    S.places.push({ name, lat: c.latitude, lon: c.longitude }); save();
    Pulse.ok(); Voice.say(`Saved as ${name}.`);
    if (screen === 'settings') Settings.render();
    if (screen === 'pad') renderPadPlaces();
  },
  loudness(d) {
    const v = Math.min(5, Math.max(1, S.volume + d));
    const edge = v === S.volume; S.volume = v; save(); Pulse.ok();
    Voice.say(edge ? (d > 0 ? 'Already at the loudest.' : 'Already at the quietest.') : (d > 0 ? 'Louder.' : 'Quieter.'));
  },
  connect() {
    if (Guide.on) Guide.end();
    show('connect'); Pulse.ok();
    Voice.say('Connect your cap. Top button looks for the real cap. Bottom button uses the pretend cap.');
  }
};

/* ---------- 8. Guiding ----------
   Step 1 plays a short practice route so the screen, speech and pulses can be tried.
   Step 2 replaces this with a real route and the phone's compass.
   Safety rule: the app only ever gives a direction. It never says a road is safe to cross. */
const Guide = {
  on: false, timer: null, dest: null,
  practice: [
    { turn: null, m: 14 }, { turn: 'L', m: 12 }, { turn: 'R', m: 10 }
  ],
  start(dest) {
    this.on = true; this.dest = dest; this.leg = 0; this.left = this.practice[0].m; this.tick = 0;
    show('guiding'); this.cue('F');
    Voice.say(`Guiding to ${dest.name}. I only give direction. You decide when to cross.`).then(() => { if (this.on) Voice.say('Straight on.'); });
    Cap.send('N,1');
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { this.lock = l; }).catch(() => { });
    this.timer = setInterval(() => this.step(), 1000);
  },
  cue(d) {
    this.dir = d;
    $('#arrow').style.transform = `rotate(${{ F: 0, L: -90, R: 90, B: 180 }[d]}deg)`;
    $('#guideText').textContent = { F: 'Straight on', L: 'Turn left', R: 'Turn right', B: 'Turn around' }[d];
    ({ F: Pulse.straight, L: Pulse.left, R: Pulse.right, B: Pulse.around })[d]();
  },
  total() { return Math.round(this.left + this.practice.slice(this.leg + 1).reduce((s, l) => s + l.m, 0)); },
  step() {
    if (Voice.speaking && this.tick === 0) return;       // wait for the opening line
    this.tick++; this.left -= 1.3;
    $('#guideDist').textContent = Math.max(0, this.total()) + ' m';
    if (this.left <= 0) {
      this.leg++;
      const leg = this.practice[this.leg];
      if (!leg) return this.arrive();
      this.left = leg.m; this.turnAt = this.tick;
      this.cue(leg.turn);
      Voice.say(leg.turn === 'L' ? 'Turn left.' : 'Turn right.', { now: true });
    } else if (this.dir !== 'F' && this.tick - this.turnAt >= 3) { this.cue('F'); }
    else if (this.tick % 4 === 0) this.cue(this.dir);    // repeat the pulse so the direction is never lost
  },
  arrive() {
    const name = this.dest.name; this.end();
    $('#arrivedText').textContent = 'You have arrived at ' + name;
    show('arrived'); Pulse.arrived();
    Voice.say(`You have arrived at ${name}.`, { now: true }).then(() => sleep(2500)).then(() => { if (screen === 'arrived') show('home'); });
  },
  end() {
    this.on = false; clearInterval(this.timer); Cap.send('N,0');
    if (this.lock) { this.lock.release().catch(() => { }); this.lock = null; }
  }
};

/* ---------- 9. First run: welcome, then one permission at a time ---------- */
const Setup = {
  i: 0,
  steps: [
    {
      title: 'Microphone', button: 'Allow the microphone',
      say: 'First, the microphone, so you can talk to me. Tap the middle of the screen, then choose Allow.',
      run: () => new Promise(done => {
        if (!Ears.SR) return done('Voice control does not work in this browser. You can still use the buttons.');
        const r = new Ears.SR(); r.lang = 'en-IE'; let said = false;
        const fin = t => { if (said) return; said = true; try { r.abort(); } catch { /* ignore */ } done(t); };
        r.onstart = () => { Ears.micOK = true; setTimeout(() => fin('The microphone is on.'), 300); };
        r.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { Ears.micOK = false; fin('The microphone is blocked. You can still use the buttons.'); } };
        r.onend = () => fin(Ears.micOK ? 'The microphone is on.' : 'The microphone did not start. You can still use the buttons.');
        try { r.start(); } catch { fin('The microphone did not start. You can still use the buttons.'); }
      })
    },
    {
      title: 'Location', button: 'Allow location',
      say: 'Next, your location, so I can find routes. Tap the middle of the screen, then choose Allow.',
      run: () => Geo.now().then(() => { Geo.watch(); return 'Location is on.'; }, () => 'Location is blocked. I will not be able to guide you until it is allowed.')
    },
    {
      title: 'Compass', button: 'Allow the compass',
      say: 'Last, the compass, so I know which way you are facing. Tap the middle of the screen, then choose Allow.',
      run: async () => {
        const D = window.DeviceOrientationEvent;
        if (!D) return 'This device has no compass.';
        if (D.requestPermission) { try { if (await D.requestPermission() !== 'granted') return 'The compass is blocked.'; } catch { return 'The compass is blocked.'; } }
        Geo.compass(); store.set('compass', true); return 'The compass is on.';
      }
    }
  ],
  begin() {
    this.i = 0; show('setup');
    Voice.say('Welcome to Vibey. I need three permissions. I will ask for them one at a time.');
    this.ask();
  },
  ask() {
    const s = this.steps[this.i];
    $('#setupTitle').textContent = `Step ${this.i + 1} of 3: ${s.title}`;
    $('#setupBtn').textContent = s.button; this.busy = false;
    Voice.say(s.say);
  },
  async press(skip) {
    if (this.busy) return; this.busy = true;
    Voice.stop();
    const msg = skip ? 'Skipped.' : await this.steps[this.i].run();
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
    { k: 'speak', label: 'Spoken replies' },
    { k: 'wake', label: 'Listen for Hey Vibey' },
    { k: 'capSays', label: 'Pretend cap says motor names' }
  ],
  render() {
    $('#steppers').innerHTML = this.steppers.map(s => `<div class="step">
      <button data-step="${s.k}" data-d="-1" aria-label="${s.label} down">−</button>
      <p>${s.label}<b>${s.text(S[s.k])}</b></p>
      <button data-step="${s.k}" data-d="1" aria-label="${s.label} up">+</button></div>`).join('');
    $('#toggles').innerHTML = this.toggles.map(t =>
      `<button class="big toggle" data-toggle="${t.k}" aria-pressed="${S[t.k]}">${t.label}: ${S[t.k] ? 'On' : 'Off'}</button>`).join('');
    $('#placeList').innerHTML = S.places.length ? S.places.map((p, i) => `<div class="place"><span>${esc(p.name)}</span>
      <button data-go="${i}" aria-label="Go to ${esc(p.name)}">Go</button>
      <button class="alt" data-del="${i}" aria-label="Delete ${esc(p.name)}">Delete</button></div>`).join('') : '<p>No saved places yet.</p>';
    const c = Geo.pos;
    $('#check').innerHTML = [
      'Voice recognition: ' + (Ears.SR ? (Ears.micOK === false ? 'blocked' : Ears.micOK ? 'working' : 'not tried yet') : 'not in this browser'),
      'Hey Vibey: ' + (!Ears.SR || Ears.wakeBroken ? 'not available here' : S.wake ? 'on' : 'off'),
      'Speech out: ' + (window.speechSynthesis ? 'available' : 'not in this browser'),
      'GPS: ' + (c ? `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}, accurate to ${Math.round(c.accuracy)} m` : 'no position yet'),
      'Compass: ' + (Geo.heading == null ? 'no reading yet' : Math.round(Geo.heading) + '°'),
      'Bluetooth: ' + (navigator.bluetooth ? 'available' : 'not in this browser (step 3 needs the Bluefy browser on iPhone)')
    ].map(t => `<li>${esc(t)}</li>`).join('');
    $('#log').textContent = Cap.log.slice().reverse().join('\n') || 'Nothing sent yet.';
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
      Voice.say(`${t.label}, ${S[k] ? 'on' : 'off'}.`, { now: true }); this.render(); Ears.sync();
      $(`[data-toggle="${k}"]`).focus();
    } else if (b.dataset.go) { App.go(S.places[+b.dataset.go].name); }
    else if (b.dataset.del) {
      const [p] = S.places.splice(+b.dataset.del, 1); save(); Pulse.ok(); Voice.say(`Deleted ${p.name}.`, { now: true }); this.render();
    }
  }
};
function renderPadPlaces() {
  $('#padPlaces').innerHTML = S.places.filter(p => norm(p.name) !== 'home')
    .map(p => `<button class="big" data-place="${esc(p.name)}">Go to ${esc(p.name)}</button>`).join('');
}

/* ---------- 11. Wiring ---------- */
function gesture(fn) { return e => { Ears.inGesture = true; Sound.unlock(); Voice.unlock(); try { fn(e); } finally { setTimeout(() => { Ears.inGesture = false; }, 0); } }; }

$('#startBtn').addEventListener('click', gesture(() => {
  if (store.get('compass') && !(window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission)) Geo.compass();
  if (!S.setupDone) return Setup.begin();
  // Returning visit: reconnect by itself and go straight to Home.
  Geo.watch();
  if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission && store.get('compass'))
    DeviceOrientationEvent.requestPermission().then(r => { if (r === 'granted') Geo.compass(); }).catch(() => { });
  Cap.connect(S.cap === 'none' ? 'pretend' : S.cap === 'ble' ? 'pretend' : S.cap);
  show('home'); Pulse.ok();
  Ears.mode = 'wake';
  Voice.say(`Vibey is ready. ${Cap.kind === 'pretend' ? 'Pretend cap' : 'Cap'} connected. Hold the screen to talk${S.wake && Ears.SR ? ', or say Hey Vibey' : ''}.`);
}));

$('#setupBtn').addEventListener('click', gesture(() => Setup.press(false)));
$('#setupSkip').addEventListener('click', gesture(() => Setup.press(true)));

$('#scanBtn').addEventListener('click', gesture(() => {
  // Real Bluetooth arrives in step 3.
  Pulse.error();
  Voice.say('The real cap is not built yet. Bluetooth arrives in step three. Use the pretend cap for now.', { now: true });
}));
$('#pretendBtn').addEventListener('click', gesture(() => {
  Cap.connect('pretend'); show('home'); Pulse.ok(); Ears.mode = 'wake';
  Voice.say(`Pretend cap connected. You are on the home screen. Hold the screen to talk${S.wake && Ears.SR ? ', or say Hey Vibey' : ''}.`, { now: true });
}));

/* Hold to talk. A quick tap (or a VoiceOver double tap) also works: tap, then speak. */
{
  const b = $('#talkBtn'); let downAt = 0, down = false;
  b.addEventListener('pointerdown', gesture(e => {
    e.preventDefault(); down = true; downAt = Date.now();
    try { b.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    App.startListening(true);
  }));
  const up = () => {
    if (!down) return; down = false;
    if (Ears.mode !== 'command') return;
    if (Date.now() - downAt < 400) { Ears.held = false; clearTimeout(Ears.tmo); Ears.tmo = setTimeout(() => App.onSilence('command'), 7000); }
    else Ears.release();
  };
  b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  b.addEventListener('click', gesture(() => { if (Date.now() - downAt > 1500 && screen === 'home') App.startListening(false); }));
  b.addEventListener('contextmenu', e => e.preventDefault());
}
$('#listenCancel').addEventListener('click', gesture(() => { App.endListening(); Voice.say('Cancelled.'); }));
$('#yesBtn').addEventListener('click', gesture(() => App.answer(true)));
$('#noBtn').addEventListener('click', gesture(() => App.answer(false)));
$('#guideStop').addEventListener('click', gesture(() => App.stop()));
$('#arrivedBtn').addEventListener('click', gesture(() => show('home')));
$('#padBtn').addEventListener('click', gesture(() => { show('pad'); Voice.say('Buttons.', { now: true }); }));
$('#settingsBtn').addEventListener('click', gesture(() => { show('settings'); Voice.say('Settings.', { now: true }); }));
$$('[data-back]').forEach(b => b.addEventListener('click', gesture(() => { show('home'); Voice.say('Home.', { now: true }); })));
$('[data-s="pad"]').addEventListener('click', gesture(e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.cmd) App.run({ c: b.dataset.cmd, name: '' });
  if (b.dataset.place) App.go(b.dataset.place);
}));
$('#goForm').addEventListener('submit', gesture(e => { e.preventDefault(); const v = $('#goText').value.trim(); if (v) { $('#goText').value = ''; App.go(v); } }));
$('[data-s="settings"]').addEventListener('click', gesture(e => Settings.click(e)));
$('#saveForm').addEventListener('submit', gesture(e => { e.preventDefault(); App.savePlace($('#saveName').value); $('#saveName').value = ''; }));
$('#rerun').addEventListener('click', gesture(() => Setup.begin()));
$('#testPulses').addEventListener('click', gesture(async () => {
  for (const d of ['L', 'FL', 'F', 'FR', 'R', 'ALL']) { Voice.stop(); Cap.pulse(d, 1, 300); await sleep(1400); }
}));

document.addEventListener('visibilitychange', () => Ears.sync());
if (window.speechSynthesis) speechSynthesis.getVoices();     // warm up the voice list
renderTop();
window.Vibey = { S, Voice, Ears, Cap, App, Guide, parse, isEcho, norm, WAKE };   // for testing in the console
