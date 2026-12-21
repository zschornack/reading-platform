/* Shared UI helpers (student app + admin dashboard). */
import { coverUrl } from "./api.js";

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function formatDuration(ms) {
  const totalSec = Math.round((ms || 0) / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
export const formatNumber = (n) => Number(n || 0).toLocaleString("en-US");
export function formatDate(iso, opts = { day: "numeric", month: "short", year: "numeric" }) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", opts);
}
export function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
export function timeAgo(iso) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return formatDate(iso);
}
export const ageLabel = (b) =>
  b.age_min != null && b.age_max != null
    ? b.age_min === b.age_max ? `Age ${b.age_min}` : `Ages ${b.age_min}–${b.age_max}`
    : b.age_min != null ? `Ages ${b.age_min}+` : b.age_max != null ? `Up to ${b.age_max}` : "All ages";

/* ---------- Icons (inline SVG) ---------- */
const svg = (path, size = 22, extra = "") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${path}</svg>`;
export const ICON = {
  pause: (s) => `<svg width="${s || 22}" height="${s || 22}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="2"/><rect x="14" y="4" width="4" height="16" rx="2"/></svg>`,
  play: (s) => svg('<path d="M7 4.5v15l12-7.5z"/>', s),
  left: (s) => svg('<path d="M15 18l-6-6 6-6"/>', s),
  right: (s) => svg('<path d="M9 18l6-6-6-6"/>', s),
  up: (s) => svg('<path d="M18 15l-6-6-6 6"/>', s),
  down: (s) => svg('<path d="M6 9l6 6 6-6"/>', s),
  close: (s) => svg('<path d="M18 6L6 18M6 6l12 12"/>', s),
  check: (s) => svg('<path d="M20 6L9 17l-5-5"/>', s),
  bookmark: (s) => svg('<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>', s),
  moon: (s) => svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', s),
  sun: (s) => svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', s),
  library: (s) => svg('<path d="M4 4v16M9 4v16M14 4l5 16"/>', s),
  keyboard: (s) => svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M8 16h8"/>', s),
  chart: (s) => svg('<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>', s),
  user: (s) => svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', s),
  users: (s) => svg('<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/>', s),
  book: (s) => svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>', s),
  lock: (s) => svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', s),
  flame: (s) => svg('<path d="M12 22c4 0 7-3 7-7 0-5-5-7-5-12-3 2-4 5-4 7-1-1-2-2-2-4-2 2-3 5-3 9 0 4 3 7 7 7z"/>', s),
  logout: (s) => svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>', s),
  shield: (s) => svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>', s),
  plus: (s) => svg('<path d="M12 5v14M5 12h14"/>', s),
  edit: (s) => svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', s),
  trash: (s) => svg('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>', s),
  eye: (s) => svg('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>', s),
  image: (s) => svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>', s),
  quiz: (s) => svg('<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>', s),
  text: (s) => svg('<path d="M4 7V4h16v3M9 20h6M12 4v16"/>', s),
  focus: (s) => svg('<path d="M3 7V3h4M17 3h4v4M21 17v4h-4M7 21H3v-4"/><path d="M8 12h8"/>', s),
  page: (s) => svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>', s),
  copy: (s) => svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', s),
  send: (s) => svg('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>', s),
  mail: (s) => svg('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 6l-10 7L2 6"/>', s),
  chat: (s) => svg('<path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.5A8.4 8.4 0 1 1 21 11.5z"/>', s),
  alert: (s) => svg('<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>', s),
  filter: (s) => svg('<path d="M4 6h16M7 12h10M10 18h4"/>', s),
  refresh: (s) => svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>', s),
};

/* ---------- Answer seal ----------
   The "approved" / "not quite" stamp shown when an answer is checked: a
   scalloped seal with the app's thick outline and hard offset shadow. */
