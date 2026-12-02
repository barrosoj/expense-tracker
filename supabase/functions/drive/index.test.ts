// Tests for the drive function against a fake Google Drive + Supabase Auth.
// Run: deno test --allow-env supabase/functions/drive/index.test.ts
import { assertEquals } from "jsr:@std/assert@1";

const ROOT = "ROOTFOLDER0001";
const env: Record<string, string> = {
  SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_ANON_KEY: "anon",
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  GOOGLE_REFRESH_TOKEN: "refresh",
  DRIVE_FOLDER_ID: ROOT,
  ALLOWED_EMAILS: "me@example.com, Other@Example.com",
};
for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);

// Fake Drive: id → { name, mimeType, parents }
type F = { name: string; mimeType: string; parents: string[]; data?: string };
const files: Record<string, F> = {
  [ROOT]: { name: "Nuvanea", mimeType: "application/vnd.google-apps.folder", parents: ["MYDRIVEROOT01"] },
  DESPESASFOLDER: { name: "Despesas", mimeType: "application/vnd.google-apps.folder", parents: [ROOT] },
  TEMPLATEFILE01: { name: "Despesas.xlsx", mimeType: "x", parents: ["DESPESASFOLDER"], data: "PKtemplate" },
  OUTSIDEFILE001: { name: "Private.pdf", mimeType: "application/pdf", parents: ["MYDRIVEROOT01"], data: "secret" },
  MYDRIVEROOT01: { name: "My Drive", mimeType: "application/vnd.google-apps.folder", parents: [] },
};
const users: Record<string, string> = { "good-token": "me@example.com", "stranger-token": "evil@example.com" };
let created = 0, patched = 0, tokenRefreshes = 0;

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const h = new Headers(init?.headers);
  if (url.href.startsWith(env.SUPABASE_URL + "/auth/v1/user")) {
    const email = users[(h.get("Authorization") || "").replace(/^Bearer /, "")];
    return email ? Response.json({ email }) : new Response("{}", { status: 401 });
  }
  if (url.host === "oauth2.googleapis.com") { tokenRefreshes++; return Response.json({ access_token: "gtoken", expires_in: 3600 }); }
  if (h.get("Authorization") !== "Bearer gtoken") return new Response("{}", { status: 401 });
  const m = url.pathname.match(/\/files\/([^/]+)(\/export)?$/);
  if (url.pathname === "/drive/v3/files" && (init?.method || "GET") === "GET") {
    const parent = url.searchParams.get("q")!.match(/^'([^']+)'/)![1];
    const list = Object.entries(files).filter(([, f]) => f.parents.includes(parent)).map(([id, f]) => ({ id, name: f.name, mimeType: f.mimeType }));
    return Response.json({ files: list });
  }
  if (url.pathname === "/drive/v3/files" && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    const id = "NEWFOLDER" + (++created).toString().padStart(4, "0");
    files[id] = { name: body.name, mimeType: body.mimeType, parents: body.parents };
    return Response.json({ id });
  }
  if (url.pathname.endsWith("/upload/drive/v3/files") && init?.method === "POST") {
    const text = await new Response(init.body as BodyInit).text();
    const meta = JSON.parse(text.split("\r\n\r\n")[1].split("\r\n")[0]);
    const id = "NEWFILE" + (++created).toString().padStart(6, "0");
    files[id] = { name: meta.name, mimeType: meta.mimeType, parents: meta.parents, data: "uploaded" };
    return Response.json({ id });
  }
  if (m && init?.method === "PATCH") { patched++; return Response.json({ id: m[1] }); }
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

function call(params: Record<string, string>, opts: { method?: string; token?: string | null; body?: BodyInit; origin?: string } = {}) {
  const headers: Record<string, string> = { Origin: opts.origin || "https://barrosoj.github.io" };
  if (opts.token !== null) headers.Authorization = "Bearer " + (opts.token || "good-token");
  return handler(new Request("https://proj.supabase.co/functions/v1/drive?" + new URLSearchParams(params), {
    method: opts.method || "GET", headers, body: opts.body,
  }));
}

