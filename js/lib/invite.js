/* ==========================================================================
   Invitations: the sign-up link, the message the teacher sends, and the texts
   of the welcome (sign-up) screen, in English or Portuguese.
   The role in the link only changes the wording: the account's real role
   comes from the invite stored in the database.
   ========================================================================== */
export const APP_NAME = "Reading Platform";

const baseUrl = () => location.origin + location.pathname.replace(/[^/]*$/, "");

export function signupLink({ email, full_name = "", language = "en", role = "student" }) {
  const q = new URLSearchParams({ email });
  const name = (full_name || "").trim();
  if (name) q.set("name", name);
  if (language === "pt") q.set("lang", "pt");
  if (role === "admin") q.set("as", "teacher");
  return `${baseUrl()}#/signup?${q.toString().replace(/\+/g, "%20")}`;
}
export const adminUrl = () => `${baseUrl()}admin.html`;
export const firstName = (name) => (name || "").trim().split(/\s+/)[0] || "";

/* The message the teacher copies or sends by WhatsApp / email. */
export function inviteMessage(invite) {
  const pt = invite.language === "pt";
  const teacher = invite.role === "admin";
  const name = firstName(invite.full_name);
  const link = signupLink(invite);
  if (pt) {
    const hello = name ? `Olá, ${name}!` : "Olá!";
    const intro = teacher
      ? `Você recebeu acesso de professor ao ${APP_NAME}. Lá você cadastra livros, cria quizzes e acompanha o progresso dos alunos.`
      : `Você recebeu um convite para o ${APP_NAME}, a plataforma onde você vai ler e acompanhar sua evolução.`;
    const end = teacher ? `Depois de entrar, o painel do professor fica em:\n${adminUrl()}` : "Depois é só entrar e começar a ler. Boa leitura!";
    return {
      subject: teacher ? `Seu acesso de professor ao ${APP_NAME}` : `Seu convite para o ${APP_NAME}`,
      body: `${hello}\n\n${intro}\n\nPara o primeiro acesso, crie sua senha:\n1. Abra este link: ${link}\n2. Use o email ${invite.email} e escolha uma senha\n3. Se chegar um email de confirmação, clique no link dele\n\n${end}`,
    };
  }
  const hello = name ? `Hi ${name}!` : "Hi!";
  const intro = teacher
    ? `You now have teacher access to ${APP_NAME}. There you can add books, create quizzes and follow your students' progress.`
    : `You've been invited to ${APP_NAME}, where you'll read and track your progress.`;
  const end = teacher ? `Once you're in, the teacher dashboard is at:\n${adminUrl()}` : "Then sign in and start reading. Enjoy!";
  return {
    subject: teacher ? `Your teacher access to ${APP_NAME}` : `Your invitation to ${APP_NAME}`,
    body: `${hello}\n\n${intro}\n\nBefore your first sign-in, create your password:\n1. Open this link: ${link}\n2. Use the email ${invite.email} and choose a password\n3. If you get a confirmation email, click the link in it\n\n${end}`,
  };
}

/* Texts of the sign-up screen opened from an invitation link. */
const T = {
  en: {
    hi: (n) => (n ? `Hi, ${n}!` : "Welcome!"),
    sub: "Create your password to get started.",
    subTeacher: "Your teacher access is ready. Create your password to get started.",
    name: "Your name", email: "Email", password: "Create a password", passwordHint: "At least 8 characters",
    submit: "Create account", wait: "Please wait…", haveAccount: "Already have an account?", signIn: "Sign in",
    checkTitle: "Confirm your email",
    check: (e) => `We sent a link to <b>${e}</b>. Open it to activate your account.`,
    errName: "Tell us your name.", errPassword: "The password must have at least 8 characters.", errEmail: "Enter a valid email address.",
    errNotAuthorized: "This email hasn't been authorized yet. Ask your teacher to add it, then try again.",
  },
  pt: {
    hi: (n) => (n ? `Olá, ${n}!` : "Boas-vindas!"),
    sub: "Crie sua senha para começar.",
    subTeacher: "Seu acesso de professor está pronto. Crie sua senha para começar.",
    name: "Seu nome", email: "Email", password: "Crie uma senha", passwordHint: "Pelo menos 8 caracteres",
    submit: "Criar conta", wait: "Aguarde…", haveAccount: "Já tem uma conta?", signIn: "Entrar",
    checkTitle: "Confirme seu email",
    check: (e) => `Enviamos um link para <b>${e}</b>. Abra o link para ativar sua conta.`,
    errName: "Digite seu nome.", errPassword: "A senha precisa ter pelo menos 8 caracteres.", errEmail: "Digite um email válido.",
    errNotAuthorized: "Este email ainda não foi liberado. Peça ao seu professor para liberar e tente de novo.",
  },
};
export const signupTexts = (lang) => (lang === "pt" ? T.pt : T.en);

/* Reads the invitation parameters from #/signup?email=…&name=…&lang=…&as=teacher */
export function inviteParams() {
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  return {
    email: q.get("email") || "",
    name: (q.get("name") || "").slice(0, 60),
    lang: q.get("lang") === "pt" ? "pt" : "en",
    teacher: q.get("as") === "teacher",
  };
}
