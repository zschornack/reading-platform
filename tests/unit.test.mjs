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
