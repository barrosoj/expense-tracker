// Google Drive access: the Excel files (Compras, Vendas, Despesas) live in one Drive folder.
// The browser never talks to Google and never holds a Google token: every request goes to the
// "drive" Supabase Edge Function (supabase/functions/drive), signed with this user's Supabase
// session. The function holds the Google credentials and only ever touches the app's folder.
(function(){
  "use strict";

  var cfg = window.APP_CONFIG || {};
  var FOLDER_MIME = "application/vnd.google-apps.folder";
  var SHEET_MIME = "application/vnd.google-apps.spreadsheet";
  var ROOT = "root"; // the function maps this to its DRIVE_FOLDER_ID secret
  var folderCache = {};

  // Clean up what the old in-browser Google sign-in left on this device.
  try {
    ["qt_drive_token", "qt_drive_state", "qt_drive_return"].forEach(function(k){ localStorage.removeItem(k); });
  } catch(e){}

  function configured(){ return !!(cfg.googleDrive && cfg.supabaseUrl && cfg.supabaseAnonKey); }
  function auth(){ return window.QuadroAuth; }
  // "Connected" = signed in to the app; Drive access is decided by the server.
  function connected(){ return configured() && !!(auth() && auth().userId); }
  // Nothing to connect any more: signing in to the app is enough. Retry by reloading.
  function connect(){ if (configured()) location.reload(); }
  function forget(){ folderCache = {}; }

  function endpoint(params){
    return cfg.supabaseUrl.replace(/\/+$/, "") + "/functions/v1/drive?" + new URLSearchParams(params).toString();
  }

  function NotConnected(){ var e = new Error("sem ligação ao Google Drive"); e.notConnected = true; return e; }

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
      if (res.status === 401) throw NotConnected();
      if (!res.ok){
        return res.json().catch(function(){ return {}; }).then(function(j){
          throw new Error((j && j.error) || ("erro " + res.status + " no Google Drive"));
        });
      }
      return res;
    });
  }

  // Children of a folder: [{ id, name, mimeType, modifiedTime }]
  function listChildren(folderId){
    return call({ op:"list", folder:folderId }).then(function(r){ return r.json(); }).then(function(j){ return j.files || []; });
  }

  // Sub-folder of the app's Drive folder by name (first match among `names`, case-insensitive).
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
    p.catch(function(){ delete folderCache[key]; });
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
    connect: connect,
    forget: forget,
    listChildren: listChildren,
    findFolder: findFolder,
    download: download,
    upload: upload,
    isSpreadsheet: function(f){ return f.mimeType === SHEET_MIME || /\.(xlsx|csv)$/i.test(f.name); }
  };
})();
