/* MJ Clim : mode sans réseau. Réseau d'abord, copie en mémoire si pas de connexion. */
const VERSION = "mjclim-v5";
const FICHIERS = ["./","index.html","devis-murale.html","devis-gainable.html","devis-pompe.html","contrat-entretien.html","carnet-entretien.html","mjclim-sync.js","qrcode.js","manifest.webmanifest","icons/logo.png","icons/icon-192.png","icons/icon-512.png","icons/icon-180.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FICHIERS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(fetch(r).then(res => { const copie = res.clone(); caches.open(VERSION).then(c => c.put(r, copie)); return res; })
    .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match("index.html"))));
});
