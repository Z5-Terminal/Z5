// Replay Z5 calibration recordings through the sound counter, offline.
//
//   node scripts/replay-calibration.mjs recording.wav [more.wav …] [--all]
//
// Each WAV is one that the Counter's "Calibration" drill shared. Its
// trailing "z5cl" chunk says the sensitivity used and the real number the
// person entered. This prints what public/sound-counter-worklet.js counts
// now, next to that real number and what the phone counted at the time.
// --all also tries every sensitivity. Nothing is uploaded or saved.
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workletSource = fs.readFileSync(path.join(root, "public/sound-counter-worklet.js"), "utf8");
const levels = Object.fromEntries(
  [...fs.readFileSync(path.join(root, "src/soundCounter.js"), "utf8")
    .match(/const THRESHOLD = \{([^}]*)\}/)[1]
    .matchAll(/(\w+):\s*([\d.]+)/g)].map(([, name, value]) => [name, Number(value)]),
);
const BLOCK = 128; // the browser's render quantum

function readWav(file) {
  const d = fs.readFileSync(file);
  if (d.toString("ascii", 0, 4) !== "RIFF" || d.toString("ascii", 8, 12) !== "WAVE") throw new Error("not a WAV file");
  let sampleRate = 48000, data = null, info = {};
  for (let p = 12; p + 8 <= d.length;) {
    const id = d.toString("ascii", p, p + 4), size = d.readUInt32LE(p + 4);
    if (id === "fmt ") {
      if (d.readUInt16LE(p + 8) !== 1 || d.readUInt16LE(p + 10) !== 1 || d.readUInt16LE(p + 22) !== 16) throw new Error("expected 16-bit mono PCM");
      sampleRate = d.readUInt32LE(p + 12);
    } else if (id === "data") data = d.subarray(p + 8, p + 8 + size);
    else if (id === "z5cl") info = JSON.parse(d.toString("ascii", p + 8, p + 8 + size));
    p += 8 + size + (size % 2);
  }
  if (!data) throw new Error("no audio in file");
  const samples = new Float32Array(data.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2) / 32767;
  return { sampleRate, samples, info };
}

// Runs the worklet as the browser would: one 128-sample block at a time.
function count(samples, sampleRate, threshold) {
  const hits = [];
  const scope = { sampleRate, currentTime: 0, Math, Float32Array, Int16Array, Array };
  scope.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: (m) => { if (m.type === "hit") hits.push(m.frame); } }; } };
  let Processor;
  scope.registerProcessor = (_, cls) => { Processor = cls; };
  vm.createContext(scope);
  vm.runInContext(workletSource, scope);
  const node = new Processor({ processorOptions: { threshold, recordSeconds: 0 } });
  for (let f = 0; f + BLOCK <= samples.length; f += BLOCK) {
    scope.currentTime = f / sampleRate;
    node.process([[samples.subarray(f, f + BLOCK)]]);
  }
  return hits.map((f) => f / sampleRate);
}

const args = process.argv.slice(2);
const all = args.includes("--all");
const files = args.filter((a) => a !== "--all");
if (!files.length) { console.log("usage: node scripts/replay-calibration.mjs recording.wav [more.wav …] [--all]"); process.exit(1); }
for (const file of files) {
  try {
    const { sampleRate, samples, info } = readWav(file);
    const used = info.sensitivity || "medium";
    console.log(`${path.basename(file)}  (${(samples.length / sampleRate).toFixed(1)} s, real ${info.real ?? "?"}, phone counted ${info.count ?? "?"} at ${used})`);
    for (const name of all ? Object.keys(levels) : [used]) {
      const times = count(samples, sampleRate, levels[name] ?? info.threshold);
      console.log(`  ${name.padEnd(6)} counts ${String(times.length).padStart(3)}  at ${times.map((t) => t.toFixed(2)).join(" ")} s`);
    }
  } catch (e) {
    console.log(`${path.basename(file)}: ${e.message}`);
  }
}
