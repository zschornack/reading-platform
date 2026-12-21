/* ==========================================================================
   Book structure: chapters → pages → quizzes in reading order.
   A quiz sits after a page (place "page"), at the end of a chapter
   ("chapter") or at the end of the book ("book"); several quizzes in one
   place are ordered by `position` (migration 0012).
   Shared by the reader, the quiz retake and the admin Structure tab.
   ========================================================================== */

const byPos = (a, b) => a.position - b.position;

/* { chapters: [{...chapter, pages: [{...page, quizzes: []}], end: []}], end: [] }
   A quiz whose page or chapter is missing falls back to the end of the book. */
export function buildOutline({ chapters = [], pages = [], quizzes = [] }) {
  const chs = chapters.slice().sort(byPos).map((c) => ({ ...c, pages: [], end: [] }));
  const chById = new Map(chs.map((c) => [c.id, c]));
  const pageById = new Map();
  pages.slice().sort(byPos).forEach((p) => {
    const c = chById.get(p.chapter_id);
    if (!c) return;
    const page = { ...p, quizzes: [] };
    c.pages.push(page);
    pageById.set(p.id, page);
  });
  const end = [];
  quizzes.slice().sort(byPos).forEach((z) => {
    if (z.place === "page" && pageById.has(z.page_id)) pageById.get(z.page_id).quizzes.push(z);
    else if (z.place === "chapter" && chById.has(z.chapter_id)) chById.get(z.chapter_id).end.push(z);
    else end.push(z);
  });
  return { chapters: chs, end };
}

/* Every quiz of an outline, in the order a student meets them. */
export function quizzesInOrder(outline) {
  const out = [];
  outline.chapters.forEach((c) => {
    c.pages.forEach((p) => out.push(...p.quizzes));
    out.push(...c.end);
  });
  out.push(...outline.end);
  return out;
}

/* Attach questions (each with quiz_id) to their quizzes, sorted. */
export function attachQuestions(quizzes, questions) {
  const byQuiz = new Map(quizzes.map((z) => [z.id, z]));
  quizzes.forEach((z) => (z.questions = []));
  questions.slice().sort(byPos).forEach((q) => byQuiz.get(q.quiz_id)?.questions.push(q));
  return quizzes;
}

/* The layout admin_save_structure expects. */
export function layoutOf(outline) {
  return {
    chapters: outline.chapters.map((c) => ({
      id: c.id,
      pages: c.pages.map((p) => ({ id: p.id, quizzes: p.quizzes.map((z) => z.id) })),
      end: c.end.map((z) => z.id),
    })),
    end: outline.end.map((z) => z.id),
  };
}

/* A question is complete with 2+ answers and one marked correct. */
export const questionComplete = (q) =>
  !!q && (q.options || []).filter((o) => String(o.text ?? o).trim()).length >= 2 && q.correct != null;
