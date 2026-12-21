/* ==========================================================================
   Admin — Structure tab (migration 0012)
   --------------------------------------------------------------------------
   The whole book as one list in reading order: chapters, their pages, and
   quizzes where students meet them (after a page, at a chapter's end, at the
   book's end). Items move by drag and drop, with the ↑ ↓ buttons, or with
   Alt+↑ / Alt+↓. Clicking an item opens it in the side panel (a sheet from
   the bottom on phones). Text, titles and questions save by themselves a
   moment after typing stops; moving, adding and deleting save at once.
   Every change of order is sent as the whole layout (admin_save_structure),
   so the database checks it in one transaction.
   ========================================================================== */
import * as api from "./lib/api.js";
import { $, $$, esc, ICON, toast, formatNumber } from "./lib/util.js";
import { countWords } from "./lib/text.js";
import { buildOutline, layoutOf } from "./lib/structure.js";
import { parseBookText } from "./lib/import-text.js";

const AUTOSAVE_MS = 800;
const MAX_OPTIONS = 6;
let ctx = null;  // { state, act, confirmDialog, openModal, closeModal, render }
const S = { bookId: null, sel: null, collapsed: new Set(), timer: null, saving: null, saveFn: null, drag: null, cardSeq: 0, panelSeq: 0 };

export function initStructure(c) { ctx = c; }

const data = () => ctx.state.data;
const outline = () => buildOutline(data());
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const quizCount = (n) => `${n} ${n === 1 ? "quiz" : "quizzes"}`;
const snippet = (t, n = 90) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const handle = `<span class="st-handle" aria-hidden="true"><svg width="10" height="16" viewBox="0 0 10 16"><g fill="currentColor"><circle cx="2" cy="2" r="1.6"/><circle cx="8" cy="2" r="1.6"/><circle cx="2" cy="8" r="1.6"/><circle cx="8" cy="8" r="1.6"/><circle cx="2" cy="14" r="1.6"/><circle cx="8" cy="14" r="1.6"/></g></svg></span>`;
const quizComplete = (z) => z.questions.length > 0 && z.questions.every((q) => q.options.length >= 2 && q.correct_option_id);

/* Positions of everything, for labels: "Page 2 · Chapter 1". */
function index(o = outline()) {
  const ch = new Map(), pg = new Map(), qz = new Map();
  o.chapters.forEach((c, ci) => {
    ch.set(c.id, { c, n: ci + 1 });
    c.pages.forEach((p, pi) => {
      pg.set(p.id, { p, c, n: pi + 1, cn: ci + 1, last: pi === c.pages.length - 1 });
      p.quizzes.forEach((z) => qz.set(z.id, { z, where: `After page ${pi + 1} · Chapter ${ci + 1}` }));
    });
    c.end.forEach((z) => qz.set(z.id, { z, where: `End of chapter ${ci + 1}` }));
  });
  o.end.forEach((z) => qz.set(z.id, { z, where: "End of the book" }));
  return { ch, pg, qz };
}

/* ==========================================================================
   Rendering
   ========================================================================== */
export function structureTab(d) {
  if (S.bookId !== d.book.id) { S.bookId = d.book.id; S.sel = null; S.collapsed = new Set(); }
  S.panelSeq++;
  // the quiz panel needs its numbers and checks once it is on the page
  queueMicrotask(() => { if (S.sel?.kind === "quiz" && $("#st-panel .st-q")) { syncQuizPanel(); checkQuiz(); } });
  return `
  <div class="st-toolbar">
    <p class="muted small st-tip">Drag to reorder, or use ↑ ↓. Click a page or quiz to edit it.</p>
    <div class="st-actions">
      <button class="btn btn-ghost btn-sm" data-a="st-import">${ICON.page(16)} Import text</button>
      <button class="btn btn-primary btn-sm" data-a="st-new-chapter">${ICON.plus(16)} Chapter</button>
    </div>
  </div>
  <div class="st-wrap ${S.sel ? "has-sel" : ""}">
    <div class="st-col"><ol class="st-list" id="st-list" aria-label="Book structure">${listHtml()}</ol></div>
    <aside class="st-panel panel" id="st-panel" aria-label="Editor">${panelHtml()}</aside>
  </div>`;
}

function isSel(kind, id) { return S.sel && S.sel.kind === kind && S.sel.id === id; }

