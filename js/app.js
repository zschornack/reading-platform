/* ==========================================================================
   Reading Platform — student app
   Plain ES modules, no build step. Data lives in Supabase (js/lib/api.js).
   Routes (hash based):
     #/login  #/signup  #/forgot  #/reset           (public)
     #/home  #/library  #/stats  #/profile          (signed in)
     #/read/<bookId>  #/quiz/<bookId>               (signed in)
     #/preview/<bookId>                             (admins: draft preview, nothing saved)
   ========================================================================== */
import { isConfigured } from "./lib/supabase.js";
import * as api from "./lib/api.js";
import {
  $, esc, ICON, cover, progressRing, toast, ageLabel, formatDuration, formatNumber,
  loadingView, errorView, emptyView, initTheme, setTheme, currentTheme, notConfiguredView,
  focusDialog, restoreFocus, trapTab, flag, setLangScheme, otherLang, LANGS,
} from "./lib/util.js";
import { inviteParams, signupTexts } from "./lib/invite.js";
import { statsDashboard, attemptReview } from "./lib/stats-view.js";
import { Reader, flushPendingReads } from "./reader.js";
import { QuizRunner } from "./quiz.js";

initTheme();

const state = {
  session: null,
  profile: null,
  library: null,        // cached list of published books with my progress
  stats: null,          // cached get_student_stats()
  overlayBookId: null,
  accountMenuOpen: false,
  statusFilter: "all",
  search: "",
  filterOpen: false,
  lang: "en",           // library language: "en" | "pt"
  recovering: false,    // arrived from a password-reset email
  view: null,
  loadToken: 0,
};

const PUBLIC_VIEWS = ["login", "signup", "forgot", "reset"];
const app = () => document.getElementById("app");
const firstName = () => (state.profile?.full_name || "Student").split(" ")[0];
const isAdmin = () => state.profile?.role === "admin";

/* ==========================================================================
   Router
   ========================================================================== */
async function route() {
  const hash = location.hash || "#/home";
  const [, view = "home", param] = hash.split(/[/?]/);
  if (Reader.active && !(view === "read" || view === "preview")) Reader.leave();
  if (QuizRunner.active && view !== "quiz") QuizRunner.leave();
  state.accountMenuOpen = false;
  state.overlayBookId = null;
  document.body.classList.remove("no-scroll");

  if (state.recovering && view !== "reset") { location.hash = "#/reset"; return; }
  if (!state.session && !PUBLIC_VIEWS.includes(view)) { location.hash = "#/login"; return; }
  if (state.session && ["login", "signup", "forgot"].includes(view)) { location.hash = "#/home"; return; }

  state.view = view;
  window.scrollTo(0, 0);

  if (PUBLIC_VIEWS.includes(view)) return renderAuth(view);
  if (view === "read" && param) return Reader.enter(param, { user: state.profile, onExit: exitToLibrary });
  if (view === "preview" && param) {
    if (!isAdmin()) { location.hash = "#/home"; return; }
    return Reader.enter(param, { preview: true, user: state.profile, onExit: () => (history.length > 1 ? history.back() : (location.href = "admin.html")) });
  }
  if (view === "quiz" && param) return QuizRunner.enter(param, { onExit: exitToLibrary });

  if (!["home", "library", "stats", "profile"].includes(view)) { location.hash = "#/home"; return; }
  // Numbers change while reading: every visit to a page shows fresh data,
  // however the student got there (Library button, browser Back, a link…).
  state.library = null;
  state.stats = null;
  return loadAndRender();
}
window.addEventListener("hashchange", route);

function exitToLibrary() {
  state.library = null;  // progress changed: reload
  state.stats = null;
  if (location.hash === "#/library") route(); else location.hash = "#/library";
}

