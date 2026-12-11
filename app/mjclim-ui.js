/* MJ Clim : éléments communs d'affichage (barre de menu, barre du haut, onglets Formulaire / Aperçu,
   mise à jour allégée de l'aperçu, message bref, mode sans réseau). */
(function () {
  "use strict";
  var IC = {
    accueil: "M3 11.5 12 4l9 7.5M5.5 10v10h4.5v-6h4v6h4.5V10",
    devis: "M9 4h6v3H9zM7 5H5v16h14V5h-2M9 14l2 2 4-4",
    entretien: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4",
    docs: "M4 6h16M4 12h16M4 18h10",
    reglages: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
    menu: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    form: "M6 3h12v18H6zM9 8h6M9 12h6M9 16h3",
    apercu: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
    pdf: "M12 4v11M7 11l5 5 5-5M5 20h14",
    retour: "M15 5l-7 7 7 7",
    loupe: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M11 8v6M8 11h6"
  };
  function svg(n) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + IC[n] + '"/></svg>'; }
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function large() { return window.matchMedia("(min-width:900px)").matches; }

  /* ---------- Barre de menu (en bas sur téléphone, à gauche sur grand écran) ----------
     items : { id, icone, lib, libLarge, href, clic, cls } */
  function nav(items) {
    var n = document.getElementById("mjnav");
    if (!n) { n = document.createElement("nav"); n.id = "mjnav"; n.setAttribute("aria-label", "Menu"); document.body.appendChild(n); }
    n.innerHTML = '<a class="mj-logo" href="./index.html" aria-label="Accueil"><img src="icons/logo.png" alt="MJ Clim" width="607" height="202"></a>' +
      items.map(function (it) {
        var dedans = '<span class="ico">' + svg(it.icone) + '</span><span class="lib"><span class="lib-c">' + esc(it.lib) + '</span><span class="lib-l">' + esc(it.libLarge || it.lib) + '</span></span>';
        var cls = "mj-it" + (it.cls ? " " + it.cls : "");
        return it.href ? '<a class="' + cls + '" data-nav="' + it.id + '" href="' + esc(it.href) + '">' + dedans + '</a>'
          : '<button type="button" class="' + cls + '" data-nav="' + it.id + '">' + dedans + '</button>';
      }).join("");
    items.forEach(function (it) {
      if (!it.clic) return;
      var el = n.querySelector('[data-nav="' + it.id + '"]');
      el.addEventListener("click", function (e) { it.clic(e, el); });
    });
    return n;
  }
  function actif(id) {
    document.querySelectorAll("#mjnav [data-nav]").forEach(function (el) {
      var oui = el.getAttribute("data-nav") === id;
      el.classList.toggle("actif", oui);
      if (oui) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
    });
  }

  /* ---------- Message bref ---------- */
  var toastEl = null, toastT = null;
  function toast(msg, bouton, action, duree) {
    if (!toastEl) { toastEl = document.createElement("div"); toastEl.id = "mjtoast"; toastEl.setAttribute("role", "status"); document.body.appendChild(toastEl); }
    toastEl.innerHTML = "<span>" + esc(msg) + "</span>" + (bouton ? '<button type="button">' + esc(bouton) + "</button>" : "");
    if (bouton) toastEl.querySelector("button").onclick = function () { toastEl.classList.remove("vu"); if (action) action(); };
    void toastEl.offsetWidth;
    toastEl.classList.add("vu");
    clearTimeout(toastT);
    toastT = setTimeout(function () { toastEl.classList.remove("vu"); }, duree || (bouton ? 12000 : 2200));
  }

  /* ---------- Aperçu : mise à jour regroupée et limitée aux pages qui ont changé ---------- */
  var attente = null, minuteur = null, cles = new WeakMap();
  function apercuVisible() { return large() || document.body.getAttribute("data-vue") !== "form"; }
  function planifier(fn) {
    attente = fn;
    clearTimeout(minuteur);
    minuteur = setTimeout(vider, apercuVisible() ? 160 : 450);
  }
  function vider() {
    clearTimeout(minuteur); minuteur = null;
    var fn = attente; attente = null;
    if (fn) fn();
  }
  function cle(n) { return n.nodeType === 1 ? n.outerHTML : "#" + n.nodeType + n.nodeValue; }
  /* Remplace le contenu de el par html, en ne touchant qu'aux blocs (pages) réellement modifiés.
     Le résultat est identique à el.innerHTML = html. */
  function poser(el, html) {
    var t = document.createElement("template");
    t.innerHTML = html;
    var neufs = Array.prototype.slice.call(t.content.childNodes), nk = neufs.map(cle), vk = cles.get(el);
    if (!vk || vk.length !== el.childNodes.length) {
      el.textContent = "";
      el.appendChild(t.content);
    } else {
      var vieux = Array.prototype.slice.call(el.childNodes), i;
      for (i = 0; i < neufs.length; i++) {
        if (i >= vieux.length) el.appendChild(neufs[i]);
        else if (nk[i] !== vk[i]) el.replaceChild(neufs[i], vieux[i]);
      }
      for (i = neufs.length; i < vieux.length; i++) el.removeChild(vieux[i]);
    }
    cles.set(el, nk);
  }

  /* ---------- Logo : un seul fichier partagé (au lieu d'une copie dans chaque page) ---------- */
  var logoUrl = new URL("icons/logo.png", document.baseURI).href, logoPret = null;
  function logoData(cb) {
    if (!logoPret) {
      logoPret = fetch(logoUrl).then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (b) {
        return new Promise(function (res, rej) { var f = new FileReader(); f.onload = function () { res(f.result); }; f.onerror = rej; f.readAsDataURL(b); });
      });
      logoPret.catch(function () { logoPret = null; });
    }
    logoPret.then(cb, function () {});
  }

  /* ---------- Habillage d'un générateur ---------- */
  var gen = null;
  function generateur(o) {
    var b = document.body;
    b.classList.add("mj", "mj-gen");
    if (!b.getAttribute("data-vue")) b.setAttribute("data-vue", "form");
    var top = document.createElement("header");
    top.id = "mjtop";
    top.innerHTML = '<a class="ret" href="./index.html#' + o.rub + '" aria-label="Retour au menu">' + svg("retour") + '</a>' +
      '<div class="ti"><b>' + esc(o.titre) + '</b><small id="mjst" role="status">Prêt</small></div>' +
      '<span class="tc" title="Technicien">' + esc(o.tech) + '</span>';
    b.insertBefore(top, b.firstChild);

    var wrap = document.querySelector(".preview-wrap"), page = document.querySelector(".preview-wrap .page");
    var pos = { form: 0, apercu: 0 }, agrandi = false;
    function ajuster() {
      if (!wrap || !page || !wrap.clientWidth) return;
      var cs = getComputedStyle(wrap);
      var dispo = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      var z = Math.min(1, dispo / 780);
      if (agrandi && !large()) z = 1;
      page.style.zoom = z.toFixed(4);
      wrap.classList.toggle("mj-agrandi", z * 780 > dispo + 1);
    }
    function vue(v) {
      var cur = b.getAttribute("data-vue");
      if (v !== cur) {
        pos[cur] = window.scrollY;
        b.setAttribute("data-vue", v);
        if (v === "apercu") { vider(); ajuster(); }
        if (!large()) window.scrollTo(0, pos[v] || 0);
      }
      actif(v);
    }
    nav([
      { id: "menu", icone: "menu", lib: "Menu", libLarge: "Accueil", href: "./index.html" + (large() ? "" : "#" + o.rub) },
      { id: "devis", icone: "devis", lib: "Devis", href: "./index.html#devis", cls: "mj-large" + (o.rub === "devis" ? " actif" : "") },
      { id: "entretien", icone: "entretien", lib: "Entretien", href: "./index.html#entretien", cls: "mj-large" + (o.rub === "entretien" ? " actif" : "") },
      { id: "documents", icone: "docs", lib: "En cours", href: "./index.html#documents", cls: "mj-large" },
      { id: "form", icone: "form", lib: "Formulaire", cls: "mj-petit", clic: function () { vue("form"); } },
      { id: "apercu", icone: "apercu", lib: "Aperçu", cls: "mj-petit", clic: function () { vue("apercu"); } },
      { id: "save", icone: "save", lib: "Enregistrer", cls: "principal mj-pousse", clic: function () { o.enregistrer(); } },
      { id: "pdf", icone: "pdf", lib: "PDF", libLarge: "Télécharger / Imprimer", cls: "second", clic: function () { vider(); o.pdf(); } }
    ]);
    document.querySelector('#mjnav [data-nav="pdf"]').setAttribute("title", "Télécharger / Imprimer");
    if (!large()) actif(b.getAttribute("data-vue"));

    var z = document.createElement("button");
    z.type = "button"; z.id = "mjzoom";
    function libZoom() { z.innerHTML = svg("loupe") + "<span>" + (agrandi ? "Page entière" : "Agrandir") + "</span>"; }
    z.onclick = function () { agrandi = !agrandi; libZoom(); ajuster(); if (!agrandi && wrap) wrap.scrollLeft = 0; };
    libZoom();
    b.appendChild(z);

    if (wrap && window.ResizeObserver) new ResizeObserver(ajuster).observe(wrap);
    window.addEventListener("resize", ajuster);
    ajuster();

    // Clavier du téléphone réellement ouvert (la hauteur visible a nettement diminué) :
    // on masque la barre du bas pour laisser la place au champ. Elle revient dès que le clavier se ferme.
    var hauteurs = {};
    function champTexte(el) { return el && el.matches && el.matches("input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]), textarea"); }
    function clavier() {
      var vv = window.visualViewport;
      if (!vv) return;
      var sens = screen.width > screen.height ? "l" : "p", h = Math.min(vv.height, window.innerHeight);
      hauteurs[sens] = Math.max(hauteurs[sens] || 0, window.innerHeight, vv.height);
      b.classList.toggle("mj-clavier", !large() && champTexte(document.activeElement) && h < hauteurs[sens] - 140);
    }
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", clavier);
      window.addEventListener("resize", clavier);
      document.addEventListener("focusin", function () { setTimeout(clavier, 60); setTimeout(clavier, 400); });
      document.addEventListener("focusout", function () { setTimeout(clavier, 60); });
      clavier();
    }
    gen = { vue: vue, ajuster: ajuster };
    return gen;
  }

  /* ---------- Mode sans réseau : les pages s'ouvrent depuis l'appareil, la mise à jour se fait en arrière-plan ---------- */
  var majVue = false;
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
    navigator.serviceWorker.addEventListener("message", function (e) {
      if (!e.data || e.data.type !== "mj-maj" || majVue) return;
      majVue = true;
      toast("Une nouvelle version de l'application est prête.", "Recharger", function () { location.reload(); });
    });
  }

  window.MJUI = {
    nav: nav, actif: actif, toast: toast, planifier: planifier, vider: vider, poser: poser,
    logo: logoUrl, logoData: logoData, generateur: generateur, large: large, svg: svg, esc: esc
  };
})();
