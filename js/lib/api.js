/* ==========================================================================
   Data layer — the only module that talks to Supabase.
   Every function throws an Error with a user-friendly message on failure.
   ========================================================================== */
import { supabase } from "./supabase.js";
import { buildOutline, quizzesInOrder, attachQuestions } from "./structure.js";

const COVERS_BUCKET = "covers";

function friendly(error) {
  if (!error) return new Error("Unknown error");
  const raw = error.message || String(error);
  const map = [
    [/Invalid login credentials/i, "Wrong email or password."],
    [/Email not confirmed/i, "Please confirm your email first — check your inbox."],
    [/User already registered/i, "There is already an account with this email."],
    [/EMAIL_NOT_AUTHORIZED|Database error saving new user/i, "This email hasn't been authorized yet. Ask your teacher to add it, then try again."],
    [/Password should be at least|weak.?password/i, "That password is too weak. Use at least 8 characters."],
    [/rate limit/i, "Too many attempts. Please wait a minute and try again."],
    [/Failed to fetch|NetworkError|Load failed/i, "No connection. Check your internet and try again."],
    [/JWT expired/i, "Your session expired. Please sign in again."],
    [/row-level security|permission denied|42501/i, "You don't have permission to do that."],
    [/duplicate key/i, "That item already exists."],
  ];
  for (const [re, msg] of map) if (re.test(raw)) return Object.assign(new Error(msg), { cause: error });
  return Object.assign(new Error(raw), { cause: error });
}
const unwrap = ({ data, error }) => {
  if (error) throw friendly(error);
  return data;
};
const rpc = async (fn, args) => unwrap(await supabase.rpc(fn, args));

/* ---------------------------------------------------------------- Auth --- */
export const auth = {
  async session() {
    return unwrap(await supabase.auth.getSession()).session;
  },
  onChange(cb) {
    return supabase.auth.onAuthStateChange((event, session) => cb(event, session));
  },
  async signUp({ fullName, email, password, toAdmin = false }) {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const data = unwrap(
      await supabase.auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName, timezone }, emailRedirectTo: location.origin + location.pathname.replace(/[^/]*$/, toAdmin ? "admin.html" : "") },
      })
    );
    return { needsConfirmation: !data.session };
  },
  async signIn({ email, password }) {
    return unwrap(await supabase.auth.signInWithPassword({ email, password }));
  },
  async signOut() {
    unwrap(await supabase.auth.signOut());
  },
  async sendReset(email) {
    unwrap(await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname + "#/reset" }));
  },
  async updatePassword(password) {
    unwrap(await supabase.auth.updateUser({ password }));
  },
};

/* ------------------------------------------------------------- Profile --- */
export async function getMyProfile(userId) {
  return unwrap(await supabase.from("profiles").select("*").eq("id", userId).single());
}
export async function updateMyProfile(userId, fields) {
  const allowed = {};
  for (const k of ["full_name", "timezone", "default_language"]) if (fields[k] !== undefined) allowed[k] = fields[k];
  return unwrap(await supabase.from("profiles").update(allowed).eq("id", userId).select().single());
}

/* -------------------------------------------------------------- Covers --- */
export function coverUrl(path) {
  if (!path || !supabase) return null;
  return supabase.storage.from(COVERS_BUCKET).getPublicUrl(path).data.publicUrl;
}

/* ------------------------------------------------------------- Library --- */
const BOOK_LIST_FIELDS = "id,title,author,description,language,age_min,age_max,cover_path,cover_color,status,word_count,page_count,published_at,updated_at";

export async function listLibrary() {
  const [books, progress, quizzes] = await Promise.all([
    supabase.from("books").select(BOOK_LIST_FIELDS).eq("status", "published").order("published_at", { ascending: false }).then(unwrap),
    rpc("my_library_progress"),
    supabase.from("quizzes").select("book_id").eq("status", "published").then(unwrap),
  ]);
  const byBook = Object.fromEntries((progress || []).map((p) => [p.book_id, p]));
  const withQuiz = new Set(quizzes.map((q) => q.book_id));
  return books.map((b) => ({ ...b, progress: byBook[b.id] || null, hasQuiz: withQuiz.has(b.id) }));
}

const QUIZ_FIELDS = "id,title,status,place,chapter_id,page_id,position";
const withOptions = (q) => ({ ...q, options: (q.quiz_options || []).sort((a, b) => a.position - b.position) });

/* Quizzes of a book with their questions (no answer keys), in reading order. */
async function quizzesFor(bookId, chapters, pages, { all = false } = {}) {
  let query = supabase.from("quizzes").select(QUIZ_FIELDS).eq("book_id", bookId);
  if (!all) query = query.eq("status", "published");
  const quizzes = unwrap(await query);
  const questions = quizzes.length
    ? unwrap(await supabase.from("quiz_questions").select("id,quiz_id,position,prompt,quiz_options(id,position,text)")
        .in("quiz_id", quizzes.map((z) => z.id))).map(withOptions)
    : [];
  attachQuestions(quizzes, questions);
  return quizzesInOrder(buildOutline({ chapters, pages, quizzes })).filter((z) => z.questions.length);
}