function listHtml() {
  const o = outline();
  if (!o.chapters.length && !o.end.length) {
    return `<li class="st-empty">${ICON.page(28)}<p><b>No chapters yet.</b> Add a chapter, or paste a whole book with <b>Import text</b>.</p></li>`;
  }
  const moveBtns = (kind, id) => `<span class="st-move">
      <button class="icon-btn" data-a="st-up" data-kind="${kind}" data-id="${id}" aria-label="Move up" title="Move up (Alt+↑)">${ICON.up(15)}</button>
      <button class="icon-btn" data-a="st-down" data-kind="${kind}" data-id="${id}" aria-label="Move down" title="Move down (Alt+↓)">${ICON.down(15)}</button></span>`;
  const quizRow = (z, depth) => {
    const n = z.questions.length;
    const hidden = z.status !== "published";
    const badge = !n ? `<span class="st-badge">Empty</span>`
      : hidden ? `<span class="st-badge">${quizComplete(z) ? "Hidden" : "Incomplete · hidden"}</span>` : "";
    const label = z.title || (n ? z.questions[0].prompt : "New quiz");
    return `<li class="st-row st-quiz ${isSel("quiz", z.id) ? "is-sel" : ""} ${hidden ? "is-hidden" : ""}" data-kind="quiz" data-id="${z.id}" data-depth="${depth}" draggable="true">
      ${handle}
      <button class="st-main" data-a="st-select" data-kind="quiz" data-id="${z.id}" aria-current="${isSel("quiz", z.id)}">
        <span class="st-ic">${ICON.quiz(16)}</span><b>Quiz</b><span class="st-text">${esc(snippet(label, 70))}</span>
      </button>
      ${badge}<span class="st-meta">${plural(n, "question")}</span>${moveBtns("quiz", z.id)}
    </li>`;
  };
  let html = "";
  o.chapters.forEach((c, ci) => {
    const words = c.pages.reduce((a, p) => a + p.word_count, 0);
    const quizzes = c.pages.reduce((a, p) => a + p.quizzes.length, 0) + c.end.length;
    const open = !S.collapsed.has(c.id);
    html += `<li class="st-row st-chapter ${isSel("chapter", c.id) ? "is-sel" : ""}" data-kind="chapter" data-id="${c.id}" data-depth="0" draggable="true">
      ${handle}
      <button class="st-toggle" data-a="st-toggle" data-id="${c.id}" aria-expanded="${open}" aria-label="${open ? "Collapse" : "Expand"} chapter ${ci + 1}">${open ? ICON.down(16) : ICON.right(16)}</button>
      <button class="st-main" data-a="st-select" data-kind="chapter" data-id="${c.id}" aria-current="${isSel("chapter", c.id)}">
        <b>Chapter ${ci + 1}</b>${c.title ? `<span class="st-text">${esc(c.title)}</span>` : ""}
      </button>
      <span class="st-meta">${plural(c.pages.length, "page")} · ${formatNumber(words)} words${!open && quizzes ? ` · ${quizCount(quizzes)}` : ""}</span>
      ${moveBtns("chapter", c.id)}
    </li>`;
    if (!open) return;
    c.pages.forEach((p, pi) => {
      html += `<li class="st-row st-page ${isSel("page", p.id) ? "is-sel" : ""}" data-kind="page" data-id="${p.id}" data-depth="1" draggable="true">
        ${handle}
        <button class="st-main" data-a="st-select" data-kind="page" data-id="${p.id}" aria-current="${isSel("page", p.id)}">
          <b>Page ${pi + 1}</b><span class="st-text">${esc(snippet(p.content))}</span>
        </button>
        <span class="st-meta">${formatNumber(p.word_count)} words</span>${moveBtns("page", p.id)}
      </li>`;
      p.quizzes.forEach((z) => (html += quizRow(z, 2)));
      html += `<li class="st-insert" data-depth="1" data-after="${p.id}">
        <button class="st-add" data-a="st-new-page" data-chapter="${c.id}" data-after="${p.id}">${ICON.plus(14)} Page</button>
        <button class="st-add" data-a="st-new-quiz" data-place="page" data-page="${p.id}">${ICON.plus(14)} Quiz</button>
      </li>`;
    });
    html += `<li class="st-slot" data-kind="chapter-end" data-id="${c.id}" data-depth="1">
      <span>End of chapter ${ci + 1}</span>
      <button class="st-add" data-a="st-new-quiz" data-place="chapter" data-chapter="${c.id}">${ICON.plus(14)} Quiz</button>
    </li>`;
    c.end.forEach((z) => (html += quizRow(z, 2)));
  });
  html += `<li class="st-slot st-book-end" data-kind="book-end" data-depth="0">
    <span><b>End of the book</b></span>
    <button class="st-add" data-a="st-new-quiz" data-place="book">${ICON.plus(14)} Quiz</button>
  </li>`;
  o.end.forEach((z) => (html += quizRow(z, 1)));
  return html;
}

function panelHead(title, sub = "") {
  return `<div class="st-panel-head">
    <div><h3>${title}</h3>${sub ? `<p class="muted small">${sub}</p>` : ""}</div>
    <span class="st-save" aria-live="polite"></span>
    <button class="icon-btn st-close" data-a="st-close" aria-label="Close">${ICON.close(18)}</button>
  </div>`;
}
const moveRow = (kind, id) => `
  <button class="btn btn-ghost btn-sm" data-a="st-up" data-kind="${kind}" data-id="${id}">${ICON.up(16)} Move up</button>
  <button class="btn btn-ghost btn-sm" data-a="st-down" data-kind="${kind}" data-id="${id}">${ICON.down(16)} Move down</button>`;

