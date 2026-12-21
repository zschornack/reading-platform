// Unit tests for the pure browser modules. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { countWords, splitSentences, splitParagraphs } from "../js/lib/text.js";
import { classifyUnit, PageMeasure, idleCeilingMs, wpmOf } from "../js/lib/wpm.js";

test("countWords matches the database rule", () => {
  assert.equal(countWords("One two three."), 3);
  assert.equal(countWords("Four, five — six!"), 3);
  assert.equal(countWords("Don't stop 3 times."), 4);
  assert.equal(countWords("   "), 0);
  assert.equal(countWords("\"Mirror, mirror on the wall,\" she said."), 7);
});

test("splitSentences keeps quotes and paragraphs", () => {
  const s = splitSentences('"Run away," he said. She ran!\nThe end?');
  assert.deepEqual(s, ['"Run away," he said.', "She ran!", "The end?"]);
  assert.deepEqual(splitParagraphs("a\n\n b \n"), ["a", "b"]);
});

test("classifyUnit bands", () => {
  assert.equal(classifyUnit(10, 5000).kind, "ok");          // 120 wpm
  assert.equal(classifyUnit(10, 100).kind, "fast");         // double tap
  assert.equal(classifyUnit(100, 3000).kind, "fast");       // 2000 wpm
  const idle = classifyUnit(10, 10 * 60 * 1000);
  assert.equal(idle.kind, "idle");
  assert.equal(idle.activeMs, 10000);                        // credited at 60 wpm, not the hour away
  assert.equal(idleCeilingMs(5), 30000);                     // floor
  assert.equal(idleCeilingMs(100), 400000);                  // 15 wpm
});

test("PageMeasure: one idle sentence does not ruin the page", () => {
  const m = new PageMeasure(50);
  for (let i = 0; i < 9; i++) m.addUnit(5, 2500);   // 120 wpm
  m.addUnit(5, 15 * 60 * 1000);                     // walked away on the last one
  const r = m.result();
  assert.equal(r.measured_words, 45);
  assert.equal(r.measured_ms, 22500);
  assert.equal(r.active_ms, 22500 + 5000);
  assert.equal(r.valid, true);
  assert.equal(wpmOf(r.measured_words, r.measured_ms), 120);
});

test("PageMeasure: mostly skipped page is not valid", () => {
  const m = new PageMeasure(50);
  for (let i = 0; i < 10; i++) m.addUnit(5, 100);
  assert.equal(m.result().valid, false);
});

/* ---------------- Import text (js/lib/import-text.js) ---------------- */
import { parseBookText } from "../js/lib/import-text.js";
import { buildOutline, quizzesInOrder, layoutOf } from "../js/lib/structure.js";

test("parseBookText reads the Portuguese format the owner uses", () => {
  const r = parseBookText(`Capítulo 1
Página 1
In London, there lived the Darling family.
There were three children: Wendy, John, and Michael.
Quiz: What were the names of the Darling children?

* Wendy, John, and Michael
* Tom, Jerry, and Spike
Página 2
Their parents thought these were just stories.
Quiz: Who was the children's nursemaid?
* A cat named Kitty
* Their dog Nana ✔ (resposta marcada no print)
Página 3
One night, Mrs. Darling saw a strange boy.
Capítulo 2: Peter Returns
Página 4
A few nights later, Peter Pan came back.
Fim do capítulo
Quiz: What do you need to fly?
* Wings and a cape
* Happy thoughts and fairy dust ✔
Novo quiz: Final check
Quiz: Who came back?
- Peter Pan ✓
- A ghost
Fim do livro
Quiz: Where does Peter live?
* Neverland (correct)
* London`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.counts.chapters, 2);
  assert.equal(r.counts.pages, 4);
  assert.equal(r.counts.quizzes, 5);
  const [c1, c2] = r.data.chapters;
  assert.equal(c1.title, "");
  assert.equal(c2.title, "Peter Returns");
  assert.equal(c1.pages[0].content, "In London, there lived the Darling family.\nThere were three children: Wendy, John, and Michael.");
  assert.equal(c1.pages[1].quizzes[0].questions[0].options[1], "Their dog Nana");
  assert.equal(c1.pages[1].quizzes[0].questions[0].correct, 1);
  // the first question has no ✔: a warning, and no correct answer
  assert.equal(c1.pages[0].quizzes[0].questions[0].correct, null);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /no answer marked/);
  assert.equal(c1.pages[2].quizzes.length, 0);
  assert.equal(c2.end.length, 2);
  assert.equal(c2.end[1].title, "Final check");
  assert.equal(c2.end[1].questions[0].correct, 0);
  assert.equal(r.data.end[0].questions[0].options[0], "Neverland");
  assert.equal(r.data.end[0].questions[0].correct, 0);
});

test("parseBookText: English keywords, text without headings, text after a quiz", () => {
  const r = parseBookText(`Just some text.
Question: Ready?
a) Yes ✅
b) No
More text after the quiz.`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.counts.chapters, 1);
  assert.equal(r.counts.pages, 2);
  assert.equal(r.data.chapters[0].pages[1].content, "More text after the quiz.");
  assert.equal(parseBookText("Chapter 1\nEnd of chapter\nQuiz: x?\n* a ✔\n* b").errors.length, 1); // chapter with no text
  assert.match(parseBookText("").errors[0], /Nothing to import/);
  assert.match(parseBookText("Text\nQuiz: q?\n* 1\n* 2\n* 3\n* 4\n* 5\n* 6\n* 7").errors[0], /more than 6/);
});

test("structure helpers keep reading order and build the layout", () => {
  const o = buildOutline({
    chapters: [{ id: "c2", position: 2 }, { id: "c1", position: 1 }],
    pages: [{ id: "p2", chapter_id: "c1", position: 2 }, { id: "p1", chapter_id: "c1", position: 1 }, { id: "p3", chapter_id: "c2", position: 1 }],
    quizzes: [
      { id: "zEnd", place: "book", position: 1 },
      { id: "zC1b", place: "chapter", chapter_id: "c1", position: 2 },
      { id: "zC1a", place: "chapter", chapter_id: "c1", position: 1 },
      { id: "zP1", place: "page", page_id: "p1", chapter_id: "c1", position: 1 },
      { id: "zLost", place: "page", page_id: "gone", chapter_id: "c1", position: 1 },
    ],
  });
  assert.deepEqual(quizzesInOrder(o).map((z) => z.id), ["zP1", "zC1a", "zC1b", "zEnd", "zLost"]);
  assert.deepEqual(layoutOf(o), {
    chapters: [
      { id: "c1", pages: [{ id: "p1", quizzes: ["zP1"] }, { id: "p2", quizzes: [] }], end: ["zC1a", "zC1b"] },
      { id: "c2", pages: [{ id: "p3", quizzes: [] }], end: [] },
    ],
    end: ["zEnd", "zLost"],
  });
});
