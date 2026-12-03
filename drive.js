// Google Drive access: each user connects their OWN Google Drive and picks a folder in it,
// which holds their Excel files (Compras, Vendas, Despesas). The browser never talks to Google
// for files and never holds a Google token: every request goes to the "drive" Supabase Edge
// Function (supabase/functions/drive), signed with this user's Supabase session. The function
// keeps the user's Google token (encrypted) and only ever touches that user's folder.
(function(){
  "use strict";

  var cfg = window.APP_CONFIG || {};
  var FOLDER_MIME = "application/vnd.google-apps.folder";
  var SHEET_MIME = "application/vnd.google-apps.spreadsheet";
  var ROOT = "root"; // the function maps this to the user's chosen folder
  var folderCache = {};
  // { linked, googleEmail, folderId, folderName } from the server; null = not known yet.
  var status = null;
  var statusLoad = null;

  // Clean up what the old in-browser Google sign-in left on this device.
  try {
    ["qt_drive_token", "qt_drive_state", "qt_drive_return"].forEach(function(k){ localStorage.removeItem(k); });
  } catch(e){}

  // Secret that binds a Drive connection to the browser that started it (see "Binding" in
  // supabase/functions/drive/index.ts). Only its SHA-256 goes to the server when connecting.
  var BIND_KEY = "qt_drive_bind";

  // Result of the Google consent page: the function sends the browser back with ?drive=…, and on
  // success a sealed pending link in the fragment (#drive_link=…) for this browser to confirm.
  var returned = null, pendingLink = null;
  (function(){
    var m = /[?&]drive=(confirm|connected|cancelled|noscope|error)\b/.exec(location.search);
    if (!m) return;
    returned = m[1];
    var h = /[#&]drive_link=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (h) pendingLink = h[1];
    var params = new URLSearchParams(location.search);
    params.delete("drive");
    var qs = params.toString();
    var hash = location.hash.replace(/[#&]?drive_link=[A-Za-z0-9_-]+/, "");
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + (hash && hash !== "#" ? hash : ""));
  })();

  function b64url(bytes){
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function newBinding(){
    var secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
    try { localStorage.setItem(BIND_KEY, secret); } catch(e){}
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)).then(function(d){ return b64url(new Uint8Array(d)); });
  }
  function takeBinding(){
    var v = null;
    try { v = localStorage.getItem(BIND_KEY); localStorage.removeItem(BIND_KEY); } catch(e){}
    return v;
  }

  function configured(){ return !!(cfg.googleDrive && cfg.supabaseUrl && cfg.supabaseAnonKey); }
  function auth(){ return window.QuadroAuth; }
  function signedIn(){ return !!(auth() && auth().userId); }
  // Ready for files: Drive linked AND a folder chosen.
  function connected(){ return configured() && signedIn() && !!(status && status.linked && status.folderId); }
  // What the user still has to do: "link", "folder", or null.
  function needs(){
    if (!configured() || !signedIn() || !status) return null;
    if (!status.linked) return "link";
    if (!status.folderId) return "folder";
    return null;
  }
  function info(){ return status; }

  function changed(){
    folderCache = {};
    try { window.dispatchEvent(new CustomEvent("quadrodrive:change", { detail: status })); } catch(e){}
  }

  function endpoint(params){
    return cfg.supabaseUrl.replace(/\/+$/, "") + "/functions/v1/drive?" + new URLSearchParams(params).toString();
  }

  function NotConnected(){ var e = new Error("Google Drive não ligado"); e.notConnected = true; return e; }

  function accessToken(){
    var a = auth();
    if (!a || !a.client) return Promise.reject(NotConnected());
    return a.client.auth.getSession().then(function(res){
      var s = res && res.data && res.data.session;
      if (!s || !s.access_token) throw NotConnected();
      return s.access_token;
    });
  }

  function call(params, options){
    if (!configured()) return Promise.reject(NotConnected());
    return accessToken().then(function(token){
      options = options || {};
      options.headers = Object.assign({ Authorization: "Bearer " + token, apikey: cfg.supabaseAnonKey }, options.headers || {});
      options.cache = "no-store";
      return fetch(endpoint(params), options);
    }).then(function(res){
      if (res.ok) return res;
      return res.json().catch(function(){ return {}; }).then(function(j){
        if (res.status === 401 || (j && /^drive_(not_linked|no_folder)$/.test(j.code))){
          // The server says Drive isn't usable: refresh what we show.
          if (res.status === 409) refresh();
          throw NotConnected();
        }
        throw new Error((j && j.error) || ("erro " + res.status + " no Google Drive"));
      });
    });
  }

  // Back from Google: confirm the pending link with this user's session and this browser's
  // secret. Resolves to the new status, or null (and tells the user) when it is refused.
  function confirmPending(){
    var link = pendingLink;
    pendingLink = null;
    var binding = takeBinding();
    if (!binding){
      returned = null;
      alert("Esta ligação ao Google Drive não foi iniciada neste navegador. Liga o Google Drive a partir da aplicação, neste navegador.");
      return Promise.resolve(null);
    }
    return call({ op:"confirm" }, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ link:link, binding:binding })
    }).then(function(r){ return r.json(); }).then(function(s){
      returned = "connected";
      return s;
    }, function(e){
      returned = null;
      alert("Não foi possível ligar ao Google Drive: " + (e && e.message ? e.message : e));
      return null;
    });
  }

  // Asks the server whether this user has linked Drive and chosen a folder.
  function refresh(){
    if (!configured() || !signedIn()) { status = null; return Promise.resolve(null); }
    if (statusLoad) return statusLoad;
    var first = pendingLink ? confirmPending() : Promise.resolve(null);
    statusLoad = first.then(function(confirmed){
      return confirmed || call({ op:"status" }).then(function(r){ return r.json(); });
    }).then(function(s){
      status = s; statusLoad = null; changed();
      if (returned){ var r = returned; returned = null; afterReturn(r); }
      return s;
    }, function(err){
      statusLoad = null;
      console.error("drive status failed", err);
      return status;
    });
    return statusLoad;
  }

  function afterReturn(result){
    if (result === "confirm"){
      // Back without a pending link (an old link or a mangled address): nothing was linked.
      alert("Não foi possível ligar ao Google Drive. Tenta outra vez.");
    } else if (result === "connected"){
      if (status && status.linked && !status.folderId) setTimeout(chooseFolder, 300);
    } else if (result === "cancelled"){
      alert("Ligação ao Google Drive cancelada.");
    } else if (result === "noscope"){
      alert("Para a aplicação poder ler e gravar os Excel, tens de autorizar o acesso ao Google Drive. Tenta outra vez e deixa a opção do Drive marcada.");
    } else {
      alert("Não foi possível ligar ao Google Drive. Tenta outra vez.");
    }
  }

  // Leaves the app for Google's consent page (for this user's own Google account).
  function link(){
    return newBinding().then(function(bind){
      return call({ op:"connect", "return": location.origin + location.pathname, bind:bind }, { method:"POST" });
    })
      .then(function(r){ return r.json(); })
      .then(function(j){ location.href = j.url; })
      .catch(function(e){ alert("Não foi possível ligar ao Google Drive: " + (e && e.message ? e.message : e)); });
  }

  // Accepts a Drive folder link (…/folders/<id>, …?id=<id>) or a bare id.
  function folderIdFrom(text){
    text = String(text || "").trim();
    var m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(text) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(text) || /^([A-Za-z0-9_-]{10,})$/.exec(text);
    return m ? m[1] : null;
  }

  function chooseFolder(){
    var current = status && status.folderName ? "\n\nPasta atual: " + status.folderName : "";
    var text = window.prompt(
      "Abre no Google Drive a pasta onde estão (ou vão ficar) os ficheiros Excel, copia o endereço da página e cola-o aqui." + current,
      "");
    if (text === null) return Promise.resolve();
    var id = folderIdFrom(text);
    if (!id){ alert("Isso não parece um link de uma pasta do Google Drive."); return Promise.resolve(); }
    return call({ op:"folder", id:id }, { method:"PUT" }).then(function(r){ return r.json(); }).then(function(j){
      status = Object.assign({}, status, { folderId:j.folderId, folderName:j.folderName });
      changed();
      alert("Pasta escolhida: " + j.folderName);
    }).catch(function(e){
      alert("Não foi possível usar essa pasta: " + (e && e.message ? e.message : e));
    });
  }

  function disconnect(){
    if (!window.confirm("Desligar a tua Google Drive desta aplicação? Os ficheiros na Drive não são apagados.")) return Promise.resolve();
    return call({ op:"disconnect" }, { method:"POST" }).then(function(){
      status = { linked:false, googleEmail:null, folderId:null, folderName:null };
      changed();
    }).catch(function(e){ alert("Não foi possível desligar: " + (e && e.message ? e.message : e)); });
  }

  // One button for everything: link, choose folder, or manage an existing link.
  function connect(){
    if (!configured()) return;
    if (!signedIn()){ location.reload(); return; }
    var n = needs();
    if (n === "link") return link();
    if (n === "folder") return chooseFolder();
    if (!status) return refresh().then(function(){ if (needs()) connect(); });
    return manage();
  }

  function manage(){
    if (!status || !status.linked) return link();
    var choice = window.prompt(
      "Google Drive ligada" + (status.googleEmail ? " (" + status.googleEmail + ")" : "") +
      (status.folderName ? "\nPasta: " + status.folderName : "\nAinda sem pasta escolhida") +
      "\n\nEscreve 1 para mudar de pasta, 2 para ligar outra conta Google, ou 3 para desligar.", "");
    if (choice === null) return;
    choice = choice.trim();
    if (choice === "1") return chooseFolder();
    if (choice === "2") return link();
    if (choice === "3") return disconnect();
  }

  function forget(){ status = null; statusLoad = null; folderCache = {}; }

  // Children of a folder: [{ id, name, mimeType, modifiedTime }]
  function listChildren(folderId){
    return call({ op:"list", folder:folderId }).then(function(r){ return r.json(); }).then(function(j){ return j.files || []; });
  }

  // Sub-folder of the user's Drive folder by name (first match among `names`, case-insensitive).
  function findFolder(names, create){
    var key = names.join("|") + (create ? "+" : "");
    if (folderCache[key]) return folderCache[key];
    var p = listChildren(ROOT).then(function(files){
      var folders = files.filter(function(f){ return f.mimeType === FOLDER_MIME; });
      for (var i = 0; i < names.length; i++){
        for (var k = 0; k < folders.length; k++){
          if (folders[k].name.toLowerCase() === names[i].toLowerCase()) return folders[k].id;
        }
      }
      if (!create) return null;
      return call({ op:"mkdir", parent:ROOT, name:names[0] }, { method:"POST" })
        .then(function(r){ return r.json(); }).then(function(j){ return j.id; });
    });
    folderCache[key] = p;
    // A folder that isn't there (yet) is looked up again next time.
    p.then(function(id){ if (!id) delete folderCache[key]; }, function(){ delete folderCache[key]; });
    return p;
  }

  // File contents as an ArrayBuffer; native Google Sheets come back as .xlsx.
  function download(file){
    return call({ op:"download", id:file.id }).then(function(r){ return r.arrayBuffer(); });
  }

  // Creates or replaces `name` in folder `folderId` (Drive keeps the old version in its history).
  function upload(folderId, name, bytes){
    return call({ op:"upload", folder:folderId, name:name }, {
      method:"PUT",
      headers:{ "Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      body:bytes
    });
  }

  window.QuadroDrive = {
    configured: configured,
    connected: connected,
    needs: needs,
    info: info,
    refresh: refresh,
    connect: connect,
    manage: manage,
    forget: forget,
    listChildren: listChildren,
    findFolder: findFolder,
    download: download,
    upload: upload,
    isNativeSheet: function(f){ return f.mimeType === SHEET_MIME; },
    isSpreadsheet: function(f){ return f.mimeType === SHEET_MIME || /\.(xlsx|csv)$/i.test(f.name); }
  };
})();
