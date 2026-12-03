// An old index.html (e.g. from the cache after the network dropped mid-update) with a newer
// app.js must not leave the app half-broken: the app reloads once to get matching files, and
// if the page is still old after that, it says so instead of failing with errors.
// Run: node tests/version.e2e.js
"use strict";
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { ROOT, check, done, serve } = require("./lib");

// index.html as an older version would have it: other version, without the newest buttons.
const current = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const old = current
  .replace(/<meta name="nuvanea-version" content="[^"]*"/, '<meta name="nuvanea-version" content="v1"')
  .replace(/<button[^>]*id="homeSaleEditBtn"[\s\S]*?<\/button>/, "");

(async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch();

  async function scenario(staleLoads) {
    const page = await browser.newPage();
    const errors = [];
    let loads = 0;
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && /falhou|TypeError/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.route(origin + "/index.html", (r) => {
      loads++;
      r.fulfill({ contentType: "text/html", body: loads <= staleLoads ? old : current });
    });
    await page.goto(origin + "/index.html");
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      document.getElementById("authScreen").hidden = true;
      document.querySelector(".app").hidden = false;
      window.QuadroApp.start({ userId: "u1" });
    });
    await page.waitForTimeout(500);
    const r = {
      loads, errors,
      banner: await page.evaluate(() => { const b = document.getElementById("fatalErrorBanner"); return b.hidden ? "" : b.textContent; }),
      hasButton: await page.evaluate(() => !!document.getElementById("homeSaleEditBtn")),
    };
    await page.close();
    return r;
  }

  console.log("Old index.html once (network came back)");
  let r = await scenario(1);
  check("reloads by itself once", r.loads === 2, r.loads);
  check("ends up with the complete new version", r.hasButton);
  check("no errors and no notice", r.errors.length === 0 && !r.banner, r);

  console.log("Old index.html every time (still offline)");
  r = await scenario(99);
  check("does not reload in a loop", r.loads === 2, r.loads);
  check("shows the update-in-progress notice", /meio de uma atualização/.test(r.banner), r.banner);

  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
