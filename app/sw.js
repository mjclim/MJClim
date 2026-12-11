/* MJ Clim : mode sans réseau.
   Les pages s'ouvrent tout de suite depuis la copie gardée sur l'appareil ; en arrière-plan, la version
   en ligne est vérifiée et la copie mise à jour. Si une page a changé, l'application propose de recharger.
   Seuls les fichiers de l'application passent par ici : les échanges avec GitHub (cloud) ne sont jamais gardés. */
const VERSION = "mjclim-v6";
const FICHIERS = ["./","index.html","devis-murale.html","devis-gainable.html","devis-pompe.html","contrat-entretien.html","carnet-entretien.html","mjclim-app.css","mjclim-ui.js","mjclim-sync.js","qrcode.js","manifest.webmanifest","icons/logo.png","icons/icon-192.png","icons/icon-512.png","icons/icon-180.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => Promise.all(FICHIERS.map(f => fetch(f, { cache: "reload" }).then(r => { if (r.ok) return c.put(new URL(f, self.registration.scope).href, r); }).catch(() => {}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const empreinte = r => r.headers.get("etag") || r.headers.get("last-modified") || r.headers.get("content-length") || "";
function prevenir() {
  self.clients.matchAll({ type: "window" }).then(cs => cs.forEach(c => c.postMessage({ type: "mj-maj" })));
}

self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  const cle = u.origin + u.pathname;            // sans « ?brouillon=… » : une seule copie par page
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const copie = await cache.match(cle);
    const reseau = fetch(cle, { cache: "no-cache" }).then(async res => {
      if (res && res.ok && !res.redirected) {
        const change = copie && empreinte(copie) && empreinte(res) && empreinte(copie) !== empreinte(res);
        await cache.put(cle, res.clone());
        if (change) prevenir();
      }
      return res;
    });
    if (copie) { e.waitUntil(reseau.catch(() => {})); return copie; }
    try { return await reseau; }
    catch (err) {
      const accueil = r.mode === "navigate" ? await cache.match(new URL("index.html", self.registration.scope).href) : null;
      return accueil || Response.error();
    }
  })());
});
