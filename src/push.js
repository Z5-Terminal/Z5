// Z5 :: phone notifications for this device
// The browser gives each device a private address (a "subscription"); we store
// it in Supabase and the `push` edge function sends to it.
import { supabase } from "./supabase";

const BASE = import.meta.env.BASE_URL;

// "ok" | "install" (iPhone/iPad: only works from the Home Screen) | "unsupported"
export function pushSupport() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone === true
    || window.matchMedia("(display-mode: standalone)").matches;
  if (ios && !installed) return "install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return "unsupported";
  }
  return "ok";
}

async function currentSubscription() {
  if (pushSupport() !== "ok") return null;
  const reg = await navigator.serviceWorker.getRegistration(BASE);
  return (await reg?.pushManager.getSubscription()) || null;
}

// "on" | "off" | "blocked"
export async function pushState() {
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await currentSubscription()) ? "on" : "off";
}

function keyBytes(base64url) {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Call straight from a tap: iPhones ignore the permission request otherwise.
export async function enablePush(lang) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "blocked" : "off";

  await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE });
  const reg = await navigator.serviceWorker.ready;
  const { data, error } = await supabase.functions.invoke("push", { method: "GET" });
  if (error) throw error;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(data.publicKey),
  });
  const { keys } = sub.toJSON();
  const { error: saveError } = await supabase.rpc("push_save", {
    p_endpoint: sub.endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_lang: lang,
  });
  if (saveError) {
    await sub.unsubscribe();
    throw saveError;
  }
  return "on";
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  // Unsubscribing alone silences this device, even if the row stays behind:
  // the push service then rejects it and the sender deletes it.
  await Promise.all([
    sub.unsubscribe(),
    supabase.rpc("push_remove", { p_endpoint: sub.endpoint }),
  ]);
}

// On app start and language change. A device still registered to somebody else
// (they never logged out) is switched off rather than handed over.
export async function syncPush(lang) {
  const sub = await currentSubscription();
  if (!sub) return;
  const { data, error } = await supabase.rpc("push_sync", { p_endpoint: sub.endpoint, p_lang: lang });
  if (!error && data === false) await sub.unsubscribe();
}

// ── Opening the app from a notification ──────────────────────────────
// Notifications link to #/open/missions. Calls back with the tab to show.
const OPEN_TABS = ["missions"];

function tabFromUrl(url) {
  const tab = String(url).match(/#\/open\/([a-z]+)$/)?.[1];
  return OPEN_TABS.includes(tab) ? tab : null;
}

export function listenForOpen(onOpen) {
  const fromHash = () => {
    const tab = tabFromUrl(window.location.hash);
    if (!tab) return;
    window.history.replaceState({}, "", window.location.pathname + window.location.search);
    onOpen(tab);
  };
  const fromWorker = (e) => {
    const tab = tabFromUrl(e.data?.z5Open || "");
    if (tab) onOpen(tab);
  };
  fromHash();
  window.addEventListener("hashchange", fromHash);
  navigator.serviceWorker?.addEventListener("message", fromWorker);
  return () => {
    window.removeEventListener("hashchange", fromHash);
    navigator.serviceWorker?.removeEventListener("message", fromWorker);
  };
}
