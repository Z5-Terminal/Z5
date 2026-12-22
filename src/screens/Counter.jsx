// Z5 :: Counter — a stopwatch on top, one big tap area, a running count.
//
// The first tap starts the clock. State lives on this device only
// (localStorage, per user), so switching tabs, locking the phone or
// refreshing never loses the count. The clock is derived from a start
// timestamp, so it stays correct while the page is in the background.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth";
import { useI18n } from "../i18n";
import { useTheme } from "../ThemeContext";
import { useIsMobile } from "../useIsMobile";
import { C, R, T, NUM, FONT } from "../theme";
import { MOTION } from "../motion";
import { PageHeader, Btn, Num, ConfirmDialog, ABOVE_TABBAR } from "../ui";

const EMPTY = { count: 0, elapsed: 0, startedAt: null };

function load(key) {
  try {
    const s = JSON.parse(localStorage.getItem(key));
    if (!s || !Number.isFinite(s.count) || !Number.isFinite(s.elapsed)) return EMPTY;
    return { count: s.count, elapsed: s.elapsed, startedAt: Number.isFinite(s.startedAt) ? s.startedAt : null };
  } catch { return EMPTY; }
}

const elapsedOf = (s) => s.elapsed + (s.startedAt ? Math.max(0, Date.now() - s.startedAt) : 0);

// 00:00.0, or 1:00:00.0 past the hour.
function formatElapsed(ms) {
  const tenths = Math.floor(ms / 100);
  const sec = Math.floor(tenths / 10);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${h ? `${h}:${pad(m)}` : pad(m)}:${pad(sec % 60)}.${tenths % 10}`;
}

// Ticks on its own so the rest of the screen only renders on a tap.
function Clock({ state }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!state.startedAt) return;
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, [state.startedAt]);
  return <Num>{formatElapsed(elapsedOf(state))}</Num>;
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
  const storageKey = `z5-counter:${profile?.id || "local"}`;
  const [state, setState] = useState(() => load(storageKey));
  const [confirmReset, setConfirmReset] = useState(false);
  const lastPointer = useRef(0);

  const running = state.startedAt !== null;
  const started = running || state.elapsed > 0 || state.count > 0;
  const paused = started && !running;

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }, [storageKey, state]);

  useWakeLock(running);

  const add = useCallback(() => {
    setState((s) => ({ ...s, count: s.count + 1, startedAt: s.startedAt ?? Date.now() }));
    if (navigator.vibrate) navigator.vibrate(12);
  }, []);

  // Count on touch-down, not on release: every finger counts, and fast
  // taps are never swallowed. Keyboards and screen readers only send a
  // click, so a click with no recent touch-down counts too.
  // (A disabled button still gets pointerdown, hence the paused checks.)
  function onPointerDown(e) {
    if (paused) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    lastPointer.current = Date.now();
    add();
  }
  function onClick(e) {
    if (!paused && e.detail === 0 && Date.now() - lastPointer.current > 700) add();
  }

  function toggle() {
    setState((s) => (s.startedAt
      ? { ...s, elapsed: elapsedOf(s), startedAt: null }
      : { ...s, startedAt: Date.now() }));
  }
  const undo = () => setState((s) => ({ ...s, count: Math.max(0, s.count - 1) }));

  const digits = String(state.count).length;
  const countSize = (isMobile ? 132 : 176) * (digits > 3 ? 3 / digits : 1);

  return (
    <div style={{
      display: "flex",
      flexDirection: "column",
      gap: isMobile ? 12 : 16,
      // Fill the screen between the top bar and the tab bar.
      height: isMobile
        ? `calc(100dvh - 73px - var(--safe-top) - ${ABOVE_TABBAR})`
        : "calc(100dvh - 92px)",
      minHeight: 440,
    }}>
      <PageHeader
        title={t("counter.title")}
        action={
          <Btn type="button" small onClick={() => setConfirmReset(true)} disabled={!started} style={{ opacity: started ? 1 : 0.4 }}>
            {t("counter.reset")}
          </Btn>
        }
      />

      <div role="timer" aria-label={t("counter.time")} style={{
        textAlign: "center",
        fontSize: isMobile ? 56 : 72,
        lineHeight: 1.05,
        fontWeight: 700,
        letterSpacing: "-0.025em",
        color: paused ? C.dim : C.bright,
        transition: `color ${MOTION.fade}`,
      }}>
        <Clock state={state} />
      </div>

      <button
        type="button"
        data-press="scale"
        data-press-depth="soft"
        disabled={paused}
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
          cursor: paused ? "default" : "pointer",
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
            top: isMobile ? 20 : 28,
            height: isMobile ? 44 : 60,
            width: "auto",
            pointerEvents: "none",
            opacity: paused ? 0.4 : 0.85,
            filter: mode === "dark" ? "invert(0.9)" : "none",
          }}
        />
        <span
          key={state.count}
          aria-hidden
          style={{
            ...NUM,
            fontSize: countSize,
            lineHeight: 1,
            fontWeight: 700,
            letterSpacing: "-0.04em",
            color: paused ? C.dim : C.bright,
            animation: state.count > 0 && !paused ? "z5-pop 220ms var(--z5-spring)" : "none",
          }}
        >
          {state.count}
        </span>
        <span aria-hidden style={{
          position: "absolute",
          bottom: isMobile ? 20 : 28,
          ...T.callout,
          color: C.dim,
        }}>
          {paused ? t("counter.paused") : t("counter.hint")}
        </span>
      </button>

      <div style={{ display: "flex", gap: 10 }}>
        <Btn type="button" onClick={undo} disabled={state.count === 0} icon="minus"
          style={{ flex: 1, opacity: state.count === 0 ? 0.4 : 1 }}>
          {t("counter.undo")}
        </Btn>
        <Btn type="button" primary onClick={toggle} style={{ flex: 1 }}>
          {running ? t("counter.pause") : paused ? t("counter.resume") : t("counter.start")}
        </Btn>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title={t("counter.reset_title")}
        message={t("counter.reset_message")}
        confirmLabel={t("counter.reset")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => { setState(EMPTY); setConfirmReset(false); }}
        onCancel={() => setConfirmReset(false)}
      />
    </div>
  );
}
