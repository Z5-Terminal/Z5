// Z5 :: Welcome tour — a short, step-by-step walk through the app for
// new recruits.
//
// Shown automatically on the Hub the first time a new operator logs in
// (a member of a bootcamp squad, or an account younger than
// AUTO_SHOW_MAX_AGE_DAYS), and on demand from Profile ("Take the tour").
//
// "Seen" is stored in the user's Supabase auth metadata
// (user_metadata.z5_tour_seen_at), so it follows the operator across
// devices without a schema change. A localStorage copy covers the moment
// between closing the tour and the metadata write coming back, and
// offline closes.
//
// Layout: one Modal (dialog on desktop, bottom sheet on phones). Each step
// is an icon, a title, one or two lines of copy and, where it helps, a few
// short points. Progress dots + Back / Next in the footer; Skip at the top.

import { useEffect, useMemo, useState } from "react";
import { supabase } from "../supabase";
import { useAuth } from "../auth";
import { useI18n } from "../i18n";
import { useTheme } from "../ThemeContext";
import { useIsMobile } from "../useIsMobile";
import { Modal, Btn, IconTile, ViewTransition } from "../ui";
import { Icon } from "../icons";
import { C, R, T } from "../theme";
import { MOTION } from "../motion";

const META_KEY = "z5_tour_seen_at";
const LOCAL_KEY = "z5_tour_seen:";
const AUTO_SHOW_MAX_AGE_DAYS = 30;

// ── Seen-state helpers ───────────────────────────────────────────────

export function hasSeenTour(user) {
  if (!user) return true;
  if (user.user_metadata?.[META_KEY]) return true;
  try { return !!localStorage.getItem(LOCAL_KEY + user.id); } catch { return false; }
}

export async function markTourSeen(user) {
  if (!user) return;
  const now = new Date().toISOString();
  try { localStorage.setItem(LOCAL_KEY + user.id, now); } catch { /* private mode */ }
  if (user.user_metadata?.[META_KEY]) return;
  try {
    const { error } = await supabase.auth.updateUser({ data: { [META_KEY]: now } });
    if (error) console.warn("markTourSeen failed", error);
  } catch (e) {
    console.warn("markTourSeen threw", e);
  }
}

// New recruits only: bootcamp-squad members, or anyone whose account is
// recent. Existing operators aren't interrupted when this ships; they can
// still open the tour from Profile.
export function shouldAutoShowTour(user, squad) {
  if (!user || hasSeenTour(user)) return false;
  if (squad?.is_bootcamp) return true;
  const created = Date.parse(user.created_at || "");
  if (!Number.isFinite(created)) return false;
  return Date.now() - created < AUTO_SHOW_MAX_AGE_DAYS * 86400000;
}

// ── Steps ────────────────────────────────────────────────────────────

function buildSteps(t) {
  return [
    { key: "welcome", logo: true, title: "tour.welcome.title", body: "tour.welcome.body" },
    {
      key: "consoles", icon: "grid", title: "tour.consoles.title", body: "tour.consoles.body",
      points: [
        { icon: "target", label: t("console.terminal"), text: "tour.consoles.terminal" },
        { icon: "graduation", label: t("console.bootcamp"), text: "tour.consoles.bootcamp" },
        { icon: "personCheck", label: t("console.recruitment"), text: "tour.consoles.recruitment" },
      ],
    },
    { key: "home", icon: "home", title: "tour.home.title", body: "tour.home.body" },
    { key: "calendar", icon: "calendar", title: "tour.calendar.title", body: "tour.calendar.body" },
    {
      key: "missions", icon: "target", title: "tour.missions.title", body: "tour.missions.body",
      points: [
        { icon: "list", text: "tour.missions.p1" },
        { icon: "clipboard", text: "tour.missions.p2" },
        { icon: "megaphone", text: "tour.missions.p3" },
      ],
    },
    { key: "knowledge", icon: "book", title: "tour.knowledge.title", body: "tour.knowledge.body" },
    {
      key: "profile", icon: "person", title: "tour.profile.title", body: "tour.profile.body",
      points: [
        { icon: "camera", text: "tour.profile.p1" },
        { icon: "rifle", text: "tour.profile.p2" },
        { icon: "globe", text: "tour.profile.p3" },
      ],
    },
    { key: "done", icon: "checkCircle", title: "tour.done.title", body: "tour.done.body" },
  ];
}

// ── Component ────────────────────────────────────────────────────────

