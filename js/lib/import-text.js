/* ==========================================================================
   "Import text": turns a pasted book into chapters, pages and quizzes.
   Pure module (unit-tested in tests/unit.test.mjs).

     Chapter 1: The Darling Family     (or "Capítulo 1: …"; the title is optional)
     Page 1                            (or "Página 1"; the number is ignored)
     In London, there lived the Darling family.
     Quiz: What were the names of the Darling children?   (or "Question:", "Pergunta:")
     * Wendy, John, and Michael ✔      (✔ ✓ ✅ or "(correct)" / "(correta)" marks the answer;
     * Tom, Jerry, and Spike            anything after the mark is ignored)
     End of chapter                    (or "Fim do capítulo": later questions go to the chapter's end)
     End of book                       (or "Fim do livro": later questions go to the book's end)
     New quiz: Check-in                (or "Novo quiz": starts another quiz in the same place)

   Questions in a row, in the same place, form one quiz. Text after a quiz
   starts a new page. Blank lines are ignored; every other line is a paragraph.
   ========================================================================== */

const RE = {
  chapter: /^(?:cap[ií]tulo|chapter)\b\s*(\d+)?\s*(?:[:.\-–—]\s*(.*))?$/i,
  page: /^(?:p[aá]gina|page)\b\s*(\d+)?\s*[:.]?\s*$/i,
  question: /^(?:quiz|question|pergunta|quest[aã]o)\s*\d*\s*[:.\-–—]\s*(.*)$/i,
  option: /^(?:[*\-•–]|[a-fA-F][).]|[1-6][).])\s+(.+)$/,
  chapterEnd: /^(?:fim\s+do\s+cap[ií]tulo|end\s+of\s+(?:the\s+)?chapter)\s*[:.]?\s*$/i,
  bookEnd: /^(?:fim\s+do\s+livro|end\s+of\s+(?:the\s+)?book)\s*[:.]?\s*$/i,
  newQuiz: /^(?:novo\s+quiz|new\s+quiz)\s*(?:[:.\-–—]\s*(.*))?$/i,
  mark: /\s*(?:[✔✓✅☑✔️]|\((?:correct|correta|certa|right)\)|\[(?:x|correct|correta)\])/i,
};
const MAX_OPTIONS = 6;

export function parseBookText(text) {
  const out = { chapters: [], end: [] };
  const warnings = [];
  const errors = [];
  let chapter = null;   // current chapter
  let page = null;      // current page (text still being added)
  let slot = null;      // where questions go: an array of quizzes
  let quiz = null;      // current quiz (questions in a row)
  let question = null;  // current question (collecting options)
  let pendingTitle = null;
  let lineNo = 0;

  const where = () => `line ${lineNo}`;
  const newChapter = (title = "") => {
    chapter = { title, pages: [], end: [] };
    out.chapters.push(chapter);
    page = null; slot = null; quiz = null; question = null;
  };
  const newPage = () => {
    if (!chapter) newChapter();
    page = { lines: [], quizzes: [] };
    chapter.pages.push(page);
    slot = page.quizzes; quiz = null; question = null;
  };
  const ensureSlot = () => {
    if (slot) return;
    if (!chapter) newChapter();
    if (!page) newPage();
    slot = page.quizzes;
  };

  for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    lineNo++;
    const line = raw.trim();
    if (!line) continue;
    let m;

    if ((m = line.match(RE.chapter))) { newChapter((m[2] || "").trim()); continue; }
    if (RE.page.test(line)) { newPage(); continue; }
    if (RE.chapterEnd.test(line)) {
      if (!chapter) { warnings.push(`"End of chapter" before any chapter (${where()}) was ignored.`); continue; }
      slot = chapter.end; quiz = null; question = null; continue;
    }
    if (RE.bookEnd.test(line)) { slot = out.end; quiz = null; question = null; continue; }
    if ((m = line.match(RE.newQuiz))) { quiz = null; question = null; pendingTitle = (m[1] || "").trim(); ensureSlot(); continue; }

    if ((m = line.match(RE.question))) {
      ensureSlot();
      if (!quiz) { quiz = { title: pendingTitle || "", questions: [] }; pendingTitle = null; slot.push(quiz); }
      question = { prompt: m[1].trim(), options: [], correct: null, line: lineNo };
      quiz.questions.push(question);
      continue;
    }

    if (question && (m = line.match(RE.option))) {
      let opt = m[1];
      const mark = opt.match(RE.mark);
      if (mark) {
        opt = opt.slice(0, mark.index).trim();
        if (question.correct == null) question.correct = question.options.length;
        else warnings.push(`Question "${question.prompt}" has more than one answer marked; the first one counts.`);
      }
      opt = opt.trim();
      if (!opt) { errors.push(`An empty answer (${where()}).`); continue; }
      question.options.push(opt);
      continue;
    }

    if (question && !question.prompt) { question.prompt = line; continue; }  // "Quiz:" alone, prompt on the next line

    // plain text
    if (slot === out.end) { warnings.push(`Text after "End of book" (${where()}) was ignored.`); continue; }
    if (chapter && slot === chapter.end) { warnings.push(`Text after "End of chapter" (${where()}) was ignored.`); continue; }
    if (!page || quiz) newPage();  // text after a quiz starts a new page
    page.lines.push(line);
  }

  // finish: pages to content, checks
  const allQuizzes = [];
  out.chapters.forEach((c, ci) => {
    c.pages = c.pages.filter((p) => {
      if (p.lines.length) return true;
      if (p.quizzes.length) {
        // a page with only questions: they follow the previous page (or the chapter end)
        const prev = c.pages[c.pages.indexOf(p) - 1];
        (prev ? prev.quizzes : c.end).push(...p.quizzes);
      }
      return false;
    });
    c.pages.forEach((p) => { p.content = p.lines.join("\n"); delete p.lines; allQuizzes.push(...p.quizzes); });
    allQuizzes.push(...c.end);
    if (!c.pages.length) errors.push(`Chapter ${ci + 1}${c.title ? ` (${c.title})` : ""} has no text.`);
  });
  allQuizzes.push(...out.end);
  out.chapters = out.chapters.filter((c) => c.pages.length);

  allQuizzes.forEach((z) => z.questions.forEach((q) => {
    const label = q.prompt ? `"${q.prompt}"` : `on line ${q.line}`;
    if (!q.prompt) errors.push(`The question on line ${q.line} has no text.`);
    if (q.options.length > MAX_OPTIONS) errors.push(`Question ${label} has more than ${MAX_OPTIONS} answers.`);
    else if (q.options.length < 2) warnings.push(`Question ${label} needs at least two answers. Its quiz will be hidden until you fix it.`);
    else if (q.correct == null) warnings.push(`Question ${label} has no answer marked with ✔. Its quiz will be hidden until you fix it.`);
    delete q.line;
  }));

  const counts = {
    chapters: out.chapters.length,
    pages: out.chapters.reduce((n, c) => n + c.pages.length, 0),
    quizzes: allQuizzes.length,
    questions: allQuizzes.reduce((n, z) => n + z.questions.length, 0),
  };
  if (!counts.pages && !counts.quizzes && !errors.length) errors.push("Nothing to import yet.");
  return { data: out, warnings, errors, counts };
}