function panelHtml() {
  const sel = S.sel;
  const d = data();
  const ix = index();
  if (!sel) {
    const o = outline();
    const quizzes = o.chapters.reduce((a, c) => a + c.pages.reduce((b, p) => b + p.quizzes.length, 0) + c.end.length, o.end.length);
    return `<div class="st-panel-empty">
      <p><b>${plural(o.chapters.length, "chapter")} · ${plural(d.pages.length, "page")} · ${quizzes} ${quizzes === 1 ? "quiz" : "quizzes"}</b></p>
      <p class="muted">Select a chapter, page or quiz to edit it. Use the <b>+ Page</b> and <b>+ Quiz</b> lines between items to add one exactly there.</p>
    </div>`;
  }

  if (sel.kind === "chapter") {
    const e = ix.ch.get(sel.id);
    if (!e) return "";
    const words = e.c.pages.reduce((a, p) => a + p.word_count, 0);
    return `${panelHead(`Chapter ${e.n}`)}
      <label class="field"><span>Title</span><input data-input="st-ch-title" value="${esc(e.c.title)}" maxlength="200" placeholder="Chapter ${e.n}"></label>
      <p class="muted small">${plural(e.c.pages.length, "page")} · ${formatNumber(words)} words</p>
      <div class="st-panel-actions">
        <button class="btn btn-ghost btn-sm" data-a="st-new-page" data-chapter="${e.c.id}">${ICON.plus(16)} Page at the end</button>
        <button class="btn btn-ghost btn-sm" data-a="st-new-quiz" data-place="chapter" data-chapter="${e.c.id}">${ICON.plus(16)} Quiz at the end</button>
        ${moveRow("chapter", e.c.id)}
        <button class="btn btn-danger btn-sm" data-a="st-delete" data-kind="chapter" data-id="${e.c.id}">${ICON.trash(16)} Delete chapter</button>
      </div>`;
  }

  if (sel.kind === "page") {
    const e = ix.pg.get(sel.id);
    if (!e) return "";
    const chapters = [...ix.ch.values()];
    return `${panelHead(`Page ${e.n}`, `Chapter ${e.cn}${e.c.title ? ` · ${esc(e.c.title)}` : ""}`)}
      <label class="field"><span>Text <small class="muted">· each line is a paragraph</small></span>
        <textarea class="st-text-area" data-input="st-page-text" rows="14">${esc(e.p.content)}</textarea></label>
      <p class="muted small st-count">${formatNumber(e.p.word_count)} words</p>
      <div class="st-panel-actions">
        <button class="btn btn-ghost btn-sm" data-a="st-split" data-id="${e.p.id}" title="Starts a new page where the cursor is">${ICON.page(16)} Split at cursor</button>
        <button class="btn btn-ghost btn-sm" data-a="st-merge" data-id="${e.p.id}" ${e.last ? "disabled" : ""}>Merge with next page</button>
        ${chapters.length > 1 ? `<label class="st-inline"><span>Chapter</span>
          <select class="input" data-input="st-page-chapter">${chapters.map((x) => `<option value="${x.c.id}" ${x.c.id === e.c.id ? "selected" : ""}>Chapter ${x.n}${x.c.title ? ` · ${esc(snippet(x.c.title, 30))}` : ""}</option>`).join("")}</select></label>` : ""}
        ${moveRow("page", e.p.id)}
        <button class="btn btn-danger btn-sm" data-a="st-delete" data-kind="page" data-id="${e.p.id}">${ICON.trash(16)} Delete page</button>
      </div>`;
  }

  if (sel.kind === "new-page") {
    const e = ix.ch.get(sel.chapterId);
    const after = sel.afterId && ix.pg.get(sel.afterId);
    return `${panelHead("New page", `Chapter ${e?.n ?? ""}${after ? ` · after page ${after.n}` : " · at the end"}`)}
      <label class="field"><span>Text</span><textarea class="st-text-area" data-input="st-new-text" rows="14" placeholder="Paste or type the page text. Each line is a paragraph."></textarea></label>
      <p class="muted small st-count">0 words</p>
      <p class="form-error" role="alert"></p>
      <div class="st-panel-actions"><button class="btn btn-primary" data-a="st-create-page">${ICON.plus(16)} Add page</button>
        <button class="btn btn-ghost" data-a="st-close">Cancel</button></div>`;
  }

  if (sel.kind === "new-chapter") {
    return `${panelHead("New chapter", `It goes after chapter ${ix.ch.size || 0}`)}
      <label class="field"><span>Title <small class="muted">· optional</small></span><input data-input="st-new-title" maxlength="200" placeholder="Chapter ${ix.ch.size + 1}"></label>
      <label class="field"><span>First page</span><textarea class="st-text-area" data-input="st-new-text" rows="12" placeholder="Paste or type the text of the first page."></textarea></label>
      <p class="muted small st-count">0 words</p>
      <p class="form-error" role="alert"></p>
      <div class="st-panel-actions"><button class="btn btn-primary" data-a="st-create-chapter">${ICON.plus(16)} Create chapter</button>
        <button class="btn btn-ghost" data-a="st-close">Cancel</button></div>`;
  }

  if (sel.kind === "quiz") {
    const e = ix.qz.get(sel.id);
    if (!e) return "";
    const z = e.z;
    const where = whereOptions(z, ix);
    const cards = z.questions.length ? z.questions.map((q) => questionCard(q)).join("") : questionCard(null);
    return `${panelHead("Quiz", e.where)}
      <label class="field"><span>Where</span><select class="input" data-input="st-quiz-where">${where}</select></label>
      <label class="field"><span>Title <small class="muted">· optional, shown before the questions</small></span>
        <input data-input="st-quiz-title" value="${esc(z.title)}" maxlength="200" placeholder="Quick check"></label>
      <label class="st-switch"><input type="checkbox" role="switch" data-input="st-quiz-visible" ${z.status === "published" ? "checked" : ""}>
        <span class="st-switch-ui" aria-hidden="true"></span><span>Visible to students</span></label>
      <p class="st-warn" role="status"></p>
      <ol class="st-questions">${cards}</ol>
      <button class="btn btn-ghost btn-sm" data-a="st-q-add">${ICON.plus(16)} Question</button>
      <div class="st-panel-actions st-panel-foot">
        ${moveRow("quiz", z.id)}
        <button class="btn btn-danger btn-sm" data-a="st-delete" data-kind="quiz" data-id="${z.id}">${ICON.trash(16)} Delete quiz</button>
      </div>`;
  }
  return "";
}

function whereOptions(z, ix) {
  const cur = z.place === "page" ? `page:${z.page_id}` : z.place === "chapter" ? `chapter:${z.chapter_id}` : "book:";
  let html = "";
  for (const { c, n } of ix.ch.values()) {
    html += `<optgroup label="Chapter ${n}${c.title ? ` · ${esc(snippet(c.title, 30))}` : ""}">`;
    c.pages.forEach((p, pi) => (html += `<option value="page:${p.id}" ${cur === `page:${p.id}` ? "selected" : ""}>After page ${pi + 1}</option>`));
    html += `<option value="chapter:${c.id}" ${cur === `chapter:${c.id}` ? "selected" : ""}>End of chapter ${n}</option></optgroup>`;
  }
  html += `<option value="book:" ${cur === "book:" ? "selected" : ""}>End of the book</option>`;
  return html;
}

function questionCard(q) {
  const key = ++S.cardSeq;
  const opts = q ? q.options.map((o) => ({ text: o.text, correct: o.id === q.correct_option_id })) : [{ text: "", correct: false }, { text: "", correct: false }];
  return `<li class="st-q" data-qid="${q?.id || ""}" data-key="${key}">
    <div class="st-q-head">
      <span class="st-q-num"></span>
      <span class="row-actions">
        <button class="icon-btn" data-a="st-q-up" aria-label="Move question up">${ICON.up(15)}</button>
        <button class="icon-btn" data-a="st-q-down" aria-label="Move question down">${ICON.down(15)}</button>
        <button class="icon-btn" data-a="st-q-dup" aria-label="Duplicate question" title="Duplicate">${ICON.plus(15)}</button>
        <button class="icon-btn danger" data-a="st-q-del" aria-label="Delete question">${ICON.trash(15)}</button>
      </span>
    </div>
    <textarea class="input" data-input="st-q-prompt" rows="2" maxlength="1000" placeholder="Question" aria-label="Question">${esc(q?.prompt || "")}</textarea>
    <div class="st-opts">${opts.map((o) => optionRow(key, o)).join("")}</div>
    <button class="link-btn st-opt-add" data-a="st-opt-add">${ICON.plus(14)} Answer</button>
  </li>`;
}
const optionRow = (key, o) => `
  <div class="st-opt">
    <label class="correct-pick" title="Correct answer"><input type="radio" name="correct-${key}" data-input="st-q-correct" ${o.correct ? "checked" : ""} aria-label="Correct answer"></label>
    <input class="input" data-input="st-q-opt" value="${esc(o.text)}" maxlength="500" placeholder="Answer" aria-label="Answer">
    <button class="icon-btn danger" data-a="st-opt-del" aria-label="Remove answer">${ICON.close(15)}</button>
  </div>`;