/* Loads what the current page needs, then renders. Stale responses are ignored. */
async function loadAndRender() {
  const token = ++state.loadToken;
  const view = state.view;
  const needsLibrary = view === "home" || view === "library";
  const needsStats = view === "home" || view === "stats";
  if ((needsLibrary && !state.library) || (needsStats && !state.stats)) {
    renderPage(loadingView());
    try {
      // chapters finished a moment ago may still be on their way to the server
      await Promise.race([flushPendingReads(state.profile.id), new Promise((r) => setTimeout(r, 4000))]);
      const [lib, stats] = await Promise.all([
        needsLibrary && !state.library ? api.listLibrary() : state.library,
        needsStats && !state.stats ? api.getStats() : state.stats,
      ]);
      if (token !== state.loadToken) return;
      state.library = lib;
      if (lib && !state.langPicked && !lib.some(inLang) && lib.some((b) => (b.language || "en") === otherLang(state.lang))) {
        state.lang = otherLang(state.lang);
      }
      state.stats = stats;
    } catch (err) {
      if (token !== state.loadToken) return;
      return renderPage(`<main class="page">${errorView(err.message)}</main>`);
    }
  }
  renderCurrent();
}

function renderCurrent() {
  const v = state.view;
  const body = v === "library" ? libraryPage() : v === "stats" ? statsPage() : v === "profile" ? profilePage() : homePage();
  renderPage(body);
}

/* Pages are re-rendered as a whole; keep keyboard focus on the same control
   (a filter chip, the theme button…) so keyboard users don't lose their place. */
function focusKey(el) {
  if (!el || el === document.body) return null;
  for (const a of ["data-action", "data-input"]) {
    const v = el.getAttribute?.(a);
    if (v) return `[${a}="${v}"]${el.dataset.id ? `[data-id="${el.dataset.id}"]` : ""}`;
  }
  return null;
}
function renderPage(body) {
  setLangScheme(state.lang);
  const key = focusKey(document.activeElement);
  const hadOverlay = !!$(".book-modal");
  // a new page eases in; re-rendering the same page (filters, dialogs) stays still
  const entering = state.renderedView !== state.view;
  state.renderedView = state.view;
  app().innerHTML = header() + body + bookOverlay() + `<div id="modal-root"></div>`;
  if (entering) $("main.page")?.classList.add("enter");
  document.body.classList.toggle("no-scroll", !!state.overlayBookId);
  if (state.overlayBookId && !hadOverlay) focusDialog($(".book-modal"), "[data-action=read-book]");
  else if (!state.overlayBookId && hadOverlay) restoreFocusTo(state.lastOpenedBook);
  else if (key) $(key)?.focus({ preventScroll: true });
}
function restoreFocusTo(bookId) {
  const card = bookId && $(`.book-card[data-id="${bookId}"]`);
  if (card) card.focus({ preventScroll: true }); else restoreFocus();
}

/* ==========================================================================
   Auth pages
   ========================================================================== */
