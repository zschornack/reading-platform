/* ==========================================================================
   Standalone quiz (retake after finishing a book).
   Answers are validated by the server (submit_quiz_answer); the correct
   option is revealed only after each answer.
   ========================================================================== */
import * as api from "./lib/api.js";
import { $, $$, esc, ICON, cover, toast, loadingView, errorView, isNativeControl, setLangScheme, markOption, answerSeal } from "./lib/util.js";
import { attemptReview } from "./lib/stats-view.js";

export const QuizRunner = {
  active: false,

  async enter(bookId, { onExit }) {
    this.active = true;
    this.onExit = onExit;
    this.bookId = bookId;
    this.i = 0;
    this.selected = null;
    this.result = null;
    this.busy = false;
    this.questions = null;
    this.book = null;
    document.body.classList.add("no-scroll");
    const app = document.getElementById("app");
    app.innerHTML = `<div class="reader">${loadingView("Preparing the quiz…")}</div>`;
    try {
      const { book, questions } = await api.loadQuiz(bookId);
      if (!questions.length) throw new Error("This quiz has no questions yet.");
      this.attemptId = await api.startQuizAttempt(bookId, "retake");
      const answered = await api.getAttemptAnswers(this.attemptId);
      // Every current question already answered (e.g. the last one was deleted
      // while this retake was open): close the attempt so the next visit starts
      // a fresh retake, and show this one's results.
      if (questions.every((q) => answered.some((a) => a.question_id === q.id))) {
        await api.finishQuizAttempt(this.attemptId).catch(() => {});
      }
      if (!this.active) return;
      this.book = book;
      setLangScheme(book.language);
      this.questions = questions;
      this.answers = new Map(answered.map((a) => [a.question_id, a]));
      const next = questions.findIndex((q) => !this.answers.has(q.id));
      this.i = next < 0 ? questions.length : next;
      this.renderShell();
      this.render();
    } catch (err) {
      if (!this.active) return;
      app.innerHTML = `<div class="reader">${errorView(err.message, "quiz-exit")}</div>`;
    }
  },

  leave() {
    this.active = false;
    document.body.classList.remove("no-scroll");
  },
  exit() { this.leave(); this.onExit?.(); },

  renderShell() {
    document.getElementById("app").innerHTML = `
    <div class="reader">
      <div class="reader-top">
        <div class="rt-left">
          <button class="square-btn" data-q="exit" aria-label="Close quiz">${ICON.close(22)}</button>
          <div class="rt-progress"><span class="rt-progress-label">Question</span><span class="rt-progress-value" id="q-count"></span></div>
        </div>
        <div class="rt-right"><div class="rt-text"><strong>${esc(this.book.title)}</strong><small>Quiz</small></div>${cover(this.book, "cover-mini")}</div>
      </div>
      <div class="reader-stage" id="stage"></div>
      <div class="reader-bottom" id="bottom"></div>
    </div>`;
    this.$stage = $("#stage");
    this.$bottom = $("#bottom");
  },

  render() {
    const n = this.questions.length;
    $("#q-count").textContent = `${Math.min(this.i + 1, n)} / ${n}`;
    if (this.i >= n) return this.renderEnd();
    const q = this.questions[this.i];
    const a = this.answers.get(q.id);
    this.$stage.innerHTML = `<div class="center-view quiz">
      <p class="quiz-label">Question ${this.i + 1}</p>
      <h2 class="quiz-q" id="quiz-q">${esc(q.prompt)}</h2>
      <div class="options" role="radiogroup" aria-labelledby="quiz-q">${q.options.map((o, k) =>
        `<button class="option" data-q="option" data-i="${k}" role="radio" aria-checked="false"><span class="key">${k + 1}</span><span>${esc(o.text)}</span></button>`).join("")}</div>
    </div>`;
    if (a) this.paint(q, a);
    this.renderBottom();
  },

  paint(q, a) {
    $$(".option", this.$stage).forEach((b, k) => {
      b.disabled = true;
      b.classList.remove("selected");
      const id = q.options[k].id;
      b.setAttribute("aria-checked", String(id === a.selected_option_id));
      if (id === a.correct_option_id) markOption(b, "correct");
      else if (id === a.selected_option_id) markOption(b, "wrong");
    });
  },

  renderBottom() {
    const q = this.questions[this.i];
    const a = q && this.answers.get(q.id);
    this.$bottom.className = "reader-bottom";
    if (a) {
      this.$bottom.classList.add(a.is_correct ? "is-correct" : "is-wrong");
      const right = q.options.find((o) => o.id === a.correct_option_id);
      this.$bottom.innerHTML = `<div class="bottom-inner feedback"><div class="fb-main">${answerSeal(a.is_correct, 52, "fb-seal")}<div class="fb-text" role="status">
        <strong>${a.is_correct ? "Correct!" : "Not quite"}</strong><span>${a.is_correct ? "Well done!" : right ? `Answer: ${esc(right.text)}` : ""}</span></div></div>
        <button class="btn ${a.is_correct ? "btn-success" : "btn-danger"} next-btn" data-q="next"><span>Continue</span>${ICON.right(22)}</button></div>`;
      return;
    }
    this.$bottom.innerHTML = `<div class="bottom-inner">
      <button class="btn btn-primary next-btn" data-q="check" ${this.selected === null || this.busy ? "disabled" : ""}><span>${this.busy ? "Checking…" : "Check"}</span>${ICON.right(22)}</button></div>`;
  },

  select(k) {
    const q = this.questions[this.i];
    if (!q || this.answers.has(q.id) || this.busy || k < 0 || k >= q.options.length) return;
    this.selected = k;
    $$(".option", this.$stage).forEach((b, j) => { b.classList.toggle("selected", j === k); b.setAttribute("aria-checked", String(j === k)); });
    this.renderBottom();
  },

  async check() {
    const q = this.questions[this.i];
    if (this.selected === null || this.busy) return;
    this.busy = true;
    this.renderBottom();
    try {
      const r = await api.submitQuizAnswer(this.attemptId, q.id, q.options[this.selected].id);
      this.answers.set(q.id, r);
      this.paint(q, r);
    } catch (err) {
      toast(err.message, "error");
    }
    this.busy = false;
    this.renderBottom();
  },

  async next() {
    this.i++;
    this.selected = null;
    if (this.i >= this.questions.length) {
      try { await api.finishQuizAttempt(this.attemptId); } catch (err) { toast(err.message, "error"); }
    }
    this.render();
  },

  async renderEnd() {
    const correct = this.questions.filter((q) => this.answers.get(q.id)?.is_correct).length;
    this.$stage.innerHTML = `<div class="center-view summary">
      <div class="done-badge pop">${ICON.check(44)}</div>
      <h1 class="summary-title">${correct} of ${this.questions.length} correct</h1>
      <p class="muted">${esc(this.book.title)}</p>
      <div class="review-wrap">${loadingView("Loading your answers…")}</div>
    </div>`;
    this.$bottom.innerHTML = `<div class="bottom-inner"><button class="btn btn-primary next-btn" data-q="exit"><span>Back to library</span>${ICON.right(22)}</button></div>`;
    try {
      const answers = await api.getAttemptAnswers(this.attemptId);
      const wrap = $(".review-wrap", this.$stage);
      if (wrap) wrap.innerHTML = attemptReview(answers);
    } catch (err) {
      const wrap = $(".review-wrap", this.$stage);
      if (wrap) wrap.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    }
  },
};

