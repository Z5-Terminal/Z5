// Z5 :: Counter — start a drill, tap to count, end it. Every drill is
// saved with its time and count, summed per day, and can carry notes and
// photos of handwritten paper.
//
// The drill in progress lives on the device (localStorage, per user), so
// switching tabs, locking the phone or refreshing never loses the count.
// The clock is derived from a start timestamp, so it stays correct while
// the page is in the background. Saved drills: see data/drills.js.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth";
import { useI18n, fmtWhen } from "../i18n";
import { useTheme } from "../ThemeContext";
import { useIsMobile } from "../useIsMobile";
import { C, R, T, NUM, FONT } from "../theme";
import {
  PageHeader, Panel, Tile, List, Row, Btn, IconButton, Switch, Segmented, Badge, Num, Field, Input, Textarea, Notice, ErrLine,
  EmptyState, Skeleton, Modal, FullScreen, ConfirmDialog, Icon,
} from "../ui";
import {
  listLocalDrills, addDrill, updateDrill, deleteDrill, syncDrills, localDay,
  uploadDrillPhoto, removeDrillPhoto, drillPhotoUrl,
} from "../data/drills";
import {
  useSoundCounter, soundCountingSupported, requestMicrophone, SENSITIVITIES,
  keepRecording, getRecording, dropRecording, recordingToWav, shareFile,
} from "../soundCounter";

const IDLE = { count: 0, startedAt: null };

function load(key) {
  try {
    const s = JSON.parse(localStorage.getItem(key));
    if (!s || !Number.isFinite(s.count)) return IDLE;
    // The first version could pause and kept the time so far in `elapsed`.
    const elapsed = Number.isFinite(s.elapsed) ? s.elapsed : 0;
    if (Number.isFinite(s.startedAt)) return { count: s.count, startedAt: s.startedAt - elapsed };
    return elapsed > 0 || s.count > 0 ? { count: s.count, startedAt: Date.now() - elapsed } : IDLE;
  } catch { return IDLE; }
}

// "Count by sound" is a per-device choice: it depends on this microphone.
const SOUND_KEY = "z5-counter-sound";
function loadSound() {
  try {
    const s = JSON.parse(localStorage.getItem(SOUND_KEY)) || {};
    return { on: s.on === true, sensitivity: SENSITIVITIES.includes(s.sensitivity) ? s.sensitivity : "medium" };
  } catch { return { on: false, sensitivity: "medium" }; }
}

