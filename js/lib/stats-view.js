/* ==========================================================================
   Statistics dashboard — rendered from get_student_stats().
   Used by the student "Stats" page and the admin student detail page.
   Every number comes from database records; nothing here is estimated.
   ========================================================================== */
import { esc, formatDuration, formatNumber, formatDate, formatDateTime, ICON, cover, progressRing, emptyView } from "./util.js";

const tile = (label, value, sub = "") =>
  `<div class="tile"><span class="tile-label">${label}</span><span class="tile-value">${value}</span>${sub ? `<span class="tile-sub">${sub}</span>` : ""}</div>`;

export function statsTiles(s) {
  const t = s.totals, q = s.quiz, st = s.streak;
  const minutes = Math.round((s.thresholds.streak_min_ms || 120000) / 60000);
  return `<div class="tiles tiles-6">
    ${tile("Average speed", t.avg_wpm ?? "—", "words per minute")}
    ${tile("Words read", formatNumber(t.words), `${formatNumber(t.pages)} pages`)}
    ${tile("Reading time", formatDuration(t.active_ms), `${formatNumber(t.reading_days)} reading day${t.reading_days === 1 ? "" : "s"}`)}
    ${tile("Quiz score", q.avg_score != null ? q.avg_score + "%" : "—", q.attempts ? `${q.correct} of ${q.questions} · ${q.attempts} quiz${q.attempts === 1 ? "" : "zes"}` : "no quizzes yet")}
    ${tile("Streak", `${st.current} <small>day${st.current === 1 ? "" : "s"}</small>`, `best: ${st.longest} · ${st.read_today ? "today counted ✓" : `read ${minutes} min today to keep it`}`)}
    ${tile("Books finished", t.books_completed, `${t.books_in_progress} in progress`)}
  </div>`;
}

/* Bars = reading minutes per day for the last 30 days (in the student's timezone). */
export function activityChart(s) {
  const days = s.activity || [];
  const maxMin = Math.max(5, ...days.map((d) => d.active_ms / 60000));
  const W = 30 * 22, H = 150, base = H - 24;
  const bars = days.map((d, i) => {
    const min = d.active_ms / 60000;
    const h = Math.max(min > 0 ? 3 : 0, (min / maxMin) * (base - 12));
    const x = i * 22 + 3;
    const date = new Date(d.date + "T12:00:00");
    const label = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    const tip = `${label}: ${min ? formatDuration(d.active_ms) : "no reading"}${d.words ? ` · ${formatNumber(d.words)} words` : ""}${d.wpm ? ` · ${d.wpm} WPM` : ""}`;
    const showLabel = i % 5 === 4 || i === days.length - 1;
    return `<g><title>${esc(tip)}</title>
      <rect x="${x}" y="${base - h}" width="16" height="${h}" rx="4" class="bar ${d.qualified ? "bar-on" : ""}"/>
      ${showLabel ? `<text x="${i === days.length - 1 ? x + 16 : x + 8}" y="${H - 6}" text-anchor="${i === days.length - 1 ? "end" : "middle"}" class="axis">${esc(label)}</text>` : ""}
    </g>`;
  }).join("");
  return `<section class="panel">
    <div class="panel-head"><h3>Reading activity</h3><span class="muted small">last 30 days · minutes per day · highlighted days count for the streak</span></div>
    <div class="chart-wrap"><svg class="activity" viewBox="0 0 ${W} ${H}" role="img" aria-label="Reading minutes per day for the last 30 days">
      <line x1="0" x2="${W}" y1="${base}" y2="${base}" class="baseline"/>${bars}
    </svg></div>
  </section>`;
}

