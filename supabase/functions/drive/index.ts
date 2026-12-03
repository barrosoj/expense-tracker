// Nuvanea — Google Drive proxy (Supabase Edge Function), one Drive per user.
//
// Each user connects their OWN Google account once ("Ligar Google Drive" in the app) and picks
// a folder in their Drive. The function keeps that user's Google refresh token encrypted in
// public.drive_links (no browser access) and confines every request to that user's folder and
// its sub-folders. The browser never holds a Google token, and no user can reach another
// user's Drive: the token and the folder always come from the caller's own Supabase session.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET  Google Cloud OAuth client, type "Web application",
//                                           redirect URI: <SUPABASE_URL>/functions/v1/drive/callback
//   DRIVE_TOKEN_KEY                         long random string: encrypts tokens, signs OAuth state
//   ALLOWED_EMAILS                          comma-separated accounts that may use Drive, or "*"
//   ALLOWED_ORIGINS                         optional; default: nuvanea.com, GitHub Pages, local server
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
//
// Binding: the Google callback does not store the link. It hands the browser a sealed (AES-GCM)
// "pending link" naming the app user who started the connection and the SHA-256 of a random
// secret that only the starting browser holds (bind=). The app then confirms it with that
// user's session and the secret. A consent link sent to someone else is therefore useless:
// the other person's browser has neither the session nor the secret, and their grant is revoked.
//
// Deploy: supabase functions deploy drive --no-verify-jwt
// (the Google callback arrives without a session; every other route checks the session itself).
//
// API ("Authorization: Bearer <Supabase access token>" on all but /callback; "root" = the user's folder):
//   GET  ?op=status                          → { linked, googleEmail, folderId, folderName }
//   POST ?op=connect&return=<app url>&bind=<b> → { url }  (Google consent page to open)
//   GET  /drive/callback?code&state          ← Google; redirects back to the app with ?drive=…
//                                              (on success: ?drive=confirm#drive_link=<sealed>)
//   POST ?op=confirm  body {link, binding}   → status  (stores the link; see "Binding" below)
//   PUT  ?op=folder&id=<folder id>           → { folderId, folderName }  (choose the folder)
//   POST ?op=disconnect                      → { ok }  (revokes the Google token, forgets it)
//   GET  ?op=list&folder=<id>                → { files:[{ id, name, mimeType, modifiedTime }] }
//   POST ?op=mkdir&parent=<id>&name=<name>   → { id }
//   GET  ?op=download&id=<id>                → file bytes (Google Sheets exported as .xlsx)
//   PUT  ?op=upload&folder=<id>&name=<name>  body: .xlsx bytes → { id } (creates or replaces)

const API = "https://www.googleapis.com/drive/v3/";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SCOPE = "openid email https://www.googleapis.com/auth/drive";
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_DEPTH = 8; // how far below the user's folder a file may sit
const STATE_TTL_MS = 10 * 60_000;
const PENDING_TTL_MS = 10 * 60_000; // time to confirm a pending link after Google's consent
const BIND_RE = /^[A-Za-z0-9_-]{43}$/; // base64url SHA-256
const DEFAULT_ORIGINS = "https://nuvanea.com,https://www.nuvanea.com,https://barrosoj.github.io,http://127.0.0.1:8080,http://localhost:8080";

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}
const notLinked = () => new HttpError(409, "Google Drive não ligado", "drive_not_linked");

function env(name: string, required = true): string {
  const v = (Deno.env.get(name) || "").trim();
  if (!v && required) throw new HttpError(500, "Drive não configurado no servidor (" + name + ")");
  return v;
}

// ---------- small crypto helpers ----------
const enc = new TextEncoder();
const dec = new TextDecoder();
function b64url(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => s += String.fromCharCode(b));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function sha256(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", await sha256("state:" + env("DRIVE_TOKEN_KEY")), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function aesKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", await sha256("token:" + env("DRIVE_TOKEN_KEY")), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function sign(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(text))));
}
async function encrypt(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(text)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64url(out);
}
async function decrypt(blob: string): Promise<string> {
  const raw = unb64url(blob);
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await aesKey(), raw.slice(12)));
}
// PKCE verifier derived from the state nonce, so nothing has to be stored between connect and callback.
async function pkceVerifier(nonce: string): Promise<string> { return await sign("pkce:" + nonce); }
async function pkceChallenge(verifier: string): Promise<string> { return b64url(await sha256(verifier)); }

