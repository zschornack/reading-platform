/* ==========================================================================
   Reading-speed measurement (browser side). Full explanation: docs/WPM.md
   --------------------------------------------------------------------------
   A "unit" is whatever is on screen between two presses of Next:
     - a whole page in Page mode,
     - one sentence in Focus mode.
   The stopwatch for a unit runs only while that unit is on screen, the tab is
   visible, the window has focus and the pause menu is closed. Units the
   student has already passed (going Back to re-read) are never timed again.

   Each finished unit is classified:
     ok    → its words and time count towards WPM
     fast  → faster than MAX_WPM (or under MIN_UNIT_MS): an accidental or
             skimming click. Time is kept as reading time, words are not
             measured.
     idle  → slower than MIN_WPM (with a 30 s floor): the student walked
             away. Not measured; reading time is credited as if the unit
             had been read at IDLE_CREDIT_WPM (a slow pace), not the time
             the student was away.

   When a page is finished, the page totals are sent to the server, which
   re-validates them (supabase/migrations/0002_functions.sql →
   record_page_read). A page is "valid" for WPM when at least
   MIN_MEASURED_SHARE of its words were measured.
   ========================================================================== */

export const RULES = Object.freeze({
  MIN_WPM: 15,              // slower than this = idle
  MAX_WPM: 1000,            // faster than this = not really read
  MIN_UNIT_MS: 250,         // shorter than this = accidental double tap
  IDLE_FLOOR_MS: 30000,     // never call a unit idle before 30 s
  IDLE_CREDIT_WPM: 60,      // reading time credited for an idle unit
  MIN_MEASURED_SHARE: 0.6,  // share of the page's words that must be measured
});

/* Longest time a unit with `words` words can take before it counts as idle. */
export function idleCeilingMs(words) {
  return Math.max(RULES.IDLE_FLOOR_MS, Math.round((words * 60000) / RULES.MIN_WPM));
}

export function classifyUnit(words, ms) {
  ms = Math.max(0, Math.round(ms));
  const ceiling = idleCeilingMs(words);
  if (ms > ceiling) {
    const credit = Math.min(ceiling, Math.round((Math.max(words, 1) * 60000) / RULES.IDLE_CREDIT_WPM));
    return { kind: "idle", activeMs: credit, measured: false };
  }
  if (words <= 0) return { kind: "empty", activeMs: ms, measured: false };
  if (ms < RULES.MIN_UNIT_MS || ms < (words * 60000) / RULES.MAX_WPM) return { kind: "fast", activeMs: ms, measured: false };
  return { kind: "ok", activeMs: ms, measured: true };
}

export const wpmOf = (words, ms) => (ms > 0 && words > 0 ? Math.round(words / (ms / 60000)) : null);

/* Pausable stopwatch (performance.now based, never shown to the student). */
export class Stopwatch {
  constructor() { this.reset(); }
  reset() { this.acc = 0; this.t0 = null; }
  start() { if (this.t0 === null) this.t0 = performance.now(); }
  stop() { if (this.t0 !== null) { this.acc += performance.now() - this.t0; this.t0 = null; } }
  get running() { return this.t0 !== null; }
  elapsed() { return this.acc + (this.t0 !== null ? performance.now() - this.t0 : 0); }
}

/* Accumulates the units of one page until the page is finished. */
export class PageMeasure {
  constructor(pageWords) {
    this.pageWords = pageWords;
    this.activeMs = 0;
    this.measuredWords = 0;
    this.measuredMs = 0;
    this.units = [];
  }
  addUnit(words, ms) {
    const c = classifyUnit(words, ms);
    this.activeMs += c.activeMs;
    if (c.measured) {
      this.measuredWords += words;
      this.measuredMs += c.activeMs;
    }
    this.units.push(c.kind);
    return c;
  }
  result() {
    const measuredWords = Math.min(this.measuredWords, this.pageWords);
    const valid =
      this.pageWords > 0 &&
      measuredWords >= Math.ceil(this.pageWords * RULES.MIN_MEASURED_SHARE) &&
      (() => {
        const w = wpmOf(measuredWords, this.measuredMs);
        return w !== null && w >= RULES.MIN_WPM && w <= RULES.MAX_WPM;
      })();
    return {
      active_ms: Math.round(this.activeMs),
      measured_words: measuredWords,
      measured_ms: Math.round(this.measuredMs),
      valid,
    };
  }
}
