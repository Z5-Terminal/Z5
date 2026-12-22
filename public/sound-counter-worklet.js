// Z5 :: sound counter — posts one message per loud, sharp sound.
// Runs on the audio thread (loaded by src/soundCounter.js). Audio is
// looked at one block at a time and dropped, except in a calibration
// drill (recordSeconds > 0), when it is also handed to the page.

const FOLLOW_S = 0.08;     // how fast the remembered loudness fades
const HOLD_S = 0.11;       // shortest gap between two counted sounds
const LOOKBACK = 4;        // blocks (~11 ms) a sound has to rise within
const RISE = 2;            // times louder than what is still ringing
const ABOVE_NOISE = 6;     // times louder than the steady background
const CHUNK = 4096;        // samples per recorded chunk
const HIGHPASS_HZ = 200;   // ignore wind rumble and handling thumps

class SoundCounter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.threshold = options.processorOptions.threshold;
    this.a = Math.exp((-2 * Math.PI * HIGHPASS_HZ) / sampleRate);
    this.x1 = 0;
    this.y1 = 0;
    this.env = 0;
    this.history = new Array(LOOKBACK).fill(0);
    this.noise = 0;
    this.holdUntil = currentTime + 0.3; // skip the microphone's start-up click
    this.frame = 0; // samples seen so far
    this.recordLeft = Math.round((options.processorOptions.recordSeconds || 0) * sampleRate);
    this.chunk = this.recordLeft ? new Int16Array(CHUNK) : null;
    this.filled = 0;
    this.port.onmessage = (e) => {
      if (!e.data.muteFor) return;
      this.holdUntil = Math.max(this.holdUntil, currentTime + e.data.muteFor);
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

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.chunk) this.record(ch);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < ch.length; i++) {
      const y = this.a * (this.y1 + ch[i] - this.x1);
      this.x1 = ch[i];
      this.y1 = y;
      sum += y * y;
      const v = Math.abs(y);
      if (v > peak) peak = v;
    }
    const dt = ch.length / sampleRate;
    const before = this.history.shift(); // loudness LOOKBACK blocks ago
    if (
      currentTime >= this.holdUntil &&
      peak > this.threshold &&
      peak > before * RISE &&
      peak > this.noise * ABOVE_NOISE
    ) {
      this.holdUntil = currentTime + HOLD_S;
      this.port.postMessage({ type: "hit", frame: this.frame });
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
