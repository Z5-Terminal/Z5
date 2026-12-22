// Z5 :: count loud, sharp sounds through the microphone (trial).
// Detection happens on the device in public/sound-counter-worklet.js;
// nothing is recorded, stored or sent.
import { useCallback, useEffect, useRef, useState } from "react";

// Peak level (0–1) a sound must reach at each sensitivity.
const THRESHOLD = { low: 0.6, medium: 0.3, high: 0.12 };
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
// touched() must be called on every touch of the screen: it ignores the
// sound the finger makes, and wakes the audio if the phone suspended it.
export function useSoundCounter({ active, sensitivity, onHit }) {
  const [status, setStatus] = useState("off");
  const session = useRef(null);
  const hit = useRef(onHit);
  hit.current = onHit;

  useEffect(() => {
    if (!active) { setStatus("off"); return; }
    if (!soundCountingSupported()) { setStatus("error"); return; }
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
        const node = new AudioWorkletNode(ctx, "z5-sound-counter", {
          numberOfOutputs: 1,
          processorOptions: { threshold: THRESHOLD[sensitivity] ?? THRESHOLD.medium },
        });
        node.port.onmessage = () => { if (!done) hit.current(); };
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
  }, [active, sensitivity]);

  const touched = useCallback(() => {
    if (!session.current) return;
    session.current.node.port.postMessage({ muteFor: 0.2 });
    session.current.ctx.resume().catch(() => {});
  }, []);

  return { status, touched };
}
