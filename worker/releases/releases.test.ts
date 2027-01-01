import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { hashPassword } from "better-auth/crypto";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import worker from "../index";
import type { Env } from "../env";
import { releaseContract, releaseSha256, sharedAlphaTabKey, type ReleaseManifest } from "../../src/shared/release-channels";
import { extendedVerification, readAdminReleaseCatalog } from "./catalog";
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const digest = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), b => b.toString(16).padStart(2, "0")).join("");
const call = async (path: string, init?: RequestInit, bindings: Partial<Pick<Env, "DB" | "FRONTEND_RELEASES">> = {}) => {
  const context = createExecutionContext();
  const response = await worker.fetch(new Request(`https://same-page.test${path}`, init), { ...env, ...bindings, RELEASE_CHANNELS_ENABLED: "true" }, context);
  await waitOnExecutionContext(context); return response;
};
async function release(id: string, ready = 1, identity: { buildId: string; version?: string } | null = { buildId: id, version: id === A ? "v26.10.22.1200" : "v26.10.22.1530" }) {
  const html = `<meta name="same-page-build-id" content="${id}">`;
  const files: Record<string, { sha256: string; bytes: number; contentType: string }> = { "index.html": { sha256: await digest(html), bytes: html.length, contentType: "text/html" }, "app.js": { sha256: await digest(id), bytes: id.length, contentType: "text/javascript" }, "sw.js": { sha256: await digest(id), bytes: id.length, contentType: "text/javascript" } };
  // Stable A predates the scope migration. Beta and later builds use /app/.
  if (id !== A) files["app-scope.json"] = { ...files["app.js"], contentType: "application/json" };
  const build = identity ? JSON.stringify(identity) : null;
  if (build) files["build.json"] = { sha256: await digest(build), bytes: build.length, contentType: "application/json" };
  const sealed = JSON.stringify({ probeDigest: "0".repeat(64), storageDigest: "0".repeat(64), buildId: id, contract: releaseContract, files });
  for (const [name,entry] of Object.entries(files)) await env.FRONTEND_RELEASES!.put(`releases/${id}/${name}`, name === "index.html" ? html : name === "build.json" ? build! : id, {customMetadata: {sha256: entry.sha256}});
  await env.FRONTEND_RELEASES!.put(`releases/${id}/sealed.json`, sealed);
  await env.DB.prepare("INSERT INTO frontend_releases VALUES(?,?,?,?,?)").bind(id,await digest(sealed),releaseContract,Date.now(),ready).run();
}
beforeEach(async () => {
  await env.DB.batch(["DELETE FROM release_promotions", "DELETE FROM release_channels", "DELETE FROM release_compatibility", "DELETE FROM release_verification", "DELETE FROM frontend_releases", "DELETE FROM product_administrators"].map(s=>env.DB.prepare(s)));
  for (const o of (await env.FRONTEND_RELEASES!.list()).objects) await env.FRONTEND_RELEASES!.delete(o.key);
  await release(A); await release(B);
  await env.DB.prepare("INSERT INTO release_channels VALUES(1,?,?,1)").bind(A,B).run();
});
it("serves executable website assets after S3 normalizes R2 metadata keys", async () => {
  for (const [file, type] of [["entry.js", "text/javascript"], ["entry.css", "text/css"]]) {
    await env.FRONTEND_RELEASES!.put("public-intro/site/assets/" + file, "asset", {
      httpMetadata: { contentType: type }, customMetadata: { contenttype: type },
    });
    const response = await call("/site/assets/" + file);
    expect(response.headers.get("Content-Type")).toBe(type);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  }
});

it("keeps discovery on public pages and private responses out of search", async () => {
  const key = "public-intro/site/index.html";
  await env.FRONTEND_RELEASES!.put(key, "legacy");
  expect(await (await call("/faq")).text()).toBe("legacy");
  expect((await call("/zh/")).status).toBe(503);
  await env.FRONTEND_RELEASES!.put(key, "<h1>SamePage</h1>", { customMetadata: { pages: A } });
  await env.FRONTEND_RELEASES!.put(`public-intro/site/pages/${A}/zh.txt`, '<html lang="zh-Hans"><title>简体中文</title><div id="root"><h1>合唱</h1></div></html>');
  const home = await call("/zh/?source=test");
  expect(home.headers.has("X-Robots-Tag")).toBe(false);
  expect(await home.text()).toBe('<html lang="zh-Hans"><title>简体中文</title><div id="root"><h1>合唱</h1></div></html>');
  const etag = home.headers.get("ETag")!;
  const head = await call("/zh/", { method: "HEAD" });
  expect(head.headers.get("ETag")).toBe(etag);
  expect(head.body).toBeNull();
  expect((await call("/zh/", { headers: { "If-None-Match": etag } })).status).toBe(304);
  expect(await (await call("/", { headers: { "If-None-Match": etag } })).text()).toContain("SamePage");
  expect((await call("/zh/missing")).status).toBe(404);
  expect(await (await call("/robots.txt")).text()).toContain("Sitemap: https://samepage.clyapps.com/sitemap.xml");
  const sitemap = await (await call("/sitemap.xml")).text();
  for (const path of ["/zh/", "/help", "/faq"]) expect(sitemap).toContain(path + "</loc>");
  expect(sitemap).not.toContain("/en/");
  for (const path of ["/en", "/en/"]) {
    const alias = await call(path + "?source=test");
    expect(alias.status).toBe(308);
    expect(alias.headers.get("Location")).toBe("/?source=test");
  }
  expect(sitemap).not.toMatch(/\/(app|choirs|api|sample)\b/);
  for (const path of ["/app/drives", "/choirs/deep", "/api/auth/get-session", "/?join=1"]) {
    expect((await call(path)).headers.get("X-Robots-Tag")).toContain("noindex");
  }
});

