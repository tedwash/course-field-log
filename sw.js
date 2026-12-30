// Keeps the course pages on the phone so they open without signal.
// Pages: newest first, the saved copy after 4 seconds or offline. Files with ?v= never change, so the saved copy is used.
// Behind a login (scripts/site/cloud) an expired one answers with a way to the sign-in page. That is never kept: a page is passed on
// to the browser, which goes and signs in, and a file falls back to the saved copy. The photo backup and the login itself are left alone.
const C = "course-site-1", HOME = new URL("./", location).pathname;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== C && /^(field-log|course-site)-/.test(n)).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url), own = u.origin === location.origin, font = /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname), page = e.request.mode === "navigate";
  if (e.request.method !== "GET" || !(own || font)) return;
  if (own && (u.pathname.startsWith(HOME + "api/") || u.pathname.startsWith("/cdn-cgi/"))) return;
  const key = page ? u.origin + u.pathname : e.request.url, fixed = font || u.searchParams.has("v") || u.pathname.endsWith("three.min.js");
  // really this file, and not something it was sent on to
  const real = r => font ? r.ok || r.type === "opaque" : r.ok && r.type === "basic" && !r.redirected;
  const net = saved => fetch(page ? new Request(e.request.url, { redirect: "manual", cache: "no-cache" }) : fixed ? e.request : new Request(e.request, { cache: "no-cache" })).then(r => {
    if (real(r)) {
      const copy = r.clone();
      e.waitUntil(caches.open(C).then(async c => {
        await c.put(key, copy);
        if (own && u.searchParams.has("v")) for (const old of await c.keys()) { const o = new URL(old.url); if (o.pathname === u.pathname && o.search !== u.search) await c.delete(old); }
      }).catch(() => {}));
      return r;
    }
    if (saved && (page ? r.status === 429 || r.status >= 500 : r.status !== 404)) return saved;      // the server is in trouble, or the login has run out
    return own && !page && r.type === "opaque" ? Response.error() : r;                                 // a sign-in page is not a script
  });
  e.respondWith((async () => {
    const saved = await caches.match(key);
    if (saved && fixed) return saved;
    if (!saved) return net();
    return Promise.race([net(saved), new Promise((_, no) => setTimeout(no, 4000))]).catch(() => saved);
  })());
});