function renderAuth(view) {
  const brand = `<a class="brand auth-brand" href="#/login"><span class="brand-mark">${ICON.book(18)}</span><span class="brand-name">Reading Platform</span></a>`;
  const field = (name, label, type = "text", attrs = "") =>
    `<label class="field"><span>${label}</span><input name="${name}" type="${type}" ${attrs} /></label>`;
  let html;
  if (view === "login") {
    html = `<h1>Welcome back</h1>
      <form id="auth-form" data-form="login" novalidate>
        ${field("email", "Email", "email", 'autocomplete="email" required')}
        ${field("password", "Password", "password", 'autocomplete="current-password" required')}
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Sign in</button>
      </form>
      <p class="auth-links"><a href="#/forgot">Forgot your password?</a></p>
      <p class="auth-links">Your teacher gave you access? <a href="#/signup"><b>Create your account</b></a></p>`;
  } else if (view === "signup") {
    // Accounts are invite-only: the email must have been authorized by the teacher.
    // Opened from an invitation link, the screen greets the person in the invite's language.
    const inv = inviteParams();
    const t = signupTexts(inv.lang);
    setLangScheme(inv.lang);
    html = inv.email
      ? `<h1>${esc(t.hi(inv.name.split(/\s+/)[0]))}</h1><p class="muted">${inv.teacher ? t.subTeacher : t.sub}</p>
      <form id="auth-form" data-form="signup" data-lang="${inv.lang}" ${inv.teacher ? 'data-teacher="1"' : ""} novalidate>
        ${field("full_name", t.name, "text", `autocomplete="name" required maxlength="120" value="${esc(inv.name)}"`)}
        ${field("email", t.email, "email", `autocomplete="email" required readonly value="${esc(inv.email)}"`)}
        ${field("password", t.password, "password", `autocomplete="new-password" required minlength="8" placeholder="${t.passwordHint}"`)}
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">${t.submit}</button>
      </form>
      <p class="auth-links">${t.haveAccount} <a href="#/login"><b>${t.signIn}</b></a></p>`
      : `<h1>Create your account</h1><p class="muted">Use the email your teacher authorized.</p>
      <form id="auth-form" data-form="signup" novalidate>
        ${field("full_name", "Your name", "text", 'autocomplete="name" required maxlength="120"')}
        ${field("email", "Email", "email", 'autocomplete="email" required')}
        ${field("password", "Password", "password", 'autocomplete="new-password" required minlength="8" placeholder="At least 8 characters"')}
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Create account</button>
      </form>
      <p class="auth-links">Already have an account? <a href="#/login"><b>Sign in</b></a></p>`;
  } else if (view === "forgot") {
    html = `<h1>Reset your password</h1><p class="muted">We'll email you a link.</p>
      <form id="auth-form" data-form="forgot" novalidate>
        ${field("email", "Email", "email", 'autocomplete="email" required')}
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Send link</button>
      </form>
      <p class="auth-links"><a href="#/login">Back to sign in</a></p>`;
  } else {
    html = state.session
      ? `<h1>Choose a new password</h1>
        <form id="auth-form" data-form="reset" novalidate>
          ${field("password", "New password (at least 8 characters)", "password", 'autocomplete="new-password" required minlength="8"')}
          <p class="form-error" role="alert"></p>
          <button class="btn btn-primary btn-block" type="submit">Save password</button>
        </form>`
      : `<h1>Link expired</h1><p class="muted">Open the most recent email we sent, or ask for a new link.</p>
         <p class="auth-links"><a href="#/forgot">Send a new link</a></p>`;
  }
  if (view !== "signup") setLangScheme("en");
  app().innerHTML = `<main class="auth-page">${brand}<div class="auth-card">${html}</div></main>`;
  [...document.querySelectorAll("#auth-form input")].find((i) => !i.readOnly && !i.value)?.focus();
}

