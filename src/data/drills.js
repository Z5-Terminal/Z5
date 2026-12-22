// Z5 :: Counter drills — one row per timed count, private to its owner.
//
// Saved on the device first, then synced to counter_drills. Drills are
// often run with poor reception, so ending one must never depend on the
// network (or on the table existing yet): unsynced rows stay marked
// `dirty` and are retried on the next sync.
import { supabase } from "../supabase";

const BUCKET = "drill-photos";
const TABLE = "counter_drills";
const PAGE = 1000; // PostgREST's default row cap
const MAX_PHOTO_EDGE = 2000;
const FIELDS = ["id", "day", "started_at", "duration_ms", "count", "name", "notes", "photos"];

const cacheKey = (userId) => `z5-counter-drills:${userId}`;

function readCache(userId) {
  try {
    const rows = JSON.parse(localStorage.getItem(cacheKey(userId)));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

function writeCache(userId, rows) {
  try { localStorage.setItem(cacheKey(userId), JSON.stringify(rows)); return true; }
  catch { return false; }
}

// randomUUID needs a secure context and iOS 15.4+; the id column is a uuid.
function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// The calendar day on this device's clock, e.g. "2026-12-22".
export function localDay(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function listLocalDrills(userId) {
  return readCache(userId)
    .filter((r) => !r.deleted)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

// Returns the new drill, or null when the device refused to store it.
export function addDrill(userId, { startedAt, endedAt, count }) {
  const drill = {
    id: newId(),
    day: localDay(startedAt),
    started_at: new Date(startedAt).toISOString(),
    duration_ms: Math.max(0, Math.round(endedAt - startedAt)),
    count,
    name: "",
    notes: "",
    photos: [],
    dirty: newId(),
  };
  return writeCache(userId, [drill, ...readCache(userId)]) ? drill : null;
}

export function updateDrill(userId, id, patch) {
  return writeCache(userId, readCache(userId).map((r) => (r.id === id ? { ...r, ...patch, dirty: newId() } : r)));
}

export function deleteDrill(userId, id) {
  return updateDrill(userId, id, { deleted: true });
}

// Push local changes, then pull. Runs one at a time so two triggers can't
// interleave. Resolves to { error } — local data is intact either way.
let queue = Promise.resolve();
export function syncDrills(userId) {
  const run = queue.then(() => doSync(userId)).catch((error) => ({ error }));
  queue = run;
  return run;
}

async function doSync(userId) {
  for (const row of readCache(userId).filter((r) => r.dirty)) {
    if (row.deleted) {
      if (row.photos?.length) {
        const { error } = await supabase.storage.from(BUCKET).remove(row.photos);
        if (error) return { error };
      }
      const { error } = await supabase.from(TABLE).delete().eq("id", row.id);
      if (error) return { error };
      writeCache(userId, readCache(userId).filter((r) => r.id !== row.id));
      continue;
    }
    const payload = { user_id: userId };
    for (const f of FIELDS) payload[f] = row[f];
    const { error } = await supabase.from(TABLE).upsert(payload, { onConflict: "id" });
    if (error) return { error };
    // Still dirty if it was edited again while this was in flight.
    writeCache(userId, readCache(userId).map((r) => (r.id === row.id && r.dirty === row.dirty ? { ...r, dirty: null } : r)));
  }

  const { data, error } = await supabase
    .from(TABLE)
    .select(FIELDS.join(","))
    .eq("user_id", userId)
    .order("started_at", { ascending: false })
    .limit(PAGE);
  if (error) return { error };
  let remote = data || [];
  // A full page may cut its oldest day short; drop it over a wrong total.
  if (remote.length === PAGE) {
    const last = remote[PAGE - 1].day;
    remote = remote.filter((r) => r.day !== last);
  }
  const pending = readCache(userId).filter((r) => r.dirty);
  const pendingIds = new Set(pending.map((r) => r.id));
  writeCache(userId, [...pending, ...remote.filter((r) => !pendingIds.has(r.id))]);
  return { error: null };
}

// ── Photos (private bucket, <user id>/<drill id>/<photo id>.jpg) ─────

// Phone photos are several MB; shrink them while keeping writing legible.
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode_failed"))), "image/jpeg", 0.85);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadDrillPhoto(userId, drillId, file) {
  try {
    const blob = await shrink(file);
    const path = `${userId}/${drillId}/${newId()}.jpg`;
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(path, blob, { contentType: "image/jpeg", cacheControl: "3600" });
    return error ? { error } : { path };
  } catch (error) { return { error }; }
}

export async function removeDrillPhoto(path) {
  return supabase.storage.from(BUCKET).remove([path]);
}

export async function drillPhotoUrl(path) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60 * 60);
  return error ? null : data?.signedUrl || null;
}