document.addEventListener("click", (e) => {
  if (!QuizRunner.active) return;
  const el = e.target.closest("[data-q]");
  if (!el) {
    if (e.target.closest('[data-action="quiz-exit"]')) QuizRunner.exit();
    return;
  }
  if (el.disabled) return;
  const a = el.dataset.q;
  if (a === "exit") QuizRunner.exit();
  else if (a === "option") QuizRunner.select(Number(el.dataset.i));
  else if (a === "check") QuizRunner.check();
  else if (a === "next") QuizRunner.next();
});

document.addEventListener("keydown", (e) => {
  if (!QuizRunner.active || !QuizRunner.questions || e.metaKey || e.ctrlKey || e.altKey) return;
  const q = QuizRunner.questions[QuizRunner.i];
  if (e.key === "Escape") return QuizRunner.exit();
  if (!q) return;
  // Enter/Space on a focused button activate it (Close, an answer); they mean "Check/Continue" otherwise.
  if ((e.key === "Enter" || e.key === " ") && isNativeControl(e.target) && !e.target.closest(".next-btn, .option.selected")) return;
  if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
    e.preventDefault();
    document.activeElement?.blur();
    if (QuizRunner.answers.has(q.id)) QuizRunner.next(); else QuizRunner.check();
  } else if (/^[1-9]$/.test(e.key)) QuizRunner.select(Number(e.key) - 1);
});
