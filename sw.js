// Keeps the last loaded page and its font on the phone, so it opens without signal. Online, the newest page wins.
const C = "field-log-1";
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.add("./"))); });
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const page = e.request.mode === "navigate", font = /fonts\.(googleapis|gstatic)\.com$/.test(new URL(e.request.url).hostname);
  if (!page && !font) return;
  const key = page ? "./" : e.request;
  const net = Promise.race([fetch(e.request), new Promise((_, no) => setTimeout(no, 4000))]).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(C).then(c => c.put(key, copy))); }
    return r;
  });
  e.respondWith(net.catch(async () => (await caches.match(key)) || Response.error()));
});
