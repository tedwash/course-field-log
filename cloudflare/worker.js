// The site on Cloudflare: gives out the pages, and keeps a copy of the photos taken in the editor. Copied to the site by
// scripts/site/cloud.py; change it in course-builder (scripts/site/cloud), not in the site folder.
// Cloudflare Access stands in front and does the sign-in. Every request is checked here again, so that the site stays shut
// when Access is switched off by mistake or not set up yet. Settings (Worker > Settings > Variables and Secrets):
//   ACCESS_TEAM  https://<team name>.cloudflareaccess.com
//   ACCESS_AUD   the Application Audience (AUD) tag; several with commas between them
//   PHOTOS       the KV namespace, key <course>/<photo id>
const COURSE = /^[a-z][a-z0-9_]{0,39}$/, PHOTO = /^[a-z0-9]{4,16}$/, MOST = 3e6;
export const names = () => ({ COURSE, PHOTO });      // for the tests. Cloudflare lets this file hand out functions only

const say = (status, error, more = {}) => new Response(JSON.stringify({ error, ...more }) + "\n", { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const give = data => new Response(JSON.stringify(data) + "\n", { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

// ---- who is asking
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const part = s => JSON.parse(new TextDecoder().decode(bytes(s)));
let keys = new Map(), from = "", got = 0;
async function key(team, kid) {
  const now = Date.now();
  if (from !== team || now - got > 3600e3 || (!keys.has(kid) && now - got > 60e3)) {      // Cloudflare changes its keys now and then
    const r = await fetch(team + "/cdn-cgi/access/certs");
    if (!r.ok) throw Error("no keys");
    const fresh = new Map();
    for (const k of (await r.json()).keys || []) if (k.kty === "RSA") fresh.set(k.kid, await crypto.subtle.importKey("jwk", { kty: k.kty, n: k.n, e: k.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    keys = fresh; from = team; got = now;
  }
  return keys.get(kid);
}
/** {claims} of a good Access token, or {status, error}: signature, audience, issuer and times all have to be right. */
export async function signedIn(request, env, now = Date.now() / 1000) {
  const team = String(env.ACCESS_TEAM || "").trim().replace(/\/+$/, ""), auds = String(env.ACCESS_AUD || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!/^https?:\/\/[^/]+$/.test(team) || !auds.length) return { status: 503, error: "sign-in is not set up" };
  const token = request.headers.get("cf-access-jwt-assertion"), no = { status: 403, error: "sign in first" };
  if (!token) return no;
  let head, claims, sign, k; const p = token.split(".");
  try { if (p.length !== 3) return no; head = part(p[0]); claims = part(p[1]); sign = bytes(p[2]); } catch { return no; }
  if (head?.alg !== "RS256" || typeof head.kid !== "string" || !claims || typeof claims !== "object") return no;
  try { k = await key(team, head.kid); } catch { return { status: 503, error: "the sign-in can't be checked right now" }; }
  if (!k || !await crypto.subtle.verify("RSASSA-PKCS1-v1_5", k, sign, new TextEncoder().encode(p[0] + "." + p[1]))) return no;
  if (claims.iss !== team || ![].concat(claims.aud).some(a => auds.includes(a))) return no;
  if (!(typeof claims.exp === "number" && claims.exp > now) || (claims.nbf !== undefined && !(claims.nbf <= now + 60))) return no;
  return { claims };
}

// ---- the photos
const trouble = e => {
  const m = String(e?.message || e); console.error("KV:", m);
  if (/storage|namespace.*(full|size)/i.test(m)) return say(507, "storage-full");
  if (/limit exceeded|too many requests|\b429\b/i.test(m)) return say(429, /day|daily/i.test(m) ? "daily-limit" : "too-fast");
  return say(503, "storage-trouble");
};
const hex = b => [...new Uint8Array(b)].map(v => v.toString(16).padStart(2, "0")).join("");
async function put(request, env, name) {
  if (!(+request.headers.get("content-length") > 0)) return say(411, "no-length");
  if (+request.headers.get("content-length") > MOST) return say(413, "too-big", { most: MOST });
  const body = await request.arrayBuffer(), b = new Uint8Array(body, 0, Math.min(3, body.byteLength));
  if (body.byteLength > MOST) return say(413, "too-big", { most: MOST });
  if (body.byteLength < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return say(415, "not-a-jpeg");
  const sha = hex(await crypto.subtle.digest("SHA-256", body)), was = await env.PHOTOS.getWithMetadata(name, "stream");
  if (was.value) { await was.value.cancel(); return was.metadata?.sha === sha ? give({ stored: true, already: true }) : say(409, "id-taken"); }      // never written over
  await env.PHOTOS.put(name, body, { metadata: { sha, size: body.byteLength, at: new Date().toISOString() } });
  return give({ stored: true });
}
async function list(env, course) {
  const ids = []; let cursor;
  do {
    const l = await env.PHOTOS.list({ prefix: course + "/", ...(cursor ? { cursor } : {}) });
    for (const k of l.keys) { const id = k.name.slice(course.length + 1); if (PHOTO.test(id)) ids.push(id); }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return give({ course, ids });
}
async function api(request, env, path, claims) {
  if (path === "/api/status.json") return request.method === "GET" ? give({ photos: !!env.PHOTOS }) : say(405, "not-allowed");      // the plain file of that name says false
  const m = /^\/api\/photos\/([^/]+)(?:\/([^/]+)\.jpg)?$/.exec(path);
  if (!m || !COURSE.test(m[1]) || (m[2] !== undefined && !PHOTO.test(m[2]))) return say(404, "no-such-thing");
  if (!env.PHOTOS) return say(503, "no-photo-storage");
  try {
    if (m[2] === undefined) return request.method === "GET" ? await list(env, m[1]) : say(405, "not-allowed");
    const name = m[1] + "/" + m[2];
    if (request.method === "PUT") return claims.email ? await put(request, env, name) : say(403, "read-only");      // the PC's service token has no email: it only reads
    if (request.method !== "GET") return say(405, "not-allowed");
    const p = await env.PHOTOS.get(name, "stream");
    return p ? new Response(p, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } }) : say(404, "no-photo");
  } catch (e) { return trouble(e); }
}

export default {
  async fetch(request, env) {
    const who = await signedIn(request, env);
    if (!who.claims) return say(who.status, who.error);
    const path = new URL(request.url).pathname;
    return path === "/api" || path.startsWith("/api/") ? api(request, env, path, who.claims) : env.ASSETS.fetch(request);
  },
};
