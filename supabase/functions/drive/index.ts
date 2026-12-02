// Nuvanea — Google Drive proxy (Supabase Edge Function).
//
// The app never holds a Google token. It calls this function with its Supabase session, and the
// function talks to Google Drive with a refresh token stored as a Supabase secret. Every request
// is confined to ONE Drive folder (DRIVE_FOLDER_ID) and its sub-folders: anything outside it is
// refused, even though the Google token itself could reach more.
//
// Secrets (Supabase → Edge Functions → Secrets, or `supabase secrets set`):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET  OAuth "Desktop app" client from Google Cloud
//   GOOGLE_REFRESH_TOKEN                    from scripts/google-drive-token.py
//   DRIVE_FOLDER_ID                         the app's Drive folder (from its URL)
//   ALLOWED_EMAILS                          comma-separated accounts that may use Drive (required)
//   ALLOWED_ORIGINS                         optional; default: GitHub Pages + local server
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase.
//
// Deploy: supabase functions deploy drive --no-verify-jwt
// (the function checks the session itself, which also works with the new JWT signing keys).
//
// API (all need "Authorization: Bearer <Supabase access token>"; "root" = DRIVE_FOLDER_ID):
//   GET  ?op=list&folder=<id>                → { files:[{ id, name, mimeType, modifiedTime }] }
//   POST ?op=mkdir&parent=<id>&name=<name>   → { id }
//   GET  ?op=download&id=<id>                → file bytes (Google Sheets exported as .xlsx)
//   PUT  ?op=upload&folder=<id>&name=<name>  body: .xlsx bytes → { id } (creates or replaces)

const API = "https://www.googleapis.com/drive/v3/";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_DEPTH = 8; // how far below the app folder a file may sit
const DEFAULT_ORIGINS = "https://nuvanea.com,https://www.nuvanea.com,https://barrosoj.github.io,http://127.0.0.1:8080,http://localhost:8080";

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function env(name: string, required = true): string {
  const v = (Deno.env.get(name) || "").trim();
  if (!v && required) throw new HttpError(500, "Drive não configurado no servidor (" + name + ")");
  return v;
}

// ---------- CORS ----------
function corsHeaders(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("ALLOWED_ORIGINS") || DEFAULT_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("Origin") || "";
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// ---------- who is calling ----------
async function requireAllowedUser(req: Request): Promise<string> {
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) throw new HttpError(401, "sessão em falta");
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") },
  });
  if (!res.ok) throw new HttpError(401, "sessão inválida ou expirada");
  const user = await res.json();
  const email = String(user?.email || "").toLowerCase();
  const allowed = env("ALLOWED_EMAILS").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  if (!email || !allowed.includes(email)) throw new HttpError(403, "esta conta não tem acesso ao Google Drive da aplicação");
  return email;
}

// ---------- Google access token (cached while this instance lives) ----------
let cachedToken: { token: string; exp: number } | null = null;

async function googleToken(): Promise<string> {
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      refresh_token: env("GOOGLE_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    console.error("google token refresh failed", res.status, j?.error);
    throw new HttpError(502, "o servidor não conseguiu ligar ao Google Drive");
  }
  cachedToken = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return cachedToken.token;
}

async function drive(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + (await googleToken()));
  const res = await fetch(url, { ...init, headers });
  if (res.ok) return res;
  const j = await res.json().catch(() => ({}));
  if (res.status === 404) throw new HttpError(404, "ficheiro ou pasta do Google Drive não encontrado");
  throw new HttpError(502, j?.error?.message || "erro " + res.status + " no Google Drive");
}

// ---------- confinement to the app folder ----------
const ID_RE = /^[A-Za-z0-9_-]{10,100}$/;
const insideCache = new Map<string, { ok: boolean; at: number }>();

function resolveId(raw: string | null, what: string): string {
  const id = raw === "root" ? env("DRIVE_FOLDER_ID") : String(raw || "");
  if (!ID_RE.test(id)) throw new HttpError(400, what + " inválido");
  return id;
}

async function meta(id: string): Promise<{ id: string; name: string; mimeType: string; parents?: string[]; trashed?: boolean }> {
  const r = await drive(API + "files/" + encodeURIComponent(id) + "?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed");
  return r.json();
}

// True if `id` is the app folder or sits (at most MAX_DEPTH levels) inside it.
async function isInsideRoot(id: string, depth = 0): Promise<boolean> {
  const root = env("DRIVE_FOLDER_ID");
  if (id === root) return true;
  if (depth >= MAX_DEPTH) return false;
  const hit = insideCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.ok;
  let ok = false;
  try {
    const m = await meta(id);
    if (!m.trashed) {
      for (const p of m.parents || []) {
        if (await isInsideRoot(p, depth + 1)) { ok = true; break; }
      }
    }
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  }
  insideCache.set(id, { ok, at: Date.now() });
  return ok;
}

async function requireInside(id: string): Promise<void> {
  if (!(await isInsideRoot(id))) throw new HttpError(403, "fora da pasta da aplicação no Google Drive");
}