/* Numbers, disabled buttons and the "+ Answer" limit inside the quiz panel. */
function syncQuizPanel() {
  const cards = $$("#st-panel .st-q");
  cards.forEach((c, i) => {
    $(".st-q-num", c).textContent = `Question ${i + 1}`;
    $("[data-a=st-q-up]", c).disabled = i === 0;
    $("[data-a=st-q-down]", c).disabled = i === cards.length - 1;
    const rows = $$(".st-opt", c);
    rows.forEach((r) => ($("[data-a=st-opt-del]", r).disabled = rows.length <= 2));
    $(".st-opt-add", c).hidden = rows.length >= MAX_OPTIONS;
  });
}

function renderList() {
  const el = $("#st-list");
  if (el) el.innerHTML = listHtml();
}
function renderPanel({ focus = false } = {}) {
  const el = $("#st-panel");
  if (!el) return;
  S.panelSeq++;
  el.innerHTML = panelHtml();
  $(".st-wrap")?.classList.toggle("has-sel", !!S.sel);
  if (S.sel?.kind === "quiz") { syncQuizPanel(); checkQuiz(); }
  if (focus) $("input:not([type=checkbox]), textarea, select", el)?.focus({ preventScroll: true });
}
function setSave(text, kind = "") {
  const el = $("#st-panel .st-save");
  if (!el) return;
  el.textContent = text;
  el.className = `st-save ${kind}`;
}

/* ==========================================================================
   Saving
   ========================================================================== */
/* Autosave: one pending save at a time; flush() runs it right away. */
function schedule(fn) {
  S.saveFn = fn;
  clearTimeout(S.timer);
  setSave("Editing…");
  S.timer = setTimeout(runSave, AUTOSAVE_MS);
}
async function runSave() {
  clearTimeout(S.timer);
  S.timer = null;
  const fn = S.saveFn;
  S.saveFn = null;
  if (!fn) return S.saving;
  await S.saving;  // keep saves in order
  S.saving = (async () => {
    setSave("Saving…");
    try {
      const ok = await fn();
      if (ok !== false) setSave("Saved", "ok");
    } catch (err) {
      setSave("Not saved", "bad");
      toast(err.message, "error");
    }
  })();
  return S.saving;
}
export async function flush() {
  if (S.saveFn) await runSave();
  else await S.saving;
}
export const hasPending = () => !!S.saveFn;

async function refresh() {
  ctx.state.data = await api.admin.book(S.bookId);
}
/* After a change of structure: fetch, keep the selection if it still exists, redraw. */
async function reloadAll({ select } = {}) {
  await refresh();
  if (select !== undefined) S.sel = select;
  const ix = index();
  if (S.sel && ((S.sel.kind === "chapter" && !ix.ch.has(S.sel.id)) || (S.sel.kind === "page" && !ix.pg.has(S.sel.id)) || (S.sel.kind === "quiz" && !ix.qz.has(S.sel.id)))) S.sel = null;
  ctx.render();
}

async function saveLayout(o) {
  await flush();
  if (!(await ctx.act(null, () => api.admin.saveStructure(S.bookId, layoutOf(o))))) return reloadAll();
  await reloadAll();
}

function savePageText(id, text) {
  if (!text.trim()) { setSave("A page can't be empty", "bad"); S.saveFn = null; clearTimeout(S.timer); return; }
  schedule(async () => {
    const row = await api.admin.updatePage(id, text);
    const p = data().pages.find((x) => x.id === id);
    if (p) Object.assign(p, row);
    renderList();
    const c = $("#st-panel .st-count");
    if (c && S.sel?.id === id) c.textContent = `${formatNumber(row.word_count)} words`;
  });
}
function saveChapterTitle(id, title) {
  schedule(async () => {
    await api.admin.saveChapter(S.bookId, id, title.trim());
    const c = data().chapters.find((x) => x.id === id);
    if (c) c.title = title.trim();
    renderList();
  });
}

