// Z5 :: count loud, sharp sounds through the microphone (trial).
// Detection happens on the device in public/sound-counter-worklet.js;
// sound is dropped as it is checked. Only a calibration drill keeps it, in
// memory, until the person shares or deletes it. Nothing is uploaded.
import { useCallback, useEffect, useRef, useState } from "react";

// Peak level (0–1) a sound must reach at each sensitivity; the worklet
// also wants most of that loudness held for its first 40 ms. Check a
// change against calibration recordings: scripts/replay-calibration.mjs.
const THRESHOLD = { low: 0.6, medium: 0.3, high: 0.12 };
export const MAX_RECORD_SECONDS = 180;
export const SENSITIVITIES = Object.keys(THRESHOLD);

// The browser's voice clean-up would flatten exactly the sounds we want.
const CONSTRAINTS = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
};

export const soundCountingSupported = () =>
  typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";

const stopStream = (stream) => stream.getTracks().forEach((track) => track.stop());

// Ask for the microphone up front, so the prompt never lands mid-drill.
export async function requestMicrophone() {
  try { stopStream(await navigator.mediaDevices.getUserMedia(CONSTRAINTS)); return true; }
  catch { return false; }
}

// Listens while `active`. status: "off" | "starting" | "listening" | "error".
// With `record`, the drill is also recorded (recording: "off" | "on" |
// "full"); takeRecording() hands it over, or null when there is none.
// touched() must be called on every touch of the screen: it ignores the
// sound the finger makes, and wakes the audio if the phone suspended it.
export function useSoundCounter({ active, sensitivity, record, onHit }) {
  const [status, setStatus] = useState("off");
  const [recording, setRecording] = useState("off");
  const session = useRef(null);
  const tape = useRef(null);
  const hit = useRef(onHit);
  hit.current = onHit;

  useEffect(() => {
    if (!active) { setStatus("off"); return; }
    if (!soundCountingSupported()) { setStatus("error"); return; }
    tape.current = null;
    setRecording("off");
    let done = false;
    let stream = null;
    setStatus("starting");
    const ctx = new AudioContext();
    const update = () => {
      if (done || !session.current) return;
      setStatus(ctx.state === "running" ? "listening" : "starting");
    };
    // Coming back to the app after a call or a locked screen.
    const wake = () => { if (document.visibilityState === "visible") ctx.resume().catch(() => {}); };
    ctx.addEventListener("statechange", update);
    document.addEventListener("visibilitychange", wake);
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia(CONSTRAINTS);
        if (done) { stopStream(stream); return; }
        stream.getAudioTracks()[0].addEventListener("ended", () => { if (!done) setStatus("error"); });
        await ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}sound-counter-worklet.js`);
        if (done) return;
        const threshold = THRESHOLD[sensitivity] ?? THRESHOLD.medium;
        const node = new AudioWorkletNode(ctx, "z5-sound-counter", {
          numberOfOutputs: 1,
          processorOptions: { threshold, recordSeconds: record ? MAX_RECORD_SECONDS : 0 },
        });
        if (record) {
          tape.current = { sampleRate: ctx.sampleRate, sensitivity, threshold, chunks: [], hits: [], mutes: [] };
          setRecording("on");
        }
        node.port.onmessage = ({ data }) => {
          if (done) return;
          const rec = tape.current;
          if (data.type === "hit") { if (rec) rec.hits.push(data.frame); hit.current(); }
          else if (data.type === "mute") { if (rec) rec.mutes.push([data.frame, data.seconds]); }
          else if (data.type === "audio") { if (rec) rec.chunks.push(data.samples); }
          else if (data.type === "full") setRecording("full");
        };
        // The node's output is silence; connecting it keeps it running.
        ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination);
        session.current = { ctx, node };
        ctx.resume().catch(() => {});
        update();
      } catch {
        if (!done) setStatus("error");
      }
    })();
    return () => {
      done = true;
      session.current = null;
      ctx.removeEventListener("statechange", update);
      document.removeEventListener("visibilitychange", wake);
      if (stream) stopStream(stream);
      ctx.close().catch(() => {});
    };
  }, [active, sensitivity, record]);

  const touched = useCallback(() => {
    if (!session.current) return;
    session.current.node.port.postMessage({ muteFor: 0.2 });
    session.current.ctx.resume().catch(() => {});
  }, []);

  const takeRecording = useCallback(() => {
    const rec = tape.current;
    tape.current = null;
    return rec && rec.chunks.length ? rec : null;
  }, []);

  return { status, recording, touched, takeRecording };
}

// ── Calibration recordings ──────────────────────────────────────────

// Finished recordings by drill id. Memory only, so closing or refreshing
// the app drops them; only the last few are kept because each is several MB.
const KEEP = 3;
const recordings = new Map();

export function keepRecording(drillId, rec) {
  recordings.set(drillId, rec);
  while (recordings.size > KEEP) recordings.delete(recordings.keys().next().value);
}
export const getRecording = (drillId) => recordings.get(drillId) || null;
export const dropRecording = (drillId) => { recordings.delete(drillId); };

// 16-bit mono WAV: uncompressed, so replaying it through the detector gives
// what the phone heard. `info` goes in a trailing "z5cl" chunk, which audio
// players skip.
export function recordingToWav(rec, info = {}) {
  const samples = rec.chunks.reduce((n, c) => n + c.length, 0);
  const { chunks, ...details } = rec;
  let json = JSON.stringify({ ...details, ...info });
  if (json.length % 2) json += " "; // chunks are word-aligned; the JSON is ASCII
  const dataBytes = samples * 2;
  const head = new DataView(new ArrayBuffer(44));
  const text = (view, at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(head, 0, "RIFF");
  head.setUint32(4, 36 + dataBytes + 8 + json.length, true);
  text(head, 8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); // PCM
  head.setUint16(22, 1, true); // mono
  head.setUint32(24, rec.sampleRate, true);
  head.setUint32(28, rec.sampleRate * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  text(head, 36, "data");
  head.setUint32(40, dataBytes, true);
  const tail = new DataView(new ArrayBuffer(8 + json.length));
  text(tail, 0, "z5cl");
  tail.setUint32(4, json.length, true);
  text(tail, 8, json);
  return new Blob([head, ...chunks, tail], { type: "audio/wav" });
}

// Share sheet on phones, a download elsewhere. Resolves to false when it
// failed; closing the share sheet is not a failure.
export async function shareFile(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { return e.name === "AbortError"; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