function q(s: string): string { return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'"; }

function cleanName(raw: string | null, re: RegExp): string {
  const name = String(raw || "").trim();
  if (!name || name.length > 120 || name.startsWith(".") || !re.test(name)) throw new HttpError(400, "nome inválido");
  return name;
}

async function listChildren(folderId: string) {
  const params = new URLSearchParams({
    q: q(folderId) + " in parents and trashed = false",
    fields: "files(id,name,mimeType,modifiedTime)",
    pageSize: "1000",
    orderBy: "name",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const j = await (await drive(API + "files?" + params)).json();
  return (j.files || []) as { id: string; name: string; mimeType: string; modifiedTime: string }[];
}

// ---------- operations ----------
async function opList(req: Request, url: URL) {
  const folder = resolveId(url.searchParams.get("folder"), "pasta");
  await requireInside(folder);
  const files = await listChildren(folder);
  // Children of an approved folder are inside it too: skip the parent walk for them later.
  files.forEach((f) => insideCache.set(f.id, { ok: true, at: Date.now() }));
  return json(req, { files });
}

async function opMkdir(req: Request, url: URL) {
  const parent = resolveId(url.searchParams.get("parent"), "pasta");
  const name = cleanName(url.searchParams.get("name"), /^[\p{L}\p{N} ._-]+$/u);
  await requireInside(parent);
  const existing = (await listChildren(parent)).find((f) => f.mimeType === FOLDER_MIME && f.name.toLowerCase() === name.toLowerCase());
  if (existing) return json(req, { id: existing.id });
  const r = await drive(API + "files?supportsAllDrives=true&fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
  });
  const j = await r.json();
  insideCache.set(j.id, { ok: true, at: Date.now() });
  return json(req, { id: j.id });
}

async function opDownload(req: Request, url: URL) {
  const id = resolveId(url.searchParams.get("id"), "ficheiro");
  await requireInside(id);
  const m = await meta(id);
  if (m.mimeType === FOLDER_MIME) throw new HttpError(400, "é uma pasta");
  const src = m.mimeType === SHEET_MIME
    ? API + "files/" + encodeURIComponent(id) + "/export?mimeType=" + encodeURIComponent(XLSX_MIME)
    : API + "files/" + encodeURIComponent(id) + "?alt=media&supportsAllDrives=true";
  const r = await drive(src);
  return new Response(r.body, {
    headers: { ...corsHeaders(req), "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
  });
}

async function opUpload(req: Request, url: URL) {
  const folder = resolveId(url.searchParams.get("folder"), "pasta");
  const name = cleanName(url.searchParams.get("name"), /^[\p{L}\p{N} ._()-]+\.xlsx$/iu);
  const declared = Number(req.headers.get("Content-Length") || 0);
  if (declared > MAX_UPLOAD_BYTES) throw new HttpError(413, "ficheiro demasiado grande");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new HttpError(413, "ficheiro vazio ou demasiado grande");
  // .xlsx files are zip archives: refuse anything else.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new HttpError(400, "não é um ficheiro .xlsx");
  await requireInside(folder);

  const existing = (await listChildren(folder)).find((f) => f.name === name && f.mimeType !== FOLDER_MIME);
  if (existing) {
    await drive(UPLOAD + "files/" + encodeURIComponent(existing.id) + "?uploadType=media&supportsAllDrives=true", {
      method: "PATCH", headers: { "Content-Type": XLSX_MIME }, body: bytes,
    });
    return json(req, { id: existing.id });
  }
  const boundary = "nv" + crypto.randomUUID().replace(/-/g, "");
  const metaPart = JSON.stringify({ name, parents: [folder], mimeType: XLSX_MIME });
  const body = new Blob([
    "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + metaPart + "\r\n",
    "--" + boundary + "\r\nContent-Type: " + XLSX_MIME + "\r\n\r\n",
    bytes,
    "\r\n--" + boundary + "--",
  ]);
  const r = await drive(UPLOAD + "files?uploadType=multipart&supportsAllDrives=true&fields=id", {
    method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body,
  });
  const j = await r.json();
  insideCache.set(j.id, { ok: true, at: Date.now() });
  return json(req, { id: j.id });
}

const ROUTES: Record<string, { method: string; run: (req: Request, url: URL) => Promise<Response> }> = {
  list: { method: "GET", run: opList },
  mkdir: { method: "POST", run: opMkdir },
  download: { method: "GET", run: opDownload },
  upload: { method: "PUT", run: opUpload },
};

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  try {
    const url = new URL(req.url);
    const route = ROUTES[url.searchParams.get("op") || ""];
    if (!route) throw new HttpError(404, "operação desconhecida");
    if (req.method !== route.method) throw new HttpError(405, "método não permitido");
    await requireAllowedUser(req);
    return await route.run(req, url);
  } catch (e) {
    if (e instanceof HttpError) return json(req, { error: e.message }, e.status);
    console.error("drive function failed", e);
    return json(req, { error: "erro interno" }, 500);
  }
}

Deno.serve(handler);
