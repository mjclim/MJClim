/* MJ Clim : sauvegarde des devis (sur l'appareil, en fichier, et dans le dépôt GitHub privé). */
(function () {
  "use strict";
  var DB = "mjclim", ST = "brouillons", KV = "kv", CFG = "mjclim.github";
  var A = null, current = null, restoring = false, saveTimer = null, cloudTimer = null, stEl = null;
  var priveVerifie = null;

  /* ---------- Réglages du cloud (stockés sur l'appareil seulement) ---------- */
  function cfg() {
    var c = {};
    try { c = JSON.parse(localStorage.getItem(CFG) || "{}"); } catch (e) {}
    return { owner: c.owner || "mjclim", repo: c.repo || "mjclim-devis-prives", token: c.token || "" };
  }
  function setCfg(c) { try { localStorage.setItem(CFG, JSON.stringify(c)); } catch (e) {} priveVerifie = null; }
  function cloudOK() { return !!cfg().token; }

  /* ---------- Base de l'appareil (IndexedDB) ---------- */
  function dbOpen() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains(ST)) d.createObjectStore(ST, { keyPath: "id" });
        if (!d.objectStoreNames.contains(KV)) d.createObjectStore(KV);
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(store, mode, fn) {
    return dbOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(store, mode), out = fn(t.objectStore(store));
        t.oncomplete = function () { res(out && "result" in out ? out.result : undefined); };
        t.onerror = function () { rej(t.error); };
        t.onabort = function () { rej(t.error); };
      });
    });
  }
  function dbGet(id) { return tx(ST, "readonly", function (s) { return s.get(id); }); }
  function dbPut(d) { return tx(ST, "readwrite", function (s) { return s.put(d); }); }
  function dbDel(id) { return tx(ST, "readwrite", function (s) { return s.delete(id); }); }
  function dbAll() { return tx(ST, "readonly", function (s) { return s.getAll(); }); }
  function kvGet(k) { return tx(KV, "readonly", function (s) { return s.get(k); }); }
  function kvSet(k, v) { return tx(KV, "readwrite", function (s) { return s.put(v, k); }); }

  /* ---------- Cloud : dépôt GitHub privé ---------- */
  function b64enc(str) {
    var bytes = new TextEncoder().encode(str), s = "", ch = 0x8000;
    for (var i = 0; i < bytes.length; i += ch) s += String.fromCharCode.apply(null, bytes.subarray(i, i + ch));
    return btoa(s);
  }
  function gh(path, opt, raw) {
    var c = cfg();
    if (!c.token) return Promise.reject(new Error("clé GitHub non configurée"));
    opt = opt || {};
    var h = {
      "Authorization": "Bearer " + c.token,
      "Accept": raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (opt.body) h["Content-Type"] = "application/json";
    var url = "https://api.github.com/repos/" + encodeURIComponent(c.owner) + "/" + encodeURIComponent(c.repo) + (path ? "/" + path : "");
    return fetch(url, { method: opt.method || "GET", headers: h, body: opt.body, cache: "no-store" }).then(function (r) {
      if (r.status === 404 && (opt.method || "GET") === "GET") return null;
      if (!r.ok) {
        return r.text().then(function (t) {
          var m = ""; try { m = JSON.parse(t).message || ""; } catch (e) {}
          var err = new Error(r.status === 401 ? "clé refusée par GitHub" : r.status === 403 ? "accès refusé (droits de la clé)" : (m || ("erreur " + r.status)));
          err.status = r.status; throw err;
        });
      }
      if (r.status === 204) return {};
      return raw ? r.text() : r.json();
    });
  }
  function ensurePrive() {
    if (priveVerifie) return priveVerifie;
    priveVerifie = gh("").then(function (r) {
      if (!r) throw new Error("dépôt introuvable (vérifie le nom dans les réglages)");
      if (r.private === false) throw new Error("ce dépôt est PUBLIC : les devis seraient visibles par tous");
      return true;
    });
    priveVerifie.catch(function () { priveVerifie = null; });
    return priveVerifie;
  }
  function cloudSha(path) {
    var dir = path.indexOf("/") > 0 ? path.split("/")[0] : "";
    return gh("contents" + (dir ? "/" + dir : "")).then(function (l) {
      if (!l || !l.find) return null;
      var f = l.find(function (x) { return x.path === path; });
      return f ? f.sha : null;
    });
  }
  function cloudWrite(path, text, sha, msg) {
    function essai(s) {
      var body = { message: msg, content: b64enc(text) };
      if (s) body.sha = s;
      return gh("contents/" + path, { method: "PUT", body: JSON.stringify(body) });
    }
    return essai(sha).catch(function (e) {
      if (e.status === 409 || e.status === 422) return cloudSha(path).then(essai);
      throw e;
    });
  }
  function cloudList() {
    return ensurePrive().then(function () { return gh("contents/meta"); }).then(function (l) {
      if (!l || !l.filter) return [];
      return Promise.all(l.filter(function (f) { return /\.json$/.test(f.name); }).map(function (f) {
        return gh("contents/" + f.path, {}, true).then(function (t) {
          try { return JSON.parse(t); } catch (e) { return null; }
        });
      })).then(function (a) { return a.filter(Boolean); });
    });
  }
  function pull(id) {
    return ensurePrive().then(function () {
      return Promise.all([gh("contents/meta/" + id + ".json", {}, true), gh("contents/brouillons/" + id + ".json", {}, true)]);
    }).then(function (r) {
      if (!r[0] || !r[1]) return null;
      var m = JSON.parse(r[0]);
      return { id: m.id, type: m.type, titre: m.titre, updated: m.updated, cloudRev: m.updated, data: JSON.parse(r[1]) };
    });
  }
  function push(d) {
    return ensurePrive().then(function () { return gh("contents/meta/" + d.id + ".json", {}, true); }).then(function (m) {
      var meta = null; try { meta = m ? JSON.parse(m) : null; } catch (e) {}
      if (meta && d.cloudRev && meta.updated > d.cloudRev && meta.updated !== d.updated) {
        if (!confirm("Ce devis a été modifié sur un autre appareil (« " + meta.titre + " »).\n\nRemplacer la version du cloud par celle de cet appareil ?")) throw new Error("envoi annulé");
      }
      var metaTxt = JSON.stringify({ id: d.id, type: d.type, titre: d.titre, updated: d.updated });
      return cloudWrite("brouillons/" + d.id + ".json", JSON.stringify(d.data), null, "Devis : " + d.titre)
        .then(function () { return cloudWrite("meta/" + d.id + ".json", metaTxt, null, "Infos : " + d.titre); })
        .then(function () { d.cloudRev = d.updated; return dbPut(d); });
    });
  }
  function cloudDelete(id) {
    return ensurePrive().then(function () {
      return Promise.all([cloudSha("brouillons/" + id + ".json"), cloudSha("meta/" + id + ".json")]);
    }).then(function (s) {
      var jobs = [];
      if (s[0]) jobs.push(gh("contents/brouillons/" + id + ".json", { method: "DELETE", body: JSON.stringify({ message: "Suppression devis", sha: s[0] }) }));
      if (s[1]) jobs.push(gh("contents/meta/" + id + ".json", { method: "DELETE", body: JSON.stringify({ message: "Suppression infos devis", sha: s[1] }) }));
      return Promise.all(jobs);
    });
  }
  function testConnexion() {
    return gh("").then(function (r) {
      if (!r) return { ok: false, msg: "Dépôt introuvable : vérifie le nom du dépôt et ton identifiant." };
      if (r.private === false) return { ok: false, msg: "Ce dépôt est PUBLIC. Il doit être privé, sinon tes devis seraient visibles par tous." };
      if (r.permissions && r.permissions.push === false) return { ok: false, msg: "La clé n'a pas le droit d'écrire. Mets « Contents » sur « Read and write »." };
      return { ok: true, msg: "Connexion réussie. Le dépôt privé est prêt." };
    }).catch(function (e) { return { ok: false, msg: "Échec : " + e.message }; });
  }

  /* ---------- Profil (signature, RIB) : stocké dans le dépôt privé, jamais dans les pages publiques ---------- */
  function profilLocal() { return kvGet("profil").catch(function () { return null; }); }
  function profilCloud() {
    if (!cloudOK() || !navigator.onLine) return Promise.resolve(null);
    return gh("contents/profil.json", {}, true).then(function (t) {
      if (!t) return null;
      var p = JSON.parse(t);
      return kvSet("profil", p).then(function () { return p; });
    }).catch(function () { return null; });
  }

  /* ---------- Capture et restauration d'un devis ---------- */
  function capture() {
    var fields = {};
    document.querySelectorAll(".panel input, .panel select, .panel textarea").forEach(function (el) {
      if (!el.id || el.type === "file") return;
      if (A.ids && A.ids.indexOf(el.id) < 0) return;
      fields[el.id] = (el.type === "checkbox" || el.type === "radio") ? el.checked : el.value;
    });
    return { v: 1, type: A.type, fields: fields, state: A.getState() };
  }
  function appliquerChamps(fields, avecEvenement) {
    Object.keys(fields).forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      if (el.type === "checkbox" || el.type === "radio") el.checked = !!fields[id]; else el.value = fields[id];
      if (avecEvenement) el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  function restore(d) {
    restoring = true;
    try {
      var f = d.fields || {};
      (A.priority || []).forEach(function (id) { if (id in f) { appliquerChamps(pick(f, [id]), true); } });
      appliquerChamps(f, true);
      A.setState(d.state || {});
      A.render();
      appliquerChamps(f, false);      // remet les valeurs exactes (certains menus réécrivent un champ)
      A.render();
    } finally { restoring = false; }
  }
  function pick(o, keys) { var r = {}; keys.forEach(function (k) { r[k] = o[k]; }); return r; }

  /* ---------- Enregistrement ---------- */
  function newId() { return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function hhmm() { var d = new Date(); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function status(t) { if (stEl) stEl.textContent = t; }
  function save(manuel) {
    if (restoring || !A) return Promise.resolve();
    clearTimeout(saveTimer); saveTimer = null;
    var data = capture();
    if (!current) {
      current = { id: newId(), type: A.type };
      try { history.replaceState(null, "", location.pathname + "?brouillon=" + current.id); } catch (e) {}
    }
    current.data = data;
    current.titre = A.titre ? A.titre() : "Devis";
    current.updated = new Date().toISOString();
    return dbPut(current).then(function () {
      status("Enregistré sur l'appareil à " + hhmm());
      if (cloudOK() && navigator.onLine) planifierCloud(manuel ? 0 : 12000);
    }).catch(function () { status("Enregistrement impossible sur cet appareil : utilise « Exporter »."); });
  }
  function planifierCloud(delai) {
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(envoyerCloud, delai);
  }
  function envoyerCloud() {
    if (!current || !cloudOK()) return Promise.resolve();
    status("Enregistré sur l'appareil · envoi au cloud…");
    return push(current).then(function () { status("Enregistré · cloud à jour à " + hhmm()); })
      .catch(function (e) { status("Enregistré sur l'appareil · cloud : " + e.message); });
  }
  function touche(e) {
    if (restoring || !A) return;
    var t = e && e.target;
    if (t && t.closest && t.closest("#mjbar")) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { save(false); }, 1500);
  }
  function sortie() {
    if (saveTimer && !restoring) { save(false); }
  }

  /* ---------- Fichier de brouillon ---------- */
  function nomSur(s) { return String(s || "devis").replace(/[^\wÀ-ſ\- ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 60) || "devis"; }
  function exporter() {
    save(false).then(function () {
      var texte = JSON.stringify({ mjclim: 1, type: A.type, titre: current.titre, updated: current.updated, data: current.data });
      var nom = nomSur(current.titre) + ".mjclim.json";
      var fichier = null;
      try { fichier = new File([texte], nom, { type: "text/plain" }); } catch (e) {}
      if (fichier && navigator.canShare && navigator.canShare({ files: [fichier] }) && navigator.maxTouchPoints > 0) {
        navigator.share({ files: [fichier], title: nom }).then(function () { status("Fichier partagé : " + nom); })
          .catch(function (e) { if (e && e.name !== "AbortError") status("Partage impossible : " + e.message); });
        return;
      }
      var blob = new Blob([texte], { type: "application/octet-stream" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = nom;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      status("Fichier exporté : " + nom);
    });
  }
  function importer(file) {
    var r = new FileReader();
    r.onload = function () {
      try {
        var o = JSON.parse(r.result);
        if (!o || !o.mjclim || !o.data) throw new Error("fichier");
        if (o.type !== A.type) { alert("Ce fichier est un brouillon d'un autre outil (" + o.type + "). Ouvre-le depuis le bon outil."); return; }
        current = null;
        restore(o.data);
        save(true).then(function () { status("Brouillon importé."); });
      } catch (e) { alert("Ce fichier n'est pas un brouillon MJ Clim valide."); }
    };
    r.readAsText(file);
  }

  /* ---------- Impression : sur téléphone, la page du document s'ouvre avec un bouton visible ---------- */
  function habiller(w) {
    try {
      var d = w.document, m = d.createElement("meta");
      m.name = "viewport"; m.content = "width=794"; d.head.appendChild(m);
      var st = d.createElement("style");
      st.textContent =
        "#mjimp{position:fixed;top:0;left:0;right:0;z-index:99999;background:#2E3F4F;color:#fff;font-family:-apple-system,'Segoe UI',Arial,sans-serif;padding:26px 30px;box-sizing:border-box}" +
        "#mjimp button{background:#fff;color:#2E3F4F;border:0;border-radius:14px;padding:22px 34px;font-size:34px;font-weight:700;font-family:inherit}" +
        "#mjimp p{margin:16px 0 0;font-size:22px;line-height:1.35;opacity:.92}" +
        "body{padding-top:260px !important}" +
        "@media print{#mjimp{display:none !important} body{padding-top:0 !important}}";
      d.head.appendChild(st);
      var bar = d.createElement("div");
      bar.id = "mjimp";
      bar.innerHTML = '<button type="button" onclick="window.print()">Imprimer ou enregistrer en PDF</button>' +
        '<p>Sur iPhone : dans l\'écran qui s\'ouvre, pince l\'aperçu pour l\'agrandir, puis touche Partager et Enregistrer dans Fichiers. Sur Android : choisis « Enregistrer au format PDF ».</p>';
      d.body.insertBefore(bar, d.body.firstChild);
    } catch (e) {}
  }
  function fenetreImpression() {
    var autonome = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone;
    var tactile = (navigator.maxTouchPoints > 0) && Math.min(screen.width, window.innerWidth) < 900;
    var w = window.open("", "_blank");
    if (!w || !(autonome || tactile)) return w;
    return {
      document: {
        write: function (t) { w.document.write(t); },
        close: function () { w.document.close(); habiller(w); },
        get images() { return w.document.images; }
      },
      focus: function () { try { w.focus(); } catch (e) {} },
      print: function () { /* sur téléphone, l'impression se lance avec le bouton de la page */ }
    };
  }

  /* ---------- Barre en haut de chaque outil ---------- */
  function barre() {
    var css = document.createElement("style");
    css.textContent =
      "#mjbar{position:sticky;top:0;z-index:100;background:#2E3F4F;color:#fff;display:flex;align-items:center;gap:8px;padding:8px 10px;font:13px/1.2 'Segoe UI',Arial,sans-serif;flex-wrap:wrap}" +
      "#mjbar a,#mjbar button{background:rgba(255,255,255,.14);color:#fff;border:0;border-radius:6px;padding:8px 11px;font:600 13px 'Segoe UI',Arial,sans-serif;cursor:pointer;text-decoration:none}" +
      "#mjbar a:hover,#mjbar button:hover{background:rgba(255,255,255,.26)}" +
      "#mjbar .st{flex:1;min-width:150px;opacity:.85;font-size:12px}" +
      "#mjbar .tc{background:rgba(255,255,255,.9);color:#2E3F4F;border-radius:20px;padding:4px 10px;font-weight:700;font-size:12px}" +
      "@media print{#mjbar{display:none!important}}";
    document.head.appendChild(css);
    var b = document.createElement("div");
    b.id = "mjbar";
    var tech = "Marwan"; try { tech = localStorage.getItem("mjclim.technicien") || "Marwan"; } catch (e) {}
    var rub = (A.type === "contrat" || A.type === "carnet") ? "#entretien" : "#devis";
    var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    b.innerHTML = '<a href="./index.html' + rub + '">‹ Menu</a><span class="tc">' + esc(tech) + '</span><span class="st" id="mjst">Prêt</span>' +
      '<button type="button" id="mjsave">Enregistrer</button><button type="button" id="mjexp">Exporter</button><button type="button" id="mjimp">Importer</button>' +
      '<input type="file" id="mjfile" accept=".json,application/json" style="display:none">';
    document.body.insertBefore(b, document.body.firstChild);
    stEl = document.getElementById("mjst");
    document.getElementById("mjsave").onclick = function () { save(true); };
    document.getElementById("mjexp").onclick = exporter;
    document.getElementById("mjimp").onclick = function () { document.getElementById("mjfile").click(); };
    document.getElementById("mjfile").onchange = function (e) { if (e.target.files[0]) importer(e.target.files[0]); e.target.value = ""; };
  }

  function init(adapter) {
    A = adapter;
    barre();
    document.addEventListener("input", touche);
    document.addEventListener("change", touche);
    document.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("button,.btn,.btn-add,.btn-del,.photo-actions")) touche(e); });
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") sortie(); });
    window.addEventListener("pagehide", sortie);
    // les photos se chargent en différé : on enregistre aussi quand la liste des photos change
    var orig = window.photoAfficherListe;
    if (typeof orig === "function") window.photoAfficherListe = function () { var r = orig.apply(this, arguments); touche(null); return r; };
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    var id = new URLSearchParams(location.search).get("brouillon");
    var chargement = id ? dbGet(id).then(function (d) {
      if (d) return d;
      if (!cloudOK()) return null;
      return pull(id).then(function (x) { return x ? dbPut(x).then(function () { return x; }) : null; });
    }).catch(function () { return null; }) : Promise.resolve(null);
    chargement.then(function (d) {
      if (d && d.type === A.type) { current = d; restore(d.data); status("Brouillon ouvert : " + d.titre); }
      else if (id) status("Brouillon introuvable sur cet appareil.");
      else status(cloudOK() ? "Nouveau devis · cloud activé" : "Nouveau devis · cloud non configuré");
      return profilLocal();
    }).then(function (p) {
      if (p && A.applyProfil) A.applyProfil(p);
      return profilCloud().then(function (c) { return c || p; });
    }).then(function (p) {
      if (p && A.applyProfil) A.applyProfil(p);
      else if (A.applyProfil && stEl) stEl.textContent += " · signature et RIB non chargés (configure le cloud dans le menu)";
    });
  }

  window.MJSync = {
    init: init, fenetreImpression: fenetreImpression,
    cfg: cfg, setCfg: setCfg, cloudOK: cloudOK, testConnexion: testConnexion,
    listeLocale: dbAll, supprimerLocal: dbDel, listeCloud: cloudList, pull: pull, push: push,
    supprimerCloud: cloudDelete, sauverLocal: dbPut, lireLocal: dbGet,
    profilLocal: profilLocal, profilCloud: profilCloud
  };
})();