// ---------- CORS / responses ----------
function allowedOrigins(): string[] {
  return (Deno.env.get("ALLOWED_ORIGINS") || DEFAULT_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean);
}
function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
  if (allowedOrigins().includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}
function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
// Only ever send people back to the app itself.
function safeReturn(raw: string | null): string {
  try {
    const u = new URL(String(raw || ""));
    if (allowedOrigins().includes(u.origin)) return u.origin + u.pathname;
  } catch { /* fall through */ }
  return allowedOrigins()[0] + "/";
}

// ---------- who is calling ----------
async function requireUser(req: Request): Promise<{ id: string; email: string }> {
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) throw new HttpError(401, "sessão em falta");
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") },
  });
  if (!res.ok) throw new HttpError(401, "sessão inválida ou expirada");
  const user = await res.json();
  const email = String(user?.email || "").toLowerCase();
  const allowed = env("ALLOWED_EMAILS").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  if (!user?.id || !email || !(allowed.includes("*") || allowed.includes(email))) {
    throw new HttpError(403, "esta conta não tem acesso ao Google Drive na aplicação");
  }
  return { id: String(user.id), email };
}

// ---------- drive_links table (service role, via PostgREST) ----------
type Link = { user_id: string; google_email: string | null; refresh_token: string; folder_id: string | null; folder_name: string | null };

function dbHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const h: Record<string, string> = { apikey: key, "Content-Type": "application/json", ...extra };
  if (key.startsWith("eyJ")) h.Authorization = "Bearer " + key; // legacy JWT service_role key
  return h;
}
async function db(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(env("SUPABASE_URL") + "/rest/v1/" + path, { ...init, headers: dbHeaders(init.headers as Record<string, string>) });
  if (!res.ok) {
    console.error("drive_links", res.status, await res.text().catch(() => ""));
    throw new HttpError(500, "erro ao guardar a ligação ao Google Drive");
  }
  return res;
}
async function getLink(userId: string): Promise<Link | null> {
  const r = await db("drive_links?select=*&user_id=eq." + encodeURIComponent(userId));
  const rows = await r.json();
  return rows[0] || null;
}
async function saveLink(row: Partial<Link> & { user_id: string }): Promise<void> {
  await db("drive_links?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ ...row, updated_at: new Date().toISOString() }),
  });
}
async function updateLink(userId: string, fields: Partial<Link>): Promise<void> {
  await db("drive_links?user_id=eq." + encodeURIComponent(userId), {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ ...fields, updated_at: new Date().toISOString() }),
  });
}
async function deleteLink(userId: string): Promise<void> {
  await db("drive_links?user_id=eq." + encodeURIComponent(userId), { method: "DELETE", headers: { Prefer: "return=minimal" } });
  tokenCache.delete(userId);
  for (const k of insideCache.keys()) if (k.startsWith(userId + ":")) insideCache.delete(k);
}

// ---------- Google access token per user (cached while this instance lives) ----------
const tokenCache = new Map<string, { token: string; exp: number; refresh: string }>();

async function googleToken(link: Link): Promise<string> {
  const refresh = await decrypt(link.refresh_token);
  const hit = tokenCache.get(link.user_id);
  if (hit && hit.refresh === refresh && hit.exp > Date.now() + 60_000) return hit.token;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    if (j?.error === "invalid_grant") { // the user revoked access, or the token expired: ask to reconnect
      await deleteLink(link.user_id);
      throw notLinked();
    }
    console.error("google token refresh failed", res.status, j?.error);
    throw new HttpError(502, "não foi possível ligar ao Google Drive");
  }
  tokenCache.set(link.user_id, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, refresh });
  return j.access_token;
}

