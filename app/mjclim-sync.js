/* MJ Clim : sauvegarde des devis (sur l'appareil, en fichier, et dans le dépôt GitHub privé). */
(function () {
  "use strict";
  var DB = "mjclim", ST = "brouillons", KV = "kv", CFG = "mjclim.github";
  var A = null, current = null, restoring = false, saveTimer = null, cloudTimer = null, stEl = null;
  var priveVerifie = null, dernier = null, envoi = null, encore = false;
  var NOMS = { murale: "Devis mural", gainable: "Devis gainable", pompe: "Devis pompe à chaleur", contrat: "Contrat d'entretien", carnet: "Carnet d'entretien" };
  function rien() {}

  /* ---------- Réglages du cloud (stockés sur l'appareil seulement) ---------- */
  function cfg() {
    var c = {};
    try { c = JSON.parse(localStorage.getItem(CFG) || "{}"); } catch (e) {}
    return { owner: c.owner || "mjclim", repo: c.repo || "mjclim-devis-prives", token: c.token || "" };
  }
  function setCfg(c) {
    try { localStorage.setItem(CFG, JSON.stringify(c)); } catch (e) {}
    priveVerifie = null;
    kvSet("profilDate", 0).catch(rien); kvSet("metaCache", {}).catch(rien);
  }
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
  function b64dec(b) {
    var bin = atob(String(b || "").replace(/\s/g, "")), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(u);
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
      return gh("contents/" + path, { method: "PUT", body: JSON.stringify(body) })
        .then(function (r) { return r && r.content ? r.content.sha : null; });
    }
    return essai(sha).catch(function (e) {
      if (e.status === 409 || e.status === 422) return cloudSha(path).then(essai);
      throw e;
    });
  }
  /* Liste des documents du cloud. Chaque fiche déjà lue est gardée sur l'appareil avec son empreinte :
     seules les fiches nouvelles ou modifiées sont retéléchargées. */
  function cloudList() {
    return Promise.all([ensurePrive(), gh("contents/meta"), kvGet("metaCache").catch(function () { return null; })]).then(function (r) {
      var l = r[1], vieux = r[2] || {}, neuf = {};
      if (!l || !l.filter) { kvSet("metaCache", {}).catch(rien); return []; }
      return Promise.all(l.filter(function (f) { return /\.json$/.test(f.name); }).map(function (f) {
        var c = vieux[f.name];
        if (c && c.sha === f.sha && c.meta) { neuf[f.name] = c; return c.meta; }
        return gh("contents/" + f.path, {}, true).then(function (t) {
          try { var m = JSON.parse(t); neuf[f.name] = { sha: f.sha, meta: m }; return m; } catch (e) { return null; }
        });
      })).then(function (a) { kvSet("metaCache", neuf).catch(rien); return a.filter(Boolean); });
    });
  }
  /* Dernière liste connue du cloud (affichage immédiat, avant la réponse du réseau) */
  function cloudListCache() {
    return kvGet("metaCache").then(function (c) {
      return Object.keys(c || {}).map(function (k) { return c[k].meta; }).filter(Boolean);
    }).catch(function () { return []; });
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
    return Promise.all([ensurePrive(), gh("contents/meta/" + d.id + ".json")]).then(function (r) {
      var f = r[1], meta = null;
      try { meta = f && f.content ? JSON.parse(b64dec(f.content)) : null; } catch (e) {}
      if (meta && d.cloudRev && meta.updated > d.cloudRev && meta.updated !== d.updated) {
        if (!confirm("Ce devis a été modifié sur un autre appareil (« " + meta.titre + " »).\n\nRemplacer la version du cloud par celle de cet appareil ?")) throw new Error("envoi annulé");
      }
      // on fige ce qui part : le document peut encore changer pendant l'envoi
      var rev = d.updated, titre = d.titre, texte = JSON.stringify(d.data);
      var metaTxt = JSON.stringify({ id: d.id, type: d.type, titre: titre, updated: rev });
      return cloudWrite("brouillons/" + d.id + ".json", texte, d.shaB || null, "Devis : " + titre)
        .then(function (sha) { d.shaB = sha; return cloudWrite("meta/" + d.id + ".json", metaTxt, f && f.sha ? f.sha : null, "Infos : " + titre); })
        .then(function () { d.cloudRev = rev; return dbPut(d); });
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
  var PROFIL_DUREE = 12 * 3600 * 1000;
  function profilCloud(force) {
    if (!cloudOK() || !navigator.onLine) return Promise.resolve(null);
    return kvGet("profilDate").catch(function () { return 0; }).then(function (t) {
      if (!force && t && Date.now() - t < PROFIL_DUREE) return null;   // la copie de l'appareil est récente
      return gh("contents/profil.json", {}, true).then(function (txt) {
        if (!txt) return null;
        var p = JSON.parse(txt);
        return kvSet("profil", p).then(function () { return kvSet("profilDate", Date.now()); }).then(function () { return p; });
      });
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
  function signature(data, titre) { return titre + "\n" + JSON.stringify(data); }
  function dit(t) { if (window.MJUI) MJUI.toast(t); }
  function save(manuel) {
    if (restoring || !A) return Promise.resolve();
    clearTimeout(saveTimer); saveTimer = null;
    var data = capture(), titre = A.titre ? A.titre() : "Devis", sig = signature(data, titre);
    if (current && sig === dernier) {
      // rien n'a changé depuis le dernier enregistrement : on n'écrit pas une seconde fois
      if (manuel) {
        if (cloudOK() && navigator.onLine && current.updated !== current.cloudRev) planifierCloud(0);
        dit("Déjà enregistré");
      }
      return Promise.resolve();
    }
    if (!current) {
      current = { id: newId(), type: A.type };
      try { history.replaceState(null, "", location.pathname + "?brouillon=" + current.id); } catch (e) {}
    }
    current.data = data;
    current.titre = titre;
    current.updated = new Date().toISOString();
    return dbPut(current).then(function () {
      dernier = sig;
      status("Enregistré sur l'appareil à " + hhmm());
      if (manuel) dit("Enregistré");
      if (cloudOK() && navigator.onLine) planifierCloud(manuel ? 0 : 8000);
    }).catch(function () {
      status("Enregistrement impossible sur cet appareil.");
      if (manuel) dit("Enregistrement impossible sur cet appareil");
    });
  }
  function planifierCloud(delai) {
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(envoyerCloud, delai);
  }
  function envoyerCloud() {
    clearTimeout(cloudTimer); cloudTimer = null;
    if (!current || !cloudOK()) return Promise.resolve();
    if (envoi) { encore = true; return envoi; }             // un envoi à la fois
    if (current.updated === current.cloudRev) return Promise.resolve();
    status("Enregistré sur l'appareil · envoi au cloud…");
    envoi = push(current).then(function () { status("Enregistré · cloud à jour à " + hhmm()); })
      .catch(function (e) { status("Enregistré sur l'appareil · cloud : " + e.message); })
      .then(function () { envoi = null; if (encore) { encore = false; planifierCloud(1500); } });
    return envoi;
  }
  function touche(e) {
    if (restoring || !A) return;
    var t = e && e.target;
    if (t && t.closest && t.closest("#mjnav,#mjtop,#mjzoom,#mjtoast")) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { save(false); }, 1500);
  }
  function sortie() {
    var p = (saveTimer && !restoring) ? save(false) : Promise.resolve();
    // en quittant la page, on tente tout de suite l'envoi au cloud (sinon le menu s'en charge à l'ouverture)
    p.then(function () { if (cloudTimer && navigator.onLine) envoyerCloud(); });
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

  /* ---------- Barre de menu et barre du haut de chaque outil (voir mjclim-ui.js) ---------- */
  function barre() {
    var tech = "Marwan"; try { tech = localStorage.getItem("mjclim.technicien") || "Marwan"; } catch (e) {}
    var rub = (A.type === "contrat" || A.type === "carnet") ? "entretien" : "devis";
    MJUI.generateur({
      rub: rub, titre: NOMS[A.type] || "Document", tech: tech,
      enregistrer: function () { save(true); },
      pdf: function () { if (typeof genererPDF === "function") genererPDF(); }
    });
    stEl = document.getElementById("mjst");
  }

  function init(adapter) {
    A = adapter;
    barre();
    document.addEventListener("input", touche);
    document.addEventListener("change", touche);
    document.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("button,.btn,.btn-add,.btn-del,.photo-actions")) touche(e); });
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") sortie(); });
    window.addEventListener("pagehide", sortie);
    window.addEventListener("online", function () { if (current && cloudOK() && current.updated !== current.cloudRev) planifierCloud(1000); });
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
      if (d && d.type === A.type) {
        current = d; restore(d.data);
        dernier = signature(capture(), A.titre ? A.titre() : "Devis");
        status("Brouillon ouvert : " + d.titre);
      }
      else if (id) status("Brouillon introuvable sur cet appareil.");
      else status(cloudOK() ? "Nouveau devis · cloud activé" : "Nouveau devis · cloud non configuré");
      return profilLocal();
    }).then(function (p) {
      if (p && A.applyProfil) A.applyProfil(p);
      return profilCloud(!p).then(function (c) { return c || p; });
    }).then(function (p) {
      if (p && A.applyProfil) A.applyProfil(p);
      else if (A.applyProfil && stEl) stEl.textContent += " · signature et RIB non chargés (configure le cloud dans le menu)";
    });
  }

  window.MJSync = {
    init: init, fenetreImpression: fenetreImpression,
    cfg: cfg, setCfg: setCfg, cloudOK: cloudOK, testConnexion: testConnexion,
    listeLocale: dbAll, supprimerLocal: dbDel, listeCloud: cloudList, listeCloudCache: cloudListCache, pull: pull, push: push,
    supprimerCloud: cloudDelete, sauverLocal: dbPut, lireLocal: dbGet,
    profilLocal: profilLocal, profilCloud: profilCloud
  };
})();
