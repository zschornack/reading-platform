/* ==========================================================================
   Reader
   --------------------------------------------------------------------------
   chapter intro → the chapter's pages, one sentence at a time, with any
   quizzes placed after a page → quizzes at the chapter's end → chapter done
   → … → end-of-book quizzes → done. Each quiz opens with a short card
   ("Quiz · 2 questions"), then its questions one at a time. A thin rule marks
   where one page ends and the next begins.

   The whole chapter sits on one track: sentences already read stay readable
   above, the current one is highlighted, the next ones are blurred. The
   student advances with Next, Enter/Space/↓, the mouse wheel or a swipe up.

   Reading time is measured per sentence in the background (js/lib/wpm.js).
   When a chapter's text is finished it is sent to record_page_read through a
   localStorage queue (survives a lost connection or a closed tab; the server
   ignores duplicates). Progress inside a chapter is kept in localStorage so a
   refresh continues on the same sentence.
   ========================================================================== */
import * as api from "./lib/api.js";
import { splitLines, countWords } from "./lib/text.js";
import { buildOutline } from "./lib/structure.js";
import { Stopwatch, PageMeasure, wpmOf } from "./lib/wpm.js";
import { $, $$, esc, ICON, cover, toast, setTheme, currentTheme, loadingView, errorView, isNativeControl, trapTab, setLangScheme, markOption, answerSeal } from "./lib/util.js";

const NEW_SESSION_AFTER_MS = 30 * 60 * 1000;
const PENDING_KEY = "rp_pending_reads";
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

/* ---------------- Offline-safe queue for finished chapters ---------------- */
const Pending = {
  load() { return store.get(PENDING_KEY, []); },
  save(list) { store.set(PENDING_KEY, list); },
  add(item) { const l = this.load(); l.push(item); this.save(l); },
  remove(key) { this.save(this.load().filter((x) => x.key !== key)); },
};
const isRetryable = (err) => !navigator.onLine || /connection|fetch|network|timeout|50\d/i.test(err?.message || "");

