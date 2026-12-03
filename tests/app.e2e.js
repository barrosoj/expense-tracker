// The whole app in a real browser, served like GitHub Pages, with the Supabase "drive" function
// replaced by a fake Google Drive kept in memory. Sign-in is simulated (no Supabase account).
// Checks: no page/CSP errors, every tab opens, Drive link → folder flow, default folders and
// templates created once, purchases/sales written to the Excel files and read back.
// Run: node tests/app.e2e.js
"use strict";
const { chromium } = require("playwright");
const { check, equal, done, serve } = require("./lib");

const FN = "https://koqetdjtgecjpmckzeld.supabase.co/functions/v1/drive";
const FOLDER = "application/vnd.google-apps.folder";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

(async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
  const pageErrors = [], cspErrors = [], dialogs = [];
  let answers = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) cspErrors.push(m.text()); });
  page.on("dialog", async (d) => {
    dialogs.push(d.message().split("\n")[0]);
    if (d.type() === "prompt") await d.accept(answers.length ? answers.shift() : "");
    else await d.accept();
  });
  // Only the app's own server: maps, routes, etc. are not needed by these checks.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|koqetdjtgecjpmckzeld\.supabase\.co\/functions)/, (r) => r.abort());

  // ---- fake "drive" function ----
  const state = { linked: false, folderId: null };
  const drive = { ROOTF: { name: "Nuvanea", mimeType: FOLDER, parent: null } };
  let n = 0;
  const writes = [];
  const cors = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS" };
  const id = (x) => (x === "root" ? state.folderId : x);
  await page.route(FN + "**", async (route) => {
    const req = route.request(), u = new URL(req.url()), q = (k) => u.searchParams.get(k), op = q("op");
    const json = (j, status) => route.fulfill({ status: status || 200, headers: cors, json: j });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (op === "status") return json({ linked: state.linked, googleEmail: state.linked ? "teste@example.com" : null, folderId: state.folderId, folderName: state.folderId ? "Nuvanea" : null });
    if (op === "connect") return json({ url: origin + "/index.html?drive=connected" }); // "Google" approves at once
    if (op === "folder") { state.folderId = q("id") === "1AbCdEfGhIjKlMnOp" ? "ROOTF" : null; return state.folderId ? json({ folderId: "ROOTF", folderName: "Nuvanea" }) : json({ error: "pasta inválida" }, 400); }
    if (!state.folderId) return json({ error: "sem pasta", code: "drive_no_folder" }, 409);
    if (op === "list") return json({ files: Object.entries(drive).filter(([, f]) => f.parent === id(q("folder"))).map(([k, f]) => ({ id: k, name: f.name, mimeType: f.mimeType })).sort((a, b) => a.name.localeCompare(b.name)) });
    if (op === "mkdir") { const k = "F" + ++n; drive[k] = { name: q("name"), mimeType: FOLDER, parent: id(q("parent")) }; writes.push("mkdir " + q("name")); return json({ id: k }); }
    if (op === "download") return route.fulfill({ headers: { ...cors, "Content-Type": "application/octet-stream" }, body: drive[q("id")].bytes });
    if (op === "upload") {
      const parent = id(q("folder"));
      let k = Object.keys(drive).find((x) => drive[x].parent === parent && drive[x].name === q("name"));
      if (!k) { k = "X" + ++n; drive[k] = { name: q("name"), mimeType: XLSX, parent }; }
      drive[k].bytes = req.postDataBuffer();
      writes.push("upload " + drive[parent].name + "/" + q("name"));
      return json({ id: k });
    }
    return json({ error: "op desconhecida" }, 404);
  });
  const tree = () => Object.entries(drive).filter(([k]) => k !== "ROOTF").map(([, f]) => (f.parent === "ROOTF" ? "" : drive[f.parent].name + "/") + f.name).sort();

  async function open(url) {
    await page.goto(url || origin + "/index.html");
    await page.waitForFunction(() => window.QuadroApp && !document.getElementById("authScreen").hidden);
    // Simulated sign-in (what auth.js does after Google sign-in).
    await page.evaluate(() => {
      window.QuadroAuth = { userId: "u1", client: { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } } };
      document.getElementById("authScreen").hidden = true;
      document.querySelector(".app").hidden = false;
      window.QuadroApp.start({ userId: "u1" });
      return window.QuadroDrive.refresh();
    });
    await page.waitForTimeout(1500);
  }
  // Currency text uses non-breaking spaces: compare with plain spaces.
  const home = () => page.evaluate(() => JSON.parse(JSON.stringify({
    sale: homeSaleValue.textContent, buy: homePurchaseValue.textContent,
    rows: [...document.querySelectorAll("#homeBrandList li")].map((li) => [li.querySelector(".home-brand-name").textContent, li.querySelector(".home-brand-value").textContent]),
    canEdit: !homeSaleEditBtn.hidden && !homePurchaseAddBtn.hidden,
  }).replace(/[\u00a0\u202f]/g, " ")));

  console.log("Start-up and tabs");
  await open();
  for (const v of ["tasks", "meetings", "projects", "expenses", "clients", "home"]) {
    await page.click(`nav [data-view="${v}"]`).catch(() => page.evaluate((v) => document.querySelector(`[data-view="${v}"]`).click(), v));
  }
  check("every tab opens without errors", pageErrors.length === 0, pageErrors);

  console.log("Linking Google Drive");
  check("banner asks to link Drive", await page.evaluate(() => !driveConnectBanner.hidden && driveConnectBtn.textContent === "Ligar Google Drive"));
  check("no folders created before linking", tree().length === 0, tree());
  state.linked = true; // the consent page said yes
  answers = ["https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing"];
  await open(origin + "/index.html?drive=connected");
  await page.waitForTimeout(1500);
  equal("folder chosen from the pasted link", state.folderId, "ROOTF");
  check("?drive= is removed from the address", !/drive=/.test(page.url()), page.url());
  equal("default structure created", tree(), ["Compras", "Compras/Compras.xlsx", "Despesas", "Despesas/Combustiveis.xlsx", "Despesas/Despesas.xlsx", "Vendas", "Vendas/Vendas.xlsx"]);
  check("notice lists what was created", dialogs.some((d) => /Preparei a tua pasta/.test(d)), dialogs);
  check("Drive banner goes away", await page.evaluate(() => driveConnectBanner.hidden));

  console.log("Purchases and sales page");
  check("entry buttons shown for the current month", (await home()).canEdit);
  const onPage = () => page.evaluate(() => !salesEditView.hidden && homeView.hidden);
  await page.click("#homeSaleEditBtn");
  check("opens the page (no pop-up)", await onPage());
  check("the Início tab stays active", await page.evaluate(() => document.querySelector('#viewTabs [data-view="home"]').classList.contains("active")));
  check("same month as Início", await page.evaluate(() => salesEditMonthLabel.textContent === homeMonthLabel.textContent));
  await page.fill("#salesEditSale", "12.345,67");
  await page.fill("#salesEditNewBrand", "Marca Nova");
  await page.click("#salesEditAddBrandBtn");
  await page.fill('#salesEditBrands input[data-brand="Marca Nova"]', "2500");
  await page.fill('#salesEditBrands input[data-brand="Bass"]', "abc");
  writes.length = 0;
  await page.click("#salesEditSaveBtn");
  await page.waitForTimeout(300);
  check("invalid value: nothing saved, stays on the page", (await onPage()) && writes.length === 0);
  check("shows the error", await page.evaluate(() => /Valor inválido: abc/.test(salesEditMessage.textContent)));
  await page.fill('#salesEditBrands input[data-brand="Bass"]', "300,25");
  await page.click("#salesEditSaveBtn");
  await page.waitForFunction(() => !homeView.hidden, null, { timeout: 5000 }).catch(() => {});
  check("after saving, back to Início", !(await onPage()));
  equal("one upload per Excel file", writes.sort(), ["upload Compras/Compras.xlsx", "upload Vendas/Vendas.xlsx"]);
  let h = await home();
  equal("sale value shown", h.sale, "12 345,67 €");
  equal("purchases shown", h.rows.slice(0, 2), [["Marca Nova", "2 500,00 €"], ["Bass", "300,25 €"]]);

  await page.click("#homeBrandList li:first-child button");
  check("tapping a brand opens the page on its field", await page.evaluate(() => document.activeElement && document.activeElement.dataset.brand === "Marca Nova"));
  await page.fill('#salesEditBrands input[data-brand="Marca Nova"]', "99,5");
  dialogs.length = 0;
  await page.click("#salesEditCancelBtn");
  check("cancel with unsaved values asks first", dialogs.some((d) => /por gravar/.test(d)), dialogs);
  equal("cancel does not save", (await home()).rows.find((r) => r[0] === "Marca Nova"), ["Marca Nova", "2 500,00 €"]);
  await page.click("#homeBrandList li:first-child button");
  await page.fill('#salesEditBrands input[data-brand="Marca Nova"]', "99,5");
  await page.click("#salesEditSaveBtn");
  await page.waitForFunction(() => !homeView.hidden, null, { timeout: 5000 }).catch(() => {});
  h = await home();
  equal("changed purchase shown", h.rows.find((r) => r[0] === "Marca Nova"), ["Marca Nova", "99,50 €"]);

  console.log("New session: values read from Excel, nothing created again");
  writes.length = 0;
  await open();
  h = await home();
  equal("sale read from Excel", h.sale, "12 345,67 €");
  equal("purchases read from Excel", h.rows.slice(0, 2), [["Bass", "300,25 €"], ["Marca Nova", "99,50 €"]]);
  equal("no new folder or file", writes, []);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) homePrevMonthBtn.click(); });
  check("no entry buttons in another year", !(await home()).canEdit);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) homeNextMonthBtn.click(); homeSaleEditBtn.click(); });
  await page.click("#salesEditPrevBtn"); // the page also moves between months…
  for (let i = 0; i < 12; i++) await page.click("#salesEditPrevBtn"); // …into last year
  check("other years are read-only", await page.evaluate(() => salesEditSale.disabled && salesEditSaveBtn.disabled && !salesEditReadOnly.hidden));

  console.log("Km report");
  // Fake routing service: 10 km per leg, so the expected km depend only on how many points are sent.
  const osrmCalls = [];
  await page.route(/^https:\/\/router\.project-osrm\.org\//, (r) => {
    const pts = decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop()).split(";");
    osrmCalls.push(pts.length);
    r.fulfill({ contentType: "application/json", body: JSON.stringify({ code: "Ok", routes: [{ distance: (pts.length - 1) * 10000, duration: 600, legs: [], geometry: { coordinates: pts.map((p) => p.split(",").map(Number)) } }] }) });
  });
  const month = await page.evaluate(() => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); });
  await page.evaluate((month) => {
    const key = "quadroTarefasOffline_v1:u1", data = JSON.parse(localStorage.getItem(key));
    Object.assign(data.clients, {
      kmA: { name: "Fábrica A", lat: 39.74, lng: -8.93, order: 90 },
      kmB: { name: "Fábrica B", lat: 39.75, lng: -8.81, order: 91 },
      kmC: { name: "Fábrica Sem Mapa", order: 92 },
    });
    Object.assign(data.meetings, {
      kv1: { title: "Visita A", clientId: "kmA", date: month + "-02", visit: { order: 1, done: true } },
      kv2: { title: "Visita B", clientId: "kmB", date: month + "-02", visit: { order: 2, done: true } },
      kv3: { title: "Visita C", clientId: "kmC", date: month + "-02", visit: { order: 3, done: true } },
      kv4: { title: "Visita A outra vez", clientId: "kmA", date: month + "-03", visit: { order: 1, done: true } },
      kv5: { title: "Visita por fazer", clientId: "kmB", date: month + "-03", visit: { order: 2, done: false } },
    });
    localStorage.setItem(key, JSON.stringify(data));
  }, month);
  await open();
  await page.evaluate(() => document.querySelector('#viewTabs [data-view="expenses"]').click());
  await page.click("#kmReportBtn");
  await page.waitForFunction(() => !kmCsvBtn.disabled);
  const kmTable = () => page.evaluate(() => [...document.querySelectorAll("#kmTable tr")].map((tr) => [...tr.children].map((c) => c.textContent.trim())));
  equal("only visits done, in plan order, km between them", (await kmTable()).slice(1).map((r) => r.slice(1)), [
    ["Fábrica A → Fábrica B → Fábrica Sem Mapa (1 sem localização)", "10,0"], ["Fábrica A", "0,0"], ["2 dias", "10,0"],
  ]);
  check("names are never sent to the routing service, only coordinates", osrmCalls.length === 1 && osrmCalls[0] === 2, osrmCalls);
  await page.evaluate(() => localStorage.setItem("quadroTarefasOffline_v1:u1:kmstart", JSON.stringify({ address: "Casa fictícia", lat: 39.7, lng: -8.9 })));
  await page.click("#kmCloseBtn");
  await page.click("#kmReportBtn");
  await page.waitForFunction(() => !kmCsvBtn.disabled);
  const withStart = await kmTable();
  equal("with a starting point: out, through the visits and back", withStart.slice(1).map((r) => r.slice(1)), [
    ["Fábrica A → Fábrica B → Fábrica Sem Mapa (1 sem localização)", "30,0"], ["Fábrica A", "20,0"], ["2 dias", "50,0"],
  ]);
  check("the starting point is shown", await page.evaluate(() => /Partida e regresso: Casa fictícia/.test(kmStartText.textContent)));
  const [kmDl] = await Promise.all([page.waitForEvent("download"), page.click("#kmCsvBtn")]);
  const kmCsv = require("fs").readFileSync(await kmDl.path(), "utf8").replace(/^﻿/, "").split("\r\n");
  equal("CSV for the month", [kmDl.suggestedFilename(), kmCsv[0], kmCsv[1], kmCsv[3]],
    [`km-${month}.csv`, "Data;Visitas;Km;Notas", `${month}-02;Fábrica A > Fábrica B > Fábrica Sem Mapa;30,0;1 sem localização`, "Total;2 dias;50,0;inclui partida e regresso"]);
  await page.click("#kmCloseBtn");

  check("no page errors", pageErrors.length === 0, pageErrors);
  check("no CSP blocks", cspErrors.length === 0, cspErrors);
  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
