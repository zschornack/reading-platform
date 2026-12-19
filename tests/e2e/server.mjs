// Local stand-in for the Supabase APIs the app uses, for end-to-end tests only.
//   /rest/v1/*    → SQL against the local Postgres, executed AS the caller's role
//                   (anon/authenticated) with request.jwt.claims set, so RLS applies.
//   /auth/v1/*    → minimal email/password auth issuing HS256 JWTs.
//   /storage/v1/* → in-memory object store.
// Also serves the app's static files on :8080.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const SECRET = "e2e-secret";
const DB = process.env.DB || "rp_e2e";  // test database only
const pool = new pg.Pool({ host: "localhost", user: "postgres", password: "test", database: DB, max: 5 });
const APP_DIR = process.argv[2];
const log = (...a) => process.env.VERBOSE && console.log(...a);

/* ---------------- JWT ---------------- */
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(payload) {
  const h = b64({ alg: "HS256", typ: "JWT" }), p = b64(payload);
  const s = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
function verify(token) {
  if (!token) return null;
  const [h, p, s] = token.split(".");
  if (!s) return null;
  const exp = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
  if (exp !== s) return null;
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  if (claims.exp && claims.exp < Date.now() / 1000) return null;
  return claims;
}
const ANON = sign({ role: "anon", iss: "e2e" });

/* ---------------- helpers ---------------- */
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...cors, ...headers });
  res.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
};
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  "access-control-expose-headers": "content-range",
};
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
const qi = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw Object.assign(new Error(`bad identifier ${s}`), { status: 400 }); return `"${s}"`; };

async function asCaller(claims, fn) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${claims?.role === "authenticated" ? "authenticated" : "anon"}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims || { role: "anon" })]);
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/* ---------------- schema introspection (FKs, functions) ---------------- */
let FKS = [], FUNCS = {};
async function introspect() {
  FKS = (await pool.query(`
    select c.conrelid::regclass::text as child, a.attname as child_col,
           c.confrelid::regclass::text as parent, af.attname as parent_col,
           exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indisunique
                   and i.indkey::int2[] = array[c.conkey[1]]::int2[]) as child_unique
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      join pg_attribute af on af.attrelid = c.confrelid and af.attnum = c.confkey[1]
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace`)).rows
    .map((r) => ({ ...r, child: r.child.replace(/^public\./, ""), parent: r.parent.replace(/^public\./, "") }));
  for (const r of (await pool.query(`
    select p.proname, p.proretset, p.prorettype::regtype::text as rettype,
           coalesce(p.proargnames, '{}') as argnames,
           array(select format_type(t, null) from unnest(p.proargtypes) t) as argtypes
      from pg_proc p where p.pronamespace = 'public'::regnamespace`)).rows) FUNCS[r.proname] = r;
}

/* ---------------- PostgREST-ish query building ---------------- */
function parseSelect(s) {
  const out = [];
  let i = 0;
  const read = () => {
    let name = "";
    while (i < s.length && !",()".includes(s[i])) name += s[i++];
    name = name.trim();
    if (s[i] === "(") {
      i++;
      const kids = [];
      while (s[i] !== ")") { kids.push(read()); if (s[i] === ",") i++; }
      i++;
      return { rel: name, cols: kids };
    }
    return { col: name };
  };
  while (i < s.length) { out.push(read()); if (s[i] === ",") i++; }
  return out;
}