// A Drive client bound to ONE user's token and folder.
function driveFor(link: Link) {
  const root = link.folder_id || "";
  const key = (id: string) => link.user_id + ":" + id;

  async function call(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + (await googleToken(link)));
    const res = await fetch(url, { ...init, headers });
    if (res.ok) return res;
    const j = await res.json().catch(() => ({}));
    if (res.status === 404) throw new HttpError(404, "ficheiro ou pasta do Google Drive não encontrado");
    throw new HttpError(502, j?.error?.message || "erro " + res.status + " no Google Drive");
  }
  async function meta(id: string) {
    const r = await call(API + "files/" + encodeURIComponent(id) + "?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed");
    return await r.json() as { id: string; name: string; mimeType: string; parents?: string[]; trashed?: boolean };
  }
  async function isInside(id: string, depth = 0): Promise<boolean> {
    if (root && id === root) return true;
    if (!root || depth >= MAX_DEPTH) return false;
    const hit = insideCache.get(key(id));
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.ok;
    let ok = false;
    try {
      const m = await meta(id);
      if (!m.trashed) {
        for (const p of m.parents || []) if (await isInside(p, depth + 1)) { ok = true; break; }
      }
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    }
    insideCache.set(key(id), { ok, at: Date.now() });
    return ok;
  }
  return {
    root, call, meta,
    resolve(raw: string | null, what: string): string {
      if (!root) throw new HttpError(409, "escolhe primeiro a pasta da tua Google Drive", "drive_no_folder");
      const id = raw === "root" ? root : String(raw || "");
      if (!ID_RE.test(id)) throw new HttpError(400, what + " inválido");
      return id;
    },
    async requireInside(id: string) {
      if (!(await isInside(id))) throw new HttpError(403, "fora da tua pasta no Google Drive");
    },
    markInside(id: string) { insideCache.set(key(id), { ok: true, at: Date.now() }); },
    async listChildren(folderId: string) {
      const params = new URLSearchParams({
        q: q(folderId) + " in parents and trashed = false",
        fields: "files(id,name,mimeType,modifiedTime)",
        pageSize: "1000",
        orderBy: "name",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      const j = await (await call(API + "files?" + params)).json();
      return (j.files || []) as { id: string; name: string; mimeType: string; modifiedTime: string }[];
    },
  };
}

const ID_RE = /^[A-Za-z0-9_-]{10,100}$/;
const insideCache = new Map<string, { ok: boolean; at: number }>();

function q(s: string): string { return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'"; }

function cleanName(raw: string | null, re: RegExp): string {
  const name = String(raw || "").trim();
  if (!name || name.length > 120 || name.startsWith(".") || !re.test(name)) throw new HttpError(400, "nome inválido");
  return name;
}

async function linkedDrive(userId: string) {
  const link = await getLink(userId);
  if (!link) throw notLinked();
  return driveFor(link);
}

// ---------- account operations ----------
async function opStatus(req: Request, _url: URL, user: { id: string }) {
  const link = await getLink(user.id);
  return json(req, {
    linked: !!link,
    googleEmail: link?.google_email || null,
    folderId: link?.folder_id || null,
    folderName: link?.folder_name || null,
  });
}

function redirectUri(): string { return env("SUPABASE_URL").replace(/\/+$/, "") + "/functions/v1/drive/callback"; }

async function opConnect(req: Request, url: URL, user: { id: string; email: string }) {
  const bind = String(url.searchParams.get("bind") || "");
  if (!BIND_RE.test(bind)) throw new HttpError(400, "a aplicação está desatualizada: recarrega a página e tenta outra vez");
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = b64url(enc.encode(JSON.stringify({ u: user.id, r: safeReturn(url.searchParams.get("return")), e: Date.now() + STATE_TTL_MS, n: nonce, b: bind })));
  const state = payload + "." + await sign(payload);
  const params = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"),
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    login_hint: user.email,
    state,
    code_challenge: await pkceChallenge(await pkceVerifier(nonce)),
    code_challenge_method: "S256",
  });
  return json(req, { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params });
}

async function readState(state: string): Promise<{ u: string; r: string; e: number; n: string; b: string } | null> {
  const [payload, sig] = String(state || "").split(".");
  if (!payload || !sig) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(), unb64url(sig), enc.encode(payload));
  if (!ok) return null;
  try {
    const s = JSON.parse(dec.decode(unb64url(payload)));
    return s && typeof s.u === "string" && typeof s.n === "string" && typeof s.b === "string" && Number(s.e) > Date.now() ? s : null;
  } catch { return null; }
}

