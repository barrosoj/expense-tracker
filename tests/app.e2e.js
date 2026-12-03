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

  console.log("Daily workflow: create menu, search, client sheet, meetings, repeats, calendar");
  const dayIn = (days) => page.evaluate((d) => { const x = new Date(); x.setDate(x.getDate() + d); return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0"); }, days);
  const view = (v) => page.evaluate((v) => document.querySelector(`#viewTabs [data-view="${v}"]`).click(), v);
  await view("home");
  check("Início has a + button", await page.evaluate(() => !newItemBtn.hidden && newItemBtn.textContent === "+ Novo"));
  await page.click("#newItemBtn");
  check("+ on Início asks what to create", await page.evaluate(() => !createModalOverlay.hidden && document.querySelectorAll("#createModalOverlay [data-create]").length === 5));
  await page.click('#createModalOverlay [data-create="client"]');
  check("choosing Cliente opens a new client", await page.evaluate(() => createModalOverlay.hidden && !clientModalOverlay.hidden));
  await page.fill("#clientName", "Prensas Fictícias Lda");
  await page.fill("#clientNotes", "Tem uma prensa hidráulica antiga");
  await page.click("#saveClientBtn");
  await view("tasks");
  await page.evaluate(() => newItemBtn.click());
  await page.fill("#taskTitle", "Rever proposta semanal");
  await page.selectOption("#taskClient", { label: "Prensas Fictícias Lda" });
  await page.fill("#taskNotes", "Levar catálogo de brocas");
  const today = await dayIn(0);
  await page.fill("#taskDue", today);
  await page.selectOption("#taskRepeat", "w1");
  await page.click("#saveTaskBtn");

  await page.keyboard.press("Control+k");
  check("Ctrl+K opens the search", await page.evaluate(() => !searchModalOverlay.hidden));
  await page.fill("#searchInput", "hidraulica");
  const results = () => page.evaluate(() => [...document.querySelectorAll("#searchResults .search-group, #searchResults .hit-row")].map((e) => e.innerText.replace(/\s+/g, " ")));
  let res = await results();
  check("search ignores accents and finds the client by its notes", res[0] === "CLIENTES · 1" || res[0] === "Clientes · 1", res);
  check("the hit shows where the word was found", res.some((r) => r.includes("Prensas Fictícias Lda") && /prensa hidráulica/.test(r)), res);
  await page.fill("#searchInput", "brocas proposta");
  res = await results();
  check("every word must match (task found by title and notes)", res.length === 2 && res[1].includes("Rever proposta semanal"), res);
  await page.click("#searchResults .hit-row");
  check("a hit opens the item", await page.evaluate(() => searchModalOverlay.hidden && !taskModalOverlay.hidden && taskTitle.value === "Rever proposta semanal"));
  await page.keyboard.press("Escape");

  await page.evaluate(() => { const b = [...document.querySelectorAll(".task-row")].find((r) => r.innerText.includes("Rever proposta semanal")); b.querySelector(".task-status").click(); });
  await page.evaluate(() => { const b = [...document.querySelectorAll(".task-row")].find((r) => r.innerText.includes("Rever proposta semanal")); b.querySelector(".task-status").click(); });
  const stored = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("quadroTarefasOffline_v1:u1")).tasks).filter((t) => t.title === "Rever proposta semanal").map((t) => [t.status, t.due, t.repeat]).sort());
  const nextWeek = await dayIn(7);
  equal("finishing a weekly task creates next week's", await stored(), [["done", today, "w1"], ["todo", nextWeek, "w1"]].sort());

  await view("clients");
  await page.evaluate(() => [...document.querySelectorAll("#clientsView .client-card")].find((e) => e.textContent.includes("Prensas Fictícias Lda")).click());
  const hist = await page.evaluate(() => [clientHistory.hidden, clientHistory.innerText.replace(/\s+/g, " ")]);
  check("the client sheet shows the client's history", !hist[0] && /Em aberto · 1/i.test(hist[1]) && /Rever proposta semanal/.test(hist[1]), hist);
  await page.evaluate(() => [...clientHistory.querySelectorAll("button")].find((b) => b.textContent === "+ Reunião").click());
  check("+ Reunião from the sheet picks the client", await page.evaluate(() => !meetingModalOverlay.hidden && meetingClient.options[meetingClient.selectedIndex].text === "Prensas Fictícias Lda"));
  await page.fill("#meetingTitle", "Visita técnica futura");
  await page.fill("#meetingDate", await dayIn(3));
  await page.fill("#meetingTime", "10:30");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#meetingIcsBtn")]);
  const ics = require("fs").readFileSync(await dl.path(), "utf8");
  const d3 = (await dayIn(3)).replace(/-/g, "");
  check("the meeting goes to the calendar with a reminder", ics.includes("BEGIN:VEVENT") && ics.includes("DTSTART:" + d3 + "T103000") && ics.includes("TRIGGER:-PT15M") && ics.includes("SUMMARY:Visita técnica futura · Prensas Fictícias Lda"), ics);
  await page.click("#saveMeetingBtn");
  await view("meetings");
  await page.evaluate(() => newItemBtn.click());
  await page.fill("#meetingTitle", "Reunião passada");
  await page.fill("#meetingDate", await dayIn(-10));
  await page.click("#saveMeetingBtn");
  const groups = await page.evaluate(() => [...document.querySelectorAll("#meetingsList .meetings-group, #meetingsList .meeting-row .meeting-row-title")].map((e) => e.textContent));
  check("meetings: next ones first, then history", groups[0] === "Próximas · 1" && groups[1] === "Visita técnica futura" && groups[2].startsWith("Histórico") && groups.indexOf("Reunião passada") > 2, groups);
  await page.click('#meetingsKindSeg [data-val="visit"]');
  check("the Visitas filter hides meetings", await page.evaluate(() => !/Reunião passada|Visita técnica futura/.test(meetingsList.innerText)));
  await page.click('#meetingsKindSeg [data-val="all"]');

  check("no page errors", pageErrors.length === 0, pageErrors);
  check("no CSP blocks", cspErrors.length === 0, cspErrors);
  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
