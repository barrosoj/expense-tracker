// Tests for the drive function: two app users, each with their own Google account and Drive,
// against fakes of Supabase Auth, PostgREST (drive_links) and Google OAuth + Drive.
// Run: deno test --allow-env supabase/functions/drive/index.test.ts
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";

const SUPA = "https://proj.supabase.co";
const env: Record<string, string> = {
  SUPABASE_URL: SUPA,
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  DRIVE_TOKEN_KEY: "a-long-random-test-key-0123456789",
  ALLOWED_EMAILS: "ana@example.com, rui@example.com",
};
for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);

// ---- app users (Supabase sessions) ----
const sessions: Record<string, { id: string; email: string }> = {
  "ana-session": { id: "11111111-1111-1111-1111-111111111111", email: "ana@example.com" },
  "rui-session": { id: "22222222-2222-2222-2222-222222222222", email: "rui@example.com" },
  "eve-session": { id: "33333333-3333-3333-3333-333333333333", email: "eve@example.com" },
};

// ---- Google: each Google account has its own Drive ----
type F = { name: string; mimeType: string; parents: string[]; data?: string };
const FOLDER = "application/vnd.google-apps.folder";
const drives: Record<string, Record<string, F>> = {
  "ana@gmail.com": {
    ANAROOT000001: { name: "My Drive", mimeType: FOLDER, parents: [] },
    ANAAPPFOLDER1: { name: "Nuvanea", mimeType: FOLDER, parents: ["ANAROOT000001"] },
    ANADESPESAS01: { name: "Despesas", mimeType: FOLDER, parents: ["ANAAPPFOLDER1"] },
    ANATEMPLATE01: { name: "Despesas.xlsx", mimeType: "x", parents: ["ANADESPESAS01"], data: "PKana" },
    ANAPRIVATE001: { name: "Private.pdf", mimeType: "application/pdf", parents: ["ANAROOT000001"], data: "secret" },
  },
  "rui@gmail.com": {
    RUIROOT000001: { name: "My Drive", mimeType: FOLDER, parents: [] },
    RUIAPPFOLDER1: { name: "Faturas", mimeType: FOLDER, parents: ["RUIROOT000001"] },
    RUIFILE000001: { name: "Compras.xlsx", mimeType: "x", parents: ["RUIAPPFOLDER1"], data: "PKrui" },
  },
};
// Auth codes the "consent page" hands out, refresh tokens, access tokens → Google account.
const codes: Record<string, { account: string; challenge: string }> = {};
const refreshTokens: Record<string, string> = {};
const accessTokens: Record<string, string> = {};
let revoked: string[] = [];
let tokenRefreshes = 0;

// ---- PostgREST: drive_links ----
// deno-lint-ignore no-explicit-any
const table: Record<string, any> = {};