function selectSql(table, items, alias) {
  const parts = [];
  for (const it of items) {
    if (it.col) {
      if (it.col === "*") parts.push(`${alias}.*`);
      else if (it.col === "count") parts.push(`count(*) as count`);
      else parts.push(`${alias}.${qi(it.col)}`);
      continue;
    }
    const rel = it.rel;
    const childFk = FKS.find((f) => f.child === rel && f.parent === table);
    const parentFk = FKS.find((f) => f.child === table && f.parent === rel);
    const sub = `${alias}_${rel}`;
    if (it.cols.length === 1 && it.cols[0].col === "count" && childFk) {
      parts.push(`(select json_build_array(json_build_object('count', count(*))) from public.${qi(rel)} ${sub} where ${sub}.${qi(childFk.child_col)} = ${alias}.${qi(childFk.parent_col)}) as ${qi(rel)}`);
    } else if (childFk && !childFk.child_unique) {
      parts.push(`(select coalesce(json_agg(x), '[]'::json) from (select ${selectSql(rel, it.cols, sub)} from public.${qi(rel)} ${sub} where ${sub}.${qi(childFk.child_col)} = ${alias}.${qi(childFk.parent_col)}) x) as ${qi(rel)}`);
    } else if (childFk) {
      parts.push(`(select row_to_json(x) from (select ${selectSql(rel, it.cols, sub)} from public.${qi(rel)} ${sub} where ${sub}.${qi(childFk.child_col)} = ${alias}.${qi(childFk.parent_col)} limit 1) x) as ${qi(rel)}`);
    } else if (parentFk) {
      parts.push(`(select row_to_json(x) from (select ${selectSql(rel, it.cols, sub)} from public.${qi(rel)} ${sub} where ${sub}.${qi(parentFk.parent_col)} = ${alias}.${qi(parentFk.child_col)}) x) as ${qi(rel)}`);
    } else throw Object.assign(new Error(`no relationship ${table} -> ${rel}`), { status: 400 });
  }
  return parts.join(", ");
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
function whereSql(params, alias, values) {
  const conds = [];
  for (const [k, v] of params) {
    if (RESERVED.has(k)) continue;
    const m = v.match(/^(not\.)?(eq|neq|gt|gte|lt|lte|in|is|like|ilike)\.(.*)$/s);
    if (!m) throw Object.assign(new Error(`bad filter ${k}=${v}`), { status: 400 });
    const [, not, op, raw] = m;
    const col = alias ? `${alias}.${qi(k)}` : qi(k);
    let c;
    if (op === "in") {
      values.push(raw.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")));
      c = `${col} = any($${values.length})`;
    } else if (op === "is") c = `${col} is ${raw === "null" ? "null" : raw === "true" ? "true" : "false"}`;
    else {
      values.push(raw);
      c = `${col} ${{ eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" }[op]} $${values.length}`;
    }
    conds.push(not ? `not (${c})` : c);
  }
  return conds.length ? ` where ${conds.join(" and ")}` : "";
}
function orderSql(order, alias) {
  if (!order) return "";
  return " order by " + order.split(",").map((o) => {
    const [c, ...mods] = o.split(".");
    return `${alias}.${qi(c)} ${mods.includes("desc") ? "desc" : "asc"}${mods.includes("nullslast") ? " nulls last" : mods.includes("nullsfirst") ? " nulls first" : ""}`;
  }).join(", ");
}

async function handleRest(req, res, url, claims) {
  const params = [...url.searchParams.entries()];
  const wantsObject = (req.headers.accept || "").includes("vnd.pgrst.object");
  const prefer = req.headers.prefer || "";
  const body = ["POST", "PATCH", "PUT"].includes(req.method) ? JSON.parse((await readBody(req)).toString() || "null") : null;
  const segs = url.pathname.replace(/^\/rest\/v1\//, "").split("/");

  if (segs[0] === "rpc") {
    const fn = FUNCS[segs[1]];
    if (!fn) return send(res, 404, { code: "PGRST202", message: `function ${segs[1]} not found` });
    const values = [], args = [];
    for (const [k, v] of Object.entries(body || {})) {
      const idx = fn.argnames.indexOf(k);
      values.push(v);
      args.push(`${qi(k)} => $${values.length}::${fn.argtypes[idx]}`);
    }
    const sql = fn.proretset ? `select coalesce(json_agg(t), '[]') as r from public.${qi(segs[1])}(${args.join(", ")}) t`
      : `select public.${qi(segs[1])}(${args.join(", ")}) as r`;
    const r = await asCaller(claims, (c) => c.query(sql, values));
    let out = r.rows[0].r;
    if (fn.rettype === "void") out = null;
    return send(res, 200, JSON.stringify(out === undefined ? null : out));
  }

  const table = segs[0];
  const sel = url.searchParams.get("select") || "*";
  const values = [];
  let sql;
  if (req.method === "GET") {
    const limit = url.searchParams.get("limit");
    sql = `select coalesce(json_agg(q), '[]') as r from (select ${selectSql(table, parseSelect(sel), "t")} from public.${qi(table)} t${whereSql(params, "t", values)}${orderSql(url.searchParams.get("order"), "t")}${limit ? ` limit ${Number(limit)}` : ""}) q`;
  } else if (req.method === "POST") {
    const rows = Array.isArray(body) ? body : [body];
    const cols = [...new Set(rows.flatMap(Object.keys))];
    const tuples = rows.map((r) => `(${cols.map((c) => { values.push(r[c] === undefined ? null : typeof r[c] === "object" && r[c] !== null ? JSON.stringify(r[c]) : r[c]); return `$${values.length}`; }).join(", ")})`);
    sql = `with t as (insert into public.${qi(table)} (${cols.map(qi).join(", ")}) values ${tuples.join(", ")} returning *) select coalesce(json_agg(q), '[]') as r from (select ${selectSql(table, parseSelect(sel), "t")} from t) q`;
  } else if (req.method === "PATCH") {
    const sets = Object.entries(body).map(([k, v]) => { values.push(v); return `${qi(k)} = $${values.length}`; });
    const where = whereSql(params, null, values);
    sql = `with t as (update public.${qi(table)} set ${sets.join(", ")}${where} returning *) select coalesce(json_agg(q), '[]') as r from (select ${selectSql(table, parseSelect(sel), "t")} from t) q`;
  } else if (req.method === "DELETE") {
    const where = whereSql(params, null, values);
    sql = `with t as (delete from public.${qi(table)}${where} returning *) select coalesce(json_agg(q), '[]') as r from (select ${selectSql(table, parseSelect(sel), "t")} from t) q`;
  } else return send(res, 405, { message: "method" });

  log(req.method, table, sql, values);
  const r = await asCaller(claims, (c) => c.query(sql, values));
  const rows = r.rows[0].r;
  if (req.method !== "GET" && !prefer.includes("return=representation")) return send(res, 204);
  if (wantsObject) {
    if (rows.length !== 1) return send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows` });
    return send(res, 200, rows[0]);
  }
  return send(res, 200, rows);
}

function pgErrorToHttp(e) {
  const code = e.code || "";
  const status = e.status || (code === "42501" ? 403 : code === "28000" ? 401 : code.startsWith("23") ? 409 : 400);
  return [status, { code, message: e.message, details: e.detail || null, hint: e.hint || null }];
}

/* ---------------- Auth ---------------- */
const passwords = new Map(); // email -> password (test only)
async function userRow(id) {
  const r = await pool.query("select id, email, raw_user_meta_data, created_at from auth.users where id = $1", [id]);
  const u = r.rows[0];
  return u && { id: u.id, aud: "authenticated", role: "authenticated", email: u.email, user_metadata: u.raw_user_meta_data, app_metadata: { provider: "email" }, created_at: u.created_at, email_confirmed_at: u.created_at };
}
async function session(id) {
  const user = await userRow(id);
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: sign({ sub: id, role: "authenticated", aud: "authenticated", email: user.email, exp }), token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: sign({ sub: id, typ: "refresh" }), user };
}
async function handleAuth(req, res, url) {
  const p = url.pathname.replace(/^\/auth\/v1/, "");
  const body = req.method === "GET" ? {} : JSON.parse((await readBody(req)).toString() || "{}");
  const bearer = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
  if (p === "/signup") {
    const exists = await pool.query("select 1 from auth.users where email = $1", [body.email]);
    if (exists.rowCount) return send(res, 422, { code: 422, error_code: "user_already_exists", msg: "User already registered" });
    if ((body.password || "").length < 6) return send(res, 422, { code: 422, error_code: "weak_password", msg: "Password should be at least 6 characters." });
    let r;
    try {
      r = await pool.query("insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id", [body.email, body.data || {}]);
    } catch (e) {  // what GoTrue returns when a database trigger refuses the user
      return send(res, 500, { code: 500, error_code: "unexpected_failure", msg: "Database error saving new user" });
    }
    passwords.set(body.email, body.password);
    return send(res, 200, await session(r.rows[0].id));
  }
  if (p === "/token") {
    const grant = url.searchParams.get("grant_type");
    if (grant === "password") {
      const r = await pool.query("select id from auth.users where email = $1", [body.email]);
      if (!r.rowCount || passwords.get(body.email) !== body.password) return send(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
      return send(res, 200, await session(r.rows[0].id));
    }
    if (grant === "refresh_token") {
      const c = verify(body.refresh_token);
      if (!c) return send(res, 400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      return send(res, 200, await session(c.sub));
    }
  }
  if (p === "/user") {
    if (!bearer?.sub) return send(res, 401, { code: 401, msg: "invalid JWT" });
    if (req.method === "PUT" && body.password) { const u = await userRow(bearer.sub); passwords.set(u.email, body.password); }
    return send(res, 200, await userRow(bearer.sub));
  }
  if (p === "/logout") return send(res, 204);
  if (p === "/recover") return send(res, 200, {});
  return send(res, 404, { msg: `auth endpoint ${p} not implemented` });
}

/* ---------------- Storage ---------------- */
const objects = new Map();
async function handleStorage(req, res, url) {
  const p = url.pathname.replace(/^\/storage\/v1/, "");
  let m;
  if ((m = p.match(/^\/object\/public\/([^/]+)\/(.+)$/))) {
    const o = objects.get(`${m[1]}/${m[2]}`);
    if (!o) return send(res, 404, { message: "not found" });
    res.writeHead(200, { "content-type": o.type, ...cors });
    return res.end(o.data);
  }
  if (req.method === "POST" && (m = p.match(/^\/object\/([^/]+)\/(.+)$/))) {
    let data = await readBody(req), type = req.headers["content-type"] || "";
    const bm = type.match(/boundary=(.+)$/);
    if (bm) {  // multipart upload (supabase-js sends Files as form data): keep the file part
      const parts = data.toString("latin1").split("--" + bm[1]);
      const filePart = parts.find((x) => /filename=|Content-Type: image/i.test(x)) || parts[1];
      const [head, ...rest] = filePart.split("\r\n\r\n");
      type = (head.match(/Content-Type: (\S+)/i) || [])[1] || "application/octet-stream";
      data = Buffer.from(rest.join("\r\n\r\n").replace(/\r\n$/, ""), "latin1");
    }
    log("stored", m[2], type, data.length);
    objects.set(`${m[1]}/${m[2]}`, { data, type });
    return send(res, 200, { Key: `${m[1]}/${m[2]}`, Id: crypto.randomUUID() });
  }
  if (req.method === "DELETE" && (m = p.match(/^\/object\/([^/]+)$/))) {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    (body.prefixes || []).forEach((k) => objects.delete(`${m[1]}/${k}`));
    return send(res, 200, []);
  }
  return send(res, 404, { message: `storage ${req.method} ${p}` });
}

/* ---------------- servers ---------------- */
await introspect();
http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204);
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname.startsWith("/auth/v1")) return await handleAuth(req, res, url);
    if (url.pathname.startsWith("/storage/v1")) return await handleStorage(req, res, url);
    if (url.pathname.startsWith("/rest/v1")) {
      const claims = verify((req.headers.authorization || "").replace(/^Bearer /, "")) || { role: "anon" };
      return await handleRest(req, res, url, claims);
    }
    send(res, 404, { message: "not found" });
  } catch (e) {
    const [status, body] = pgErrorToHttp(e);
    log("ERR", req.method, req.url, e.message);
    send(res, status, body);
  }
}).listen(54321, () => console.log("api on :54321"));

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let f = path.join(APP_DIR, decodeURIComponent(url.pathname));
  if (f.endsWith("/")) f += "index.html";
  if (!f.startsWith(APP_DIR) || !fs.existsSync(f)) { res.writeHead(404); return res.end("nf"); }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(f).pipe(res);
}).listen(8080, () => console.log("app on :8080"));
export { ANON };
