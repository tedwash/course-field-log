// Keeps the field log and 3D pages on the phone so they open without signal.
// Pages: newest first, the saved copy after 4 seconds or offline. Files with ?v= never change, so the saved copy is used.
const C = "course-site-1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== C && /^(field-log|course-site)-/.test(n)).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url), own = u.origin === location.origin, font = /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (e.request.method !== "GET" || !(own || font)) return;
  const key = e.request.mode === "navigate" ? u.origin + u.pathname : e.request.url, fixed = font || u.searchParams.has("v") || u.pathname.endsWith("three.min.js");
  const net = () => fetch(fixed ? e.request : e.request.mode === "navigate" ? new Request(e.request.url, { redirect: "manual", cache: "no-cache" }) : new Request(e.request, { cache: "no-cache" })).then(r => {
    if (r.ok || r.type === "opaque") {
      const copy = r.clone();
      e.waitUntil(caches.open(C).then(async c => {
        await c.put(key, copy);
        if (own && u.searchParams.has("v")) for (const old of await c.keys()) { const o = new URL(old.url); if (o.pathname === u.pathname && o.search !== u.search) await c.delete(old); }
      }).catch(() => {}));
    }
    return r;
  });
  e.respondWith((async () => {
    const saved = await caches.match(key);
    if (saved && fixed) return saved;
    if (!saved) return net();
    return Promise.race([net(), new Promise((_, no) => setTimeout(no, 4000))]).catch(() => saved);
  })());
});