/* Everything the reader needs for one book. In preview mode (admins) hidden
   quizzes and the answer keys are loaded too so questions can be checked locally. */
export async function loadBookForReading(bookId, { preview = false, userId } = {}) {
  const book = unwrap(await supabase.from("books").select(BOOK_LIST_FIELDS).eq("id", bookId).maybeSingle());
  if (!book) throw new Error("This book is not available.");
  if (!preview && book.status !== "published") throw new Error("This book is not available.");

  const [chapters, pages] = await Promise.all([
    supabase.from("chapters").select("id,title,position").eq("book_id", bookId).order("position").then(unwrap),
    supabase.from("pages").select("id,chapter_id,position,content,word_count").eq("book_id", bookId).order("position").then(unwrap),
  ]);
  const quizzes = await quizzesFor(bookId, chapters, pages, { all: preview });
  const questions = quizzes.flatMap((z) => z.questions);
  if (preview && questions.length) {
    const keys = unwrap(await supabase.from("quiz_answer_keys").select("question_id,option_id").in("question_id", questions.map((q) => q.id)));
    const k = Object.fromEntries(keys.map((x) => [x.question_id, x.option_id]));
    questions.forEach((q) => (q.correct_option_id = k[q.id] || null));
  }

  let progress = null, reads = [], attempt = null, answers = [];
  if (!preview) {
    progress = unwrap(await supabase.from("book_progress").select("*").eq("book_id", bookId).eq("student_id", userId).maybeSingle());
    const pass = progress?.pass_no || 1;
    [reads, attempt] = await Promise.all([
      supabase.from("page_reads").select("page_id,words,active_ms,measured_words,measured_ms,is_valid")
        .eq("student_id", userId).eq("book_id", bookId).eq("pass_no", pass).then(unwrap),
      supabase.from("quiz_attempts").select("*").eq("student_id", userId).eq("book_id", bookId)
        .eq("kind", "reading").eq("pass_no", pass).maybeSingle().then(unwrap),
    ]);
    if (attempt) answers = await getAttemptAnswers(attempt.id);
  }
  return { book, chapters, pages, quizzes, questions, progress, reads, attempt, answers };
}

export async function getAttemptAnswers(attemptId) {
  return unwrap(
    await supabase.from("quiz_answers")
      .select("question_id,selected_option_id,correct_option_id,is_correct,question_prompt,selected_text,correct_text,answered_at")
      .eq("attempt_id", attemptId).order("answered_at")
  );
}

/* Questions for a standalone quiz retake (no answer keys): every visible
   question of the book, in reading order. */
export async function loadQuiz(bookId) {
  const book = unwrap(await supabase.from("books").select(BOOK_LIST_FIELDS).eq("id", bookId).maybeSingle());
  if (!book) throw new Error("This book is not available.");
  const [chapters, pages] = await Promise.all([
    supabase.from("chapters").select("id,position").eq("book_id", bookId).then(unwrap),
    supabase.from("pages").select("id,chapter_id,position").eq("book_id", bookId).then(unwrap),
  ]);
  const quizzes = await quizzesFor(bookId, chapters, pages);
  if (!quizzes.length) throw new Error("This book has no quiz yet.");
  return { book, quizzes, questions: quizzes.flatMap((z) => z.questions) };
}

/* -------------------------------------------------- Reading / quizzes --- */
export const recordPageRead = (p) =>
  rpc("record_page_read", {
    p_session_id: p.sessionId,
    p_page_id: p.pageId,
    p_active_ms: p.active_ms,
    p_measured_words: p.measured_words,
    p_measured_ms: p.measured_ms,
  });
export const completeBook = (bookId) => rpc("complete_book", { p_book_id: bookId });
export const startNewPass = (bookId) => rpc("start_new_pass", { p_book_id: bookId });
export const startQuizAttempt = (bookId, kind = "reading") => rpc("start_quiz_attempt", { p_book_id: bookId, p_kind: kind });
export const submitQuizAnswer = (attemptId, questionId, optionId) =>
  rpc("submit_quiz_answer", { p_attempt_id: attemptId, p_question_id: questionId, p_option_id: optionId });
export const finishQuizAttempt = (attemptId) => rpc("finish_quiz_attempt", { p_attempt_id: attemptId });

/* --------------------------------------------------------------- Stats --- */
export const getStats = (studentId = null) => rpc("get_student_stats", { p_student_id: studentId });