/* The quiz panel as data; problems that stop a save. */
function readQuiz(asVisible = null) {
  const panel = $("#st-panel");
  const visible = asVisible ?? $("[data-input=st-quiz-visible]", panel).checked;
  const questions = [], sent = [], problems = [];
  $$(".st-q", panel).forEach((card, i) => {
    const prompt = $("[data-input=st-q-prompt]", card).value.trim();
    const opts = $$(".st-opt", card).map((r) => ({ text: $("[data-input=st-q-opt]", r).value.trim(), correct: $("[data-input=st-q-correct]", r).checked }));
    const filled = opts.filter((o) => o.text);
    card.classList.remove("is-bad");
    if (!prompt && !filled.length) return;  // an untouched card: not saved yet
    const correct = filled.findIndex((o) => o.correct);
    const q = { id: card.dataset.qid || null, prompt, options: filled.map((o) => o.text), correct: correct < 0 ? null : correct };
    if (!prompt) { problems.push(`Write the text of question ${i + 1}.`); card.classList.add("is-bad"); }
    else if (visible && (q.options.length < 2 || q.correct == null)) {
      problems.push(`Question ${i + 1} needs ${q.options.length < 2 ? "at least two answers" : "a correct answer (tap the circle)"}.`);
      card.classList.add("is-bad");
    }
    questions.push(q);
    sent.push(card);
  });
  if (visible && !questions.length) problems.push("Add a question.");
  return {
    title: $("[data-input=st-quiz-title]", panel).value.trim(),
    visible, questions, sent, problems,
  };
}
function checkQuiz(asVisible = null) {
  const r = readQuiz(asVisible);
  const warn = $("#st-panel .st-warn");
  if (warn) warn.innerHTML = r.problems.length
    ? `${r.visible ? "<b>Visible to students, so it isn't saved until it's complete.</b> " : ""}${r.problems.map(esc).join(" ")}${r.visible ? " Or turn <b>Visible</b> off while you work on it." : ""}`
    : "";
  return r;
}
function saveQuiz(id) {
  const token = S.panelSeq;
  const snap = checkQuiz();
  if (snap.problems.length) { S.saveFn = null; clearTimeout(S.timer); setSave("Not saved yet", "bad"); return; }
  schedule(async () => {
    // the same panel still open: read it again (it may have changed while
    // waiting); another one opened meanwhile: save what this one held
    const same = S.panelSeq === token && S.sel?.kind === "quiz" && S.sel.id === id;
    const now = same ? checkQuiz() : snap;
    if (now.problems.length) { setSave("Not saved yet", "bad"); return false; }
    await api.admin.saveQuiz(S.bookId, id, { title: now.title, status: now.visible ? "published" : "draft", questions: now.questions });
    await refresh();
    const z = data().quizzes.find((x) => x.id === id);
    if (z && same && S.panelSeq === token) now.sent.forEach((card, i) => { if (card.isConnected && z.questions[i]) card.dataset.qid = z.questions[i].id; });
    renderList();
  });
}

/* ==========================================================================
   Moving
   ========================================================================== */
function quizSlots(o) {
  const slots = [];
  o.chapters.forEach((c) => { c.pages.forEach((p) => slots.push(p.quizzes)); slots.push(c.end); });
  slots.push(o.end);
  return slots;
}
const findQuiz = (o, id) => {
  for (const arr of quizSlots(o)) { const i = arr.findIndex((z) => z.id === id); if (i >= 0) return { arr, i }; }
  return null;
};
const findPage = (o, id) => {
  for (const c of o.chapters) { const i = c.pages.findIndex((p) => p.id === id); if (i >= 0) return { c, i }; }
  return null;
};

/* ↑ / ↓ in reading order. Returns false when the item is already at the edge. */
function step(o, kind, id, dir) {
  if (kind === "chapter") {
    const i = o.chapters.findIndex((c) => c.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= o.chapters.length) return false;
    [o.chapters[i], o.chapters[j]] = [o.chapters[j], o.chapters[i]];
    return true;
  }
  if (kind === "page") {
    const f = findPage(o, id);
    if (!f) return false;
    const { c, i } = f, j = i + dir;
    if (j >= 0 && j < c.pages.length) { [c.pages[i], c.pages[j]] = [c.pages[j], c.pages[i]]; return true; }
    const ci = o.chapters.indexOf(c), other = o.chapters[ci + dir];
    if (!other) return false;
    if (c.pages.length === 1) throw new Error("A chapter needs at least one page. Move the chapter instead, or add another page first.");
    const [p] = c.pages.splice(i, 1);
    if (dir < 0) other.pages.push(p); else other.pages.unshift(p);
    return true;
  }
  if (kind === "quiz") {
    const slots = quizSlots(o);
    const s = slots.findIndex((arr) => arr.some((z) => z.id === id));
    if (s < 0) return false;
    const arr = slots[s], i = arr.findIndex((z) => z.id === id), j = i + dir;
    if (j >= 0 && j < arr.length) { [arr[i], arr[j]] = [arr[j], arr[i]]; return true; }
    const next = slots[s + dir];
    if (!next) return false;
    const [z] = arr.splice(i, 1);
    if (dir < 0) next.push(z); else next.unshift(z);
    return true;
  }
  return false;
}

async function move(kind, id, dir) {
  const o = outline();
  let changed;
  try { changed = step(o, kind, id, dir); } catch (err) { toast(err.message, "error"); return; }
  if (!changed) { toast(dir < 0 ? "Already at the top." : "Already at the end."); return; }
  await saveLayout(o);
  // keep the keyboard on the moved item
  $(`.st-row[data-kind="${kind}"][data-id="${id}"] .st-main`)?.focus({ preventScroll: false });
}

/* Drag and drop: where would the dragged item land over this row? */
function dropTarget(row, y) {
  const drag = S.drag;
  if (!drag || !row || (row.dataset.id === drag.id && row.dataset.kind === drag.kind)) return null;
  const r = row.getBoundingClientRect();
  const top = y < r.top + r.height / 2;
  const kind = row.dataset.kind, id = row.dataset.id;
  if (drag.kind === "chapter") {
    const chRow = kind === "chapter" ? row : row.previousElementSibling && findChapterRowAbove(row);
    if (!chRow || chRow.dataset.id === drag.id) return null;
    return { row: chRow, where: kind === "chapter" && top ? "before" : "after", id: chRow.dataset.id };
  }
  if (drag.kind === "page") {
    if (kind === "page") return { row, where: top ? "before" : "after", id };
    if (kind === "chapter") return { row, where: "into-start", id };
    if (kind === "chapter-end") return { row, where: "into-end", id };
    return null;
  }
  if (drag.kind === "quiz") {
    if (kind === "quiz") return { row, where: top ? "before" : "after", id };
    if (kind === "page") return { row, where: "into", id };
    if (kind === "chapter-end" || kind === "book-end") return { row, where: "into", id: id || null };
    return null;
  }
  return null;
}
function findChapterRowAbove(row) {
  let r = row;
  while (r && r.dataset.kind !== "chapter") r = r.previousElementSibling;
  return r;
}

