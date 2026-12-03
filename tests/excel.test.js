// Excel read/write (xlsx-reader.js + excel-writer.js) in a real browser, on the templates in
// templates/ and the fictitious files in tests/fixtures/.  Run: node tests/excel.test.js
"use strict";
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { ROOT, check, equal, done } = require("./lib");

const file = (p) => fs.readFileSync(path.join(ROOT, p)).toString("base64");

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent("<!doctype html><title>t</title>");
  for (const s of ["excel-writer.js", "xlsx-reader.js"]) await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, s), "utf8") });
  await page.evaluate(() => {
    window.buf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
    window.rows = async (u8) => (await QuadroXlsx.read(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength))).rows;
    window.set = async (b64, o) => rows(await QuadroExcel.setMonthValue(buf(b64), o));
    window.fails = async (b64, o) => { try { await QuadroExcel.setMonthValue(buf(b64), o); return null; } catch (e) { return e.message; } };
  });
  const run = (fn, ...args) => page.evaluate(fn, args);

  console.log("Templates (templates/)");
  for (const m of ["Compras", "Vendas", "Despesas", "Combustiveis"]) {
    const r = await run(async ([b]) => (await QuadroXlsx.read(buf(b))).rows.length, file(`templates/${m}.xlsx`));
    check(`${m}.xlsx opens in the reader`, r > 0);
  }

  console.log("Purchases (Compras): setMonthValue");
  const compras = file("tests/fixtures/Compras.xlsx");
  let r = await run(([b]) => set(b, { kind: "compra", label: "marca beta", month: 3, value: 1111.5 }), compras);
  equal("existing brand (case-insensitive): only that month's cell changes", [r[2][0], r[2][3], r[2][4]], ["Marca Beta", 1111.5, 1960.84]);
  r = await run(([b]) => set(b, { kind: "compra", label: "Marca Nova", month: 12, value: 2500 }), compras);
  equal("new brand goes in before the Total row", [r[6][0], r[6][12], r[7][0]], ["Marca Nova", 2500, "Total"]);
  r = await run(([b]) => set(b, { kind: "compra", label: "Marca Alfa", month: 1, value: null }), compras);
  equal("empty value clears the cell", r[1][1], null);
  r = await run(async ([b]) => {
    const once = await QuadroExcel.setMonthValue(buf(b), { kind: "compra", label: "Marca Um", month: 12, value: 100 });
    const twice = await QuadroExcel.setMonthValue(once.buffer, { kind: "compra", label: "Marca Dois", month: 11, value: 50 });
    return rows(await QuadroExcel.setMonthValue(twice.buffer, { kind: "compra", label: "Marca Um", month: 11, value: 7 }));
  }, file("templates/Compras.xlsx"));
  equal("blank template: new brands on consecutive rows", r.slice(1, 3).map((x) => [x[0], x[11], x[12]]), [["Marca Um", 7, 100], ["Marca Dois", 50, null]]);
  const err = await run(([b]) => fails(b, { kind: "compra", label: "", month: 1, value: 1 }), compras);
  check("empty brand name is refused", !!err, err);

  console.log("Sales (Vendas): setMonthValue");
  r = await run(([b]) => set(b, { kind: "venda", month: 12, value: 9999.99 }), file("tests/fixtures/Vendas.xlsx"));
  equal("writes the Total row", [r[3][0], r[3][12]], ["Total", 9999.99]);
  r = await run(([b]) => set(b, { kind: "venda", month: 2, value: 5000 }), file("templates/Vendas.xlsx"));
  equal("sales template", [r[1][0], r[1][2]], ["Total", 5000]);
  const formula = await run(([b]) => fails(b, { kind: "venda", month: 12, value: 1 }), compras);
  check("refuses to overwrite a formula", /fórmula/.test(formula || ""), formula);

  console.log("Expenses (Despesas) / Fuel (Combustíveis)");
  r = await run(async ([b]) => rows(await QuadroExcel.buildDespesas(buf(b), 2026, [
    { date: "2026-01-05", col: "G", amount: 12.5, note: "", comment: "Almoço com cliente" },
    { date: "2026-01-05", col: "G", amount: 7.5, note: "", comment: "" },
  ])), file("templates/Despesas.xlsx"));
  equal("same day and column expenses are added up (January 5th, lunches)", [r[8][1], r[8][6]], [5, 20]);
  r = await run(async ([b]) => rows(await QuadroExcel.buildCombustiveis(buf(b), [
    { card: "1", date: "2026-01-07", time: "09:15", station: "Posto", zone: "Peniche", name: "N", kms: 1000, price: 50, product: "Gasóleo", liters: 30 },
  ])), file("templates/Combustiveis.xlsx"));
  check("fuel row written into the template", r.some((x) => x.includes("Peniche") && x.includes(50)), r.slice(0, 4));

  check("no page errors", errors.length === 0, errors);
  await browser.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