// 00:00.0, or 1:00:00.0 past the hour.
function formatElapsed(ms) {
  const tenths = Math.floor(ms / 100);
  const sec = Math.floor(tenths / 10);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${h ? `${h}:${pad(m)}` : pad(m)}:${pad(sec % 60)}.${tenths % 10}`;
}

// Whole seconds, for finished drills.
const formatDuration = (ms) => formatElapsed(ms).slice(0, -2);

// Ticks on its own so the rest of the screen only renders on a tap.
function Clock({ startedAt }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!startedAt) return;
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, [startedAt]);
  return <Num>{formatElapsed(startedAt ? Math.max(0, Date.now() - startedAt) : 0)}</Num>;
}

// Keep the screen on while the clock runs, where the browser allows it.
function useWakeLock(active) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let lock = null;
    let done = false;
    const request = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (done) next.release().catch(() => {});
        else lock = next;
      } catch { /* refused (e.g. low battery): the counter still works */ }
    };
    request();
    // The browser drops the lock whenever the page is hidden.
    document.addEventListener("visibilitychange", request);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", request);
      if (lock) lock.release().catch(() => {});
    };
  }, [active]);
}

export default function Counter() {
  const { profile } = useAuth();
  const { t } = useI18n();
  const { mode } = useTheme();
  const isMobile = useIsMobile();
  const userId = profile?.id;
  const storageKey = `z5-counter:${userId || "local"}`;
  const [state, setState] = useState(() => load(storageKey));
  const [drills, setDrills] = useState(() => listLocalDrills(userId));
  const [offline, setOffline] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [justEnded, setJustEnded] = useState(false);
  const [confirm, setConfirm] = useState(null); // "discard" | drill id
  const [sound, setSound] = useState(loadSound);
  const [micBlocked, setMicBlocked] = useState(false);
  // Records the next drill only, and is never remembered between visits.
  const [calibrate, setCalibrate] = useState(false);
  const lastPointer = useRef(0);
  const lastHeard = useRef(-Infinity);

  const running = state.startedAt !== null;

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }, [storageKey, state]);

  useWakeLock(running);

  useEffect(() => {
    try { localStorage.setItem(SOUND_KEY, JSON.stringify(sound)); } catch { /* storage unavailable */ }
  }, [sound]);

  const addOne = () => setState((s) => (s.startedAt === null ? s : { ...s, count: s.count + 1 }));
  const undo = () => setState((s) => ({ ...s, count: Math.max(0, s.count - 1) }));

  // No vibration here: the microphone would hear it.
  const { status: micStatus, recording, touched, takeRecording } = useSoundCounter({
    active: running && sound.on,
    sensitivity: sound.sensitivity,
    record: calibrate,
    onHit: () => { lastHeard.current = performance.now(); addOne(); },
  });
  // The microphone can hear a finger land just before the touch arrives;
  // take that one back so a tap never counts twice.
  function onTouchScreen() {
    if (!sound.on) return;
    touched();
    if (performance.now() - lastHeard.current < 60) undo();
    lastHeard.current = -Infinity;
  }

  async function toggleSound(on) {
    setMicBlocked(false);
    setCalibrate(false);
    if (on && !(await requestMicrophone())) { setMicBlocked(true); return; }
    setSound((s) => ({ ...s, on }));
  }

  const refresh = useCallback(() => setDrills(listLocalDrills(userId)), [userId]);
  const sync = useCallback(async () => {
    const { error } = await syncDrills(userId);
    setOffline(!!error);
    refresh();
  }, [userId, refresh]);

  useEffect(() => {
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [sync]);

  // Drills are listed newest first, so the days come out in order too.
  const days = useMemo(() => {
    const map = new Map();
    for (const d of drills) {
      if (!map.has(d.day)) map.set(d.day, { day: d.day, total: 0, drills: [] });
      const g = map.get(d.day);
      g.total += d.count;
      g.drills.push(d);
    }
    return [...map.values()];
  }, [drills]);

  const today = localDay(Date.now());
  const todayTotal = days.find((g) => g.day === today)?.total || 0;

  function dayLabel(day) {
    if (day === today) return t("counter.today");
    const [y, m, d] = day.split("-").map(Number);
    return fmtWhen(new Date(y, m - 1, d), t, { weekday: "long", month: "short", day: "numeric" });
  }

  // Count on touch-down, not on release: every finger counts, and fast
  // taps are never swallowed. Keyboards and screen readers only send a
  // click, so a click with no recent touch-down counts too.
  const add = () => {
    addOne();
    if (!sound.on && navigator.vibrate) navigator.vibrate(12);
  };
  function onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    lastPointer.current = Date.now();
    add();
  }
  function onClick(e) {
    if (e.detail === 0 && Date.now() - lastPointer.current > 700) add();
  }

  function endDrill() {
    const drill = addDrill(userId, { startedAt: state.startedAt, endedAt: Date.now(), count: state.count });
    setSaveFailed(!drill);
    if (!drill) return; // keep the drill running rather than lose it
    const rec = takeRecording();
    if (rec) keepRecording(drill.id, rec);
    setCalibrate(false);
    setState(IDLE);
    refresh();
    setJustEnded(true);
    setOpenId(drill.id);
    sync();
  }

  const patchDrill = (id, patch) => { setSaveFailed(!updateDrill(userId, id, patch)); refresh(); };

  const open = drills.find((d) => d.id === openId) || null;
  const digits = String(state.count).length;
  const countSize = (isMobile ? 132 : 176) * (digits > 3 ? 3 / digits : 1);

  return (
    <div>
      <PageHeader title={t("counter.title")} />

      {saveFailed && !running && <Notice tone="error" style={{ marginTop: 12 }}>{t("counter.save_failed")}</Notice>}

      <Panel>
        <div style={{ textAlign: "center", padding: "8px 0 20px" }}>
          <div style={{ ...T.callout, color: C.dim }}>{t("counter.today_total")}</div>
          <Num style={{ display: "block", fontSize: 64, lineHeight: 1.15, fontWeight: 700, letterSpacing: "-0.03em", color: C.bright }}>
            {todayTotal}
          </Num>
        </div>
        <Btn type="button" primary fullWidth onClick={() => setState({ count: 0, startedAt: Date.now() })}>
          {t("counter.start")}
        </Btn>
        <div style={{ ...T.footnote, color: C.dim, textAlign: "center", marginTop: 12 }}>
          {offline && drills.some((d) => d.dirty) ? t("counter.not_synced") : t("counter.private")}
        </div>
      </Panel>

      {soundCountingSupported() && (
        <Panel
          title={<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Icon name="mic" size={18} />{t("counter.sound")}<Badge>{t("counter.trial")}</Badge>
          </span>}
          action={<Switch checked={sound.on} onChange={toggleSound} ariaLabel={t("counter.sound")} />}
        >
          <div style={{ ...T.footnote, color: C.dim }}>{t("counter.sound_help")}</div>
          {sound.on && (
            <div style={{ marginTop: 14 }}>
              <Field label={t("counter.sensitivity")}>
                <Segmented
                  fullWidth
                  ariaLabel={t("counter.sensitivity")}
                  value={sound.sensitivity}
                  onChange={(sensitivity) => setSound((s) => ({ ...s, sensitivity }))}
                  options={SENSITIVITIES.map((v) => ({ value: v, label: t(`counter.sens_${v}`) }))}
                />
              </Field>
            </div>
          )}
          {sound.on && (
            <div style={{ marginTop: 16 }}>
              <Switch checked={calibrate} onChange={setCalibrate} label={t("counter.calibrate")} />
              <div style={{ ...T.footnote, color: C.dim, marginTop: 4 }}>{t("counter.calibrate_help")}</div>
            </div>
          )}
          {micBlocked && <ErrLine>{t("counter.mic_blocked")}</ErrLine>}
        </Panel>
      )}

      {/* During a drill nothing else is on screen: clock, tap area, controls. */}
      {running && (
        <FullScreen label={t("counter.drill")}>
          <div onPointerDownCapture={onTouchScreen} style={{
            display: "flex",
            flexDirection: "column",
            gap: isMobile ? 12 : 16,
            height: "100%",
            maxWidth: 900,
            marginInline: "auto",
          }}>
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
              {recording !== "off" && (
                <span role="status" style={{ marginInlineEnd: "auto" }}>
                  <Badge tone={recording === "on" ? "error" : "default"}>{t(`counter.rec_${recording}`)}</Badge>
                </span>
              )}
              <Btn type="button" small onClick={() => setConfirm("discard")}>{t("counter.discard")}</Btn>
            </div>

            <div role="timer" aria-label={t("counter.time")} style={{
              textAlign: "center",
              fontSize: isMobile ? 64 : 80,
              lineHeight: 1.05,
              fontWeight: 700,
              letterSpacing: "-0.025em",
              color: C.bright,
            }}>
              <Clock startedAt={state.startedAt} />
            </div>

            <button
              type="button"
              data-press="scale"
              data-press-depth="soft"
              aria-label={t("counter.tap_label", { n: state.count })}
              onPointerDown={onPointerDown}
              onClick={onClick}
              onContextMenu={(e) => e.preventDefault()}
              style={{
                all: "unset",
                boxSizing: "border-box",
                position: "relative",
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                borderRadius: R.sheet,
                background: C.panel,
                border: `1px solid ${C.border}`,
                boxShadow: C.shadow,
                cursor: "pointer",
                fontFamily: FONT,
                // Taps only: no scrolling, zooming, selecting or long-press menu.
                touchAction: "none",
                userSelect: "none",
                WebkitUserSelect: "none",
                WebkitTouchCallout: "none",
              }}
            >
              <img
                src={`${import.meta.env.BASE_URL}z5-logo.png`}
                alt=""
                draggable={false}
                style={{
                  position: "absolute",
                  top: "min(24px, 3dvh)",
                  height: isMobile ? "min(44px, 9dvh)" : 60,
                  width: "auto",
                  pointerEvents: "none",
                  opacity: 0.85,
                  filter: mode === "dark" ? "invert(0.9)" : "none",
                }}
              />
              <span
                key={state.count}
                aria-hidden
                style={{
                  ...NUM,
                  fontSize: `min(${countSize}px, 18dvh)`,
                  lineHeight: 1,
                  fontWeight: 700,
                  letterSpacing: "-0.04em",
                  // The number is a new element after every count; a touch that
                  // landed on the old one would be lost mid-event.
                  pointerEvents: "none",
                  color: C.bright,
                  animation: state.count > 0 ? "z5-pop 220ms var(--z5-spring)" : "none",
                }}
              >
                {state.count}
              </span>
              <span aria-hidden style={{
                position: "absolute",
                bottom: "min(24px, 3dvh)",
                ...T.callout,
                color: C.dim,
              }}>
                {sound.on ? t(`counter.mic_${micStatus}`) : t("counter.hint")}
              </span>
            </button>

            {saveFailed && <Notice tone="error">{t("counter.save_failed")}</Notice>}

            <div style={{ display: "flex", gap: 10 }}>
              <Btn type="button" onClick={undo} disabled={state.count === 0} icon="minus"
                style={{ flex: 1, opacity: state.count === 0 ? 0.4 : 1 }}>
                {t("counter.undo")}
              </Btn>
              <Btn type="button" primary onClick={endDrill} style={{ flex: 1 }}>{t("counter.end")}</Btn>
            </div>
          </div>
        </FullScreen>
      )}

      {days.length === 0 && (
        <Panel><EmptyState compact icon="tap" title={t("counter.empty")} /></Panel>
      )}
      {days.map((g) => (
        <Panel
          key={g.day}
          title={dayLabel(g.day)}
          action={<span style={{ ...T.callout, color: C.dim }}>{t("counter.day_total")} <Num style={{ color: C.bright, fontWeight: 600 }}>{g.total}</Num></span>}
        >
          <List>
            {g.drills.map((d, i) => (
              <Row
                key={d.id}
                chevron
                onClick={() => { setJustEnded(false); setOpenId(d.id); }}
                title={d.name?.trim() ? <bdi>{d.name}</bdi> : t("counter.drill_n", { n: g.drills.length - i })}
                subtitle={<DrillMeta drill={d} />}
                trailing={<>
                  {getRecording(d.id) && <Icon name="mic" size={16} style={{ color: C.dim }} title={t("counter.has_recording")} />}
                  {d.photos.length > 0 && <Icon name="camera" size={16} style={{ color: C.dim }} title={t("counter.has_photo")} />}
                  <Num style={{ ...T.headline, color: C.bright }}>{d.count}</Num>
                </>}
              />
            ))}
          </List>
        </Panel>
      ))}

      <Modal
        open={!!open}
        onClose={() => { setOpenId(null); sync(); }}
        title={justEnded ? t("counter.saved_title") : t("counter.drill")}
      >
        {open && (
          <DrillEditor
            key={open.id}
            drill={open}
            userId={userId}
            onPatch={(patch) => patchDrill(open.id, patch)}
            onDone={() => { setOpenId(null); sync(); }}
            onDelete={() => { setConfirm(open.id); setOpenId(null); }}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={!!confirm}
        title={confirm === "discard" ? t("counter.discard_title") : t("counter.delete_title")}
        message={confirm === "discard" ? t("counter.discard_message") : t("counter.delete_message")}
        confirmLabel={confirm === "discard" ? t("counter.discard") : t("common.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (confirm === "discard") { takeRecording(); setCalibrate(false); setState(IDLE); }
          else { dropRecording(confirm); deleteDrill(userId, confirm); refresh(); sync(); }
          setConfirm(null);
        }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

function DrillMeta({ drill }) {
  return (
    <>
      <Num>{fmtWhen(drill.started_at, null, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</Num>
      {" · "}
      <Num>{formatDuration(drill.duration_ms)}</Num>
      {drill.notes ? <> · <bdi>{drill.notes}</bdi></> : null}
    </>
  );
}

// Name, notes and photos of one drill. Text saves on every keystroke; the parent
// syncs when the dialog closes.
function DrillEditor({ drill, userId, onPatch, onDone, onDelete }) {
  const { t } = useI18n();
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState(null);
  const cameraRef = useRef(null);
  const libraryRef = useRef(null);
  // The upload outlives a render, so read the photo list at the end.
  const photos = useRef(drill.photos);
  photos.current = drill.photos;

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same file can be picked again
    if (!file) return;
    setErr(null);
    setUploading(true);
    const { path, error } = await uploadDrillPhoto(userId, drill.id, file);
    setUploading(false);
    if (error) setErr(t("counter.photo_failed"));
    else onPatch({ photos: [...photos.current, path] });
  }

  async function removePhoto(path) {
    setErr(null);
    const { error } = await removeDrillPhoto(path);
    if (error) setErr(t("counter.photo_remove_failed"));
    else onPatch({ photos: photos.current.filter((p) => p !== path) });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
        <Num style={{ ...T.largeTitle, color: C.bright }}>{drill.count}</Num>
        <span style={{ ...T.callout, color: C.dim }}><DrillMeta drill={{ ...drill, notes: "" }} /></span>
      </div>

      <Calibration drill={drill} />

      <Field label={t("counter.name")}>
        <Input
          dir="auto"
          value={drill.name || ""}
          maxLength={80}
          placeholder={t("counter.name_placeholder")}
          onChange={(e) => onPatch({ name: e.target.value })}
        />
      </Field>

      <Field label={t("counter.notes")}>
        <Textarea
          dir="auto"
          value={drill.notes}
          placeholder={t("counter.notes_placeholder")}
          onChange={(e) => onPatch({ notes: e.target.value })}
        />
      </Field>

      {drill.photos.map((path) => (
        <Photo key={path} path={path} onRemove={() => removePhoto(path)} />
      ))}

      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
      <input ref={libraryRef} type="file" accept="image/*" hidden onChange={onFile} />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Btn type="button" icon="camera" busy={uploading} disabled={uploading} style={{ flex: 1 }}
          onClick={() => cameraRef.current.click()}>{t("counter.take_photo")}</Btn>
        <Btn type="button" icon="image" disabled={uploading} style={{ flex: 1 }}
          onClick={() => libraryRef.current.click()}>{t("counter.choose_photo")}</Btn>
      </div>
      {err && <ErrLine>{err}</ErrLine>}

      <Btn type="button" primary fullWidth onClick={onDone} disabled={uploading}>{t("counter.done")}</Btn>
      <Btn type="button" danger plain fullWidth onClick={onDelete} disabled={uploading}>{t("counter.delete")}</Btn>
    </div>
  );
}

// Shown after a calibration drill, while its recording is still in memory.
function Calibration({ drill }) {
  const { t } = useI18n();
  const [rec, setRec] = useState(() => getRecording(drill.id));
  const [real, setReal] = useState("");
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!rec) return;
    const u = URL.createObjectURL(recordingToWav(rec));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [rec]);
  if (!rec) return null;
  const valid = /^\d+$/.test(real);

  async function share() {
    setFailed(false);
    const blob = recordingToWav(rec, {
      real: Number(real), count: drill.count, started_at: drill.started_at, device: navigator.userAgent,
    });
    const name = `z5-calibration_real-${Number(real)}_counted-${drill.count}_${rec.sensitivity}_${drill.id.slice(0, 8)}.wav`;
    if (!(await shareFile(new File([blob], name, { type: "audio/wav" })))) setFailed(true);
  }

  return (
    <Tile>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ ...T.headline, color: C.bright }}>{t("counter.cal_title")}</div>
        {url && <audio controls src={url} style={{ width: "100%" }} />}
        <Field label={t("counter.cal_real")}>
          <Input inputMode="numeric" value={real} onChange={(e) => setReal(e.target.value.replace(/\D/g, "").slice(0, 4))} />
        </Field>
        <Btn type="button" active={valid} disabled={!valid} onClick={share} style={{ opacity: valid ? 1 : 0.4 }}>
          {t("counter.cal_share")}
        </Btn>
        <Btn type="button" plain danger onClick={() => { dropRecording(drill.id); setRec(null); }}>
          {t("counter.cal_delete")}
        </Btn>
        <div style={{ ...T.footnote, color: C.dim }}>{t("counter.cal_note")}</div>
        {failed && <ErrLine>{t("counter.cal_failed")}</ErrLine>}
      </div>
    </Tile>
  );
}

function Photo({ path, onRemove }) {
  const { t } = useI18n();
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    drillPhotoUrl(path)
      .then((u) => { if (live) { setUrl(u); setFailed(!u); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [path]);
  return (
    <div style={{ position: "relative" }}>
      {failed ? <Notice>{t("counter.photo_unavailable")}</Notice>
        : url ? (
          <img src={url} alt={t("counter.photo_alt")} onError={() => setFailed(true)}
            style={{ display: "block", width: "100%", borderRadius: R.md }} />
        ) : <Skeleton height={180} />}
      <IconButton icon="trash" label={t("counter.photo_remove")} onClick={onRemove}
        style={{ position: "absolute", top: 10, insetInlineEnd: 10, background: C.materialSolid }} />
    </div>
  );
}
