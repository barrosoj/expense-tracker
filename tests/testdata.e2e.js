// Test-data mode: opening the app locally with ?testdata loads the fictitious data in
// tests/fixtures/sample-data.json into its own store, without signing in, so nothing reaches
// Supabase or the Drive, and what is tested stays recorded until "Repor dados".
// Run: node tests/testdata.e2e.js
"use strict";
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { ROOT, check, equal, done, serve } = require("./lib");

const KEY = "quadroTarefasOffline_v1:testdata";

(async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
  const pageErrors = [], cloud = [], dialogs = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("dialog", async (d) => { dialogs.push(d.message().split("\n")[0]); await d.accept(); });
  page.on("request", (r) => { if (/supabase\.co/.test(r.url())) cloud.push(r.url()); });
  // A public address (not this computer), served from the same files, to check the mode stays off there.
  await page.route("https://nuvanea.example/**", (route) => {
    const p = new URL(route.request().url()).pathname.replace(/\/$/, "/index.html");
    const file = path.join(ROOT, decodeURIComponent(p));
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" }[path.extname(file)] || "application/octet-stream";
    return route.fulfill({ status: 200, headers: { "Content-Type": type }, body: fs.readFileSync(file) });
  });
  // Nothing else from the internet (maps, routes, Supabase).
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|nuvanea\.example)/, (r) => r.abort());

  const store = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), KEY);
  const ready = () => page.waitForFunction((k) => !!localStorage.getItem(k) && !!document.querySelector("#agendaDays .agenda-day"), KEY);

  console.log("Opening with ?testdata on this computer");
  await page.goto(origin + "/index.html?testdata");
  await ready();
  check("no sign-in screen", await page.evaluate(() => authScreen.hidden && !document.querySelector(".app").hidden));
  check("test-data banner shown", await page.evaluate(() => !testDataBanner.hidden));
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/sample-data.json"), "utf8"));
  const s1 = await store();
  equal("every collection loaded from the fixture",
    Object.fromEntries(Object.entries(s1).map(([k, v]) => [k, Object.keys(v).length])),
    Object.fromEntries(["clients", "tasks", "meetings", "projects", "expenses"].map((k) => [k, Object.keys(fixture[k]).length +
      // meeting actions in the fixture become tasks when the app starts
      (k === "tasks" ? Object.values(fixture.meetings).reduce((n, m) => n + (m.actions || []).length, 0) : 0)])));
  check("@today dates turned into real dates", !JSON.stringify(s1).includes("@today"));
  const today = await page.evaluate(() => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); });
  equal("a meeting set for @today is today", s1.meetings["m-compras"].date, today);
  check("today's agenda shows the fixture meetings", await page.evaluate(() => /Café com engenharia/.test(document.querySelector(".agenda-day.is-today").textContent)));
  check("Drive banner stays hidden (Drive off)", await page.evaluate(() => driveConnectBanner.hidden));
  check("real account data untouched", await page.evaluate(() => Object.keys(localStorage).every((k) => !/^quadroTarefasOffline_v1(:(?!testdata)|$)/.test(k))));

  console.log("What is tested stays recorded");
  await page.evaluate(() => {
    document.querySelector(".agenda-add").click();
    meetingTitle.value = "Reunião criada no teste";
    saveMeetingBtn.click();
  });
  await page.reload();
  await ready();
  check("new meeting kept after reload", Object.values((await store()).meetings).some((m) => m.title === "Reunião criada no teste"));

  console.log("Repor dados");
  await page.click("#testDataResetBtn");
  await page.waitForFunction((k) => !Object.values(JSON.parse(localStorage.getItem(k)).meetings).some((m) => m.title === "Reunião criada no teste"), KEY);
  await ready();
  check("asks before resetting", dialogs.some((d) => /Apagar o que testaste/.test(d)), dialogs);
  equal("back to the fixture meetings", Object.keys((await store()).meetings).length, Object.keys(fixture.meetings).length);

  console.log("Sair");
  await page.click("#testDataExitBtn");
  await page.waitForFunction(() => !/testdata/.test(location.search) && !authScreen.hidden);
  check("leaves to the normal sign-in screen", await page.evaluate(() => testDataBanner.hidden));

  check("nothing sent to Supabase in test-data mode", cloud.length === 0, cloud);

  console.log("Not available on a public address");
  await page.goto("https://nuvanea.example/index.html?testdata");
  await page.waitForFunction(() => window.QuadroApp && !authScreen.hidden);
  check("sign-in still required", await page.evaluate(() => testDataBanner.hidden && document.querySelector(".app").hidden));

  check("no page errors", pageErrors.length === 0, pageErrors);

  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