// Props:
//   open, onClose()      — controlled visibility; onClose fires on finish,
//                          skip, Escape, scrim tap or swipe-down.
//   onEnterBootcamp()    — optional; when given, the last step offers a
//                          primary "Open BootCamp" button (Hub only).
export default function WelcomeTour({ open, onClose, onEnterBootcamp }) {
  const { session, profile } = useAuth();
  const { t } = useI18n();
  const { mode } = useTheme();
  const isMobile = useIsMobile();
  const steps = useMemo(() => buildSteps(t), [t]);
  const [nav, setNav] = useState({ i: 0, kind: "tab" });
  const i = nav.i;
  const step = steps[i];
  const last = i === steps.length - 1;

  // Every opening starts from the first step.
  useEffect(() => { if (open) setNav({ i: 0, kind: "tab" }); }, [open]);

  const close = () => {
    markTourSeen(session?.user);
    onClose && onClose();
  };
  const next = () => setNav((n) => (n.i < steps.length - 1 ? { i: n.i + 1, kind: "push" } : n));
  const back = () => setNav((n) => (n.i > 0 ? { i: n.i - 1, kind: "pop" } : n));
  const goTo = (to) => setNav((n) => (to === n.i ? n : { i: to, kind: to > n.i ? "push" : "pop" }));

  // Arrow keys step through (mirrored for RTL).
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const rtl = document.documentElement.dir === "rtl";
      if (e.key === "ArrowRight") { e.preventDefault(); rtl ? back() : next(); }
      if (e.key === "ArrowLeft") { e.preventDefault(); rtl ? next() : back(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Isolated so a Latin callsign doesn't scramble a Hebrew sentence.
  const rawName = profile?.callsign || profile?.full_name || "";
  const name = rawName ? `\u2068${rawName}\u2069` : "";

  const header = (
    <div style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      marginBottom: isMobile ? 14 : 18,
    }}>
      <div style={{ ...T.caption, color: C.dim, fontVariantNumeric: "tabular-nums" }}>
        {t("tour.step", { n: i + 1, total: steps.length })}
      </div>
      {!last && (
        <Btn plain small type="button" onClick={close} style={{ color: C.dim }}>
          {t("tour.skip")}
        </Btn>
      )}
    </div>
  );

  const visual = step.logo ? (
    <img
      src={`${import.meta.env.BASE_URL}z5-logo.png`}
      alt="Z5"
      style={{
        height: isMobile ? 64 : 76,
        width: "auto",
        maxWidth: 180,
        objectFit: "contain",
        display: "block",
        filter: mode === "dark" ? "invert(0.9)" : "none",
      }}
    />
  ) : (
    <IconTile icon={step.icon} size={isMobile ? 56 : 64} style={{ borderRadius: R.lg }} />
  );

  const body = (
    // A fixed floor keeps the dialog / sheet from changing height as the
    // steps change; the tallest step (three points) sets it.
    <div style={{ minHeight: isMobile ? 380 : 340 }}>
      {header}
      <ViewTransition viewKey={step.key} kind={nav.kind}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 14 }}>
          {visual}
          <div>
            <h2 style={{ margin: 0, ...T.title2, color: C.bright }}>
              {t(step.key === "welcome" && !name ? "tour.welcome.title_plain" : step.title, { name })}
            </h2>
            <p style={{ margin: "8px 0 0", ...T.body, color: C.dim }}>
              {t(step.body)}
            </p>
          </div>
          {step.points && (
            <div style={{
              width: "100%",
              display: "flex",
              flexDirection: "column",
              gap: 2,
              marginTop: 2,
              padding: 6,
              boxSizing: "border-box",
              background: C.cardBg,
              borderRadius: R.md,
            }}>
              {step.points.map((p) => (
                <div key={p.text} style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 12,
                  padding: "8px 8px",
                }}>
                  <span aria-hidden style={{ color: C.bright, display: "flex", paddingTop: 1, flexShrink: 0 }}>
                    <Icon name={p.icon} size={18} />
                  </span>
                  <div style={{ ...T.callout, color: C.text, minWidth: 0 }}>
                    {p.label && <span style={{ fontWeight: 600, color: C.bright }}>{p.label} · </span>}
                    {t(p.text)}
                  </div>
                </div>
              ))}
            </div>
          )}
          {last && (
            <div style={{ ...T.footnote, color: C.dim, display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="refresh" size={14} />
              <span>{t("tour.done.replay")}</span>
            </div>
          )}
        </div>
      </ViewTransition>
    </div>
  );

  const dots = (
    <div role="tablist" aria-label={t("tour.progress")} style={{ display: "flex", alignItems: "center", gap: 2 }}>
      {steps.map((s, idx) => (
        <button
          key={s.key}
          type="button"
          role="tab"
          aria-selected={idx === i}
          aria-label={t("tour.step", { n: idx + 1, total: steps.length })}
          onClick={() => goTo(idx)}
          style={{
            all: "unset",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            // Comfortable hit area around a small mark.
            width: idx === i ? 26 : 14,
            height: 24,
            transition: `width ${MOTION.move}`,
          }}
        >
          <span style={{
            display: "block",
            width: idx === i ? 18 : 6,
            height: 6,
            borderRadius: R.pill,
            background: idx === i ? C.bright : C.fillStrong,
            transition: `width ${MOTION.move}, background ${MOTION.fade}`,
          }} />
        </button>
      ))}
    </div>
  );

  const footer = (
    <div style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      flexWrap: isMobile && last && onEnterBootcamp ? "wrap" : "nowrap",
    }}>
      {!(isMobile && last && onEnterBootcamp) && dots}
      <div style={{
        display: "flex",
        gap: 8,
        marginInlineStart: "auto",
        ...(isMobile && last && onEnterBootcamp ? { width: "100%" } : null),
      }}>
        {i > 0 && !last && (
          <Btn type="button" onClick={back} icon="chevronBack" iconFlip>
            {t("tour.back")}
          </Btn>
        )}
        {!last && (
          <Btn primary type="button" onClick={next} iconEnd="chevronForward" iconFlip>
            {i === 0 ? t("tour.start") : t("tour.next")}
          </Btn>
        )}
        {last && (
          <>
            <Btn type="button" onClick={close} style={isMobile && onEnterBootcamp ? { flex: 1 } : null}>
              {t("tour.finish")}
            </Btn>
            {onEnterBootcamp && (
              <Btn
                primary
                type="button"
                icon="graduation"
               
                onClick={() => { close(); onEnterBootcamp(); }}
                style={isMobile ? { flex: 1 } : null}
              >
                {t("tour.open_bootcamp")}
              </Btn>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <Modal open={open} onClose={close} maxWidth={520} footer={footer}>
      {body}
    </Modal>
  );
}