async function s256(v: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const h = new Headers(init?.headers);
  const method = init?.method || "GET";

  if (url.href.startsWith(SUPA + "/auth/v1/user")) {
    const u = sessions[(h.get("Authorization") || "").replace(/^Bearer /, "")];
    return u ? Response.json(u) : new Response("{}", { status: 401 });
  }
  if (url.href.startsWith(SUPA + "/rest/v1/drive_links")) {
    if (h.get("apikey") !== "sb_secret_test") return new Response("{}", { status: 401 });
    const uid = (url.searchParams.get("user_id") || "").replace(/^eq\./, "");
    if (method === "GET") return Response.json(table[uid] ? [table[uid]] : []);
    if (method === "POST") { const row = JSON.parse(String(init!.body)); table[row.user_id] = { ...table[row.user_id], ...row }; return new Response(null, { status: 201 }); }
    if (method === "PATCH") { Object.assign(table[uid], JSON.parse(String(init!.body))); return new Response(null, { status: 204 }); }
    if (method === "DELETE") { delete table[uid]; return new Response(null, { status: 204 }); }
  }
  if (url.href === "https://oauth2.googleapis.com/token") {
    const p = new URLSearchParams(String(init!.body));
    if (p.get("client_secret") !== "csecret") return Response.json({ error: "invalid_client" }, { status: 401 });
    if (p.get("grant_type") === "authorization_code") {
      const c = codes[p.get("code")!];
      if (!c || c.challenge !== await s256(p.get("code_verifier")!)) return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (p.get("redirect_uri") !== SUPA + "/functions/v1/drive/callback") return Response.json({ error: "redirect_uri_mismatch" }, { status: 400 });
      const rt = "rt-" + c.account + "-" + crypto.randomUUID();
      refreshTokens[rt] = c.account;
      const idt = "x." + btoa(JSON.stringify({ email: c.account })).replace(/=+$/, "") + ".y";
      return Response.json({ refresh_token: rt, access_token: "unused", scope: "openid email https://www.googleapis.com/auth/drive", id_token: idt });
    }
    const account = refreshTokens[p.get("refresh_token")!];
    if (!account) return Response.json({ error: "invalid_grant" }, { status: 400 });
    tokenRefreshes++;
    const at = "at-" + account;
    accessTokens[at] = account;
    return Response.json({ access_token: at, expires_in: 3600 });
  }
  if (url.href === "https://oauth2.googleapis.com/revoke") {
    const t = new URLSearchParams(String(init!.body)).get("token")!;
    revoked.push(t); delete refreshTokens[t];
    return new Response("{}");
  }

  // Google Drive, as the Google account the access token belongs to.
  const account = accessTokens[(h.get("Authorization") || "").replace(/^Bearer /, "")];
  if (!account) return new Response("{}", { status: 401 });
  const files = drives[account];
  const m = url.pathname.match(/\/files\/([^/]+)(\/export)?$/);
  if (url.pathname === "/drive/v3/files" && method === "GET") {
    const parent = url.searchParams.get("q")!.match(/^'([^']+)'/)![1];
    return Response.json({ files: Object.entries(files).filter(([, f]) => f.parents.includes(parent)).map(([id, f]) => ({ id, name: f.name, mimeType: f.mimeType })) });
  }
  if (url.pathname === "/drive/v3/files" && method === "POST") {
    const body = JSON.parse(String(init!.body));
    const id = "NEWFOLDER" + crypto.randomUUID().slice(0, 8);
    files[id] = { name: body.name, mimeType: body.mimeType, parents: body.parents };
    return Response.json({ id });
  }
  if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
    const text = await new Response(init!.body as BodyInit).text();
    const meta = JSON.parse(text.split("\r\n\r\n")[1].split("\r\n")[0]);
    const id = "NEWFILE" + crypto.randomUUID().slice(0, 8);
    files[id] = { name: meta.name, mimeType: meta.mimeType, parents: meta.parents, data: "uploaded" };
    return Response.json({ id });
  }
  if (m && method === "PATCH") return Response.json({ id: m[1] });
  if (m) {
    const f = files[decodeURIComponent(m[1])];
    if (!f) return new Response("{}", { status: 404 });
    if (url.searchParams.get("alt") === "media" || m[2]) return new Response(f.data || "");
    return Response.json({ id: m[1], name: f.name, mimeType: f.mimeType, parents: f.parents });
  }
  return new Response("{}", { status: 500 });
};

// Load the function without starting a server.
// deno-lint-ignore no-explicit-any
(Deno as any).serve = () => {};
const { handler } = await import("./index.ts");

function call(params: Record<string, string>, opts: { method?: string; session?: string | null; body?: BodyInit; origin?: string } = {}) {
  const headers: Record<string, string> = { Origin: opts.origin || "https://nuvanea.com" };
  if (opts.session !== null) headers.Authorization = "Bearer " + (opts.session || "ana-session");
  return handler(new Request(SUPA + "/functions/v1/drive?" + new URLSearchParams(params), { method: opts.method || "GET", headers, body: opts.body }));
}

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bindOf = async (secret: string) => b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))));

