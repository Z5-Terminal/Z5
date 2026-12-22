// Z5 :: push sender (Supabase Edge Function, deployed with verify_jwt off)
//
//   GET          → { publicKey } the browser needs to subscribe
//   POST { id }  → sends one queued notification to its devices
//
// The database queues a notification and calls this with its random id.
// Claiming an id deletes it, so an outside caller can neither guess one nor
// replay one. The text is generic on purpose: it passes through Apple and
// Google and shows on lock screens, so no names, places or message content.
import webpush from "npm:web-push@3.6.7";

const APP_URL = "https://z5-terminal.github.io/Z5/";
const DB_URL = Deno.env.get("SUPABASE_URL")!;

const TEXT: Record<string, Record<string, [string, string]>> = {
  mission: {
    he: ["משימה חדשה", "שובצת למשימה. הפרטים ב-Z5."],
    en: ["New mission", "You've been assigned. Open Z5 for details."],
  },
  task: {
    he: ["מטלה חדשה", "קיבלת מטלה. הפרטים ב-Z5."],
    en: ["New task", "You've been assigned. Open Z5 for details."],
  },
  announcement: {
    he: ["הודעה חדשה", "ההודעה מחכה ב-Z5."],
    en: ["New announcement", "Open Z5 to read it."],
  },
  test: {
    he: ["ההתראות פועלות", "משימות והודעות חדשות יגיעו לכאן."],
    en: ["Notifications are on", "New missions and announcements will arrive here."],
  },
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

// Newer projects have named secret keys; older ones the service_role JWT.
function dbHeaders(): Record<string, string> {
  let key = "";
  try { key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; } catch { /* fall through */ }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) return { ...headers, apikey: key };
  key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return { ...headers, apikey: key, Authorization: `Bearer ${key}` };
}

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${DB_URL}/rest/v1/rpc/${name}`, {
    method: "POST", headers: dbHeaders(), body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : await res.json();
}

type Keys = { publicKey: string; privateKey: string };
let keys: Keys | null = null;
async function getKeys(): Promise<Keys> {
  if (keys) return keys;
  let stored = await rpc("push_keys", {});
  if (!stored) stored = await rpc("push_keys", { p_new: JSON.stringify(webpush.generateVAPIDKeys()) });
  keys = JSON.parse(stored);
  return keys!;
}

type Target = { kind: string; endpoint: string; p256dh: string; auth: string; lang: string };

async function send(t: Target, vapid: Keys): Promise<number> {
  const [title, body] = (TEXT[t.kind] || TEXT.test)[t.lang === "en" ? "en" : "he"];
  // Declarative Web Push (Safari 18.4+) shows this without any code running;
  // everywhere else public/sw.js reads the same JSON.
  const payload = JSON.stringify({
    web_push: 8030,
    notification: {
      title, body,
      lang: t.lang,
      dir: t.lang === "en" ? "ltr" : "rtl",
      navigate: t.kind === "test" ? APP_URL : `${APP_URL}#/open/missions`,
    },
  });
  const req = webpush.generateRequestDetails(
    { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
    payload,
    { TTL: 86400, urgency: "high", vapidDetails: { subject: APP_URL, ...vapid } },
  );
  const headers = { ...req.headers } as Record<string, string>;
  delete headers["Content-Length"];
  const res = await fetch(req.endpoint, { method: "POST", headers, body: req.body, redirect: "error" });
  if (!res.ok) console.warn("push rejected", new URL(t.endpoint).host, res.status, await res.text());
  else await res.body?.cancel();
  return res.status;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    if (req.method === "GET") return json({ publicKey: (await getKeys()).publicKey });
    if (req.method !== "POST") return json({ error: "method" }, 405);

    const { id } = await req.json().catch(() => ({}));
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return json({ error: "bad id" }, 400);

    const vapid = await getKeys();
    const targets: Target[] = await rpc("push_claim", { p_id: id });
    const results = await Promise.allSettled(targets.map((t) => send(t, vapid)));
    // 404 / 410: the app was removed or permission was withdrawn.
    const gone = targets
      .filter((_, i) => { const r = results[i]; return r.status === "fulfilled" && (r.value === 404 || r.value === 410); })
      .map((t) => t.endpoint);
    if (gone.length) await rpc("push_drop", { p_endpoints: gone });
    const sent = results.filter((r) => r.status === "fulfilled" && r.value < 300).length;
    for (const r of results) if (r.status === "rejected") console.error("push failed", r.reason);
    return json({ sent, failed: targets.length - sent });
  } catch (e) {
    console.error(e);
    return json({ error: "internal" }, 500);
  }
});