function applyDrop(o, drag, t) {
  if (drag.kind === "chapter") {
    const i = o.chapters.findIndex((c) => c.id === drag.id);
    const [c] = o.chapters.splice(i, 1);
    const j = o.chapters.findIndex((x) => x.id === t.id);
    o.chapters.splice(t.where === "before" ? j : j + 1, 0, c);
    return;
  }
  if (drag.kind === "page") {
    const f = findPage(o, drag.id);
    const [p] = f.c.pages.splice(f.i, 1);
    if (!f.c.pages.length) throw new Error("A chapter needs at least one page.");
    if (t.where === "before" || t.where === "after") {
      const g = findPage(o, t.id);
      g.c.pages.splice(t.where === "before" ? g.i : g.i + 1, 0, p);
    } else {
      const c = o.chapters.find((x) => x.id === t.id);
      if (t.where === "into-start") c.pages.unshift(p); else c.pages.push(p);
    }
    return;
  }
  if (drag.kind === "quiz") {
    const f = findQuiz(o, drag.id);
    const [z] = f.arr.splice(f.i, 1);
    if (t.where === "before" || t.where === "after") {
      const g = findQuiz(o, t.id);
      g.arr.splice(t.where === "before" ? g.i : g.i + 1, 0, z);
    } else if (t.row.dataset.kind === "page") {
      findPage(o, t.id).c.pages[findPage(o, t.id).i].quizzes.unshift(z);
    } else if (t.row.dataset.kind === "chapter-end") {
      o.chapters.find((c) => c.id === t.id).end.unshift(z);
    } else {
      o.end.unshift(z);
    }
  }
}

function clearDropMarks() {
  $$(".st-list .drop-before, .st-list .drop-after, .st-list .drop-into").forEach((el) => el.classList.remove("drop-before", "drop-after", "drop-into"));
}

document.addEventListener("dragstart", (e) => {
  const row = e.target.closest?.(".st-row[draggable=true]");
  if (!row || !e.target.closest(".st-list")) return;
  S.drag = { kind: row.dataset.kind, id: row.dataset.id };
  e.dataTransfer.effectAllowed = "move";
  try { e.dataTransfer.setData("text/plain", row.dataset.id); } catch {}
  requestAnimationFrame(() => row.classList.add("is-dragging"));
});
document.addEventListener("dragover", (e) => {
  if (!S.drag) return;
  const row = e.target.closest?.(".st-list > li");
  clearDropMarks();
  const t = row && dropTarget(row, e.clientY);
  if (!t) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  t.row.classList.add(t.where === "before" ? "drop-before" : t.where === "after" ? "drop-after" : "drop-into");
});
document.addEventListener("drop", async (e) => {
  if (!S.drag) return;
  const row = e.target.closest?.(".st-list > li");
  const t = row && dropTarget(row, e.clientY);
  const drag = S.drag;
  S.drag = null;
  clearDropMarks();
  if (!t) return;
  e.preventDefault();
  const o = outline();
  try { applyDrop(o, drag, t); } catch (err) { toast(err.message, "error"); renderList(); return; }
  await saveLayout(o);
});
document.addEventListener("dragend", () => {
  S.drag = null;
  clearDropMarks();
  $$(".st-list .is-dragging").forEach((el) => el.classList.remove("is-dragging"));
});

/* ==========================================================================
   Events (called from admin.js)
   ========================================================================== */
