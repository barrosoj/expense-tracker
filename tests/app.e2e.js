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
  equal("switching the operation and back keeps the values", await page.evaluate(() => [trial_d_b.value, trial_z_b.value, trial_fz_b.value]), ["10", "4", "0,05"]);
  await page.evaluate(() => {
    document.querySelectorAll("#trialModalOverlay [required]").forEach((e) => {
      if (String(e.value).trim()) return;
      if (e.tagName === "SELECT") e.selectedIndex = 1; else e.value = "1";
    });
  });
  await page.click("#saveTrialBtn");
  check("with everything filled the trial is concluded", await page.evaluate(() => trialModalOverlay.hidden));
  equal("the list shows the concluded trial", await badges(), ["Ensaio"]);
  await page.evaluate(() => document.querySelector("#meetingsList .trial-badge").closest(".meeting-row").click());
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await page.click("#pdfTrialBtn");
  await page.waitForFunction(() => window.__printed === 1);
  const report = await page.evaluate(() => ({ title: document.title, text: printReport.innerText.replace(/[  ]/g, " ").replace(/\s+/g, " ") }));
  check("PDF: the report has the trial's data and results", ["Relatório de ensaio de ferramenta", "Cliente Teste Lda", "Atual (concorrente)", "Ensaio (proposta)", "6366", "1273", "+25 %", "Resultado do ensaio"].every((x) => report.text.includes(x)) && !/Rascunho/.test(report.text), report.text);
  check("PDF: the file is named after the client and date", /^Ensaio Cliente Teste Lda \d{4}-\d{2}-\d{2}/.test(report.title), report.title);
  await page.emulateMedia({ media: "print" });
  check("PDF: only the report is printed", await page.evaluate(() => getComputedStyle(document.querySelector(".app")).display === "none" && getComputedStyle(trialModalOverlay).display === "none" && getComputedStyle(printReport).display === "block"));
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  check("PDF: after printing the app is back as it was", await page.evaluate(() => document.title === "Nuvanea" && !document.body.classList.contains("print-trial") && printReport.innerHTML === "" && !trialModalOverlay.hidden));
  await page.click("#cancelTrialBtn");
  console.log("Trial: machine options, material in any standard, photos");
  await page.click("#addTrialBtn");
  const opts = (id) => page.evaluate((id) => [...document.getElementById(id).options].map((o) => o.value), id);
  const cmds = await opts("trial_comando"), cones = await opts("trial_cone");
  check("controls include Fagor and OSP", ["Fagor", "OSP (Okuma)"].every((x) => cmds.includes(x)), cmds);
  check("tapers include BT50, SK50 and HSK-A100", ["BT50", "SK50 / DIN 69871", "HSK-A100"].every((x) => cones.includes(x)), cones);
  await page.evaluate(() => ["material", "iso", "dureza", "kc"].forEach((k) => { const e = document.getElementById("trial_" + k); e.value = ""; delete e.dataset.auto; }));
  const mat = () => page.evaluate(() => ({ iso: trial_iso.value, dureza: trial_dureza.value, kc: trial_kc.value, hint: trialMaterialHint.textContent }));
  await page.fill("#trial_material", "AISI 316L");
  let m = await mat();
  equal("AISI 316L: subgroup M1, hardness and kc1 filled", [m.iso, m.dureza, m.kc], ["M1", "~180 HB", "2200"]);
  check("the hint names the material found", /Identificado: Inox austenítico 1\.4404/.test(m.hint), m.hint);
  await page.fill("#trial_material", "1.2379 60 HRC");
  m = await mat();
  equal("W.Nr. with hardness typed: hardened steel, subgroup H3", [m.iso, m.dureza, m.kc], ["H3", "60 HRC", "4000"]);
  await page.fill("#trial_dureza", "58 HRC");
  await page.fill("#trial_material", "EN-GJS-400-15");
  m = await mat();
  equal("EN nodular cast iron: subgroup K2, but a hardness typed by hand is kept", [m.iso, m.dureza, m.kc], ["K2", "58 HRC", "1300"]);
  await page.fill("#trial_material", "1.4598");
  equal("an unlisted W.Nr. still gives the group from its number", (await mat()).iso, "M");
  await page.fill("#trial_material", "xyz");
  check("an unknown name says to choose by hand", /não reconhecido/.test((await mat()).hint));
  await page.fill("#trial_material", "Ti-6Al-4V");
  equal("titanium: subgroup S4", (await mat()).iso, "S4");
  await page.fill("#trial_material", "42CrMo4 380 HB");
  equal("an alloy steel of 380 HB is P4", (await mat()).iso, "P4");
  await page.fill("#trial_material", "17-4PH");
  equal("a PH stainless steel is P6", (await mat()).iso, "P6");
  const isoOpts = await page.evaluate(() => [...trial_iso.querySelectorAll("optgroup")].map((g) => g.label.charAt(0) + ":" + [...g.children].map((o) => o.value).join(",")));
  equal("every ISO group with its subgroups, grouped", isoOpts, ["P:P,P0,P1,P2,P3,P4,P5,P6", "M:M,M1,M2,M3", "K:K,K1,K2,K3", "N:N,N1,N2,N3,N4,N5", "S:S,S1,S2,S3,S4", "H:H,H1,H2,H3,H4"]);
  await page.selectOption("#trial_iso", "N3");
  equal("choosing a subgroup by hand sets its kc1", await page.evaluate(() => trial_kc.value), "900");
  await page.fill("#trial_material", "Ti 6Al4V grade 5");
  equal("a subgroup chosen by hand is kept", (await mat()).iso, "N3");
  await page.evaluate(() => { trial_iso.value = ""; });
  await page.fill("#trial_material", "Ti-6Al-4V");
  equal("and filled again once cleared", (await mat()).iso, "S4");
  await page.selectOption("#trial_cone", "BT50");
  await page.click('#trialOpSeg [data-val="torn"]');
  equal("turning swaps a BT50 taper for VDI", await page.evaluate(() => trial_cone.value), "VDI 40");
  await page.click('#trialOpSeg [data-val="fres"]');

  // Photos: a 2400×1200 picture is made smaller (1600×800) and kept on the device only.
  const idbKeys = () => page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open("quadroTarefasOfflineDocs", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("documents", { keyPath: "id" });
    r.onsuccess = () => { const q = r.result.transaction("documents").objectStore("documents").getAllKeys(); q.onsuccess = () => { res(q.result); r.result.close(); }; };
  }));
  const png = Buffer.from(await page.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 2400; c.height = 1200;
    const x = c.getContext("2d"); x.fillStyle = "#4338ca"; x.fillRect(0, 0, 2400, 1200); x.fillStyle = "#f59e0b"; x.fillRect(600, 300, 1200, 600);
    return c.toDataURL("image/png").split(",")[1];
  }), "base64");
  const keysBefore = (await idbKeys()).length;
  await page.setInputFiles("#trialPhotoInput", [{ name: "aresta.png", mimeType: "image/png", buffer: png }, { name: "apara.png", mimeType: "image/png", buffer: png }]);
  await page.waitForFunction(() => document.querySelectorAll("#trialPhotos .trial-photo img").length === 2);
  check("two photos shown as thumbnails", await page.evaluate(() => trialPhotoCount.textContent === "2 fotos"));
  await page.fill("#trialPhotos .trial-photo:nth-child(1) input", "Aresta após 120 peças");
  await page.click("#trialPhotos .trial-photo:nth-child(2) .trial-photo-del");
  await page.waitForFunction(() => document.querySelectorAll("#trialPhotos .trial-photo").length === 1);
  equal("a removed new photo is also removed from the device", (await idbKeys()).length, keysBefore + 1);
  await page.fill("#trial_ref_b", "FOTO-TESTE");
  await page.evaluate(() => {
    document.querySelectorAll("#trialModalOverlay [required]").forEach((e) => {
      if (String(e.value).trim()) return;
      if (e.tagName === "SELECT") e.selectedIndex = 1; else e.value = "1";
    });
  });
  await page.click("#draftTrialBtn");
  const saved = await page.evaluate(() => {
    const ms = JSON.parse(localStorage.getItem("quadroTarefasOffline_v1:u1")).meetings;
    const id = Object.keys(ms).find((k) => ms[k].trial && ms[k].trial.b.ref === "FOTO-TESTE");
    return { id, t: ms[id].trial, size: localStorage.getItem("quadroTarefasOffline_v1:u1").length };
  });
  equal("the trial keeps the material and the photo's name, caption and size", [saved.t.fields.material, saved.t.fields.iso, saved.t.photos.length, saved.t.photos[0].caption, saved.t.photos[0].w, saved.t.photos[0].h],
    ["Ti-6Al-4V", "S4", 1, "Aresta após 120 peças", 1600, 800]);
  check("the picture itself is not in the synced record", saved.size < 60000 && !JSON.stringify(saved.t).includes("data:image"), saved.size);
  const openSaved = () => page.evaluate(() => [...document.querySelectorAll("#meetingsList .meeting-row")].find((r) => r.textContent.includes("FOTO-TESTE")).click());
  await openSaved();
  await page.waitForFunction(() => document.querySelectorAll("#trialPhotos .trial-photo img").length === 1);
  equal("reopened: photo and caption are back", await page.evaluate(() => document.querySelector("#trialPhotos .trial-photo input").value), "Aresta após 120 peças");
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await page.click("#pdfTrialBtn");
  await page.waitForFunction(() => window.__printed === 1);
  const pdfPhotos = await page.evaluate(() => ({
    imgs: [...printReport.querySelectorAll(".pr-photo-grid img")].map((i) => i.complete && i.naturalWidth),
    text: printReport.innerText, mat: /Ti-6Al-4V/.test(printReport.innerText),
  }));
  check("PDF: the photo is in the report, loaded, with its caption", pdfPhotos.imgs.length === 1 && pdfPhotos.imgs[0] === 1600 && /Fotos/.test(pdfPhotos.text) && /Aresta após 120 peças/.test(pdfPhotos.text) && pdfPhotos.mat, pdfPhotos);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.setInputFiles("#trialPhotoInput", [{ name: "extra.png", mimeType: "image/png", buffer: png }]);
  await page.waitForFunction(() => document.querySelectorAll("#trialPhotos .trial-photo img").length === 2);
  await page.click("#cancelTrialBtn");
  await page.waitForTimeout(100);
  equal("cancelling removes the photo added meanwhile", (await idbKeys()).length, keysBefore + 1);
  // Another device: the record has the photo but this device does not.
  await page.evaluate((id) => new Promise((res) => {
    const r = indexedDB.open("quadroTarefasOfflineDocs");
    r.onsuccess = () => { const tx = r.result.transaction("documents", "readwrite"); tx.objectStore("documents").delete(id); tx.oncomplete = () => { r.result.close(); res(); }; };
  }), saved.t.photos[0].id);
  await openSaved();
  await page.waitForFunction(() => /noutro dispositivo/.test(trialPhotos.textContent));
  check("on another device the photo is shown as kept elsewhere", true);
  await page.click("#deleteTrialBtn");
  await page.click("#deleteTrialBtn");
  check("the trial with photos is deleted", await page.evaluate(() => trialModalOverlay.hidden && ![...document.querySelectorAll("#meetingsList .meeting-row")].some((r) => r.textContent.includes("FOTO-TESTE"))));
  equal("and no photo is left on the device", (await idbKeys()).length, keysBefore);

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
  check("meetings: next ones first, then history", groups[0].startsWith("Próximas") && groups.indexOf("Visita técnica futura") > 0 && groups.findIndex((g) => g.startsWith("Histórico")) > groups.indexOf("Visita técnica futura") && groups.indexOf("Reunião passada") > groups.findIndex((g) => g.startsWith("Histórico")), groups);
  await page.click('#meetingsKindSeg [data-val="visit"]');
  check("the Visitas filter hides meetings", await page.evaluate(() => !/Reunião passada|Visita técnica futura/.test(meetingsList.innerText)));
  await page.click('#meetingsKindSeg [data-val="all"]');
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
