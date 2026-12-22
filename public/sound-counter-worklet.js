// Z5 :: sound counter — posts one message per loud, sharp sound.
// Runs on the audio thread (loaded by src/soundCounter.js). Audio is
// looked at one block at a time and dropped, except in a calibration
// drill (recordSeconds > 0), when it is also handed to the page.
//
// A sound is counted in two steps. It becomes a candidate when it jumps
// above the sensitivity's level, well above what came before. CONFIRM_S
// later it is counted only if it was also
//   - sharp: it starts with a treble crackle, as a shot right next to the
//     phone does. A knock, or somebody else's shot further along the
//     line, starts with a smooth low push instead, however loud it gets;
//   - big: it stayed loud for all of CONFIRM_S, as a shot does, rather
//     than dying out at once like a click, a bolt or a dropped case.
// Tuned on calibration recordings: replay one through this file to check.

const FOLLOW_S = 0.08;     // how fast the remembered loudness fades
const HOLD_S = 0.11;       // shortest gap between two counted sounds
const LOOKBACK = 4;        // blocks (~11 ms) a sound has to rise within
const RISE = 2;            // times louder than what is still ringing
const ABOVE_NOISE = 6;     // times louder than the steady background
const CHUNK = 4096;        // samples per recorded chunk
const HIGHPASS_HZ = 200;   // ignore wind rumble and handling thumps

const TREBLE_HZ = 3000;      // "treble" for the sharpness check
const ATTACK_S = 0.003;      // the attack: the 3 ms before the jump. Not the jump
                             // itself: every loud bang is treble from there on
const SHARP = 0.5;           // treble share of the attack (on two recordings, low and
                             // medium: own shots 0.55 and up, others' 0.46 and down)
const CONFIRM_S = 0.04;      // how long a sound must stay loud
const SUSTAIN = 0.8;         // its loudness over CONFIRM_S, as a share of the level

class SoundCounter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.threshold = options.processorOptions.threshold;
    this.a = Math.exp((-2 * Math.PI * HIGHPASS_HZ) / sampleRate);
    this.x1 = 0;
    this.y1 = 0;
    // Treble: two first-order high-passes in a row, on the raw input.
    this.b = Math.exp((-2 * Math.PI * TREBLE_HZ) / sampleRate);
    this.s1 = 0; // first stage's last output
    this.s2 = 0; // second stage's last output
    // The last few dozen ms of both signals, so a candidate's attack can
    // be measured once it is complete.
    this.attack = Math.round(ATTACK_S * sampleRate);
    this.confirm = Math.round(CONFIRM_S * sampleRate);
    let size = 1;
    while (size < this.confirm + this.attack + 256) size *= 2;
    this.ringY = new Float32Array(size);
    this.ringT = new Float32Array(size);
    this.mask = size - 1;
    this.pending = null; // the candidate being confirmed
    this.env = 0;
    this.history = new Array(LOOKBACK).fill(0);
    this.noise = 0;
    this.holdUntil = currentTime + 0.3; // skip the microphone's start-up click
    this.muteUntil = this.holdUntil;    // the part of that a click can't lift
    this.frame = 0; // samples seen so far
    this.recordLeft = Math.round((options.processorOptions.recordSeconds || 0) * sampleRate);
    this.chunk = this.recordLeft ? new Int16Array(CHUNK) : null;
    this.filled = 0;
    this.port.onmessage = (e) => {
      if (!e.data.muteFor) return;
      this.muteUntil = Math.max(this.muteUntil, currentTime + e.data.muteFor);
      this.holdUntil = Math.max(this.holdUntil, this.muteUntil);
      this.pending = null; // a finger heard just before its touch arrived
      this.port.postMessage({ type: "mute", frame: this.frame, seconds: e.data.muteFor });
    };
  }

  record(ch) {
    for (let i = 0; i < ch.length && this.recordLeft > 0; i++) {
      this.chunk[this.filled++] = Math.round(Math.max(-1, Math.min(1, ch[i])) * 32767);
      this.recordLeft--;
      if (this.filled === CHUNK || this.recordLeft === 0) {
        const samples = this.chunk.slice(0, this.filled);
        this.port.postMessage({ type: "audio", samples }, [samples.buffer]);
        this.filled = 0;
      }
    }
    if (this.recordLeft === 0) {
      this.chunk = null;
      this.port.postMessage({ type: "full" });
    }
  }

  // Treble share of the attack that leads up to frame `at`, read from the ring.
  sharpness(at) {
    let all = 0;
    let treble = 0;
    for (let f = at - this.attack; f < at; f++) {
      const y = this.ringY[f & this.mask];
      const t = this.ringT[f & this.mask];
      all += y * y;
      treble += t * t;
    }
    return all > 0 ? Math.sqrt(treble / all) : 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.chunk) this.record(ch);
    let peak = 0;
    let sum = 0;
    let jump = -1; // first sample above the level in this block
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i];
      const y = this.a * (this.y1 + x - this.x1);
      const s1 = this.b * (this.s1 + x - this.x1);
      const s2 = this.b * (this.s2 + s1 - this.s1);
      this.x1 = x;
      this.y1 = y;
      this.s1 = s1;
      this.s2 = s2;
      const f = (this.frame + i) & this.mask;
      this.ringY[f] = y;
      this.ringT[f] = s2;
      sum += y * y;
      const v = Math.abs(y);
      if (v > peak) peak = v;
      if (jump < 0 && v > this.threshold) jump = i;
    }
    const dt = ch.length / sampleRate;
    const before = this.history.shift(); // loudness LOOKBACK blocks ago
    if (
      !this.pending &&
      currentTime >= this.holdUntil &&
      peak > this.threshold &&
      peak > before * RISE &&
      peak > this.noise * ABOVE_NOISE
    ) {
      this.holdUntil = currentTime + HOLD_S;
      this.pending = { frame: this.frame, jump: this.frame + jump, sum: 0, seen: 0 };
    }
    const p = this.pending;
    if (p) {
      p.sum += sum;
      p.seen += ch.length;
      if (p.seen >= this.confirm) {
        this.pending = null;
        const level = Math.sqrt(p.sum / p.seen);
        if (level < this.threshold * SUSTAIN) {
          // Only a click, and it is over: forget it, so it can't hide a
          // real shot right behind it. A touch's mute still stands.
          this.holdUntil = this.muteUntil;
          this.env = 0;
          this.history.fill(0);
        } else if (this.sharpness(p.jump) >= SHARP) {
          this.port.postMessage({ type: "hit", frame: p.frame });
        }
      }
    }
    this.env = Math.max(peak, this.env * Math.exp(-dt / FOLLOW_S));
    this.history.push(this.env);
    // Background: rises slowly so single bangs barely move it.
    const rms = Math.sqrt(sum / ch.length);
    this.noise += (Math.min(rms, this.noise * 4 + 0.001) - this.noise) * (dt / 1.5);
    this.frame += ch.length;
    return true;
  }
}

registerProcessor("z5-sound-counter", SoundCounter);
