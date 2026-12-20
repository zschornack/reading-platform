/* ==========================================================================
   Text helpers shared by the reader and the admin page editor.
   ========================================================================== */

/* Word counting rule — identical to public.count_words() in the database:
   split on whitespace, keep tokens that contain at least one letter or digit.
   The database value is the one used for statistics; this copy is only for
   live feedback in the admin editor. */
export function countWords(text) {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/* Paragraphs are separated by line breaks in the page text. */
export function splitParagraphs(text) {
  return String(text ?? "")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

const segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("en", { granularity: "sentence" }) : null;

/* Sentences, used by Focus mode (one sentence at a time). */
export function splitSentences(text) {
  const out = [];
  for (const para of splitParagraphs(text)) {
    if (segmenter) {
      for (const { segment } of segmenter.segment(para)) {
        const s = segment.trim();
        if (s) out.push(s);
      }
    } else {
      const parts = para.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) || [para];
      parts.map((s) => s.trim()).filter(Boolean).forEach((s) => out.push(s));
    }
  }
  return out;
}

/* Sentences with a flag on the first one of each paragraph (for spacing in the reader). */
export function splitLines(text) {
  const out = [];
  splitParagraphs(text).forEach((para) => {
    splitSentences(para).forEach((t, i) => out.push({ text: t, newPara: i === 0 && out.length > 0 }));
  });
  return out;
}