// Plays the browser that starts the connection (session + its own secret), and the Google
// account that approves the consent page. Returns where Google's callback sends that browser.
async function startConnect(session: string, googleAccount: string) {
  const binding = "browser-secret-" + crypto.randomUUID();
  const r = await call({ op: "connect", return: "https://nuvanea.com/", bind: await bindOf(binding) }, { method: "POST", session });
  const auth = new URL((await r.json()).url);
  assertEquals(auth.searchParams.get("redirect_uri"), SUPA + "/functions/v1/drive/callback");
  const code = "code-" + crypto.randomUUID();
  codes[code] = { account: googleAccount, challenge: auth.searchParams.get("code_challenge")! };
  const cb = await handler(new Request(SUPA + "/functions/v1/drive/callback?" + new URLSearchParams({ code, state: auth.searchParams.get("state")! })));
  const location = cb.headers.get("Location") || "";
  return { binding, location, link: (/#drive_link=(.+)$/.exec(location) || [])[1] || "" };
}
function confirm(session: string, link: string, binding: string) {
  return handler(new Request(SUPA + "/functions/v1/drive?op=confirm", {
    method: "POST",
    headers: { Origin: "https://nuvanea.com", Authorization: "Bearer " + session, "Content-Type": "application/json" },
    body: JSON.stringify({ link, binding }),
  }));
}
// The whole normal flow: start, approve, come back and confirm in the same browser.
async function connect(session: string, googleAccount: string): Promise<Response> {
  const s = await startConnect(session, googleAccount);
  assert(s.location.startsWith("https://nuvanea.com/?drive=confirm#drive_link="), s.location);
  return confirm(session, s.link, s.binding);
}

const zip = () => new Uint8Array([0x50, 0x4b, 3, 4]);

Deno.test("needs a session and an allowed email", async () => {
  assertEquals((await call({ op: "status" }, { session: null })).status, 401);
  assertEquals((await call({ op: "status" }, { session: "eve-session" })).status, 403);
});

Deno.test("before connecting: status says not linked, file ops ask to connect", async () => {
  assertEquals(await (await call({ op: "status" })).json(), { linked: false, googleEmail: null, folderId: null, folderName: null });
  const r = await call({ op: "list", folder: "root" });
  assertEquals(r.status, 409);
  assertEquals((await r.json()).code, "drive_not_linked");
});

Deno.test("Ana connects her Google account; the token is stored encrypted", async () => {
  const s = await startConnect("ana-session", "ana@gmail.com");
  assert(!s.location.includes("rt-"), "the Google token must not travel in clear");
  assertEquals(table[sessions["ana-session"].id], undefined, "nothing is stored before the app confirms");
  const r = await confirm("ana-session", s.link, s.binding);
  assertEquals(r.status, 200);
  assertEquals((await r.json()).linked, true);
  const row = table[sessions["ana-session"].id];
  assert(row && !row.refresh_token.startsWith("rt-"), "refresh token must not be stored in clear");
  assertEquals((await (await call({ op: "status" })).json()).googleEmail, "ana@gmail.com");
  // No folder yet
  assertEquals((await call({ op: "list", folder: "root" })).status, 409);
});

Deno.test("a tampered or foreign state is refused", async () => {
  const r = await handler(new Request(SUPA + "/functions/v1/drive/callback?code=x&state=abc.def"));
  assertEquals(r.headers.get("Location"), "https://nuvanea.com/?drive=error");
});

Deno.test("Ana picks her folder; only folders are accepted", async () => {
  assertEquals((await call({ op: "folder", id: "ANATEMPLATE01" }, { method: "PUT" })).status, 400);
  const r = await call({ op: "folder", id: "ANAAPPFOLDER1" }, { method: "PUT" });
  assertEquals(await r.json(), { folderId: "ANAAPPFOLDER1", folderName: "Nuvanea" });
});

Deno.test("Ana works inside her folder only", async () => {
  const list = await (await call({ op: "list", folder: "root" })).json();
  assertEquals(list.files.map((f: { name: string }) => f.name), ["Despesas"]);
  assertEquals(await (await call({ op: "download", id: "ANATEMPLATE01" })).text(), "PKana");
  assertEquals((await call({ op: "download", id: "ANAPRIVATE001" })).status, 403);
  assertEquals((await call({ op: "list", folder: "ANAROOT000001" })).status, 403);
  const up = await call({ op: "upload", folder: "ANADESPESAS01", name: "Despesas 2026.xlsx" }, { method: "PUT", body: zip() });
  assertEquals(up.status, 200);
});

Deno.test("Rui has his own Drive and can never reach Ana's", async () => {
  assertEquals((await connect("rui-session", "rui@gmail.com")).status, 200);
  assertEquals((await call({ op: "folder", id: "RUIAPPFOLDER1" }, { method: "PUT", session: "rui-session" })).status, 200);
  const list = await (await call({ op: "list", folder: "root" }, { session: "rui-session" })).json();
  assertEquals(list.files.map((f: { name: string }) => f.name), ["Compras.xlsx"]);
  // Ana's ids, through Rui's session: not inside Rui's folder (and not in his Drive at all)
  assertEquals((await call({ op: "download", id: "ANATEMPLATE01" }, { session: "rui-session" })).status, 403);
  assertEquals((await call({ op: "list", folder: "ANAAPPFOLDER1" }, { session: "rui-session" })).status, 403);
  assertEquals((await call({ op: "folder", id: "ANAAPPFOLDER1" }, { method: "PUT", session: "rui-session" })).status, 404);
  assertNotEquals(table[sessions["rui-session"].id].refresh_token, table[sessions["ana-session"].id].refresh_token);
});

Deno.test("upload validation", async () => {
  assertEquals((await call({ op: "upload", folder: "ANADESPESAS01", name: "../x.xlsx" }, { method: "PUT", body: zip() })).status, 400);
  assertEquals((await call({ op: "upload", folder: "ANADESPESAS01", name: "run.html" }, { method: "PUT", body: zip() })).status, 400);
  assertEquals((await call({ op: "upload", folder: "ANADESPESAS01", name: "a.xlsx" }, { method: "PUT", body: "<html>" })).status, 400);
});

Deno.test("revoked Google access asks the user to reconnect", async () => {
  // Rui reconnects (same Google account: his folder is kept, the cached access token is dropped)…
  await connect("rui-session", "rui@gmail.com");
  assertEquals((await (await call({ op: "status" }, { session: "rui-session" })).json()).folderId, "RUIAPPFOLDER1");
  // …then removes the app in his Google account: his refresh token stops working.
  for (const [rt, acc] of Object.entries(refreshTokens)) if (acc === "rui@gmail.com") delete refreshTokens[rt];
  const r = await call({ op: "list", folder: "root" }, { session: "rui-session" });
  assertEquals(r.status, 409);
  assertEquals((await r.json()).code, "drive_not_linked");
  assertEquals(table[sessions["rui-session"].id], undefined);
});

Deno.test("disconnect revokes and forgets the token", async () => {
  revoked = [];
  const r = await call({ op: "disconnect" }, { method: "POST" });
  assertEquals(await r.json(), { ok: true });
  assertEquals(revoked.length, 1);
  assertEquals(table[sessions["ana-session"].id], undefined);
  assertEquals((await (await call({ op: "status" })).json()).linked, false);
});

Deno.test("return URL and CORS stay inside the app", async () => {
  const r = await call({ op: "connect", return: "https://evil.example/steal", bind: await bindOf("x") }, { method: "POST" });
  const state = new URL((await r.json()).url).searchParams.get("state")!;
  const payload = JSON.parse(atob(state.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")));
  assertEquals(payload.r, "https://nuvanea.com/");
  const c = await call({ op: "status" }, { origin: "https://evil.example" });
  assertEquals(c.headers.get("Access-Control-Allow-Origin"), null);
  const ok = await call({ op: "status" }, { origin: "https://nuvanea.com" });
  assertEquals(ok.headers.get("Access-Control-Allow-Origin"), "https://nuvanea.com");
});

Deno.test("connect needs the browser binding", async () => {
  assertEquals((await call({ op: "connect", return: "https://nuvanea.com/" }, { method: "POST" })).status, 400);
  assertEquals((await call({ op: "connect", return: "https://nuvanea.com/", bind: "short" }, { method: "POST" })).status, 400);
});

Deno.test("a consent link sent to someone else is useless", async () => {
  // Ana starts a connection and sends the Google consent link to Rui, who approves it with his
  // own Google account. Google's callback sends RUI's browser back with the pending link.
  revoked = [];
  const s = await startConnect("ana-session", "rui@gmail.com");
  // Rui's app (his session, his own browser secret) cannot confirm it…
  const r = await confirm("rui-session", s.link, "rui-browser-secret");
  assertEquals(r.status, 403);
  // …and his Google grant is revoked straight away. Nobody got linked to Rui's Drive.
  assertEquals(revoked.length, 1);
  assert(revoked[0].startsWith("rt-rui@gmail.com"));
  assertEquals(table[sessions["ana-session"].id], undefined);
  assertEquals(table[sessions["rui-session"].id], undefined);
});

Deno.test("confirm needs the same user, the same browser secret and an intact link", async () => {
  const s = await startConnect("ana-session", "ana@gmail.com");
  assertEquals((await confirm("ana-session", s.link, "another-browser")).status, 403);
  const t = await startConnect("ana-session", "ana@gmail.com");
  const tampered = t.link.slice(0, -4) + (t.link.endsWith("AAAA") ? "BBBB" : "AAAA");
  assertEquals((await confirm("ana-session", tampered, t.binding)).status, 400);
  assertEquals((await confirm("ana-session", "", t.binding)).status, 400);
  assertEquals((await confirm("ana-session", t.link, t.binding)).status, 200);
});

Deno.test("Google token is refreshed once per user and reused", () => {
  assert(tokenRefreshes <= 4, "expected cached access tokens, got " + tokenRefreshes + " refreshes");
});