let flushing = null;
/* Sends queued reads in order. Returns true when the queue is empty. */
export function flushPendingReads(userId) {
  if (flushing) return flushing;
  flushing = (async () => {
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
        console.error("Reading record rejected", err);
        toast(`Couldn't save your reading: ${err.message}`, "error");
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
    this.fontSize = store.get("rp_reader_fs", "m");
    if (typeof this.fontSize !== "string") this.fontSize = "m";
    this.sw = new Stopwatch();
    this.liveKey = null;
    this.measures = new Map();
    this.unitsDone = new Map();
    this.sessionId = crypto.randomUUID();
    this.lastActive = Date.now();
    this.busy = false;
    document.body.classList.add("no-scroll");
    document.getElementById("app").innerHTML = `<div class="reader">${loadingView("")}</div>`;

    try {
      const data = await api.loadBookForReading(bookId, { preview, userId: user.id });
      if (!this.active) return;
      this.setup(data);
    } catch (err) {
      if (!this.active) return;
      document.getElementById("app").innerHTML = `<div class="reader">${errorView(err.message, "reader-retry")}
        <p class="center"><a class="link-btn" href="#/library">Library</a></p></div>`;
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
    const { book, chapters, pages, quizzes, progress, reads, attempt, answers } = data;
    this.book = book;
    setLangScheme(book.language);
    this.progress = progress;
    this.attemptId = attempt?.id || null;
    this.reviewOnly = !this.preview && progress?.status === "completed";

    const outline = buildOutline({ chapters, pages, quizzes });
    this.chapters = outline.chapters.filter((c) => c.pages.length);
    this.endQuizzes = outline.end;
    // quizzes of a chapter with no pages (not shown) go to the end of the book
    outline.chapters.filter((c) => !c.pages.length).forEach((c) => this.endQuizzes.push(...c.end));
    this.chapters.forEach((ch, ci) => {
      ch.lines = [];
      ch.pages.forEach((p, pi) => {
        p.ci = ci;
        p.lines = splitLines(p.content);
        p.lines.forEach((l, si) => {
          l.words = countWords(l.text);
          ch.lines.push(Object.assign(l, {
            page: p, si, gi: ch.lines.length,
            newPara: l.newPara || (si === 0 && ch.lines.length > 0),
            pageBreak: si === 0 && pi > 0,
          }));
        });
      });
    });
    this.pages = this.chapters.flatMap((c) => c.pages);

    // every quiz the student meets, in reading order
    this.quizzes = [
      ...this.chapters.flatMap((c) => [...c.pages.flatMap((p) => p.quizzes), ...c.end]),
      ...this.endQuizzes,
    ].filter((z) => z.questions?.length);
    this.questions = this.quizzes.flatMap((z) => z.questions);
    this.reads = new Map(reads.map((r) => [r.page_id, r]));
    this.answers = new Map(answers.map((a) => [a.question_id, a]));

    if (!this.pages.length) {
      document.getElementById("app").innerHTML = `<div class="reader">${errorView("This book has no chapters yet.", "reader-exit")}</div>`;
      return;
    }
    this.restorePartial();
    this.buildSteps();
    this.pos = this.reviewOnly ? this.steps.length - 1 : this.resumePos();
    this.renderShell();
    this.enterStep();
  },

  /* ---------------- Steps ---------------- */
  buildSteps() {
    const steps = [];
    const addQuizzes = (list, ci) => {
      if (this.reviewOnly) return;
      list.filter((z) => z.questions?.length).forEach((quiz) => {
        steps.push({ type: "quizIntro", ci, quiz });
        quiz.questions.forEach((q, qi) => steps.push({ type: "question", ci, q, quiz, qi }));
      });
    };
    this.chapters.forEach((ch, ci) => {
      steps.push({ type: "intro", ci });
      ch.pages.forEach((p) => {
        p.lines.forEach((line, si) => steps.push({ type: "unit", ci, page: p, si, gi: line.gi }));
        addQuizzes(p.quizzes, ci);
      });
      addQuizzes(ch.end, ci);
      steps.push({ type: "chapterEnd", ci });
    });
    addQuizzes(this.endQuizzes, this.chapters.length - 1);
    steps.push({ type: "bookEnd" });
    this.steps = steps;
  },

  isDone(s) {
    if (s.type === "unit") return this.reads.has(s.page.id) || s.si < (this.unitsDone.get(s.page.id) || 0);
    if (s.type === "question") return this.answers.has(s.q.id);
    return true;
  },
  /* First step not done yet (sentence not read, question not answered). */
  frontier() {
    if (this.reviewOnly) return this.steps.length - 1;
    const i = this.steps.findIndex((s) => (s.type === "unit" || s.type === "question") && !this.isDone(s));
    return i < 0 ? this.steps.length - 1 : i;
  },
  resumePos() {
    const f = this.frontier();
    // resume on the card that opens a chapter or a quiz
    return f > 0 && ["intro", "quizIntro"].includes(this.steps[f - 1].type) ? f - 1 : f;
  },
  get step() { return this.steps[this.pos]; },

  /* ---------------- Measurement ---------------- */
  partialKey() { return `rp_partial:${this.user.id}:${this.book.id}:${this.progress?.pass_no || 1}`; },
  savePartial(page) {
    if (this.preview || this.reviewOnly) return;
    const m = this.measures.get(page.id);
    store.set(this.partialKey(), {
      pageId: page.id, done: this.unitsDone.get(page.id) || 0, savedAt: Date.now(),
      activeMs: m?.activeMs || 0, measuredWords: m?.measuredWords || 0, measuredMs: m?.measuredMs || 0,
    });
  },
  restorePartial() {
    if (this.preview || this.reviewOnly) return;
    const p = store.get(this.partialKey());
    const page = p && this.pages.find((x) => x.id === p.pageId);
    if (!page || this.reads.has(page.id) || !(p.done > 0) || p.done >= page.lines.length) return;
    if (!(Date.now() - (p.savedAt || 0) < 24 * 3600 * 1000)) { store.del(this.partialKey()); return; }
    const m = new PageMeasure(page.word_count);
    Object.assign(m, { activeMs: p.activeMs, measuredWords: p.measuredWords, measuredMs: p.measuredMs });
    this.measures.set(page.id, m);
    this.unitsDone.set(page.id, p.done);
  },

  unitKey(s) { return s.type === "unit" ? `${s.page.id}:${s.si}` : null; },
  isLive(s) {
    if (this.preview || this.reviewOnly || s.type !== "unit" || this.reads.has(s.page.id)) return false;
    return s.si === (this.unitsDone.get(s.page.id) || 0);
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
    m.addUnit(page.lines[s.si].words, ms);
    const done = (this.unitsDone.get(page.id) || 0) + 1;
    this.unitsDone.set(page.id, done);
    if (done >= page.lines.length) this.finishPage(page, m);
    else this.savePartial(page);
  },
  finishPage(page, m) {
    const r = m.result();
    this.measures.delete(page.id);
    store.del(this.partialKey());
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

  /* Wheel and swipe move one sentence (only while reading, not on questions). */
  scrollMove(dir) {
    const s = this.step;
    if (!s || this.paused || this.busy) return;
    if (dir > 0 && (s.type === "unit" || s.type === "intro" || s.type === "quizIntro")) this.primary();
    if (dir < 0 && s.type === "unit") this.back();
  },

  exit() {
    this.leave();
    this.onExit?.();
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
      if (id === a.correct_option_id) markOption(btn, "correct");
      else if (id === a.selected_option_id) markOption(btn, "wrong");
    });
  },

  /* ---------------- End of book ---------------- */
  async onBookEnd() {
    if (this.preview || this.reviewOnly || this.completing) return;
    this.completing = true;
    try {
      const empty = await flushPendingReads(this.user.id);
      if (!empty) throw new Error("Couldn't save yet. Check your connection.");
      const r = await api.completeBook(this.book.id);
      if (!r.completed) throw new Error("Some chapters weren't saved. Read them again to finish the book.");
      if (this.attemptId) await api.finishQuizAttempt(this.attemptId).catch(() => {});
      if (this.progress) this.progress.status = "completed";
      else this.progress = { status: "completed", pass_no: 1 };
      this.reviewOnly = true;
      this.renderBottom();
    } catch (err) {
      toast(err.message, "error");
      const el = $(".save-state", this.$stage);
      if (el) el.innerHTML = `<button class="link-btn" data-r="retry-complete">${ICON.refresh(16)} Try again</button>`;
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
    if (wasOpen) $("#bottom [data-r=primary]", this.$root)?.focus({ preventScroll: true });
  },

  /* ==================== Rendering ==================== */
  renderShell() {
    const b = this.book;
    document.getElementById("app").innerHTML = `
    <div class="reader fs-${this.fontSize}">
      ${this.preview ? `<div class="preview-banner">${ICON.eye(16)} Preview</div>` : ""}
      <div class="reader-top">
        <button class="square-btn" data-r="pause" aria-label="Menu">${ICON.pause(22)}</button>
        <button class="rt-right" data-r="pause" aria-label="Menu">
          <div class="rt-text"><strong>${esc(b.title)}</strong><small id="rt-chapter"></small></div>
          ${cover(b, "cover-mini")}
        </button>
      </div>
      <div class="rt-bar" aria-hidden="true"><i id="rt-bar"></i></div>
      <div class="reader-stage" id="stage"></div>
      <div class="reader-bottom" id="bottom"></div>
    </div>`;
    this.$root = $(".reader");
    this.$stage = $("#stage");
    this.$bottom = $("#bottom");
    this.$track = null;
  },

  currentChapterIndex() {
    return this.step.ci ?? this.chapters.length - 1;
  },
  chapterTitle(ci) { return this.chapters[ci].title || `Chapter ${ci + 1}`; },
  /* The book's language, for hyphenation, spelling and screen-reader voice. */
  lang() { return this.book?.language === "pt" ? "pt-BR" : "en"; },

  renderTop() {
    const s = this.step;
    const ci = this.currentChapterIndex();
    $("#rt-chapter").textContent = `${ci + 1}. ${this.chapterTitle(ci)}`;
    const lines = this.chapters[ci].lines.length;
    let pct = 1;
    if (s.type === "unit") pct = (s.gi + 1) / lines;
    else if (s.type === "intro") pct = 0;
    else if (s.type === "quizIntro" || s.type === "question") {
      // as far as the last sentence before this quiz
      const prev = this.steps.slice(0, this.pos).reverse().find((x) => x.type === "unit" || x.type === "intro");
      pct = prev?.type === "unit" && prev.ci === s.ci ? (prev.gi + 1) / lines : prev?.ci === s.ci ? 0 : 1;
    }
    $("#rt-bar").style.width = `${Math.round(pct * 100)}%`;
  },

  renderStage() {
    const s = this.step;
    if (s.type === "unit") return this.renderTrack(s);
    this.$track = null;
    let html = "";
    if (s.type === "intro") {
      html = `<div class="center-view intro">
        <p class="intro-num">Chapter ${s.ci + 1}</p>
        <h1 class="intro-title" lang="${this.lang()}">${esc(this.chapterTitle(s.ci))}</h1>
      </div>`;
    } else if (s.type === "quizIntro") {
      const n = s.quiz.questions.length;
      html = `<div class="center-view intro quiz-intro">
        <div class="quiz-intro-icon">${ICON.quiz(30)}</div>
        <p class="intro-num">Quiz · ${n} question${n === 1 ? "" : "s"}</p>
        <h1 class="intro-title" lang="${this.lang()}">${esc(s.quiz.title || "Quick check")}</h1>
        ${this.preview && s.quiz.status !== "published" ? `<p class="muted small">Hidden from students</p>` : ""}
      </div>`;
    } else if (s.type === "question") {
      const q = s.q, a = this.answers.get(q.id);
      const n = s.quiz.questions.length;
      this.$stage.innerHTML = `<div class="center-view quiz" lang="${this.lang()}">
        ${n > 1 ? `<p class="quiz-kicker">${s.qi + 1} of ${n}</p>` : ""}
        <h2 class="quiz-q" id="quiz-q">${esc(q.prompt)}</h2>
        <div class="options" role="radiogroup" aria-labelledby="quiz-q">
          ${q.options.map((o, i) => `<button class="option" data-r="option" data-i="${i}" role="radio" aria-checked="false"><span class="key">${i + 1}</span><span>${esc(o.text)}</span></button>`).join("")}
        </div>
      </div>`;
      if (a) { this.checked = true; this.paintAnswer(q, a); }
      return;
    } else if (s.type === "chapterEnd") {
      const ch = this.chapters[s.ci];
      const t = this.totalsFor(ch.pages);
      html = `<div class="center-view summary">
        <div class="done-badge pop">${ICON.check(40)}</div>
        <h1 class="summary-title">Chapter ${s.ci + 1} complete</h1>
        <p class="muted">${esc(this.chapterTitle(s.ci))}</p>
        ${t.wpm ? `<p class="summary-stat"><b>${t.wpm}</b> words per minute</p>` : this.tooFast(ch.pages) ? `<p class="summary-stat muted">Too fast to measure your speed</p>` : ""}
      </div>`;
    } else if (s.type === "bookEnd") {
      const t = this.totalsFor(this.pages);
      const qs = this.questions;
      const right = qs.filter((q) => this.answers.get(q.id)?.is_correct).length;
      html = `<div class="center-view summary">
        <div class="done-badge pop">${ICON.check(44)}</div>
        <h1 class="summary-title">You finished ${esc(this.book.title)}</h1>
        <div class="summary-tiles">
          ${t.wpm ? `<div class="tile"><span class="tile-value">${t.wpm}</span><span class="tile-sub">words per minute</span></div>`
            : this.tooFast(this.pages) ? `<div class="tile"><span class="tile-value">—</span><span class="tile-sub">too fast to measure</span></div>` : ""}
          ${qs.length ? `<div class="tile"><span class="tile-value">${right}/${qs.length}</span><span class="tile-sub">correct answers</span></div>` : ""}
        </div>
        ${!this.preview && !this.reviewOnly ? `<p class="muted small save-state" aria-live="polite"></p>` : ""}
      </div>`;
    }
    this.$stage.innerHTML = html;
  },

  /* Read in this pass, but no part of it at a measurable pace. */
  tooFast(pages) {
    if (this.preview || this.reviewOnly) return false;
    const reads = pages.map((p) => this.reads.get(p.id));
    return reads.every(Boolean) && !reads.some((r) => r.is_valid);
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

  /* The chapter on one track: read lines above, current highlighted, next blurred. */
  renderTrack(s) {
    const ch = this.chapters[s.ci];
    if (!this.$track || this.$track.dataset.ch !== String(s.ci)) {
      this.$stage.innerHTML = `<div class="track" data-ch="${s.ci}" lang="${this.lang()}">
        ${ch.lines.map((l) => `<p class="${this.lineClass(l)}">${esc(l.text)}</p>`).join("")}
      </div>`;
      this.$track = $(".track", this.$stage);
      this.$track.classList.add("no-anim");
    }
    $$(".sentence", this.$track).forEach((el, i) => {
      const d = i - s.gi;
      el.className = `${this.lineClass(ch.lines[i])} ` +
        (d < 0 ? "read" : d === 0 ? "current" : d <= 3 ? `upcoming up-${d}` : "hidden");
      if (d === 0) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
    });
    this.centerTrack();
  },

  lineClass(l) {
    return `sentence${l.newPara ? " new-para" : ""}${l.pageBreak ? " page-break" : ""}`;
  },

  centerTrack() {
    if (!this.$track) return;
    const cur = $(".sentence.current", this.$track);
    if (!cur) return;
    const y = this.$stage.clientHeight * 0.45 - (cur.offsetTop + cur.offsetHeight / 2);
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
      `<button class="square-btn back-btn" data-r="back" ${enabled ? "" : "disabled"} aria-label="Previous">${ICON.left(22)}</button>`;
    const next = (label, cls = "btn-primary", disabled = false) =>
      `<button class="btn ${cls} next-btn" data-r="primary" ${disabled ? "disabled" : ""}><span>${label}</span>${ICON.right(22)}</button>`;

    if (s.type === "question" && (this.checked || this.answers.has(s.q.id))) {
      const a = this.answers.get(s.q.id);
      const ok = a?.is_correct;
      const right = s.q.options.find((o) => o.id === a?.correct_option_id);
      bar.classList.add(ok ? "is-correct" : "is-wrong");
      bar.innerHTML = `<div class="bottom-inner feedback">
        <div class="fb-main">${answerSeal(ok, 52, "fb-seal")}
        <div class="fb-text" role="status">
          <strong>${ok ? "Correct!" : "Not quite"}</strong>
          ${!ok && right ? `<span>Answer: ${esc(right.text)}</span>` : ""}
        </div></div>
        ${next("Continue", ok ? "btn-success" : "btn-danger")}
      </div>`;
      return;
    }

    let html;
    const canBack = this.canGoBack();
    if (s.type === "unit" || s.type === "intro" || s.type === "chapterEnd") html = back(canBack) + next("Next");
    else if (s.type === "quizIntro") html = back(canBack) + next("Start");
    else if (s.type === "question") html = back(false) + next(this.busy ? "Checking…" : "Check", "btn-primary", this.selected === null || this.busy);
    else {
      const again = !this.preview && this.reviewOnly
        ? `<button class="btn btn-ghost" data-r="read-again">${ICON.refresh(20)} Read again</button>` : "";
      html = again + next(this.preview ? "Close" : "Library");
    }
    bar.innerHTML = `<div class="bottom-inner">${html}</div>`;
  },

  celebrate() {
    const el = document.createElement("div");
    el.className = "celebrate";
    const sparks = Array.from({ length: 12 }, (_, i) => `<i style="--a:${i * 30}deg"></i>`).join("");
    el.innerHTML = `<div class="celebrate-inner"><div class="sparks">${sparks}</div>${answerSeal(true, 150, "big-seal")}<span>Correct!</span></div>`;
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
              <span class="ch-text">${esc(this.chapterTitle(i))}</span>
              <span class="ch-state">${done ? ICON.check(16) : unlocked ? "" : ICON.lock(16)}</span>
            </button>`;
          }).join("")}
        </div>`;
    } else if (this.panel === "display") {
      const opt = (r, val, label, on, name = "") => `<button class="seg ${on ? "on" : ""}" data-r="${r}" data-v="${val}" aria-pressed="${on}" ${name ? `aria-label="${name}"` : ""}>${label}</button>`;
      left = `
        <button class="pm-item" data-r="panel" data-panel="main">${ICON.left(20)}<span>Back</span></button>
        <div class="display-panel">
          <p class="pm-label">Text size</p>
          <div class="segmented" role="group" aria-label="Text size">
            ${opt("fs", "s", "A", this.fontSize === "s", "Small text")}
            ${opt("fs", "m", '<span style="font-size:1.2em">A</span>', this.fontSize === "m", "Medium text")}
            ${opt("fs", "l", '<span style="font-size:1.45em">A</span>', this.fontSize === "l", "Large text")}
          </div>
          <p class="pm-label">Theme</p>
          <div class="segmented" role="group" aria-label="Theme">
            ${opt("theme", "light", `${ICON.sun(16)} Light`, !dark)}
            ${opt("theme", "dark", `${ICON.moon(16)} Dark`, dark)}
          </div>
        </div>`;
    } else {
      left = `
        <button class="pm-continue" data-r="resume"><span class="pm-play">${ICON.play(26)}</span><span>Continue</span></button>
        <div class="pm-list">
          <button class="pm-item" data-r="panel" data-panel="chapters"><span class="pm-ic">${ICON.bookmark(18)}</span><span>Chapters</span></button>
          <button class="pm-item" data-r="panel" data-panel="display"><span class="pm-ic">${ICON.text(18)}</span><span>Display</span></button>
          <button class="pm-item" data-r="library"><span class="pm-ic">${ICON.library(18)}</span><span>${this.preview ? "Close preview" : "Library"}</span></button>
        </div>`;
    }

    const el = document.createElement("div");
    el.className = "pause";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Paused");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="pm-left">${left}</div>
      <div class="pm-cover">${cover(b, "cover-tilt")}</div>
      <div class="pm-right">
        <div class="rt-text"><strong>${esc(b.title)}</strong><small>${ci + 1}. ${esc(this.chapterTitle(ci))}</small></div>
        <svg class="ring" width="40" height="40" viewBox="0 0 40 40"><title>${Math.round(pct * 100)}%</title>
          <circle cx="20" cy="20" r="15" class="ring-bg"/>
          <circle cx="20" cy="20" r="15" class="ring-fg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/>
        </svg>
      </div>`;
    this.$root.appendChild(el);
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
    case "fs":
      Reader.fontSize = el.dataset.v; store.set("rp_reader_fs", el.dataset.v);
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
  // Enter/Space on a focused button activate that button; otherwise they mean "Next".
  const onControl = isNativeControl(e.target) && !e.target.closest("[data-r=primary], .option.selected");
  if (k === "Escape" || k === "p" || k === "P") { e.preventDefault(); Reader.pause(); }
  else if ((k === "Enter" || k === " ") && onControl) return;
  else if (k === "Enter" || k === " " || k === "ArrowRight" || k === "ArrowDown" || k === "PageDown") {
    e.preventDefault();
    if (e.repeat) return;  // a held key moves one sentence, not twenty
    document.activeElement?.blur(); Reader.primary();
  } else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp") { e.preventDefault(); Reader.back(); }
  else if (/^[1-9]$/.test(k)) Reader.selectOption(Number(k) - 1);
});

/* Mouse wheel / trackpad: one sentence per gesture.
   A trackpad flick keeps sending wheel events (inertia) for a second or more;
   after a move, events are ignored until the wheel has been quiet for a moment,
   so one flick never skips sentences. */
const WHEEL_QUIET_MS = 180;
let wheelAcc = 0, wheelLast = 0, wheelSpent = false;
document.addEventListener("wheel", (e) => {
  if (!Reader.active || !Reader.book || Reader.paused || !e.target.closest?.(".reader-stage")) return;
  if (e.target.closest(".center-view.quiz, .center-view.summary")) return;
  e.preventDefault();
  const now = Date.now();
  if (now - wheelLast > WHEEL_QUIET_MS) { wheelSpent = false; wheelAcc = 0; }  // a new gesture
  wheelLast = now;
  if (wheelSpent) return;
  wheelAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;  // lines → pixels
  if (Math.abs(wheelAcc) >= 30) {
    wheelSpent = true;
    Reader.scrollMove(Math.sign(wheelAcc));
  }
}, { passive: false });

/* Touch: swipe up = next sentence, swipe down = previous. */
let touchY = null;
document.addEventListener("touchstart", (e) => {
  const reading = Reader.active && Reader.book && !Reader.paused && ["unit", "intro", "quizIntro"].includes(Reader.step?.type);
  touchY = reading && e.target.closest?.(".reader-stage") ? e.touches[0].clientY : null;
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (touchY !== null && Reader.active) e.preventDefault();
}, { passive: false });
document.addEventListener("touchend", (e) => {
  if (touchY === null || !Reader.active) return;
  const dy = touchY - e.changedTouches[0].clientY;
  touchY = null;
  if (Math.abs(dy) >= 40) Reader.scrollMove(dy > 0 ? 1 : -1);
}, { passive: true });

/* The clock must not run while the student is elsewhere. */
document.addEventListener("visibilitychange", () => {
  if (!Reader.active || !Reader.book) return;
  if (document.hidden) Reader.pause(); else Reader.syncClock();
});
window.addEventListener("blur", () => Reader.active && Reader.book && Reader.syncClock());
window.addEventListener("focus", () => Reader.active && Reader.book && Reader.syncClock());
window.addEventListener("resize", () => Reader.active && Reader.$track && Reader.centerTrack());
window.addEventListener("online", () => Reader.user && flushPendingReads(Reader.user.id));