async function select(sel, { focus = false } = {}) {
  await flush();
  S.sel = sel;
  renderList();
  renderPanel({ focus });
  // on a phone the editor covers the lower part of the screen: bring the row up
  if (window.matchMedia("(max-width: 900px)").matches && sel?.id) {
    $("#st-panel")?.scrollTo?.(0, 0);
    $(`.st-row[data-id="${sel.id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
}

export async function onClick(a, el) {
  const id = el.dataset.id;
  switch (a) {
    case "st-select": await select({ kind: el.dataset.kind, id }); return true;
    case "st-close": await select(null); return true;
    case "st-toggle":
      if (S.collapsed.has(id)) S.collapsed.delete(id); else S.collapsed.add(id);
      renderList();
      $(`.st-toggle[data-id="${id}"]`)?.focus();
      return true;
    case "st-up": case "st-down": await move(el.dataset.kind, id, a === "st-up" ? -1 : 1); return true;
    case "st-new-chapter": await select({ kind: "new-chapter" }, { focus: true }); return true;
    case "st-new-page": await select({ kind: "new-page", chapterId: el.dataset.chapter, afterId: el.dataset.after || null }, { focus: true }); return true;
    case "st-new-quiz": {
      await flush();
      const place = el.dataset.place;
      let newId;
      const ok = await ctx.act(el, async () => {
        newId = await api.admin.saveQuiz(S.bookId, null, { place, page_id: el.dataset.page || null, chapter_id: el.dataset.chapter || null });
      });
      if (ok) { await reloadAll({ select: { kind: "quiz", id: newId } }); $("#st-panel [data-input=st-q-prompt]")?.focus(); }
      return true;
    }
    case "st-create-page": {
      const text = $("#st-panel [data-input=st-new-text]").value;
      const err = $("#st-panel .form-error");
      if (!text.trim()) { err.textContent = "Write the page text."; return true; }
      const { chapterId, afterId } = S.sel;
      let newId;
      const ok = await ctx.act(el, async () => {
        newId = await api.admin.addPage(chapterId, text);
        if (afterId) {
          await refresh();
          const o = outline();
          const c = o.chapters.find((x) => x.id === chapterId);
          const i = c.pages.findIndex((p) => p.id === newId), j = c.pages.findIndex((p) => p.id === afterId);
          if (i >= 0 && j >= 0 && i !== j + 1) {
            const [p] = c.pages.splice(i, 1);
            c.pages.splice(j + 1, 0, p);
            await api.admin.saveStructure(S.bookId, layoutOf(o));
          }
        }
      }, "Page added");
      if (ok) await reloadAll({ select: { kind: "page", id: newId } });
      return true;
    }
    case "st-create-chapter": {
      const text = $("#st-panel [data-input=st-new-text]").value;
      const title = $("#st-panel [data-input=st-new-title]").value.trim();
      const err = $("#st-panel .form-error");
      if (!text.trim()) { err.textContent = "Write the text of the first page."; return true; }
      let newId;
      const ok = await ctx.act(el, async () => { newId = await api.admin.saveChapter(S.bookId, null, title, text); }, "Chapter created");
      if (ok) await reloadAll({ select: { kind: "chapter", id: newId } });
      return true;
    }
    case "st-split": {
      const ta = $("#st-panel [data-input=st-page-text]");
      const pos = ta.selectionStart;
      const first = ta.value.slice(0, pos).trim(), second = ta.value.slice(pos).trim();
      if (!first || !second) { toast("Put the cursor where the new page should start, then split.", "error"); ta.focus(); return true; }
      await flush();
      let newId;
      if (await ctx.act(el, async () => { newId = await api.admin.splitPage(id, first, second); }, "Page split in two")) {
        await reloadAll({ select: { kind: "page", id: newId } });
      }
      return true;
    }
    case "st-merge":
      await flush();
      if (await ctx.act(el, () => api.admin.mergePage(id), "Pages merged")) await reloadAll();
      return true;
    case "st-delete": {
      const kind = el.dataset.kind;
      const ix = index();
      let title, msg;
      if (kind === "chapter") {
        const e = ix.ch.get(id);
        const quizzes = e.c.pages.reduce((n, p) => n + p.quizzes.length, 0) + e.c.end.length;
        title = "Delete this chapter?";
        msg = `<b>Chapter ${e.n}</b>, its ${plural(e.c.pages.length, "page")}${quizzes ? ` and ${quizzes} ${quizzes === 1 ? "quiz" : "quizzes"}` : ""} will be deleted. Students' statistics are kept.`;
      } else if (kind === "page") {
        const e = ix.pg.get(id);
        if (e.c.pages.length === 1) { toast("A chapter needs at least one page. Delete the chapter instead.", "error"); return true; }
        title = "Delete this page?";
        msg = `Page ${e.n} of chapter ${e.cn} will be deleted.${e.p.quizzes.length ? ` Its ${e.p.quizzes.length === 1 ? "quiz moves" : "quizzes move"} to the ${e.n > 1 ? "previous" : "next"} page.` : ""}`;
      } else {
        title = "Delete this quiz?";
        msg = "Its questions will be deleted. Answers students already gave stay in their history.";
      }
      if (!(await ctx.confirmDialog(title, msg))) return true;
      S.saveFn = null; clearTimeout(S.timer);
      await S.saving;
      const fn = kind === "chapter" ? () => api.admin.deleteChapter(id) : kind === "page" ? () => api.admin.deletePage(id) : () => api.admin.deleteQuiz(id);
      if (await ctx.act(null, fn, "Deleted")) await reloadAll({ select: null });
      return true;
    }

    /* quiz panel */
    case "st-q-add": {
      $("#st-panel .st-questions").insertAdjacentHTML("beforeend", questionCard(null));
      syncQuizPanel();
      $$("#st-panel [data-input=st-q-prompt]").pop()?.focus();
      return true;
    }
    case "st-q-del": {
      const card = el.closest(".st-q");
      const filled = $("[data-input=st-q-prompt]", card).value.trim() || $$("[data-input=st-q-opt]", card).some((i) => i.value.trim());
      if (filled && !(await ctx.confirmDialog("Delete this question?", "Answers students already gave stay in their history."))) return true;
      card.remove();
      syncQuizPanel();
      saveQuiz(S.sel.id);
      return true;
    }
    case "st-q-up": case "st-q-down": {
      const card = el.closest(".st-q");
      const other = a === "st-q-up" ? card.previousElementSibling : card.nextElementSibling;
      if (!other) return true;
      if (a === "st-q-up") other.before(card); else other.after(card);
      syncQuizPanel();
      $(`[data-a=${a}]`, card).focus();
      saveQuiz(S.sel.id);
      return true;
    }
    case "st-q-dup": {
      const card = el.closest(".st-q");
      const copy = card.cloneNode(true);
      const key = ++S.cardSeq;
      copy.dataset.qid = "";
      copy.dataset.key = key;
      // cloneNode keeps attributes, not what was typed: copy the values
      $$("[data-input=st-q-opt]", copy).forEach((inp, i) => (inp.value = $$("[data-input=st-q-opt]", card)[i].value));
      $("[data-input=st-q-prompt]", copy).value = $("[data-input=st-q-prompt]", card).value;
      const checked = $$("[data-input=st-q-correct]", card).map((r) => r.checked);
      $$("[data-input=st-q-correct]", copy).forEach((r, i) => { r.name = `correct-${key}`; r.checked = checked[i]; });
      card.after(copy);
      syncQuizPanel();
      $("[data-input=st-q-prompt]", copy).focus();
      saveQuiz(S.sel.id);
      return true;
    }
    case "st-opt-add": {
      const card = el.closest(".st-q");
      $(".st-opts", card).insertAdjacentHTML("beforeend", optionRow(card.dataset.key, { text: "", correct: false }));
      syncQuizPanel();
      $$("[data-input=st-q-opt]", card).pop().focus();
      return true;
    }
    case "st-opt-del": {
      const card = el.closest(".st-q");
      el.closest(".st-opt").remove();
      syncQuizPanel();
      $("[data-input=st-q-opt]", card)?.focus();
      saveQuiz(S.sel.id);
      return true;
    }
    case "st-import": openImport(S.bookId); return true;
  }
  return false;
}

export function onInput(e) {
  const t = e.target, k = t.dataset.input;
  if (!k?.startsWith("st-")) return false;
  const sel = S.sel;
  if (k === "st-page-text") {
    $("#st-panel .st-count").textContent = `${formatNumber(countWords(t.value))} words`;
    savePageText(sel.id, t.value);
  } else if (k === "st-new-text") {
    $("#st-panel .st-count").textContent = `${formatNumber(countWords(t.value))} words`;
  } else if (k === "st-ch-title") {
    saveChapterTitle(sel.id, t.value);
  } else if (k === "st-quiz-title" || k === "st-q-prompt" || k === "st-q-opt") {
    saveQuiz(sel.id);
  }
  return true;
}

