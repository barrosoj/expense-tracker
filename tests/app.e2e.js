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

  console.log("Tool trial report");
  await page.evaluate(() => document.querySelector('[data-view="clients"]').click());
  await page.evaluate(() => addClientBtn.click());
  await page.fill("#clientName", "Cliente Teste Lda");
  await page.click("#saveClientBtn");
  await page.evaluate(() => document.querySelector('[data-view="meetings"]').click());
  await page.click("#addTrialBtn");
  check("the trial form opens", await page.evaluate(() => !trialModalOverlay.hidden));
  check("asks for machine, coolant and material", await page.evaluate(() => ["trial_maquina", "trial_cone", "trial_smax", "trial_refrig", "trial_refapl", "trial_iso", "trial_dureza"].every((id) => document.getElementById(id))));
  await page.fill("#trial_d_b", "10");
  await page.fill("#trial_z_b", "4");
  await page.fill("#trial_vc_b", "200");
  await page.fill("#trial_fz_b", "0,05");
  await page.fill("#trial_tciclo_a", "10");
  await page.fill("#trial_tciclo_b", "8");
  const calc = () => page.evaluate(() => JSON.parse(JSON.stringify({ s: trial_s_b.value, f: trial_f_b.value, gain: trialGain.textContent }).replace(/[  ]/g, " ")));
  equal("S and F calculated from Vc, D, z and fz", await calc(), { s: "6366", f: "1273", gain: "+25 %" });
  await page.click("#saveTrialBtn");
  check("cannot conclude with required fields missing", await page.evaluate(() => !trialModalOverlay.hidden && !trialMissing.hidden && /Faltam \d+ campos/.test(trialMissing.textContent)));
  await page.evaluate(() => trialMissing.querySelector("button").click());
  check("tapping a missing field focuses it", await page.evaluate(() => document.activeElement && document.activeElement.classList.contains("is-invalid")));
  await page.click("#draftTrialBtn");
  const badges = () => page.evaluate(() => [...document.querySelectorAll("#meetingsList .trial-badge")].map((b) => b.textContent));
  equal("a draft is saved as an incomplete trial", await badges(), ["Ensaio incompleto"]);
  await page.evaluate(() => document.querySelector("#meetingsList .trial-badge").closest(".meeting-row").click());
  equal("reopening keeps the values", await page.evaluate(() => [trialModalOverlay.hidden, trial_vc_b.value, trial_fz_b.value]), [false, "200", "0,05"]);
  await page.click('#trialOpSeg [data-val="torn"]');
  check("turning asks for the part diameter and fn, not z", await page.evaluate(() => !!document.getElementById("trial_dp_a") && !!document.getElementById("trial_fn_a") && !document.getElementById("trial_z_a")));
  await page.click('#trialOpSeg [data-val="fres"]');
  await page.evaluate(() => {
    document.querySelectorAll("#trialModalOverlay [required]").forEach((e) => {
      if (String(e.value).trim()) return;
      if (e.tagName === "SELECT") e.selectedIndex = 1; else e.value = "1";
    });
  });
  await page.click("#saveTrialBtn");
  check("with everything filled the trial is concluded", await page.evaluate(() => trialModalOverlay.hidden));
  equal("the list shows the concluded trial", await badges(), ["Ensaio"]);
  console.log("Meeting actions are tasks");
  const isoIn = (days) => page.evaluate((d) => { const x = new Date(); x.setDate(x.getDate() + d); return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0"); }, days);
  const due = await isoIn(2);
  await page.evaluate(() => { document.querySelector('[data-view="clients"]').click(); addClientBtn.click(); });
  await page.fill("#clientName", "Cliente Ações Lda");
  await page.click("#saveClientBtn");
  await page.evaluate(() => { document.querySelector('[data-view="meetings"]').click(); addMeetingBottomBtn.click(); });
  await page.fill("#meetingTitle", "Reunião de arranque");
  await page.evaluate(() => { const s = meetingClient; s.value = [...s.options].find((o) => o.text === "Cliente Ações Lda").value; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.fill("#newActionInput", "Enviar dados de corte");
  await page.press("#newActionInput", "Enter");
  await page.fill("#actionsDraftList .action-due", due);
  await page.dispatchEvent("#actionsDraftList .action-due", "change");
  await page.fill("#newActionInput", "Pedir amostras"); // typed but not added: kept on save
  await page.click("#saveMeetingBtn");
  const taskRows = () => page.evaluate(() => { document.querySelector('[data-view="tasks"]').click(); return [...document.querySelectorAll(".task-row")].map((r) => r.innerText.replace(/\s+/g, " ")); });
  let rows = await taskRows();
  check("each action is a task linked to the meeting", ["Enviar dados de corte", "Pedir amostras"].every((t) => rows.some((r) => r.includes(t) && r.includes("Reunião: Reunião de arranque"))), rows);
  check("the task takes the meeting's client", rows.some((r) => r.includes("Enviar dados de corte") && r.includes("Cliente Ações Lda")), rows);
  const agenda = await page.evaluate(() => { document.querySelector('[data-view="home"]').click(); return [...document.querySelectorAll("#agendaDays .agenda-item")].map((r) => r.innerText.replace(/\s+/g, " ")); });
  check("an action with a due date shows in the agenda", agenda.some((r) => /Enviar dados de corte/.test(r)), agenda);
  await page.evaluate(() => document.querySelector('[data-view="tasks"]').click());
  await page.evaluate(() => [...document.querySelectorAll(".task-row")].find((r) => r.innerText.includes("Pedir amostras")).querySelector(".task-row-main").click());
  check("the task links back to its meeting", await page.evaluate(() => !taskMeetingLink.hidden && /Reunião de arranque/.test(taskMeetingLink.textContent)));
  await page.evaluate(() => taskMeetingLink.querySelector("button").click());
  check("the link opens the meeting", await page.evaluate(() => taskModalOverlay.hidden && !meetingModalOverlay.hidden && meetingTitle.value === "Reunião de arranque"));
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    document.querySelector('[data-view="tasks"]').click();
    const row = [...document.querySelectorAll(".task-row")].find((r) => r.innerText.includes("Enviar dados de corte"));
    row.querySelector(".task-status").click();
  });
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".task-row")].find((r) => r.innerText.includes("Enviar dados de corte"));
    row.querySelector(".task-status").click(); // todo → doing → done
  });
  const meetingDraft = () => page.evaluate(() => {
    document.querySelector('[data-view="meetings"]').click();
    [...document.querySelectorAll(".meeting-row")].find((r) => r.innerText.includes("Reunião de arranque")).click();
    return [...document.querySelectorAll("#actionsDraftList .action-item")].map((r) => [r.querySelector(".action-text").textContent, r.querySelector("input[type=checkbox]").checked, r.querySelector(".action-due").value]);
  });
  equal("done in Tarefas shows as done in the meeting, with its due date", await meetingDraft(), [["Enviar dados de corte", true, due], ["Pedir amostras", false, ""]]);
  await page.evaluate(() => [...document.querySelectorAll("#actionsDraftList .action-item")].find((r) => r.innerText.includes("Pedir amostras")).querySelector(".icon-btn").click());
  await page.click("#saveMeetingBtn");
  rows = await taskRows();
  check("removing an action in the meeting removes its task", !rows.some((r) => r.includes("Pedir amostras")), rows);

  console.log("Actions saved by older versions move to tasks");
  await page.evaluate(() => {
    const key = "quadroTarefasOffline_v1:u1", data = JSON.parse(localStorage.getItem(key));
    data.meetings.legacyM = { title: "Reunião antiga", clientId: null, date: "2026-01-10", actions: [{ id: "a1", text: "Ligar ao comprador", done: false }, { id: "a2", text: "Enviar catálogo", done: true }], createdAt: 1, updatedAt: 1 };
    localStorage.setItem(key, JSON.stringify(data));
  });
  const legacy = () => page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem("quadroTarefasOffline_v1:u1"));
    return { actions: data.meetings.legacyM.actions, tasks: Object.entries(data.tasks).filter(([, t]) => t.meetingId === "legacyM").map(([id, t]) => [id, t.title, t.status]).sort() };
  });
  await open();
  const moved = { actions: [], tasks: [["act_legacyM_a1", "Ligar ao comprador", "todo"], ["act_legacyM_a2", "Enviar catálogo", "done"]] };
  equal("older actions become tasks and leave the meeting", await legacy(), moved);
  await open();
  equal("starting again creates no duplicates", await legacy(), moved);

  check("no page errors", pageErrors.length === 0, pageErrors);
  check("no CSP blocks", cspErrors.length === 0, cspErrors);
  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