Deno.test("refuses requests without a session", async () => {
  assertEquals((await call({ op: "list", folder: "root" }, { token: null })).status, 401);
});

Deno.test("refuses signed-in accounts that are not allowed", async () => {
  const r = await call({ op: "list", folder: "root" }, { token: "stranger-token" });
  assertEquals(r.status, 403);
});

Deno.test("lists the app folder", async () => {
  const r = await call({ op: "list", folder: "root" });
  assertEquals(r.status, 200);
  assertEquals((await r.json()).files.map((f: { name: string }) => f.name), ["Despesas"]);
  assertEquals(r.headers.get("Access-Control-Allow-Origin"), "https://barrosoj.github.io");
});

Deno.test("refuses to list or download outside the app folder", async () => {
  assertEquals((await call({ op: "list", folder: "MYDRIVEROOT01" })).status, 403);
  assertEquals((await call({ op: "download", id: "OUTSIDEFILE001" })).status, 403);
  assertEquals((await call({ op: "download", id: "DOESNOTEXIST01" })).status, 403);
});

Deno.test("downloads a file inside a sub-folder", async () => {
  const r = await call({ op: "download", id: "TEMPLATEFILE01" });
  assertEquals(r.status, 200);
  assertEquals(await r.text(), "PKtemplate");
});

Deno.test("upload creates a new file, then replaces it", async () => {
  const body = () => new Uint8Array([0x50, 0x4b, 3, 4]);
  const r1 = await call({ op: "upload", folder: "DESPESASFOLDER", name: "Combustiveis 2026-12.xlsx" }, { method: "PUT", body: body() });
  assertEquals(r1.status, 200);
  const r2 = await call({ op: "upload", folder: "DESPESASFOLDER", name: "Combustiveis 2026-12.xlsx" }, { method: "PUT", body: body() });
  assertEquals(r2.status, 200);
  assertEquals((await r1.json()).id, (await r2.json()).id);
  assertEquals(patched, 1);
});

Deno.test("upload rejects bad names, non-xlsx data and outside folders", async () => {
  const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
  assertEquals((await call({ op: "upload", folder: "DESPESASFOLDER", name: "../x.xlsx" }, { method: "PUT", body: zip })).status, 400);
  assertEquals((await call({ op: "upload", folder: "DESPESASFOLDER", name: "run.html" }, { method: "PUT", body: zip })).status, 400);
  assertEquals((await call({ op: "upload", folder: "DESPESASFOLDER", name: "a.xlsx" }, { method: "PUT", body: "<html>" })).status, 400);
  assertEquals((await call({ op: "upload", folder: "MYDRIVEROOT01", name: "a.xlsx" }, { method: "PUT", body: zip })).status, 403);
});

Deno.test("mkdir creates inside the app folder and reuses an existing one", async () => {
  const r = await call({ op: "mkdir", parent: "root", name: "Despesas" }, { method: "POST" });
  assertEquals((await r.json()).id, "DESPESASFOLDER");
  assertEquals((await call({ op: "mkdir", parent: "MYDRIVEROOT01", name: "X" }, { method: "POST" })).status, 403);
});

Deno.test("accepts the nuvanea.com domain", async () => {
  const r = await call({ op: "list", folder: "root" }, { origin: "https://nuvanea.com" });
  assertEquals(r.headers.get("Access-Control-Allow-Origin"), "https://nuvanea.com");
});

Deno.test("wrong method, unknown op and unknown origin", async () => {
  assertEquals((await call({ op: "upload", folder: "root", name: "a.xlsx" })).status, 405);
  assertEquals((await call({ op: "delete", id: "TEMPLATEFILE01" })).status, 404);
  const r = await call({ op: "list", folder: "root" }, { origin: "https://evil.example" });
  assertEquals(r.headers.get("Access-Control-Allow-Origin"), null);
});

Deno.test("the Google token is refreshed once and reused", () => {
  assertEquals(tokenRefreshes, 1);
});