it("checks website, public media and legacy asset metadata without opening their bodies", async ({ onTestFinished }) => {
  const bucket = env.FRONTEND_RELEASES!;
  const hash = await digest("asset");
  const get = vi.spyOn(bucket, "get");
  onTestFinished(() => { get.mockRestore(); });
  for (const [path, key, type] of [
    ["/site/assets/site.js", "public-intro/site/assets/site.js", "text/javascript"],
    [`/api/public-intro/v1/media/${hash}.webp`, `public-intro/v1/media/${hash}.webp`, "image/webp"],
    ["/assets/legacy.js", "legacy/assets/legacy.js", "text/javascript"],
  ]) {
    await bucket.put(key, "asset", { customMetadata: { sha256: hash, contentType: type } });
    const head = await call(path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Type")).toBe(type);
    expect(head.body).toBeNull();
    expect(get.mock.calls.map(([name]) => name)).not.toContain(key);
    expect(new Uint8Array(await (await call(path)).arrayBuffer())).toEqual(new TextEncoder().encode("asset"));
  }
});

it("keeps cold navigation stable while beta advances and selects one matching SW", async () => {
  expect((await call("/")).status).toBe(503);
  await env.FRONTEND_RELEASES!.put("public-intro/site/index.html", "website");
  const home = await call("/");
  expect(await home.text()).toBe("website");
  expect(home.headers.get("permissions-policy")).toBe("camera=(), geolocation=(), microphone=()");
  expect(await (await call("/choirs/deep")).text()).toContain(A);
  await release(C); await env.DB.prepare("UPDATE release_channels SET beta=?,revision=2").bind(C).run();
  expect(await (await call("/app")).text()).toContain(A);
  const intent = crypto.randomUUID();
  const beta = await call("/app/sw.js",{headers:{Cookie:`same-page-channel=beta.${intent}`}});
  expect(beta.headers.get("service-worker-allowed")).toBe("/app/");
  expect(await beta.text()).toBe(C);expect(beta.headers.get("cache-control")).toBe("private, no-store");
  expect((await call("/app")).headers.get("cache-control")).toBe("private, no-store");
  const target = await (await call("/api/client-release",{headers:{Cookie:`same-page-channel=beta.${intent}`}})).json();
  expect(target).toMatchObject({channel:"beta",target:C,intent});
});

function trackedDatabase() {
  const queryConstraints: string[] = [];
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "withSession") return (constraint?: string) => {
        const session = db.withSession(constraint);
        return new Proxy(session, {
          get(target, method) {
            if (method === "prepare") return (sql: string) => {
              queryConstraints.push(constraint ?? "");
              return target.prepare(sql);
            };
            const value = Reflect.get(target, method);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      };
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  return { DB, queryConstraints };
}

it("uses one primary D1 lookup per current channel request", async () => {
  await storageBaseline(A);
  const { DB, queryConstraints } = trackedDatabase();
  const intent = crypto.randomUUID();
  const selectBeta = {
    method: "POST",
    headers: { Origin: "https://same-page.test", "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "beta", intent }),
  };
  const beta = { headers: { Cookie: `same-page-channel=beta.${intent}` } };
  for (const [path, status, init] of [
    ["/app", 200],
    ["/app/sw.js", 200, beta],
    ["/api/client-release", 200, beta],
    ["/api/client-release", 204, selectBeta],
    ["/api/release-storage-baseline", 200, beta],
  ] as const) {
    queryConstraints.length = 0;
    const response = await call(path, init, { DB });
    expect(response.status, path).toBe(status);
    expect.soft(queryConstraints, `${init && "method" in init ? init.method : "GET"} ${path}`).toEqual(["first-primary"]);
    await response.text();
  }
});
it("allows a same-origin camera prompt only on the public join page, not the shared PWA shell", async () => {
  expect((await call("/?join=1")).headers.get("permissions-policy")).toBe("camera=(self), geolocation=(), microphone=(self)");
  for (const path of ["/app", "/?join=0", "/?join=1&join=1", "/login?join=1", "/choirs/deep/sight-singing", `/_releases/${A}/index.html`]) {
    expect((await call(path)).headers.get("permissions-policy")).toBe("camera=(), geolocation=(), microphone=(self)");
  }
  for (const path of ["/sw.js", `/_releases/${A}/app.js`, "/missing.js"]) {
    expect((await call(path)).headers.get("permissions-policy")).toBe("camera=(), geolocation=(), microphone=()");
  }
});

it("never substitutes HTML for missing immutable resources or changes bytes based on cookies", async () => {
  const path = `/_releases/${A}/app.js`;
  expect(await (await call(path,{headers:{Cookie:`same-page-channel=beta.${crypto.randomUUID()}`}})).text()).toBe(A);
  expect((await call(path)).headers.get("cache-control")).toContain("immutable");
  expect((await call(`/_releases/${A}/missing.js`)).status).toBe(404);
  expect((await call("/missing.js")).status).toBe(404);
  expect((await call("/api/missing")).headers.get("content-type")).toContain("json");
});
it("retains archived third-party resources while bridge routing is disabled", async () => {
  const file = 'third-party/alphatab/legacy-core.js', bytes = 'supported legacy decoder';
  await env.FRONTEND_RELEASES!.put(`legacy/${file}`, bytes, { customMetadata: { sha256: await digest(bytes), contentType: 'text/javascript' } });
  const bridgeCall = async (path: string, method = 'GET') => {
    const context = createExecutionContext();
    const response = await worker.fetch(new Request(`https://same-page.test/${path}`, { method }), {
      ...env, RELEASE_CHANNELS_ENABLED: 'false',
      // The static service's SPA fallback must not become a legacy script.
      ASSETS: {
        fetch: async () => new Response('<html>current shell</html>', { headers: { 'Content-Type': 'text/html', 'Permissions-Policy': 'camera=(), geolocation=(), microphone=()' } }),
        connect: () => { throw new Error('Static assets cannot open sockets'); },
      },
    }, context);
    await waitOnExecutionContext(context);
    return response;
  };
  expect((await bridgeCall('choirs/deep')).headers.get('location')).toBe('/app/choirs/deep');
  const shell = await bridgeCall('app/choirs/deep');
  expect(shell.headers.get('permissions-policy')).toBe('camera=(), geolocation=(), microphone=(self)');
  expect((await bridgeCall('app/?join=1')).headers.get('permissions-policy')).toBe('camera=(self), geolocation=(), microphone=(self)');
  const response = await bridgeCall(file);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/javascript');
  expect(response.headers.get('cache-control')).toContain('immutable');
  expect(await response.text()).toBe(bytes);
  const head = await bridgeCall(file, 'HEAD');
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
  expect((await bridgeCall('third-party/alphatab/missing.js')).status).toBe(404);
});
it("allows fixed staged verification but never selects it through a pointer", async () => {
  await release(C,0);
  expect((await call(`/_releases/${C}/app.js`)).status).toBe(200);
  await env.DB.prepare("UPDATE release_channels SET beta=?").bind(C).run();
  expect((await call("/app/sw.js",{headers:{Cookie:`same-page-channel=beta.${crypto.randomUUID()}`}})).status).toBe(404);
  expect((await call("/api/client-release",{headers:{Cookie:`same-page-channel=beta.${crypto.randomUUID()}`}})).status).toBe(503);
  const selection = await call("/api/client-release", {
    method: "POST",
    headers: { Origin: "https://same-page.test", "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "beta", intent: crypto.randomUUID() }),
  });
  expect(selection.status).toBe(503);
  expect(selection.headers.has("set-cookie")).toBe(false);
});
it("requires same-origin explicit selection with a durable separate cookie", async () => {
  const body=JSON.stringify({channel:"beta",intent:crypto.randomUUID()});
  expect((await call("/api/client-release",{method:"POST",body})).status).toBe(403);
  const r=await call("/api/client-release",{method:"POST",headers:{Origin:"https://same-page.test","Content-Type":"application/json"},body});
  expect(r.status).toBe(204);expect(r.headers.get("set-cookie")).toMatch(/Secure; HttpOnly; SameSite=Lax; Max-Age=31536000/);
});
it("fails closed for a missing or corrupt stable release",async()=>{
  await env.FRONTEND_RELEASES!.put(`releases/${A}/sealed.json`,"{}");
  expect((await call("/app")).status).toBe(404);
  expect((await call("/api/client-release")).status).toBe(503);
  await env.DB.prepare("DELETE FROM release_channels").run();
  expect((await call("/app")).status).toBe(503);
});
it("uses a single SQL operation to reject stale promotions and recheck product admin authority",async()=>{
  const id=crypto.randomUUID(),session=crypto.randomUUID(),now=Date.now();
  await env.DB.prepare("INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,'release','release@example.test',1,?,?)").bind(id,now,now).run();
  await env.DB.prepare("INSERT INTO session(id,token,user_id,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?)").bind(session,crypto.randomUUID(),id,now+60000,now,now).run();
  const promote=()=>env.DB.prepare("INSERT INTO release_promotions VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,session,B,1,A,Date.now()).run();
  await env.DB.prepare("INSERT INTO release_compatibility VALUES(?,?,?,?,?)").bind(B,A,"c".repeat(64),"c".repeat(64),"d".repeat(64)).run();
  await expect(promote()).rejects.toThrow("release_forbidden");
  await env.DB.prepare("INSERT INTO product_administrators VALUES(?)").bind(id).run();
  await promote();expect(await env.DB.prepare("SELECT stable,revision FROM release_channels").first()).toEqual({stable:B,revision:2});
  await expect(promote()).rejects.toThrow();
  expect((await env.DB.prepare("SELECT * FROM release_promotions").all()).results).toHaveLength(1);
  await env.DB.prepare("DELETE FROM user WHERE id=?").bind(id).run();
});
it("rejects different bytes for every immutable key including the claim and seal",async()=>{
  const bucket=env.FRONTEND_RELEASES!;
  await bucket.put("claim-probe","A", {onlyIf:{etagDoesNotMatch:"*"}});
  expect(await bucket.put("claim-probe","B", {onlyIf:{etagDoesNotMatch:"*"}})).toBeNull();
  expect(await(await bucket.get("claim-probe"))!.text()).toBe("A");
});

it("reads only the sealed build version and tolerates legacy or invalid metadata", async () => {
  await release(C, 1, null);
  const mismatched = "d".repeat(40);
  await release(mismatched, 1, { buildId: A, version: "v26.10.22.1200" });
  const invalid = "e".repeat(40);
  await release(invalid, 1, { buildId: invalid, version: "invented-version" });
  const readVersions = async (stable: string, beta: string) => {
    await env.DB.prepare("UPDATE release_channels SET stable = ?, beta = ? WHERE id = 1").bind(stable, beta).run();
    return Object.fromEntries((await readAdminReleaseCatalog(env)).releases.map(({ buildId, version }) => [buildId, version]));
  };
  expect(await readVersions(A, B)).toEqual({ [A]: "v26.10.22.1200", [B]: "v26.10.22.1530" });
  expect(await readVersions(A, C)).toEqual({ [A]: "v26.10.22.1200", [C]: null });
  expect(await readVersions(mismatched, invalid)).toEqual({ [mismatched]: null, [invalid]: null });

  const sealKey = `releases/${A}/sealed.json`;
  const originalSeal = await (await env.FRONTEND_RELEASES!.get(sealKey))!.text();
  const wrongLength: ReleaseManifest = JSON.parse(originalSeal);
  wrongLength.files["build.json"].bytes += 1;
  const writeSeal = async (seal: string) => {
    await env.FRONTEND_RELEASES!.put(sealKey, seal);
    await env.DB.prepare("UPDATE frontend_releases SET manifest_digest = ? WHERE build_id = ?").bind(await digest(seal), A).run();
  };
  await writeSeal(JSON.stringify(wrongLength));
  expect(await readVersions(A, B)).toEqual({ [A]: null, [B]: "v26.10.22.1530" });
  await writeSeal(originalSeal);

  await env.FRONTEND_RELEASES!.put(`releases/${A}/build.json`, JSON.stringify({ buildId: A, version: "v26.10.22.1201" }));
  await env.FRONTEND_RELEASES!.put(`releases/${B}/sealed.json`, "{}");
  expect(await readVersions(A, B)).toEqual({ [A]: null, [B]: null });
});

it("reads advisory verification only for the matching release and immutable manifest", async () => {
  const row = await env.DB.prepare('SELECT manifest_digest FROM frontend_releases WHERE build_id=?').bind(B).first<{manifest_digest:string}>();
  await env.DB.prepare('INSERT INTO release_verification VALUES(?,?,?,?,?,?)').bind(B,row!.manifest_digest,123,1,'success',Date.now()).run();
  expect(await extendedVerification(env, B)).toMatchObject({ buildId: B, status: 'success', runId: 123 });
  expect(await extendedVerification(env, A)).toBeNull();
  await env.DB.prepare('UPDATE release_verification SET manifest_digest=? WHERE build_id=?').bind('f'.repeat(64),B).run();
  expect(await extendedVerification(env, B)).toBeNull();
  await env.DB.prepare('UPDATE release_verification SET manifest_digest=?,status=?,updated_at=? WHERE build_id=?').bind(row!.manifest_digest,'running',Date.now()-3600001,B).run();
  expect(await extendedVerification(env, B)).toBeNull();
});

it("uses product admin authority and retries exactly one audited promotion",async()=>{
  const user=crypto.randomUUID(),now=Date.now(),password='release-fixture-password';
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,'release','release-api@example.test',1,?,?)").bind(user,now,now),
    env.DB.prepare("INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES(?,?,'credential',?,?,?,?)").bind(crypto.randomUUID(),user,user,await hashPassword(password),now,now),
  ]);
  try {
    const login=await call('/api/auth/sign-in/email',{method:'POST',headers:{Origin:'https://same-page.test','Content-Type':'application/json'},body:JSON.stringify({email:'release-api@example.test',password})});
    expect(login.status).toBe(200);const cookie=login.headers.get('set-cookie')!.split(';')[0];
    const headers={Cookie:cookie,Origin:'https://same-page.test','Content-Type':'application/json'};
    expect((await call('/api/admin/releases',{headers})).status).toBe(403);
    await env.DB.prepare('INSERT INTO product_administrators VALUES(?)').bind(user).run();
    const candidate = await env.DB.prepare('SELECT manifest_digest FROM frontend_releases WHERE build_id=?').bind(B).first<{manifest_digest:string}>();
    await env.DB.prepare('INSERT INTO release_verification VALUES(?,?,?,?,?,?)').bind(B,candidate!.manifest_digest,123,1,'failure',Date.now()).run();
    const catalog = await call('/api/admin/releases', { headers });
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toMatchObject({ verification: { buildId:B, status:'failure', runId:123 }, storageCompatible:false, releases: expect.arrayContaining([
      expect.objectContaining({ buildId: A, version: 'v26.10.22.1200' }),
      expect.objectContaining({ buildId: B, version: 'v26.10.22.1530' }),
    ]) });
    const input={id:crypto.randomUUID(),expectedBeta:B,expectedRevision:1};
    const promote = (frontEndReleases = env.FRONTEND_RELEASES) =>
      call('/api/admin/releases/promote', { method: 'POST', headers, body: JSON.stringify(input) }, { FRONTEND_RELEASES: frontEndReleases });
    expect((await promote()).status).toBe(503); // A ready artifact alone is not a compatibility proof.
    const report=JSON.stringify({version:1,passed:true,stable:A,candidate:B,stableProbe:'0'.repeat(64),candidateProbe:'0'.repeat(64),engines:['chromium','webkit']});
    const reportKey = `compatibility/${B}/${A}.json`;
    await env.DB.prepare('INSERT INTO release_compatibility VALUES(?,?,?,?,?)').bind(B,A,'0'.repeat(64),'0'.repeat(64),await digest(report)).run();
    // Even a semantically identical report must match the recorded bytes.
    await env.FRONTEND_RELEASES!.put(reportKey, `${report}\n`);
    expect(await (await call('/api/admin/releases', { headers })).json()).toMatchObject({ storageCompatible: false });
    expect((await promote()).status).toBe(503);
    await env.FRONTEND_RELEASES!.put(reportKey, report);
    const sealedReads: string[] = [];
    const bucket = env.FRONTEND_RELEASES!;
    const FRONTEND_RELEASES = new Proxy(bucket, {
      get(target, property) {
        if (property === 'get') return (key: string) => {
          if (key.endsWith('/sealed.json')) sealedReads.push(key);
          return target.get(key);
        };
        return Reflect.get(target, property);
      },
    });
    const compatible = await call('/api/admin/releases', { headers }, { FRONTEND_RELEASES });
    expect(await compatible.json()).toMatchObject({ storageCompatible: true, releases: expect.arrayContaining([
      expect.objectContaining({ buildId: A, version: 'v26.10.22.1200' }),
      expect.objectContaining({ buildId: B, version: 'v26.10.22.1530' }),
    ]) });
    expect(sealedReads.sort()).toEqual([`releases/${A}/sealed.json`, `releases/${B}/sealed.json`]);
    sealedReads.length = 0;
    expect((await promote(FRONTEND_RELEASES)).status).toBe(204);
    expect(sealedReads.sort()).toEqual([`releases/${A}/sealed.json`, `releases/${B}/sealed.json`]);
    sealedReads.length = 0;
    expect((await promote(FRONTEND_RELEASES)).status).toBe(204);
    expect(sealedReads).toEqual([]);
    expect((await env.DB.prepare('SELECT * FROM release_promotions').all()).results).toHaveLength(1);
    const promoted = await (await call('/api/admin/releases', { headers })).json();
    expect(promoted).toMatchObject({ stable: B, beta: B, releases: expect.arrayContaining([
      expect.objectContaining({ buildId: A, version: 'v26.10.22.1200' }),
      expect.objectContaining({ buildId: B, version: 'v26.10.22.1530' }),
    ]), events: [expect.objectContaining({ previousStable: A, target: B })] });
    await env.FRONTEND_RELEASES!.delete(`releases/${A}/build.json`);
    const legacy = await call('/api/admin/releases', { headers });
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toMatchObject({ releases: expect.arrayContaining([expect.objectContaining({ buildId: A, version: null })]) });
    await env.DB.prepare('DELETE FROM product_administrators WHERE user_id=?').bind(user).run();
    expect((await promote()).status).toBe(403);
  }finally{await env.DB.prepare('DELETE FROM user WHERE id=?').bind(user).run()}
});

it('allows credential-free immutable reads only from the configured sibling origins', async () => {
  const context = createExecutionContext();
  const configured = { ...env, RELEASE_CHANNELS_ENABLED: 'true', CONNECTIONS_ENABLED: 'true', CONNECTION_PRIMARY_ORIGIN: 'https://same-page.test', CONNECTION_BACKUP_ORIGIN: 'https://backup.test' };
  for (const origin of ['https://backup.test', 'https://evil.test']) {
    const response = await worker.fetch(new Request(`https://same-page.test/_releases/${A}/app.js`, { headers: { Origin: origin } }), configured, context);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin === 'https://backup.test' ? origin : null);
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
    expect(await response.text()).toBe(A);
  }
  for (const path of ['/', '/sw.js', '/api/client-release']) {
    const response = await worker.fetch(new Request(`https://same-page.test${path}`, { headers: { Origin: 'https://backup.test' } }), configured, context);
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
  }
  await waitOnExecutionContext(context);
});

async function storageBaseline(id: string) {
  const probe = `export const sourceBuild = '${id}';`, storage = JSON.stringify({ contract: releaseContract });
  const object = await env.FRONTEND_RELEASES!.get(`releases/${id}/sealed.json`);
  const sealed = JSON.stringify({ ...await object!.json<Record<string, unknown>>(), probeDigest: await digest(probe), storageDigest: await digest(storage) });
  await env.FRONTEND_RELEASES!.put(`releases/${id}/storage-probe.js`, probe);
  await env.FRONTEND_RELEASES!.put(`releases/${id}/storage.json`, storage);
  await env.FRONTEND_RELEASES!.put(`releases/${id}/sealed.json`, sealed);
  await env.DB.prepare('UPDATE frontend_releases SET manifest_digest=? WHERE build_id=?').bind(await digest(sealed), id).run();
  return { probe, storage };
}

it('serves only current stable storage bytes, following promotion without copying objects', async () => {
  const a = await storageBaseline(A), b = await storageBaseline(B);
  const before = (await env.FRONTEND_RELEASES!.list()).objects.map(object => object.key);
  const response = await call('/api/release-storage-baseline', { headers: { Cookie: `same-page-channel=beta.${crypto.randomUUID()}` } });
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({ version: 1, buildId: A, ...a, probeDigest: await digest(a.probe), storageDigest: await digest(a.storage) });
  await env.DB.prepare('UPDATE release_channels SET stable=?,revision=2').bind(B).run();
  expect(await (await call('/api/release-storage-baseline')).json()).toMatchObject({ buildId: B, ...b });
  expect((await env.FRONTEND_RELEASES!.list()).objects.map(object => object.key)).toEqual(before);
  expect((await call(`/_releases/${A}/storage-probe.js`)).status).toBe(404);
  await expect((await call('/api/release-storage-baseline?buildId=' + A)).json()).resolves.toMatchObject({ buildId: B });
});

it('returns 503, not a bootstrap 404, for unavailable or corrupt stable baseline data', async () => {
  for (const file of ['sealed.json', 'storage.json', 'storage-probe.js']) {
    await storageBaseline(A);
    const original = await (await env.FRONTEND_RELEASES!.get(`releases/${A}/${file}`))!.text();
    await env.FRONTEND_RELEASES!.put(`releases/${A}/${file}`, 'tampered');
    expect((await call('/api/release-storage-baseline')).status).toBe(503);
    await env.FRONTEND_RELEASES!.put(`releases/${A}/${file}`, original);
  }
  await storageBaseline(A);
  await env.FRONTEND_RELEASES!.delete(`releases/${A}/storage-probe.js`);
  expect((await call('/api/release-storage-baseline')).status).toBe(503);
  await storageBaseline(A);
  await env.FRONTEND_RELEASES!.put(`releases/${A}/storage-probe.js`, 'x'.repeat(2 * 1024 * 1024 + 1));
  expect((await call('/api/release-storage-baseline')).status).toBe(503);
  await storageBaseline(A);
  await env.DB.prepare('UPDATE frontend_releases SET ready=0 WHERE build_id=?').bind(A).run();
  expect((await call('/api/release-storage-baseline')).status).toBe(503);
  await env.DB.prepare('UPDATE frontend_releases SET ready=1,manifest_digest=? WHERE build_id=?').bind('0'.repeat(64), A).run();
  expect((await call('/api/release-storage-baseline')).status).toBe(503);
  await env.DB.prepare('DELETE FROM release_channels').run();
  expect((await call('/api/release-storage-baseline')).status).toBe(503);
});

it("shares overlapping fixed seal reads, keeping authorization and target checks per request", async () => {
  const { DB, queryConstraints } = trackedDatabase();
  const path = `/_releases/${A}/app.js`;
  const seal = `releases/${A}/sealed.json`;
  const reads: string[] = [];
  let unblock!: () => void;
  let signal!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const started = new Promise<void>(resolve => { signal = resolve; });
  let held = false;
  const trackedBucket = () => new Proxy(env.FRONTEND_RELEASES!, {
    get(bucket, method) {
      if (method !== "get") return Reflect.get(bucket, method);
      return async (key: string) => {
        reads.push(key);
        const object = await bucket.get(key);
        if (key === seal && !held) {
          held = true;
          signal();
          await gate;
        }
        return object;
      };
    },
  });
  const FRONTEND_RELEASES = trackedBucket();
  const fetchFixed = () => call(path, {}, { DB, FRONTEND_RELEASES });
  const burst = Promise.all(Array.from({ length: 8 }, fetchFixed));
  await started;
  const original = await (await env.FRONTEND_RELEASES!.get(seal))!.text();
  // A different binding must read independently, even with identical D1 data.
  expect((await call(path, {}, { DB, FRONTEND_RELEASES: trackedBucket() })).status).toBe(200);
  const setDigest = (value: string) => env.DB.prepare("UPDATE frontend_releases SET manifest_digest=? WHERE build_id=?").bind(value, A).run();
  await setDigest("0".repeat(64));
  expect((await fetchFixed()).status).toBe(404);
  await setDigest(await digest(original));
  expect((await call(`/_releases/${C}/app.js`, {}, { DB, FRONTEND_RELEASES })).status).toBe(404);
  // A retired release can lose its seal while D1 and the target still exist.
  await env.DB.prepare("UPDATE release_channels SET stable=?,revision=revision+1").bind(B).run();
  await env.FRONTEND_RELEASES!.delete(seal);
  expect((await fetchFixed()).status).toBe(404);
  await env.DB.prepare("DELETE FROM frontend_releases WHERE build_id=?").bind(A).run();
  expect((await fetchFixed()).status).toBe(404);
  await release(A);
  await env.DB.prepare("UPDATE release_channels SET stable=?,revision=revision+1").bind(A).run();
  unblock();
  for (const response of await burst) expect(await response.text()).toBe(A);
  expect(queryConstraints).toEqual(Array(13).fill("first-primary"));
  expect(reads.filter(key => key.endsWith("/app.js"))).toHaveLength(9);
  expect(reads.filter(key => key === seal)).toHaveLength(4);

  // The old in-flight result must not populate the new revision.
  await env.FRONTEND_RELEASES!.delete(seal);
  expect((await fetchFixed()).status).toBe(404);
  await env.FRONTEND_RELEASES!.put(seal, "{}");
  expect((await fetchFixed()).status).toBe(404);
  await env.FRONTEND_RELEASES!.put(seal, original);
  expect((await fetchFixed()).status).toBe(200);
  await env.FRONTEND_RELEASES!.delete(`releases/${A}/app.js`);
  expect((await fetchFixed()).status).toBe(404);
  expect(reads.filter(key => key === seal)).toHaveLength(7);
  expect(reads.filter(key => key.endsWith("/app.js"))).toHaveLength(11);
  expect(queryConstraints).toHaveLength(17);
});

it("reuses verified current seals across serial files without extending expiry or hiding target failures", async () => {
  const { DB, queryConstraints } = trackedDatabase();
  const seal = `releases/${A}/sealed.json`;
  const reads: string[] = [];
  const FRONTEND_RELEASES = new Proxy(env.FRONTEND_RELEASES!, {
    get(bucket, method) {
      if (method !== "get") return Reflect.get(bucket, method);
      return (key: string) => {
        reads.push(key);
        return bucket.get(key);
      };
    },
  });
  const fetchFile = (file: string) => call(`/_releases/${A}/${file}`, {}, { DB, FRONTEND_RELEASES });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    for (let i = 0; i < 12; i++) {
      expect(await (await fetchFile("app.js")).text()).toBe(A);
      expect(await (await fetchFile("index.html")).text()).toContain(A);
    }
    expect(queryConstraints).toEqual(Array(24).fill("first-primary"));
    expect(reads.filter(key => key === seal)).toHaveLength(1);
    expect(reads.filter(key => key !== seal)).toHaveLength(24);
    await env.FRONTEND_RELEASES!.put(`releases/${A}/app.js`, B);
    expect((await fetchFile("app.js")).status).toBe(404);
    // Simulate out-of-band damage with no channel or digest change.
    await env.FRONTEND_RELEASES!.delete(seal);
    clock.mockReturnValue(now + 29_999);
    expect((await fetchFile("index.html")).status).toBe(200);
    expect(reads.filter(key => key === seal)).toHaveLength(1);
    clock.mockReturnValue(now + 30_000);
    expect((await fetchFile("index.html")).status).toBe(404);
    expect(reads.filter(key => key === seal)).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

it("invalidates warm fixed reads on fresh verification failures, digest changes, staging and retirement", async () => {
  const path = `/_releases/${A}/app.js`;
  const seal = `releases/${A}/sealed.json`;
  const bucket = env.FRONTEND_RELEASES!;
  const original = await (await bucket.get(seal))!.text();
  const restore = async () => {
    await bucket.put(seal, original);
    expect((await call(path)).status).toBe(200);
  };
  await restore();
  await bucket.put(seal, "{}");
  expect((await call("/api/client-release")).status).toBe(503);
  expect((await call(path)).status).toBe(404);
  await restore();
  const setDigest = (value: string) => env.DB.prepare("UPDATE frontend_releases SET manifest_digest=? WHERE build_id=?").bind(value, A).run();
  await setDigest("0".repeat(64));
  expect((await call(path)).status).toBe(404);
  await setDigest(await digest(original));
  await restore();
  await env.DB.prepare("UPDATE frontend_releases SET ready=0 WHERE build_id=?").bind(A).run();
  await bucket.delete(seal);
  expect((await call(path)).status).toBe(404);
  await env.DB.prepare("UPDATE frontend_releases SET ready=1 WHERE build_id=?").bind(A).run();
  await restore();
  await env.DB.prepare("UPDATE release_channels SET stable=?,revision=revision+1").bind(B).run();
  expect((await call(path)).status).toBe(200);
  await bucket.delete(seal);
  expect((await call(path)).status).toBe(404);
});

it("keeps copied and shared alphaTab downloads isolated across channel rollback", async () => {
  const digestBytes = async (response: Response) => releaseSha256(await response.arrayBuffer());
  const archiveHash = await digest("archive");
  const stem = `third-party/alphatab/${C}-${archiveHash}`;
  const parts = [
    [".tgz", "archive", "application/gzip"], [".json", "{}", "application/json"],
    ["-LICENSE.txt", "license", "text/plain"], ["-LICENSE.header.txt", "notices", "text/plain"],
  ];
  const bucket = env.FRONTEND_RELEASES!;
  for (const id of [A, B]) {
    const manifest = await (await bucket.get(`releases/${id}/sealed.json`))!.json<ReleaseManifest>();
    if (id === B) manifest.alphaTabSources = "shared-v1";
    for (const [suffix, body, contentType] of parts) {
      manifest.files[stem + suffix] = { bytes: body.length, sha256: await digest(body), contentType };
    }
    for (const [suffix, body] of parts) {
      const file = stem + suffix;
      const key = await sharedAlphaTabKey(manifest, file) ?? `releases/${id}/${file}`;
      await bucket.put(key, body, { customMetadata: { sha256: await digest(body) } });
    }
    const seal = JSON.stringify(manifest);
    await bucket.put(`releases/${id}/sealed.json`, seal);
    await env.DB.prepare("UPDATE frontend_releases SET manifest_digest=? WHERE build_id=?").bind(await digest(seal), id).run();
  }
  const beta = { headers: { Cookie: `same-page-channel=beta.${crypto.randomUUID()}` } };
  for (const [suffix, body, mime] of parts) {
    const path = "/" + stem + suffix;
    for (const [url, init, id] of [[path, {}, A], [path, beta, B], [`/_releases/${A}${path}`, {}, A], [`/_releases/${B}${path}`, {}, B]] as const) {
      const res = await call(url, init);
      expect(res.headers.get("X-Same-Page-Frontend")).toBe(id);
      expect(res.headers.get("Content-Type")).toBe(mime);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new TextEncoder().encode(body));
    }
  }
  const file = stem + ".tgz";
  const fixed = `/_releases/${B}/${file}`;
  const context = createExecutionContext();
  const backup = await worker.fetch(new Request("https://backup.test" + fixed, {
    headers: { Origin: "https://same-page.test" },
  }), { ...env, RELEASE_CHANNELS_ENABLED: "true", CONNECTIONS_ENABLED: "true",
    CONNECTION_PRIMARY_ORIGIN: "https://same-page.test", CONNECTION_BACKUP_ORIGIN: "https://backup.test" }, context);
  await waitOnExecutionContext(context);
  expect(backup.headers.get("Access-Control-Allow-Origin")).toBe("https://same-page.test");
  expect(await digestBytes(backup)).toBe(archiveHash);
  await env.DB.prepare("UPDATE release_channels SET beta=stable,revision=revision+1").run();
  expect((await call("/" + file, beta)).headers.get("X-Same-Page-Frontend")).toBe(A);
  expect((await call(fixed, { method: "HEAD" })).status).toBe(200);
  const manifest = await (await bucket.get(`releases/${B}/sealed.json`))!.json<ReleaseManifest>();
  const key = (await sharedAlphaTabKey(manifest, file))!;
  const metadata = { customMetadata: { sha256: archiveHash } };
  await bucket.put(`releases/${B}/${file}`, "archive", metadata);
  await bucket.put(key, "corrupt", metadata);
  expect((await call(fixed)).status).toBe(404);
  await bucket.delete(key);
  expect((await call(fixed)).status).toBe(404);
  expect(await digestBytes(await call(`/_releases/${A}/${file}`))).toBe(archiveHash);
});