/* --------------------------------------------------------------- Admin --- */
export const admin = {
  overview: () => rpc("admin_overview"),
  students: () => rpc("admin_list_students"),

  /* Invite-only accounts: emails the teacher authorized (migration 0005). */
  invites: async () => unwrap(await supabase.from("student_invites").select("*").order("created_at", { ascending: false })),
  authorizeEmails: (emails, fullName = "", language = "en", role = "student") =>
    rpc("admin_authorize_emails", { p_emails: emails, p_full_name: fullName, p_language: language, p_role: role }),
  userLanguage: async (userId) =>
    unwrap(await supabase.from("profiles").select("default_language").eq("id", userId).maybeSingle())?.default_language || "en",
  setLanguage: (userId, language) => rpc("admin_set_language", { p_user_id: userId, p_language: language }),
  removeInvite: async (email) => unwrap(await supabase.from("student_invites").delete().eq("email", email)),

  async books() {
    const [books, quizzes] = await Promise.all([
      supabase.from("books").select(BOOK_LIST_FIELDS).order("updated_at", { ascending: false }).then(unwrap),
      supabase.from("quizzes").select("book_id,status,quiz_questions(count)").then(unwrap),
    ]);
    const q = {};
    quizzes.forEach((x) => {
      const t = (q[x.book_id] ||= { quizzes: 0, visible: 0, count: 0 });
      t.quizzes++;
      if (x.status === "published") t.visible++;
      t.count += x.quiz_questions?.[0]?.count ?? 0;
    });
    return books.map((b) => ({ ...b, quiz: q[b.id] || null }));
  },

  /* A book with its whole structure; questions carry options and the answer key. */
  async book(bookId) {
    const book = unwrap(await supabase.from("books").select("*").eq("id", bookId).maybeSingle());
    if (!book) throw new Error("Book not found.");
    const [chapters, pages, quizzes] = await Promise.all([
      supabase.from("chapters").select("*").eq("book_id", bookId).order("position").then(unwrap),
      supabase.from("pages").select("*").eq("book_id", bookId).order("position").then(unwrap),
      supabase.from("quizzes").select("*").eq("book_id", bookId).order("position").then(unwrap),
    ]);
    let questions = [];
    if (quizzes.length) {
      questions = unwrap(
        await supabase.from("quiz_questions")
          .select("id,quiz_id,position,prompt,quiz_options(id,position,text),quiz_answer_keys(option_id)")
          .in("quiz_id", quizzes.map((z) => z.id)).order("position")
      ).map((q) => ({
        ...withOptions(q),
        correct_option_id: (Array.isArray(q.quiz_answer_keys) ? q.quiz_answer_keys[0] : q.quiz_answer_keys)?.option_id || null,
      }));
    }
    attachQuestions(quizzes, questions);
    return { book, chapters, pages, quizzes, questions };
  },

  async saveBook(id, fields) {
    if (id) return unwrap(await supabase.from("books").update(fields).eq("id", id).select().single());
    return unwrap(await supabase.from("books").insert(fields).select().single());
  },
  async deleteBook(book) {
    unwrap(await supabase.from("books").delete().eq("id", book.id));
    if (book.cover_path) await supabase.storage.from(COVERS_BUCKET).remove([book.cover_path]);
  },
  async uploadCover(book, file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Use a JPG, PNG or WebP image.");
    if (file.size > 5 * 1024 * 1024) throw new Error("The image must be smaller than 5 MB.");
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[file.type];
    const path = `${book.id}/${crypto.randomUUID()}.${ext}`;
    unwrap(await supabase.storage.from(COVERS_BUCKET).upload(path, file, { contentType: file.type, cacheControl: "31536000" }));
    const updated = await admin.saveBook(book.id, { cover_path: path });
    if (book.cover_path) await supabase.storage.from(COVERS_BUCKET).remove([book.cover_path]);
    return updated;
  },
  async removeCover(book) {
    const updated = await admin.saveBook(book.id, { cover_path: null });
    if (book.cover_path) await supabase.storage.from(COVERS_BUCKET).remove([book.cover_path]);
    return updated;
  },

  /* Structure (migration 0012) */
  saveChapter: (bookId, chapterId, title, content = null) =>
    rpc("admin_save_chapter", { p_book_id: bookId, p_chapter_id: chapterId, p_title: title, p_content: content }),
  deleteChapter: async (id) => unwrap(await supabase.from("chapters").delete().eq("id", id)),
  addPage: (chapterId, content) => rpc("admin_add_page", { p_chapter_id: chapterId, p_content: content }),
  updatePage: async (id, content) => unwrap(await supabase.from("pages").update({ content }).eq("id", id).select().single()),
  splitPage: (id, first, second) => rpc("admin_split_page", { p_page_id: id, p_first: first, p_second: second }),
  mergePage: (id) => rpc("admin_merge_page", { p_page_id: id }),
  deletePage: (id) => rpc("admin_delete_page", { p_page_id: id }),
  saveStructure: (bookId, layout) => rpc("admin_save_structure", { p_book_id: bookId, p_layout: layout }),
  saveQuiz: (bookId, quizId, data) => rpc("admin_save_quiz", { p_book_id: bookId, p_quiz_id: quizId, p_data: data }),
  deleteQuiz: async (id) => unwrap(await supabase.from("quizzes").delete().eq("id", id)),
  importBook: (bookId, data) => rpc("admin_import", { p_book_id: bookId, p_data: data }),
};