function back(to: string, result: string, fragment = ""): Response {
  return new Response(null, { status: 302, headers: { Location: to + "?drive=" + result + fragment, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

// Google sends the browser here after the consent page. No Supabase session: the signed,
// short-lived state says which user started it.
async function callback(url: URL): Promise<Response> {
  const s = await readState(url.searchParams.get("state") || "");
  if (!s) return back(allowedOrigins()[0] + "/", "error");
  const to = safeReturn(s.r);
  if (url.searchParams.get("error")) return back(to, url.searchParams.get("error") === "access_denied" ? "cancelled" : "error");
  const code = url.searchParams.get("code");
  if (!code) return back(to, "error");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
      code_verifier: await pkceVerifier(s.n),
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.refresh_token) {
    console.error("google code exchange failed", res.status, j?.error);
    return back(to, "error");
  }
  if (!String(j.scope || "").split(" ").includes("https://www.googleapis.com/auth/drive")) return back(to, "noscope");

  // The id_token comes straight from Google's token endpoint over TLS: its email is trustworthy here.
  let googleEmail: string | null = null;
  try { googleEmail = JSON.parse(dec.decode(unb64url(String(j.id_token).split(".")[1]))).email || null; } catch { /* optional */ }

  // Not stored yet: the browser that started the connection must confirm it (see "Binding").
  // The sealed pending link travels in the URL fragment, which is never sent to any server.
  const pending = await encrypt(JSON.stringify({ k: "pending", u: s.u, b: s.b, t: j.refresh_token, g: googleEmail, e: Date.now() + PENDING_TTL_MS }));
  return back(to, "confirm", "#drive_link=" + pending);
}

async function revokeGoogle(refreshToken: string) {
  try {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }),
    });
  } catch (e) { console.error("google revoke failed", e); }
}

// The app, back from Google, confirms the pending link with the user's session and the secret
// kept by the browser that started it. Anything else is refused, and a pending link that reached
// the wrong user has its Google grant revoked.
async function opConfirm(req: Request, _url: URL, user: { id: string }) {
  const body = await req.json().catch(() => null);
  const sealed = String(body?.link || ""), binding = String(body?.binding || "");
  if (!sealed || sealed.length > 4096 || !binding || binding.length > 200) throw new HttpError(400, "pedido inválido");
  let p: { k?: string; u?: string; b?: string; t?: string; g?: string | null; e?: number };
  try { p = JSON.parse(await decrypt(sealed)); } catch { throw new HttpError(400, "ligação inválida"); }
  if (p.k !== "pending" || !p.t || !p.u || !p.b) throw new HttpError(400, "ligação inválida");
  if (p.u !== user.id || b64url(await sha256(binding)) !== p.b) {
    await revokeGoogle(p.t);
    throw new HttpError(403, "esta ligação ao Google Drive não foi iniciada nesta conta e neste navegador");
  }
  if (!(Number(p.e) > Date.now())) {
    await revokeGoogle(p.t);
    throw new HttpError(400, "a ligação expirou: liga o Google Drive outra vez");
  }

  const previous = await getLink(user.id);
  const googleEmail = p.g || null;
  const sameAccount = previous && previous.google_email && previous.google_email === googleEmail;
  await saveLink({
    user_id: user.id,
    google_email: googleEmail,
    refresh_token: await encrypt(p.t),
    // Another Google account: its Drive won't have the old folder, so it must be chosen again.
    folder_id: sameAccount ? previous!.folder_id : null,
    folder_name: sameAccount ? previous!.folder_name : null,
  });
  tokenCache.delete(user.id);
  for (const k of insideCache.keys()) if (k.startsWith(user.id + ":")) insideCache.delete(k);
  return opStatus(req, _url, user);
}

async function opFolder(req: Request, url: URL, user: { id: string }) {
  const id = String(url.searchParams.get("id") || "");
  if (!ID_RE.test(id)) throw new HttpError(400, "link ou id da pasta inválido");
  const link = await getLink(user.id);
  if (!link) throw notLinked();
  const d = driveFor(link);
  const m = await d.meta(id);
  if (m.mimeType !== FOLDER_MIME || m.trashed) throw new HttpError(400, "isso não é uma pasta do Google Drive");
  await updateLink(user.id, { folder_id: m.id, folder_name: m.name });
  for (const k of insideCache.keys()) if (k.startsWith(user.id + ":")) insideCache.delete(k);
  return json(req, { folderId: m.id, folderName: m.name });
}

async function opDisconnect(req: Request, _url: URL, user: { id: string }) {
  const link = await getLink(user.id);
  if (link) {
    try { await revokeGoogle(await decrypt(link.refresh_token)); } catch (e) { console.error("token decrypt failed", e); }
    await deleteLink(user.id);
  }
  return json(req, { ok: true });
}

