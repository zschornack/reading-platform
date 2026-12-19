/* ==========================================================================
   Reader
   --------------------------------------------------------------------------
   Walks through a book step by step:
     chapter intro → pages (with any quick-check question placed after a
     page) → chapter summary → … → end-of-book questions → book summary.

   Two reading modes (pause menu → Reading mode):
     Page  (default): the whole page is on screen, Next goes to the next page.
     Focus (from the pilot): one sentence at a time, the next ones blurred.

   Reading time is measured in the background (js/lib/wpm.js); nothing on
   screen shows a clock. Each finished page is sent to record_page_read; the
   request is queued in localStorage so a lost connection or a closed tab
   doesn't lose it, and the server ignores duplicates.
   ========================================================================== */
import * as api from "./lib/api.js";
import { splitParagraphs, splitSentences, countWords } from "./lib/text.js";
import { Stopwatch, PageMeasure, wpmOf } from "./lib/wpm.js";
import { $, $$, esc, ICON, cover, formatDuration, toast, setTheme, currentTheme, loadingView, errorView, isNativeControl, trapTab } from "./lib/util.js";

const NEW_SESSION_AFTER_MS = 30 * 60 * 1000;
const PENDING_KEY = "rp_pending_reads";
const pref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const savePref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

/* ---------------- Offline-safe queue for page reads ---------------- */
const Pending = {
  load() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || "[]"); } catch { return []; } },
  save(list) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(list)); } catch {} },
  add(item) { const l = this.load(); l.push(item); this.save(l); },
  remove(key) { this.save(this.load().filter((x) => x.key !== key)); },
};
const isRetryable = (err) => !navigator.onLine || /connection|fetch|network|timeout|50\d/i.test(err?.message || "");

let flushing = null;
/* Sends queued reads in order. Returns true when the queue is empty. */
export function flushPendingReads(userId) {
  if (flushing) return flushing;
  flushing = (async () => {
    // Re-read the queue after every request: pages finished meanwhile are sent too.
    for (;;) {
      const item = Pending.load().find((x) => x.userId === userId);
      if (!item) return true;
      try {
        const res = await api.recordPageRead(item);
        Pending.remove(item.key);
        Reader.onRecorded(item, res);
      } catch (err) {
        if (isRetryable(err) && (item.tries = (item.tries || 0) + 1) < 20) {
          Pending.save(Pending.load().map((x) => (x.key === item.key ? item : x)));
          setTimeout(() => flushPendingReads(userId), 5000);
          return false;
        }
        Pending.remove(item.key);
        console.warn("Page read dropped", err);
      }
    }
  })().finally(() => (flushing = null));
  return flushing;
}