const SEAL = "M60.0 4.0 L69.2 13.9 L81.4 8.3 L86.1 20.9 L99.6 20.4 L99.1 33.9 L111.7 38.6 L106.1 50.8 L116.0 60.0 L106.1 69.2 L111.7 81.4 L99.1 86.1 L99.6 99.6 L86.1 99.1 L81.4 111.7 L69.2 106.1 L60.0 116.0 L50.8 106.1 L38.6 111.7 L33.9 99.1 L20.4 99.6 L20.9 86.1 L8.3 81.4 L13.9 69.2 L4.0 60.0 L13.9 50.8 L8.3 38.6 L20.9 33.9 L20.4 20.4 L33.9 20.9 L38.6 8.3 L50.8 13.9Z";
export function answerSeal(ok, size = 44, cls = "") {
  const mark = ok
    ? '<path d="M38 62l15 15 30-33" />'
    : '<path d="M44 44l32 32M76 44L44 76" />';
  return `<svg class="seal ${ok ? "seal-ok" : "seal-bad"} ${cls}" width="${size}" height="${size}" viewBox="-4 -4 134 134" aria-hidden="true">
    <path class="seal-shadow" d="${SEAL}" transform="translate(7 7)"/>
    <path class="seal-body" d="${SEAL}"/>
    <g class="seal-mark">${mark}</g></svg>`;
}

/* ---------- Covers ---------- */
/* The title is always in the markup: it shows when there is no image, and
   takes the image's place if the image fails to load (see listener below). */
export function cover(book, cls = "") {
  const url = coverUrl(book.cover_path);
  const title = `<span class="cover-title">${esc(book.title)}</span>`;
  const inner = url ? `${title}<img src="${esc(url)}" alt="" loading="lazy" decoding="async">` : title;
  // decorative: every place that shows a cover also shows the title as text
  return `<div class="cover ${cls}" style="--c:${esc(book.cover_color || "#BFE3EE")}" aria-hidden="true">${inner}</div>`;
}
if (typeof document !== "undefined") {
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.parentElement?.classList.contains("cover")) return;
    // the cover now shows the title itself, like the covers without an image
    img.closest(".book-card")?.querySelector(".book-title")?.classList.add("visually-hidden");
    img.remove();
  }, true);
}