export async function onChange(e) {
  const t = e.target, k = t.dataset.input;
  if (!k?.startsWith("st-")) return false;
  const sel = S.sel;
  if (k === "st-q-correct") saveQuiz(sel.id);
  else if (k === "st-quiz-visible") {
    if (t.checked && checkQuiz(true).problems.length) {
      // keep it hidden and leave the reasons on screen
      t.checked = false;
      const warn = $("#st-panel .st-warn");
      if (warn) warn.innerHTML = `<b>To make it visible, finish the questions first.</b> ${esc(readQuiz(true).problems.join(" "))}`;
      return true;
    }
    saveQuiz(sel.id);
    await flush();
  } else if (k === "st-quiz-where") {
    await flush();
    const [place, ref] = t.value.split(":");
    if (await ctx.act(t, () => api.admin.saveQuiz(S.bookId, sel.id, {
      place, page_id: place === "page" ? ref : null, chapter_id: place === "chapter" ? ref : null,
    }), "Quiz moved")) await reloadAll();
  } else if (k === "st-page-chapter") {
    await flush();
    const o = outline();
    const f = findPage(o, sel.id);
    if (f.c.pages.length === 1) { toast("A chapter needs at least one page.", "error"); t.value = f.c.id; return true; }
    const [p] = f.c.pages.splice(f.i, 1);
    o.chapters.find((c) => c.id === t.value).pages.push(p);
    await saveLayout(o);
  }
  return true;
}

/* Alt+↑ / Alt+↓ on a focused row moves it. */
export function onKey(e) {
  if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return false;
  const row = e.target.closest?.(".st-row");
  if (!row) return false;
  e.preventDefault();
  move(row.dataset.kind, row.dataset.id, e.key === "ArrowUp" ? -1 : 1);
  return true;
}

/* ==========================================================================
   Import text
   ========================================================================== */
const IMPORT_HELP = `
  <ul class="import-help-list">
    <li><code>Capítulo 1: Title</code> or <code>Chapter 1</code> starts a chapter (title optional).</li>
    <li><code>Página 1</code> or <code>Page 1</code> starts a page. Each other line is a paragraph.</li>
    <li><code>Quiz: question?</code> then one answer per line starting with <code>*</code> or <code>-</code>. Mark the right one with <code>✔</code>.</li>
    <li>Questions right after a page are shown after that page. <code>Fim do capítulo</code> / <code>End of chapter</code> and <code>Fim do livro</code> / <code>End of book</code> put the next questions there.</li>
    <li><code>Novo quiz</code> / <code>New quiz</code> starts another quiz in the same place.</li>
  </ul>`;

export function openImport(bookId) {
  const isNew = !bookId;
  ctx.openModal(isNew ? "Import a book" : "Import text", `
    <form data-form="import" data-book="${bookId || ""}" novalidate>
      ${isNew ? `<div class="field-row import-new">
        <label class="field"><span>Book title</span><input name="title" maxlength="200" required></label>
        <label class="field"><span>Language</span><select name="language" class="input"><option value="en">English</option><option value="pt">Português</option></select></label>
      </div>` : `<p class="muted small">The chapters are added after the last chapter of this book.</p>`}
      <label class="field"><span>Text</span>
        <textarea name="text" rows="14" data-input="import-text" class="import-text" spellcheck="false" placeholder="Capítulo 1&#10;Página 1&#10;In London, there lived the Darling family.&#10;Quiz: Who lived in London?&#10;* The Darling family ✔&#10;* The Smiths"></textarea></label>
      <details class="import-help"><summary>How to write it</summary>${IMPORT_HELP}</details>
      <div class="import-preview" aria-live="polite"></div>
      <p class="form-error" role="alert"></p>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-a="close-modal">Cancel</button>
        <button class="btn btn-primary" type="submit" disabled>Import</button>
      </div>
    </form>`, { wide: true });
  updateImportPreview();
}

export function updateImportPreview() {
  const form = $("form[data-form=import]");
  if (!form) return;
  const box = $(".import-preview", form);
  const text = form.text.value;
  const btn = $("button[type=submit]", form);
  if (!text.trim()) { box.innerHTML = ""; btn.disabled = true; return; }
  const r = parseBookText(text);
  const c = r.counts;
  const tree = r.data.chapters.map((ch, i) => {
    const q = ch.pages.reduce((n, p) => n + p.quizzes.length, 0) + ch.end.length;
    return `<li><b>Chapter ${i + 1}</b>${ch.title ? ` · ${esc(ch.title)}` : ""} <span class="muted">— ${plural(ch.pages.length, "page")}${q ? ` · ${q} ${q === 1 ? "quiz" : "quizzes"}` : ""}</span></li>`;
  }).join("") + (r.data.end.length ? `<li><b>End of the book</b> <span class="muted">— ${r.data.end.length} ${r.data.end.length === 1 ? "quiz" : "quizzes"}</span></li>` : "");
  box.innerHTML = `
    <p class="import-counts"><b>${plural(c.chapters, "chapter")} · ${plural(c.pages, "page")} · ${c.quizzes} ${c.quizzes === 1 ? "quiz" : "quizzes"} · ${plural(c.questions, "question")}</b></p>
    ${tree ? `<ul class="import-tree">${tree}</ul>` : ""}
    ${r.errors.length ? `<ul class="import-msgs bad">${r.errors.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
    ${r.warnings.length ? `<ul class="import-msgs">${r.warnings.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}`;
  btn.disabled = r.errors.length > 0;
}

/* Returns the book id it imported into. */
export async function submitImport(form) {
  const r = parseBookText(form.text.value);
  if (r.errors.length) throw new Error(r.errors[0]);
  const bookId = form.dataset.book || null;
  const payload = { ...r.data };
  if (!bookId) {
    const title = form.title.value.trim();
    if (!title) throw new Error("Give the book a title.");
    payload.book = { title, language: form.language.value === "pt" ? "pt" : "en" };
  } else {
    await flush();
  }
  const id = await api.admin.importBook(bookId, payload);
  const c = r.counts;
  toast(`Imported ${plural(c.chapters, "chapter")}, ${plural(c.pages, "page")} and ${c.quizzes} ${c.quizzes === 1 ? "quiz" : "quizzes"}`);
  return id;
}