/* ============================================================== Reader === */
export const Reader = {
  active: false,

  async enter(bookId, { preview = false, user, onExit }) {
    this.active = true;
    this.preview = preview;
    this.user = user;
    this.onExit = onExit;
    this.paused = false;
    this.panel = "main";
    this.mode = pref("rp_reader_mode", "page");
    this.fontSize = pref("rp_reader_fs", "m");
    this.sw = new Stopwatch();
    this.liveKey = null;
    this.measures = new Map();
    this.unitsDone = new Map();
    this.sessionId = crypto.randomUUID();
    this.lastActive = Date.now();
    this.busy = false;
    document.body.classList.add("no-scroll");
    document.getElementById("app").innerHTML = `<div class="reader">${loadingView("Opening your book…")}</div>`;

    try {
      const data = await api.loadBookForReading(bookId, { preview, userId: user.id });
      if (!this.active) return;
      this.setup(data);
    } catch (err) {
      if (!this.active) return;
      document.getElementById("app").innerHTML = `<div class="reader">${errorView(err.message, "reader-retry")}
        <p class="center"><a class="link-btn" href="#/library">Back to library</a></p></div>`;
      this._retry = () => this.enter(bookId, { preview, user, onExit });
      return;
    }
    if (!preview) flushPendingReads(user.id);
  },

  leave() {
    if (!this.active) return;
    this.sw?.stop();
    this.active = false;
    this.book = null;
    document.body.classList.remove("no-scroll");
  },

  setup(data) {
    const { book, chapters, pages, questions, progress, reads, attempt, answers } = data;
    this.book = book;
    this.progress = progress;
    this.attemptId = attempt?.id || null;
    this.attempt = attempt;
    this.reviewOnly = !this.preview && progress?.status === "completed";

    const chIndex = Object.fromEntries(chapters.map((c, i) => [c.id, i]));
    this.chapters = chapters.map((c) => ({ ...c, pages: [] }));
    pages
      .slice()
      .sort((a, b) => chIndex[a.chapter_id] - chIndex[b.chapter_id] || a.position - b.position)
      .forEach((p) => this.chapters[chIndex[p.chapter_id]]?.pages.push(p));
    this.chapters = this.chapters.filter((c) => c.pages.length);
    this.pages = this.chapters.flatMap((c, ci) => c.pages.map((p) => Object.assign(p, { ci })));
    this.pages.forEach((p, i) => {
      p.n = i + 1;
      p.paragraphs = splitParagraphs(p.content);
      p.sentences = splitSentences(p.content);
    });

    const pageIds = new Set(this.pages.map((p) => p.id));
    this.questionsByPage = new Map();
    this.endQuestions = [];
    questions.forEach((q) => {
      if (q.page_id && pageIds.has(q.page_id)) {
        if (!this.questionsByPage.has(q.page_id)) this.questionsByPage.set(q.page_id, []);
        this.questionsByPage.get(q.page_id).push(q);
      } else this.endQuestions.push(q);
    });
    this.questions = questions;
    this.reads = new Map(reads.map((r) => [r.page_id, r]));
    this.answers = new Map(answers.map((a) => [a.question_id, a]));

    if (!this.pages.length) {
      document.getElementById("app").innerHTML = `<div class="reader">${errorView("This book has no pages yet.", "reader-exit")}</div>`;
      return;
    }
    this.buildSteps();
    this.pos = this.reviewOnly ? this.steps.length - 1 : this.resumePos();
    this.renderShell();
    this.enterStep();
  },

  /* ---------------- Steps ---------------- */
  buildSteps() {
    const steps = [];
    this.chapters.forEach((ch, ci) => {
      steps.push({ type: "intro", ci });
      ch.pages.forEach((p) => {
        if (this.mode === "focus") p.sentences.forEach((_, si) => steps.push({ type: "unit", ci, page: p, si }));
        else steps.push({ type: "unit", ci, page: p, si: null });
        if (!this.reviewOnly) (this.questionsByPage.get(p.id) || []).forEach((q) => steps.push({ type: "question", ci, q }));
      });
      steps.push({ type: "chapterEnd", ci });
    });
    if (!this.reviewOnly) this.endQuestions.forEach((q) => steps.push({ type: "question", ci: this.chapters.length - 1, q }));
    steps.push({ type: "bookEnd" });
    this.steps = steps;
  },

  isDone(s) {
    if (s.type === "unit") return this.reads.has(s.page.id) || (s.si !== null && s.si < (this.unitsDone.get(s.page.id) || 0));
    if (s.type === "question") return this.answers.has(s.q.id);
    return true;
  },
  /* First step the student hasn't completed (pages unread, questions unanswered). */
  frontier() {
    if (this.reviewOnly) return this.steps.length - 1;
    const i = this.steps.findIndex((s) => (s.type === "unit" || s.type === "question") && !this.isDone(s));
    return i < 0 ? this.steps.length - 1 : i;
  },
  resumePos() {
    const f = this.frontier();
    return f > 0 && this.steps[f - 1].type === "intro" ? f - 1 : f;
  },
  get step() { return this.steps[this.pos]; },

  /* ---------------- Measurement ---------------- */
  unitKey(s) { return s.type === "unit" ? `${s.page.id}:${s.si ?? "p"}` : null; },
  isLive(s) {
    if (this.preview || this.reviewOnly || s.type !== "unit" || this.reads.has(s.page.id)) return false;
    return s.si === null || s.si === (this.unitsDone.get(s.page.id) || 0);
  },
  syncClock() {
    const s = this.step;
    const key = s && this.isLive(s) ? this.unitKey(s) : null;
    if (key !== this.liveKey) {
      this.sw.stop();
      if (key && this.liveKey && key !== this.liveKey) this.sw.reset();
      this.liveKey = key || this.liveKey;
    }
    const shouldRun = key && !this.paused && !document.hidden && document.hasFocus();
    if (shouldRun) this.sw.start(); else this.sw.stop();
  },
  finishUnit(s) {
    const page = s.page;
    const ms = this.sw.elapsed();
    this.sw.stop();
    this.sw.reset();
    this.liveKey = null;
    if (!this.measures.has(page.id)) this.measures.set(page.id, new PageMeasure(page.word_count));
    const m = this.measures.get(page.id);
    const words = s.si === null ? page.word_count : countWords(page.sentences[s.si]);
    m.addUnit(words, ms);
    const done = (this.unitsDone.get(page.id) || 0) + 1;
    this.unitsDone.set(page.id, done);
    if (s.si === null || done >= page.sentences.length) this.finishPage(page, m);
  },
  finishPage(page, m) {
    const r = m.result();
    this.measures.delete(page.id);
    // optimistic local copy (replaced by the server's values when it answers)
    this.reads.set(page.id, { page_id: page.id, words: page.word_count, active_ms: r.active_ms, measured_words: r.valid ? r.measured_words : 0, measured_ms: r.valid ? r.measured_ms : 0, is_valid: r.valid });
    if (Date.now() - this.lastActive > NEW_SESSION_AFTER_MS) this.sessionId = crypto.randomUUID();
    this.lastActive = Date.now();
    Pending.add({
      key: `${this.user.id}:${page.id}:${this.progress?.pass_no || 1}`,
      userId: this.user.id, bookId: this.book.id, sessionId: this.sessionId, pageId: page.id,
      active_ms: r.active_ms, measured_words: r.measured_words, measured_ms: r.measured_ms,
    });
    flushPendingReads(this.user.id);
  },
  onRecorded(item, res) {
    if (!this.active || !this.book || item.bookId !== this.book.id || !res?.recorded) return;
    this.reads.set(item.pageId, {
      page_id: item.pageId, words: res.words, active_ms: res.active_ms, is_valid: res.is_valid,
      measured_words: res.is_valid ? res.measured_words : 0, measured_ms: res.is_valid ? res.measured_ms : 0,
    });
  },

  /* ---------------- Navigation ---------------- */
  enterStep() {
    this.selected = null;
    this.checked = false;
    const s = this.step;
    this.renderStage();
    this.renderTop();
    this.renderBottom();
    this.syncClock();
    if (s.type === "bookEnd") this.onBookEnd();
  },

  async primary() {
    if (this.paused || this.busy) return;
    const s = this.step;
    if (s.type === "question" && !this.checked && !this.answers.has(s.q.id)) {
      if (this.selected !== null) await this.checkAnswer();
      return;
    }
    if (s.type === "bookEnd") return this.exit();
    if (s.type === "unit" && this.isLive(s)) this.finishUnit(s);
    if (this.pos < this.steps.length - 1) this.pos++;
    this.enterStep();
  },

  back() {
    if (this.paused || this.busy) return;
    for (let i = this.pos - 1; i >= 0; i--) {
      if (this.steps[i].type === "unit") { this.pos = i; this.enterStep(); return; }
    }
  },
  canGoBack() { return this.steps.slice(0, this.pos).some((s) => s.type === "unit"); },

  exit() {
    this.leave();
    this.onExit?.();
  },

  setMode(mode) {
    if (mode === this.mode) return;
    const page = this.step.page || null;
    // a half-measured page restarts in the new mode
    if (page && !this.reads.has(page.id)) { this.measures.delete(page.id); this.unitsDone.delete(page.id); }
    this.sw.stop(); this.sw.reset(); this.liveKey = null;
    const cur = this.step;
    this.mode = mode;
    savePref("rp_reader_mode", mode);
    this.buildSteps();
    let idx = page ? this.steps.findIndex((s) => s.type === "unit" && s.page.id === page.id) : -1;
    if (idx < 0) idx = this.steps.findIndex((s) => s.type === cur.type && s.ci === cur.ci && (s.q?.id ?? null) === (cur.q?.id ?? null));
    this.pos = Math.max(0, Math.min(idx < 0 ? this.resumePos() : idx, this.frontier()));
    this.$track = null;
    this.enterStep();
  },

  jumpToChapter(ci) {
    const idx = this.steps.findIndex((s) => s.type === "intro" && s.ci === ci);
    if (idx < 0 || idx > this.frontier()) return;
    this.pos = idx;
    this.resume();
    this.enterStep();
  },

  /* ---------------- Quiz ---------------- */
  selectOption(i) {
    const s = this.step;
    if (this.checked || s.type !== "question" || this.answers.has(s.q.id) || this.busy) return;
    if (i < 0 || i >= s.q.options.length) return;
    this.selected = i;
    $$(".option", this.$stage).forEach((b, j) => { b.classList.toggle("selected", j === i); b.setAttribute("aria-checked", String(j === i)); });
    this.renderBottom();
  },

  async checkAnswer() {
    const s = this.step, q = s.q;
    const option = q.options[this.selected];
    let result;
    if (this.preview) {
      result = { selected_option_id: option.id, correct_option_id: q.correct_option_id, is_correct: option.id === q.correct_option_id };
    } else {
      this.busy = true;
      this.renderBottom();
      try {
        if (!this.attemptId) this.attemptId = await api.startQuizAttempt(this.book.id, "reading");
        const r = await api.submitQuizAnswer(this.attemptId, q.id, option.id);
        result = { selected_option_id: r.selected_option_id, correct_option_id: r.correct_option_id, is_correct: r.is_correct };
      } catch (err) {
        this.busy = false;
        this.renderBottom();
        toast(err.message, "error");
        return;
      }
      this.busy = false;
    }
    if (this.step !== s) return;
    this.answers.set(q.id, result);
    this.checked = true;
    this.paintAnswer(q, result);
    if (result.is_correct) this.celebrate();
    this.renderBottom();
  },

  paintAnswer(q, a) {
    $$(".option", this.$stage).forEach((btn, i) => {
      btn.disabled = true;
      const id = q.options[i].id;
      btn.classList.toggle("selected", false);
      btn.setAttribute("aria-checked", String(id === a.selected_option_id));
      if (id === a.correct_option_id) btn.classList.add("correct");
      else if (id === a.selected_option_id) btn.classList.add("wrong");
    });
  },

  /* ---------------- End of book ---------------- */
  async onBookEnd() {
    if (this.preview || this.reviewOnly || this.completing) return;
    this.completing = true;
    try {
      const empty = await flushPendingReads(this.user.id);
      if (!empty) throw new Error("Some pages are still being saved. Check your connection.");
      const r = await api.completeBook(this.book.id);
      if (!r.completed) throw new Error(`${r.pages_missing} page(s) were not saved. Go back and read them again.`);
      if (this.attemptId) await api.finishQuizAttempt(this.attemptId).catch(() => {});
      if (this.progress) this.progress.status = "completed";
      else this.progress = { status: "completed", pass_no: 1 };
      this.reviewOnly = true;
      const el = $(".save-state", this.$stage);
      if (el) el.textContent = "Saved to your stats ✓";
      this.renderBottom();
    } catch (err) {
      toast(err.message, "error");
      const el = $(".save-state", this.$stage);
      if (el) el.innerHTML = `<button class="link-btn" data-r="retry-complete">${ICON.refresh(16)} Try saving again</button>`;
    } finally {
      this.completing = false;
    }
  },

  async readAgain() {
    if (this.busy) return;
    this.busy = true;
    try {
      await api.startNewPass(this.book.id);
      const user = this.user, onExit = this.onExit, id = this.book.id;
      this.leave();
      await this.enter(id, { user, onExit });
    } catch (err) {
      toast(err.message, "error");
    } finally {
      this.busy = false;
    }
  },

  /* ---------------- Pause menu ---------------- */
  pause() {
    if (this.paused || !this.book) return;
    this.paused = true;
    this.panel = "main";
    this.syncClock();
    this.renderPause();
  },
  resume() {
    const wasOpen = !!$(".pause", this.$root);
    this.paused = false;
    $(".pause", this.$root)?.remove();
    this.syncClock();
    // focus goes back to the reader's main button, so Enter keeps meaning "Next"
    if (wasOpen) $("#bottom [data-r=primary]", this.$root)?.focus({ preventScroll: true });
  },

  /* ==================== Rendering ==================== */
  renderShell() {
    const b = this.book;
    document.getElementById("app").innerHTML = `
    <div class="reader fs-${this.fontSize}">
      ${this.preview ? `<div class="preview-banner">${ICON.eye(16)} Preview — nothing is saved${this.book.status === "draft" ? " · this book is a draft" : ""}</div>` : ""}
      <div class="reader-top">
        <div class="rt-left">
          <button class="square-btn" data-r="pause" aria-label="Pause and open menu">${ICON.pause(22)}</button>
          <div class="rt-progress"><span class="rt-progress-label">Page</span><span class="rt-progress-value" id="rt-page">—</span></div>
        </div>
        <button class="rt-right" data-r="pause" aria-label="Open menu">
          <div class="rt-text"><strong>${esc(b.title)}</strong><small id="rt-chapter"></small></div>
          ${cover(b, "cover-mini")}
        </button>
      </div>
      <div class="reader-stage" id="stage"></div>
      <div class="reader-bottom" id="bottom"></div>
    </div>`;
    this.$root = $(".reader");
    this.$stage = $("#stage");
    this.$bottom = $("#bottom");
    this.$track = null;
  },

  currentChapterIndex() {
    const s = this.step;
    return s.ci ?? this.chapters.length - 1;
  },

  renderTop() {
    const ci = this.currentChapterIndex();
    const ch = this.chapters[ci];
    $("#rt-chapter").textContent = `${ci + 1}. ${ch.title || `Chapter ${ci + 1}`}`;
    const s = this.step;
    let pageN = s.page?.n;
    if (!pageN) {
      for (let i = this.pos; i >= 0; i--) if (this.steps[i].page) { pageN = this.steps[i].page.n; break; }
    }
    $("#rt-page").textContent = `${pageN || 1} / ${this.pages.length}`;
  },

  renderStage() {
    const s = this.step;
    if (s.type === "unit") return s.si === null ? this.renderPage(s) : this.renderSentences(s);
    this.$track = null;
    let html = "";
    if (s.type === "intro") {
      const ch = this.chapters[s.ci];
      html = `<div class="center-view intro">
        ${cover(this.book, "cover-intro")}
        <p class="intro-num">Chapter ${s.ci + 1}</p>
        <h1 class="intro-title">${esc(ch.title || `Chapter ${s.ci + 1}`)}</h1>
      </div>`;
    } else if (s.type === "question") {
      const q = s.q, a = this.answers.get(q.id);
      html = `<div class="center-view quiz">
        <p class="quiz-label">Quick check</p>
        <h2 class="quiz-q" id="quiz-q">${esc(q.prompt)}</h2>
        <div class="options" role="radiogroup" aria-labelledby="quiz-q">
          ${q.options.map((o, i) => `<button class="option" data-r="option" data-i="${i}" role="radio" aria-checked="false"><span class="key">${i + 1}</span><span>${esc(o.text)}</span></button>`).join("")}
        </div>
      </div>`;
      this.$stage.innerHTML = html;
      if (a) { this.checked = true; this.paintAnswer(q, a); }
      return;
    } else if (s.type === "chapterEnd") {
      const ch = this.chapters[s.ci];
      const qs = ch.pages.flatMap((p) => this.questionsByPage.get(p.id) || []);
      html = this.summary(cover(this.book, "cover-intro pop"), `Chapter ${s.ci + 1} complete!`, ch.title, this.totalsFor(ch.pages), this.quizScore(qs));
    } else if (s.type === "bookEnd") {
      const first = this.user?.full_name?.split(" ")[0] || "reader";
      html = this.summary(`<div class="done-badge pop">${ICON.check(44)}</div>`, `You finished ${esc(this.book.title)}!`, `Great job, ${first}!`, this.totalsFor(this.pages), this.quizScore(this.questions), true);
    }
    this.$stage.innerHTML = html;
  },

  totalsFor(pages) {
    let words = 0, ms = 0, mw = 0, mms = 0;
    pages.forEach((p) => {
      const r = this.reads.get(p.id);
      if (!r) return;
      words += r.words; ms += r.active_ms;
      if (r.is_valid) { mw += r.measured_words; mms += r.measured_ms; }
    });
    return { words, ms, wpm: wpmOf(mw, mms) };
  },
  quizScore(qs) {
    if (!qs.length) return "—";
    return `${qs.filter((q) => this.answers.get(q.id)?.is_correct).length}/${qs.length}`;
  },

  summary(icon, title, sub, t, quiz, isBookEnd = false) {
    const note = this.preview ? `<p class="muted small">Preview: these numbers are not saved.</p>`
      : isBookEnd && !this.reviewOnly ? `<p class="muted small save-state">Saving…</p>` : "";
    return `<div class="center-view summary">
      ${icon}
      <h1 class="summary-title">${title}</h1>
      <p class="muted">${esc(sub)}</p>
      <div class="summary-tiles">
        <div class="tile"><span class="tile-label">Speed</span><span class="tile-value">${t.wpm ?? "—"}</span><span class="tile-sub">WPM</span></div>
        <div class="tile"><span class="tile-label">Words</span><span class="tile-value">${t.words}</span></div>
        <div class="tile"><span class="tile-label">Time</span><span class="tile-value">${formatDuration(t.ms)}</span></div>
        <div class="tile"><span class="tile-label">Quiz</span><span class="tile-value">${quiz}</span></div>
      </div>
      ${note}
    </div>`;
  },

  renderPage(s) {
    this.$track = null;
    this.$stage.innerHTML = `<div class="page-view" tabindex="-1">
      <article class="page-text" aria-label="Page ${s.page.n}">
        ${s.page.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}
      </article>
    </div>`;
    $(".page-view", this.$stage).scrollTop = 0;
  },

  /* Focus mode (pilot): read sentences above, current one highlighted,
     the next two blurred below. The track slides to keep the current one centred. */
  renderSentences(s) {
    const page = s.page;
    if (!this.$track || this.$track.dataset.page !== page.id) {
      this.$stage.innerHTML = `<div class="track" data-page="${page.id}">
        ${page.sentences.map((t, i) => `<p class="sentence" data-i="${i}">${esc(t)}</p>`).join("")}
      </div>`;
      this.$track = $(".track", this.$stage);
      this.$track.classList.add("no-anim");
    }
    $$(".sentence", this.$track).forEach((el, i) => {
      el.className = "sentence " + (i < s.si ? "read" : i === s.si ? "current" : i <= s.si + 2 ? "upcoming" : "hidden");
    });
    this.centerTrack();
  },

  centerTrack() {
    if (!this.$track) return;
    const cur = $(".sentence.current", this.$track);
    if (!cur) return;
    const y = this.$stage.clientHeight / 2 - (cur.offsetTop + cur.offsetHeight / 2);
    this.$track.style.transform = `translate(-50%, ${y}px)`;
    if (this.$track.classList.contains("no-anim")) {
      void this.$track.offsetWidth;
      this.$track.classList.remove("no-anim");
    }
  },

  renderBottom() {
    const s = this.step;
    const bar = this.$bottom;
    bar.className = "reader-bottom";
    const back = (enabled) =>
      `<button class="square-btn back-btn" data-r="back" ${enabled ? "" : "disabled"} aria-label="Previous page">${ICON.left(22)}</button>`;
    const next = (label, cls = "btn-primary", disabled = false) =>
      `<button class="btn ${cls} next-btn" data-r="primary" ${disabled ? "disabled" : ""}><span>${label}</span>${ICON.right(22)}</button>`;

    if (s.type === "question" && (this.checked || this.answers.has(s.q.id))) {
      const a = this.answers.get(s.q.id);
      const ok = a?.is_correct;
      const right = s.q.options.find((o) => o.id === a?.correct_option_id);
      bar.classList.add(ok ? "is-correct" : "is-wrong");
      bar.innerHTML = `<div class="bottom-inner feedback">
        <div class="fb-text" role="status">
          <strong>${ok ? "Correct!" : "Not quite"}</strong>
          <span>${ok ? "Great reading!" : right ? `Answer: ${esc(right.text)}` : ""}</span>
        </div>
        ${next("Continue", ok ? "btn-success" : "btn-danger")}
      </div>`;
      return;
    }

    let html;
    const canBack = this.canGoBack();
    if (s.type === "unit") {
      const lastUnitOfPage = s.si === null || s.si === s.page.sentences.length - 1;
      html = back(canBack) + next(lastUnitOfPage ? "Next page" : "Next");
    } else if (s.type === "intro") html = back(canBack) + next("Start");
    else if (s.type === "question") html = back(false) + next(this.busy ? "Checking…" : "Check", "btn-primary", this.selected === null || this.busy);
    else if (s.type === "chapterEnd") html = back(canBack) + next("Continue");
    else {
      const again = !this.preview && this.reviewOnly
        ? `<button class="btn btn-ghost" data-r="read-again">${ICON.refresh(20)} Read again</button>` : "";
      html = again + next(this.preview ? "Close preview" : "Back to library");
    }
    bar.innerHTML = `<div class="bottom-inner">${html}</div>`;
  },

  celebrate() {
    const el = document.createElement("div");
    el.className = "celebrate";
    const sparks = Array.from({ length: 12 }, (_, i) => `<i style="--a:${i * 30}deg"></i>`).join("");
    el.innerHTML = `<div class="celebrate-inner"><div class="sparks">${sparks}</div><span>Correct!</span></div>`;
    this.$stage.appendChild(el);
    setTimeout(() => el.remove(), 1500);
  },

  renderPause() {
    $(".pause", this.$root)?.remove();
    const b = this.book;
    const pct = this.pages.filter((p) => this.reads.has(p.id)).length / this.pages.length;
    const C = 2 * Math.PI * 15;
    const ci = this.currentChapterIndex();
    const frontier = this.frontier();
    const dark = currentTheme() === "dark";

    let left;
    if (this.panel === "chapters") {
      left = `
        <button class="pm-item" data-r="panel" data-panel="main">${ICON.left(20)}<span>Back</span></button>
        <div class="chapter-list">
          ${this.chapters.map((ch, i) => {
            const introIdx = this.steps.findIndex((s) => s.type === "intro" && s.ci === i);
            const unlocked = introIdx <= frontier;
            const done = ch.pages.every((p) => this.reads.has(p.id));
            return `<button class="chapter-row ${i === ci ? "current" : ""}" data-r="chapter" data-ci="${i}" ${unlocked ? "" : "disabled"}>
              <span class="ch-icon">${i + 1}</span>
              <span class="ch-text"><small>Chapter ${i + 1}</small>${esc(ch.title || `Chapter ${i + 1}`)}</span>
              <span class="ch-state">${done ? ICON.check(16) : unlocked ? "" : ICON.lock(16)}</span>
            </button>`;
          }).join("")}
        </div>`;
    } else if (this.panel === "shortcuts") {
      const row = (k, d) => `<div class="sc-row"><span>${k}</span><span>${d}</span></div>`;
      left = `
        <button class="pm-item" data-r="panel" data-panel="main">${ICON.left(20)}<span>Back</span></button>
        <div class="shortcuts">
          ${row("<kbd>Enter</kbd> <kbd>Space</kbd> <kbd>→</kbd>", "Next / Check / Continue")}
          ${row("<kbd>←</kbd>", "Previous page")}
          ${row("<kbd>1</kbd>–<kbd>6</kbd>", "Pick a quiz answer")}
          ${row("<kbd>Esc</kbd> <kbd>P</kbd>", "Pause / resume")}
        </div>`;
    } else if (this.panel === "display") {
      const opt = (r, val, label, on, name = "") => `<button class="seg ${on ? "on" : ""}" data-r="${r}" data-v="${val}" aria-pressed="${on}" ${name ? `aria-label="${name}"` : ""}>${label}</button>`;
      left = `
        <button class="pm-item" data-r="panel" data-panel="main">${ICON.left(20)}<span>Back</span></button>
        <div class="display-panel">
          <p class="pm-label">Reading mode</p>
          <div class="segmented" role="group" aria-label="Reading mode">
            ${opt("mode", "page", `${ICON.page(16)} Whole page`, this.mode === "page")}
            ${opt("mode", "focus", `${ICON.focus(16)} One sentence`, this.mode === "focus")}
          </div>
          <p class="pm-label">Text size</p>
          <div class="segmented" role="group" aria-label="Text size">
            ${opt("fs", "s", "A", this.fontSize === "s", "Small text")}
            ${opt("fs", "m", '<span style="font-size:1.2em">A</span>', this.fontSize === "m", "Medium text")}
            ${opt("fs", "l", '<span style="font-size:1.45em">A</span>', this.fontSize === "l", "Large text")}
          </div>
          <p class="pm-label">Theme</p>
          <div class="segmented" role="group" aria-label="Theme">
            ${opt("theme", "light", `${ICON.sun(16)} Day`, !dark)}
            ${opt("theme", "dark", `${ICON.moon(16)} Night`, dark)}
          </div>
        </div>`;
    } else {
      left = `
        <button class="pm-continue" data-r="resume"><span class="pm-play">${ICON.play(26)}</span><span>Continue</span></button>
        <div class="pm-list">
          <button class="pm-item" data-r="panel" data-panel="chapters"><span class="pm-ic">${ICON.bookmark(18)}</span><span>Chapters</span></button>
          <button class="pm-item" data-r="panel" data-panel="display"><span class="pm-ic">${ICON.text(18)}</span><span>Display</span></button>
          <button class="pm-item" data-r="library"><span class="pm-ic">${ICON.library(18)}</span><span>${this.preview ? "Close preview" : "To Library"}</span></button>
        </div>
        <button class="pm-item pm-bottom" data-r="panel" data-panel="shortcuts"><span class="pm-ic">${ICON.keyboard(18)}</span><span>Shortcuts</span></button>`;
    }

    const el = document.createElement("div");
    el.className = "pause";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Reading paused");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="pm-left">${left}</div>
      <div class="pm-cover">${cover(b, "cover-tilt")}</div>
      <div class="pm-right">
        <div class="rt-text"><strong>${esc(b.title)}</strong><small>${ci + 1}. ${esc(this.chapters[ci].title || `Chapter ${ci + 1}`)}</small></div>
        <svg class="ring" width="40" height="40" viewBox="0 0 40 40"><title>${Math.round(pct * 100)}% read</title>
          <circle cx="20" cy="20" r="15" class="ring-bg"/>
          <circle cx="20" cy="20" r="15" class="ring-fg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/>
        </svg>
      </div>`;
    this.$root.appendChild(el);
    // keyboard users land on the first control of the panel they opened
    $(this.panel === "main" ? "[data-r=resume]" : this.panel === "display" ? ".seg.on" : "[data-r=panel]", el)?.focus({ preventScroll: true });
  },
};

/* ---------------- Events ---------------- */
document.addEventListener("click", (e) => {
  if (!Reader.active) return;
  const el = e.target.closest("[data-r]");
  if (!el) {
    const a = e.target.closest("[data-action]");
    if (a?.dataset.action === "reader-retry") Reader._retry?.();
    if (a?.dataset.action === "reader-exit") Reader.exit();
    return;
  }
  if (el.disabled) return;
  switch (el.dataset.r) {
    case "pause": Reader.pause(); break;
    case "resume": Reader.resume(); break;
    case "primary": Reader.primary(); break;
    case "back": Reader.back(); break;
    case "option": Reader.selectOption(Number(el.dataset.i)); break;
    case "panel": Reader.panel = el.dataset.panel; Reader.renderPause(); break;
    case "chapter": Reader.jumpToChapter(Number(el.dataset.ci)); break;
    case "mode": Reader.resume(); Reader.setMode(el.dataset.v); Reader.pause(); Reader.panel = "display"; Reader.renderPause(); break;
    case "fs":
      Reader.fontSize = el.dataset.v; savePref("rp_reader_fs", el.dataset.v);
      Reader.$root.className = `reader fs-${el.dataset.v}`; Reader.centerTrack(); Reader.renderPause(); break;
    case "theme": setTheme(el.dataset.v); Reader.renderPause(); break;
    case "library": Reader.exit(); break;
    case "read-again": Reader.readAgain(); break;
    case "retry-complete": Reader.onBookEnd(); break;
  }
});

document.addEventListener("keydown", (e) => {
  if (!Reader.active || !Reader.book || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (Reader.paused) {
    if (k === "Escape" || k === "p" || k === "P") {
      e.preventDefault();
      if (Reader.panel !== "main") { Reader.panel = "main"; Reader.renderPause(); } else Reader.resume();
    } else trapTab(e, $(".pause", Reader.$root));
    return;
  }
  // Enter/Space on a focused button (Back, an answer, Read again…) activate
  // that button, as everywhere else; they mean "Next" only when nothing is focused.
  const onControl = isNativeControl(e.target) && !e.target.closest("[data-r=primary], .option.selected");
  if (k === "Escape" || k === "p" || k === "P") { e.preventDefault(); Reader.pause(); }
  else if ((k === "Enter" || k === " ") && onControl) return;
  else if (k === "Enter" || k === " " || k === "ArrowRight") { e.preventDefault(); document.activeElement?.blur(); Reader.primary(); }
  else if (k === "ArrowLeft") { e.preventDefault(); Reader.back(); }
  else if (/^[1-9]$/.test(k)) Reader.selectOption(Number(k) - 1);
});

/* The clock must not run while the student is elsewhere. */
document.addEventListener("visibilitychange", () => {
  if (!Reader.active || !Reader.book) return;
  if (document.hidden) Reader.pause(); else Reader.syncClock();
});
window.addEventListener("blur", () => Reader.active && Reader.book && Reader.syncClock());
window.addEventListener("focus", () => Reader.active && Reader.book && Reader.syncClock());
window.addEventListener("resize", () => Reader.active && Reader.$track && Reader.centerTrack());
window.addEventListener("online", () => Reader.user && flushPendingReads(Reader.user.id));