export function progressRing(pct, size = 26) {
  const r = size / 2 - 3.5, C = 2 * Math.PI * r;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/>
  </svg>`;
}

/* ---------- Feedback ---------- */
export function toast(msg, kind = "info") {
  let t = $(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.setAttribute("aria-live", "polite");
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.dataset.kind = kind;
  t.classList.remove("show");
  void t.offsetWidth;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), kind === "error" ? 4500 : 2600);
}

export const loadingView = (label = "Loading…") =>
  `<div class="state-view"><div class="spinner" aria-hidden="true"></div><p class="muted">${esc(label)}</p></div>`;
export const errorView = (msg, retryAction = "retry") =>
  `<div class="state-view"><p class="state-title">Something went wrong</p><p class="muted">${esc(msg)}</p>
   <button class="btn btn-primary" data-action="${retryAction}">${ICON.refresh(18)} Try again</button></div>`;
export const emptyView = (title, sub = "", extra = "") =>
  `<div class="state-view empty"><p class="state-title">${esc(title)}</p>${sub ? `<p class="muted">${esc(sub)}</p>` : ""}${extra}</div>`;

/* ---------- Dialogs ----------
   Moves focus into a dialog when it opens, keeps Tab inside it and gives
   focus back to whatever opened it when it closes. */
let lastFocus = null;
export function focusDialog(dialog, preferred) {
  if (!dialog) return;
  if (!dialog.contains(document.activeElement)) lastFocus = document.activeElement;
  const target = (preferred && dialog.querySelector(preferred)) || focusables(dialog)[0];
  target?.focus({ preventScroll: true });
}
export function restoreFocus() {
  if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}
const focusables = (root) =>
  $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', root)
    .filter((el) => el.offsetParent !== null || el === document.activeElement);
export function trapTab(e, dialog) {
  if (e.key !== "Tab" || !dialog) return;
  const list = focusables(dialog);
  if (!list.length) return;
  const first = list[0], last = list[list.length - 1];
  if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
}

/* True when the key event belongs to a control that handles Enter/Space itself. */
export const isNativeControl = (el) => !!el?.closest?.("button, a[href], input, select, textarea, summary, [role=button]");

/* Theme is a per-device preference. */
export function initTheme() {
  let theme = "dark";
  try { theme = localStorage.getItem("rp_theme") || "dark"; } catch {}
  document.documentElement.dataset.theme = theme;
  if (!document.documentElement.dataset.lang) document.documentElement.dataset.lang = "en";
  return theme;
}
export function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("rp_theme", theme); } catch {}
}
export const currentTheme = () => document.documentElement.dataset.theme || "dark";

/* Shown when js/config.js still has placeholder values. */
export function notConfiguredView() {
  return `<main class="page narrow"><div class="auth-card">
    <h1>Almost there</h1>
    <p class="muted">Add your Supabase project URL and anon key to <code>js/config.js</code>, then reload. Setup steps are in <code>README.md</code>.</p>
  </div></main>`;
}

/* ---------- Languages ---------- */
export const LANGS = { en: { name: "English" }, pt: { name: "Português" } };
export const otherLang = (l) => (l === "pt" ? "en" : "pt");
export function setLangScheme(lang) {
  document.documentElement.dataset.lang = lang === "pt" ? "pt" : "en";
}
export const currentLangScheme = () => document.documentElement.dataset.lang || "en";

let flagSeq = 0;
/* Small flag drawings: United Kingdom for English, Brazil for Portuguese. */
export function flag(lang, w = 30, h = 20) {
  const id = `fl${++flagSeq}`;
  const svg = lang === "pt"
    ? `<svg viewBox="0 0 30 20" preserveAspectRatio="none" aria-hidden="true"><rect width="30" height="20" fill="#009c3b"/>
        <path d="M15 2.4 27.4 10 15 17.6 2.6 10z" fill="#ffdf00"/><circle cx="15" cy="10" r="4.6" fill="#002776"/>
        <path d="M10.6 9.1c3-.9 6.3-.6 8.9.9" stroke="#fff" stroke-width=".9" fill="none"/></svg>`
    : `<svg viewBox="0 0 60 30" preserveAspectRatio="none" aria-hidden="true">
        <clipPath id="${id}t"><path d="M30 15h30v15zv15H0zH0V0zV0h30z"/></clipPath>
        <rect width="60" height="30" fill="#012169"/>
        <path d="M0 0l60 30M60 0L0 30" stroke="#fff" stroke-width="6"/>
        <path d="M0 0l60 30M60 0L0 30" clip-path="url(#${id}t)" stroke="#C8102E" stroke-width="4"/>
        <path d="M30 0v30M0 15h60" stroke="#fff" stroke-width="10"/>
        <path d="M30 0v30M0 15h60" stroke="#C8102E" stroke-width="6"/></svg>`;
  return `<span class="flag" style="width:${w}px;height:${h}px" title="${LANGS[lang === "pt" ? "pt" : "en"].name}">${svg}</span>`;
}

/* Full-width English | Português switch used in forms. */
export function langSwitch(value, name = "language") {
  const v = value === "pt" ? "pt" : "en";
  const side = (l) => `<button type="button" role="radio" aria-checked="${v === l}" data-lang-pick="${l}">${flag(l, 42, 28)}<span>${LANGS[l].name}</span></button>`;
  return `<div class="lang-switch" role="radiogroup" aria-label="Language" data-value="${v}">
    <span class="lang-thumb" aria-hidden="true"></span>${side("en")}${side("pt")}
    <input type="hidden" name="${name}" value="${v}"></div>`;
}
/* Moves a lang-switch to `lang`; returns the new value. */
export function pickLang(sw, lang) {
  sw.dataset.value = lang;
  sw.querySelectorAll("[data-lang-pick]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.langPick === lang)));
  const input = sw.querySelector("input[type=hidden]");
  if (input) input.value = lang;
  return lang;
}

/* Quiz answer feedback: the right option gets a check, a wrong pick turns grey with an ✕. */
export function markOption(btn, kind) {
  btn.classList.add(kind);
  const key = btn.querySelector(".key");
  if (key) key.innerHTML = kind === "correct" ? ICON.check(16) : ICON.close(14);
}
