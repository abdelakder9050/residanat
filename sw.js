/* Hors connexion : on prend toujours la version en ligne si possible (mises à jour immédiates),
   sinon la dernière version gardée sur l'appareil. Les données (Firebase) ne passent jamais par ici. */
var CACHE = "res27-app-v1";
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function (e) {
  var r = e.request;
  if (r.method !== "GET") return;
  var u = new URL(r.url);
  var same = u.origin === self.location.origin, font = /(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!same && !font) return;
  e.respondWith(fetch(r).then(function (res) {
    if (res && (res.ok || res.type === "opaque")) { var cp = res.clone(); caches.open(CACHE).then(function (c) { c.put(r, cp); }); }
    return res;
  }).catch(function () {
    return caches.match(r).then(function (m) {
      if (m) return m;
      if (r.mode === "navigate") return caches.match(new URL("./", self.location.href).href).then(function (x) { return x || caches.match(new URL("index.html", self.location.href).href); });
      return Response.error();
    });
  }));
});