async function submitAuth(form) {
  const kind = form.dataset.form;
  const data = Object.fromEntries(new FormData(form));
  const errorEl = $(".form-error", form);
  const btn = $("button[type=submit]", form);
  btn.dataset.label ||= btn.textContent;
  const fail = (msg) => { errorEl.textContent = msg; btn.disabled = false; btn.textContent = btn.dataset.label; };
  errorEl.textContent = "";

  const t = signupTexts(form.dataset.lang);   // invitation screens may be in Portuguese
  const teacher = !!form.dataset.teacher;
  const email = (data.email || "").trim();
  if ("email" in data && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(t.errEmail);
  if (kind === "signup" && !(data.full_name || "").trim()) return fail(t.errName);
  if ((kind === "signup" || kind === "reset") && (data.password || "").length < 8) return fail(t.errPassword);
  if (kind === "login" && !data.password) return fail("Enter your password.");

  btn.disabled = true;
  btn.textContent = t.wait;
  try {
    if (kind === "login") {
      await api.auth.signIn({ email, password: data.password });
    } else if (kind === "signup") {
      const r = await api.auth.signUp({ fullName: data.full_name.trim(), email, password: data.password, toAdmin: teacher });
      if (r.needsConfirmation) {
        form.closest(".auth-card").innerHTML = `<h1>${t.checkTitle}</h1>
          <p class="muted">${t.check(esc(email))}</p>`;
      } else if (teacher) {
        location.href = "admin.html";
      }
    } else if (kind === "forgot") {
      await api.auth.sendReset(email);
      form.closest(".auth-card").innerHTML = `<h1>Check your email</h1>
        <p class="muted">If an account exists for <b>${esc(email)}</b>, you'll get a link to choose a new password.</p>
        <p class="auth-links"><a href="#/login">Back to sign in</a></p>`;
    } else if (kind === "reset") {
      await api.auth.updatePassword(data.password);
      state.recovering = false;
      toast("Password updated");
      location.hash = "#/home";
    }
  } catch (err) {
    fail(form.dataset.lang && /authorized/i.test(err.message) ? t.errNotAuthorized : err.message);
  }
}

/* ==========================================================================
   Header & account menu
   ========================================================================== */
function header() {
  const v = state.view;
  const nav = (id, label, icon) =>
    `<a href="#/${id}" class="nav-link ${v === id ? "active" : ""}" ${v === id ? 'aria-current="page"' : ""}>${icon}<span>${label}</span></a>`;
  const initial = esc((state.profile?.full_name || "S").trim().charAt(0).toUpperCase() || "S");
  return `
  <header class="topbar">
    <a href="#/home" class="brand" aria-label="Home">
      <span class="brand-mark">${ICON.book(18)}</span>
      <span class="brand-name">Reading Platform</span>
    </a>
    <nav class="nav">
      ${nav("library", "Library", ICON.library(18))}
      ${nav("stats", "Stats", ICON.chart(18))}
      <div class="account">
        <button class="account-btn" data-action="toggle-account" aria-expanded="${state.accountMenuOpen}" aria-haspopup="menu">
          <span class="avatar">${initial}</span><span class="account-name">${esc(firstName())}</span>${ICON.down(16)}
        </button>
        ${state.accountMenuOpen ? accountMenu(initial) : ""}
      </div>
    </nav>
  </header>`;
}

function accountMenu(initial) {
  const p = state.profile || {};
  return `
  <div class="menu" role="menu">
    <div class="menu-head">
      <span class="avatar avatar-lg">${initial}</span>
      <div><strong>${esc(p.full_name || "Student")}</strong><small>${esc(p.email || "")}</small></div>
    </div>
    <a class="menu-item" role="menuitem" href="#/profile">${ICON.user(16)} Profile</a>
    ${isAdmin() ? `<a class="menu-item" role="menuitem" href="admin.html">${ICON.shield(16)} Admin dashboard</a>` : ""}
    <button class="menu-item" role="menuitem" data-action="toggle-theme">${currentTheme() === "dark" ? ICON.sun(16) : ICON.moon(16)} ${currentTheme() === "dark" ? "Light mode" : "Dark mode"}</button>
    <button class="menu-item" role="menuitem" data-action="sign-out">${ICON.logout(16)} Log out</button>
  </div>`;
}

/* ==========================================================================
   Library
   ========================================================================== */
function bookStatus(book) {
  const p = book.progress;
  if (!p) return "unread";
  if (p.status === "completed") return "read";
  if (p.pages_read > 0) return "progress";
  return p.times_completed > 0 ? "read" : "unread";
}
const STATUS_LABEL = { read: "Finished", progress: "In progress", unread: "Not read yet" };
const bookPct = (b) => (b.page_count ? Math.min(1, (b.progress?.pages_read || 0) / b.page_count) : 0);

function statusIcon(book) {
  const status = bookStatus(book);
  if (status === "read") return `<span class="status status-read" title="Finished">${ICON.check(14)}</span>`;
  if (status === "progress") {
    const pct = Math.max(0.04, bookPct(book));
    return `<span class="status" title="${Math.round(pct * 100)}% read">${progressRing(pct)}</span>`;
  }
  return "";
}

const STATUS_FILTERS = [
  { id: "all", label: "All" },
  { id: "unread", label: "New" },
  { id: "progress", label: "Reading" },
  { id: "read", label: "Finished" },
];
const inLang = (book) => (book.language || "en") === state.lang;
const bookLang = (book) => (book.language === "pt" ? "pt-BR" : "en");
function matchesFilters(book) {
  if (!inLang(book)) return false;
  if (state.statusFilter !== "all" && bookStatus(book) !== state.statusFilter) return false;
  const q = state.search.trim().toLowerCase();
  if (q && !`${book.title} ${book.author}`.toLowerCase().includes(q)) return false;
  return true;
}
const filtering = () => state.statusFilter !== "all" || state.search.trim() !== "";

/* Library heading with the filter button and the language flag. */
function libHead(title, { tag = "h1", withFilter = true } = {}) {
  const chips = STATUS_FILTERS.map((f) =>
    `<button class="filter ${state.statusFilter === f.id ? "on" : ""}" data-action="status-filter" data-id="${f.id}" aria-pressed="${state.statusFilter === f.id}">${f.label}</button>`).join("");
  const next = otherLang(state.lang);
  return `<div class="lib-head">
    <${tag}>${title}</${tag}>
    <div class="lib-tools">
      ${withFilter ? `<button class="tool-btn ${filtering() ? "on" : ""}" data-action="toggle-filter" aria-expanded="${state.filterOpen}">${ICON.filter(18)}<span>Filter</span></button>` : ""}
      <button class="lang-btn" data-action="toggle-lang" aria-label="${LANGS[state.lang].name} books. Switch to ${LANGS[next].name}" title="Switch to ${LANGS[next].name}">${flag(state.lang, 28, 19)}<span class="lang-code" aria-hidden="true">${state.lang.toUpperCase()}</span></button>
      ${withFilter && state.filterOpen ? `<div class="filter-pop">
        <input class="search" type="search" placeholder="Search" value="${esc(state.search)}" data-input="search" aria-label="Search books">
        <div class="filters" role="group" aria-label="Filter">${chips}</div>
      </div>` : ""}
    </div>
  </div>`;
}

function libraryGrid() {
  if (!state.library.some(inLang)) {
    const other = otherLang(state.lang);
    const hasOther = state.library.some((b) => (b.language || "en") === other);
    return emptyView("No books yet", "", hasOther
      ? `<button class="btn btn-ghost" data-action="toggle-lang">${flag(other, 24, 16)} ${LANGS[other].name}</button>` : "");
  }
  const list = state.library.filter(matchesFilters);
  // A cover without an image already shows the title in big type: no need to repeat it underneath.
  const cards = list.map((b) => `
    <button class="book-card" data-action="open-book" data-id="${b.id}" style="--c:${esc(b.cover_color)}" lang="${bookLang(b)}">
      ${cover(b)}
      <div class="book-meta">
        <div>
          <div class="book-title${b.cover_path ? "" : " visually-hidden"}">${esc(b.title)}</div>
          <span class="book-age" lang="en">${esc(ageLabel(b))}</span>
        </div>
        ${statusIcon(b)}
      </div>
    </button>`).join("");
  const swap = state.gridSwap ? " swap" : "";
  state.gridSwap = false;
  return `<div class="grid${swap}">${cards || `<div class="empty-filter">No books found.</div>`}</div>`;
}

function continueBook() {
  return (state.library || [])
    .filter((b) => inLang(b) && bookStatus(b) === "progress")
    .sort((a, b) => new Date(b.progress.last_read_at || 0) - new Date(a.progress.last_read_at || 0))[0];
}

function homePage() {
  const inProgress = continueBook();
  const st = state.stats.streak;
  return `
  <main class="page">
    <section class="hello">
      <h1>Hi, <span class="student-name">${esc(firstName())}</span></h1>
      <span class="streak ${st.read_today ? "on" : ""}" title="Day streak · best ${st.longest}">${ICON.flame(18)}<b>${st.current}</b></span>
    </section>
    ${inProgress ? `<button class="continue-card" data-action="read-book" data-id="${inProgress.id}">
      ${cover(inProgress, "cover-xs")}
      <span><small>Continue reading</small><b>${esc(inProgress.title)}</b></span>
      <span class="continue-go">${ICON.play(20)}</span>
    </button>` : ""}
    <section>
      ${libHead("Library", { tag: "h2", withFilter: false })}
      ${libraryGrid()}
    </section>
  </main>`;
}

function libraryPage() {
  return `
  <main class="page">
    ${libHead("Library")}
    ${libraryGrid()}
  </main>`;
}

function bookOverlay() {
  const b = state.library?.find((x) => x.id === state.overlayBookId);
  if (!b) return "";
  const st = bookStatus(b);
  const label = st === "read" ? "Read again" : st === "progress" ? "Continue" : "Read";
  const pct = Math.round(bookPct(b) * 100);
  return `
  <div class="overlay" data-action="close-overlay-bg">
    <div class="book-modal" style="--c:${esc(b.cover_color)}" role="dialog" aria-modal="true" aria-labelledby="book-modal-title" lang="${bookLang(b)}">
      <button class="icon-btn modal-close" data-action="close-overlay" aria-label="Close">${ICON.close(20)}</button>
      ${cover(b, "cover-lg")}
      <div class="modal-body">
        <h2 id="book-modal-title">${esc(b.title)}</h2>
        ${b.author ? `<p class="muted book-author">${esc(b.author)}</p>` : ""}
        <div class="modal-tags">
          <span class="tag tag-age" lang="en">${esc(ageLabel(b))}</span>
          ${st === "progress" ? `<span class="tag" lang="en">${pct}% read</span>` : st === "read" ? `<span class="tag" lang="en">Finished</span>` : ""}
        </div>
        ${b.description ? `<p class="synopsis">${esc(b.description)}</p>` : ""}
        <div class="modal-actions">
          <button class="btn btn-primary btn-block" data-action="read-book" data-id="${b.id}" lang="en">${label}</button>
          ${b.progress?.times_completed > 0 && b.hasQuiz ? `<a class="btn btn-ghost btn-block" href="#/quiz/${b.id}">${ICON.quiz(18)} Quiz</a>` : ""}
        </div>
      </div>
    </div>
  </div>`;
}

/* ==========================================================================
   Stats & profile
   ========================================================================== */
function statsPage() {
  return `
  <main class="page">
    <div class="section-head page-title"><h1>Stats</h1></div>
    ${statsDashboard(state.stats)}
  </main>`;
}

function timezoneOptions(selected) {
  let zones = [];
  try { zones = Intl.supportedValuesOf("timeZone"); } catch { zones = []; }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  if (selected && !zones.includes(selected)) zones.unshift(selected);
  return zones.map((z) => `<option value="${esc(z)}" ${z === selected ? "selected" : ""}>${esc(z.replace(/_/g, " "))}</option>`).join("");
}

function profilePage() {
  const p = state.profile;
  return `
  <main class="page narrow">
    <div class="section-head page-title"><h1>Profile</h1></div>
    <form class="panel form-panel" data-form="profile" novalidate>
      <label class="field"><span>Name</span><input name="full_name" value="${esc(p.full_name)}" maxlength="120" required></label>
      <label class="field"><span>Email</span><input value="${esc(p.email || "")}" disabled></label>
      <label class="field"><span>Time zone</span>
        <select name="timezone">${timezoneOptions(p.timezone)}</select></label>
      <p class="form-error" role="alert"></p>
      <button class="btn btn-primary" type="submit">Save</button>
    </form>
    <form class="panel form-panel" data-form="password" novalidate>
      <h3>Change password</h3>
      <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" minlength="8"></label>
      <p class="form-error" role="alert"></p>
      <button class="btn btn-primary" type="submit">Change password</button>
    </form>
    <button class="btn btn-ghost" data-action="sign-out">${ICON.logout(18)} Log out</button>
  </main>`;
}

async function submitProfile(form) {
  const kind = form.dataset.form;
  const data = Object.fromEntries(new FormData(form));
  const errorEl = $(".form-error", form);
  const btn = $("button[type=submit]", form);
  errorEl.textContent = "";
  try {
    if (kind === "profile") {
      const name = (data.full_name || "").trim();
      if (!name) { errorEl.textContent = "Your name can't be empty."; return; }
      btn.disabled = true;
      state.profile = await api.updateMyProfile(state.profile.id, { full_name: name, timezone: data.timezone });
      state.stats = null;
      toast("Profile saved");
      renderCurrent();
    } else {
      if ((data.password || "").length < 8) { errorEl.textContent = "The password must have at least 8 characters."; return; }
      btn.disabled = true;
      await api.auth.updatePassword(data.password);
      form.reset();
      toast("Password updated");
    }
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Modal (quiz review) ---------- */
function openModal(title, html) {
  const root = $("#modal-root");
  if (!root) return;
  root.innerHTML = `<div class="overlay" data-action="close-modal-bg"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button class="icon-btn" data-action="close-modal" aria-label="Close">${ICON.close(20)}</button></div>
    <div class="modal-content">${html}</div></div></div>`;
  document.body.classList.add("no-scroll");
  focusDialog($(".modal", root), "[data-action=close-modal]");
}
function closeModal() {
  const root = $("#modal-root");
  if (root) root.innerHTML = "";
  document.body.classList.toggle("no-scroll", !!state.overlayBookId);
  restoreFocus();
}

/* ==========================================================================
   Events
   ========================================================================== */
document.addEventListener("submit", (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form) return;
  e.preventDefault();
  if (["login", "signup", "forgot", "reset"].includes(form.dataset.form)) submitAuth(form);
  else submitProfile(form);
});

document.addEventListener("input", (e) => {
  if (e.target.dataset.input === "search") {
    state.search = e.target.value;
    const grid = $(".grid") || $(".state-view.empty");
    if (grid) grid.outerHTML = libraryGrid();
    $("[data-action=toggle-filter]")?.classList.toggle("on", filtering());
  }
});

document.addEventListener("click", async (e) => {
  if (Reader.active || QuizRunner.active) return;
  // the boot error screen ("Try again") can appear before anyone is signed in
  if (!state.session) { if (e.target.closest('[data-action="retry"]')) location.reload(); return; }
  const el = e.target.closest("[data-action]");

  if (state.accountMenuOpen && !e.target.closest(".account")) {
    state.accountMenuOpen = false;
    renderCurrent();
  }
  if (state.filterOpen && !e.target.closest(".lib-tools")) {
    state.filterOpen = false;
    renderCurrent();
  }
  if (!el) return;
  const action = el.dataset.action;
  if ((action === "close-overlay-bg" || action === "close-modal-bg") && e.target !== el) return;

  switch (action) {
    case "retry": loadAndRender(); break;
    case "toggle-theme":
      setTheme(currentTheme() === "dark" ? "light" : "dark");
      renderCurrent();
      break;
    case "toggle-account":
      state.accountMenuOpen = !state.accountMenuOpen;
      renderCurrent();
      if (state.accountMenuOpen && e.detail === 0) $(".menu .menu-item")?.focus();  // opened from the keyboard
      break;
    case "sign-out":
      try { await api.auth.signOut(); } catch (err) { toast(err.message, "error"); }
      break;
    case "status-filter": state.statusFilter = el.dataset.id; state.gridSwap = true; renderCurrent(); break;
    case "toggle-filter":
      state.filterOpen = !state.filterOpen;
      renderCurrent();
      if (state.filterOpen) $(".filter-pop .search")?.focus();
      break;
    case "toggle-lang":
      state.lang = otherLang(state.lang);
      state.langPicked = true;
      try { localStorage.setItem(`rp_lang:${state.profile.id}`, state.lang); } catch { /* private mode */ }
      state.gridSwap = true;
      renderCurrent();
      break;
    case "open-book": state.overlayBookId = el.dataset.id; state.lastOpenedBook = el.dataset.id; renderCurrent(); break;
    case "close-overlay":
    case "close-overlay-bg":
      state.overlayBookId = null;
      renderCurrent();
      break;
    case "close-modal":
    case "close-modal-bg":
      closeModal();
      break;
    case "start-reading": {
      const inProgress = continueBook();
      if (inProgress) location.hash = `#/read/${inProgress.id}`;
      else {
        const next = state.library.find((b) => bookStatus(b) === "unread") || state.library[0];
        if (next) { state.overlayBookId = next.id; state.lastOpenedBook = null; renderCurrent(); }
      }
      break;
    }
    case "read-book": {
      const b = state.library.find((x) => x.id === el.dataset.id);
      if (!b) return;
      el.disabled = true;
      try {
        // a finished book starts a new read-through; one already restarted (nothing read yet) is reused
        if (b.progress?.status === "completed") await api.startNewPass(b.id);
        state.overlayBookId = null;
        location.hash = `#/read/${b.id}`;
      } catch (err) {
        el.disabled = false;
        toast(err.message, "error");
      }
      break;
    }
    case "refresh-stats":
      state.stats = null;
      loadAndRender();
      break;
    case "review-attempt": {
      openModal("Quiz review", loadingView());
      try {
        const answers = await api.getAttemptAnswers(el.dataset.id);
        const c = $(".modal-content");
        if (c) c.innerHTML = attemptReview(answers);
      } catch (err) {
        const c = $(".modal-content");
        if (c) c.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
      }
      break;
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (Reader.active || QuizRunner.active) return;
  const dialog = $("#modal-root .modal") || $(".book-modal");
  if (e.key === "Tab") return trapTab(e, dialog);
  // account menu: arrow keys move between items
  if (state.accountMenuOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    const items = [...document.querySelectorAll(".menu .menu-item")];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    return;
  }
  if (e.key !== "Escape") return;
  if ($("#modal-root")?.innerHTML) return closeModal();
  if (state.overlayBookId || state.accountMenuOpen || state.filterOpen) {
    const fromMenu = state.accountMenuOpen;
    const fromFilter = state.filterOpen && !state.overlayBookId;
    state.overlayBookId = null;
    state.accountMenuOpen = false;
    state.filterOpen = false;
    renderCurrent();
    if (fromMenu) $(".account-btn")?.focus();
    if (fromFilter) $("[data-action=toggle-filter]")?.focus();
  }
});

/* ==========================================================================
   Boot
   ========================================================================== */
async function setSession(session) {
  state.session = session;
  state.library = null;
  state.stats = null;
  if (!session) { state.profile = null; return; }
  try {
    state.profile = await api.getMyProfile(session.user.id);
  } catch (err) {
    state.profile = { id: session.user.id, full_name: session.user.user_metadata?.full_name || "", email: session.user.email, role: "student" };
    toast(err.message, "error");
  }
  let saved = null;
  try { saved = localStorage.getItem(`rp_lang:${session.user.id}`); } catch { /* private mode */ }
  state.lang = saved === "pt" || saved === "en" ? saved : state.profile.default_language === "pt" ? "pt" : "en";
  state.langPicked = saved === "pt" || saved === "en";
  flushPendingReads(session.user.id);
}

async function boot() {
  if (!isConfigured) { app().innerHTML = notConfiguredView(); return; }
  if (/type=recovery/.test(location.hash)) state.recovering = true;
  app().innerHTML = loadingView();
  try {
    await setSession(await api.auth.session());
  } catch (err) {
    app().innerHTML = `<main class="page">${errorView(err.message)}</main>`;
    return;
  }
  // Supabase recommends not calling other Supabase functions inside this
  // callback (it can deadlock), so the work is deferred to the next tick.
  api.auth.onChange((event, session) => setTimeout(() => onAuthEvent(event, session), 0));
  route();
}

async function onAuthEvent(event, session) {
  if (event === "PASSWORD_RECOVERY") {
      state.recovering = true;
      await setSession(session);
      location.hash = "#/reset";
      return route();
    }
    if (event === "SIGNED_IN" && session?.user?.id !== state.session?.user?.id) {
      await setSession(session);
      if (PUBLIC_VIEWS.includes(state.view) && !state.recovering) location.hash = "#/home";
      else route();
    } else if (event === "SIGNED_OUT") {
      Reader.leave();
      QuizRunner.leave();
      await setSession(null);
      location.hash = "#/login";
      route();
    } else if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
      state.session = session;
    }
}

boot();