export function booksTable(s) {
  if (!s.books.length) return `<section class="panel"><div class="panel-head"><h3>Books</h3></div>${emptyView("No books started yet")}</section>`;
  const rows = s.books.map((b) => {
    const pct = b.status === "completed" ? 1 : b.page_count ? b.pages_read_current_pass / b.page_count : 0;
    const state = b.status === "completed" ? `<span class="pill pill-ok">${ICON.check(13)} Finished${b.times_completed > 1 ? ` ×${b.times_completed}` : ""}</span>`
      : `<span class="pill">${progressRing(pct, 20)} ${Math.round(pct * 100)}%${b.times_completed ? ` · read ${b.times_completed}×` : ""}</span>`;
    return `<tr>
      <td><div class="book-cell">${cover(b, "cover-xs")}<span>${esc(b.title)}</span></div></td>
      <td>${state}</td>
      <td class="num">${b.avg_wpm ?? "—"}</td>
      <td class="num">${formatNumber(b.words)}</td>
      <td class="num">${formatDuration(b.active_ms)}</td>
      <td class="num">${b.best_quiz ? `${b.best_quiz.correct}/${b.best_quiz.total}` : "—"}</td>
      <td class="muted nowrap">${formatDate(b.last_read_at)}</td>
    </tr>`;
  }).join("");
  return `<section class="panel"><div class="panel-head"><h3>Books</h3></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Book</th><th>Progress</th><th class="num">WPM</th><th class="num">Words</th><th class="num">Time</th><th class="num">Best quiz</th><th>Last read</th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
}

export function sessionsTable(s) {
  if (!s.sessions.length) return `<section class="panel"><div class="panel-head"><h3>Reading history</h3></div>${emptyView("No reading sessions yet")}</section>`;
  const rows = s.sessions.map((x) => `<tr>
      <td class="nowrap">${formatDateTime(x.started_at)}</td>
      <td>${esc(x.book_title)}</td>
      <td class="num">${x.pages}</td>
      <td class="num">${formatNumber(x.words)}</td>
      <td class="num">${formatDuration(x.active_ms)}</td>
      <td class="num">${x.wpm ?? "—"}</td>
    </tr>`).join("");
  return `<section class="panel"><div class="panel-head"><h3>Reading history</h3><span class="muted small">latest ${s.sessions.length} sessions</span></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>When</th><th>Book</th><th class="num">Pages</th><th class="num">Words</th><th class="num">Time</th><th class="num">WPM</th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
}

export function quizTable(s, { reviewAction = "review-attempt" } = {}) {
  if (!s.quiz_attempts.length) return `<section class="panel"><div class="panel-head"><h3>Quizzes</h3></div>${emptyView("No quiz answers yet")}</section>`;
  const rows = s.quiz_attempts.map((a) => {
    const pct = a.total ? Math.round((a.correct / a.total) * 100) : 0;
    return `<tr>
      <td class="nowrap">${formatDateTime(a.started_at)}</td>
      <td>${esc(a.book_title)}</td>
      <td>${a.kind === "retake" ? "Retake" : "While reading"}</td>
      <td class="num"><b>${a.correct}/${a.total}</b> <span class="muted">(${pct}%)</span></td>
      <td>${a.completed_at ? "Done" : `<span class="muted">${a.answered}/${a.total} answered</span>`}</td>
      <td><button class="link-btn" data-action="${reviewAction}" data-id="${a.id}">Review</button></td>
    </tr>`;
  }).join("");
  return `<section class="panel"><div class="panel-head"><h3>Quizzes</h3></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>When</th><th>Book</th><th>Type</th><th class="num">Score</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
}

export function statsDashboard(s, opts) {
  return `${statsTiles(s)}
    <div class="stats-grid">
      ${activityChart(s)}
      ${booksTable(s)}
      ${quizTable(s, opts)}
      ${sessionsTable(s)}
    </div>
    <p class="muted small method-note">Speed counts only pages read at a natural pace: very fast clicks and long breaks are left out, and time stops while the reader is paused or in the background.</p>`;
}

/* Modal content for a quiz attempt review. */
export function attemptReview(answers) {
  if (!answers.length) return emptyView("No answers in this attempt");
  return `<ol class="review-list">${answers.map((a) => `
    <li class="${a.is_correct ? "ok" : "bad"}">
      <p class="review-q">${esc(a.question_prompt)}</p>
      <p>${a.is_correct ? ICON.check(16) : ICON.close(16)} Answer given: <b>${esc(a.selected_text)}</b></p>
      ${a.is_correct ? "" : `<p class="muted">Correct answer: <b>${esc(a.correct_text)}</b></p>`}
    </li>`).join("")}</ol>`;
}
