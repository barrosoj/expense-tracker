(function(){
  "use strict";

  // Version of the app files. index.html has the same value in <meta name="nuvanea-version"> and
  // sw.js in CACHE_VERSION (tests/run.sh checks that the three match). If they differ, the
  // browser mixed an old index.html (from the cache, e.g. when the network dropped during an
  // update) with this newer app.js, and buttons the code expects are missing: reload once to get
  // matching files instead of running half-broken.
  var APP_VERSION = "v67";
  var VERSION_MISMATCH = (function(){
    var meta = document.querySelector('meta[name="nuvanea-version"]');
    if (meta && meta.getAttribute("content") === APP_VERSION) return false;
    var key = "qt_version_reloaded", tried = null;
    try { tried = sessionStorage.getItem(key); } catch(e){}
    if (tried !== APP_VERSION){
      try { sessionStorage.setItem(key, APP_VERSION); } catch(e){}
      location.reload();
    }
    return true;
  })();

  // Local data key. Without login: the legacy key. With login: one key per user
  // ("<legacy>:<userId>") so two users on the same device never see each other's data.
  var LEGACY_STORAGE_KEY = "quadroTarefasOffline_v1";
  var LEGACY_CLAIMED_KEY = "quadroTarefasOffline_v1_claimedBy";
  var STORAGE_KEY = LEGACY_STORAGE_KEY;
  var currentUserId = null;
  var IDB_NAME = "quadroTarefasOfflineDocs";
  var IDB_STORE = "documents";

  var STATUSES = [
    { id:"todo",  label:"A Fazer" },
    { id:"doing", label:"Em Curso" },
    { id:"done",  label:"Concluído" }
  ];
  var PALETTE = ["#2F6659","#8A5A2E","#3D5A80","#6B4E9B","#96682B","#4C6B3E","#8A3E52","#3E6B86"];
  var PRIORITY_ORDER = { alta:0, media:1, baixa:2 };
  var PRIORITY_LABEL = { alta:"Alta", media:"Média", baixa:"Baixa" };
  var MONTHS = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
  var FULL_MONTHS = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  var PROJECT_STATUS_LABEL = { ativo:"Ativo", pausado:"Pausado", concluido:"Concluído" };
  var PROJECT_STATUS_ORDER = { ativo:0, pausado:1, concluido:2 };
  // Same categories (and order) as the columns of the Despesas.xlsx monthly map.
  var EXPENSE_CATEGORIES = ["viatura","material","combustivel","almocos","jantares","refeicoes","estadias","parques","portagens","outros"];
  var EXPENSE_CATEGORY_LABEL = {
    viatura:"Viatura", material:"Material escritório", combustivel:"Combustível", almocos:"Almoços", jantares:"Jantares",
    refeicoes:"Refeições gerais", estadias:"Estadias", parques:"Parques", portagens:"Portagens", outros:"Outros"
  };
  // Categories used before the Excel columns: shown and exported as their new equivalent.
  var LEGACY_EXPENSE_CATEGORY = { deslocacoes:"outros", alojamento:"estadias" };
  function expenseCategory(x){
    var c = x && x.category;
    c = LEGACY_EXPENSE_CATEGORY[c] || c;
    return EXPENSE_CATEGORIES.indexOf(c) >= 0 ? c : "outros";
  }

  var DEFAULT_BRANDS = ["Kennametal","Bass","Arno","GAIt"];

  var currentView = "home"; // "home" | "tasks" | "meetings" | "projects" | "expenses" | "clients" | "salesEdit"

  // Sales/purchase values imported from a file: { "AAAA-MM": { "Marca": { venda:n, compra:n } } }.
  // Kept on this device only (not synced), under a per-user key.
  var salesData = {};
  var mySales = {}; // my own sales: { "AAAA-MM": n|null }
  var homeMonth = null;

  var clients = {};
  var tasks = {};
  var meetings = {};
  var projects = {};
  var expenses = {};
  var activeClientFilter = null;

  var editingTaskId = null;
  var editingMeetingId = null;
  var editingProjectId = null;
  var editingExpenseId = null;
  var actionsDraft = [];
  var documentsDraft = [];
  var documentsPendingCleanup = [];
  var dragTaskId = null;
  var currentMonth = null;
  var dayModalDate = null;
  var applyingSyncedData = false;

  // ---------- utils ----------
  function el(tag, cls, html){
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function escapeHtml(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c];
    });
  }
  function todayStr(){
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
  }
  function daysAgoStr(n){
    var d = new Date();
    d.setDate(d.getDate() - n);
    return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
  }
  function formatDue(due){
    if (!due) return null;
    var today = todayStr();
    if (due === today) return { text:"hoje", cls:"due-today" };
    var d = new Date(due + "T00:00:00");
    var t = new Date(today + "T00:00:00");
    var diffDays = Math.round((d - t) / 86400000);
    var label = d.getDate() + " " + MONTHS[d.getMonth()];
    if (diffDays < 0) return { text:"atrasado · " + label, cls:"due-overdue" };
    if (diffDays === 1) return { text:"amanhã", cls:"" };
    return { text:label, cls:"" };
  }
  function formatDateShort(dateStr){
    if (!dateStr) return "—";
    var d = new Date(dateStr + "T00:00:00");
    if (isNaN(d.getTime())) return "—";
    return d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear();
  }
  function clientColor(id){ return (id && clients[id]) ? clients[id].color : null; }
  function clientName(id){ return (id && clients[id]) ? clients[id].name : null; }
  function nextPaletteColor(){ return PALETTE[Object.keys(clients).length % PALETTE.length]; }
  function genId(){ return "id" + Date.now().toString(36) + Math.random().toString(36).slice(2,8); }
  function formatBytes(n){
    n = Number(n);
    if (!isFinite(n) || n < 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024*1024) return (n/1024).toFixed(0) + " KB";
    return (n/(1024*1024)).toFixed(1) + " MB";
  }
  // "1234.5" → "1 234,50 €". Built by hand because pt-PT's toLocaleString leaves
  // four-digit amounts ungrouped ("8300,10 €"), which looks inconsistent next to "12 450,75 €".
  function formatCurrency(n){
    var v = Number(n) || 0;
    var parts = Math.abs(v).toFixed(2).split(".");
    var intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    var negative = v < 0 && parts.join("") !== "000";
    return (negative ? "-" : "") + intPart + "," + parts[1] + " €";
  }
  function parseAmountInput(str){
    if (!str) return 0;
    var cleaned = String(str).replace(/[€\s]/g, "").replace(/\./g, "").replace(",", ".");
    var n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
  }

  // ---------- IndexedDB (document blobs) ----------
  var idbPromise = null;
  function idbOpen(){
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(function(resolve, reject){
      if (!window.indexedDB){ reject(new Error("IndexedDB indisponível")); return; }
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function(e){
        var idb = e.target.result;
        if (!idb.objectStoreNames.contains(IDB_STORE)) idb.createObjectStore(IDB_STORE, { keyPath:"id" });
      };
      req.onsuccess = function(e){ resolve(e.target.result); };
      req.onerror = function(e){ reject(e.target.error); };
    });
    return idbPromise;
  }
  function idbPut(doc){
    return idbOpen().then(function(idb){
      return new Promise(function(resolve, reject){
        var tx = idb.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(doc);
        tx.oncomplete = function(){ resolve(); };
        tx.onerror = function(){ reject(tx.error); };
      });
    });
  }
  function idbGet(id){
    return idbOpen().then(function(idb){
      return new Promise(function(resolve, reject){
        var tx = idb.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get(id);
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    });
  }
  function idbDelete(id){
    return idbOpen().then(function(idb){
      return new Promise(function(resolve, reject){
        var tx = idb.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = function(){ resolve(); };
        tx.onerror = function(){ reject(tx.error); };
      });
    });
  }

  // ---------- storage ----------
  // ---------- test-data mode ----------
  // Opened locally with ?testdata (see auth.js): the app runs on the fictitious data in
  // tests/fixtures/sample-data.json, kept in its own store, so everything tested stays recorded
  // between visits without touching the real account, the cloud or the Drive.
  var TEST_DATA_KEY = LEGACY_STORAGE_KEY + ":testdata";
  var TEST_DATA_URL = "tests/fixtures/sample-data.json";
  var testDataMode = false;

  // "@today", "@today+3", "@today-2" → real dates, so the agenda, visits and deadlines
  // always look current whatever day the data is loaded.
  function resolveTestDates(value){
    if (typeof value === "string"){
      var m = /^@today([+-]\d+)?$/.exec(value);
      if (!m) return value;
      var d = new Date();
      d.setDate(d.getDate() + (m[1] ? parseInt(m[1], 10) : 0));
      return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
    }
    if (Array.isArray(value)) return value.map(resolveTestDates);
    if (value && typeof value === "object"){
      var out = {};
      Object.keys(value).forEach(function(k){ out[k] = resolveTestDates(value[k]); });
      return out;
    }
    return value;
  }

  // Fetches the fixture, resolves its dates and stores it as the test-data store.
  function loadTestData(){
    return fetch(TEST_DATA_URL, { cache:"no-cache" }).then(function(r){
      if (!r.ok) throw new Error("ficheiro de dados de teste indisponível (" + r.status + ")");
      return r.json();
    }).then(function(raw){
      var data = resolveTestDates(raw), now = Date.now(), out = {};
      ["clients", "tasks", "meetings", "projects", "expenses"].forEach(function(col){
        out[col] = {};
        Object.keys(data[col] || {}).forEach(function(id){
          out[col][id] = Object.assign({ createdAt:now, updatedAt:now }, data[col][id]);
        });
      });
      localStorage.setItem(TEST_DATA_KEY, JSON.stringify(out));
    });
  }

  function showTestDataBanner(){
    var b = document.getElementById("testDataBanner");
    if (!b) return;
    b.hidden = false;
    document.getElementById("testDataResetBtn").addEventListener("click", function(){
      if (!window.confirm("Apagar o que testaste e voltar aos dados de teste originais?")) return;
      loadTestData().then(function(){ location.reload(); }, function(e){ alert("Não foi possível repor: " + (e && e.message ? e.message : e)); });
    });
    document.getElementById("testDataExitBtn").addEventListener("click", function(){
      location.href = location.pathname;
    });
  }

  function defaultSeed(){
    return {
      clients: {},
      tasks: {},
      meetings: {},
      projects: {},
      expenses: {}
    };
  }

  // Data saved before login existed lives under the legacy key. Offer it once to the first
  // user who signs in on this device; afterwards it's marked as claimed and never offered again.
  function takeLegacyDataIfWanted(){
    if (!currentUserId) return null;
    var legacy = null, claimedBy = null;
    try {
      legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      claimedBy = localStorage.getItem(LEGACY_CLAIMED_KEY);
    } catch(e){ return null; }
    if (!legacy || claimedBy) return null;
    var useIt = window.confirm(
      "Este navegador tem dados guardados antes de existir login.\n\n" +
      "Associar esses dados a esta conta?\n" +
      "OK = sim, ficam nesta conta.  Cancelar = não, esta conta começa vazia (os dados ficam guardados para outra conta)."
    );
    if (!useIt) return null;
    try { localStorage.setItem(LEGACY_CLAIMED_KEY, currentUserId); } catch(e){}
    return legacy;
  }

  function loadStore(){
    var raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch(e){}
    if (!raw) raw = takeLegacyDataIfWanted();
    if (raw){
      try {
        var parsed = JSON.parse(raw);
        clients = parsed.clients || {};
        tasks = parsed.tasks || {};
        meetings = parsed.meetings || {};
        projects = parsed.projects || {};
        expenses = parsed.expenses || {};
        return;
      } catch(e){ /* fall through to seed */ }
    }
    var seed = defaultSeed();
    clients = seed.clients;
    tasks = seed.tasks;
    meetings = seed.meetings;
    projects = seed.projects;
    expenses = seed.expenses;
    saveStore();
  }

  function saveStore(){
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ clients:clients, tasks:tasks, meetings:meetings, projects:projects, expenses:expenses }));
      if (!applyingSyncedData && window.QuadroSync && currentUserId){
        window.QuadroSync.localChanged();
      }
      scheduleExcelSync();
    } catch(e){
      var warn = document.getElementById("storageWarning");
      if (warn){
        warn.hidden = false;
        warn.querySelector("span").textContent = "Não foi possível guardar as alterações neste navegador (armazenamento indisponível ou cheio). Usa \"Exportar cópia\" para não perderes o trabalho.";
      }
    }
  }

  // ---------- view helpers ----------
  function currentMap(){
    if (currentView === "tasks") return tasks;
    if (currentView === "meetings") return meetings;
    if (currentView === "projects") return projects;
    return expenses;
  }

  // ---------- home: sales & purchases ----------
  // Values are read from the Excel files each time; earlier versions kept a copy in this
  // browser, which is removed so no figures stay stored outside those files.
  function forgetStoredSalesCopy(){
    try { localStorage.removeItem(STORAGE_KEY + ":vendasCompras"); } catch(e){}
  }

  function brandList(){
    var seen = {};
    var list = [];
    function add(b){
      var k = b.toLowerCase();
      if (!seen[k]){ seen[k] = true; list.push(b); }
    }
    DEFAULT_BRANDS.forEach(add);
    Object.keys(salesData).sort().forEach(function(ym){
      Object.keys(salesData[ym] || {}).forEach(add);
    });
    return list;
  }
  function findBrandKey(monthData, brand){
    if (!monthData || !brand) return null;
    var target = brand.toLowerCase();
    for (var b in monthData) if (b.toLowerCase() === target) return b;
    return null;
  }

  function normalizeHeader(h){
    return String(h || "").trim().toLowerCase()
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z]/g, "");
  }
  function splitCsvLine(line, sep){
    var out = [], cur = "", inQ = false;
    for (var i = 0; i < line.length; i++){
      var c = line[i];
      if (inQ){
        if (c === '"'){
          if (line[i+1] === '"'){ cur += '"'; i++; }
          else inQ = false;
        } else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === sep){ out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out.map(function(s){ return s.trim(); });
  }
  // Accepts "1.234,56", "1234,56", "1234.56", "1,234.56" and "€ 1 234,56".
  function parseFileAmount(str){
    if (typeof str === "number") return isFinite(str) ? str : null;
    var s = String(str == null ? "" : str).replace(/[€\s ]/g, "");
    if (!s) return null;
    var lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
    if (lastComma > -1 && lastDot > -1){
      if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
    } else if (lastComma > -1){
      s = s.replace(/\./g, "").replace(",", ".");
    } else if (lastDot > -1 && /^-?\d{1,3}(\.\d{3})+$/.test(s)){
      s = s.replace(/\./g, "");
    }
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }
  // "2026-11", "2026/11", "11/2026", "11-2026", "2026-11-05", "05/11/2026" → "2026-11".
  function parseFileMonth(str){
    if (typeof str === "number" && str > 20000 && str < 80000){
      // Excel date serial number (days since 1899-12-30).
      var d = new Date(Date.UTC(1899, 11, 30) + str * 86400000);
      return d.getUTCFullYear() + "-" + String(d.getUTCMonth()+1).padStart(2,"0");
    }
    var s = String(str == null ? "" : str).trim();
    var m;
    if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})(?:[-\/.]\d{1,2})?$/))) return m[1] + "-" + m[2].padStart(2,"0");
    if ((m = s.match(/^(\d{1,2})[-\/.](\d{4})$/))) return m[2] + "-" + m[1].padStart(2,"0");
    if ((m = s.match(/^\d{1,2}[-\/.](\d{1,2})[-\/.](\d{4})$/))) return m[2] + "-" + m[1].padStart(2,"0");
    return null;
  }

  function isTotalLabel(s){ return /^(sub)?total/.test(normalizeHeader(s)); }

  // "Mes01", "Mês 1", "Jan", "janeiro" → 1..12; anything else → 0.
  function headerMonthNumber(h){
    var n = normalizeHeader(h);
    var m = String(h == null ? "" : h).trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, "").match(/^mes0?(\d{1,2})$/);
    if (m){ var k = parseInt(m[1], 10); return (k >= 1 && k <= 12) ? k : 0; }
    for (var i = 0; i < 12; i++){
      var full = FULL_MONTHS[i].normalize("NFD").replace(/[̀-ͯ]/g, "");
      if (n === full || n === MONTHS[i]) return i + 1;
    }
    return 0;
  }

  // Finds a header row with at least 3 month columns ("Mes01"…"Mes12", "Jan"…).
  // Returns { headerIdx, monthCols:{ 1:colIndex, … } } or null.
  function findMonthHeader(rows){
    for (var h = 0; h < Math.min(rows.length, 20); h++){
      var monthCols = {}, nMonths = 0;
      for (var idx = 0; idx < rows[h].length; idx++){
        var k = headerMonthNumber(rows[h][idx]);
        if (k && monthCols[k] === undefined){ monthCols[k] = idx; nMonths++; }
      }
      if (nMonths >= 3) return { headerIdx:h, monthCols:monthCols };
    }
    return null;
  }
  function nonEmptyRows(table){
    var rows = table.filter(function(r){
      return r && r.some(function(c){ return c !== null && c !== undefined && String(c).trim() !== ""; });
    });
    if (rows.length < 2) throw new Error("O ficheiro não tem linhas de dados.");
    return rows;
  }
  function cellText(v){ return String(v == null ? "" : v).trim(); }

  // Purchases per brand, in one of two layouts:
  //  - one column per month (ERP export): Descricao | Mes01 … Mes12 | Total — one row per brand,
  //    values for the current year;
  //  - one row per value: Mês | Marca | Compra.
  // Returns { data:{ "AAAA-MM": { marca: n|null } }, rows, year? }.
  function parsePurchaseRows(table){
    var rows = nonEmptyRows(table);
    var found = findMonthHeader(rows);
    if (found){
      var header = rows[found.headerIdx];
      var cols = Object.keys(found.monthCols).map(function(k){ return found.monthCols[k]; });
      var brandCol = -1;
      for (var i = 0; i < header.length; i++){
        if (["marca","brand","descricao","fornecedor","artigo"].indexOf(normalizeHeader(header[i])) > -1){ brandCol = i; break; }
      }
      if (brandCol < 0) brandCol = Math.min.apply(null, cols) > 0 ? 0 : -1;
      if (brandCol < 0) throw new Error("Não encontrei a coluna das marcas.");
      var year = todayStr().slice(0,4);
      var data = {}, count = 0;
      for (var r = found.headerIdx + 1; r < rows.length; r++){
        var brand = cellText(rows[r][brandCol]);
        if (!brand || isTotalLabel(brand)) continue;
        for (var k = 1; k <= 12; k++){
          if (found.monthCols[k] === undefined) continue;
          var ym = year + "-" + String(k).padStart(2,"0");
          data[ym] = data[ym] || {};
          // An empty cell clears the value: the Excel file is the source of truth.
          data[ym][brand] = parseFileAmount(rows[r][found.monthCols[k]]);
        }
        count++;
      }
      if (!count) throw new Error("Nenhuma marca encontrada no ficheiro.");
      return { data:data, rows:count, year:year };
    }

    var headers = rows[0].map(normalizeHeader);
    function col(names){
      for (var j = 0; j < headers.length; j++) if (names.indexOf(headers[j]) > -1) return j;
      return -1;
    }
    var iMonth = col(["mes","month","periodo","data","date"]);
    var iBrand = col(["marca","brand","fornecedor","descricao"]);
    var iBuy = col(["compra","compras","valorcompra","valordecompra","valor","purchase","purchases"]);
    if (iBrand < 0) throw new Error("Não encontrei a coluna das marcas (\"Marca\" ou \"Descricao\").");
    if (iBuy < 0) throw new Error("Não encontrei os valores (colunas \"Mes01…Mes12\" ou \"Compra\").");
    var fallbackMonth = todayStr().slice(0,7);
    var out = {}, n = 0;
    for (var x = 1; x < rows.length; x++){
      var b = cellText(rows[x][iBrand]);
      var m = iMonth > -1 ? parseFileMonth(rows[x][iMonth]) : fallbackMonth;
      var v = parseFileAmount(rows[x][iBuy]);
      if (!b || isTotalLabel(b) || !m || v === null) continue;
      out[m] = out[m] || {};
      var key = findBrandKey(out[m], b) || b;
      out[m][key] = (out[m][key] || 0) + v; // repeated brand/month rows are added together
      n++;
    }
    if (!n) throw new Error("Nenhuma linha válida encontrada.");
    return { data:out, rows:n };
  }

  // My own sales: one value per month.
  //  - one column per month: uses the "Total" row if there is one, otherwise adds up all rows;
  //  - one row per value: Mês | Venda (rows of the same month are added together).
  // Returns { data:{ "AAAA-MM": n|null }, year? }.
  function parseMySalesRows(table){
    var rows = nonEmptyRows(table);
    var found = findMonthHeader(rows);
    if (found){
      var year = todayStr().slice(0,4);
      var body = rows.slice(found.headerIdx + 1);
      var labelCol = Math.min.apply(null, Object.keys(found.monthCols).map(function(k){ return found.monthCols[k]; })) > 0 ? 0 : -1;
      var totalRow = labelCol < 0 ? null : body.filter(function(r){ return isTotalLabel(cellText(r[labelCol])); })[0];
      var useRows = totalRow ? [totalRow] : body;
      var data = {};
      for (var k = 1; k <= 12; k++){
        if (found.monthCols[k] === undefined) continue;
        var sum = null;
        useRows.forEach(function(r){
          var v = parseFileAmount(r[found.monthCols[k]]);
          if (v !== null) sum = (sum || 0) + v;
        });
        data[year + "-" + String(k).padStart(2,"0")] = sum; // empty month → no value
      }
      return { data:data, year:year };
    }

    var headers = rows[0].map(normalizeHeader);
    function col(names){
      for (var j = 0; j < headers.length; j++) if (names.indexOf(headers[j]) > -1) return j;
      return -1;
    }
    var iMonth = col(["mes","month","periodo","data","date"]);
    var iSale = col(["venda","vendas","valorvenda","valordevenda","valor","total","sale","sales"]);
    if (iMonth < 0 || iSale < 0) throw new Error("Não encontrei os valores (colunas \"Mes01…Mes12\", ou \"Mês\" e \"Venda\").");
    var out = {}, n = 0;
    for (var x = 1; x < rows.length; x++){
      var m = parseFileMonth(rows[x][iMonth]);
      var v = parseFileAmount(rows[x][iSale]);
      if (!m || v === null) continue;
      out[m] = (out[m] || 0) + v;
      n++;
    }
    if (!n) throw new Error("Nenhuma linha válida encontrada.");
    return { data:out };
  }

  function parseCsvText(text){
    var lines = String(text).replace(/^﻿/, "").split(/\r\n|\n|\r/).filter(function(l){ return l.trim() !== ""; });
    if (!lines.length) return [];
    var first = lines[0];
    var sep = [";", "\t", ","].reduce(function(best, s){
      return first.split(s).length > first.split(best).length ? s : best;
    }, ";");
    return lines.map(function(l){ return splitCsvLine(l, sep); });
  }

  // ---------- values from the Compras / Vendas folders (view only) ----------
  // The Excel files live in the "Compras" and "Vendas" folders next to the app on this computer
  // (they are git-ignored, so never on GitHub). The app only reads them; it never changes or sends them.
  // They are found only when the app is opened from this computer (local server on the project folder).
  // Purchases and my sales are read from the Excel files in the Google Drive folder
  // (sub-folders Compras and Vendas). Nothing is read from this device's disk.
  var DATA_FOLDERS = { compra:["Compras","Compra"], venda:["Vendas","Venda"] };
  var KIND_LABEL = { compra:"compras", venda:"vendas" };
  var folderLoad = null;
  var DRIVE_HINT = "Liga a tua Google Drive para ver este valor";

  function setHomeImportStatus(kind, message, isError){
    var s = document.getElementById(kind === "venda" ? "homeSaleStatus" : "homePurchaseStatus");
    s.textContent = message || "";
    s.classList.toggle("error", !!isError);
    // The status lines only show when a file could not be read.
    document.getElementById("homeFilesStatus").hidden =
      !document.querySelector("#homeFilesStatus .home-import-status.error");
  }

  function driveReady(){ return !!(window.QuadroDrive && window.QuadroDrive.connected()); }

  // Drive banner: shown while this user still has to link their Google Drive or choose its folder.
  function updateDriveBanner(){
    var b = document.getElementById("driveConnectBanner");
    var D = window.QuadroDrive;
    var need = D && D.configured() ? D.needs() : null;
    b.hidden = !need;
    if (!need) return;
    document.getElementById("driveConnectText").textContent = need === "folder"
      ? "Escolhe a pasta da tua Google Drive onde estão os ficheiros de compras, vendas e despesas."
      : "Liga a tua Google Drive para ver as compras e vendas e gravar as despesas no Excel.";
    document.getElementById("driveConnectBtn").textContent = need === "folder" ? "Escolher pasta" : "Ligar Google Drive";
  }

  // First spreadsheet (by name) in the kind's Drive sub-folder, or null. The file carries
  // folderId (the sub-folder it is in).
  function findFolderFile(kind){
    var D = window.QuadroDrive;
    return D.findFolder(DATA_FOLDERS[kind], false).then(function(folderId){
      if (!folderId) return null;
      return D.listChildren(folderId).then(function(files){
        var sheets = files.filter(function(f){ return D.isSpreadsheet(f) && f.name.indexOf("~$") !== 0; });
        if (!sheets.length) return null;
        sheets[0].folderId = folderId;
        return sheets[0];
      });
    });
  }

  function readFolderFile(file){
    return window.QuadroDrive.download(file).then(function(buf){
      if (/\.csv$/i.test(file.name)) return parseCsvText(new TextDecoder("utf-8").decode(buf));
      if (!window.QuadroXlsx) throw new Error("leitor de Excel indisponível");
      return window.QuadroXlsx.read(buf).then(function(r){ return r.rows; });
    });
  }

  function applyParsed(kind, parsed){
    Object.keys(parsed.data).forEach(function(ym){
      if (kind === "venda"){ mySales[ym] = parsed.data[ym]; return; }
      salesData[ym] = salesData[ym] || {};
      Object.keys(parsed.data[ym]).forEach(function(brand){
        var key = findBrandKey(salesData[ym], brand) || brand;
        salesData[ym][key] = { compra:parsed.data[ym][brand] };
      });
    });
  }

  function loadKind(kind){
    return findFolderFile(kind).then(function(file){
      if (!file){
        setHomeImportStatus(kind, "Sem ficheiro na pasta " + DATA_FOLDERS[kind][0] + " do Google Drive.", false);
        return;
      }
      return readFolderFile(file).then(function(rows){
        var parsed = kind === "venda" ? parseMySalesRows(rows) : parsePurchaseRows(rows);
        applyParsed(kind, parsed);
        var d = new Date();
        setHomeImportStatus(kind, "Valores de " + file.name + " (lido às " + String(d.getHours()).padStart(2,"0") + ":" +
          String(d.getMinutes()).padStart(2,"0") + (parsed.year ? ", meses de " + parsed.year : "") + ").", false);
      });
    }).catch(function(e){
      if (e && e.notConnected){ updateDriveBanner(); return; }
      setHomeImportStatus(kind, "Não foi possível ler o ficheiro de " + KIND_LABEL[kind] + ": " + (e && e.message ? e.message : e) + ".", true);
    });
  }

  // Re-reads both folders (on start and every time "Início" is opened), so edits to the Excel files show up.
  function loadFolderData(){
    updateDriveBanner();
    if (!driveReady()) return Promise.resolve();
    if (folderLoad) return folderLoad;
    salesData = {};
    mySales = {};
    folderLoad = Promise.all([loadKind("compra"), loadKind("venda")]).then(function(){
      folderLoad = null;
      if (currentView === "home") renderHome();
    });
    return folderLoad;
  }

  // ---------- default folders and files in the user's Drive folder ----------
  // When the Drive folder is connected, the app makes sure it has the sub-folders Compras, Vendas
  // and Despesas, each with its Excel (copied from the blank templates in /templates). Only what is
  // missing is created: existing folders and files are never changed.
  var DRIVE_LAYOUT = [
    { names:DATA_FOLDERS.compra, files:["Compras.xlsx"], anySheet:true },
    { names:DATA_FOLDERS.venda, files:["Vendas.xlsx"], anySheet:true },
    { names:["Despesas"], files:["Despesas.xlsx", "Combustiveis.xlsx"] }
  ];
  var driveSetup = {}; // Drive folder id → promise (once per session)

  function modelFile(name){
    return fetch("templates/" + encodeURIComponent(name), { cache:"no-cache" }).then(function(r){
      if (!r.ok) throw new Error("modelo " + name + " indisponível");
      return r.arrayBuffer();
    });
  }

  function ensureDriveStructure(){
    var D = window.QuadroDrive;
    if (!D || !D.connected()) return Promise.resolve([]);
    var key = (D.info() || {}).folderId;
    if (driveSetup[key]) return driveSetup[key];
    var created = [];
    var chain = Promise.resolve();
    DRIVE_LAYOUT.forEach(function(part){
      chain = chain.then(function(){
        // Same lookup (and cache) as the rest of the app, so the folder is never created twice.
        var folder = part.names[0] === "Despesas" ? despesasFolder() : D.findFolder(part.names, true);
        return folder.then(function(folderId){
          return D.listChildren(folderId).then(function(files){
            var missing = part.files.filter(function(name){
              if (part.anySheet) return !files.some(function(f){ return D.isSpreadsheet(f) && f.name.indexOf("~$") !== 0; });
              return !files.some(function(f){ return f.name === name; });
            });
            return missing.reduce(function(p, name){
              return p.then(function(){ return modelFile(name); })
                .then(function(buf){ return D.upload(folderId, name, buf); })
                .then(function(){ created.push(part.names[0] + "/" + name); });
            }, Promise.resolve());
          });
        });
      });
    });
    driveSetup[key] = chain.then(function(){ return created; }, function(e){
      delete driveSetup[key];
      console.error("estrutura da Drive falhou", e);
      return created;
    });
    return driveSetup[key];
  }

  // ---------- "Compras e vendas" page (values written to the Excel files in the Drive) ----------
  // A page (not pop-ups) with the month's sale value and one field per brand. "Gravar" writes
  // every changed value at once: one download + one upload per Excel file.
  var folderWrite = Promise.resolve(); // one write at a time
  var salesEditMonth = null;
  var salesEditBrands = []; // brands shown on the page (known brands + ones added here)

  function amountForInput(n){ return n === null || n === undefined ? "" : String(Math.round(n * 100) / 100).replace(".", ","); }
  function editableMonth(ym){ return driveReady() && ym.slice(0, 4) === todayStr().slice(0, 4); }

  // Applies [{ kind, label, month, value }] to the kind's Excel file and uploads it once.
  function writeFolderValues(kind, list){
    var D = window.QuadroDrive;
    return findFolderFile(kind).then(function(file){
      if (!file){
        // No Excel yet: start from the blank model.
        var name = kind === "venda" ? "Vendas.xlsx" : "Compras.xlsx";
        return D.findFolder(DATA_FOLDERS[kind], true).then(function(folderId){
          return modelFile(name).then(function(buf){ return { folderId:folderId, name:name, bytes:buf }; });
        });
      }
      if (D.isNativeSheet(file) || !/\.xlsx$/i.test(file.name))
        throw new Error("o ficheiro " + file.name + " não é um Excel (.xlsx). Converte-o para .xlsx ou altera-o na Drive");
      return D.download(file).then(function(buf){ return { folderId:file.folderId, name:file.name, bytes:buf }; });
    }).then(function(f){
      return list.reduce(function(p, o){
        return p.then(function(bytes){
          return window.QuadroExcel.setMonthValue(bytes, o).then(function(out){
            return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
          });
        });
      }, Promise.resolve(f.bytes)).then(function(bytes){ return D.upload(f.folderId, f.name, bytes); });
    });
  }

  function openSalesEdit(focusBrand){
    if (!driveReady()){ if (window.QuadroDrive) window.QuadroDrive.connect(); return; }
    salesEditMonth = homeMonth || todayStr().slice(0, 7);
    salesEditBrands = [];
    switchView("salesEdit");
    var target = focusBrand
      ? document.querySelector('#salesEditBrands input[data-brand="' + CSS.escape(focusBrand) + '"]')
      : document.getElementById("salesEditSale");
    if (target && !target.disabled) target.focus();
    window.scrollTo(0, 0);
  }

  function salesEditRow(brand, value, readOnly){
    var row = el("div", "sales-edit-row");
    var id = "salesEditBrand" + Math.random().toString(36).slice(2, 8);
    var label = el("label", "sales-edit-brand");
    label.htmlFor = id;
    label.textContent = brand;
    var input = el("input", "sales-edit-input mono");
    input.type = "text"; input.id = id; input.inputMode = "decimal"; input.placeholder = "0,00";
    input.autocomplete = "off";
    input.dataset.brand = brand;
    input.dataset.orig = amountForInput(value);
    input.value = input.dataset.orig;
    input.disabled = readOnly;
    row.appendChild(label);
    row.appendChild(input);
    return row;
  }

  function renderSalesEdit(){
    var ym = salesEditMonth;
    var readOnly = !editableMonth(ym);
    document.getElementById("salesEditMonthLabel").textContent = monthLabel(ym);
    var ro = document.getElementById("salesEditReadOnly");
    ro.hidden = !readOnly;
    ro.textContent = driveReady()
      ? "Só dá para alterar os meses de " + todayStr().slice(0, 4) + ": o Excel tem uma coluna por cada mês do ano atual."
      : "Liga a tua Google Drive para registar compras e vendas.";
    var sale = document.getElementById("salesEditSale");
    sale.dataset.orig = amountForInput(mySales[ym]);
    sale.value = sale.dataset.orig;
    sale.disabled = readOnly;
    var monthData = salesData[ym] || {};
    var brands = brandList();
    salesEditBrands.forEach(function(b){
      if (!brands.some(function(x){ return x.toLowerCase() === b.toLowerCase(); })) brands.push(b);
    });
    var list = document.getElementById("salesEditBrands");
    list.innerHTML = "";
    brands.forEach(function(b){
      var entry = monthData[findBrandKey(monthData, b)];
      list.appendChild(salesEditRow(b, entry ? entry.compra : null, readOnly));
    });
    document.getElementById("salesEditAdd").hidden = readOnly;
    document.getElementById("salesEditSaveBtn").disabled = readOnly;
    setSalesEditMessage("", false);
  }

  function setSalesEditMessage(text, isError){
    var m = document.getElementById("salesEditMessage");
    m.hidden = !text;
    m.textContent = text || "";
    m.classList.toggle("field-error", !!isError);
    m.classList.toggle("hint", !isError);
  }

  function salesEditInputs(){
    return [document.getElementById("salesEditSale")]
      .concat(Array.prototype.slice.call(document.querySelectorAll("#salesEditBrands input")));
  }
  function salesEditDirty(){
    return salesEditInputs().some(function(i){ return !i.disabled && i.value.trim() !== i.dataset.orig; });
  }
  function leaveSalesEdit(then){
    if (salesEditDirty() && !window.confirm("Há valores por gravar. Sair sem gravar?")) return false;
    salesEditInputs().forEach(function(i){ i.value = i.dataset.orig; }); // discarded: don't ask again
    then();
    return true;
  }

  function addSalesEditBrand(){
    var input = document.getElementById("salesEditNewBrand");
    var name = input.value.trim().replace(/\s+/g, " ");
    if (!name) { input.focus(); return; }
    var existing = document.querySelector('#salesEditBrands input[data-brand="' + CSS.escape(name) + '"]') ||
      Array.prototype.filter.call(document.querySelectorAll("#salesEditBrands input"), function(i){
        return i.dataset.brand.toLowerCase() === name.toLowerCase();
      })[0];
    input.value = "";
    if (existing){ existing.focus(); return; }
    salesEditBrands.push(name);
    var row = salesEditRow(name, null, false);
    row.classList.add("is-new");
    document.getElementById("salesEditBrands").appendChild(row);
    row.querySelector("input").focus();
  }

  function saveSalesEdit(){
    var ym = salesEditMonth, month = parseInt(ym.slice(5), 10);
    var changes = { venda:[], compra:[] }, bad = null;
    salesEditInputs().forEach(function(i){
      i.classList.remove("is-invalid");
      var text = i.value.trim();
      if (i.disabled || text === i.dataset.orig) return;
      var value = text === "" ? null : parseFileAmount(text);
      if (text !== "" && (value === null || value < 0)){ i.classList.add("is-invalid"); bad = bad || i; return; }
      if (i.id === "salesEditSale") changes.venda.push({ kind:"venda", month:month, value:value });
      else changes.compra.push({ kind:"compra", label:i.dataset.brand, month:month, value:value });
    });
    if (bad){ setSalesEditMessage("Valor inválido: " + bad.value + ". Usa só números, por exemplo 1.234,56.", true); bad.focus(); return; }
    var kinds = ["venda", "compra"].filter(function(k){ return changes[k].length; });
    if (!kinds.length){ switchView("home"); return; }
    var btn = document.getElementById("salesEditSaveBtn");
    btn.disabled = true;
    setSalesEditMessage("A gravar no Excel…", false);
    var failed = [];
    folderWrite = folderWrite.then(function(){
      return kinds.reduce(function(p, k){
        return p.then(function(){ return writeFolderValues(k, changes[k]); }).then(function(){
          changes[k].forEach(function(o){
            if (k === "venda") mySales[ym] = o.value;
            else {
              salesData[ym] = salesData[ym] || {};
              salesData[ym][findBrandKey(salesData[ym], o.label) || o.label] = { compra:o.value };
            }
          });
          setHomeImportStatus(k, "", false);
          // Saved: these fields are no longer "unsaved".
          salesEditInputs().forEach(function(i){
            if ((k === "venda") === (i.id === "salesEditSale")) i.dataset.orig = i.value.trim();
          });
        }, function(e){
          if (e && e.notConnected) updateDriveBanner();
          failed.push("Excel de " + KIND_LABEL[k] + ": " + (e && e.message ? e.message : e));
        });
      }, Promise.resolve());
    }).then(function(){
      btn.disabled = false;
      if (currentView !== "salesEdit") return;
      if (failed.length){
        // What was saved is now the starting point; the rest stays on the page to try again.
        setSalesEditMessage("Não foi possível gravar — " + failed.join("; ") + ".", true);
        return;
      }
      switchView("home");
    });
  }

  function shiftHomeMonth(delta){
    var parts = homeMonth.split("-");
    var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1 + delta, 1);
    homeMonth = d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0");
    renderHome();
  }

  function renderHome(){
    try { renderClientMap(); } catch(e){ console.error("mapa falhou", e); }
    try { renderAgenda(); } catch(e){ console.error("agenda falhou", e); }
    try { renderVisits(); } catch(e){ console.error("plano de visitas falhou", e); }
    if (!homeMonth) homeMonth = todayStr().slice(0,7);
    var brands = brandList();

    document.getElementById("homeMonthLabel").textContent = monthLabel(homeMonth);
    var monthData = salesData[homeMonth] || {};

    // My own sales value for the month (from the sales Excel).
    var sale = mySales[homeMonth];
    var hasSale = sale !== null && sale !== undefined;
    document.getElementById("homeSaleValue").textContent = hasSale ? formatCurrency(sale) : "—";
    document.getElementById("homeSaleHint").textContent = hasSale
      ? "As minhas vendas em " + monthLabel(homeMonth)
      : (driveReady() ? "Sem valor de venda para este mês" : DRIVE_HINT);
    // Values can be entered for the months of the current year (the Excel has one column per month).
    var editable = editableMonth(homeMonth);
    var saleEdit = document.getElementById("homeSaleEditBtn");
    saleEdit.hidden = !editable;
    saleEdit.textContent = hasSale ? "Alterar valor de venda" : "+ Registar valor de venda";
    document.getElementById("homePurchaseAddBtn").hidden = !editable;
    document.getElementById("homePurchaseEditHint").hidden = !editable;

    var rows = brands.map(function(b){
      var entry = monthData[findBrandKey(monthData, b)];
      return { brand:b, compra:(entry && entry.compra != null) ? entry.compra : null };
    });
    var totalBuy = 0, brandsWithBuy = 0, maxBuy = 0;
    rows.forEach(function(r){
      if (r.compra === null) return;
      totalBuy += r.compra;
      brandsWithBuy++;
      if (r.compra > maxBuy) maxBuy = r.compra;
    });
    document.getElementById("homePurchaseValue").textContent = brandsWithBuy ? formatCurrency(totalBuy) : "—";
    document.getElementById("homePurchaseHint").textContent = brandsWithBuy
      ? "Soma de " + brandsWithBuy + " marca(s) em " + monthLabel(homeMonth)
      : (driveReady() ? "Sem valores de compra para este mês" : DRIVE_HINT);

    // Brands with a value first (largest first), then the ones without a value.
    rows.sort(function(a, b){
      if (a.compra === null && b.compra === null) return 0;
      if (a.compra === null) return 1;
      if (b.compra === null) return -1;
      return b.compra - a.compra;
    });
    var list = document.getElementById("homeBrandList");
    list.innerHTML = "";
    // Per-brand purchases come from the Drive's Compras folder: hide the empty card until connected.
    list.parentNode.hidden = !driveReady();
    rows.forEach(function(r){
      var li = el("li", "home-brand-row" + (r.compra === null ? " is-empty" : ""));
      var name = el("span", "home-brand-name");
      name.textContent = r.brand;
      var bar = el("span", "home-brand-bar");
      var fill = el("span", "home-brand-bar-fill");
      fill.style.width = (r.compra !== null && maxBuy > 0 ? Math.max(2, Math.round(r.compra / maxBuy * 100)) : 0) + "%";
      bar.appendChild(fill);
      var value = el(editable ? "button" : "span", "home-brand-value mono");
      value.textContent = r.compra !== null ? formatCurrency(r.compra) : "—";
      if (editable){
        value.type = "button";
        value.title = "Alterar as compras de " + r.brand + " em " + monthLabel(homeMonth);
        value.addEventListener("click", function(){ openSalesEdit(r.brand); });
      }
      li.appendChild(name);
      li.appendChild(bar);
      li.appendChild(value);
      list.appendChild(li);
    });
  }

  function render(){
    var isHome = currentView === "home";
    var isClients = currentView === "clients";
    var isSalesEdit = currentView === "salesEdit";
    document.getElementById("filters").hidden = isHome || isClients || isSalesEdit;
    document.getElementById("homeView").hidden = !isHome;
    document.getElementById("clientsView").hidden = !isClients;
    document.getElementById("salesEditView").hidden = !isSalesEdit;
    document.getElementById("newItemBtn").hidden = isSalesEdit;
    if (isHome || isClients || isSalesEdit){
      document.getElementById("taskQuickAdd").hidden = true;
      document.getElementById("board").hidden = true;
      document.getElementById("meetingsView").hidden = true;
      document.getElementById("projectsView").hidden = true;
      document.getElementById("expensesView").hidden = true;
      if (isHome) renderHome(); else if (isSalesEdit) renderSalesEdit(); else renderClientsList();
      return;
    }
    renderFilters();
    document.getElementById("taskQuickAdd").hidden = currentView !== "tasks";
    document.getElementById("board").hidden = currentView !== "tasks";
    document.getElementById("meetingsView").hidden = currentView !== "meetings";
    document.getElementById("projectsView").hidden = currentView !== "projects";
    document.getElementById("expensesView").hidden = currentView !== "expenses";
    if (currentView === "tasks") renderBoard();
    else if (currentView === "meetings") renderMeetingsList();
    else if (currentView === "projects") renderProjectsList();
    else renderExpensesList();
  }

  function renderFilters(){
    var wrap = document.getElementById("filters");
    wrap.innerHTML = "";
    var map = currentMap();

    var clientIds = Object.keys(clients).sort(function(a,b){ return (clients[a].order||0) - (clients[b].order||0); });

    var allChip = el("button", "chip" + (activeClientFilter===null ? " active" : ""));
    allChip.innerHTML = "Todos <span class=\"count mono\">" + Object.keys(map).length + "</span>";
    allChip.addEventListener("click", function(){ activeClientFilter = null; render(); });
    wrap.appendChild(allChip);

    clientIds.forEach(function(cid){
      var count = 0;
      for (var id in map) if (map[id].clientId === cid) count++;
      var chip = el("button", "chip" + (activeClientFilter===cid ? " active" : ""));
      var dot = el("span", "dot"); dot.style.background = clients[cid].color;
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(clients[cid].name));
      chip.appendChild(el("span", "count mono", String(count)));
      chip.addEventListener("click", function(){
        activeClientFilter = (activeClientFilter === cid) ? null : cid;
        render();
      });
      wrap.appendChild(chip);
    });

  }

  function visibleIds(){
    var map = currentMap();
    return Object.keys(map).filter(function(id){
      return activeClientFilter === null || map[id].clientId === activeClientFilter;
    });
  }

  // ---------- tasks: compact list grouped by status ----------
  var STATUS_NEXT = { todo:"doing", doing:"done", done:"todo" };
  var STATUS_ICON = { todo:"", doing:"", done:"✓" };
  var flashTaskId = null; // row to highlight after it was added or moved
  var doneCollapsed = true;
  try { doneCollapsed = localStorage.getItem("qt_tasks_done_open") !== "1"; } catch(e){}

  // How the list is organised: "status" (A Fazer / Em Curso / Concluído) or "client".
  var taskGrouping = "status";
  var showDoneByClient = false;
  var collapsedClients = {}; // client id ("none" = sem cliente) → true when its group is closed
  try {
    taskGrouping = localStorage.getItem("qt_tasks_grouping") === "client" ? "client" : "status";
    showDoneByClient = localStorage.getItem("qt_tasks_show_done") === "1";
    collapsedClients = JSON.parse(localStorage.getItem("qt_tasks_collapsed_clients") || "{}") || {};
  } catch(e){}
  function saveTaskViewPrefs(){
    try {
      localStorage.setItem("qt_tasks_grouping", taskGrouping);
      localStorage.setItem("qt_tasks_show_done", showDoneByClient ? "1" : "0");
      localStorage.setItem("qt_tasks_collapsed_clients", JSON.stringify(collapsedClients));
    } catch(e){}
  }
  function renderTaskToolbar(){
    Array.prototype.forEach.call(document.querySelectorAll("#taskGroupingSeg button"), function(b){
      b.classList.toggle("active", b.dataset.val === taskGrouping);
      b.setAttribute("aria-pressed", b.dataset.val === taskGrouping ? "true" : "false");
    });
    var showDone = document.getElementById("taskShowDone");
    showDone.checked = showDoneByClient;
    showDone.parentNode.hidden = taskGrouping !== "client";
  }

  function sortedIdsForStatus(statusId, ids){
    var list = ids.filter(function(id){ return tasks[id].status === statusId; });
    if (statusId === "done"){
      // Most recently finished first.
      return list.sort(function(a,b){ return (tasks[b].updatedAt||0) - (tasks[a].updatedAt||0); });
    }
    return list.sort(function(a,b){
      var ta = tasks[a], tb = tasks[b];
      var pa = PRIORITY_ORDER[ta.priority] != null ? PRIORITY_ORDER[ta.priority] : 1;
      var pb = PRIORITY_ORDER[tb.priority] != null ? PRIORITY_ORDER[tb.priority] : 1;
      if (pa !== pb) return pa - pb;
      var da = ta.due || "9999-99-99", db2 = tb.due || "9999-99-99";
      if (da !== db2) return da < db2 ? -1 : 1;
      return (ta.createdAt||0) - (tb.createdAt||0);
    });
  }

  function renderBoard(){
    renderTaskToolbar();
    if (taskGrouping === "client") renderBoardByClient();
    else renderBoardByStatus();
    flashTaskId = null;
  }

  // One group per client (in the client order), "Sem cliente" last. Inside a group:
  // Em Curso first, then A Fazer, then (optionally) Concluído. Drag a row onto another
  // client's group to move it to that client.
  var STATUS_ORDER_IN_CLIENT = { doing:0, todo:1, done:2 };
  function renderBoardByClient(){
    var board = document.getElementById("board");
    board.innerHTML = "";
    var visIds = visibleIds();
    var clientIds = Object.keys(clients).sort(function(a,b){ return (clients[a].order||0) - (clients[b].order||0); });
    clientIds.push(null);

    var shown = 0;
    clientIds.forEach(function(cid){
      var key = cid || "none";
      var all = visIds.filter(function(id){ return (tasks[id].clientId || null) === cid || (cid === null && !clients[tasks[id].clientId]); });
      var open = all.filter(function(id){ return tasks[id].status !== "done"; });
      var doneCount = all.length - open.length;
      var ids = showDoneByClient ? all : open;
      if (!ids.length && !(activeClientFilter && activeClientFilter === cid)) return; // hide clients with nothing to show
      shown++;
      ids = ids.slice().sort(function(a, b){
        var sa = STATUS_ORDER_IN_CLIENT[tasks[a].status], sb = STATUS_ORDER_IN_CLIENT[tasks[b].status];
        if (sa !== sb) return sa - sb;
        var order = sortedIdsForStatus(tasks[a].status, [a, b]);
        return order[0] === a ? -1 : 1;
      });

      var collapsed = !!collapsedClients[key];
      var group = el("section", "task-group task-group-client" + (collapsed ? " is-collapsed" : ""));
      var color = cid ? clientColor(cid) : null;
      if (color) group.style.setProperty("--client-color", color);
      var head = el("button", "task-group-head");
      head.type = "button";
      head.setAttribute("aria-expanded", collapsed ? "false" : "true");
      var dot = el("span", "client-dot");
      dot.style.background = color || "var(--text-faint)";
      head.appendChild(dot);
      var name = el("span", "task-group-title task-group-client-name");
      name.textContent = cid ? clients[cid].name : "Sem cliente";
      head.appendChild(name);
      head.appendChild(el("span", "column-count mono", String(open.length)));
      if (doneCount){
        var doneInfo = el("span", "task-group-done-info");
        doneInfo.textContent = doneCount + (doneCount === 1 ? " concluída" : " concluídas");
        head.appendChild(doneInfo);
      }
      head.appendChild(el("span", "task-group-chevron", collapsed ? "▸" : "▾"));
      head.addEventListener("click", function(){
        if (collapsedClients[key]) delete collapsedClients[key]; else collapsedClients[key] = true;
        saveTaskViewPrefs();
        renderBoard();
      });
      group.appendChild(head);

      group.addEventListener("dragover", function(e){ if (dragTaskId){ e.preventDefault(); group.classList.add("drag-over"); } });
      group.addEventListener("dragleave", function(e){ if (!group.contains(e.relatedTarget)) group.classList.remove("drag-over"); });
      group.addEventListener("drop", function(e){
        e.preventDefault();
        group.classList.remove("drag-over");
        if (dragTaskId) setTaskClient(dragTaskId, cid);
      });

      if (!collapsed){
        var list = el("div", "task-list");
        if (!ids.length) list.appendChild(el("div", "task-empty", "Sem tarefas por fazer."));
        ids.forEach(function(id){ list.appendChild(renderTaskRow(id, true)); });
        group.appendChild(list);
      }
      board.appendChild(group);
    });
    if (!shown){
      board.appendChild(el("div", "task-empty task-empty-all", showDoneByClient ? "Ainda não há tarefas." : "Nada por fazer. Escreve uma tarefa acima."));
    }
  }

  function renderBoardByStatus(){
    var board = document.getElementById("board");
    board.innerHTML = "";
    var visIds = visibleIds();

    STATUSES.forEach(function(status){
      var ids = sortedIdsForStatus(status.id, visIds);
      var collapsible = status.id === "done";
      var collapsed = collapsible && doneCollapsed;

      var group = el("section", "task-group task-group-" + status.id + (collapsed ? " is-collapsed" : ""));
      var head = el(collapsible ? "button" : "div", "task-group-head");
      if (collapsible){
        head.type = "button";
        head.setAttribute("aria-expanded", collapsed ? "false" : "true");
        head.addEventListener("click", function(){
          doneCollapsed = !doneCollapsed;
          try { localStorage.setItem("qt_tasks_done_open", doneCollapsed ? "0" : "1"); } catch(e){}
          renderBoard();
        });
      }
      head.appendChild(el("span", "task-group-title", status.label));
      head.appendChild(el("span", "column-count mono", String(ids.length)));
      if (collapsible) head.appendChild(el("span", "task-group-chevron", collapsed ? "▸" : "▾"));
      group.appendChild(head);

      // Drag a row onto another group to change its status (mouse; on touch use the status button).
      group.addEventListener("dragover", function(e){ if (dragTaskId){ e.preventDefault(); group.classList.add("drag-over"); } });
      group.addEventListener("dragleave", function(e){ if (!group.contains(e.relatedTarget)) group.classList.remove("drag-over"); });
      group.addEventListener("drop", function(e){
        e.preventDefault();
        group.classList.remove("drag-over");
        if (dragTaskId) setTaskStatus(dragTaskId, status.id);
      });

      if (!collapsed){
        var list = el("div", "task-list");
        if (ids.length === 0) list.appendChild(el("div", "task-empty", status.id === "todo" ? "Nada por fazer. Escreve uma tarefa acima." : "Sem tarefas."));
        ids.forEach(function(id){ list.appendChild(renderTaskRow(id)); });
        group.appendChild(list);
      }
      board.appendChild(group);
    });
    flashTaskId = null;
  }

  function renderTaskRow(id, inClientGroup){
    var t = tasks[id];
    var row = el("div", "task-row task-" + t.status + (id === flashTaskId ? " flash" : ""));
    row.draggable = true;
    var color = clientColor(t.clientId);
    if (color) row.style.setProperty("--client-color", color);

    var statusLabel = (STATUSES.filter(function(s){ return s.id === t.status; })[0] || {}).label || "";
    var nextLabel = (STATUSES.filter(function(s){ return s.id === STATUS_NEXT[t.status]; })[0] || {}).label || "";
    var statusBtn = el("button", "task-status status-" + t.status);
    statusBtn.type = "button";
    statusBtn.textContent = STATUS_ICON[t.status] || "";
    statusBtn.title = statusLabel + " — clica para passar a " + nextLabel;
    statusBtn.setAttribute("aria-label", statusBtn.title);
    statusBtn.addEventListener("click", function(e){
      e.stopPropagation();
      setTaskStatus(id, STATUS_NEXT[t.status] || "todo");
    });
    row.appendChild(statusBtn);

    var main = el("div", "task-row-main");
    var title = el("div", "task-title");
    title.textContent = t.title;
    main.appendChild(title);
    var subParts = [];
    var cname = inClientGroup ? null : clientName(t.clientId);
    if (cname) subParts.push(cname);
    if (t.projectId && projects[t.projectId]) subParts.push("Projeto: " + projects[t.projectId].name);
    if (t.meetingId && meetings[t.meetingId]) subParts.push("Reunião: " + meetings[t.meetingId].title);
    if (REPEAT_LABEL[t.repeat] && t.status !== "done") subParts.push("↻ " + REPEAT_LABEL[t.repeat]);
    if (t.points && t.points.length){
      var doneCount = t.points.filter(function(p){ return p.done; }).length;
      subParts.push(doneCount + "/" + t.points.length + " pontos");
    }
    if (t.notes) subParts.push(String(t.notes).split(/\r?\n/)[0]);
    if (subParts.length){
      var sub = el("div", "task-sub");
      if (color && cname){ var dot = el("span", "client-dot"); dot.style.background = color; sub.appendChild(dot); }
      sub.appendChild(document.createTextNode(subParts.join(" · ")));
      main.appendChild(sub);
    }
    row.appendChild(main);

    var side = el("div", "task-side");
    var dueInfo = t.status === "done" ? null : formatDue(t.due);
    if (dueInfo){
      var due = el("span", "due mono " + dueInfo.cls);
      due.textContent = dueInfo.text;
      side.appendChild(due);
    }
    if (t.priority && t.priority !== "media" && t.status !== "done"){
      var prio = el("span", "priority-badge priority-" + t.priority);
      prio.textContent = PRIORITY_LABEL[t.priority];
      side.appendChild(prio);
    }
    row.appendChild(side);

    row.addEventListener("click", function(){ openTaskModal(id); });
    row.addEventListener("dragstart", function(){ dragTaskId = id; row.classList.add("dragging"); });
    row.addEventListener("dragend", function(){ dragTaskId = null; row.classList.remove("dragging"); });
    return row;
  }

  // ---------- quick add: "Ligar ao João amanhã !alta @Cliente" ----------
  var WEEKDAYS = ["domingo","segunda","terca","quarta","quinta","sexta","sabado"];
  function plainWord(s){ return String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); }
  function dateStr(d){ return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0"); }

  // Returns a due date for a word ("hoje", "amanhã", "sexta-feira", "sábado", "25/11", "25/11/2026"), else null.
  function dueFromWord(word){
    var w = plainWord(word).replace(/[,.;]$/, "");
    var today = new Date(); today.setHours(0,0,0,0);
    if (w === "hoje") return dateStr(today);
    if (w === "amanha"){ today.setDate(today.getDate() + 1); return dateStr(today); }
    var m = w.match(/^(segunda|terca|quarta|quinta|sexta)-feira$/) || w.match(/^(sabado|domingo)$/);
    if (m){
      var target = WEEKDAYS.indexOf(m[1]);
      var diff = (target - today.getDay() + 7) % 7 || 7; // always the next one, never today
      today.setDate(today.getDate() + diff);
      return dateStr(today);
    }
    m = w.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/);
    if (m){
      var day = parseInt(m[1], 10), month = parseInt(m[2], 10);
      var year = m[3] ? parseInt(m[3], 10) : today.getFullYear();
      if (year < 100) year += 2000;
      var d = new Date(year, month - 1, day);
      if (d.getMonth() !== month - 1 || d.getDate() !== day) return null; // e.g. 31/02
      if (!m[3] && d < today) d.setFullYear(year + 1); // "05/01" in December → next year
      return dateStr(d);
    }
    return null;
  }

  function clientFromWord(word){
    var w = plainWord(word.slice(1));
    if (!w) return null;
    var ids = Object.keys(clients);
    for (var i = 0; i < ids.length; i++){
      if (plainWord(clients[ids[i]].name).replace(/\s+/g, "").indexOf(w) === 0) return ids[i];
    }
    return null;
  }

  function parseQuickTask(text){
    var out = { title:"", priority:"media", due:"", clientId:activeClientFilter || null };
    var rest = [];
    String(text).trim().split(/\s+/).forEach(function(word){
      var w = plainWord(word);
      var p = w.match(/^!(alta|media|baixa|a|m|b)$/);
      if (p){ out.priority = { a:"alta", m:"media", b:"baixa" }[p[1]] || p[1]; return; }
      if (word.charAt(0) === "@" && word.length > 1){
        var cid = clientFromWord(word);
        if (cid){ out.clientId = cid; out.clientExplicit = true; return; }
      }
      if (!out.due){
        var due = dueFromWord(word);
        if (due){ out.due = due; return; }
      }
      rest.push(word);
    });
    out.title = rest.join(" ");
    return out;
  }

  // Shortcuts typed in the title of a NEW task ("Ligar ao João amanhã !alta @cliente"):
  // a live hint under the title, and when leaving the title the prazo/prioridade/cliente
  // fields are filled in and the shortcut words are removed from the title.
  function renderQuickPreview(){
    var preview = document.getElementById("taskQuickPreview");
    var value = document.getElementById("taskTitle").value;
    if (editingTaskId){ preview.hidden = true; return; }
    preview.hidden = false;
    var q = parseQuickTask(value);
    var parts = [];
    if (q.due) parts.push("Prazo: " + (formatDue(q.due) || {}).text);
    if (q.priority !== "media") parts.push("Prioridade: " + PRIORITY_LABEL[q.priority]);
    if (q.clientExplicit) parts.push("Cliente: " + clientName(q.clientId));
    preview.textContent = parts.length
      ? parts.join(" · ")
      : "Atalhos: hoje · amanhã · sexta-feira · 25/11 · !alta · !baixa · @cliente";
    preview.classList.toggle("has-parts", parts.length > 0);
  }

  function applyTitleShortcuts(){
    if (editingTaskId) return;
    var titleInput = document.getElementById("taskTitle");
    var q = parseQuickTask(titleInput.value);
    if (!q.due && q.priority === "media" && !q.clientExplicit) return;
    titleInput.value = q.title;
    if (q.due) document.getElementById("taskDue").value = q.due;
    if (q.priority !== "media") setSegValue("prioritySeg", q.priority);
    if (q.clientExplicit){
      document.getElementById("taskClient").value = q.clientId;
      document.getElementById("taskClientError").hidden = true;
      document.getElementById("taskNewClientRow").hidden = true;
      populateTaskProjectSelect(document.getElementById("taskProject").value);
    }
    renderQuickPreview();
  }

  function openNewTaskFromList(){
    openTaskModal(null, "todo");
  }

  // ---------- meetings list ----------
  function renderMeetingsList(){
    var wrap = document.getElementById("meetingsList");
    wrap.innerHTML = "";
    var today = todayStr();
    Array.prototype.forEach.call(document.querySelectorAll("#meetingsKindSeg button"), function(b){ b.classList.toggle("active", b.dataset.val === meetingsKind); });
    var ids = visibleIds().filter(function(id){ return meetingsKind === "all" || meetingKindOf(meetings[id]) === meetingsKind; });
    if (ids.length === 0){ wrap.appendChild(el("div", "empty-hint", meetingsKind === "all" ? "Sem reuniões registadas ainda." : "Nada deste tipo.")); return; }
    function when(id){ var m = meetings[id]; return (m.date || "0000-00-00") + " " + (validTime(m.time) ? m.time : "99:99"); }
    function upcoming(id){ var m = meetings[id]; return validIso(m.date) && m.date >= today && !(m.visit && m.visit.done); }
    var next = ids.filter(upcoming).sort(function(a, b){ return when(a) < when(b) ? -1 : (when(a) > when(b) ? 1 : 0); });
    var past = ids.filter(function(id){ return !upcoming(id); }).sort(function(a, b){
      if (when(a) !== when(b)) return when(a) < when(b) ? 1 : -1;
      return (meetings[b].createdAt||0) - (meetings[a].createdAt||0);
    });
    [["Próximas", next, "meetings-next"], ["Histórico", past, "meetings-past"]].forEach(function(g){
      if (!g[1].length) return;
      var head = el("h3", "meetings-group " + g[2]); head.textContent = g[0] + " · " + g[1].length;
      wrap.appendChild(head);
      g[1].forEach(function(id){ wrap.appendChild(renderMeetingRow(id)); });
    });
  }

  function renderMeetingRow(id){
    var m = meetings[id];
    var row = el("div", "meeting-row");
    row.appendChild(el("div", "meeting-row-date mono", formatDateShort(m.date) + (validTime(m.time) ? " · " + m.time : "")));
    var main = el("div", "meeting-row-main");
    main.appendChild(el("div", "meeting-row-title", escapeHtml(m.title)));
    var sub = el("div", "meeting-row-sub");
    var color = clientColor(m.clientId);
    if (color){ var dot = el("span", "client-dot"); dot.style.background = color; sub.appendChild(dot); }
    sub.appendChild(document.createTextNode(clientName(m.clientId) || "Sem cliente"));
    main.appendChild(sub);
    row.appendChild(main);
    if (m.trial) row.appendChild(el("div", "meeting-row-badge trial-badge" + (m.trial.complete ? " is-done" : ""), m.trial.complete ? "Ensaio" : "Ensaio incompleto"));
    if (m.visit) row.appendChild(el("div", "meeting-row-badge visit-badge" + (m.visit.done ? " is-done" : ""), m.visit.done ? "Visita feita" : "Visita planeada"));
    var pending = pendingActionCount(id);
    if (pending > 0){
      row.appendChild(el("div", "meeting-row-badge", pending + " ação" + (pending > 1 ? "ões" : "") + " pendente" + (pending > 1 ? "s" : "")));
    }
    row.addEventListener("click", function(){ openMeetingModal(id); });
    return row;
  }

  // ---------- projects list ----------
  function renderProjectsList(){
    var wrap = document.getElementById("projectsList");
    wrap.innerHTML = "";
    var ids = visibleIds().sort(function(a,b){
      var pa = PROJECT_STATUS_ORDER[projects[a].status] != null ? PROJECT_STATUS_ORDER[projects[a].status] : 1;
      var pb = PROJECT_STATUS_ORDER[projects[b].status] != null ? PROJECT_STATUS_ORDER[projects[b].status] : 1;
      if (pa !== pb) return pa - pb;
      return (projects[b].updatedAt||0) - (projects[a].updatedAt||0);
    });
    if (ids.length === 0){ wrap.appendChild(el("div", "empty-hint", "Sem projetos registados ainda.")); return; }
    ids.forEach(function(id){ wrap.appendChild(renderProjectBlock(id)); });
  }

  function renderProjectRow(id){
    var p = projects[id];
    var row = el("div", "project-row");
    var main = el("div", "project-row-main");
    main.appendChild(el("div", "project-row-title", escapeHtml(p.name)));
    var sub = el("div", "project-row-sub");
    var color = clientColor(p.clientId);
    if (color){ var dot = el("span", "client-dot"); dot.style.background = color; sub.appendChild(dot); }
    sub.appendChild(document.createTextNode(clientName(p.clientId) || "Sem cliente"));
    main.appendChild(sub);
    row.appendChild(main);

    var sum = scheduleSummary(p);
    if (sum){
      var sched = el("div", "project-row-schedule");
      var prog = el("span", "project-progress");
      var bar = el("span", "project-progress-bar");
      var fill = el("span", "project-progress-fill"); fill.style.width = Math.round(sum.done / sum.total * 100) + "%";
      bar.appendChild(fill); prog.appendChild(bar);
      prog.appendChild(el("span", "mono", sum.done + "/" + sum.total + " etapas"));
      sched.appendChild(prog);
      if (sum.next){
        var nx = el("span", "project-next state-" + sum.state.cls);
        nx.textContent = "Próximo prazo: " + shortDate(sum.next.due) + " · " + sum.next.name + (sum.state.cls === "late" ? " (atrasado)" : "");
        sched.appendChild(nx);
      } else {
        sched.appendChild(el("span", "project-next state-done", "Todas as etapas entregues"));
      }
      main.appendChild(sched);
    }

    var docCount = (p.documents || []).length;
    if (docCount > 0) row.appendChild(el("div", "project-row-docs mono", docCount + " doc" + (docCount > 1 ? "s" : "")));

    row.appendChild(el("div", "project-status-badge project-status-" + (p.status || "ativo"), PROJECT_STATUS_LABEL[p.status] || "Ativo"));
    row.addEventListener("click", function(){ openProjectModal(id); });
    return row;
  }

  // ---------- project schedule (cronograma) ----------
  // project.schedule = [{ id, name, start:"AAAA-MM-DD", due:"AAAA-MM-DD", done:bool, doneAt:"AAAA-MM-DD"|"" }]
  var scheduleDraft = [];

  function dayNumber(iso){ var p = iso.split("-").map(Number); return Date.UTC(p[0], p[1] - 1, p[2]) / 86400000; }
  function daysBetween(a, b){ return dayNumber(b) - dayNumber(a); }
  function shortDate(iso){
    if (!iso) return "—";
    var p = iso.split("-").map(Number);
    return p[2] + " " + MONTHS[p[1] - 1] + (String(p[0]) !== todayStr().slice(0, 4) ? " " + p[0] : "");
  }
  // State of a stage: label + css class ("done", "late", "soon", "planned").
  function stepState(s){
    var today = todayStr();
    if (s.done){
      var late = s.doneAt && s.due && s.doneAt > s.due;
      return { cls: late ? "done-late" : "done", text: "Entregue" + (s.doneAt ? " a " + shortDate(s.doneAt) : "") + (late ? " (com atraso)" : "") };
    }
    var d = daysBetween(today, s.due);
    if (d < 0) return { cls:"late", text:"Atrasado " + (-d) + (d === -1 ? " dia" : " dias") };
    if (d === 0) return { cls:"soon", text:"Entrega hoje" };
    if (d <= 7) return { cls:"soon", text:"Faltam " + d + (d === 1 ? " dia" : " dias") };
    return { cls:"planned", text:"Faltam " + d + " dias" };
  }
  function sortedSteps(list){
    return list.slice().sort(function(a, b){
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return (a.start || "") < (b.start || "") ? -1 : 1;
    });
  }

  function renderSchedule(){
    renderScheduleList();
    renderScheduleChart();
  }

  function renderScheduleList(){
    var list = document.getElementById("scheduleList");
    list.innerHTML = "";
    if (!scheduleDraft.length){
      list.appendChild(el("div", "hint", "Sem etapas. Escreve a ação, o início e o prazo de entrega, e carrega Adicionar."));
      return;
    }
    sortedSteps(scheduleDraft).forEach(function(s){
      var st = stepState(s);
      var row = el("div", "schedule-step step-" + st.cls);
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = !!s.done;
      cb.setAttribute("aria-label", "Etapa concluída");
      cb.addEventListener("change", function(){
        s.done = cb.checked;
        s.doneAt = cb.checked ? todayStr() : "";
        renderSchedule();
      });
      row.appendChild(cb);

      var main = el("div", "schedule-step-main");
      var name = el("div", "schedule-step-name"); name.textContent = s.name; main.appendChild(name);
      var dates = el("div", "schedule-step-dates");
      function dateInput(key, label){
        var input = document.createElement("input");
        input.type = "date"; input.value = s[key] || "";
        input.setAttribute("aria-label", label);
        input.addEventListener("change", function(){
          if (!input.value){ input.value = s[key]; return; }
          var next = Object.assign({}, s); next[key] = input.value;
          if (next.start && next.due && next.due < next.start){
            showStepError("O prazo de entrega não pode ser antes do início.");
            input.value = s[key];
            return;
          }
          s[key] = input.value;
          hideStepError();
          renderSchedule();
        });
        return input;
      }
      dates.appendChild(dateInput("start", "Início"));
      dates.appendChild(el("span", "schedule-arrow", "→"));
      dates.appendChild(dateInput("due", "Prazo de entrega"));
      var dur = weeksLabel(s.start || s.due, s.due);
      if (dur) dates.appendChild(el("span", "schedule-duration", dur));
      main.appendChild(dates);
      row.appendChild(main);

      row.appendChild(el("span", "schedule-state state-" + st.cls, escapeHtml(st.text)));
      var rm = el("button", "icon-btn", "×");
      rm.type = "button"; rm.title = "Remover etapa"; rm.setAttribute("aria-label", "Remover etapa");
      rm.addEventListener("click", function(){
        scheduleDraft = scheduleDraft.filter(function(x){ return x.id !== s.id; });
        renderSchedule();
      });
      row.appendChild(rm);
      list.appendChild(row);
    });
  }

  // Timeline: one bar per stage from start to deadline, month ticks and a "hoje" line.
  function renderScheduleChart(){
    var box = document.getElementById("scheduleChart");
    box.innerHTML = "";
    box.hidden = !scheduleDraft.length;
    if (!scheduleDraft.length) return;
    var today = todayStr();
    var steps = sortedSteps(scheduleDraft);
    var first = steps.reduce(function(m, s){ var a = s.start || s.due; return a < m ? a : m; }, today);
    var last = steps.reduce(function(m, s){ return s.due > m ? s.due : m; }, today);
    var start = dayNumber(first) - 2, end = dayNumber(last) + 3, span = Math.max(end - start, 7);
    function pct(iso){ return ((dayNumber(iso) - start) / span * 100).toFixed(2) + "%"; }

    var axis = el("div", "schedule-axis");
    // Month starts inside the range
    var d = new Date(Date.UTC(new Date(start * 86400000).getUTCFullYear(), new Date(start * 86400000).getUTCMonth() + 1, 1));
    while (d.getTime() / 86400000 < end){
      var iso = d.toISOString().slice(0, 10);
      var tick = el("span", "schedule-tick"); tick.style.left = pct(iso);
      tick.textContent = MONTHS[d.getUTCMonth()] + (d.getUTCMonth() === 0 ? " " + d.getUTCFullYear() : "");
      axis.appendChild(tick);
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
    box.appendChild(axis);

    var rows = el("div", "schedule-rows");
    var todayLine = el("div", "schedule-today"); todayLine.style.left = pct(today);
    todayLine.appendChild(el("span", "", "hoje"));
    rows.appendChild(todayLine);
    steps.forEach(function(s){
      var st = stepState(s);
      var row = el("div", "schedule-row");
      var bar = el("div", "schedule-bar bar-" + st.cls);
      var from = s.start || s.due;
      bar.style.left = pct(from);
      bar.style.width = "calc(" + ((daysBetween(from, s.due) + 1) / span * 100).toFixed(2) + "% )";
      bar.title = s.name + " — " + shortDate(from) + " → " + shortDate(s.due) + " · " + st.text;
      var label = el("span", "schedule-bar-label"); label.textContent = s.name;
      bar.appendChild(label);
      row.appendChild(bar);
      rows.appendChild(row);
    });
    box.appendChild(rows);
  }

  function addDaysIso(iso, days){
    var p = iso.split("-").map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
  }
  // "Prazo em semanas": weeks → delivery date (from the start date), and a chosen date → weeks.
  function stepWeeksChanged(){
    var w = parseInt(document.getElementById("stepWeeks").value, 10);
    var start = document.getElementById("stepStart").value || todayStr();
    if (w > 0) document.getElementById("stepDue").value = addDaysIso(start, w * 7);
  }
  function stepDueChanged(){
    var due = document.getElementById("stepDue").value;
    var start = document.getElementById("stepStart").value || todayStr();
    var weeksEl = document.getElementById("stepWeeks");
    if (!due){ weeksEl.value = ""; return; }
    var days = daysBetween(start, due);
    // Show whole weeks only when the date is an exact number of weeks away.
    weeksEl.value = days > 0 && days % 7 === 0 ? String(days / 7) : "";
  }
  function stepStartChanged(){
    if (parseInt(document.getElementById("stepWeeks").value, 10) > 0) stepWeeksChanged();
  }
  function weeksLabel(start, due){
    var days = daysBetween(start, due) ;
    if (days <= 0) return "";
    return days % 7 === 0 ? (days / 7) + (days === 7 ? " semana" : " semanas") : days + " dias";
  }

  function showStepError(msg){ var e = document.getElementById("stepError"); e.textContent = msg; e.hidden = false; }
  function hideStepError(){ document.getElementById("stepError").hidden = true; }

  function addStepFromForm(){
    var nameEl = document.getElementById("stepName"), startEl = document.getElementById("stepStart"), dueEl = document.getElementById("stepDue");
    var name = nameEl.value.trim(), start = startEl.value || todayStr(), due = dueEl.value;
    if (!name){ showStepError("Escreve a etapa ou ação."); nameEl.focus(); return; }
    if (!due){ showStepError("Indica o prazo de entrega (data ou semanas)."); document.getElementById("stepWeeks").focus(); return; }
    if (due < start){ showStepError("O prazo de entrega não pode ser antes do início."); dueEl.focus(); return; }
    hideStepError();
    scheduleDraft.push({ id:genId(), name:name, start:start, due:due, done:false, doneAt:"" });
    nameEl.value = ""; dueEl.value = ""; document.getElementById("stepWeeks").value = "";
    startEl.value = todayStr();
    renderSchedule();
    nameEl.focus();
  }

  // Summary for the project list: progress and the next deadline.
  function scheduleSummary(p){
    var list = p.schedule || [];
    if (!list.length) return null;
    var done = list.filter(function(s){ return s.done; }).length;
    var next = sortedSteps(list.filter(function(s){ return !s.done; }))[0];
    return { done:done, total:list.length, next:next, state: next ? stepState(next) : null };
  }

  // ---------- project timeline (vertical) ----------
  // Everything with a date that belongs to a project, in order: cronograma stages, the project's
  // tasks (with their work points) and meetings (with their actions), plus a "Hoje" marker.
  var collapsedTimelines = {};
  try { collapsedTimelines = JSON.parse(localStorage.getItem("qt_project_timeline_closed") || "{}") || {}; } catch(e){}
  var TL_KIND_LABEL = { etapa:"Etapa", tarefa:"Tarefa", reuniao:"Reunião" };
  var TASK_STATUS_TEXT = { todo:"A fazer", doing:"Em curso", done:"Concluída" };

  function projectTimelineItems(pid){
    var p = projects[pid], today = todayStr(), items = [];
    (p.schedule || []).forEach(function(s){
      items.push({
        kind:"etapa", date:s.due, title:s.name, state:stepState(s),
        detail:(s.start && s.start !== s.due ? "Início " + shortDate(s.start) + " → " : "") + "Entrega " + shortDate(s.due),
        points:[], open:function(){ openProjectModal(pid); }
      });
    });
    Object.keys(tasks).forEach(function(id){
      var t = tasks[id];
      if (t.projectId !== pid) return;
      var state;
      if (t.status === "done") state = { cls:"done", text:"Concluída" };
      else if (t.due && t.due < today) state = { cls:"late", text:"Atrasada" };
      else if (t.due && daysBetween(today, t.due) <= 7) state = { cls:"soon", text:TASK_STATUS_TEXT[t.status] };
      else state = { cls:"planned", text:TASK_STATUS_TEXT[t.status] || "A fazer" };
      items.push({
        kind:"tarefa", date:t.due || null, title:t.title, state:state,
        detail:(PRIORITY_LABEL[t.priority] ? "Prioridade " + PRIORITY_LABEL[t.priority].toLowerCase() : "") + (t.due ? "" : " · sem prazo"),
        points:(t.points || []).map(function(x){ return { text:x.text, done:!!x.done }; }),
        open:function(){ openTaskModal(id); }
      });
    });
    Object.keys(meetings).forEach(function(id){
      var m = meetings[id];
      if (m.projectId !== pid) return;
      var actions = meetingActions(id);
      var pending = actions.filter(function(a){ return !a.done; }).length;
      var state = m.date && m.date > today ? { cls:"planned", text:"Agendada" }
        : (pending ? { cls:"soon", text:pending + (pending === 1 ? " ação pendente" : " ações pendentes") } : { cls:"done", text:"Realizada" });
      items.push({
        kind:"reuniao", date:m.date || null, title:m.title, state:state,
        detail:m.summary ? m.summary.split(/\r?\n/)[0] : "",
        points:actions.map(function(a){ return { text:a.text, done:!!a.done }; }),
        open:function(){ openMeetingModal(id); }
      });
    });
    items.sort(function(a, b){
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0);
    });
    return items;
  }

  function renderProjectTimeline(pid, items){
    var today = todayStr();
    var list = el("ol", "ptl");
    var todayShown = false;
    function todayMarker(){
      var li = el("li", "ptl-today");
      li.appendChild(el("span", "ptl-today-label", "Hoje · " + shortDate(today)));
      list.appendChild(li);
      todayShown = true;
    }
    items.forEach(function(it){
      if (!todayShown && (!it.date || it.date > today)) todayMarker();
      var li = el("li", "ptl-item ptl-" + it.kind + (it.date && it.date < today ? " is-past" : ""));
      var date = el("div", "ptl-date");
      date.textContent = it.date ? shortDate(it.date) : "Sem data";
      li.appendChild(date);
      li.appendChild(el("span", "ptl-dot"));

      var card = el("button", "ptl-card");
      card.type = "button";
      card.addEventListener("click", function(e){ e.stopPropagation(); it.open(); });
      var head = el("div", "ptl-head");
      head.appendChild(el("span", "ptl-kind", TL_KIND_LABEL[it.kind]));
      var title = el("span", "ptl-title"); title.textContent = it.title; head.appendChild(title);
      head.appendChild(el("span", "ptl-state state-" + it.state.cls, escapeHtml(it.state.text)));
      card.appendChild(head);
      if (it.detail){ var det = el("div", "ptl-detail"); det.textContent = it.detail; card.appendChild(det); }
      if (it.points.length){
        var ul = el("ul", "ptl-points");
        it.points.forEach(function(pt){
          var pli = el("li", pt.done ? "is-done" : "");
          pli.appendChild(el("span", "ptl-check", pt.done ? "✓" : ""));
          var tx = el("span"); tx.textContent = pt.text; pli.appendChild(tx);
          ul.appendChild(pli);
        });
        card.appendChild(ul);
      }
      li.appendChild(card);
      list.appendChild(li);
    });
    if (!todayShown) todayMarker();
    return list;
  }

  function renderProjectBlock(pid){
    var block = el("div", "project-block");
    var row = renderProjectRow(pid);
    var items = projectTimelineItems(pid);
    if (items.length){
      var closed = !!collapsedTimelines[pid];
      var toggle = el("button", "project-timeline-toggle" + (closed ? "" : " is-open"));
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", closed ? "false" : "true");
      toggle.textContent = (closed ? "▸ " : "▾ ") + "Linha temporal (" + items.length + ")";
      toggle.addEventListener("click", function(e){
        e.stopPropagation();
        if (collapsedTimelines[pid]) delete collapsedTimelines[pid]; else collapsedTimelines[pid] = true;
        try { localStorage.setItem("qt_project_timeline_closed", JSON.stringify(collapsedTimelines)); } catch(err){}
        renderProjectsList();
      });
      row.querySelector(".project-row-main").appendChild(toggle);
      block.appendChild(row);
      if (!closed) block.appendChild(renderProjectTimeline(pid, items));
    } else {
      block.appendChild(row);
    }
    return block;
  }

  // ---------- expenses monthly map ----------
  function ensureCurrentMonth(){ if (!currentMonth) currentMonth = todayStr().slice(0,7); }
  function monthLabel(ym){
    var parts = ym.split("-");
    var y = parts[0], m = parseInt(parts[1], 10) - 1;
    return FULL_MONTHS[m] + " " + y;
  }
  function shiftMonth(delta){
    ensureCurrentMonth();
    var parts = currentMonth.split("-");
    var y = parseInt(parts[0], 10), m = parseInt(parts[1], 10) - 1;
    var d = new Date(y, m + delta, 1);
    currentMonth = d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0");
    render();
  }
  function idsForCurrentMonth(){
    ensureCurrentMonth();
    return visibleIds().filter(function(id){ return (expenses[id].date || "").slice(0,7) === currentMonth; });
  }

  function renderExpensesList(){
    ensureCurrentMonth();
    document.getElementById("monthLabel").textContent = monthLabel(currentMonth);
    var ids = idsForCurrentMonth();
    var byDay = {};
    ids.forEach(function(id){
      var x = expenses[id];
      var cat = expenseCategory(x);
      var amt = Number(x.amount) || 0;
      if (!byDay[x.date]){
        byDay[x.date] = { total:0 };
        EXPENSE_CATEGORIES.forEach(function(c){ byDay[x.date][c] = 0; });
      }
      byDay[x.date][cat] += amt;
      byDay[x.date].total += amt;
    });

    var table = document.getElementById("expensesTable");
    var days = Object.keys(byDay).sort();
    renderExpenseDayCards(days, byDay);

    if (days.length === 0){
      table.innerHTML = "";
      var wrap = table.parentNode;
      if (!wrap.querySelector(".expenses-table-empty")){
        wrap.appendChild(el("div", "expenses-table-empty", "Sem despesas registadas em " + monthLabel(currentMonth) + "."));
      }
      return;
    }
    var oldEmpty = table.parentNode.querySelector(".expenses-table-empty");
    if (oldEmpty) oldEmpty.remove();

    var grand = { total:0 };
    EXPENSE_CATEGORIES.forEach(function(c){ grand[c] = 0; });
    days.forEach(function(d){
      EXPENSE_CATEGORIES.forEach(function(c){ grand[c] += byDay[d][c]; });
      grand.total += byDay[d].total;
    });

    var html = "<thead><tr><th>Dia</th>";
    EXPENSE_CATEGORIES.forEach(function(c){ html += "<th>" + EXPENSE_CATEGORY_LABEL[c] + "</th>"; });
    html += "<th class=\"total-cell\">Total</th></tr></thead><tbody>";
    days.forEach(function(d){
      var row = byDay[d];
      html += "<tr data-date=\"" + escapeHtml(d) + "\"><td>" + escapeHtml(formatDateShort(d)) + "</td>";
      EXPENSE_CATEGORIES.forEach(function(c){
        html += row[c] > 0 ? "<td class=\"mono\">" + formatCurrency(row[c]) + "</td>" : "<td class=\"mono amount-empty\">—</td>";
      });
      html += "<td class=\"mono total-cell\">" + formatCurrency(row.total) + "</td></tr>";
    });
    html += "</tbody><tfoot><tr><th>Total</th>";
    EXPENSE_CATEGORIES.forEach(function(c){ html += "<td class=\"mono\">" + formatCurrency(grand[c]) + "</td>"; });
    html += "<td class=\"mono total-cell\">" + formatCurrency(grand.total) + "</td></tr></tfoot>";
    table.innerHTML = html;

    Array.prototype.forEach.call(table.querySelectorAll("tbody tr"), function(tr){
      tr.addEventListener("click", function(){ openDayExpensesModal(tr.dataset.date); });
    });
  }

  // Phone layout of the month: one card per day (most recent first) listing only the categories
  // with a value, plus the month total. Tapping a day opens that day's expenses.
  function renderExpenseDayCards(days, byDay){
    var box = document.getElementById("expenseDayCards");
    box.innerHTML = "";
    if (!days.length){
      box.appendChild(el("div", "expenses-table-empty", "Sem despesas registadas em " + monthLabel(currentMonth) + "."));
      return;
    }
    var monthTotal = 0;
    days.forEach(function(d){ monthTotal += byDay[d].total; });
    var head = el("div", "expense-month-total");
    head.appendChild(el("span", "", "Total de " + escapeHtml(monthLabel(currentMonth))));
    head.appendChild(el("strong", "mono", formatCurrency(monthTotal)));
    box.appendChild(head);
    days.slice().reverse().forEach(function(d){
      var row = byDay[d];
      var card = el("button", "expense-day-card");
      card.type = "button";
      var top = el("div", "expense-day-card-head");
      top.appendChild(el("span", "expense-day-card-date", escapeHtml(formatDateShort(d))));
      top.appendChild(el("span", "expense-day-card-total mono", formatCurrency(row.total)));
      card.appendChild(top);
      var cats = el("div", "expense-day-card-cats");
      EXPENSE_CATEGORIES.forEach(function(c){
        if (!(row[c] > 0)) return;
        var chip = el("span", "expense-cat-badge expense-cat-" + c);
        chip.textContent = EXPENSE_CATEGORY_LABEL[c] + " " + formatCurrency(row[c]);
        cats.appendChild(chip);
      });
      card.appendChild(cats);
      card.addEventListener("click", function(){ openDayExpensesModal(d); });
      box.appendChild(card);
    });
  }

  function renderDayExpensesList(date){
    document.getElementById("dayExpensesTitle").textContent = "Despesas de " + formatDateShort(date);
    var list = document.getElementById("dayExpensesList");
    list.innerHTML = "";
    var ids = visibleIds().filter(function(id){ return expenses[id].date === date; })
      .sort(function(a,b){ return (expenses[a].createdAt||0) - (expenses[b].createdAt||0); });
    if (ids.length === 0){ list.appendChild(el("div", "hint", "Sem despesas neste dia.")); return; }
    ids.forEach(function(id){
      var x = expenses[id];
      var row = el("div", "day-expense-item");
      var cat = expenseCategory(x);
      var badge = el("div", "expense-cat-badge expense-cat-" + cat);
      badge.textContent = EXPENSE_CATEGORY_LABEL[cat] + (cat === "combustivel" && x.payment === "frota" ? " · frota" : "");
      row.appendChild(badge);
      var descWrap = el("div", "day-expense-desc");
      var companion = mealCompanion(x);
      descWrap.textContent = (x.description || "") + (companion ? (x.description ? " · " : "") + (companion === "sozinho" ? "sozinho" : "com " + companion) : "");
      if (x.supplier){
        var supplier = el("span", "hint-inline");
        supplier.textContent = " — " + x.supplier;
        descWrap.appendChild(supplier);
      }
      row.appendChild(descWrap);
      row.appendChild(el("div", "day-expense-amount mono", formatCurrency(x.amount)));
      row.addEventListener("click", function(){ closeDayExpensesModal(); openExpenseModal(id); });
      list.appendChild(row);
    });
  }

  function openDayExpensesModal(date){
    dayModalDate = date;
    renderDayExpensesList(date);
    document.getElementById("dayExpensesModalOverlay").hidden = false;
  }
  function closeDayExpensesModal(){
    document.getElementById("dayExpensesModalOverlay").hidden = true;
    dayModalDate = null;
  }

  function exportExpensesCSV(){
    var statusEl = document.getElementById("expensesExportStatus");
    statusEl.classList.remove("error");
    var ids = idsForCurrentMonth().sort(function(a,b){
      var da = expenses[a].date || "0000-00-00", db2 = expenses[b].date || "0000-00-00";
      return da < db2 ? -1 : (da > db2 ? 1 : 0);
    });
    function csvField(v){
      var s = String(v == null ? "" : v);
      // Text starting with = + - @ would run as a formula when the CSV is opened in Excel.
      if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
      if (/[;"\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    }
    var lines = ["Data;Categoria;Com quem;Cliente;Fornecedor;Descrição;Valor (€);NIF vendedor;Documento;ATCUD;IVA (€)"];
    ids.forEach(function(id){
      var x = expenses[id];
      lines.push([
        csvField(x.date || ""),
        csvField(EXPENSE_CATEGORY_LABEL[expenseCategory(x)] + (x.payment === "frota" ? " (cartão frota)" : "")),
        csvField(mealCompanion(x)),
        csvField(clientName(x.clientId) || ""),
        csvField(x.supplier || ""),
        csvField(x.description || ""),
        csvField((Number(x.amount)||0).toFixed(2).replace(".", ",")),
        csvField(x.invoice ? x.invoice.nif : ""),
        csvField(x.invoice ? ((x.invoice.type || "") + " " + (x.invoice.number || "")).trim() : ""),
        csvField(x.invoice ? x.invoice.atcud : ""),
        csvField(x.invoice && x.invoice.vat ? Number(x.invoice.vat).toFixed(2).replace(".", ",") : "")
      ].join(";"));
    });
    var csv = lines.join("\r\n");
    try {
      var blob = new Blob([csv], { type:"text/csv;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "despesas-" + currentMonth + ".csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
      statusEl.textContent = "Descarregado.";
      setTimeout(function(){ statusEl.textContent = ""; }, 3000);
    } catch(err){
      console.error("export csv failed", err);
      statusEl.textContent = "Não foi possível exportar.";
      statusEl.classList.add("error");
    }
  }

  // ---------- task ops ----------
  function setTaskClient(id, clientId){
    if (!tasks[id] || (tasks[id].clientId || null) === (clientId || null)) return;
    tasks[id].clientId = clientId || null; tasks[id].updatedAt = Date.now();
    flashTaskId = id;
    saveStore(); render();
  }
  function setTaskStatus(id, statusId){
    if (!tasks[id] || tasks[id].status === statusId) return;
    tasks[id].status = statusId; tasks[id].updatedAt = Date.now();
    spawnRepeat(id);
    flashTaskId = id;
    saveStore(); render();
  }
  function saveTaskFromModal(){
    applyTitleShortcuts();
    var title = document.getElementById("taskTitle").value.trim();
    if (!title){ document.getElementById("taskTitle").focus(); return; }
    var clientId = document.getElementById("taskClient").value;
    if (clientId === "__new__") clientId = "";
    // New tasks must have a client; older tasks without one can still be edited.
    if (!clientId && (!editingTaskId || tasks[editingTaskId].clientId)){
      document.getElementById("taskClientError").hidden = false;
      document.getElementById("taskClient").focus();
      return;
    }
    // A point typed but not yet added with Enter is kept too.
    if (document.getElementById("newPointInput").value.trim()) addPointDraft();
    var payload = {
      title:title,
      clientId: clientId || null,
      projectId: document.getElementById("taskProject").value || null,
      points: pointsDraft.slice(),
      priority: document.getElementById("prioritySeg").dataset.value,
      status: document.getElementById("statusSeg").dataset.value,
      due: document.getElementById("taskDue").value || "",
      repeat: document.getElementById("taskRepeat").value || "",
      notes: document.getElementById("taskNotes").value.trim(),
      updatedAt: Date.now()
    };
    var savedId = editingTaskId;
    if (editingTaskId){ tasks[editingTaskId] = Object.assign({}, tasks[editingTaskId], payload); }
    else { payload.createdAt = Date.now(); savedId = genId(); tasks[savedId] = payload; flashTaskId = savedId; }
    spawnRepeat(savedId);
    saveStore(); closeTaskModal(); render();
  }
  function deleteEditingTask(){
    if (!editingTaskId) return;
    delete tasks[editingTaskId];
    saveStore(); closeTaskModal(); render();
  }

  // ---------- meeting actions are tasks ----------
  // An action agreed in a meeting is a task with meetingId, so it shows in Tarefas and, with a
  // due date, in the agenda; the meeting lists its tasks as its actions. Actions kept inside the
  // meeting by older versions are moved to tasks on start, after a sync and after an import. The
  // task id is made from the meeting and action ids, so two devices moving the same action
  // create the same task instead of two.
  function actionTaskId(mid, aid){ return ("act_" + mid + "_" + aid).slice(0, 64); }
  function meetingActionIds(mid){
    return Object.keys(tasks).filter(function(id){ return tasks[id].meetingId === mid; })
      .sort(function(a, b){ return (tasks[a].createdAt || 0) - (tasks[b].createdAt || 0); });
  }
  function meetingActions(mid){
    return meetingActionIds(mid).map(function(id){
      var t = tasks[id];
      return { id:id, text:t.title, done:t.status === "done", due:validIso(t.due) ? t.due : "" };
    });
  }
  function pendingActionCount(mid){ return meetingActions(mid).filter(function(a){ return !a.done; }).length; }
  function newActionTask(m, mid, a, at){
    return { title:a.text, clientId:m.clientId || null, projectId:m.projectId || null, points:[], priority:"media",
      status:a.done ? "done" : "todo", due:validIso(a.due) ? a.due : "", notes:"", meetingId:mid, createdAt:at, updatedAt:at };
  }
  function migrateMeetingActions(){
    var changed = false, now = Date.now();
    Object.keys(meetings).forEach(function(mid){
      var m = meetings[mid];
      if (!Array.isArray(m.actions) || !m.actions.length) return;
      m.actions.forEach(function(a, i){
        if (!a || !String(a.text || "").trim()) return;
        var tid = actionTaskId(mid, a.id || i);
        if (!tasks[tid]) tasks[tid] = newActionTask(m, mid, { text:String(a.text).trim(), done:!!a.done, due:a.due }, now + i);
      });
      meetings[mid] = Object.assign({}, m, { actions:[], updatedAt:now });
      changed = true;
    });
    return changed;
  }
  // Writes the actions edited in the meeting form back to their tasks.
  function saveMeetingActions(mid, before, m){
    var now = Date.now(), keep = {};
    actionsDraft.forEach(function(a, i){
      var t = tasks[a.id] && tasks[a.id].meetingId === mid ? tasks[a.id] : null;
      if (!t){ var tid = actionTaskId(mid, genId()); keep[tid] = true; tasks[tid] = newActionTask(m, mid, a, now + i); return; }
      keep[a.id] = true;
      var status = a.done ? "done" : (t.status === "done" ? "todo" : t.status);
      var patch = { title:a.text, status:status, due:validIso(a.due) ? a.due : "" };
      // The task follows the meeting's client/project unless it was changed in Tarefas.
      if ((t.clientId || null) === ((before && before.clientId) || null)) patch.clientId = m.clientId || null;
      if ((t.projectId || null) === ((before && before.projectId) || null)) patch.projectId = m.projectId || null;
      var differs = Object.keys(patch).some(function(k){ return (t[k] || "") !== (patch[k] || ""); });
      if (differs) tasks[a.id] = Object.assign({}, t, patch, { updatedAt:now });
    });
    meetingActionIds(mid).forEach(function(id){ if (!keep[id]) delete tasks[id]; });
  }

  // ---------- meeting ops ----------
  function saveMeetingFromModal(){
    var title = document.getElementById("meetingTitle").value.trim();
    if (!title){ document.getElementById("meetingTitle").focus(); return; }
    var payload = {
      title:title,
      clientId: document.getElementById("meetingClient").value || null,
      projectId: document.getElementById("meetingProject").value || null,
      date: document.getElementById("meetingDate").value || todayStr(),
      time: validTime(document.getElementById("meetingTime").value) ? document.getElementById("meetingTime").value : "",
      agenda: document.getElementById("meetingAgenda").value.trim(),
      notes: document.getElementById("meetingNotes").value.trim(),
      summary: document.getElementById("meetingSummary").value.trim(),
      actions: [],
      updatedAt: Date.now()
    };
    if (document.getElementById("newActionInput").value.trim()) addActionDraft(document.getElementById("newActionInput").value);
    var mid = editingMeetingId || genId(), before = editingMeetingId ? meetings[editingMeetingId] : null;
    if (before){ meetings[mid] = Object.assign({}, before, payload); }
    else { payload.createdAt = Date.now(); meetings[mid] = payload; }
    saveMeetingActions(mid, before, meetings[mid]);
    saveStore(); closeMeetingModal(); render();
  }
  function deleteEditingMeeting(){
    if (!editingMeetingId) return;
    delete meetings[editingMeetingId];
    saveStore(); closeMeetingModal(); render();
  }

  function renderActionsDraft(){
    var list = document.getElementById("actionsDraftList");
    list.innerHTML = "";
    if (actionsDraft.length === 0){ list.appendChild(el("div", "hint", "Sem ações associadas.")); return; }
    actionsDraft.forEach(function(item){
      var row = el("div", "action-item");
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = !!item.done;
      cb.addEventListener("change", function(){ item.done = cb.checked; renderActionsDraft(); });
      row.appendChild(cb);
      row.appendChild(el("span", "action-text" + (item.done ? " done" : ""), escapeHtml(item.text)));
      var due = document.createElement("input");
      due.type = "date"; due.className = "action-due"; due.value = item.due || "";
      due.title = "Prazo (opcional)"; due.setAttribute("aria-label", "Prazo de: " + item.text);
      due.addEventListener("change", function(){ item.due = validIso(due.value) ? due.value : ""; });
      row.appendChild(due);
      var rm = el("button", "icon-btn", "×");
      rm.type = "button"; rm.title = "Remover";
      rm.addEventListener("click", function(){
        actionsDraft = actionsDraft.filter(function(a){ return a.id !== item.id; });
        renderActionsDraft();
      });
      row.appendChild(rm);
      list.appendChild(row);
    });
  }
  function addActionDraft(text){
    if (!text.trim()) return;
    actionsDraft.push({ id:genId(), text:text.trim(), done:false, due:"" });
    document.getElementById("newActionInput").value = "";
    renderActionsDraft();
  }

  // ---------- project ops ----------
  function saveProjectFromModal(){
    var name = document.getElementById("projectName").value.trim();
    if (!name){ document.getElementById("projectName").focus(); return; }
    if (document.getElementById("stepName").value.trim()){
      var before = scheduleDraft.length;
      addStepFromForm();
      if (scheduleDraft.length === before) return; // incomplete step: the message says what is missing
    }
    var payload = {
      name:name,
      clientId: document.getElementById("projectClient").value || null,
      status: document.getElementById("projectStatusSeg").dataset.value,
      description: document.getElementById("projectDescription").value.trim(),
      documents: documentsDraft.map(function(d){ return { id:d.id, name:d.name, contentType:d.contentType, sizeBytes:d.sizeBytes, uploadedAt:d.uploadedAt }; }),
      schedule: sortedSteps(scheduleDraft),
      updatedAt: Date.now()
    };
    if (editingProjectId){ projects[editingProjectId] = Object.assign({}, projects[editingProjectId], payload); }
    else { payload.createdAt = Date.now(); projects[genId()] = payload; }
    documentsPendingCleanup = []; // now referenced by a saved project; keep the blobs
    saveStore(); closeProjectModal(); render();
  }
  function deleteEditingProject(){
    if (!editingProjectId) return;
    var proj = projects[editingProjectId];
    (proj && proj.documents || []).forEach(function(d){ idbDelete(d.id).catch(function(){}); });
    delete projects[editingProjectId];
    saveStore(); closeProjectModal(); render();
  }

  function renderDocumentsDraft(){
    var list = document.getElementById("documentsDraftList");
    list.innerHTML = "";
    if (documentsDraft.length === 0){ list.appendChild(el("div", "hint", "Sem documentos anexados.")); return; }
    documentsDraft.forEach(function(doc){
      var row = el("div", "document-item");
      var ext = (doc.name.split(".").pop() || "?").slice(0,4).toUpperCase();
      row.appendChild(el("div", "document-icon", escapeHtml(ext)));

      var info = el("div", "document-info");
      var nameBtn = el("button", "document-name", escapeHtml(doc.name));
      nameBtn.type = "button";
      nameBtn.addEventListener("click", function(){ openDocumentBlob(doc.id, doc.name); });
      info.appendChild(nameBtn);
      info.appendChild(el("div", "document-meta mono", formatBytes(doc.sizeBytes)));
      row.appendChild(info);

      var rm = el("button", "icon-btn", "×");
      rm.type = "button"; rm.title = "Remover documento";
      rm.addEventListener("click", function(){ removeDocumentDraft(doc.id); });
      row.appendChild(rm);
      list.appendChild(row);
    });
  }

  function openDocumentBlob(id, name){
    idbGet(id).then(function(rec){
      if (!rec || !rec.blob){ alert("Não foi possível encontrar este documento neste navegador."); return; }
      // A blob opens with this app's origin, so only types that can't run code are shown;
      // anything else (HTML, SVG, …) is saved as a download instead of opened.
      var type = String(rec.blob.type || "").toLowerCase();
      var viewable = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/plain)$/.test(type);
      var url = URL.createObjectURL(viewable ? rec.blob : new Blob([rec.blob], { type:"application/octet-stream" }));
      var link = document.createElement("a");
      link.href = url;
      if (viewable){ link.target = "_blank"; link.rel = "noopener"; }
      else link.download = name || "documento";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function(){ URL.revokeObjectURL(url); }, 60000);
    }).catch(function(err){
      console.error("openDocumentBlob failed", err);
      alert("Não foi possível abrir \"" + name + "\".");
    });
  }

  function removeDocumentDraft(docId){
    documentsDraft = documentsDraft.filter(function(d){ return d.id !== docId; });
    documentsPendingCleanup = documentsPendingCleanup.filter(function(id){ return id !== docId; });
    renderDocumentsDraft();
    idbDelete(docId).catch(function(err){ console.error("idbDelete failed", err); });
  }

  function addDocumentsFromFiles(fileList){
    var statusEl = document.getElementById("documentAddStatus");
    var files = Array.prototype.slice.call(fileList || []);
    if (files.length === 0) return;
    statusEl.classList.remove("error");
    var remaining = files.length;
    statusEl.textContent = "A anexar " + remaining + " ficheiro" + (remaining > 1 ? "s" : "") + "...";

    files.forEach(function(file){
      var id = genId();
      idbPut({ id:id, name:file.name, contentType:file.type, sizeBytes:file.size, blob:file }).then(function(){
        documentsDraft.push({ id:id, name:file.name, contentType:file.type, sizeBytes:file.size, uploadedAt:Date.now() });
        documentsPendingCleanup.push(id);
        renderDocumentsDraft();
      }).catch(function(err){
        console.error("idbPut failed", err);
        statusEl.textContent = "Não foi possível anexar \"" + file.name + "\".";
        statusEl.classList.add("error");
      }).finally(function(){
        remaining -= 1;
        if (remaining === 0 && !statusEl.classList.contains("error")) statusEl.textContent = "";
      });
    });
  }

  // ---------- expense ops ----------
  function saveExpenseFromModal(){
    var amount = parseAmountInput(document.getElementById("expenseAmount").value);
    var description = document.getElementById("expenseDescription").value.trim();
    // The value is always required (fleet card included).
    if (amount <= 0){
      document.getElementById("expenseAmountError").hidden = false;
      document.getElementById("expenseAmount").focus();
      return;
    }
    if (!validateMealFields()) return;
    var payload = {
      date: document.getElementById("expenseDate").value || todayStr(),
      category: document.getElementById("expenseCategorySeg").dataset.value,
      payment: null,
      fuel: null,
      mealWith: null,
      mealSupplier: "",
      mealColleague: "",
      clientId: document.getElementById("expenseClient").value || null,
      supplier: document.getElementById("expenseSupplier").value.trim(),
      description: description,
      amount: amount,
      invoice: invoiceDraft,
      updatedAt: Date.now()
    };
    if (isMealCategory(payload.category)){
      payload.mealWith = document.getElementById("mealWithSeg").dataset.value;
      if (payload.mealWith !== "cliente") payload.clientId = null;
      if (payload.mealWith === "fornecedor") payload.mealSupplier = document.getElementById("mealSupplier").value.trim();
      if (payload.mealWith === "colega") payload.mealColleague = document.getElementById("mealSupplier").value.trim();
    } else {
      // Only meals have a client / supplier (restaurant); other categories never do.
      payload.clientId = null;
      payload.supplier = "";
    }
    if (payload.category === "combustivel"){
      // The fleet-card station is shown as the supplier in the day list.
      payload.payment = document.getElementById("expensePaymentSeg").dataset.value;
      if (payload.payment === "frota"){
        payload.fuel = readFuelFields();
        payload.supplier = payload.fuel.station;
      }
    }
    if (editingExpenseId){ expenses[editingExpenseId] = Object.assign({}, expenses[editingExpenseId], payload); }
    else { payload.createdAt = Date.now(); expenses[genId()] = payload; }
    saveStore(); closeExpenseModal(); render();
  }
  function deleteEditingExpense(){
    if (!editingExpenseId) return;
    delete expenses[editingExpenseId];
    saveStore(); closeExpenseModal(); render();
  }

  // ---------- meals (almoços / jantares / refeições gerais): with whom ----------
  // "Sozinho", "Cliente" (client required), "Fornecedor" or "Colega" (name required).
  // The supplier and colleague names share one input; each keeps its own value while switching.
  var MEAL_NAME_FIELD = {
    fornecedor: { key:"mealSupplier", label:"Qual fornecedor", placeholder:"Ex: Kennametal", error:"Indica o fornecedor.", base:DEFAULT_BRANDS },
    colega: { key:"mealColleague", label:"Qual colega", placeholder:"Ex: Nuno Teixeira", error:"Indica o colega.", base:[] }
  };
  var mealNameDraft = { fornecedor:"", colega:"" };
  var mealNameShown = null; // which kind the shared input currently holds

  function isMealCategory(cat){ return cat === "almocos" || cat === "jantares" || cat === "refeicoes"; }
  function mealCompanion(x){
    if (!x || !isMealCategory(expenseCategory(x)) || !x.mealWith) return "";
    if (x.mealWith === "cliente") return clientName(x.clientId) || "cliente";
    if (x.mealWith === "fornecedor") return x.mealSupplier || "fornecedor";
    if (x.mealWith === "colega") return x.mealColleague || "colega";
    return "sozinho";
  }
  function fillMealNameSuggestions(kind){
    var cfg = MEAL_NAME_FIELD[kind];
    var seen = {}, names = [];
    cfg.base.concat(Object.keys(expenses).map(function(id){ return expenses[id][cfg.key] || ""; })).forEach(function(n){
      var k = String(n).trim().toLowerCase();
      if (k && !seen[k]){ seen[k] = true; names.push(String(n).trim()); }
    });
    var list = document.getElementById("mealSupplierList");
    list.innerHTML = "";
    names.sort(function(a, b){ return a.localeCompare(b, "pt"); }).forEach(function(n){
      var o = document.createElement("option"); o.value = n; list.appendChild(o);
    });
  }
  function fillMealFields(x){
    setSegValue("mealWithSeg", (x && x.mealWith) || "");
    mealNameDraft = { fornecedor:(x && x.mealSupplier) || "", colega:(x && x.mealColleague) || "" };
    mealNameShown = null;
    ["mealWithError","mealSupplierError","expenseClientError"].forEach(function(id){ document.getElementById(id).hidden = true; });
    updateMealFields();
  }
  function updateMealFields(){
    var cat = document.getElementById("expenseCategorySeg").dataset.value;
    var meal = isMealCategory(cat);
    var withWhom = document.getElementById("mealWithSeg").dataset.value;
    var input = document.getElementById("mealSupplier");
    // Keep what was typed for the kind shown before, then show the chosen kind.
    if (mealNameShown) mealNameDraft[mealNameShown] = input.value;
    var nameKind = meal && MEAL_NAME_FIELD[withWhom] ? withWhom : null;
    if (nameKind && nameKind !== mealNameShown){
      var cfg = MEAL_NAME_FIELD[nameKind];
      input.value = mealNameDraft[nameKind];
      input.placeholder = cfg.placeholder;
      document.getElementById("mealSupplierLabel").textContent = cfg.label;
      document.getElementById("mealSupplierError").textContent = cfg.error;
      document.getElementById("mealSupplierError").hidden = true;
      fillMealNameSuggestions(nameKind);
    }
    mealNameShown = nameKind;
    document.getElementById("mealFields").hidden = !meal;
    document.getElementById("mealSupplierField").hidden = !nameKind;
    // Client / restaurant only exist for meals.
    document.getElementById("expenseClientSupplierRow").hidden = !meal;
    // In meals the client field only shows (and is required) when eating with a client.
    document.getElementById("expenseClientField").hidden = meal && withWhom !== "cliente";
    document.getElementById("expenseClientOptional").hidden = meal && withWhom === "cliente";
    document.getElementById("expenseSupplierLabel").textContent = meal ? "Restaurante" : "Fornecedor";
    document.getElementById("expenseSupplier").placeholder = meal ? "Ex: Restaurante O Lavrador" : "Ex: Galp, Continente...";
    if (withWhom) document.getElementById("mealWithError").hidden = true;
  }
  // Returns false (and shows the message) when the meal's company is missing.
  function validateMealFields(){
    var cat = document.getElementById("expenseCategorySeg").dataset.value;
    if (!isMealCategory(cat)) return true;
    var withWhom = document.getElementById("mealWithSeg").dataset.value;
    if (!withWhom){
      document.getElementById("mealWithError").hidden = false;
      document.getElementById("mealWithSeg").scrollIntoView({ block:"center" });
      return false;
    }
    if (withWhom === "cliente" && !document.getElementById("expenseClient").value){
      document.getElementById("expenseClientError").hidden = false;
      document.getElementById("expenseClient").focus();
      return false;
    }
    if (MEAL_NAME_FIELD[withWhom] && !document.getElementById("mealSupplier").value.trim()){
      document.getElementById("mealSupplierError").hidden = false;
      document.getElementById("mealSupplier").focus();
      return false;
    }
    return true;
  }

  // ---------- fuel (fleet card) fields in the expense window ----------
  // Card number, name and product are remembered on this device for the next fill-in.
  var FUEL_DEFAULTS_KEY = "qt_fuel_defaults";
  function fuelDefaults(){
    try { return JSON.parse(localStorage.getItem(FUEL_DEFAULTS_KEY) || "{}") || {}; } catch(e){ return {}; }
  }
  function fillFuelFields(x){
    var f = (x && x.fuel) || {};
    var d = x ? {} : fuelDefaults();
    setSegValue("expensePaymentSeg", (x && x.payment) || "frota");
    document.getElementById("fuelCard").value = f.card || d.card || "";
    document.getElementById("fuelTime").value = f.time || "";
    document.getElementById("fuelStation").value = f.station || "";
    document.getElementById("fuelZone").value = f.zone || "";
    document.getElementById("fuelName").value = f.name || d.name || "";
    document.getElementById("fuelKms").value = f.kms != null ? String(f.kms) : "";
    setFuelProduct(f.product || d.product || "Gasóleo");
    document.getElementById("fuelLiters").value = f.liters != null ? String(f.liters).replace(".", ",") : "";
    updateFuelFields();
  }
  function setFuelProduct(value){
    var sel = document.getElementById("fuelProduct");
    var exists = Array.prototype.some.call(sel.options, function(o){ return o.value === value; });
    if (!exists){
      var o = document.createElement("option");
      o.value = value; o.textContent = value;
      sel.appendChild(o);
    }
    sel.value = value;
  }
  function readFuelFields(){
    function val(id){ return document.getElementById(id).value.trim(); }
    var kms = parseInt(val("fuelKms").replace(/\D/g, ""), 10);
    var liters = parseAmountInput(val("fuelLiters"));
    var f = {
      card: val("fuelCard"), time: val("fuelTime"), station: val("fuelStation"), zone: val("fuelZone"),
      name: val("fuelName"), kms: isNaN(kms) ? null : kms, product: val("fuelProduct") || "Gasóleo",
      liters: liters > 0 ? liters : null
    };
    try { localStorage.setItem(FUEL_DEFAULTS_KEY, JSON.stringify({ card:f.card, name:f.name, product:f.product })); } catch(e){}
    return f;
  }
  function updateFuelFields(){
    var isFuel = document.getElementById("expenseCategorySeg").dataset.value === "combustivel";
    var fleet = document.getElementById("expensePaymentSeg").dataset.value === "frota";
    document.getElementById("expenseFuelFields").hidden = !isFuel;
    document.getElementById("expenseFleetFields").hidden = !fleet;
    document.getElementById("expensePaymentHint").textContent = fleet
      ? "Vai para o Excel Combustiveis do mês."
      : "Vai para a coluna Gasóleo do mapa de Despesas.";
  }

  // ---------- automatic Excel files (written to the Google Drive "Despesas" folder) ----------
  // From the templates in the "Despesas" folder the app writes:
  //   "Despesas AAAA.xlsx"        — everything except fleet-card fuel, in the template's columns
  //   "Combustiveis AAAA-MM.xlsx" — fleet-card fuel of that month
  // A file is only rewritten when its expenses changed (fingerprint kept on this device).
  var EXCEL_COLUMN = { viatura:"D", material:"E", combustivel:"F", almocos:"G", jantares:"H", refeicoes:"I", estadias:"J", parques:"L", portagens:"M", outros:"N" };
  var excelSyncTimer = null, excelSyncRunning = false, excelSyncAgain = false;
  var EXCEL_SIG_KEY = "qt_excel_sig";
  var excelFilesSeen = {}; // output files confirmed to exist in the folder during this session

  function isFleetFuel(x){ return expenseCategory(x) === "combustivel" && x.payment === "frota"; }

  function setExcelStatus(text, isError, showRetry){
    var s = document.getElementById("excelSyncStatus");
    s.hidden = !text;
    s.textContent = text || "";
    s.classList.toggle("error", !!isError);
    var retry = document.getElementById("excelSyncRetryBtn");
    retry.hidden = !showRetry;
    retry.textContent = window.QuadroDrive && !window.QuadroDrive.connected() ? "Ligar Google Drive" : "Gravar Excel agora";
  }

  // The Excel files are written to the "Despesas" sub-folder of the Google Drive folder.
  function checkExcelWriter(){
    return Promise.resolve(!!(window.QuadroExcel && window.QuadroDrive && window.QuadroDrive.configured()));
  }
  function despesasFolder(){ return window.QuadroDrive.findFolder(["Despesas"], true); }

  function scheduleExcelSync(){
    clearTimeout(excelSyncTimer);
    excelSyncTimer = setTimeout(function(){ runExcelSync(false); }, 1500);
  }

  // Groups expenses into the files they belong to: { "Despesas 2026.xlsx": {...}, "Combustiveis 2026-11.xlsx": {...} }
  function excelOutputs(){
    var out = {};
    function sortKey(x){ return (x.date || "") + " " + ((x.fuel && x.fuel.time) || "") + " " + (x.createdAt || 0); }
    var ids = Object.keys(expenses).sort(function(a, b){
      var ka = sortKey(expenses[a]), kb = sortKey(expenses[b]);
      return ka < kb ? -1 : (ka > kb ? 1 : 0);
    });
    ids.forEach(function(id){
      var x = expenses[id];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date || "")) return;
      var amount = Math.round((Number(x.amount) || 0) * 100) / 100;
      if (isFleetFuel(x)){
        var name = "Combustiveis " + x.date.slice(0, 7) + ".xlsx";
        out[name] = out[name] || { kind:"combustiveis", rows:[] };
        var f = x.fuel || {};
        out[name].rows.push({
          card:f.card || "", date:x.date, time:f.time || "", station:f.station || x.supplier || "", zone:f.zone || "",
          name:f.name || "", kms:f.kms, price:amount > 0 ? amount : null, product:f.product || "Gasóleo", liters:f.liters
        });
      } else {
        var year = x.date.slice(0, 4);
        var dname = "Despesas " + year + ".xlsx";
        out[dname] = out[dname] || { kind:"despesas", year:+year, items:[] };
        var cat = expenseCategory(x);
        var note = cat === "estadias" ? (x.supplier || x.description || "") : "";
        // Comment on the day/category cell: the description, plus who the meal was with.
        var companion = mealCompanion(x);
        var commentParts = [];
        if (x.description) commentParts.push(x.description);
        if (companion) commentParts.push(companion === "sozinho" ? "Sozinho" : "Com " + companion);
        if (isMealCategory(cat) && x.supplier) commentParts.push(x.supplier);
        out[dname].items.push({ date:x.date, col:EXCEL_COLUMN[cat], amount:amount, note:note, comment:commentParts.join(" — ") });
      }
    });
    return out;
  }

  function fetchTemplate(name){
    return despesasFolder().then(function(folderId){
      return window.QuadroDrive.listChildren(folderId);
    }).then(function(files){
      var f = files.filter(function(x){ return x.name === name; })[0];
      if (!f) throw new Error("falta o modelo " + name + " na pasta Despesas do Google Drive");
      return window.QuadroDrive.download(f);
    });
  }
  function putExcel(name, bytes){
    return despesasFolder().then(function(folderId){ return window.QuadroDrive.upload(folderId, name, bytes); });
  }

  function runExcelSync(force){
    if (excelSyncRunning){ excelSyncAgain = true; return Promise.resolve(); }
    excelSyncRunning = true;
    return checkExcelWriter().then(function(ok){
      if (!ok) return;
      var sigKey = EXCEL_SIG_KEY + ":" + STORAGE_KEY;
      var sigs = {};
      try { sigs = JSON.parse(localStorage.getItem(sigKey) || "{}") || {}; } catch(e){}
      var outputs = excelOutputs();
      // Files written before whose expenses were all deleted are rewritten empty.
      Object.keys(sigs).forEach(function(name){
        if (outputs[name]) return;
        var m = /^Despesas (\d{4})\.xlsx$/.exec(name);
        outputs[name] = m ? { kind:"despesas", year:+m[1], items:[] } : { kind:"combustiveis", rows:[] };
      });
      var templates = {};
      function template(name){
        if (!templates[name]) templates[name] = fetchTemplate(name);
        return templates[name];
      }
      var namesInDrive = null;
      function driveNames(){
        if (!namesInDrive) namesInDrive = despesasFolder().then(function(id){ return window.QuadroDrive.listChildren(id); })
          .then(function(files){ var m = {}; files.forEach(function(f){ m[f.name] = true; }); return m; });
        return namesInDrive;
      }
      var written = [], errors = [], needDrive = false;
      var names = Object.keys(outputs).sort();
      var chain = Promise.resolve();
      names.forEach(function(name){
        var o = outputs[name];
        chain = chain.then(function(){
          var tplName = o.kind === "despesas" ? "Despesas.xlsx" : "Combustiveis.xlsx";
          var sig = JSON.stringify([tplName, o.items || o.rows]);
          // Unchanged expenses: skip without downloading the template, unless the file was
          // deleted from the folder (checked once per session, or when "Gravar Excel agora" is used).
          var needed;
          if (force || sigs[name] !== sig) needed = Promise.resolve(true);
          else if (excelFilesSeen[name]) needed = Promise.resolve(false);
          else needed = driveNames().then(function(present){
            if (present[name]) excelFilesSeen[name] = true;
            return !present[name];
          }).catch(function(){ return false; });
          return needed.then(function(yes){
            if (!yes) return;
            return template(tplName).then(function(tpl){
              return o.kind === "despesas"
                ? window.QuadroExcel.buildDespesas(tpl, o.year, o.items)
                : window.QuadroExcel.buildCombustiveis(tpl, o.rows);
            }).then(function(bytes){ return putExcel(name, bytes); }).then(function(){
              sigs[name] = sig;
              excelFilesSeen[name] = true;
              written.push(name);
            });
          }).catch(function(e){
            if (e && e.notConnected) needDrive = true;
            else errors.push(e && e.message ? e.message : String(e));
          });
        });
      });
      return chain.then(function(){
        try { localStorage.setItem(sigKey, JSON.stringify(sigs)); } catch(e){}
        var d = new Date(), at = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
        if (needDrive){
          updateDriveBanner();
          setExcelStatus("Despesas por gravar no Excel: liga a tua Google Drive.", true, true);
        }
        else if (errors.length) setExcelStatus("Excel não atualizado: " + errors[0], true, true);
        else if (written.length) setExcelStatus("Excel atualizado às " + at + ": " + written.join(", "), false, false);
        else if (names.length) setExcelStatus("Excel em dia (pasta Despesas do Google Drive).", false, false);
        else setExcelStatus("", false, false);
      });
    }).then(function(){
      excelSyncRunning = false;
      if (excelSyncAgain){ excelSyncAgain = false; return runExcelSync(false); }
    }, function(e){
      excelSyncRunning = false;
      setExcelStatus("Excel não atualizado: " + (e && e.message ? e.message : e), true, true);
    });
  }

  // ---------- client ops ----------
  function addClient(name){
    var id = genId();
    clients[id] = { name:name.trim(), color:nextPaletteColor(), order:Date.now(), updatedAt:Date.now() };
    saveStore(); renderClientsList(); render();
    return id;
  }
  function renameClient(id, name){
    if (!clients[id] || !name.trim()) return;
    clients[id].name = name.trim();
    clients[id].updatedAt = Date.now();
    saveStore(); render();
  }
  function recolorClient(id, color){
    if (!clients[id]) return;
    clients[id].color = color;
    clients[id].updatedAt = Date.now();
    saveStore(); renderClientsList(); render();
  }
  function deleteClient(id){
    delete clients[id];
    if (activeClientFilter === id) activeClientFilter = null;
    saveStore();
  }

  // ---------- shared client select ----------
  function populateClientSelect(selectId, selectedId){
    var sel = document.getElementById(selectId);
    sel.innerHTML = "";
    var noneOpt = el("option", "", "Sem cliente"); noneOpt.value = "";
    sel.appendChild(noneOpt);
    Object.keys(clients).sort(function(a,b){ return (clients[a].order||0) - (clients[b].order||0); }).forEach(function(cid){
      var opt = el("option", "", escapeHtml(clients[cid].name));
      opt.value = cid;
      sel.appendChild(opt);
    });
    sel.value = selectedId || "";
  }
  function setSegValue(segId, value){
    var seg = document.getElementById(segId);
    seg.dataset.value = value;
    Array.prototype.forEach.call(seg.querySelectorAll("button"), function(btn){
      btn.classList.toggle("active", btn.dataset.val === value);
    });
  }

  // ---------- task modal ----------
  // preset (optional, for new tasks): { title, priority, due, clientId } — e.g. from the quick-add box.
  function openTaskModal(id, presetStatus, preset){
    editingTaskId = id || null;
    var overlay = document.getElementById("taskModalOverlay");
    var title = document.getElementById("taskModalTitle");
    var deleteBtn = document.getElementById("deleteTaskBtn");
    var focusId = "taskTitle";
    var fromMeeting = id && tasks[id] && tasks[id].meetingId && meetings[tasks[id].meetingId] ? tasks[id].meetingId : null;
    var link = document.getElementById("taskMeetingLink");
    link.hidden = !fromMeeting;
    if (fromMeeting){
      link.innerHTML = "";
      link.appendChild(document.createTextNode("Ação da reunião "));
      var open = el("button", "link-btn");
      open.type = "button";
      open.textContent = "«" + meetings[fromMeeting].title + "» de " + formatDateShort(meetings[fromMeeting].date);
      open.addEventListener("click", function(){ closeTaskModal(); openMeetingModal(fromMeeting); });
      link.appendChild(open);
    }
    if (id && tasks[id]){
      var t = tasks[id];
      title.textContent = "Editar tarefa";
      document.getElementById("taskTitle").value = t.title;
      populateTaskClientSelect(t.clientId);
      populateTaskProjectSelect(t.projectId);
      setSegValue("prioritySeg", t.priority || "media");
      setSegValue("statusSeg", t.status || "todo");
      document.getElementById("taskDue").value = t.due || "";
      document.getElementById("taskRepeat").value = REPEAT_LABEL[t.repeat] ? t.repeat : "";
      document.getElementById("taskNotes").value = t.notes || "";
      pointsDraft = (t.points || []).map(function(p){ return { id:p.id, text:p.text, done:!!p.done }; });
      deleteBtn.hidden = false;
      resetConfirm(deleteBtn, "Eliminar");
    } else {
      var p = preset || {};
      title.textContent = "Nova tarefa";
      document.getElementById("taskTitle").value = p.title || "";
      populateTaskClientSelect(p.clientId || activeClientFilter);
      populateTaskProjectSelect(null);
      setSegValue("prioritySeg", p.priority || "media");
      setSegValue("statusSeg", presetStatus || "todo");
      document.getElementById("taskDue").value = p.due || "";
      document.getElementById("taskRepeat").value = "";
      document.getElementById("taskNotes").value = "";
      pointsDraft = [];
      deleteBtn.hidden = true;
      // Title already written in the quick box → go straight to the client, then the work points.
      if (p.title) focusId = document.getElementById("taskClient").value ? "newPointInput" : "taskClient";
    }
    document.getElementById("taskClientError").hidden = true;
    document.getElementById("taskNewClientRow").hidden = true;
    document.getElementById("newPointInput").value = "";
    renderPointsDraft();
    renderQuickPreview();
    overlay.hidden = false;
    setTimeout(function(){ document.getElementById(focusId).focus(); }, 0);
  }

  // Client list for the task window, with an option to create a client without leaving it.
  function populateTaskClientSelect(selectedId){
    populateClientSelect("taskClient", selectedId);
    var sel = document.getElementById("taskClient");
    sel.options[0].textContent = "— Escolher cliente —";
    var newOpt = el("option", "", "+ Novo cliente…");
    newOpt.value = "__new__";
    sel.appendChild(newOpt);
  }
  // Existing projects: the chosen client's first, then the others; finished ones marked.
  function populateTaskProjectSelect(selectedId){ populateProjectSelect("taskProject", "taskClient", selectedId); }
  function populateProjectSelect(selectId, clientSelectId, selectedId){
    var sel = document.getElementById(selectId);
    var clientId = document.getElementById(clientSelectId).value;
    sel.innerHTML = "";
    var none = el("option", "", "Sem projeto");
    none.value = "";
    sel.appendChild(none);
    var ids = Object.keys(projects).sort(function(a, b){
      var sa = PROJECT_STATUS_ORDER[projects[a].status] || 0, sb = PROJECT_STATUS_ORDER[projects[b].status] || 0;
      if (sa !== sb) return sa - sb;
      return String(projects[a].name).localeCompare(String(projects[b].name), "pt");
    });
    function option(pid){
      var p = projects[pid];
      var label = p.name;
      if (p.clientId !== clientId && clientName(p.clientId)) label += " — " + clientName(p.clientId);
      if (p.status === "concluido") label += " (concluído)";
      var o = el("option", "");
      o.textContent = label;
      o.value = pid;
      return o;
    }
    var mine = clientId && clients[clientId] ? ids.filter(function(pid){ return projects[pid].clientId === clientId; }) : [];
    var others = ids.filter(function(pid){ return mine.indexOf(pid) < 0; });
    if (mine.length){
      var g1 = document.createElement("optgroup");
      g1.label = "Projetos de " + clientName(clientId);
      mine.forEach(function(pid){ g1.appendChild(option(pid)); });
      sel.appendChild(g1);
    }
    if (others.length){
      var g2 = document.createElement("optgroup");
      g2.label = mine.length ? "Outros projetos" : "Projetos";
      others.forEach(function(pid){ g2.appendChild(option(pid)); });
      sel.appendChild(g2);
    }
    if (!ids.length) none.textContent = "Sem projetos criados";
    sel.value = selectedId && projects[selectedId] ? selectedId : "";
  }
  // Choosing a project of a client while the task has no client yet fills in that client.
  function onTaskProjectChange(){
    var pid = document.getElementById("taskProject").value;
    var clientSel = document.getElementById("taskClient");
    var p = pid && projects[pid];
    if (p && p.clientId && clients[p.clientId] && (!clientSel.value || clientSel.value === "__new__")){
      clientSel.value = p.clientId;
      document.getElementById("taskClientError").hidden = true;
      document.getElementById("taskNewClientRow").hidden = true;
      populateTaskProjectSelect(pid);
    }
  }

  function onTaskClientChange(){
    var sel = document.getElementById("taskClient");
    var row = document.getElementById("taskNewClientRow");
    document.getElementById("taskClientError").hidden = true;
    if (sel.value !== "__new__") populateTaskProjectSelect(document.getElementById("taskProject").value);
    if (sel.value === "__new__"){
      row.hidden = false;
      document.getElementById("taskNewClientName").focus();
    } else {
      row.hidden = true;
    }
  }
  function createClientFromTaskModal(){
    var input = document.getElementById("taskNewClientName");
    var name = input.value.trim();
    if (!name){ input.focus(); return; }
    var id = addClient(name);
    populateTaskClientSelect(id);
    populateTaskProjectSelect(document.getElementById("taskProject").value);
    input.value = "";
    document.getElementById("taskNewClientRow").hidden = true;
    document.getElementById("newPointInput").focus();
  }

  // ---------- work points (checklist inside a task) ----------
  var pointsDraft = [];
  function renderPointsDraft(){
    var list = document.getElementById("taskPointsList");
    list.innerHTML = "";
    if (pointsDraft.length === 0){ list.appendChild(el("div", "hint", "Sem pontos de trabalho. Escreve abaixo e carrega Enter.")); return; }
    pointsDraft.forEach(function(item){
      var row = el("div", "action-item");
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = !!item.done;
      cb.setAttribute("aria-label", "Ponto feito");
      cb.addEventListener("change", function(){ item.done = cb.checked; renderPointsDraft(); });
      row.appendChild(cb);
      var text = el("span", "action-text" + (item.done ? " done" : ""));
      text.textContent = item.text;
      row.appendChild(text);
      var rm = el("button", "icon-btn", "×");
      rm.type = "button"; rm.title = "Remover ponto";
      rm.addEventListener("click", function(){
        pointsDraft = pointsDraft.filter(function(a){ return a.id !== item.id; });
        renderPointsDraft();
      });
      row.appendChild(rm);
      list.appendChild(row);
    });
    list.scrollTop = list.scrollHeight;
  }
  function addPointDraft(){
    var input = document.getElementById("newPointInput");
    if (!input.value.trim()) return;
    pointsDraft.push({ id:genId(), text:input.value.trim(), done:false });
    input.value = "";
    renderPointsDraft();
  }
  function closeTaskModal(){ document.getElementById("taskModalOverlay").hidden = true; editingTaskId = null; }

  // ---------- meeting modal ----------
  // ---------- tool trial (ensaio de ferramenta) ----------
  // A trial is a meeting with a `trial` object, so it syncs like any meeting (no database change)
  // and shows up in the agenda, the client's history and the visit brief. The form compares the
  // customer's current tool with the proposed one under the same conditions; S and F are derived
  // from Vc, the diameter and the feed, so they always match the recorded cutting data.
  var TRIAL_OPS = { fres:"Fresagem", torn:"Torneamento", fur:"Furação" };
  var TRIAL_OPNAMES = {
    fres:["Desbaste","Semi-acabamento","Acabamento","Fresagem de cavidade","Facejamento","Fresagem de esquadria"],
    torn:["Desbaste exterior","Acabamento exterior","Interior","Facejamento","Ranhurar / cortar"],
    fur:["Furação","Furação profunda","Alargamento"]
  };
  // ISO material groups (ISO 513) with the subgroups used in tool catalogues (Kennametal): the
  // letter alone means "no subgroup" and is still accepted (trials saved before keep it).
  // [value, text, main group]
  var TRIAL_ISO = [
    ["P","P · Aço (sem subgrupo)","P"],
    ["P0","P0 · Aço de baixo carbono, apara longa (< 0,25 % C)","P"],
    ["P1","P1 · Aço de corte fácil, apara curta","P"],
    ["P2","P2 · Aço carbono médio / alto (> 0,25 % C)","P"],
    ["P3","P3 · Aço ligado e de ferramenta (< 330 HB)","P"],
    ["P4","P4 · Aço ligado e de ferramenta (340–450 HB)","P"],
    ["P5","P5 · Inox ferrítico, martensítico e PH (< 330 HB)","P"],
    ["P6","P6 · Inox ferrítico, martensítico e PH (340–450 HB)","P"],
    ["M","M · Inox (sem subgrupo)","M"],
    ["M1","M1 · Inox austenítico (130–200 HB)","M"],
    ["M2","M2 · Inox austenítico de alta resistência e inox fundido (150–230 HB)","M"],
    ["M3","M3 · Inox duplex (135–275 HB)","M"],
    ["K","K · Ferro fundido (sem subgrupo)","K"],
    ["K1","K1 · Ferro fundido cinzento","K"],
    ["K2","K2 · Ferro fundido nodular e vermicular (< 600 MPa)","K"],
    ["K3","K3 · Ferro fundido nodular de alta resistência e ADI (> 600 MPa)","K"],
    ["N","N · Não ferrosos (sem subgrupo)","N"],
    ["N1","N1 · Alumínio forjado / laminado","N"],
    ["N2","N2 · Alumínio fundido (< 12,2 % Si)","N"],
    ["N3","N3 · Alumínio de alto silício (> 12,2 % Si)","N"],
    ["N4","N4 · Ligas de cobre (latão, bronze, cobre)","N"],
    ["N5","N5 · Plásticos e compósitos","N"],
    ["S","S · Superligas / titânio (sem subgrupo)","S"],
    ["S1","S1 · Superligas de ferro","S"],
    ["S2","S2 · Superligas de cobalto","S"],
    ["S3","S3 · Superligas de níquel","S"],
    ["S4","S4 · Titânio e ligas de titânio","S"],
    ["H","H · Material endurecido (sem subgrupo)","H"],
    ["H1","H1 · Endurecido 44–48 HRC","H"],
    ["H2","H2 · Endurecido 48–55 HRC","H"],
    ["H3","H3 · Endurecido 56–60 HRC","H"],
    ["H4","H4 · Endurecido > 60 HRC e ferro fundido coquilhado","H"]
  ];
  // kc1 reference (N/mm²) for each group and subgroup; always editable in the form.
  var TRIAL_KC = { P:2000, P0:1500, P1:1600, P2:1800, P3:2000, P4:2300, P5:1900, P6:2300,
    M:2300, M1:2200, M2:2400, M3:2500, K:1200, K1:1100, K2:1300, K3:1500,
    N:800, N1:700, N2:800, N3:900, N4:900, N5:300, S:2600, S1:2400, S2:2700, S3:2800, S4:1600,
    H:3500, H1:3000, H2:3500, H3:4000, H4:4500 };
  function trialKc(iso){ return TRIAL_KC[iso] || TRIAL_KC[String(iso || "").charAt(0)]; }
  // Sections under the general data. Field: [id, label, required, type, unit, options or placeholder]
  var TRIAL_SECTIONS = [
    ["Máquina", [
      ["maquina","Tipo de máquina",1,"select",["Centro de maquinação 3 eixos","Centro de maquinação 5 eixos","Torno CNC","Torno multitarefas","Torno automático (suíço)","Fresadora convencional","Furadora / roscadora"]],
      ["modelo","Marca e modelo",0,"text"],
      ["comando","Comando",0,"select",["Fanuc","Siemens","Heidenhain","Mazatrol","Fagor","OSP (Okuma)","Outro"]],
      ["cone","Cone / fixação",1,"select",["BT40","BT50","SK40 / DIN 69871","SK50 / DIN 69871","HSK-A63","HSK-A100","CAT40","Capto C6","VDI 40","Outro"]],
      ["smax","Rotação máxima",1,"number","rpm"],
      ["pmax","Potência do spindle",1,"number","kW"],
      ["estab","Estabilidade da fixação",1,"select",["Boa","Média","Fraca (vibração)"]]
    ]],
    ["Refrigeração", [
      ["refrig","Tipo de refrigeração",1,"select",["Emulsão","Óleo integral","MQL (micro-lubrificação)","Ar comprimido","A seco"]],
      ["refapl","Aplicação",1,"select",["Externa","Interna (pelo spindle)","Interna + externa"]],
      ["pressao","Pressão",0,"number","bar"],
      ["conc","Concentração",0,"number","%"]
    ]],
    ["Material da peça", [
      ["material","Designação",1,"text","Qualquer norma: 1.2738, C45, AISI 316L, GGG40, 7075…"],
      ["iso","Grupo ISO",1,"select",TRIAL_ISO],
      ["dureza","Dureza",1,"text"],
      ["kc","kc1 (editável)",0,"number","N/mm²"]
    ]]
  ];
  var TRIAL_RESULT = [
    ["desgaste","Desgaste observado",1,"select",["Desgaste de flanco uniforme","Cratera","Lascagem da aresta","Aresta postiça (BUE)","Entalhe (notch)","Deformação plástica","Quebra"]],
    ["apara","Apara",0,"select",["Curta / fragmentada","Em espiral","Longa / enrolada"]],
    ["ra","Rugosidade obtida",0,"number","Ra µm"],
    ["vib","Vibração / ruído",0,"select",["Nenhuma","Ligeira","Forte"]],
    ["conclusao","Conclusão",1,"select",["Aprovado","Aprovado com otimização","Não aprovado"]],
    ["proximo","Próximo passo",0,"text"]
  ];
  // Comparison rows: [key, label, unit, required, operations ("*" = all), "calc" for derived values]
  var TRIAL_ROWS = [
    ["marca","Marca","",1,"*"], ["ref","Referência / n.º material","",1,"*"], ["classe","Classe / revestimento","",0,"*"],
    ["d","Diâmetro da ferramenta D","mm",1,"fres fur"], ["dp","Diâmetro da peça D","mm",1,"torn"],
    ["z","N.º de dentes z","",1,"fres"], ["vc","Velocidade de corte Vc","m/min",1,"*"], ["s","Rotação S","rpm",0,"*","calc"],
    ["fz","Avanço por dente fz","mm/z",1,"fres"], ["fn","Avanço por rotação fn","mm/rot",1,"torn fur"], ["f","Avanço da mesa F","mm/min",0,"*","calc"],
    ["ap","Profundidade de corte ap","mm",1,"fres torn"], ["ae","Largura de corte ae","mm",1,"fres"], ["prof","Profundidade do furo","mm",1,"fur"],
    ["bal","Balanço da ferramenta","mm",0,"fres fur"], ["vida","Vida da ferramenta","peças",1,"*"], ["tciclo","Tempo de ciclo","min/peça",1,"*"],
    ["preco","Preço da ferramenta","€",0,"*"], ["arestas","Arestas / reafiações","",0,"*"]
  ];
  var TEXT_ROWS = { marca:1, ref:1, classe:1 };
  var editingTrialId = null, trialOp = "fres", trialRowCache = {};

  function trialEl(id){ return document.getElementById("trial_" + id); }
  function trialStr(id){ var e = trialEl(id); return e ? String(e.value).trim() : ""; }
  function trialNum(id){ var v = parseFloat(trialStr(id).replace(",", ".")); return isNaN(v) ? NaN : v; }
  function trialFmt(v, d){ return isFinite(v) ? v.toLocaleString("pt-PT", { maximumFractionDigits:d || 0, minimumFractionDigits:d || 0 }) : "—"; }
  function trialRowApplies(r){ return r[4] === "*" || r[4].split(" ").indexOf(trialOp) >= 0; }

  function trialFieldHtml(f, value){
    var id = "trial_" + f[0], v = value == null ? "" : String(value);
    var label = '<label for="' + id + '">' + escapeHtml(f[1]) + (f[2] ? ' <span class="req">*</span>' : "") +
      (f[3] === "number" && f[4] ? ' <span class="hint-inline">' + escapeHtml(f[4]) + "</span>" : "") + "</label>";
    var input;
    if (f[3] === "select"){
      var group = null, groups = { P:"P · Aço", M:"M · Inox", K:"K · Ferro fundido", N:"N · Não ferrosos", S:"S · Superligas e titânio", H:"H · Materiais endurecidos" };
      input = '<select id="' + id + '"' + (f[2] ? " required" : "") + '><option value="">Escolher…</option>' + f[4].map(function(o){
        var val = Array.isArray(o) ? o[0] : o, text = Array.isArray(o) ? o[1] : o, head = "";
        if (Array.isArray(o) && o[2] && o[2] !== group){
          head = (group ? "</optgroup>" : "") + '<optgroup label="' + escapeHtml(groups[o[2]] || o[2]) + '">';
          group = o[2];
        }
        return head + '<option value="' + escapeHtml(val) + '"' + (val === v ? " selected" : "") + ">" + escapeHtml(text) + "</option>";
      }).join("") + (group ? "</optgroup>" : "") + "</select>";
    } else {
      input = '<input id="' + id + '" type="' + (f[3] === "number" ? "text\" inputmode=\"decimal" : "text") + '"' + (f[2] ? " required" : "") + ' value="' + escapeHtml(v) + '"' +
        (f[3] === "text" && f[4] ? ' placeholder="' + escapeHtml(f[4]) + '" autocomplete="off"' : "") + " />";
    }
    return '<div class="field">' + label + input + "</div>";
  }

  // Draws the generated parts of the form from saved values (t = trial object or {}).
  function renderTrialForm(t){
    var vals = t.fields || {};
    document.getElementById("trialSections").innerHTML = TRIAL_SECTIONS.map(function(sec){
      return '<fieldset class="trial-section"><legend>' + escapeHtml(sec[0]) + '</legend><div class="trial-grid">' +
        sec[1].map(function(f){ return trialFieldHtml(f, vals[f[0]]); }).join("") + "</div></fieldset>";
    }).join("");
    var mat = trialEl("material");
    if (mat) mat.parentNode.insertAdjacentHTML("beforeend", '<span class="trial-mat-hint" id="trialMaterialHint" role="status"></span>');
    document.getElementById("trialResultFields").innerHTML = TRIAL_RESULT.map(function(f){ return trialFieldHtml(f, vals[f[0]]); }).join("");
    renderTrialRows(t.a || {}, t.b || {});
  }

  function renderTrialRows(a, b){
    // Values typed for another operation are kept, so switching back and forth loses nothing.
    var keep = trialRowCache;
    document.querySelectorAll("#trialCmpBody input").forEach(function(i){ if (!i.readOnly) keep[i.id] = i.value; });
    document.getElementById("trialCmpBody").innerHTML = TRIAL_ROWS.filter(trialRowApplies).map(function(r){
      function cell(side, src){
        var id = "trial_" + r[0] + "_" + side;
        var aria = ' aria-label="' + escapeHtml(r[1] + (side === "a" ? " (atual)" : " (ensaio)")) + '"';
        if (r[5] === "calc") return '<td><input id="' + id + '" class="trial-calc" readonly tabindex="-1"' + aria + " /></td>";
        var v = keep[id] !== undefined ? keep[id] : (src[r[0]] != null ? src[r[0]] : (r[0] === "arestas" ? "1" : ""));
        return '<td><input id="' + id + '" type="text"' + (TEXT_ROWS[r[0]] ? "" : ' inputmode="decimal"') + (r[3] ? " required" : "") +
          ' value="' + escapeHtml(String(v)) + '"' + (r[0] === "marca" && side === "b" ? ' placeholder="Kennametal"' : "") + aria + " /></td>";
      }
      return "<tr><th scope=\"row\">" + escapeHtml(r[1]) + (r[3] ? ' <span class="req">*</span>' : "") +
        (r[2] ? ' <span class="hint-inline">' + escapeHtml(r[2]) + "</span>" : "") + "</th>" + cell("a", a) + cell("b", b) + "</tr>";
    }).join("");
    var kind = document.getElementById("trialKind"), cur = kind.value;
    kind.innerHTML = '<option value="">Escolher…</option>' + TRIAL_OPNAMES[trialOp].map(function(o){
      return '<option' + (o === cur ? " selected" : "") + ">" + escapeHtml(o) + "</option>";
    }).join("");
    document.querySelectorAll("#trialOpSeg button").forEach(function(btn){ btn.classList.toggle("active", btn.dataset.val === trialOp); });
    calcTrial();
  }

  // Speed, feed, removal rate, estimated power and tool cost per part for one side ("a" | "b").
  function calcTrialSide(s){
    var kc = trialNum("kc") || trialKc(trialStr("iso")) || NaN;
    var vc = trialNum("vc_" + s), D = trialOp === "torn" ? trialNum("dp_" + s) : trialNum("d_" + s);
    var S = 1000 * vc / (Math.PI * D), F, Q, P;
    if (trialOp === "fres"){
      F = trialNum("fz_" + s) * trialNum("z_" + s) * S;
      Q = trialNum("ap_" + s) * trialNum("ae_" + s) * F / 1000;
      P = trialNum("ap_" + s) * trialNum("ae_" + s) * F * kc / 6e7;
    } else if (trialOp === "torn"){
      F = trialNum("fn_" + s) * S;
      Q = vc * trialNum("ap_" + s) * trialNum("fn_" + s);
      P = Q * kc / 6e4;
    } else {
      F = trialNum("fn_" + s) * S;
      Q = D * trialNum("fn_" + s) * vc / 4;
      P = Q * kc / 6e4;
    }
    var edges = trialNum("arestas_" + s) || 1;
    return { S:S, F:F, Q:Q, P:P, cost: trialNum("preco_" + s) / (edges * trialNum("vida_" + s)), t: trialNum("tciclo_" + s) };
  }

  function calcTrial(){
    var a = calcTrialSide("a"), b = calcTrialSide("b");
    ["a", "b"].forEach(function(s){
      var x = s === "a" ? a : b;
      if (trialEl("s_" + s)) trialEl("s_" + s).value = trialFmt(x.S);
      if (trialEl("f_" + s)) trialEl("f_" + s).value = trialFmt(x.F);
    });
    function row(k, x, y, d){ return '<span class="k">' + k + '</span><span class="v">' + trialFmt(x, d) + '</span><span class="v hot">' + trialFmt(y, d) + "</span>"; }
    document.getElementById("trialResult").innerHTML = '<span></span><span class="h">Atual</span><span class="h">Ensaio</span>' +
      row("S (rpm)", a.S, b.S) + row("F (mm/min)", a.F, b.F) + row("Remoção (cm³/min)", a.Q, b.Q, 1) +
      row("Potência est. (kW)", a.P, b.P, 2) + row("Ferramenta €/peça", a.cost, b.cost, 2) + row("Ciclo (min/peça)", a.t, b.t, 1);
    var gain = (a.t / b.t - 1) * 100, lote = trialNum("lote"), saved = (a.t - b.t) * lote / 60;
    document.getElementById("trialGain").textContent = isFinite(gain) ? (gain >= 0 ? "+" : "") + trialFmt(gain) + " %" : "—";
    document.getElementById("trialGainText").textContent = isFinite(gain)
      ? "produtividade com a proposta" + (lote > 0 && isFinite(saved) ? " · " + trialFmt(saved, 1) + " h poupadas em " + trialFmt(lote) + " peças" : "")
      : "preenche Vc, avanços, diâmetro e tempos de ciclo para ver o ganho";
    var smax = trialNum("smax"), pmax = trialNum("pmax"), msgs = [];
    [["atual", a], ["ensaio", b]].forEach(function(p){
      if (isFinite(p[1].S) && smax > 0 && p[1].S > smax) msgs.push(["warn", "S do " + p[0] + " (" + trialFmt(p[1].S) + " rpm) acima da rotação máxima da máquina."]);
      if (isFinite(p[1].P) && pmax > 0 && p[1].P > pmax * 0.8) msgs.push(["warn", "Potência estimada do " + p[0] + " acima de 80 % do spindle."]);
    });
    if (isFinite(a.cost) && isFinite(b.cost)) msgs.push([b.cost <= a.cost ? "ok" : "warn", "Custo de ferramenta por peça " + (b.cost <= a.cost ? "desce " : "sobe ") + trialFmt(Math.abs(b.cost - a.cost), 2) + " €."]);
    document.getElementById("trialMsgs").innerHTML = msgs.map(function(m){ return '<li class="' + m[0] + '">' + escapeHtml(m[1]) + "</li>"; }).join("");
    return { a:a, b:b, gain:gain };
  }

  // Required fields still empty (number fields must be > 0), in form order.
  function trialMissing(){
    return Array.prototype.filter.call(document.querySelectorAll("#trialModalOverlay [required]"), function(e){
      var v = String(e.value).trim();
      if (!v) return true;
      if (e.getAttribute("inputmode") === "decimal"){ var n = parseFloat(v.replace(",", ".")); return !(n > 0); }
      return false;
    });
  }
  function trialFieldName(e){
    if (e.getAttribute("aria-label")) return e.getAttribute("aria-label");
    var lab = e.id && document.querySelector('label[for="' + e.id + '"]');
    return lab ? lab.firstChild.textContent.trim() : e.id;
  }
  function showTrialMissing(list){
    document.querySelectorAll("#trialModalOverlay .is-invalid").forEach(function(e){ e.classList.remove("is-invalid"); });
    var box = document.getElementById("trialMissing");
    if (!list.length){ box.hidden = true; return; }
    list.forEach(function(e){ e.classList.add("is-invalid"); });
    box.hidden = false;
    box.innerHTML = "<strong>Faltam " + list.length + " campo" + (list.length > 1 ? "s" : "") + " obrigatório" + (list.length > 1 ? "s" : "") + ":</strong> " +
      list.map(function(e){ return '<button type="button" class="link-btn" data-go="' + escapeHtml(e.id) + '">' + escapeHtml(trialFieldName(e)) + "</button>"; }).join(", ");
  }

  function readTrial(){
    var fields = {}, a = {}, b = {};
    TRIAL_SECTIONS.forEach(function(sec){ sec[1].forEach(function(f){ fields[f[0]] = trialStr(f[0]); }); });
    TRIAL_RESULT.forEach(function(f){ fields[f[0]] = trialStr(f[0]); });
    ["contacto", "peca", "lote", "notas"].forEach(function(k){ fields[k] = trialStr(k); });
    fields.kind = document.getElementById("trialKind").value;
    TRIAL_ROWS.filter(trialRowApplies).forEach(function(r){
      if (r[5] === "calc") return;
      a[r[0]] = trialStr(r[0] + "_a"); b[r[0]] = trialStr(r[0] + "_b");
    });
    var c = calcTrial();
    function round(x, d){ return isFinite(x) ? Math.round(x * Math.pow(10, d)) / Math.pow(10, d) : null; }
    return { op:trialOp, fields:fields, a:a, b:b,
      photos:trialPhotos.map(function(p){ return { id:p.id, name:p.name, caption:p.caption || "", w:p.w, h:p.h, addedAt:p.addedAt }; }),
      calc:{ sA:round(c.a.S, 0), sB:round(c.b.S, 0), fA:round(c.a.F, 0), fB:round(c.b.F, 0), gain:round(c.gain, 1) } };
  }

  // New trial for a client: reuse the machine, coolant and material of that client's last trial.
  function lastTrialFields(cid){
    var best = null;
    Object.keys(meetings).forEach(function(id){
      var m = meetings[id];
      if (m.trial && m.clientId === cid && id !== editingTrialId && (!best || (m.date || "") > (best.date || ""))) best = m;
    });
    return best ? best.trial.fields || {} : null;
  }
  function prefillTrialFromClient(){
    if (editingTrialId) return;
    var prev = lastTrialFields(document.getElementById("trialClient").value);
    if (!prev) return;
    TRIAL_SECTIONS.forEach(function(sec){ sec[1].forEach(function(f){
      var e = trialEl(f[0]);
      if (e && !String(e.value).trim() && prev[f[0]]) e.value = prev[f[0]];
    }); });
    applyMaterial();
    calcTrial();
  }

  // ---------- trial report as PDF ----------
  // Builds a printable page from what is in the form (a draft too) and opens the browser's print
  // dialog, where "Guardar como PDF" saves it; on phones the share/print sheet does the same.
  // Everything is made on the device. The file name suggested by the browser is the page title.
  function trialOptionText(f, v){
    if (f[3] !== "select" || !v) return v;
    var hit = f[4].filter(function(o){ return Array.isArray(o) && o[0] === v; })[0];
    return hit ? hit[1] : v;
  }
  function buildTrialReport(){
    var t = readTrial(), c = calcTrial(), f = t.fields, missing = trialMissing().length;
    var client = clients[document.getElementById("trialClient").value], proj = projects[document.getElementById("trialProject").value];
    var date = document.getElementById("trialDate").value;
    function esc(v){ return escapeHtml(v == null || v === "" ? "—" : String(v)); }
    function pairs(list){
      return "<dl class=\"pr-grid\">" + list.filter(function(p){ return p[1]; }).map(function(p){
        return "<div><dt>" + escapeHtml(p[0]) + "</dt><dd>" + esc(p[1]) + "</dd></div>";
      }).join("") + "</dl>";
    }
    function section(title, body){ return "<section class=\"pr-section\"><h2>" + escapeHtml(title) + "</h2>" + body + "</section>"; }
    var h = "<header class=\"pr-head\"><img src=\"brand/logo-simbolo.svg\" alt=\"\" width=\"28\" height=\"28\" />" +
      "<div><h1>Relatório de ensaio de ferramenta</h1><p>" + esc(client ? client.name : "Sem cliente") + " · " + esc(validIso(date) ? formatDateShort(date) : date) + "</p></div></header>";
    if (missing) h += "<p class=\"pr-draft\">Rascunho: faltam " + missing + " campo" + (missing > 1 ? "s" : "") + " obrigatório" + (missing > 1 ? "s" : "") + ".</p>";
    h += section("Ensaio", pairs([["Cliente", client ? client.name : ""], ["Projeto", proj ? proj.name : ""], ["Data", validIso(date) ? formatDateShort(date) : ""],
      ["Contacto", f.contacto], ["Peça", f.peca], ["Operação", TRIAL_OPS[t.op] + (f.kind ? " · " + f.kind : "")], ["Peças por lote", f.lote]]));
    TRIAL_SECTIONS.forEach(function(sec){
      h += section(sec[0], pairs(sec[1].map(function(x){ return [x[1] + (x[3] === "number" && x[4] ? " (" + x[4] + ")" : ""), trialOptionText(x, f[x[0]])]; })));
    });
    var rows = TRIAL_ROWS.filter(trialRowApplies).map(function(r){
      var a = r[5] === "calc" ? trialStr(r[0] + "_a") : t.a[r[0]], b = r[5] === "calc" ? trialStr(r[0] + "_b") : t.b[r[0]];
      if (!a && !b) return "";
      return "<tr><th>" + escapeHtml(r[1]) + (r[2] ? " <span>" + escapeHtml(r[2]) + "</span>" : "") + "</th><td>" + esc(a) + "</td><td>" + esc(b) + "</td></tr>";
    }).join("");
    h += section("Ferramenta e parâmetros de corte", "<table class=\"pr-table\"><thead><tr><th></th><th>Atual (concorrente)</th><th>Ensaio (proposta)</th></tr></thead><tbody>" + rows + "</tbody></table>");
    function n(v, d){ return trialFmt(v, d); }
    var res = [["Rotação S (rpm)", n(c.a.S), n(c.b.S)], ["Avanço F (mm/min)", n(c.a.F), n(c.b.F)], ["Remoção (cm³/min)", n(c.a.Q, 1), n(c.b.Q, 1)],
      ["Potência estimada (kW)", n(c.a.P, 2), n(c.b.P, 2)], ["Ferramenta (€/peça)", n(c.a.cost, 2), n(c.b.cost, 2)], ["Ciclo (min/peça)", n(c.a.t, 1), n(c.b.t, 1)]];
    h += section("Resultado calculado", "<div class=\"pr-result\"><table class=\"pr-table\"><thead><tr><th></th><th>Atual</th><th>Ensaio</th></tr></thead><tbody>" +
      res.map(function(r){ return "<tr><th>" + r[0] + "</th><td>" + r[1] + "</td><td>" + r[2] + "</td></tr>"; }).join("") + "</tbody></table>" +
      "<div class=\"pr-gain\"><strong>" + escapeHtml(document.getElementById("trialGain").textContent) + "</strong><span>" + escapeHtml(document.getElementById("trialGainText").textContent) + "</span></div></div>" +
      (document.getElementById("trialMsgs").innerHTML ? "<ul class=\"pr-msgs\">" + document.getElementById("trialMsgs").innerHTML + "</ul>" : ""));
    h += section("Resultado do ensaio", pairs(TRIAL_RESULT.map(function(x){ return [x[1] + (x[3] === "number" && x[4] ? " (" + x[4] + ")" : ""), trialOptionText(x, f[x[0]])]; })) +
      (f.notas ? "<h3>Notas</h3><p class=\"pr-notes\">" + escapeHtml(f.notas) + "</p>" : ""));
    if (trialPhotos.length){
      h += "<section class=\"pr-section pr-photos\"><h2>Fotos</h2><div class=\"pr-photo-grid\">" + trialPhotos.map(function(p){
        var url = trialPhotoUrls[p.id];
        return "<figure>" + (url ? "<img src=\"" + url + "\" alt=\"\" />" : "<div class=\"pr-photo-missing\">Foto guardada noutro dispositivo</div>") +
          (p.caption ? "<figcaption>" + escapeHtml(p.caption) + "</figcaption>" : "") + "</figure>";
      }).join("") + "</div></section>";
    }
    h += "<footer class=\"pr-foot\">Valores S, F, remoção e potência calculados a partir dos dados registados (kc1 " + esc(trialStr("kc") || trialKc(f.iso)) + " N/mm²). Gerado com Nuvanea a " + formatDateShort(todayStr()) + ".</footer>";
    return { html:h, title:"Ensaio " + (client ? client.name + " " : "") + (validIso(date) ? date : "") + (t.b.ref ? " " + t.b.ref : "") };
  }
  function printTrialReport(){
    // The photos are read from this device's storage first, so they are all in the report.
    Promise.all(trialPhotos.map(trialPhotoUrl)).then(printTrialReportNow);
  }
  function printTrialReportNow(){
    var r = buildTrialReport(), box = document.getElementById("printReport"), oldTitle = document.title;
    box.innerHTML = r.html;
    document.body.classList.add("print-trial");
    document.title = r.title.replace(/[\\/:*?"<>|]+/g, "-").trim();
    function done(){
      document.body.classList.remove("print-trial");
      document.title = oldTitle;
      box.innerHTML = "";
      window.removeEventListener("afterprint", done);
    }
    window.addEventListener("afterprint", done);
    // The logo and the photos must be loaded before the print snapshot is taken.
    var waiting = Array.prototype.filter.call(box.querySelectorAll("img"), function(i){ return !i.complete; });
    var left = waiting.length;
    function go(){ window.print(); }
    if (!left) go();
    waiting.forEach(function(i){ i.onload = i.onerror = function(){ if (--left === 0) go(); }; });
  }

  // ---------- workpiece material: any standard -> ISO group and hardness ----------
  // A list of common workshop materials with their names in the usual standards (W.Nr., DIN/EN,
  // AISI/SAE, JIS, UNS, trade names). When nothing in the list matches, the number pattern of the
  // standard still tells the group (1.4xxx inox, EN-GJL cast iron, 3.7xxx titanium...). A hardness
  // typed with the name ("52 HRC") wins, and from 45 HRC up the group is H. Everything stays
  // editable: only the fields still empty, or filled by this, are changed.
  var MATERIALS = [
    // [aliases, description, ISO subgroup, typical hardness]
    [["1.0503","C45","C45E","CK45","1045","S45C","G10450"], "Aço carbono C45 (1.0503 / AISI 1045)", "P2", "~200 HB"],
    [["1.1191","C45E"], "Aço carbono C45E (1.1191)", "P2", "~200 HB"],
    [["1.1730","C45U"], "Aço de ferramenta C45U (1.1730)", "P2", "~190 HB"],
    [["1.0038","S235","S235JR","ST37","ST372","A36","SS400"], "Aço de construção S235 (1.0038)", "P0", "~130 HB"],
    [["1.0570","S355","S355J2","ST52","ST523"], "Aço de construção S355 (1.0570)", "P0", "~160 HB"],
    [["1.0718","11SMNPB30","12L14","SUM24L"], "Aço de corte fácil 11SMnPb30 (1.0718)", "P1", "~150 HB"],
    [["1.0715","11SMN30","1215"], "Aço de corte fácil 11SMn30 (1.0715)", "P1", "~150 HB"],
    [["1.7131","16MNCR5","5115"], "Aço de cementação 16MnCr5 (1.7131)", "P3", "~180 HB"],
    [["1.7225","42CRMO4","4140","4142","SCM440"], "Aço bonificado 42CrMo4 (1.7225 / AISI 4140)", "P3", "~280 HB"],
    [["1.6582","34CRNIMO6","4340","SNCM439"], "Aço bonificado 34CrNiMo6 (1.6582 / AISI 4340)", "P3", "~300 HB"],
    [["1.6523","20NICRMO2","8620"], "Aço de cementação 20NiCrMo2-2 (1.6523 / AISI 8620)", "P3", "~180 HB"],
    [["1.3505","100CR6","52100","SUJ2"], "Aço de rolamentos 100Cr6 (1.3505)", "P3", "~210 HB (recozido)"],
    [["1.2311","40CRMNMO7","P20"], "Aço para moldes 1.2311 (P20)", "P3", "28–32 HRC"],
    [["1.2312","40CRMNMOS86"], "Aço para moldes 1.2312 (P20+S)", "P3", "28–32 HRC"],
    [["1.2738","40CRMNNIMO864","P20NI","718H"], "Aço para moldes 1.2738 (P20+Ni)", "P3", "30–34 HRC"],
    [["1.2343","X38CRMOV51","H11","SKD6"], "Aço de trabalho a quente 1.2343 (H11)", "P3", "~230 HB (recozido)"],
    [["1.2344","X40CRMOV51","H13","SKD61"], "Aço de trabalho a quente 1.2344 (H13)", "P3", "~230 HB (recozido)"],
    [["1.2379","X153CRMOV12","X155CRVMO121","D2","SKD11"], "Aço de trabalho a frio 1.2379 (D2)", "P3", "~240 HB (recozido)"],
    [["1.2842","90MNCRV8","O2"], "Aço de trabalho a frio 1.2842 (O2)", "P3", "~220 HB (recozido)"],
    [["1.2510","100MNCRW4","O1","SKS3"], "Aço de trabalho a frio 1.2510 (O1)", "P3", "~220 HB (recozido)"],
    [["1.3343","HS652","M2","SKH51"], "Aço rápido 1.3343 (M2)", "P3", "~250 HB (recozido)"],
    [["1.2083","X42CR13","420MOD"], "Aço inox para moldes 1.2083", "P5", "~200 HB"],
    [["HARDOX400"], "Hardox 400", "P4", "~400 HB"],
    [["HARDOX450"], "Hardox 450", "P4", "~450 HB"],
    [["HARDOX500"], "Hardox 500", "H2", "~500 HB"],
    [["1.4301","X5CRNI1810","304","S30400","SUS304"], "Inox austenítico 1.4301 (AISI 304)", "M1", "~180 HB"],
    [["1.4307","X2CRNI189","304L","S30403","SUS304L"], "Inox austenítico 1.4307 (AISI 304L)", "M1", "~180 HB"],
    [["1.4305","X8CRNIS189","303","S30300","SUS303"], "Inox austenítico de corte fácil 1.4305 (AISI 303)", "M1", "~190 HB"],
    [["1.4401","X5CRNIMO17122","316","S31600","SUS316"], "Inox austenítico 1.4401 (AISI 316)", "M1", "~180 HB"],
    [["1.4404","X2CRNIMO17122","316L","S31603","SUS316L"], "Inox austenítico 1.4404 (AISI 316L)", "M1", "~180 HB"],
    [["1.4571","X6CRNIMOTI17122","316TI","S31635"], "Inox austenítico 1.4571 (AISI 316Ti)", "M1", "~190 HB"],
    [["1.4541","X6CRNITI1810","321","S32100"], "Inox austenítico 1.4541 (AISI 321)", "M1", "~180 HB"],
    [["1.4462","X2CRNIMON2253","2205","S32205","S31803","DUPLEX"], "Inox duplex 1.4462 (2205)", "M3", "~270 HB"],
    [["1.4410","X2CRNIMON2574","2507","S32750","SUPERDUPLEX"], "Inox super duplex 1.4410 (2507)", "M3", "~290 HB"],
    [["1.4021","X20CR13","420","S42000"], "Inox martensítico 1.4021 (AISI 420)", "P5", "~220 HB"],
    [["1.4057","X17CRNI162","431","S43100"], "Inox martensítico 1.4057 (AISI 431)", "P5", "~280 HB"],
    [["1.4542","X5CRNICUNB164","174PH","630","S17400"], "Inox endurecível 1.4542 (17-4PH)", "P6", "~350 HB"],
    [["1.4016","X6CR17","430","S43000"], "Inox ferrítico 1.4016 (AISI 430)", "P5", "~170 HB"],
    [["ENGJL200","GG20","FC200","0.6020"], "Ferro fundido cinzento EN-GJL-200 (GG20)", "K1", "~180 HB"],
    [["ENGJL250","GG25","FC250","0.6025","CLASS40"], "Ferro fundido cinzento EN-GJL-250 (GG25)", "K1", "~200 HB"],
    [["ENGJL300","GG30","FC300","0.6030"], "Ferro fundido cinzento EN-GJL-300 (GG30)", "K1", "~220 HB"],
    [["ENGJS40015","ENGJS400","GGG40","FCD400","0.7040","604018"], "Ferro fundido nodular EN-GJS-400-15 (GGG40)", "K2", "~170 HB"],
    [["ENGJS5007","ENGJS500","GGG50","FCD500","0.7050","805506"], "Ferro fundido nodular EN-GJS-500-7 (GGG50)", "K2", "~200 HB"],
    [["ENGJS6003","ENGJS600","GGG60","FCD600","0.7060"], "Ferro fundido nodular EN-GJS-600-3 (GGG60)", "K3", "~240 HB"],
    [["ENGJS7002","ENGJS700","GGG70","FCD700","0.7070"], "Ferro fundido nodular EN-GJS-700-2 (GGG70)", "K3", "~260 HB"],
    [["ENGJV450","GJV450","CGI"], "Ferro fundido vermicular EN-GJV-450 (CGI)", "K2", "~220 HB"],
    [["ENAW6082","AW6082","6082","ALSI1MGMN","ALMGSI1","3.2315"], "Alumínio EN AW-6082 (AlSi1MgMn)", "N1", "~95 HB"],
    [["ENAW6061","AW6061","6061","ALMG1SICU","3.3214"], "Alumínio EN AW-6061", "N1", "~95 HB"],
    [["ENAW6060","AW6060","6060","ALMGSI","3.3206"], "Alumínio EN AW-6060", "N1", "~70 HB"],
    [["ENAW7075","AW7075","7075","ALZN5.5MGCU","ALZNMGCU1.5","3.4365","ERGAL"], "Alumínio EN AW-7075 (AlZn5,5MgCu)", "N1", "~150 HB"],
    [["ENAW5083","AW5083","5083","ALMG4.5MN","3.3547"], "Alumínio EN AW-5083 (AlMg4,5Mn)", "N1", "~75 HB"],
    [["ENAW2017","AW2017","2017","ALCU4MGSI","3.1325"], "Alumínio EN AW-2017 (AlCu4MgSi)", "N1", "~110 HB"],
    [["ENAW2024","AW2024","2024","ALCU4MG1","3.1355"], "Alumínio EN AW-2024 (AlCu4Mg1)", "N1", "~120 HB"],
    [["ENAC42100","ENAC42000","ALSI7MG","ALSI7MG0.3","A356"], "Alumínio fundido AlSi7Mg (EN AC-42100)", "N2", "~80 HB"],
    [["ENAC43400","ALSI10MG","ALSI10MGFE"], "Alumínio fundido AlSi10Mg (EN AC-43400)", "N2", "~75 HB"],
    [["ENAC44100","ALSI12"], "Alumínio fundido AlSi12 (EN AC-44100)", "N2", "~60 HB"],
    [["ENAC46000","ALSI9CU3","ALSI9CU3FE","A380","ADC12"], "Alumínio fundido AlSi9Cu3 (EN AC-46000)", "N2", "~85 HB"],
    [["CW614N","CUZN39PB3","2.0401","C38500"], "Latão CuZn39Pb3 (CW614N)", "N4", "~100 HB"],
    [["CW617N","CUZN40PB2","2.0402"], "Latão CuZn40Pb2 (CW617N)", "N4", "~100 HB"],
    [["CW004A","CUETP","2.0065","C11000"], "Cobre Cu-ETP (CW004A)", "N4", "~50 HB"],
    [["CW453K","CUSN8","2.1030"], "Bronze CuSn8 (CW453K)", "N4", "~120 HB"],
    [["CW307G","CUAL10NI5FE4","2.0966"], "Bronze de alumínio CuAl10Ni5Fe4 (CW307G)", "N4", "~200 HB"],
    [["POM","DELRIN"], "Plástico POM", "N5", "—"],
    [["PEEK"], "Plástico PEEK", "N5", "—"],
    [["3.7165","TI6AL4V","TIAL6V4","GRADE5","GR5","R56400"], "Titânio Ti6Al4V (3.7165 / grau 5)", "S4", "~330 HB"],
    [["3.7035","GRADE2","GR2","R50400"], "Titânio grau 2 (3.7035)", "S4", "~160 HB"],
    [["2.4668","INCONEL718","IN718","ALLOY718","NICR19FE19NB5MO3","N07718"], "Inconel 718 (2.4668)", "S3", "~40 HRC (envelhecido)"],
    [["2.4856","INCONEL625","IN625","ALLOY625","NICR22MO9NB","N06625"], "Inconel 625 (2.4856)", "S3", "~220 HB"],
    [["2.4816","INCONEL600","ALLOY600","N06600"], "Inconel 600 (2.4816)", "S3", "~180 HB"],
    [["2.4819","HASTELLOYC276","C276","N10276"], "Hastelloy C-276 (2.4819)", "S3", "~210 HB"],
    [["2.4952","NIMONIC80A","N07080"], "Nimonic 80A (2.4952)", "S3", "~300 HB"],
    [["2.4654","WASPALOY","N07001"], "Waspaloy (2.4654)", "S3", "~350 HB"],
    [["2.4360","MONEL400","N04400"], "Monel 400 (2.4360)", "S3", "~150 HB"],
    [["STELLITE6","STELLITE"], "Stellite (liga de cobalto)", "S2", "~40 HRC"]
  ];
  // When the name is not in the list: the pattern of the standard. [regex on one word, description, group]
  var MATERIAL_PATTERNS = [
    [/^1\.4\d{3}$/, "Aço inoxidável (W.Nr. 1.4xxx)", "M"],
    [/^INOX/, "Aço inoxidável", "M"],
    [/^(X\d+CR\w*NI|SUS\d)/, "Aço inoxidável", "M"],
    [/^3\d{2}L?$/, "Inox austenítico (AISI série 300)", "M1"],
    [/^4[1-4]\d$/, "Inox ferrítico / martensítico (AISI série 400)", "P5"],
    [/^1\.[0-1]\d{3}$/, "Aço carbono (W.Nr. 1.0xxx / 1.1xxx)", "P2"],
    [/^1\.[23]\d{3}$/, "Aço de ferramenta (W.Nr. 1.2xxx / 1.3xxx)", "P3"],
    [/^1\.[5-8]\d{3}$/, "Aço ligado (W.Nr. 1.5xxx–1.8xxx)", "P3"],
    [/^(10|11|12|13|15|41|43|51|52|61|86|87|92|93)\d{2}$/, "Aço carbono / ligado (AISI/SAE)", "P"],
    [/^(C\d{2}|S\d{3}|\d{2}(CR|MN|NI|MO|CRMO|NICR|CRNI)\w*|X\d{2,3}CR\w*)$/, "Aço (designação EN)", "P"],
    [/^(EN)?GJV/, "Ferro fundido vermicular", "K2"],
    [/^(EN)?GJL|^GG\d|^FC\d|^0\.6\d{3}$/, "Ferro fundido cinzento", "K1"],
    [/^(EN)?GJ[SM]|^GGG\d|^FCD\d|^0\.[78]\d{3}$/, "Ferro fundido nodular / maleável", "K2"],
    [/^(EN)?AW\d{4}$/, "Alumínio forjado (EN AW)", "N1"],
    [/^(EN)?AC\d{5}$|^ALSI\d/, "Alumínio fundido", "N2"],
    [/^AL(?!LOY)[A-Z0-9.]*$|^3\.[0-4]\d{3}$/, "Alumínio / liga de alumínio", "N"],
    [/^CW\d{3}[A-Z]$|^CC\d{3}[A-Z]$|^CU[A-Z0-9.]+$|^2\.[01]\d{3}$|^LAT[AÃ]O$|^BRONZE$|^COBRE$/, "Cobre / latão / bronze", "N4"],
    [/^3\.7\d{3}$|^TI(\d|TAN|AL|GR)|^TIT[AÂ]NIO$/, "Titânio / liga de titânio", "S4"],
    [/^2\.4\d{3}$|^(INCONEL|HASTELLOY|NIMONIC|WASPALOY|MONEL|INCOLOY|RENE)\w*$|^N0\d{4}$/, "Superliga de níquel", "S3"],
    [/^FERRO$|^FUNDI[CÇ][AÃ]O$/, "Ferro fundido", "K"],
    [/^ALUM[IÍ]NIO$/, "Alumínio", "N"],
    [/^A[CÇ]O$/, "Aço", "P"]
  ];
  function materialNorm(s){ return String(s).toUpperCase().replace(/[‐-―−]/g, "-").replace(/(\w)-(?=\w)/g, "$1").replace(/[\s,;/()+_]+/g, " ").trim(); }
  // Returns { label, iso, dureza, known } or null.
  function identifyMaterial(text){
    var norm = materialNorm(text || "");
    if (norm.length < 2) return null;
    // The hardness numbers are not part of the name.
    text = String(text).replace(/\d+(?:[.,]\d+)?\s*(HRC|HB|HV)\b/gi, " ");
    // Words with hyphens joined (EN-GJS-400-15) and split (7075-T6), each up to three in a row.
    function wordsOf(s){ return s.split(" ").map(function(w){ return w.replace(/^(W\.?NR\.?|WNR)(?=\d)/, ""); }).filter(Boolean); }
    var words = wordsOf(materialNorm(text)).concat(wordsOf(materialNorm(String(text).replace(/[-‐-―−]/g, " "))));
    var cands = {};
    [wordsOf(materialNorm(text)), wordsOf(materialNorm(String(text).replace(/[-‐-―−]/g, " ")))].forEach(function(list){
      for (var i = 0; i < list.length; i++){
        var w = "";
        for (var j = i; j < Math.min(list.length, i + 3); j++){ w += list[j]; cands[w] = 1; }
      }
    });
    var best = null, bestLen = 0;
    MATERIALS.forEach(function(m){
      m[0].forEach(function(a){ if (cands[a] && a.length > bestLen){ best = m; bestLen = a.length; } });
    });
    var r = best ? { label:best[1], iso:best[2], dureza:best[3], known:true } : null;
    if (!r){
      // In the order of the patterns, so "aço inox" is inox and not plain steel.
      MATERIAL_PATTERNS.some(function(p){
        if (!words.some(function(w){ return p[0].test(w); })) return false;
        r = { label:p[1], iso:p[2], dureza:"", known:false };
        return true;
      });
    }
    // Hardness written with the name wins. From 44 HRC (or "temperado") steel is H, in the
    // subgroup of its hardness; 340–450 HB moves P3/P5 to P4/P6.
    var hrc = norm.match(/(\d{2})(?:[.,]\d)?\s*HRC/), hb = norm.match(/(\d{2,3})\s*HB/);
    var hard = hrc ? +hrc[1] : NaN;
    if (hrc || hb){
      r = r || { label:"Material", iso:"", dureza:"", known:false };
      r.dureza = hrc ? hrc[1] + " HRC" : hb[1] + " HB";
    }
    var hbv = hb ? +hb[1] : hrc && hard >= 20 ? hard * 10 - 15 : NaN; // HRC to HB, close enough to choose a subgroup
    var main = r ? r.iso.charAt(0) : "";
    if (r && (hard >= 44 || hbv >= 460 || /TEMPERAD/.test(norm)) && (main === "P" || main === "" || main === "M" && /TEMPERAD/.test(norm))){
      r.iso = hard >= 61 ? "H4" : hard >= 56 ? "H3" : hard >= 48 || hbv >= 480 ? "H2" : hard >= 44 || hbv >= 460 ? "H1" : "H";
      r.label += " · temperado";
      if (!hrc && !hb) r.dureza = ""; // the list's hardness is for the soft state
    } else if (r && hbv >= 340 && (r.iso === "P3" || r.iso === "P5")){
      r.iso = r.iso === "P3" ? "P4" : "P6";
    }
    return r && r.iso ? r : null;
  }
  // Fills group, hardness and kc1 from the designation, but only fields that are empty or were
  // filled automatically before (data-auto), so a value chosen by hand is never overwritten.
  function applyMaterial(){
    var hint = document.getElementById("trialMaterialHint");
    if (!hint) return;
    var text = trialStr("material"), r = identifyMaterial(text);
    function put(id, v){
      var el = trialEl(id);
      if (!el || !v || (el.value && el.dataset.auto !== "1")) return;
      el.value = v; el.dataset.auto = "1"; el.classList.remove("is-invalid");
    }
    if (r){
      put("iso", r.iso);
      put("dureza", r.dureza);
      if (trialStr("iso") === r.iso) put("kc", String(trialKc(r.iso)));
      hint.textContent = (r.known ? "Identificado: " : "Pela norma: ") + r.label + " → grupo " + r.iso + (r.dureza ? ", " + r.dureza : "");
      hint.classList.remove("is-unknown");
    } else {
      hint.textContent = text.length >= 3 ? "Material não reconhecido: escolhe o grupo ISO e a dureza." : "";
      hint.classList.toggle("is-unknown", text.length >= 3);
    }
  }

  // ---------- trial photos ----------
  // Photos are made smaller on the device (longest side 1600 px, JPEG) and kept in this device's
  // storage, like the documents of a project; the trial keeps only their names and captions.
  // On another device the report says where the photo is.
  var TRIAL_PHOTO_MAX = 1600;
  var trialPhotos = [], trialPhotosAdded = [], trialPhotosRemoved = [], trialPhotoUrls = {};
  function shrinkPhoto(file){
    return new Promise(function(resolve, reject){
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function(){
        var k = Math.min(1, TRIAL_PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
        var w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        var cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        var ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        cv.toBlob(function(b){ b ? resolve({ blob:b, w:w, h:h }) : reject(new Error("toBlob")); }, "image/jpeg", 0.82);
      };
      img.onerror = function(){ URL.revokeObjectURL(url); reject(new Error("Imagem inválida")); };
      img.src = url;
    });
  }
  function trialPhotoUrl(p){
    if (trialPhotoUrls[p.id] !== undefined) return Promise.resolve(trialPhotoUrls[p.id]);
    return idbGet(p.id).then(function(rec){
      return (trialPhotoUrls[p.id] = rec && rec.blob ? URL.createObjectURL(rec.blob) : null);
    }, function(){ return (trialPhotoUrls[p.id] = null); });
  }
  function renderTrialPhotos(){
    var box = document.getElementById("trialPhotos");
    box.innerHTML = trialPhotos.map(function(p, i){
      return '<figure class="trial-photo" data-id="' + escapeHtml(p.id) + '"><div class="trial-photo-img"><span>A carregar…</span></div>' +
        '<input type="text" maxlength="120" placeholder="Legenda" aria-label="Legenda da foto ' + (i + 1) + '" value="' + escapeHtml(p.caption || "") + '" />' +
        '<button type="button" class="trial-photo-del" aria-label="Remover foto ' + (i + 1) + '" title="Remover">×</button></figure>';
    }).join("");
    trialPhotos.forEach(function(p){
      trialPhotoUrl(p).then(function(url){
        var fig = box.querySelector('[data-id="' + p.id + '"] .trial-photo-img');
        if (!fig) return;
        fig.innerHTML = url ? '<img src="' + url + '" alt="' + escapeHtml(p.caption || p.name || "Foto do ensaio") + '" />'
          : "<span>Foto guardada noutro dispositivo</span>";
      });
    });
    document.getElementById("trialPhotoCount").textContent = trialPhotos.length ? trialPhotos.length + " foto" + (trialPhotos.length > 1 ? "s" : "") : "";
  }
  function addTrialPhotos(fileList){
    var status = document.getElementById("trialPhotoStatus");
    var files = Array.prototype.filter.call(fileList || [], function(f){ return /^image\//.test(f.type); });
    if (!files.length) return Promise.resolve();
    status.textContent = "A preparar " + files.length + " foto" + (files.length > 1 ? "s" : "") + "…";
    return files.reduce(function(chain, file){
      return chain.then(function(){
        return shrinkPhoto(file).then(function(s){
          var id = genId();
          return idbPut({ id:id, name:file.name, contentType:"image/jpeg", sizeBytes:s.blob.size, blob:s.blob }).then(function(){
            trialPhotos.push({ id:id, name:file.name, caption:"", w:s.w, h:s.h, addedAt:Date.now() });
            trialPhotosAdded.push(id);
            trialPhotoUrls[id] = URL.createObjectURL(s.blob);
          });
        }).catch(function(err){ console.error("photo", err); status.textContent = "Não foi possível juntar «" + file.name + "»."; });
      });
    }, Promise.resolve()).then(function(){
      if (/^A preparar/.test(status.textContent)) status.textContent = "";
      renderTrialPhotos();
    });
  }
  function releaseTrialPhotoUrls(){
    Object.keys(trialPhotoUrls).forEach(function(id){ if (trialPhotoUrls[id]) URL.revokeObjectURL(trialPhotoUrls[id]); });
    trialPhotoUrls = {};
  }

  function openTrialModal(id, presetDate){
    editingTrialId = id && meetings[id] && meetings[id].trial ? id : null;
    var m = editingTrialId ? meetings[editingTrialId] : null, t = m ? m.trial : {};
    trialOp = TRIAL_OPS[t.op] ? t.op : "fres";
    document.getElementById("trialModalTitle").textContent = m ? "Ensaio de ferramenta" : "Novo ensaio de ferramenta";
    populateClientSelect("trialClient", m ? m.clientId : activeClientFilter);
    populateProjectSelect("trialProject", "trialClient", m ? m.projectId : null);
    document.getElementById("trialDate").value = m ? (m.date || todayStr()) : (validIso(presetDate) ? presetDate : todayStr());
    var f = t.fields || {};
    trialEl("contacto").value = f.contacto || ""; trialEl("peca").value = f.peca || "";
    trialEl("lote").value = f.lote || ""; trialEl("notas").value = f.notas || "";
    document.getElementById("trialKind").innerHTML = f.kind ? "<option selected>" + escapeHtml(f.kind) + "</option>" : "";
    document.getElementById("trialCmpBody").innerHTML = "";
    trialRowCache = {};
    renderTrialForm(t);
    if (!trialStr("kc") && trialStr("iso")) trialEl("kc").value = trialKc(trialStr("iso"));
    applyMaterial();
    releaseTrialPhotoUrls();
    trialPhotos = (t.photos || []).map(function(p){ return Object.assign({}, p); });
    trialPhotosAdded = []; trialPhotosRemoved = [];
    document.getElementById("trialPhotoStatus").textContent = "";
    renderTrialPhotos();
    showTrialMissing([]);
    var del = document.getElementById("deleteTrialBtn");
    del.hidden = !m; resetConfirm(del, "Eliminar");
    document.getElementById("trialModalOverlay").hidden = false;
    if (!m) prefillTrialFromClient();
  }
  // Closing without saving removes the photos added meanwhile; saved=true keeps them.
  function closeTrialModal(saved){
    if (saved !== true) trialPhotosAdded.forEach(function(id){ idbDelete(id).catch(function(){}); });
    trialPhotosAdded = []; trialPhotosRemoved = [];
    releaseTrialPhotoUrls();
    document.getElementById("trialModalOverlay").hidden = true;
    editingTrialId = null;
  }

  // complete=true checks every required field first; a draft is saved as it is.
  function saveTrial(complete){
    var missing = trialMissing();
    if (complete && missing.length){ showTrialMissing(missing); missing[0].focus(); return false; }
    var t = readTrial();
    t.complete = !missing.length;
    var refB = t.b.ref, f = t.fields;
    var summary = f.conclusao ? "Ensaio " + f.conclusao.toLowerCase() + (refB ? ": " + refB : "") + (t.b.marca ? " (" + t.b.marca + ")" : "") +
      (t.a.ref ? " vs " + t.a.ref : "") + (t.calc.gain != null ? " · produtividade " + (t.calc.gain >= 0 ? "+" : "") + String(t.calc.gain).replace(".", ",") + " %" : "") : "";
    var old = editingTrialId ? meetings[editingTrialId] : null;
    var actions = old ? (old.actions || []) : [];
    if (f.proximo && !actions.some(function(x){ return x.text === f.proximo; })) actions = actions.concat([{ id:genId(), text:f.proximo, done:false }]);
    var payload = {
      title: "Ensaio " + TRIAL_OPS[t.op].toLowerCase() + (refB ? " · " + refB : ""),
      clientId: document.getElementById("trialClient").value || null,
      projectId: document.getElementById("trialProject").value || null,
      date: document.getElementById("trialDate").value || todayStr(),
      time: old && old.time ? old.time : "",
      agenda: old ? old.agenda || "" : "",
      notes: f.notas, summary: summary, actions: actions, trial: t, updatedAt: Date.now()
    };
    if (old) meetings[editingTrialId] = Object.assign({}, old, payload);
    else { payload.createdAt = Date.now(); meetings[genId()] = payload; }
    trialPhotosRemoved.forEach(function(id){ idbDelete(id).catch(function(){}); });
    saveStore(); closeTrialModal(true); render();
    return true;
  }

  function wireTrialModal(){
    var ov = document.getElementById("trialModalOverlay");
    document.getElementById("addTrialBtn").addEventListener("click", function(){ openTrialModal(null); });
    document.getElementById("trialOpSeg").addEventListener("click", function(e){
      var btn = e.target.closest("button");
      if (!btn || btn.dataset.val === trialOp) return;
      trialOp = btn.dataset.val;
      var maq = trialEl("maquina"), cone = trialEl("cone");
      if (trialOp === "torn"){
        if (maq && /^Centro|^Fresadora/.test(maq.value)) maq.value = "Torno CNC";
        if (cone && /^(BT|SK|HSK|CAT)/.test(cone.value)) cone.value = "VDI 40";
      } else {
        if (maq && /^Torno/.test(maq.value)) maq.value = "Centro de maquinação 3 eixos";
        if (cone && cone.value === "VDI 40") cone.value = "BT40";
      }
      renderTrialRows({}, {});
      showTrialMissing([]);
    });
    ov.addEventListener("input", function(e){
      e.target.classList.remove("is-invalid");
      if (e.target.id === "trial_dureza" || e.target.id === "trial_kc") delete e.target.dataset.auto;
      if (e.target.id === "trial_material") applyMaterial();
      var fig = e.target.closest(".trial-photo");
      if (fig){
        var ph = trialPhotos.filter(function(p){ return p.id === fig.dataset.id; })[0];
        if (ph) ph.caption = e.target.value;
        return;
      }
      calcTrial();
    });
    ov.addEventListener("change", function(e){
      if (e.target.id === "trial_iso"){
        delete e.target.dataset.auto;
        if (trialKc(e.target.value)){ trialEl("kc").value = trialKc(e.target.value); trialEl("kc").dataset.auto = "1"; }
      }
      if (e.target.id === "trialPhotoInput"){
        var input = e.target;
        addTrialPhotos(input.files).then(function(){ input.value = ""; });
        return;
      }
      if (e.target.id === "trialClient"){ populateProjectSelect("trialProject", "trialClient", null); prefillTrialFromClient(); }
      e.target.classList.remove("is-invalid");
      calcTrial();
    });
    document.getElementById("trialMissing").addEventListener("click", function(e){
      var go = e.target.dataset && e.target.dataset.go;
      if (go && document.getElementById(go)){ document.getElementById(go).focus(); document.getElementById(go).scrollIntoView({ block:"center" }); }
    });
    document.getElementById("saveTrialBtn").addEventListener("click", function(){ saveTrial(true); });
    document.getElementById("draftTrialBtn").addEventListener("click", function(){ saveTrial(false); });
    document.getElementById("pdfTrialBtn").addEventListener("click", printTrialReport);
    document.getElementById("cancelTrialBtn").addEventListener("click", closeTrialModal);
    document.getElementById("trialPhotos").addEventListener("click", function(e){
      var del = e.target.closest(".trial-photo-del");
      if (!del) return;
      var id = del.closest(".trial-photo").dataset.id;
      trialPhotos = trialPhotos.filter(function(p){ return p.id !== id; });
      if (trialPhotosAdded.indexOf(id) >= 0){
        trialPhotosAdded = trialPhotosAdded.filter(function(x){ return x !== id; });
        idbDelete(id).catch(function(){});
      } else trialPhotosRemoved.push(id);
      renderTrialPhotos();
    });
    document.getElementById("deleteTrialBtn").addEventListener("click", function(){
      var btn = this;
      if (btn.dataset.confirming === "1"){
        if (editingTrialId) delete meetings[editingTrialId];
        trialPhotos.map(function(p){ return p.id; }).concat(trialPhotosRemoved).forEach(function(id){ idbDelete(id).catch(function(){}); });
        saveStore(); closeTrialModal(true); render();
      }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    ov.addEventListener("click", function(e){ if (e.target === ov) closeTrialModal(); });
  }

  function openMeetingModal(id, presetDate, presetClient){
    if (id && meetings[id] && meetings[id].trial){ openTrialModal(id); return; }
    editingMeetingId = id || null;
    var overlay = document.getElementById("meetingModalOverlay");
    var title = document.getElementById("meetingModalTitle");
    var deleteBtn = document.getElementById("deleteMeetingBtn");
    if (id && meetings[id]){
      var m = meetings[id];
      title.textContent = "Editar reunião";
      document.getElementById("meetingTitle").value = m.title;
      document.getElementById("meetingDate").value = m.date || todayStr();
      document.getElementById("meetingTime").value = validTime(m.time) ? m.time : "";
      populateClientSelect("meetingClient", m.clientId);
      populateProjectSelect("meetingProject", "meetingClient", m.projectId);
      document.getElementById("meetingAgenda").value = m.agenda || "";
      document.getElementById("meetingNotes").value = m.notes || "";
      document.getElementById("meetingSummary").value = m.summary || "";
      actionsDraft = meetingActions(id);
      deleteBtn.hidden = false;
      resetConfirm(deleteBtn, "Eliminar");
    } else {
      title.textContent = "Nova reunião";
      document.getElementById("meetingTitle").value = "";
      document.getElementById("meetingDate").value = validIso(presetDate) ? presetDate : todayStr();
      document.getElementById("meetingTime").value = "";
      populateClientSelect("meetingClient", presetClient || activeClientFilter);
      populateProjectSelect("meetingProject", "meetingClient", null);
      document.getElementById("meetingAgenda").value = "";
      document.getElementById("meetingNotes").value = "";
      document.getElementById("meetingSummary").value = "";
      actionsDraft = [];
      deleteBtn.hidden = true;
    }
    document.getElementById("newActionInput").value = "";
    renderActionsDraft();
    overlay.hidden = false;
    setTimeout(function(){ document.getElementById("meetingTitle").focus(); }, 0);
  }
  function closeMeetingModal(){
    document.getElementById("meetingModalOverlay").hidden = true;
    editingMeetingId = null;
    actionsDraft = [];
  }

  // ---------- project modal ----------
  function openProjectModal(id){
    editingProjectId = id || null;
    document.getElementById("stepName").value = "";
    document.getElementById("stepStart").value = todayStr();
    document.getElementById("stepDue").value = "";
    document.getElementById("stepWeeks").value = "";
    hideStepError();
    var overlay = document.getElementById("projectModalOverlay");
    var title = document.getElementById("projectModalTitle");
    var deleteBtn = document.getElementById("deleteProjectBtn");
    var statusEl = document.getElementById("documentAddStatus");
    statusEl.textContent = "";
    statusEl.classList.remove("error");
    documentsPendingCleanup = [];

    if (id && projects[id]){
      var p = projects[id];
      title.textContent = "Editar projeto";
      document.getElementById("projectName").value = p.name;
      populateClientSelect("projectClient", p.clientId);
      setSegValue("projectStatusSeg", p.status || "ativo");
      document.getElementById("projectDescription").value = p.description || "";
      documentsDraft = (p.documents || []).map(function(d){ return Object.assign({}, d); });
      scheduleDraft = (p.schedule || []).map(function(st){ return Object.assign({}, st); });
      deleteBtn.hidden = false;
      resetConfirm(deleteBtn, "Eliminar");
    } else {
      title.textContent = "Novo projeto";
      document.getElementById("projectName").value = "";
      populateClientSelect("projectClient", activeClientFilter);
      setSegValue("projectStatusSeg", "ativo");
      document.getElementById("projectDescription").value = "";
      documentsDraft = [];
      scheduleDraft = [];
      deleteBtn.hidden = true;
    }
    renderDocumentsDraft();
    renderSchedule();
    overlay.hidden = false;
    setTimeout(function(){ document.getElementById("projectName").focus(); }, 0);
  }
  function closeProjectModal(){
    document.getElementById("projectModalOverlay").hidden = true;
    editingProjectId = null;
    documentsDraft = [];
    if (documentsPendingCleanup.length){
      documentsPendingCleanup.forEach(function(id){ idbDelete(id).catch(function(){}); });
    }
    documentsPendingCleanup = [];
  }

  // ---------- expense modal ----------
  function setReceiptScanStatus(message, isError){
    var status = document.getElementById("receiptScanStatus");
    status.textContent = message;
    status.classList.toggle("error", !!isError);
  }
  // ---------- invoice QR code (faturas portuguesas) ----------
  // Fields of the invoice read from its QR code, kept with the expense: { nif, type, number, atcud, vat, total }.
  var invoiceDraft = null;
  var invoiceFallbackDescription = "";

  function invoiceSummary(inv){
    var parts = [inv.typeLabel || "Fatura"];
    if (inv.number) parts[0] += " " + inv.number;
    parts.push("NIF " + inv.nif);
    parts.push("total " + formatCurrency(inv.total) + (inv.vat ? " (IVA " + formatCurrency(inv.vat) + ")" : ""));
    return parts.join(" · ");
  }
  // Latest expense from the same seller (by NIF), to reuse its supplier name and description.
  function knownSeller(nif){
    var best = null;
    Object.keys(expenses).forEach(function(id){
      var x = expenses[id];
      if (id === editingExpenseId || !x.invoice || x.invoice.nif !== nif) return;
      if (!best || (x.updatedAt || 0) > (best.updatedAt || 0)) best = x;
    });
    return best;
  }
  function duplicateInvoice(inv){
    var found = null;
    Object.keys(expenses).forEach(function(id){
      var x = expenses[id], o = x.invoice;
      if (id === editingExpenseId || !o) return;
      if ((inv.atcud && o.atcud === inv.atcud && o.nif === inv.nif) || (inv.number && o.nif === inv.nif && o.number === inv.number)) found = x;
    });
    return found;
  }
  function applyInvoice(inv){
    invoiceDraft = { nif:inv.nif, type:inv.type, number:inv.number, atcud:inv.atcud, vat:inv.vat, total:inv.total };
    document.getElementById("expenseDate").value = inv.date;
    document.getElementById("expenseAmount").value = inv.total.toFixed(2).replace(".", ",");
    document.getElementById("expenseAmountError").hidden = true;
    var desc = document.getElementById("expenseDescription");
    var seller = knownSeller(inv.nif);
    invoiceFallbackDescription = "";
    if (seller){
      if (seller.description) desc.value = seller.description;
      var sup = document.getElementById("expenseSupplier");
      if (seller.supplier && !sup.value) sup.value = seller.supplier;
    } else if (!desc.value.trim()){
      invoiceFallbackDescription = inv.typeLabel + (inv.number ? " " + inv.number : "");
      desc.value = invoiceFallbackDescription;
    }
    var msg = "Lido pelo código QR: " + invoiceSummary(inv) + ".";
    if (!inv.nifValid) msg += " Atenção: o NIF do vendedor não é válido, confirma os dados.";
    if (inv.type === "NC") msg += " É uma nota de crédito (devolução), não uma despesa.";
    var dup = duplicateInvoice(inv);
    if (dup) msg += " Esta fatura já foi registada em " + formatDateShort(dup.date) + ".";
    setReceiptScanStatus(msg, !!dup || !inv.nifValid || inv.type === "NC");
    return !!seller;
  }

  // A photo is first searched for the invoice QR code (exact, offline); OCR is the fallback and,
  // after a QR read of an unknown seller, only suggests the shop name for the description.
  function scanReceipt(file){
    var button = document.getElementById("scanReceiptBtn");
    button.disabled = true;
    setReceiptScanStatus("A procurar o código QR da fatura…", false);
    var qr = window.QuadroInvoiceQR ? window.QuadroInvoiceQR.scan(file).catch(function(err){
      console.warn("invoice QR scan failed", err);
      return null;
    }) : Promise.resolve(null);
    return qr.then(function(inv){
      if (!inv) return ocrReceipt(file, false);
      var known = applyInvoice(inv);
      if (known || !window.ReceiptScanner) return;
      var qrStatus = document.getElementById("receiptScanStatus");
      var keep = { text:qrStatus.textContent, error:qrStatus.classList.contains("error") };
      return window.ReceiptScanner.scan(file).then(function(s){
        var desc = document.getElementById("expenseDescription");
        if (s && s.description && desc.value === invoiceFallbackDescription) desc.value = s.description;
      }).catch(function(){}).then(function(){ setReceiptScanStatus(keep.text, keep.error); });
    }).then(function(){
      button.disabled = false;
    });
  }

  function ocrReceipt(file){
    setReceiptScanStatus("Sem código QR legível; a ler o texto do recibo…", false);
    return window.ReceiptScanner.scan(file, function(progress){
      if (!progress || !progress.status) return;
      var labels = {
        "loading tesseract core":"A carregar o motor OCR…",
        "loading language traineddata":"A carregar o modelo português…",
        "initializing tesseract":"A iniciar o motor OCR…",
        "initializing api":"A preparar o reconhecimento…",
        "recognizing text":"A ler o recibo…"
      };
      var label = labels[progress.status];
      if (label){
        var percent = Number.isFinite(progress.progress) ? " " + Math.round(progress.progress * 100) + "%" : "";
        setReceiptScanStatus(label + percent, false);
      }
    }).then(function(suggestion){
      if (suggestion.amount) document.getElementById("expenseAmount").value = suggestion.amount.toFixed(2).replace(".", ",");
      if (suggestion.supplier) document.getElementById("expenseSupplier").value = suggestion.supplier;
      if (suggestion.description) document.getElementById("expenseDescription").value = suggestion.description;
      var found = [];
      if (suggestion.amount) found.push("valor");
      if (suggestion.description) found.push("descrição");
      setReceiptScanStatus(found.length
        ? "Sugestão preenchida (" + found.join(" e ") + "). Revê ou edita antes de guardar."
        : "Não foi possível sugerir campos. Podes preencher manualmente.", false);
    }).catch(function(error){
      console.error("receipt scan failed", error);
      setReceiptScanStatus(error && error.message ? error.message : "Não foi possível ler o recibo. Podes preencher manualmente.", true);
    });
  }

  function openExpenseModal(id, presetDate){
    editingExpenseId = id || null;
    var overlay = document.getElementById("expenseModalOverlay");
    var title = document.getElementById("expenseModalTitle");
    var deleteBtn = document.getElementById("deleteExpenseBtn");
    if (id && expenses[id]){
      var x = expenses[id];
      title.textContent = "Editar despesa";
      document.getElementById("expenseDate").value = x.date || todayStr();
      document.getElementById("expenseAmount").value = (Number(x.amount)||0).toFixed(2).replace(".", ",");
      setSegValue("expenseCategorySeg", expenseCategory(x));
      populateClientSelect("expenseClient", x.clientId);
      document.getElementById("expenseSupplier").value = x.supplier || "";
      document.getElementById("expenseDescription").value = x.description || "";
      fillFuelFields(x);
      fillMealFields(x);
      invoiceDraft = x.invoice || null;
      deleteBtn.hidden = false;
      resetConfirm(deleteBtn, "Eliminar");
    } else {
      title.textContent = "Nova despesa";
      document.getElementById("expenseDate").value = presetDate || todayStr();
      document.getElementById("expenseAmount").value = "";
      setSegValue("expenseCategorySeg", "outros");
      populateClientSelect("expenseClient", activeClientFilter);
      document.getElementById("expenseSupplier").value = "";
      document.getElementById("expenseDescription").value = "";
      fillFuelFields(null);
      fillMealFields(null);
      invoiceDraft = null;
      deleteBtn.hidden = true;
    }
    invoiceFallbackDescription = "";
    setReceiptScanStatus(invoiceDraft
      ? "Fatura associada: " + invoiceSummary(invoiceDraft) + "."
      : "A foto lê o código QR da fatura (ou o texto do talão); confirma antes de guardar.", false);
    document.getElementById("expenseAmountError").hidden = true;
    overlay.hidden = false;
    setTimeout(function(){ document.getElementById("expenseAmount").focus(); }, 0);
  }
  function closeExpenseModal(){
    document.getElementById("expenseModalOverlay").hidden = true;
    editingExpenseId = null;
  }

  function resetConfirm(btn, label){
    btn.textContent = label;
    btn.classList.remove("confirming");
    btn.dataset.confirming = "";
  }

  // ---------- clients modal ----------
  // ---------- clients page ----------
  // List of clients (click → client form) with search and a Clientes / Potenciais filter.
  // Client fields: name, type ("cliente" | "potencial"), nif, sector, contact, phone, email,
  // address/lat/lng (map), color, notes.
  var clientsSearchText = "";
  var clientsTypeFilter = "todos";
  var CLIENT_SECTORS = ["Moldes","Metalomecânica","Automóvel","Aeronáutica","Ferramentaria","Construção","Energia","Indústria alimentar","Distribuição","Outro"];
  var ICON_PHONE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 3.5h2.6l1.6 4-2 1.3a11 11 0 0 0 5.4 5.4l1.3-2 4 1.6v2.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z"/></svg>';
  var ICON_MAIL = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>';
  var ICON_PIN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>';

  function clientStats(cid){
    var openTasks = 0, meetingsN = 0, projectsN = 0;
    Object.keys(tasks).forEach(function(id){ if (tasks[id].clientId === cid && tasks[id].status !== "done") openTasks++; });
    Object.keys(meetings).forEach(function(id){ if (meetings[id].clientId === cid) meetingsN++; });
    Object.keys(projects).forEach(function(id){ if (projects[id].clientId === cid) projectsN++; });
    var parts = [];
    if (openTasks) parts.push(openTasks === 1 ? "1 tarefa aberta" : openTasks + " tarefas abertas");
    if (meetingsN) parts.push(meetingsN === 1 ? "1 reunião" : meetingsN + " reuniões");
    if (projectsN) parts.push(projectsN === 1 ? "1 projeto" : projectsN + " projetos");
    return parts.join(" · ");
  }
  function telHref(phone){ return "tel:" + String(phone).replace(/[^\d+]/g, ""); }

  function renderClientsList(){
    var list = document.getElementById("clientsList");
    if (!list) return;
    list.innerHTML = "";
    var q = plainWord(clientsSearchText.trim());
    var all = Object.keys(clients).sort(function(a,b){
      return String(clients[a].name).localeCompare(String(clients[b].name), "pt", { sensitivity:"base" });
    });
    var ids = all.filter(function(cid){
      var c = clients[cid];
      if (clientsTypeFilter !== "todos" && (c.type || "cliente") !== clientsTypeFilter) return false;
      if (!q) return true;
      return [c.name, c.contact, c.sector, c.address, c.email, c.nif].some(function(v){ return plainWord(v || "").indexOf(q) >= 0; });
    });
    if (all.length === 0){
      list.appendChild(el("div", "task-empty task-empty-all", "Ainda não tens clientes. Carrega em \"+ Novo cliente\" para criar o primeiro."));
      return;
    }
    if (ids.length === 0){
      list.appendChild(el("div", "task-empty", "Nenhum cliente corresponde à pesquisa."));
      return;
    }
    ids.forEach(function(cid){
      var c = clients[cid];
      var row = el("div", "client-card");
      row.style.setProperty("--client-color", c.color);
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", "Abrir ficha de " + c.name);
      row.addEventListener("click", function(){ openClientModal(cid); });
      row.addEventListener("keydown", function(e){ if (e.key === "Enter" && e.target === row) openClientModal(cid); });

      var dot = el("span", "client-color");
      dot.style.background = c.color;
      row.appendChild(dot);

      var main = el("div", "client-main");
      var title = el("div", "client-title");
      var name = el("span", "client-name"); name.textContent = c.name; title.appendChild(name);
      if (c.type === "potencial") title.appendChild(el("span", "client-type-badge", "Potencial"));
      if (c.sector){ var sec = el("span", "client-sector"); sec.textContent = c.sector; title.appendChild(sec); }
      main.appendChild(title);
      var metaParts = [];
      if (c.contact) metaParts.push(c.contact);
      if (c.address) metaParts.push(c.address);
      var stats = clientStats(cid);
      if (stats) metaParts.push(stats);
      var meta = el("div", "client-meta");
      meta.textContent = metaParts.join(" · ") || "Sem contacto nem morada";
      main.appendChild(meta);
      row.appendChild(main);

      // Quick actions (they don't open the form).
      var actions = el("div", "client-actions");
      function action(tag, cls, html, label, onClick, href){
        var a = el(tag, "icon-btn client-action " + cls);
        a.innerHTML = html;
        a.title = label; a.setAttribute("aria-label", label);
        if (href){ a.href = href; }
        else { a.type = "button"; }
        a.addEventListener("click", function(e){ e.stopPropagation(); if (onClick) onClick(); });
        actions.appendChild(a);
      }
      if (c.phone) action("a", "", ICON_PHONE, "Ligar para " + c.phone, null, telHref(c.phone));
      if (c.email) action("a", "", ICON_MAIL, "Enviar email para " + c.email, null, "mailto:" + c.email);
      action("button", hasLocation(c) ? "is-set" : "", ICON_PIN, hasLocation(c) ? "Ver ou mudar a localização" : "Definir localização", function(){ openLocationModal(cid); });
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  // ---------- client form ----------
  var editingClientId = null;
  var clientDraft = null; // { color, address, lat, lng } while the form is open

  // Portuguese NIF check digit; other formats (e.g. foreign VAT numbers) are accepted as typed.
  function nifProblem(raw){
    var v = String(raw || "").replace(/\s+/g, "").toUpperCase().replace(/^PT/, "");
    if (!v || !/^\d+$/.test(v)) return false;
    if (v.length !== 9) return true;
    var sum = 0;
    for (var i = 0; i < 8; i++) sum += parseInt(v.charAt(i), 10) * (9 - i);
    var check = 11 - (sum % 11);
    if (check >= 10) check = 0;
    return check !== parseInt(v.charAt(8), 10);
  }
  function emailProblem(raw){
    var v = String(raw || "").trim();
    return !!v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }

  function renderClientLocationButton(){
    var btn = document.getElementById("clientLocationBtn");
    var set = hasLocation(clientDraft);
    btn.classList.toggle("is-set", set);
    btn.innerHTML = ICON_PIN;
    var span = el("span");
    span.textContent = set ? (clientDraft.address || "Marcado no mapa") : "Definir localização no mapa";
    btn.appendChild(span);
  }
  function renderClientColorPicker(){
    var picker = document.getElementById("clientColorPicker");
    picker.innerHTML = "";
    PALETTE.forEach(function(color){
      var mini = el("button", "swatch-mini" + (color === clientDraft.color ? " selected" : ""));
      mini.type = "button"; mini.style.background = color;
      mini.setAttribute("aria-label", "Cor " + color);
      mini.addEventListener("click", function(){ clientDraft.color = color; renderClientColorPicker(); });
      picker.appendChild(mini);
    });
  }

  function openClientModal(id){
    editingClientId = id && clients[id] ? id : null;
    var c = editingClientId ? clients[editingClientId] : {};
    clientDraft = {
      color: c.color || nextPaletteColor(),
      address: c.address || "", lat: c.lat, lng: c.lng
    };
    document.getElementById("clientModalTitle").textContent = editingClientId ? "Ficha do cliente" : "Novo cliente";
    document.getElementById("clientName").value = c.name || "";
    setSegValue("clientTypeSeg", c.type || "cliente");
    document.getElementById("clientNif").value = c.nif || "";
    document.getElementById("clientSector").value = c.sector || "";
    document.getElementById("clientContact").value = c.contact || "";
    document.getElementById("clientPhone").value = c.phone || "";
    document.getElementById("clientEmail").value = c.email || "";
    document.getElementById("clientNotes").value = c.notes || "";
    ["clientNameError","clientNifError","clientEmailError"].forEach(function(e){ document.getElementById(e).hidden = true; });
    // Sector suggestions: the usual ones plus those already used.
    var seen = {}, sectors = [];
    CLIENT_SECTORS.concat(Object.keys(clients).map(function(k){ return clients[k].sector || ""; })).forEach(function(s){
      var k = s.trim().toLowerCase();
      if (k && !seen[k]){ seen[k] = true; sectors.push(s.trim()); }
    });
    var dl = document.getElementById("clientSectorList");
    dl.innerHTML = "";
    sectors.forEach(function(s){ var o = document.createElement("option"); o.value = s; dl.appendChild(o); });
    renderClientLocationButton();
    renderClientColorPicker();
    renderClientHistory(editingClientId);
    var del = document.getElementById("deleteClientBtn");
    del.hidden = !editingClientId;
    resetConfirm(del, "Eliminar");
    document.getElementById("clientModalOverlay").hidden = false;
    setTimeout(function(){ document.getElementById("clientName").focus(); }, 0);
  }
  function closeClientModal(){
    document.getElementById("clientModalOverlay").hidden = true;
    editingClientId = null;
    clientDraft = null;
  }
  function openClientFormLocation(){
    openLocationModal({
      name: document.getElementById("clientName").value.trim(),
      address: clientDraft.address, lat: clientDraft.lat, lng: clientDraft.lng,
      onSave:function(address, lat, lng){
        clientDraft.address = address; clientDraft.lat = lat; clientDraft.lng = lng;
        renderClientLocationButton();
      },
      onClear:function(){
        clientDraft.address = ""; clientDraft.lat = undefined; clientDraft.lng = undefined;
        renderClientLocationButton();
      }
    });
  }

  function saveClientFromModal(){
    var name = document.getElementById("clientName").value.trim();
    var nif = document.getElementById("clientNif").value.trim();
    var email = document.getElementById("clientEmail").value.trim();
    var problems = [
      ["clientNameError", !name, "clientName"],
      ["clientNifError", nifProblem(nif), "clientNif"],
      ["clientEmailError", emailProblem(email), "clientEmail"]
    ];
    var first = null;
    problems.forEach(function(pr){
      document.getElementById(pr[0]).hidden = !pr[1];
      if (pr[1] && !first) first = pr[2];
    });
    if (first){ document.getElementById(first).focus(); return; }

    var id = editingClientId || genId();
    var c = clients[id] || { order:Date.now() };
    c.name = name;
    c.type = document.getElementById("clientTypeSeg").dataset.value;
    c.nif = nif;
    c.sector = document.getElementById("clientSector").value.trim();
    c.contact = document.getElementById("clientContact").value.trim();
    c.phone = document.getElementById("clientPhone").value.trim();
    c.email = email;
    c.notes = document.getElementById("clientNotes").value.trim();
    c.color = clientDraft.color;
    if (hasLocation(clientDraft)){ c.address = clientDraft.address; c.lat = clientDraft.lat; c.lng = clientDraft.lng; }
    else { delete c.address; delete c.lat; delete c.lng; }
    c.updatedAt = Date.now();
    clients[id] = c;
    closeClientModal();
    saveStore(); renderClientsList(); render();
  }
  function deleteClientFromModal(){
    if (!editingClientId) return;
    deleteClient(editingClientId);
    closeClientModal();
    renderClientsList(); render();
  }

  // ---------- daily visit plan (plano de visitas) ----------
  // A planned visit is a meeting with visit:{ order, done, doneAt } on that date: it syncs like any
  // meeting and its notes, summary and actions are written in the meeting form.
  var visitsDay = null;
  var visitsLayer = null;
  var WEEKDAYS = ["domingo","segunda","terça","quarta","quinta","sexta","sábado"];

  // ---------- agenda (Início) ----------
  // Seven days from agendaStart (today by default): meetings and visits (with time when set),
  // open task deadlines and project stages. Overdue ones show on top when the range includes today.
  var agendaStart = null;
  var AGENDA_WD = ["domingo","segunda","terça","quarta","quinta","sexta","sábado"];
  var AGENDA_KIND = { reuniao:"Reunião", visita:"Visita", ensaio:"Ensaio", tarefa:"Prazo", etapa:"Etapa" };
  function validTime(s){ return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || "")); }

  function agendaItemsFor(date){
    var items = [];
    Object.keys(meetings).forEach(function(id){
      var m = meetings[id];
      if (m.date !== date) return;
      var isVisit = !!m.visit;
      items.push({
        kind: isVisit ? "visita" : (m.trial ? "ensaio" : "reuniao"), time: validTime(m.time) ? m.time : "",
        order: isVisit ? (m.visit.order || 0) : 0, title: m.title, clientId: m.clientId,
        done: isVisit ? !!m.visit.done : false,
        open: function(){ openMeetingModal(id); }
      });
    });
    Object.keys(tasks).forEach(function(id){
      var t = tasks[id];
      if (t.due !== date || t.status === "done") return;
      items.push({ kind:"tarefa", time:"", order:0, title:t.title, clientId:t.clientId, done:false,
        open:function(){ openTaskModal(id); } });
    });
    Object.keys(projects).forEach(function(pid){
      var p = projects[pid];
      (p.schedule || []).forEach(function(st){
        if (st.done || st.due !== date) return;
        items.push({ kind:"etapa", time:"", order:0, title:st.name, sub:p.name, clientId:p.clientId, done:false,
          open:function(){ openProjectModal(pid); } });
      });
    });
    var rank = { reuniao:0, visita:0, ensaio:0, tarefa:1, etapa:2 };
    items.sort(function(a, b){
      if (a.time && b.time && a.time !== b.time) return a.time < b.time ? -1 : 1;
      if (!!a.time !== !!b.time) return a.time ? -1 : 1;
      if (rank[a.kind] !== rank[b.kind]) return rank[a.kind] - rank[b.kind];
      if (a.order !== b.order) return a.order - b.order;
      return String(a.title).localeCompare(String(b.title), "pt");
    });
    return items;
  }

  function agendaOverdue(today){
    var items = [];
    Object.keys(tasks).forEach(function(id){
      var t = tasks[id];
      if (t.status === "done" || !validIso(t.due) || t.due >= today) return;
      items.push({ kind:"tarefa", due:t.due, title:t.title, clientId:t.clientId, open:function(){ openTaskModal(id); } });
    });
    Object.keys(projects).forEach(function(pid){
      var p = projects[pid];
      (p.schedule || []).forEach(function(st){
        if (st.done || !validIso(st.due) || st.due >= today) return;
        items.push({ kind:"etapa", due:st.due, title:st.name, sub:p.name, clientId:p.clientId, open:function(){ openProjectModal(pid); } });
      });
    });
    items.sort(function(a, b){ return a.due < b.due ? -1 : a.due > b.due ? 1 : 0; });
    return items;
  }

  function agendaRow(it, lead){
    var row = el("button", "agenda-item agenda-" + it.kind + (it.done ? " is-done" : ""));
    row.type = "button";
    row.appendChild(el("span", "agenda-time mono", escapeHtml(it.time || lead || "")));
    var main = el("span", "agenda-main");
    var top = el("span", "agenda-title");
    top.appendChild(el("span", "agenda-kind", AGENDA_KIND[it.kind]));
    top.appendChild(document.createTextNode(it.title || ""));
    main.appendChild(top);
    var subText = [clientName(it.clientId), it.sub].filter(Boolean).join(" · ");
    if (subText){
      var sub = el("span", "agenda-sub");
      var color = clientColor(it.clientId);
      if (color){ var dot = el("span", "client-dot"); dot.style.background = color; sub.appendChild(dot); }
      sub.appendChild(document.createTextNode(subText));
      main.appendChild(sub);
    }
    row.appendChild(main);
    if (it.kind === "visita" && it.done) row.appendChild(el("span", "agenda-flag", "Feita"));
    row.addEventListener("click", it.open);
    return row;
  }

  function renderAgenda(){
    var wrap = document.getElementById("agendaDays");
    if (!wrap) return;
    var today = todayStr();
    var start = agendaStart || today;
    var end = shiftIso(start, 6);
    var label = document.getElementById("agendaRangeLabel");
    label.textContent = start === today ? "Próximos 7 dias" : shortDate(start) + " – " + shortDate(end);
    label.title = start === today ? "" : "Voltar a hoje";
    wrap.innerHTML = "";
    var total = 0;

    if (start <= today && today <= end){
      var late = agendaOverdue(today);
      if (late.length){
        var box = el("details", "agenda-late");
        var sm = el("summary", "agenda-late-head");
        sm.textContent = late.length + (late.length === 1 ? " prazo em atraso" : " prazos em atraso");
        box.appendChild(sm);
        late.forEach(function(it){ box.appendChild(agendaRow(it, shortDate(it.due))); });
        wrap.appendChild(box);
      }
    }

    for (var i = 0; i < 7; i++){
      var day = shiftIso(start, i);
      var items = agendaItemsFor(day);
      total += items.length;
      var d = new Date(day + "T00:00:00");
      var dayText = d.getDate() + " " + MONTHS[d.getMonth()];
      var sec = el("section", "agenda-day" + (day === today ? " is-today" : "") + (day < today ? " is-past" : "") + (items.length ? "" : " is-empty"));
      var head = el("div", "agenda-day-head");
      var rel = day === today ? "Hoje" : day === shiftIso(today, 1) ? "Amanhã" : AGENDA_WD[d.getDay()];
      head.appendChild(el("span", "agenda-day-name", escapeHtml(rel)));
      head.appendChild(el("span", "agenda-day-date mono", escapeHtml(dayText)));
      if (!items.length) head.appendChild(el("span", "agenda-free", "Livre"));
      var add = el("button", "icon-btn agenda-add", "+");
      add.type = "button";
      add.title = "Marcar reunião a " + dayText;
      add.setAttribute("aria-label", add.title);
      (function(dd){ add.addEventListener("click", function(){ openMeetingModal(null, dd); }); })(day);
      head.appendChild(add);
      sec.appendChild(head);
      if (items.length){
        var list = el("div", "agenda-list");
        items.forEach(function(it){ list.appendChild(agendaRow(it)); });
        sec.appendChild(list);
      }
      wrap.appendChild(sec);
    }
    document.getElementById("agendaSummary").textContent = total
      ? total + (total === 1 ? " compromisso" : " compromissos") + (start === today ? " nos próximos 7 dias" : " nesta semana")
      : "Nada agendado";
  }

  function shiftIso(iso, n){
    var p = iso.split("-").map(Number);
    var d = new Date(p[0], p[1] - 1, p[2] + n);
    return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
  }
  function visitsDayLabel(iso){
    var t = todayStr();
    var rel = iso === t ? "Hoje" : iso === shiftIso(t, 1) ? "Amanhã" : iso === shiftIso(t, -1) ? "Ontem"
      : WEEKDAYS[new Date(iso + "T00:00:00").getDay()];
    return rel + " · " + formatDateShort(iso);
  }
  function visitIdsFor(date){
    return Object.keys(meetings).filter(function(id){ var m = meetings[id]; return m.visit && m.date === date; })
      .sort(function(a, b){ return (meetings[a].visit.order || 0) - (meetings[b].visit.order || 0); });
  }
  function visitClient(id){ return clients[meetings[id].clientId] || null; }
  function visitPoint(id){ var c = visitClient(id); return hasLocation(c) ? { lat:c.lat, lng:c.lng } : null; }
  function haversineKm(a, b){
    var r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.pow(Math.sin(dLng / 2), 2);
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function pathKm(points){
    var km = 0;
    for (var i = 1; i < points.length; i++) km += haversineKm(points[i - 1], points[i]);
    return km;
  }
  function formatKm(km){ return km < 10 ? km.toFixed(1).replace(".", ",") : String(Math.round(km)); }
  function formatMin(min){
    min = Math.round(min);
    return min < 60 ? min + " min" : Math.floor(min / 60) + " h " + String(min % 60).padStart(2, "0");
  }

  // Road distances and times come from OSRM (OpenStreetMap routing, router.project-osrm.org).
  // Only coordinates are sent (visits, and your position or the km report's starting point when
  // used) — never client names. Offline or on error the plan
  // falls back to straight-line distances and says so.
  var OSRM = "https://router.project-osrm.org/";
  var roadCache = {};
  function osrmCoords(points){
    return points.map(function(p){ return p.lng.toFixed(5) + "," + p.lat.toFixed(5); }).join(";");
  }
  function osrmGet(path){
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function(){ if (ctrl) ctrl.abort(); }, 12000);
    return fetch(OSRM + path, ctrl ? { signal: ctrl.signal } : {}).then(function(res){
      if (!res.ok) throw new Error("serviço de rotas respondeu " + res.status);
      return res.json();
    }).then(function(j){
      if (!j || j.code !== "Ok") throw new Error("rota não encontrada");
      return j;
    }).finally(function(){ clearTimeout(timer); });
  }
  function num(v){ v = Number(v); return isFinite(v) && v >= 0 ? v : null; }
  // Route through `points` in that order: { km, min, legs:[{km,min}], line:[[lat,lng],…] }
  function roadRoute(points){
    var key = "r:" + osrmCoords(points);
    if (roadCache[key]) return roadCache[key];
    var p = osrmGet("route/v1/driving/" + osrmCoords(points) + "?overview=full&geometries=geojson&steps=false").then(function(j){
      var r = j.routes && j.routes[0];
      if (!r || num(r.distance) == null || !r.geometry || !Array.isArray(r.geometry.coordinates)) throw new Error("rota inválida");
      return {
        km: r.distance / 1000, min: (num(r.duration) || 0) / 60,
        legs: (r.legs || []).map(function(l){ return { km: (num(l.distance) || 0) / 1000, min: (num(l.duration) || 0) / 60 }; }),
        line: r.geometry.coordinates.filter(function(c){ return Array.isArray(c) && isFinite(c[0]) && isFinite(c[1]); })
          .map(function(c){ return [Number(c[1]), Number(c[0])]; })
      };
    });
    roadCache[key] = p;
    p.catch(function(){ delete roadCache[key]; });
    return p;
  }
  // Driving-time matrix (minutes) between all `points`; null where there is no road.
  function roadMatrix(points){
    return osrmGet("table/v1/driving/" + osrmCoords(points) + "?annotations=duration").then(function(j){
      if (!Array.isArray(j.durations) || j.durations.length !== points.length) throw new Error("tabela inválida");
      return j.durations.map(function(row){ return (row || []).map(function(v){ v = num(v); return v == null ? null : v / 60; }); });
    });
  }
  function setVisitsStatus(text, isError){
    var s = document.getElementById("visitsStatus");
    s.textContent = text || "";
    s.classList.toggle("error", !!isError);
  }
  function updateVisit(id, changes){
    var m = meetings[id];
    meetings[id] = Object.assign({}, m, { visit: Object.assign({}, m.visit, changes), updatedAt: Date.now() });
  }
  // Rewrites order 1..n following `ids`, touching only the visits whose order changed.
  function renumberVisits(ids){
    ids.forEach(function(id, i){ if (meetings[id].visit.order !== i + 1) updateVisit(id, { order: i + 1 }); });
  }

  function addVisit(cid){
    if (!clients[cid]) return;
    if (!visitsDay) visitsDay = todayStr();
    var ids = visitIdsFor(visitsDay);
    if (ids.some(function(id){ return meetings[id].clientId === cid; })){
      setVisitsStatus(clients[cid].name + " já está no plano de " + visitsDayLabel(visitsDay).toLowerCase() + ".", true);
      return;
    }
    meetings[genId()] = {
      title: "Visita a " + clients[cid].name, clientId: cid, projectId: null, date: visitsDay,
      agenda: "", notes: "", summary: "", actions: [],
      visit: { order: ids.length + 1, done: false },
      createdAt: Date.now(), updatedAt: Date.now()
    };
    saveStore();
    setVisitsStatus(clients[cid].name + " adicionado ao plano.", false);
    renderVisits();
  }
  function moveVisit(id, delta){
    var ids = visitIdsFor(visitsDay);
    var i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    ids[i] = ids[j]; ids[j] = id;
    renumberVisits(ids);
    saveStore(); renderVisits();
  }
  function toggleVisitDone(id){
    var done = !meetings[id].visit.done;
    updateVisit(id, { done: done, doneAt: done ? new Date().toISOString() : null });
    saveStore();
    setVisitsStatus(done ? "Visita registada. Toca no nome do cliente para escrever as notas da visita." : "", false);
    renderVisits();
  }
  function removeVisit(id){
    var m = meetings[id];
    var hasContent = m.notes || m.summary || m.agenda || meetingActionIds(id).length;
    if (hasContent && !window.confirm("Esta visita tem notas. Retirar do plano e apagar as notas?")) return;
    delete meetings[id];
    renumberVisits(visitIdsFor(visitsDay));
    saveStore(); setVisitsStatus("", false); renderVisits();
  }

  // Shortest open path over nodes 0..n-1 by `cost(i, j)`: nearest neighbour, then 2-opt.
  // With a start (node 0 = where the phone is) the path begins there; node 0 isn't returned.
  function bestOrder(n, hasStart, cost){
    var start = hasStart ? 0 : null, left = [], path = [], cur = start;
    for (var k = hasStart ? 1 : 0; k < n; k++) left.push(k);
    if (!hasStart && left.length){
      // No start: begin at the stop whose nearest-neighbour tour is shortest.
      var best = null;
      left.forEach(function(first){
        var cand = bestOrderFrom(first, left.filter(function(x){ return x !== first; }), cost);
        if (!best || pathCost(null, cand, cost) < pathCost(null, best, cost)) best = cand;
      });
      return twoOpt(null, best, cost);
    }
    while (left.length){
      var bi = 0, bd = Infinity;
      for (var i = 0; i < left.length; i++){
        var d = cost(cur, left[i]);
        if (d < bd){ bd = d; bi = i; }
      }
      cur = left[bi];
      path.push(left.splice(bi, 1)[0]);
    }
    return twoOpt(start, path, cost);
  }
  function bestOrderFrom(first, rest, cost){
    var path = [first], left = rest.slice(), cur = first;
    while (left.length){
      var bi = 0, bd = Infinity;
      for (var i = 0; i < left.length; i++){ var d = cost(cur, left[i]); if (d < bd){ bd = d; bi = i; } }
      cur = left[bi]; path.push(left.splice(bi, 1)[0]);
    }
    return path;
  }
  function pathCost(start, path, cost){
    var s = 0, prev = start;
    path.forEach(function(x){ if (prev != null) s += cost(prev, x); prev = x; });
    return s;
  }
  function twoOpt(start, path, cost){
    var improved = true, guard = 0;
    while (improved && guard++ < 50){
      improved = false;
      for (var a = 0; a < path.length - 1; a++){
        for (var b = a + 1; b < path.length; b++){
          var cand = path.slice(0, a).concat(path.slice(a, b + 1).reverse(), path.slice(b + 1));
          if (pathCost(start, cand, cost) + 1e-9 < pathCost(start, path, cost)){ path = cand; improved = true; }
        }
      }
    }
    return path;
  }
  function currentPosition(){
    return new Promise(function(resolve){
      if (!navigator.geolocation){ resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        function(pos){ resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
        function(){ resolve(null); },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 }
      );
    });
  }
  function optimizeVisits(){
    var ids = visitIdsFor(visitsDay);
    var done = ids.filter(function(id){ return meetings[id].visit.done; });
    var pending = ids.filter(function(id){ return !meetings[id].visit.done; });
    var located = pending.filter(function(id){ return visitPoint(id); }).map(function(id){ return { id:id, p:visitPoint(id) }; });
    var unlocated = pending.filter(function(id){ return !visitPoint(id); });
    if (located.length < 2){ setVisitsStatus("Precisas de pelo menos 2 visitas por fazer com localização para otimizar.", true); return; }
    var btn = document.getElementById("visitsOptimizeBtn");
    btn.disabled = true;
    setVisitsStatus("A obter a tua localização…", false);
    var here = null, byRoad = true;
    currentPosition().then(function(pos){
      here = pos;
      setVisitsStatus("A calcular os tempos de condução pela estrada…", false);
      var pts = (here ? [here] : []).concat(located.map(function(s){ return s.p; }));
      return roadMatrix(pts).then(function(m){
        return function(i, j){ var v = m[i] && m[i][j]; return v == null ? 1e6 : v; };
      }, function(err){
        console.warn("road matrix failed", err);
        byRoad = false;
        return function(i, j){ return haversineKm(pts[i], pts[j]); };
      }).then(function(cost){
        var order = bestOrder(pts.length, !!here, cost);
        var path = order.map(function(i){ return located[here ? i - 1 : i]; });
        renumberVisits(done.concat(path.map(function(s){ return s.id; }), unlocated));
        saveStore(); renderVisits();
        var from = here ? "a partir da tua localização" : "(sem a tua localização: o percurso mais curto entre as visitas)";
        var tail = unlocated.length ? "; " + unlocated.length + " sem localização ficam no fim" : "";
        var routePts = (here ? [here] : []).concat(path.map(function(s){ return s.p; }));
        if (!byRoad){
          setVisitsStatus("Ordem otimizada " + from + " em linha reta (sem ligação ao serviço de rotas) · ≈ " + formatKm(pathKm(routePts)) + " km" + tail + ".", false);
          return;
        }
        return roadRoute(routePts).then(function(r){
          setVisitsStatus("Ordem otimizada pela estrada " + from + " · " + formatKm(r.km) + " km · " + formatMin(r.min) + " de condução" + tail + ".", false);
        }, function(){
          setVisitsStatus("Ordem otimizada pela estrada " + from + tail + ".", false);
        });
      });
    }).catch(function(err){
      console.error("optimize visits failed", err);
      setVisitsStatus("Não foi possível otimizar a ordem.", true);
    }).then(function(){ btn.disabled = false; });
  }

  function visitDestination(id){
    var p = visitPoint(id);
    if (p) return p.lat.toFixed(6) + "," + p.lng.toFixed(6);
    var c = visitClient(id);
    return c && c.address ? c.address : null;
  }
  function wazeUrl(id){
    var p = visitPoint(id), c = visitClient(id);
    if (p) return "https://waze.com/ul?ll=" + p.lat.toFixed(6) + "," + p.lng.toFixed(6) + "&navigate=yes";
    return c && c.address ? "https://waze.com/ul?q=" + encodeURIComponent(c.address) + "&navigate=yes" : null;
  }
  function openExternal(url){
    var a = document.createElement("a");
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    document.body.appendChild(a); a.click(); a.remove();
  }
  // Google Maps route from where the phone is, through the visits still to do (max 10 stops).
  function openVisitsRoute(){
    var stops = visitIdsFor(visitsDay).filter(function(id){ return !meetings[id].visit.done; })
      .map(visitDestination).filter(Boolean);
    if (!stops.length){ setVisitsStatus("Não há visitas por fazer com localização ou morada.", true); return; }
    var cut = stops.length > 10;
    stops = stops.slice(0, 10);
    var dest = stops.pop();
    var url = "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + encodeURIComponent(dest) +
      (stops.length ? "&waypoints=" + encodeURIComponent(stops.join("|")) : "");
    openExternal(url);
    setVisitsStatus(cut ? "O Google Maps aceita até 10 paragens: abri as 10 primeiras." : "", false);
  }

  // Waze takes one destination at a time: the next visit still to do (in plan order).
  function openNextInWaze(){
    var next = visitIdsFor(visitsDay).filter(function(id){ return !meetings[id].visit.done && wazeUrl(id); })[0];
    if (!next){ setVisitsStatus("Não há visitas por fazer com localização ou morada.", true); return; }
    openExternal(wazeUrl(next));
    var c = visitClient(next);
    setVisitsStatus("A abrir o Waze para " + (c ? c.name : "a próxima visita") + ". Depois da visita, marca-a como feita (✓) e volta a tocar para seguir para a seguinte.", false);
  }

  function visitButton(cls, label, text, onClick){
    var b = el("button", "icon-btn visit-btn " + cls);
    b.type = "button"; b.textContent = text; b.title = label; b.setAttribute("aria-label", label);
    b.addEventListener("click", function(e){ e.stopPropagation(); onClick(); });
    return b;
  }

  function renderVisits(){
    if (!document.getElementById("visitsList")) return;
    if (!visitsDay) visitsDay = todayStr();
    document.getElementById("visitsDayLabel").textContent = visitsDayLabel(visitsDay);
    var ids = visitIdsFor(visitsDay);
    var list = document.getElementById("visitsList");
    list.innerHTML = "";
    if (!ids.length){
      list.appendChild(el("li", "hint visits-empty", "Sem visitas planeadas. Escolhe um cliente abaixo ou no mapa."));
    }
    var prev = null;
    ids.forEach(function(id, i){
      var m = meetings[id], c = visitClient(id), p = visitPoint(id);
      var li = el("li", "visit-row" + (m.visit.done ? " is-done" : ""));
      var num = el("span", "visit-num mono"); num.textContent = m.visit.done ? "✓" : String(i + 1);
      if (c && c.color) num.style.borderColor = c.color;
      li.appendChild(num);

      var main = el("div", "visit-main");
      var name = el("button", "visit-name"); name.type = "button";
      name.textContent = c ? c.name : (m.title || "Cliente apagado");
      name.title = "Abrir as notas da visita";
      name.addEventListener("click", function(){ openMeetingModal(id); });
      main.appendChild(name);
      var sub = el("div", "visit-sub");
      var bits = [];
      if (c && c.address) bits.push(c.address);
      else if (!p) bits.push("Sem localização — define-a em Clientes");
      if (m.visit.done && m.visit.doneAt){
        var t = new Date(m.visit.doneAt);
        if (!isNaN(t.getTime())) bits.push("feita às " + String(t.getHours()).padStart(2, "0") + ":" + String(t.getMinutes()).padStart(2, "0"));
      }
      sub.textContent = bits.join(" · ");
      main.appendChild(sub);
      // Distance from the previous visit; filled in once the road route arrives.
      if (p && prev){ var leg = el("div", "visit-leg"); leg.dataset.visit = id; main.appendChild(leg); }
      li.appendChild(main);
      if (p) prev = p;

      var actions = el("div", "visit-actions");
      actions.appendChild(visitButton("visit-brief", "Resumo antes da visita", "☰", function(){ openBrief(id, false); }));
      actions.appendChild(visitButton("", "Subir", "↑", function(){ moveVisit(id, -1); }));
      actions.appendChild(visitButton("", "Descer", "↓", function(){ moveVisit(id, 1); }));
      var waze = wazeUrl(id);
      if (waze) actions.appendChild(visitButton("visit-nav", "Navegar até aqui (Waze)", "➤", function(){ openExternal(waze); }));
      actions.appendChild(visitButton("visit-check" + (m.visit.done ? " is-set" : ""), m.visit.done ? "Marcar como por fazer" : "Marcar como visitado", "✓", function(){ toggleVisitDone(id); }));
      actions.appendChild(visitButton("visit-remove", "Retirar do plano", "×", function(){ removeVisit(id); }));
      li.appendChild(actions);
      list.appendChild(li);
    });

    // Clients that can still be added, by name.
    var sel = document.getElementById("visitsClientSelect");
    var inPlan = {};
    ids.forEach(function(id){ inPlan[meetings[id].clientId] = true; });
    sel.innerHTML = "";
    var first = el("option"); first.value = ""; first.textContent = "Escolhe um cliente…"; sel.appendChild(first);
    Object.keys(clients).filter(function(cid){ return !inPlan[cid]; })
      .sort(function(a, b){ return String(clients[a].name).localeCompare(String(clients[b].name), "pt", { sensitivity:"base" }); })
      .forEach(function(cid){
        var o = el("option"); o.value = cid;
        o.textContent = clients[cid].name + (hasLocation(clients[cid]) || clients[cid].address ? "" : " (sem localização)");
        sel.appendChild(o);
      });

    var pending = ids.filter(function(id){ return !meetings[id].visit.done; });
    document.getElementById("visitsRouteBtn").disabled = !pending.length;
    document.getElementById("visitsWazeBtn").disabled = !pending.some(function(id){ return wazeUrl(id); });
    document.getElementById("visitsOptimizeBtn").disabled = pending.filter(visitPoint).length < 2;
    syncArrivalWatch();
    var doneN = ids.length - pending.length;
    var locIds = ids.filter(visitPoint);
    var pts = locIds.map(visitPoint);
    var head = ids.length ? doneN + " de " + ids.length + " feita(s)" : "";
    var summary = document.getElementById("visitsSummary");
    summary.textContent = head + (pts.length > 1 ? " · a calcular a distância pela estrada…" : "");
    drawVisitsOnMap(ids, null);
    if (pts.length < 2) return;

    var token = ++visitsRenderToken;
    function fillLegs(legs, road){
      Array.prototype.forEach.call(list.querySelectorAll(".visit-leg"), function(node){
        var k = locIds.indexOf(node.dataset.visit) - 1, l = legs[k];
        if (!l) return;
        node.textContent = road
          ? formatKm(l.km) + " km · " + formatMin(l.min) + " desde a anterior"
          : "≈ " + formatKm(l.km) + " km em linha reta desde a anterior";
      });
    }
    roadRoute(pts).then(function(r){
      if (token !== visitsRenderToken) return;
      summary.textContent = head + " · " + formatKm(r.km) + " km · " + formatMin(r.min) + " de condução";
      fillLegs(r.legs, true);
      drawVisitsOnMap(ids, r.line);
    }, function(err){
      if (token !== visitsRenderToken) return;
      console.warn("road route failed", err);
      summary.textContent = head + " · ≈ " + formatKm(pathKm(pts)) + " km em linha reta (sem ligação ao serviço de rotas)";
      fillLegs(pts.slice(1).map(function(p, i){ return { km: haversineKm(pts[i], p) }; }), false);
    });
  }
  var visitsRenderToken = 0;

  // ---------- briefing before a visit (resumo antes da visita) ----------
  // Built only from this app's data: last visits/meetings with the client and what is still open
  // (meeting actions, tasks, active projects). Opens from the plan, or by itself on arrival.
  var briefVisitId = null;
  var ARRIVAL_METERS = 300;

  function relDays(iso){
    var d = daysBetween(iso, todayStr());
    if (d === 0) return "hoje";
    if (d === 1) return "ontem";
    return d > 0 ? "há " + d + " dias" : "daqui a " + (-d) + " dias";
  }
  function clip(s, n){
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function validIso(s){ return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")); }

  function clientBrief(cid, exceptId){
    var today = todayStr();
    var mine = Object.keys(meetings).filter(function(id){ return id !== exceptId && meetings[id].clientId === cid; });
    // Past contact: meetings up to today; planned visits count only once done or with notes.
    var past = mine.filter(function(id){
      var m = meetings[id];
      if (!validIso(m.date) || m.date > today) return false;
      return !m.visit || m.visit.done || m.notes || m.summary;
    }).sort(function(a, b){
      var ma = meetings[a], mb = meetings[b];
      if (ma.date !== mb.date) return ma.date < mb.date ? 1 : -1;
      return (mb.updatedAt || 0) - (ma.updatedAt || 0);
    });
    var actions = [];
    mine.forEach(function(id){
      (meetings[id].actions || []).forEach(function(a){
        if (!a.done && a.text) actions.push({ text:a.text, date:meetings[id].date, meetingId:id });
      });
    });
    actions.sort(function(a, b){ return String(a.date) < String(b.date) ? -1 : 1; });
    var openTasks = Object.keys(tasks).filter(function(id){ return tasks[id].clientId === cid && tasks[id].status !== "done"; })
      .sort(function(a, b){
        var ta = tasks[a], tb = tasks[b];
        var la = validIso(ta.due) && ta.due < today, lb = validIso(tb.due) && tb.due < today;
        if (la !== lb) return la ? -1 : 1;
        var pa = PRIORITY_ORDER[ta.priority] != null ? PRIORITY_ORDER[ta.priority] : 1;
        var pb = PRIORITY_ORDER[tb.priority] != null ? PRIORITY_ORDER[tb.priority] : 1;
        if (pa !== pb) return pa - pb;
        return String(ta.due || "9999") < String(tb.due || "9999") ? -1 : 1;
      });
    var openProjects = Object.keys(projects).filter(function(id){
      return projects[id].clientId === cid && projects[id].status !== "concluido";
    }).map(function(id){
      var steps = sortedSteps((projects[id].schedule || []).filter(function(s){ return s && !s.done; }));
      return { id:id, next: steps[0] || null };
    });
    return { past:past, actions:actions, tasks:openTasks, projects:openProjects };
  }

  function briefSection(title, count){
    var sec = el("section", "brief-section");
    var h = el("h3", "brief-heading"); h.textContent = title + (count != null ? " (" + count + ")" : "");
    sec.appendChild(h);
    return sec;
  }
  function briefItem(list, text, extra, cls, onClick){
    var li = el("li", "brief-item" + (cls ? " " + cls : ""));
    var main = el(onClick ? "button" : "span", "brief-item-text");
    if (onClick){ main.type = "button"; main.addEventListener("click", onClick); }
    main.textContent = text;
    li.appendChild(main);
    if (extra){ var x = el("span", "brief-item-extra"); x.textContent = extra; li.appendChild(x); }
    list.appendChild(li);
  }
  function closeBrief(){ document.getElementById("briefModalOverlay").hidden = true; briefVisitId = null; }
  function goFromBrief(fn){ closeBrief(); fn(); }

  function openBrief(visitId, arrived){
    var m = meetings[visitId];
    if (!m) return;
    var cid = m.clientId, c = clients[cid];
    briefVisitId = visitId;
    var b = clientBrief(cid, visitId);
    var today = todayStr();

    document.getElementById("briefKicker").textContent = arrived ? "Chegaste ao cliente · resumo antes da visita" : "Resumo antes da visita";
    document.getElementById("briefTitle").textContent = c ? c.name : (m.title || "Cliente");
    var meta = [];
    if (b.past.length){
      var last = meetings[b.past[0]];
      meta.push("Último contacto " + relDays(last.date) + " (" + formatDateShort(last.date) + ")");
    } else meta.push("Sem contactos anteriores registados");
    if (c && c.contact) meta.push(c.contact);
    if (c && c.phone) meta.push(c.phone);
    document.getElementById("briefMeta").textContent = meta.join(" · ");

    var body = document.getElementById("briefBody");
    body.innerHTML = "";

    var openCount = b.actions.length + b.tasks.length + b.projects.length;
    var open = briefSection("Temas em aberto", openCount);
    var ol = el("ul", "brief-list");
    b.actions.forEach(function(a){
      briefItem(ol, a.text, "ação da reunião de " + formatDateShort(a.date), "is-action",
        function(){ goFromBrief(function(){ openMeetingModal(a.meetingId); }); });
    });
    b.tasks.forEach(function(id){
      var t = tasks[id], extra = [];
      if (t.status === "doing") extra.push("em curso");
      if (validIso(t.due)) extra.push(t.due < today ? "atrasada desde " + formatDateShort(t.due) : "prazo " + formatDateShort(t.due));
      if (t.priority === "alta") extra.push("prioridade alta");
      if (t.meetingId && meetings[t.meetingId]) extra.push("da reunião de " + formatDateShort(meetings[t.meetingId].date));
      briefItem(ol, t.title || "Tarefa", extra.join(" · "), "is-task" + (validIso(t.due) && t.due < today ? " is-late" : ""),
        function(){ goFromBrief(function(){ openTaskModal(id); }); });
    });
    b.projects.forEach(function(p){
      var pr = projects[p.id];
      var extra = (PROJECT_STATUS_LABEL[pr.status] || "Ativo") +
        (p.next ? " · próxima etapa: " + clip(p.next.name, 60) + (validIso(p.next.due) ? " até " + formatDateShort(p.next.due) : "") : "");
      briefItem(ol, "Projeto " + (pr.name || ""), extra, "is-project",
        function(){ goFromBrief(function(){ openProjectModal(p.id); }); });
    });
    if (!openCount) ol.appendChild(el("li", "hint", "Nada em aberto com este cliente."));
    open.appendChild(ol);
    body.appendChild(open);

    var hist = briefSection("Últimas visitas e reuniões", null);
    var hl = el("ul", "brief-list");
    b.past.slice(0, 3).forEach(function(id){
      var pm = meetings[id];
      var text = clip(pm.summary || pm.notes || pm.agenda, 280);
      briefItem(hl, formatDateShort(pm.date) + " · " + (pm.visit ? "Visita" : (pm.title || "Reunião")), text || "Sem notas.", "is-meeting",
        function(){ goFromBrief(function(){ openMeetingModal(id); }); });
    });
    if (!b.past.length) hl.appendChild(el("li", "hint", "Ainda não há visitas nem reuniões registadas com este cliente."));
    if (b.past.length > 3){
      var more = el("li", "hint"); more.textContent = "E mais " + (b.past.length - 3) + " no separador Reuniões."; hl.appendChild(more);
    }
    hist.appendChild(hl);
    body.appendChild(hist);

    document.getElementById("briefNotesBtn").textContent = m.visit && m.visit.done ? "Ver notas da visita" : "Escrever notas da visita";
    document.getElementById("briefModalOverlay").hidden = false;
    if (arrived && navigator.vibrate){ try { navigator.vibrate(200); } catch(e){} }
  }

  // ---------- arrival: open the briefing when the phone gets to a client of today's plan ----------
  // Works while the app is open on screen (a web app can't follow the location in the background);
  // it also checks once each time the app comes back to the front. Never asks for location by itself.
  var arrivalWatch = null, geoPermission = null;
  function briefShownKey(){ return "qt_brief_shown:" + todayStr(); }
  function briefShown(){ try { return JSON.parse(sessionStorage.getItem(briefShownKey()) || "{}"); } catch(e){ return {}; } }
  function markBriefShown(id){
    var s = briefShown(); s[id] = 1;
    try { sessionStorage.setItem(briefShownKey(), JSON.stringify(s)); } catch(e){}
  }
  function pendingTodayVisits(){
    return visitIdsFor(todayStr()).filter(function(id){ return !meetings[id].visit.done && visitPoint(id); });
  }
  function anyModalOpen(){ return !!document.querySelector(".modal-overlay:not([hidden])"); }
  function checkArrival(pos){
    if (!pos || !pos.coords) return;
    var acc = Number(pos.coords.accuracy) || 0;
    if (acc > 1000) return;
    var here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    var shown = briefShown(), best = null, bestM = Infinity;
    pendingTodayVisits().forEach(function(id){
      if (shown[id]) return;
      var d = haversineKm(here, visitPoint(id)) * 1000;
      if (d < bestM){ bestM = d; best = id; }
    });
    if (best && bestM <= ARRIVAL_METERS + Math.min(acc, 200) && !anyModalOpen()){
      markBriefShown(best);
      openBrief(best, true);
    }
  }
  function stopArrivalWatch(){
    if (arrivalWatch != null && navigator.geolocation){ navigator.geolocation.clearWatch(arrivalWatch); }
    arrivalWatch = null;
    updateArrivalHint();
  }
  function startArrivalWatch(){
    if (arrivalWatch != null || !navigator.geolocation) return;
    arrivalWatch = navigator.geolocation.watchPosition(checkArrival, function(err){
      if (err && err.code === 1){ geoPermission = "denied"; stopArrivalWatch(); }
    }, { enableHighAccuracy:true, maximumAge:60000, timeout:30000 });
    updateArrivalHint();
  }
  function syncArrivalWatch(){
    var want = !document.hidden && pendingTodayVisits().length > 0;
    if (!want){ stopArrivalWatch(); return; }
    if (geoPermission === "granted"){ startArrivalWatch(); return; }
    if (geoPermission === null && navigator.permissions && navigator.permissions.query){
      geoPermission = "checking";
      navigator.permissions.query({ name:"geolocation" }).then(function(st){
        geoPermission = st.state;
        st.onchange = function(){ geoPermission = st.state; syncArrivalWatch(); };
        syncArrivalWatch();
      }).catch(function(){ geoPermission = "prompt"; updateArrivalHint(); });
      return;
    }
    updateArrivalHint();
  }
  function enableArrival(){
    if (!navigator.geolocation){ setVisitsStatus("Este navegador não dá acesso à localização.", true); return; }
    navigator.geolocation.getCurrentPosition(function(pos){
      geoPermission = "granted";
      syncArrivalWatch();
      checkArrival(pos);
      setVisitsStatus("Aviso à chegada ativo: com a app aberta, o resumo aparece quando chegares a cada cliente.", false);
    }, function(){
      setVisitsStatus("Sem acesso à localização: o resumo só abre pelo botão de cada visita.", true);
    }, { enableHighAccuracy:true, timeout:15000 });
  }
  function updateArrivalHint(){
    var btn = document.getElementById("visitsArrivalBtn"), hint = document.getElementById("visitsArrivalHint");
    if (!btn || !hint) return;
    var hasToday = pendingTodayVisits().length > 0;
    var watching = arrivalWatch != null;
    hint.hidden = !(hasToday && watching);
    btn.hidden = !(hasToday && !watching && geoPermission !== "denied" && geoPermission !== "granted" && geoPermission !== "checking");
  }

  // Numbered pins and the planned route on the Início map.
  // `road` = the road route's line ([[lat,lng],…]); null draws a dashed straight line meanwhile.
  function drawVisitsOnMap(ids, road){
    if (!homeMap || !mapsAvailable()) return;
    if (!visitsLayer) visitsLayer = window.L.layerGroup().addTo(homeMap);
    visitsLayer.clearLayers();
    var pts = [];
    ids.forEach(function(id, i){
      var p = visitPoint(id);
      if (!p) return;
      pts.push([p.lat, p.lng]);
      var done = meetings[id].visit.done;
      window.L.marker([p.lat, p.lng], {
        icon: window.L.divIcon({ className: "visit-pin" + (done ? " is-done" : ""), html: done ? "✓" : String(i + 1), iconSize: [24, 24], iconAnchor: [12, 12] }),
        keyboard: false, zIndexOffset: 1000
      }).addTo(visitsLayer);
    });
    if (road && road.length > 1) window.L.polyline(road, { color: "#4F46E5", weight: 4, opacity: .75 }).addTo(visitsLayer);
    else if (pts.length > 1) window.L.polyline(pts, { color: "#4F46E5", weight: 3, opacity: .5, dashArray: "6 6" }).addTo(visitsLayer);
  }

  // ---------- clients map (Leaflet + OpenStreetMap) ----------
  // Each client may have { address, lat, lng }. The Início shows them on a map; the location is
  // set in the Clientes page (address search or a click on the map). Map tiles come from
  // OpenStreetMap; an address is only sent to the OpenStreetMap search when "Procurar" is used.
  var MAP_DEFAULT_VIEW = { center:[39.6, -8.0], zoom:6 }; // Portugal
  var homeMap = null, homeMapLayer = null;
  var locationMap = null, locationPin = null;
  // What the location window is editing: { name, address, lat, lng, onSave(address, lat, lng), onClear() }
  var locationTarget = null;

  function mapsAvailable(){ return typeof window.L !== "undefined"; }
  function addTiles(map){
    window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom:19,
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    }).addTo(map);
  }
  function hasLocation(c){ return c && typeof c.lat === "number" && typeof c.lng === "number"; }
  function openTaskCount(cid){
    return Object.keys(tasks).filter(function(id){ return tasks[id].clientId === cid && tasks[id].status !== "done"; }).length;
  }

  function renderClientMap(){
    var box = document.getElementById("homeMap");
    var hint = document.getElementById("homeMapHint");
    var ids = Object.keys(clients).sort(function(a,b){ return (clients[a].order||0) - (clients[b].order||0); });
    var located = ids.filter(function(cid){ return hasLocation(clients[cid]); });
    document.getElementById("homeMapCount").textContent = ids.length
      ? located.length + " de " + ids.length + " cliente(s) com localização" : "";
    if (!mapsAvailable()){
      box.hidden = true;
      hint.hidden = false;
      hint.textContent = "O mapa não está disponível neste navegador.";
      return;
    }
    hint.hidden = located.length === ids.length;
    hint.textContent = ids.length
      ? "Para pôr um cliente no mapa: separador Clientes → Definir localização."
      : "Ainda não tens clientes. Cria-os no separador Clientes e marca a localização de cada um.";

    if (!homeMap){
      homeMap = window.L.map(box, { scrollWheelZoom:false, zoomControl:true })
        .setView(MAP_DEFAULT_VIEW.center, MAP_DEFAULT_VIEW.zoom);
      addTiles(homeMap);
      homeMapLayer = window.L.layerGroup().addTo(homeMap);
      homeMap.on("focus", function(){ homeMap.scrollWheelZoom.enable(); });
      homeMap.on("blur", function(){ homeMap.scrollWheelZoom.disable(); });
    }
    homeMapLayer.clearLayers();
    var bounds = [];
    located.forEach(function(cid){
      var c = clients[cid];
      var marker = window.L.circleMarker([c.lat, c.lng], {
        radius:9, weight:3, color:"#ffffff", fillColor:c.color || "#4F46E5", fillOpacity:1
      });
      // Popup built from text nodes (no HTML from user data).
      var pop = el("div", "map-popup");
      var name = el("strong"); name.textContent = c.name; pop.appendChild(name);
      if (c.address){ var addr = el("div", "map-popup-address"); addr.textContent = c.address; pop.appendChild(addr); }
      var n = openTaskCount(cid);
      var meta = el("div", "map-popup-meta"); meta.textContent = n === 1 ? "1 tarefa aberta" : n + " tarefas abertas";
      pop.appendChild(meta);
      var planBtn = el("button", "btn btn-ghost btn-sm map-popup-plan");
      planBtn.type = "button"; planBtn.textContent = "+ Plano de visitas";
      planBtn.addEventListener("click", function(){ addVisit(cid); homeMap.closePopup(); });
      pop.appendChild(planBtn);
      marker.bindPopup(pop);
      marker.bindTooltip(escapeHtml(c.name), { direction:"top", offset:[0, -8] });
      marker.addTo(homeMapLayer);
      bounds.push([c.lat, c.lng]);
    });
    // The container may have just become visible: let Leaflet measure it, then frame the clients.
    setTimeout(function(){
      homeMap.invalidateSize();
      if (bounds.length === 1) homeMap.setView(bounds[0], 13);
      else if (bounds.length) homeMap.fitBounds(bounds, { padding:[36, 36], maxZoom:13 });
      else homeMap.setView(MAP_DEFAULT_VIEW.center, MAP_DEFAULT_VIEW.zoom);
    }, 0);
  }

  function setLocationStatus(text, isError){
    var s = document.getElementById("locationStatus");
    s.textContent = text;
    s.classList.toggle("error", !!isError);
  }
  function placeLocationPin(latlng){
    if (!locationPin){
      locationPin = window.L.marker(latlng, {
        draggable:true,
        icon:window.L.divIcon({ className:"map-pin", html:"<span></span>", iconSize:[26, 26], iconAnchor:[13, 26] })
      }).addTo(locationMap);
    } else {
      locationPin.setLatLng(latlng);
    }
  }

  // A saved client's location (saved straight away).
  function clientLocationTarget(cid){
    var c = clients[cid];
    return {
      name:c.name, address:c.address, lat:c.lat, lng:c.lng,
      onSave:function(address, lat, lng){
        c.address = address; c.lat = lat; c.lng = lng; c.updatedAt = Date.now();
        saveStore(); renderClientsList(); render();
      },
      onClear:function(){
        delete c.lat; delete c.lng; delete c.address; c.updatedAt = Date.now();
        saveStore(); renderClientsList(); render();
      }
    };
  }

  // arg: a client id, or a target object (e.g. the client form before the client exists).
  function openLocationModal(arg){
    var target = typeof arg === "string" ? (clients[arg] ? clientLocationTarget(arg) : null) : arg;
    if (!target) return;
    if (!mapsAvailable()){ alert("O mapa não está disponível neste navegador."); return; }
    locationTarget = target;
    var c = target;
    document.getElementById("locationModalTitle").textContent = "Localização" + (c.name ? " — " + c.name : "");
    document.getElementById("locationAddress").value = c.address || "";
    setLocationStatus("Procura a morada ou clica no mapa para marcar o local. Podes arrastar o pino.", false);
    document.getElementById("locationModalOverlay").hidden = false;

    if (!locationMap){
      locationMap = window.L.map("locationMap").setView(MAP_DEFAULT_VIEW.center, MAP_DEFAULT_VIEW.zoom);
      addTiles(locationMap);
      locationMap.on("click", function(e){
        placeLocationPin(e.latlng);
        setLocationStatus("Local marcado. Arrasta o pino para afinar e carrega em Guardar.", false);
      });
    }
    if (locationPin){ locationMap.removeLayer(locationPin); locationPin = null; }
    setTimeout(function(){
      locationMap.invalidateSize();
      if (hasLocation(c)){
        placeLocationPin([c.lat, c.lng]);
        locationMap.setView([c.lat, c.lng], 15);
      } else {
        locationMap.setView(MAP_DEFAULT_VIEW.center, MAP_DEFAULT_VIEW.zoom);
      }
      document.getElementById("locationAddress").focus();
    }, 0);
  }
  function closeLocationModal(){
    document.getElementById("locationModalOverlay").hidden = true;
    locationTarget = null;
  }

  // Address search with OpenStreetMap Nominatim (only on request; one result).
  function searchLocation(){
    var q = document.getElementById("locationAddress").value.trim();
    if (!q){ document.getElementById("locationAddress").focus(); return; }
    var btn = document.getElementById("locationSearchBtn");
    btn.disabled = true;
    setLocationStatus("A procurar…", false);
    fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=pt&q=" + encodeURIComponent(q))
      .then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(results){
        if (!results.length){
          setLocationStatus("Não encontrei esta morada. Experimenta só a localidade, ou clica no mapa para marcar o local.", true);
          return;
        }
        var hit = results[0], latlng = [parseFloat(hit.lat), parseFloat(hit.lon)];
        placeLocationPin(latlng);
        locationMap.setView(latlng, 16);
        setLocationStatus("Encontrado: " + hit.display_name + ". Confirma o pino (podes arrastá-lo) e carrega em Guardar.", false);
      })
      .catch(function(){
        setLocationStatus("Não foi possível procurar agora (sem ligação?). Podes clicar no mapa para marcar o local.", true);
      })
      .then(function(){ btn.disabled = false; });
  }

  function saveLocation(){
    var t = locationTarget;
    if (!t) return closeLocationModal();
    if (!locationPin){ setLocationStatus("Marca o local no mapa (ou procura a morada) antes de guardar.", true); return; }
    var p = locationPin.getLatLng();
    var address = document.getElementById("locationAddress").value.trim();
    closeLocationModal();
    t.onSave(address, Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6);
  }
  function clearLocation(){
    var t = locationTarget;
    closeLocationModal();
    if (t) t.onClear();
  }

  // ---------- export / import (backup) ----------
  function exportData(){
    var payload = { clients:clients, tasks:tasks, meetings:meetings, projects:projects, expenses:expenses, exportedAt:new Date().toISOString() };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type:"application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "nuvanea-copia-" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
  }

  function importData(file){
    var reader = new FileReader();
    reader.onload = function(){
      var parsed;
      try { parsed = JSON.parse(reader.result); }
      catch(e){ alert("Este ficheiro não é uma cópia de segurança válida."); return; }
      function isMap(v){ return v == null || (typeof v === "object" && !Array.isArray(v)); }
      if (!parsed || typeof parsed !== "object" || !parsed.clients || !parsed.tasks ||
          !["clients","tasks","meetings","projects","expenses"].every(function(k){ return isMap(parsed[k]); })){
        alert("Este ficheiro não parece ser uma cópia de segurança deste quadro.");
        return;
      }
      var nClients = Object.keys(parsed.clients||{}).length;
      var nTasks = Object.keys(parsed.tasks||{}).length;
      var nMeetings = Object.keys(parsed.meetings||{}).length;
      var nProjects = Object.keys(parsed.projects||{}).length;
      var nExpenses = Object.keys(parsed.expenses||{}).length;
      var ok = window.confirm(
        "Importar " + nClients + " cliente(s), " + nTasks + " tarefa(s), " + nMeetings + " reunião(ões), " +
        nProjects + " projeto(s) e " + nExpenses + " despesa(s)?\n" +
        "Isto substitui todos os dados atuais deste navegador.\n" +
        "Nota: os documentos anexados aos projetos não fazem parte desta cópia e têm de ser voltados a anexar."
      );
      if (!ok) return;
      clients = parsed.clients || {};
      tasks = parsed.tasks || {};
      meetings = parsed.meetings || {};
      projects = parsed.projects || {};
      expenses = parsed.expenses || {};
      migrateMeetingActions();
      saveStore();
      render();
    };
    reader.readAsText(file);
  }

  // ---------- shared: accent-free matching and small list rows ----------
  function foldText(s){ return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  function hitRow(list, title, meta, open, cls){
    var b = el("button", "hit-row" + (cls ? " " + cls : ""));
    b.type = "button";
    var t = el("span", "hit-title"); t.textContent = title || "—"; b.appendChild(t);
    if (meta){ var m = el("span", "hit-meta"); m.textContent = meta; b.appendChild(m); }
    b.addEventListener("click", open);
    list.appendChild(b);
    return b;
  }
  function hideOverlay(id){ var o = document.getElementById(id); if (o) o.hidden = true; }

  // ---------- client sheet: everything about one client ----------
  // Shown under the client's details: open tasks, next meetings and visits, the latest
  // contacts, projects and this year's expenses, each one tap away.
  function renderClientHistory(cid){
    var box = document.getElementById("clientHistory");
    box.innerHTML = "";
    box.hidden = !cid;
    if (!cid) return;
    var today = todayStr(), year = today.slice(0, 4);
    box.appendChild(el("h3", "client-history-title", "Histórico do cliente"));
    var quick = el("div", "client-history-quick");
    [["+ Tarefa", function(){ closeClientModal(); openTaskModal(null, null, { clientId:cid }); }],
     ["+ Reunião", function(){ closeClientModal(); openMeetingModal(null, null, cid); }]].forEach(function(q){
      var b = el("button", "btn btn-ghost btn-sm", q[0]); b.type = "button"; b.addEventListener("click", q[1]); quick.appendChild(b);
    });
    box.appendChild(quick);
    var any = false;
    function section(title, ids, row){
      if (!ids.length) return;
      any = true;
      box.appendChild(el("h4", "client-history-sub", title + " · " + ids.length));
      var list = el("div", "hit-list");
      ids.forEach(function(id){ row(list, id); });
      box.appendChild(list);
    }
    function go(open){ return function(){ closeClientModal(); open(); }; }
    var open = Object.keys(tasks).filter(function(id){ return tasks[id].clientId === cid && tasks[id].status !== "done"; })
      .sort(function(a, b){ return String(tasks[a].due || "9999") < String(tasks[b].due || "9999") ? -1 : 1; });
    section("Em aberto", open, function(list, id){
      var t = tasks[id], late = validIso(t.due) && t.due < today;
      hitRow(list, t.title, validIso(t.due) ? (late ? "atrasada desde " : "prazo ") + formatDateShort(t.due) : "sem prazo",
        go(function(){ openTaskModal(id); }), late ? "is-late" : "");
    });
    var mine = Object.keys(meetings).filter(function(id){ return meetings[id].clientId === cid; });
    function isUpcoming(m){ return validIso(m.date) && m.date >= today && !(m.visit && m.visit.done); }
    var next = mine.filter(function(id){ return isUpcoming(meetings[id]); })
      .sort(function(a, b){ return (meetings[a].date + (meetings[a].time || "")) < (meetings[b].date + (meetings[b].time || "")) ? -1 : 1; });
    section("Próximas", next, function(list, id){
      var m = meetings[id];
      hitRow(list, m.title, (m.visit ? "Visita · " : "") + formatDateShort(m.date) + (validTime(m.time) ? " · " + m.time : ""), go(function(){ openMeetingModal(id); }));
    });
    var past = mine.filter(function(id){ return !isUpcoming(meetings[id]); })
      .sort(function(a, b){ return String(meetings[a].date) < String(meetings[b].date) ? 1 : -1; });
    var shown = past.slice(0, 6);
    section("Últimos contactos", shown, function(list, id){
      var m = meetings[id], first = String(m.summary || m.notes || "").split(/\r?\n/)[0];
      hitRow(list, m.title, formatDateShort(m.date) + (first ? " · " + first.slice(0, 80) : ""), go(function(){ openMeetingModal(id); }));
    });
    if (past.length > shown.length) box.appendChild(el("p", "hint", "E mais " + (past.length - shown.length) + " em Reuniões."));
    var projs = Object.keys(projects).filter(function(id){ return projects[id].clientId === cid; })
      .sort(function(a, b){ return (projects[a].status === "concluido") - (projects[b].status === "concluido"); });
    section("Projetos", projs, function(list, id){
      var p = projects[id];
      hitRow(list, p.name, PROJECT_STATUS_LABEL[p.status] || "Ativo", go(function(){ openProjectModal(id); }));
    });
    var spent = Object.keys(expenses).filter(function(id){ return expenses[id].clientId === cid && String(expenses[id].date || "").slice(0, 4) === year; });
    if (spent.length){
      any = true;
      var total = spent.reduce(function(s, id){ return s + (Number(expenses[id].amount) || 0); }, 0);
      box.appendChild(el("p", "client-history-expenses", spent.length + " despesa" + (spent.length > 1 ? "s" : "") + " em " + year + " · " + formatCurrency(total)));
    }
    if (!any) box.appendChild(el("p", "hint", "Ainda sem tarefas, reuniões, projetos ou despesas com este cliente."));
  }

  // ---------- search across everything ----------
  function searchSources(){
    var out = [];
    function add(group, id, title, date, meta, fields, open){ out.push({ group:group, id:id, title:title, date:date || "", meta:meta, text:foldText([title].concat(fields).join(" \n ")), fields:fields, open:open }); }
    Object.keys(clients).forEach(function(id){
      var c = clients[id];
      add("Clientes", id, c.name, "", [c.contact, c.address].filter(Boolean).join(" · "), [c.contact, c.phone, c.email, c.nif, c.sector, c.address, c.notes], function(){ openClientModal(id); });
    });
    Object.keys(tasks).forEach(function(id){
      var t = tasks[id];
      add("Tarefas", id, t.title, t.due, [clientName(t.clientId), t.status === "done" ? "concluída" : (validIso(t.due) ? "prazo " + formatDateShort(t.due) : "")].filter(Boolean).join(" · "),
        [t.notes].concat((t.points || []).map(function(p){ return p.text; })), function(){ openTaskModal(id); });
    });
    Object.keys(meetings).forEach(function(id){
      var m = meetings[id];
      add(m.visit ? "Visitas" : "Reuniões", id, m.title, m.date, [clientName(m.clientId), validIso(m.date) ? formatDateShort(m.date) : ""].filter(Boolean).join(" · "),
        [m.agenda, m.notes, m.summary].concat((m.actions || []).map(function(a){ return a.text; })), function(){ openMeetingModal(id); });
    });
    Object.keys(projects).forEach(function(id){
      var p = projects[id];
      add("Projetos", id, p.name, p.updatedAt ? new Date(p.updatedAt).toISOString().slice(0, 10) : "", [clientName(p.clientId), PROJECT_STATUS_LABEL[p.status] || ""].filter(Boolean).join(" · "),
        [p.description].concat((p.schedule || []).map(function(s){ return s && s.name; })), function(){ openProjectModal(id); });
    });
    Object.keys(expenses).forEach(function(id){
      var x = expenses[id];
      add("Despesas", id, x.description || x.supplier || "Despesa", x.date, [validIso(x.date) ? formatDateShort(x.date) : "", formatCurrency(Number(x.amount) || 0), clientName(x.clientId)].filter(Boolean).join(" · "),
        [x.supplier, x.description, x.docNumber, x.nif], function(){ openExpenseModal(id); });
    });
    return out;
  }
  var SEARCH_ORDER = ["Clientes", "Tarefas", "Reuniões", "Visitas", "Projetos", "Despesas"];
  function runSearch(){
    var q = document.getElementById("searchInput").value, box = document.getElementById("searchResults");
    box.innerHTML = "";
    var words = foldText(q).split(/\s+/).filter(function(w){ return w.length > 0; });
    if (!words.length || foldText(q).trim().length < 2){ box.appendChild(el("p", "hint", "Procura em clientes, tarefas, reuniões, visitas, projetos e despesas — títulos, notas, resumos, fornecedores…")); return; }
    var hits = searchSources().filter(function(s){ return words.every(function(w){ return s.text.indexOf(w) >= 0; }); });
    if (!hits.length){ box.appendChild(el("p", "hint", "Nada encontrado para «" + q.trim() + "».")); return; }
    SEARCH_ORDER.forEach(function(g){
      var group = hits.filter(function(h){ return h.group === g; }).sort(function(a, b){ return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
      if (!group.length) return;
      box.appendChild(el("h3", "search-group", g + " · " + group.length));
      var list = el("div", "hit-list");
      group.slice(0, 8).forEach(function(h){
        // Show where the word was found when it is not in the title.
        var snippet = "";
        if (foldText(h.title).indexOf(words[0]) < 0){
          var f = h.fields.filter(function(x){ return x && foldText(x).indexOf(words[0]) >= 0; })[0];
          if (f){ var flat = String(f).replace(/\s+/g, " "), at = foldText(flat).indexOf(words[0]); snippet = (at > 30 ? "…" : "") + flat.slice(Math.max(0, at - 30), at + 50) + (at + 50 < flat.length ? "…" : ""); }
        }
        hitRow(list, h.title, [h.meta, snippet].filter(Boolean).join(" — "), function(){ closeSearch(); h.open(); });
      });
      if (group.length > 8) list.appendChild(el("p", "hint", "E mais " + (group.length - 8) + ". Escreve mais palavras para afinar."));
      box.appendChild(list);
    });
  }
  function openSearch(){
    document.getElementById("searchModalOverlay").hidden = false;
    var input = document.getElementById("searchInput");
    input.select();
    runSearch();
    setTimeout(function(){ input.focus(); }, 0);
  }
  function closeSearch(){ hideOverlay("searchModalOverlay"); }

  // ---------- "+ Novo" on Início: choose what to create ----------
  function openCreateMenu(){ document.getElementById("createModalOverlay").hidden = false; }
  function createFromMenu(kind){
    hideOverlay("createModalOverlay");
    if (kind === "task") openTaskModal(null);
    else if (kind === "meeting") openMeetingModal(null);
    else if (kind === "expense") openExpenseModal(null);
    else if (kind === "client") openClientModal(null);
    else if (kind === "visit"){
      var sel = document.getElementById("visitsClientSelect");
      document.getElementById("visitsTitle").scrollIntoView({ block:"start", behavior:"smooth" });
      setTimeout(function(){ sel.focus(); }, 300);
    }
  }

  // ---------- repeating tasks ----------
  var REPEAT_LABEL = { w1:"todas as semanas", w2:"de 2 em 2 semanas", m1:"todos os meses" };
  function addRepeat(iso, rule){
    var p = iso.split("-").map(Number), d;
    if (rule === "m1"){
      d = new Date(p[0], p[1], 1); // first day of next month
      var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(p[2], last));
    } else {
      d = new Date(p[0], p[1] - 1, p[2] + (rule === "w2" ? 14 : 7));
    }
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  // When a repeating task is done, the next one is created once, due on the next date from today on.
  function spawnRepeat(id){
    var t = tasks[id];
    if (!t || !REPEAT_LABEL[t.repeat] || t.status !== "done" || t.repeatNextId) return;
    var today = todayStr(), due = addRepeat(validIso(t.due) ? t.due : today, t.repeat), guard = 0;
    while (due < today && guard++ < 500) due = addRepeat(due, t.repeat);
    var nid = genId(), now = Date.now();
    var copy = Object.assign({}, t, { status:"todo", due:due, createdAt:now, updatedAt:now,
      points:(t.points || []).map(function(p){ return { id:genId(), text:p.text, done:false }; }) });
    delete copy.repeatNextId; delete copy.meetingId;
    tasks[nid] = copy;
    tasks[id] = Object.assign({}, t, { repeatNextId:nid, updatedAt:now });
  }

  // ---------- add to the phone's calendar (.ics with a reminder) ----------
  function icsText(s){ return String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n"); }
  function icsStamp(d){ return d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") + "T" + String(d.getHours()).padStart(2, "0") + String(d.getMinutes()).padStart(2, "0") + "00"; }
  // o: { uid, title, date, time, description, location } → calendar file; a timed event warns
  // 15 minutes before, an all-day one at 9:00 the day before.
  function buildIcs(o){
    var p = o.date.split("-").map(Number), lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nuvanea//PT", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "BEGIN:VEVENT",
      "UID:" + o.uid + "@nuvanea", "DTSTAMP:" + icsStamp(new Date()), "SUMMARY:" + icsText(o.title)], trigger;
    if (o.time){
      var t = o.time.split(":").map(Number), start = new Date(p[0], p[1] - 1, p[2], t[0], t[1]), end = new Date(start.getTime() + 60 * 60000);
      lines.push("DTSTART:" + icsStamp(start), "DTEND:" + icsStamp(end));
      trigger = "-PT15M";
    } else {
      var next = new Date(p[0], p[1] - 1, p[2] + 1);
      lines.push("DTSTART;VALUE=DATE:" + o.date.replace(/-/g, ""), "DTEND;VALUE=DATE:" + icsStamp(next).slice(0, 8));
      trigger = "-PT15H";
    }
    if (o.description) lines.push("DESCRIPTION:" + icsText(o.description));
    if (o.location) lines.push("LOCATION:" + icsText(o.location));
    lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + icsText(o.title), "TRIGGER:" + trigger, "END:VALARM", "END:VEVENT", "END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
  }
  function downloadIcs(o){
    var blob = new Blob([buildIcs(o)], { type:"text/calendar;charset=utf-8" });
    var url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url;
    a.download = foldText(o.title).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) + ".ics";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
  }
  function meetingToCalendar(){
    var title = document.getElementById("meetingTitle").value.trim(), date = document.getElementById("meetingDate").value;
    if (!title || !validIso(date)){ alert("Escreve o título e a data da reunião primeiro."); return; }
    var c = clients[document.getElementById("meetingClient").value];
    downloadIcs({ uid:(editingMeetingId || genId()), title:title + (c ? " · " + c.name : ""), date:date,
      time:validTime(document.getElementById("meetingTime").value) ? document.getElementById("meetingTime").value : "",
      description:document.getElementById("meetingAgenda").value.trim(), location:c && c.address ? c.address : "" });
  }
  function taskToCalendar(){
    var title = document.getElementById("taskTitle").value.trim(), due = document.getElementById("taskDue").value;
    if (!title || !validIso(due)){ alert("Escreve o título e o prazo da tarefa primeiro."); return; }
    var c = clients[document.getElementById("taskClient").value];
    downloadIcs({ uid:(editingTaskId || genId()), title:"Prazo: " + title + (c ? " · " + c.name : ""), date:due, time:"",
      description:document.getElementById("taskNotes").value.trim() });
  }

  // ---------- meetings list: next first, then history, by kind ----------
  var meetingsKind = "all";
  function meetingKindOf(m){ return m.visit ? "visit" : (m.trial ? "trial" : "meeting"); }

  // ---------- km report (relatório de km) ----------
  // For the month shown in Despesas: each day with visits done, the clients in visit order and
  // the road km of that day — from the starting point, through the visits and back, when a
  // starting point is set; otherwise only between visits. The starting point is kept on this
  // device only. Road km come from OSRM like the visit plan; without it the km are straight-line
  // and marked "≈". Visits of clients without a location are listed but add no km.
  function kmStartKey(){ return STORAGE_KEY + ":kmstart"; }
  function kmStart(){
    try {
      var s = JSON.parse(localStorage.getItem(kmStartKey()) || "null");
      return s && isFinite(s.lat) && isFinite(s.lng) ? s : null;
    } catch(e){ return null; }
  }
  function kmDays(month){
    var days = {};
    Object.keys(meetings).forEach(function(id){
      var m = meetings[id];
      if (!m.visit || !m.visit.done || !validIso(m.date) || m.date.slice(0, 7) !== month) return;
      (days[m.date] = days[m.date] || []).push(id);
    });
    return Object.keys(days).sort().map(function(d){
      return { date:d, ids:days[d].sort(function(a, b){ return (meetings[a].visit.order || 0) - (meetings[b].visit.order || 0); }) };
    });
  }
  var kmRows = [], kmToken = 0;
  function kmFmt(r){ return r.km == null ? "a calcular…" : (r.approx ? "≈ " : "") + r.km.toFixed(1).replace(".", ","); }
  function drawKmTable(){
    var table = document.getElementById("kmTable");
    table.innerHTML = "";
    if (!kmRows.length){
      table.innerHTML = "<tbody><tr><td class=\"km-empty\">Sem visitas marcadas como feitas neste mês.</td></tr></tbody>";
      return;
    }
    var html = "<thead><tr><th>Data</th><th>Visitas</th><th class=\"num\">km</th></tr></thead><tbody>";
    var total = 0, approx = false, pending = false;
    kmRows.forEach(function(r){
      if (r.km == null) pending = true; else { total += r.km; approx = approx || r.approx; }
      html += "<tr><td class=\"mono\">" + escapeHtml(formatDateShort(r.date)) + "</td><td>" + escapeHtml(r.names.join(" → ")) +
        (r.missing ? " <span class=\"hint-inline\">(" + r.missing + " sem localização)</span>" : "") + "</td><td class=\"num mono\">" + escapeHtml(kmFmt(r)) + "</td></tr>";
    });
    html += "</tbody><tfoot><tr><th>Total</th><th>" + kmRows.length + " dia" + (kmRows.length > 1 ? "s" : "") + "</th><th class=\"num mono\">" +
      (pending ? "…" : (approx ? "≈ " : "") + total.toFixed(1).replace(".", ",")) + "</th></tr></tfoot>";
    table.innerHTML = html;
  }
  function renderKmReport(){
    var token = ++kmToken, start = kmStart();
    document.getElementById("kmIntro").textContent = "Visitas marcadas como feitas em " + document.getElementById("monthLabel").textContent + ", pela ordem do plano.";
    document.getElementById("kmStartText").textContent = start
      ? "Partida e regresso: " + (start.address || start.lat.toFixed(4) + ", " + start.lng.toFixed(4))
      : "Sem ponto de partida: contam só os km entre visitas.";
    document.getElementById("kmStartBtn").textContent = start ? "Alterar partida" : "Definir partida";
    kmRows = kmDays(currentMonth).map(function(d){
      var pts = d.ids.map(visitPoint).filter(Boolean);
      return {
        date:d.date, names:d.ids.map(function(id){ var c = visitClient(id); return c ? c.name : meetings[id].title; }),
        missing:d.ids.length - pts.length, km:null, approx:false,
        pts:start && pts.length ? [start].concat(pts, [start]) : pts
      };
    });
    document.getElementById("kmCsvBtn").disabled = true;
    drawKmTable();
    var chain = Promise.resolve();
    kmRows.forEach(function(r){
      chain = chain.then(function(){
        if (token !== kmToken) return;
        if (r.pts.length < 2){ r.km = 0; drawKmTable(); return; }
        return roadRoute(r.pts).then(function(x){ r.km = x.km; }, function(){ r.km = pathKm(r.pts); r.approx = true; })
          .then(function(){ if (token === kmToken) drawKmTable(); });
      });
    });
    chain.then(function(){ if (token === kmToken) document.getElementById("kmCsvBtn").disabled = !kmRows.length; });
  }
  function openKmReport(){
    document.getElementById("kmStatus").textContent = "";
    document.getElementById("kmModalOverlay").hidden = false;
    renderKmReport();
  }
  function closeKmReport(){ document.getElementById("kmModalOverlay").hidden = true; kmToken++; }
  function setKmStart(){
    var s = kmStart() || {};
    openLocationModal({
      name:"ponto de partida", address:s.address || "", lat:s.lat, lng:s.lng,
      onSave:function(address, lat, lng){
        try { localStorage.setItem(kmStartKey(), JSON.stringify({ address:address, lat:lat, lng:lng })); } catch(e){}
        renderKmReport();
      },
      onClear:function(){
        try { localStorage.removeItem(kmStartKey()); } catch(e){}
        renderKmReport();
      }
    });
  }
  function exportKmCSV(){
    function f(v){ var s = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
    var start = kmStart(), total = 0;
    var lines = ["Data;Visitas;Km;Notas"];
    kmRows.forEach(function(r){
      total += r.km || 0;
      var notes = [r.approx ? "em linha reta" : "", r.missing ? r.missing + " sem localização" : ""].filter(Boolean).join(", ");
      lines.push([f(r.date), f(r.names.join(" > ")), f((r.km || 0).toFixed(1).replace(".", ",")), f(notes)].join(";"));
    });
    lines.push([f("Total"), f(kmRows.length + " dias"), f(total.toFixed(1).replace(".", ",")), f(start ? "inclui partida e regresso" : "só entre visitas")].join(";"));
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type:"text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = "km-" + currentMonth + ".csv";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
    document.getElementById("kmStatus").textContent = "Descarregado.";
  }

  // ---------- view switching ----------
  function switchView(view){
    // Leaving the "Compras e vendas" page through the tabs: ask before losing typed values.
    if (currentView === "salesEdit" && view !== "salesEdit" && salesEditDirty() &&
        !window.confirm("Há valores por gravar. Sair sem gravar?")) return;
    currentView = view;
    var tab = view === "salesEdit" ? "home" : view; // the page belongs to Início
    Array.prototype.forEach.call(document.querySelectorAll("#viewTabs button"), function(btn){
      btn.classList.toggle("active", btn.dataset.view === tab);
      if (btn.dataset.view === tab) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    var labels = { tasks:"+ Nova tarefa", meetings:"+ Nova reunião", projects:"+ Novo projeto", expenses:"+ Nova despesa", clients:"+ Novo cliente" };
    document.getElementById("newItemBtn").textContent = labels[view] || "+ Novo";
    document.getElementById("newItemBtn").title = labels[view] || "+ Novo";
    render();
    if (view === "home") loadFolderData(); // pick up changes made to the Excel files
  }

  // ---------- wiring ----------
  function wireStaticUI(){
    Array.prototype.forEach.call(document.querySelectorAll("#viewTabs button"), function(btn){
      btn.addEventListener("click", function(){ switchView(btn.dataset.view); });
    });

    document.getElementById("newItemBtn").addEventListener("click", function(){
      if (currentView === "home"){ openCreateMenu(); return; }
      if (currentView === "clients"){ openClientModal(null); return; }
      if (currentView === "tasks") openTaskModal(null);
      else if (currentView === "meetings") openMeetingModal(null);
      else if (currentView === "projects") openProjectModal(null);
      else openExpenseModal(null);
    });
    // Sidebar: collapse to icons only; the choice is remembered on this device.
    var collapsed = false;
    try {
      var savedSidebar = localStorage.getItem("qt_sidebar_collapsed");
      collapsed = savedSidebar === null ? window.innerWidth < 1000 : savedSidebar === "1";
    } catch(e){}
    function applySidebar(){
      document.body.classList.toggle("sidebar-collapsed", collapsed);
      var t = document.getElementById("sidebarToggle");
      var label = collapsed ? "Mostrar a barra lateral" : "Esconder a barra lateral";
      t.title = label; t.setAttribute("aria-label", label);
      t.setAttribute("aria-expanded", collapsed ? "false" : "true");
      // The map needs to re-measure once the content area has changed width.
      setTimeout(function(){ if (homeMap) homeMap.invalidateSize(); }, 250);
    }
    applySidebar();
    document.getElementById("sidebarToggle").addEventListener("click", function(){
      collapsed = !collapsed;
      try { localStorage.setItem("qt_sidebar_collapsed", collapsed ? "1" : "0"); } catch(e){}
      applySidebar();
    });
    Array.prototype.forEach.call(document.querySelectorAll("#viewTabs button"), function(btn){
      btn.title = btn.textContent.trim(); // shown when the sidebar is collapsed
    });
    document.getElementById("newItemBtn").title = document.getElementById("newItemBtn").textContent;

    document.getElementById("taskQuickAddBtn").addEventListener("click", openNewTaskFromList);
    document.getElementById("searchBtn").addEventListener("click", openSearch);
    document.getElementById("searchInput").addEventListener("input", runSearch);
    document.getElementById("searchCloseBtn").addEventListener("click", closeSearch);
    document.getElementById("searchModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeSearch(); });
    document.getElementById("createModalOverlay").addEventListener("click", function(e){
      if (e.target === this) { hideOverlay("createModalOverlay"); return; }
      var opt = e.target.closest("[data-create]");
      if (opt) createFromMenu(opt.dataset.create);
    });
    document.getElementById("createCancelBtn").addEventListener("click", function(){ hideOverlay("createModalOverlay"); });
    document.getElementById("meetingsKindSeg").addEventListener("click", function(e){
      var b = e.target.closest("button");
      if (!b) return;
      meetingsKind = b.dataset.val; renderMeetingsList();
    });
    document.getElementById("meetingIcsBtn").addEventListener("click", meetingToCalendar);
    document.getElementById("taskIcsBtn").addEventListener("click", taskToCalendar);
    // Ctrl+K (or / outside a text field) opens the search.
    document.addEventListener("keydown", function(e){
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)){
        if (document.querySelector(".app").hidden) return;
        e.preventDefault(); openSearch();
      }
    });
    document.getElementById("addStepBtn").addEventListener("click", addStepFromForm);
    document.getElementById("stepWeeks").addEventListener("input", stepWeeksChanged);
    document.getElementById("stepDue").addEventListener("change", stepDueChanged);
    document.getElementById("stepStart").addEventListener("change", stepStartChanged);
    ["stepName","stepStart","stepWeeks","stepDue"].forEach(function(id){
      document.getElementById(id).addEventListener("keydown", function(e){
        if (e.key === "Enter"){ e.preventDefault(); addStepFromForm(); }
      });
      document.getElementById(id).addEventListener("input", hideStepError);
    });
    document.getElementById("locationSearchBtn").addEventListener("click", searchLocation);
    document.getElementById("locationAddress").addEventListener("keydown", function(e){
      if (e.key === "Enter"){ e.preventDefault(); searchLocation(); }
    });
    document.getElementById("locationSaveBtn").addEventListener("click", saveLocation);
    document.getElementById("locationCancelBtn").addEventListener("click", closeLocationModal);
    document.getElementById("locationClearBtn").addEventListener("click", clearLocation);
    document.getElementById("locationModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeLocationModal(); });
    var titleInput = document.getElementById("taskTitle");
    titleInput.addEventListener("input", renderQuickPreview);
    titleInput.addEventListener("blur", applyTitleShortcuts);
    titleInput.addEventListener("keydown", function(e){
      // Enter in the title of a new task: apply the shortcuts and move on to the client.
      if (e.key === "Enter" && !editingTaskId){
        e.preventDefault();
        applyTitleShortcuts();
        document.getElementById(document.getElementById("taskClient").value ? "newPointInput" : "taskClient").focus();
      }
    });
    Array.prototype.forEach.call(document.querySelectorAll("#taskGroupingSeg button"), function(b){
      b.addEventListener("click", function(){
        taskGrouping = b.dataset.val;
        saveTaskViewPrefs();
        renderBoard();
      });
    });
    document.getElementById("taskShowDone").addEventListener("change", function(){
      showDoneByClient = this.checked;
      saveTaskViewPrefs();
      renderBoard();
    });

    document.getElementById("taskClient").addEventListener("change", onTaskClientChange);
    document.getElementById("taskProject").addEventListener("change", onTaskProjectChange);
    document.getElementById("meetingClient").addEventListener("change", function(){
      populateProjectSelect("meetingProject", "meetingClient", document.getElementById("meetingProject").value);
    });
    document.getElementById("meetingProject").addEventListener("change", function(){
      var pr = projects[this.value], clientSel = document.getElementById("meetingClient");
      if (pr && pr.clientId && clients[pr.clientId] && !clientSel.value){
        clientSel.value = pr.clientId;
        populateProjectSelect("meetingProject", "meetingClient", this.value);
      }
    });
    document.getElementById("taskNewClientAddBtn").addEventListener("click", createClientFromTaskModal);
    document.getElementById("taskNewClientName").addEventListener("keydown", function(e){
      if (e.key === "Enter"){ e.preventDefault(); createClientFromTaskModal(); }
    });
    document.getElementById("addPointBtn").addEventListener("click", function(){
      addPointDraft();
      document.getElementById("newPointInput").focus();
    });
    document.getElementById("newPointInput").addEventListener("keydown", function(e){
      if (e.key === "Enter"){ e.preventDefault(); addPointDraft(); }
    });
    document.getElementById("homePrevMonthBtn").addEventListener("click", function(){ shiftHomeMonth(-1); });
    document.getElementById("homeSaleEditBtn").addEventListener("click", function(){ openSalesEdit(); });
    document.getElementById("homePurchaseAddBtn").addEventListener("click", function(){ openSalesEdit(); });
    document.getElementById("salesEditBackBtn").addEventListener("click", function(){ leaveSalesEdit(function(){ switchView("home"); }); });
    document.getElementById("salesEditCancelBtn").addEventListener("click", function(){ leaveSalesEdit(function(){ switchView("home"); }); });
    document.getElementById("salesEditSaveBtn").addEventListener("click", saveSalesEdit);
    document.getElementById("salesEditAddBrandBtn").addEventListener("click", addSalesEditBrand);
    document.getElementById("salesEditNewBrand").addEventListener("keydown", function(e){
      if (e.key === "Enter"){ e.preventDefault(); addSalesEditBrand(); }
    });
    ["salesEditPrevBtn", "salesEditNextBtn"].forEach(function(id, i){
      document.getElementById(id).addEventListener("click", function(){
        leaveSalesEdit(function(){
          var p = salesEditMonth.split("-");
          var d = new Date(+p[0], +p[1] - 1 + (i ? 1 : -1), 1);
          salesEditMonth = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
          homeMonth = salesEditMonth; // back on Início, the same month is shown
          renderSalesEdit();
        });
      });
    });
    document.getElementById("agendaPrevBtn").addEventListener("click", function(){ agendaStart = shiftIso(agendaStart || todayStr(), -7); renderAgenda(); });
    document.getElementById("agendaNextBtn").addEventListener("click", function(){ agendaStart = shiftIso(agendaStart || todayStr(), 7); renderAgenda(); });
    document.getElementById("agendaRangeLabel").addEventListener("click", function(){ agendaStart = null; renderAgenda(); });
    document.getElementById("visitsPrevDayBtn").addEventListener("click", function(){ visitsDay = shiftIso(visitsDay || todayStr(), -1); setVisitsStatus(""); renderVisits(); });
    document.getElementById("visitsNextDayBtn").addEventListener("click", function(){ visitsDay = shiftIso(visitsDay || todayStr(), 1); setVisitsStatus(""); renderVisits(); });
    document.getElementById("visitsDayLabel").addEventListener("click", function(){ visitsDay = todayStr(); setVisitsStatus(""); renderVisits(); });
    document.getElementById("visitsAddBtn").addEventListener("click", function(){
      var sel = document.getElementById("visitsClientSelect");
      if (!sel.value){ setVisitsStatus("Escolhe primeiro o cliente.", true); sel.focus(); return; }
      addVisit(sel.value);
    });
    document.getElementById("visitsOptimizeBtn").addEventListener("click", optimizeVisits);
    document.getElementById("visitsRouteBtn").addEventListener("click", openVisitsRoute);
    document.getElementById("visitsWazeBtn").addEventListener("click", openNextInWaze);
    document.getElementById("visitsArrivalBtn").addEventListener("click", enableArrival);
    document.getElementById("briefCloseBtn").addEventListener("click", closeBrief);
    document.getElementById("briefNotesBtn").addEventListener("click", function(){
      var id = briefVisitId;
      closeBrief();
      if (id && meetings[id]) openMeetingModal(id);
    });
    document.getElementById("briefModalOverlay").addEventListener("click", function(e){ if (e.target === e.currentTarget) closeBrief(); });
    document.addEventListener("visibilitychange", function(){
      if (document.hidden){ stopArrivalWatch(); return; }
      syncArrivalWatch();
    });
    document.getElementById("homeNextMonthBtn").addEventListener("click", function(){ shiftHomeMonth(1); });
    document.getElementById("addMeetingBottomBtn").addEventListener("click", function(){ openMeetingModal(null); });
    wireTrialModal();
    document.getElementById("addProjectBottomBtn").addEventListener("click", function(){ openProjectModal(null); });
    document.getElementById("addExpenseBottomBtn").addEventListener("click", function(){ openExpenseModal(null); });
    document.getElementById("exportExpensesBtn").addEventListener("click", exportExpensesCSV);
    document.getElementById("kmReportBtn").addEventListener("click", openKmReport);
    document.getElementById("kmStartBtn").addEventListener("click", setKmStart);
    document.getElementById("kmCsvBtn").addEventListener("click", exportKmCSV);
    document.getElementById("kmCloseBtn").addEventListener("click", closeKmReport);
    document.getElementById("kmModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeKmReport(); });
    document.getElementById("prevMonthBtn").addEventListener("click", function(){ shiftMonth(-1); });
    document.getElementById("nextMonthBtn").addEventListener("click", function(){ shiftMonth(1); });
    document.getElementById("closeDayExpensesBtn").addEventListener("click", closeDayExpensesModal);
    document.getElementById("addDayExpenseBtn").addEventListener("click", function(){
      var d = dayModalDate;
      closeDayExpensesModal();
      openExpenseModal(null, d);
    });
    document.getElementById("dayExpensesModalOverlay").addEventListener("click", function(e){
      if (e.target === this) closeDayExpensesModal();
    });

    document.getElementById("cancelTaskBtn").addEventListener("click", closeTaskModal);
    document.getElementById("saveTaskBtn").addEventListener("click", saveTaskFromModal);
    document.getElementById("deleteTaskBtn").addEventListener("click", function(){
      var btn = document.getElementById("deleteTaskBtn");
      if (btn.dataset.confirming === "1"){ deleteEditingTask(); }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    document.getElementById("taskModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeTaskModal(); });

    document.getElementById("cancelMeetingBtn").addEventListener("click", closeMeetingModal);
    document.getElementById("saveMeetingBtn").addEventListener("click", saveMeetingFromModal);
    document.getElementById("deleteMeetingBtn").addEventListener("click", function(){
      var btn = document.getElementById("deleteMeetingBtn");
      if (btn.dataset.confirming === "1"){ deleteEditingMeeting(); }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    document.getElementById("meetingModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeMeetingModal(); });
    document.getElementById("addActionBtn").addEventListener("click", function(){
      var input = document.getElementById("newActionInput");
      addActionDraft(input.value); input.value = ""; input.focus();
    });
    document.getElementById("newActionInput").addEventListener("keydown", function(e){
      if (e.key === "Enter" && this.value.trim()){ addActionDraft(this.value); this.value = ""; }
    });

    document.getElementById("cancelProjectBtn").addEventListener("click", closeProjectModal);
    document.getElementById("saveProjectBtn").addEventListener("click", saveProjectFromModal);
    document.getElementById("deleteProjectBtn").addEventListener("click", function(){
      var btn = document.getElementById("deleteProjectBtn");
      if (btn.dataset.confirming === "1"){ deleteEditingProject(); }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    document.getElementById("projectModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeProjectModal(); });
    document.getElementById("addDocumentBtn").addEventListener("click", function(){ document.getElementById("documentFileInput").click(); });
    document.getElementById("documentFileInput").addEventListener("change", function(e){
      addDocumentsFromFiles(e.target.files);
      e.target.value = "";
    });

    document.getElementById("cancelExpenseBtn").addEventListener("click", closeExpenseModal);
    document.getElementById("saveExpenseBtn").addEventListener("click", saveExpenseFromModal);
    document.getElementById("scanReceiptBtn").addEventListener("click", function(){ document.getElementById("receiptFileInput").click(); });
    document.getElementById("receiptFileInput").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if (file) scanReceipt(file);
      e.target.value = "";
    });
    document.getElementById("deleteExpenseBtn").addEventListener("click", function(){
      var btn = document.getElementById("deleteExpenseBtn");
      if (btn.dataset.confirming === "1"){ deleteEditingExpense(); }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    document.getElementById("expenseModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeExpenseModal(); });

    ["prioritySeg","statusSeg","projectStatusSeg","expenseCategorySeg","expensePaymentSeg","mealWithSeg","clientTypeSeg"].forEach(function(segId){
      document.getElementById(segId).addEventListener("click", function(e){
        var btn = e.target.closest("button");
        if (!btn) return;
        setSegValue(segId, btn.dataset.val);
        if (segId === "expenseCategorySeg" || segId === "expensePaymentSeg" || segId === "mealWithSeg"){
          updateFuelFields();
          updateMealFields();
        }
      });
    });
    document.getElementById("excelSyncRetryBtn").addEventListener("click", function(){
      if (window.QuadroDrive && !window.QuadroDrive.connected()) window.QuadroDrive.connect();
      else runExcelSync(true);
    });
    document.getElementById("driveConnectBtn").addEventListener("click", function(){ window.QuadroDrive.connect(); });
    document.getElementById("driveManageBtn").addEventListener("click", function(){ window.QuadroDrive.connect(); });
    // Drive linked, folder chosen or changed: read the files again and write pending Excel.
    window.addEventListener("quadrodrive:change", function(){
      updateDriveBanner();
      if (!window.QuadroDrive.connected()) return;
      // Missing folders/models are created first, so the Excel files are found right away.
      ensureDriveStructure().then(function(created){
        if (created.length) alert("Preparei a tua pasta do Google Drive. Criei:\n• " + created.join("\n• "));
        loadFolderData();
        scheduleExcelSync();
      });
    });
    document.getElementById("expenseAmount").addEventListener("input", function(){
      document.getElementById("expenseAmountError").hidden = true;
    });
    document.getElementById("expenseClient").addEventListener("change", function(){
      document.getElementById("expenseClientError").hidden = true;
    });
    document.getElementById("mealSupplier").addEventListener("input", function(){
      document.getElementById("mealSupplierError").hidden = true;
    });

    document.getElementById("addClientBtn").addEventListener("click", function(){ openClientModal(null); });
    document.getElementById("clientsSearch").addEventListener("input", function(){
      clientsSearchText = this.value;
      renderClientsList();
    });
    Array.prototype.forEach.call(document.querySelectorAll("#clientsTypeFilter button"), function(b){
      b.addEventListener("click", function(){
        clientsTypeFilter = b.dataset.val;
        Array.prototype.forEach.call(document.querySelectorAll("#clientsTypeFilter button"), function(x){ x.classList.toggle("active", x === b); });
        renderClientsList();
      });
    });
    document.getElementById("saveClientBtn").addEventListener("click", saveClientFromModal);
    document.getElementById("cancelClientBtn").addEventListener("click", closeClientModal);
    document.getElementById("clientLocationBtn").addEventListener("click", openClientFormLocation);
    document.getElementById("clientModalOverlay").addEventListener("click", function(e){ if (e.target === this) closeClientModal(); });
    document.getElementById("deleteClientBtn").addEventListener("click", function(){
      var btn = document.getElementById("deleteClientBtn");
      if (btn.dataset.confirming === "1"){ deleteClientFromModal(); }
      else { btn.dataset.confirming = "1"; btn.textContent = "Confirmar eliminação?"; btn.classList.add("confirming"); }
    });
    ["clientName","clientNif","clientEmail"].forEach(function(id){
      document.getElementById(id).addEventListener("input", function(){ document.getElementById(id + "Error").hidden = true; });
    });

    document.getElementById("exportBtn").addEventListener("click", exportData);
    document.getElementById("importBtn").addEventListener("click", function(){ document.getElementById("importFileInput").click(); });
    document.getElementById("importFileInput").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if (file) importData(file);
      e.target.value = "";
    });

    var dismissedWarn = false;
    try { dismissedWarn = localStorage.getItem("qt_storage_warning_dismissed"); } catch(e){}
    if (!dismissedWarn) document.getElementById("storageWarning").hidden = false;
    document.getElementById("dismissWarning").addEventListener("click", function(){
      document.getElementById("storageWarning").hidden = true;
      try { localStorage.setItem("qt_storage_warning_dismissed", "1"); } catch(e){}
    });

    try {
      var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
      var isStandalone = window.navigator.standalone === true;
      var installDismissed = false;
      try { installDismissed = localStorage.getItem("qt_install_banner_dismissed"); } catch(e){}
      var installBanner = document.getElementById("installAppBanner");
      if (isIOS && !isStandalone && !installDismissed && installBanner){
        installBanner.hidden = false;
      }
      var dismissInstallBtn = document.getElementById("dismissInstallBanner");
      if (dismissInstallBtn){
        dismissInstallBtn.addEventListener("click", function(){
          installBanner.hidden = true;
          try { localStorage.setItem("qt_install_banner_dismissed", "1"); } catch(e){}
        });
      }
    } catch(e){ /* deteção de iOS falhou, não é crítico */ }

    document.addEventListener("keydown", function(e){
      if (e.key === "Escape"){
        if (!document.getElementById("taskModalOverlay").hidden) closeTaskModal();
        if (!document.getElementById("meetingModalOverlay").hidden) closeMeetingModal();
        if (!document.getElementById("trialModalOverlay").hidden) closeTrialModal();
        if (!document.getElementById("projectModalOverlay").hidden) closeProjectModal();
        if (!document.getElementById("expenseModalOverlay").hidden) closeExpenseModal();
        if (!document.getElementById("dayExpensesModalOverlay").hidden) closeDayExpensesModal();
        if (!document.getElementById("locationModalOverlay").hidden){ closeLocationModal(); return; }
        if (!document.getElementById("kmModalOverlay").hidden) closeKmReport();
        if (!document.getElementById("clientModalOverlay").hidden) closeClientModal();
        if (!document.getElementById("briefModalOverlay").hidden) closeBrief();
        hideOverlay("searchModalOverlay");
        hideOverlay("createModalOverlay");
      }
    });
  }

  // Still mixed after the automatic reload (no network): say so instead of a cryptic error.
  function showUpdateIncomplete(){
    var banner = document.getElementById("fatalErrorBanner");
    if (!banner) return;
    banner.hidden = false;
    var span = banner.querySelector("span");
    if (span) span.textContent = "A aplicação está a meio de uma atualização. Quando tiveres boa ligação à internet, recarrega a página (ou fecha e volta a abrir a app).";
    var btn = document.getElementById("dismissFatalError");
    if (btn && !btn._wired){ btn._wired = true; btn.addEventListener("click", function(){ banner.hidden = true; }); }
  }

  function showFatalError(where, err){
    // With mismatched files, errors are expected: the useful message is the update one.
    if (VERSION_MISMATCH){ showUpdateIncomplete(); return; }
    try {
      var banner = document.getElementById("fatalErrorBanner");
      if (!banner) return;
      banner.hidden = false;
      var span = banner.querySelector("span");
      if (span) span.textContent = "Erro em " + where + ": " + (err && err.message ? err.message : err) + ". Tenta abrir o ficheiro pelo Safari (Partilhar > Abrir no Safari) em vez de o pré-visualizar.";
      var btn = document.getElementById("dismissFatalError");
      if (btn && !btn._wired){ btn._wired = true; btn.addEventListener("click", function(){ banner.hidden = true; }); }
    } catch(e2){ /* nada mais a fazer */ }
  }

  function main(){
    if (VERSION_MISMATCH) showUpdateIncomplete();
    if (testDataMode) showTestDataBanner();
    try { loadStore(); if (migrateMeetingActions()) saveStore(); }
    catch(e){ console.error("loadStore falhou", e); showFatalError("carregar dados", e); }
    forgetStoredSalesCopy();

    try { wireStaticUI(); }
    catch(e){ console.error("wireStaticUI falhou", e); showFatalError("ligar botões", e); }

    try { render(); }
    catch(e){ console.error("render falhou", e); showFatalError("mostrar conteúdo", e); }

    try { loadFolderData(); }
    catch(e){ console.error("loadFolderData falhou", e); }
    scheduleExcelSync();

    registerServiceWorker();
  }

  // Offline support when served over http(s); skipped for file:// opens.
  function registerServiceWorker(){
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
    navigator.serviceWorker.register("sw.js").catch(function(err){
      console.error("service worker registration failed", err);
    });
  }

  // Started by auth.js once the user is signed in (or immediately in local-only mode).
  var started = false;
  // opts.userId: signed-in user's id (null/undefined = local-only mode, legacy key).
  window.QuadroApp = {
    getSyncData: function(){
      return JSON.parse(JSON.stringify({ clients:clients, tasks:tasks, meetings:meetings, projects:projects, expenses:expenses }));
    },
    applySyncData: function(data, baseline){
      if (!data || typeof data !== "object") return;
      var latest = this.getSyncData();
      var concurrentChanges = false;
      applyingSyncedData = true;
      clients = data.clients || {};
      tasks = data.tasks || {};
      meetings = data.meetings || {};
      projects = data.projects || {};
      expenses = data.expenses || {};
      if (baseline){
        var target = { clients:clients, tasks:tasks, meetings:meetings, projects:projects, expenses:expenses };
        ["clients","tasks","meetings","projects","expenses"].forEach(function(collection){
          var ids = {};
          Object.keys(baseline[collection] || {}).forEach(function(id){ ids[id] = true; });
          Object.keys(latest[collection] || {}).forEach(function(id){ ids[id] = true; });
          Object.keys(ids).forEach(function(id){
            var before = baseline[collection] && baseline[collection][id];
            var after = latest[collection] && latest[collection][id];
            if (JSON.stringify(before) === JSON.stringify(after)) return;
            concurrentChanges = true;
            if (after) target[collection][id] = after;
            else delete target[collection][id];
          });
        });
      }
      // Actions an older version kept in a meeting become tasks; that change is synced back.
      var migrated = migrateMeetingActions();
      saveStore();
      applyingSyncedData = false;
      if (migrated){ saveStore(); concurrentChanges = true; }
      render();
      return concurrentChanges;
    },
    start: function(opts){
      if (started) return;
      started = true;
      currentUserId = (opts && opts.userId) || null;
      if (opts && opts.testData){
        // Own store, no user: saveStore never syncs and the Drive stays off.
        testDataMode = true;
        currentUserId = null;
        STORAGE_KEY = TEST_DATA_KEY;
        var have = null;
        try { have = localStorage.getItem(TEST_DATA_KEY); } catch(e){}
        if (have){ main(); return; }
        loadTestData().then(main, function(e){ main(); showFatalError("carregar os dados de teste", e); });
        return;
      }
      if (currentUserId) STORAGE_KEY = LEGACY_STORAGE_KEY + ":" + currentUserId;
      main();
    }
  };
})();
