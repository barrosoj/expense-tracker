// Clickjacking guard (frame-guard.js): the app must not be usable inside another site's frame.
// Run: node tests/frame.e2e.js
"use strict";
const { chromium } = require("playwright");
const { check, done, serve } = require("./lib");

(async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch();
  const block = (page) => page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());

  console.log("Opened normally");
  let page = await browser.newPage();
  await block(page);
  await page.goto(origin + "/index.html");
  check("the app is visible", await page.evaluate(() => getComputedStyle(document.documentElement).display !== "none"));
  await page.close();

  for (const sandbox of [false, true]) {
    console.log(sandbox ? "Inside a sandboxed frame (cannot navigate the top window)" : "Inside another site's frame");
    page = await browser.newPage();
    await block(page);
    // The "attacker" page: another origin (about:blank here) that frames the app.
    await page.setContent(`<iframe id="f" ${sandbox ? 'sandbox="allow-scripts allow-same-origin"' : ""} src="${origin}/index.html" style="width:800px;height:600px"></iframe>`);
    await page.waitForTimeout(1500);
    const tookOver = page.url().startsWith(origin);
    const frame = page.frames().find((f) => f.url().startsWith(origin + "/index.html") && f !== page.mainFrame());
    const hidden = frame ? await frame.evaluate(() => getComputedStyle(document.documentElement).display === "none") : false;
    check("the framed app is hidden or takes over the whole window", tookOver || hidden, { tookOver, hidden, url: page.url() });
    await page.close();
  }

  await browser.close();
  server.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