// ---------- file operations (always inside the caller's own folder) ----------
async function opList(req: Request, url: URL, user: { id: string }) {
  const d = await linkedDrive(user.id);
  const folder = d.resolve(url.searchParams.get("folder"), "pasta");
  await d.requireInside(folder);
  const files = await d.listChildren(folder);
  files.forEach((f) => d.markInside(f.id));
  return json(req, { files });
}

async function opMkdir(req: Request, url: URL, user: { id: string }) {
  const d = await linkedDrive(user.id);
  const parent = d.resolve(url.searchParams.get("parent"), "pasta");
  const name = cleanName(url.searchParams.get("name"), /^[\p{L}\p{N} ._-]+$/u);
  await d.requireInside(parent);
  const existing = (await d.listChildren(parent)).find((f) => f.mimeType === FOLDER_MIME && f.name.toLowerCase() === name.toLowerCase());
  if (existing) return json(req, { id: existing.id });
  const r = await d.call(API + "files?supportsAllDrives=true&fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
  });
  const j = await r.json();
  d.markInside(j.id);
  return json(req, { id: j.id });
}

async function opDownload(req: Request, url: URL, user: { id: string }) {
  const d = await linkedDrive(user.id);
  const id = d.resolve(url.searchParams.get("id"), "ficheiro");
  await d.requireInside(id);
  const m = await d.meta(id);
  if (m.mimeType === FOLDER_MIME) throw new HttpError(400, "é uma pasta");
  const src = m.mimeType === SHEET_MIME
    ? API + "files/" + encodeURIComponent(id) + "/export?mimeType=" + encodeURIComponent(XLSX_MIME)
    : API + "files/" + encodeURIComponent(id) + "?alt=media&supportsAllDrives=true";
  const r = await d.call(src);
  return new Response(r.body, {
    headers: { ...corsHeaders(req), "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
  });
}

async function opUpload(req: Request, url: URL, user: { id: string }) {
  const d = await linkedDrive(user.id);
  const folder = d.resolve(url.searchParams.get("folder"), "pasta");
  const name = cleanName(url.searchParams.get("name"), /^[\p{L}\p{N} ._()-]+\.xlsx$/iu);
  const declared = Number(req.headers.get("Content-Length") || 0);
  if (declared > MAX_UPLOAD_BYTES) throw new HttpError(413, "ficheiro demasiado grande");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new HttpError(413, "ficheiro vazio ou demasiado grande");
  // .xlsx files are zip archives: refuse anything else.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new HttpError(400, "não é um ficheiro .xlsx");
  await d.requireInside(folder);

  const existing = (await d.listChildren(folder)).find((f) => f.name === name && f.mimeType !== FOLDER_MIME);
  if (existing) {
    await d.call(UPLOAD + "files/" + encodeURIComponent(existing.id) + "?uploadType=media&supportsAllDrives=true", {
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
  const r = await d.call(UPLOAD + "files?uploadType=multipart&supportsAllDrives=true&fields=id", {
    method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body,
  });
  const j = await r.json();
  d.markInside(j.id);
  return json(req, { id: j.id });
}

type Op = (req: Request, url: URL, user: { id: string; email: string }) => Promise<Response>;
const ROUTES: Record<string, { method: string; run: Op }> = {
  status: { method: "GET", run: opStatus },
  connect: { method: "POST", run: opConnect },
  confirm: { method: "POST", run: opConfirm },
  folder: { method: "PUT", run: opFolder },
  disconnect: { method: "POST", run: opDisconnect },
  list: { method: "GET", run: opList },
  mkdir: { method: "POST", run: opMkdir },
  download: { method: "GET", run: opDownload },
  upload: { method: "PUT", run: opUpload },
};

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  const url = new URL(req.url);
  try {
    if (/\/callback\/?$/.test(url.pathname)) {
      if (req.method !== "GET") throw new HttpError(405, "método não permitido");
      try { return await callback(url); } catch (e) {
        console.error("drive callback failed", e);
        return back(allowedOrigins()[0] + "/", "error");
      }
    }
    const route = ROUTES[url.searchParams.get("op") || ""];
    if (!route) throw new HttpError(404, "operação desconhecida");
    if (req.method !== route.method) throw new HttpError(405, "método não permitido");
    const user = await requireUser(req);
    return await route.run(req, url, user);
  } catch (e) {
    if (e instanceof HttpError) return json(req, { error: e.message, code: e.code }, e.status);
    console.error("drive function failed", e);
    return json(req, { error: "erro interno" }, 500);
  }
}

Deno.serve(handler);
