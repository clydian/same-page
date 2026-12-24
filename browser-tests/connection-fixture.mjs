import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { startStorageFixture } from './storage-fixture.mjs';

// Real HTTPS sibling hosts: no browser cookie jars or CORS responses are mocked.
// nip.io resolves these names to loopback; business data stays in local workerd.
export async function startConnectionFixture({ invite = false, nonMember = false, productAdmin = false, releaseChannels = false, backup2 = false } = {}) {
  const temporary = await mkdtemp(path.join(tmpdir(), 'same-page-connections-'));
  let fixture;
  const servers = [];
  const network = { directBroken: false, backupBroken: false, loseUploadResponse: false, loseRhythmReceipt: false, uploads: 0, traffic: [], admissionFaults: { direct: null, backup: null }, attachmentFault: null, readFault: null };
  function loseNextUploadResponse() {
    // Isolate the post-commit fault. Chromium can replay a POST on a stale
    // keep-alive socket before receiving any headers, even for a single XHR.
    for (const server of servers) server.closeIdleConnections();
    network.loseUploadResponse = true;
  }
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(temporary, 'key.pem'), '-out', path.join(temporary, 'cert.pem'), '-days', '1', '-subj', '/CN=*.127.0.0.1.nip.io'], { stdio: 'ignore' });
    const tls = { key: await readFile(path.join(temporary, 'key.pem')), cert: await readFile(path.join(temporary, 'cert.pem')) };
    const origins = {};
    for (const entry of ['direct', 'backup', ...(backup2 ? ['backup2'] : [])]) {
      const server = createServer(tls, async (request, response) => {
        if (!fixture || (entry === 'direct' ? network.directBroken : entry === 'backup' && network.backupBroken) && request.url.startsWith('/api/')) { response.destroy(); return; }
        const pathname = new URL(request.url, 'https://fixture.invalid').pathname;
        const admission = pathname.endsWith('/guest/session') && request.method === 'POST';
        const fault = admission ? network.admissionFaults[entry] : null;
        if (fault === 'headers') {
          const stalled = { path: request.url, method: request.method, closed: false };
          network.traffic.push(stalled);
          response.once('close', () => { stalled.closed = true; });
          request.resume();
          return;
        }
        const upload = pathname.endsWith('/scores') && request.method === 'POST';
        if (upload) network.uploads++;
        if (request.url.startsWith('/api/')) network.traffic.push({ path: request.url, method: request.method });
        try {
          const headers = { ...request.headers }; delete headers.host;
          const upstream = await fetch(fixture.origin + request.url, {
            method: request.method, headers, redirect: 'manual',
            ...(['GET', 'HEAD'].includes(request.method) ? {} : { body: Readable.toWeb(request), duplex: 'half' }),
          });
          if (upload && network.loseUploadResponse) {
            network.loseUploadResponse = false;
            if (upstream.status !== 201) throw new Error('fixture_upload_failed');
            network.createdScoreId = (await upstream.json()).score.id;
            // Flush the 201 and close cleanly with a deliberately short body.
            response.writeHead(201, { 'content-type': 'application/json', 'content-length': '1000', connection: 'close' });
            response.end('{"score":'); return;
          }
          const resultHeaders = Object.fromEntries(upstream.headers);
          // Background reads can refill the idle pool between opening the picker and sending the file.
          if (network.loseUploadResponse) resultHeaders.connection = 'close';
          delete resultHeaders['set-cookie']; delete resultHeaders['transfer-encoding'];
          if (resultHeaders['content-encoding']) { delete resultHeaders['content-encoding']; delete resultHeaders['content-length']; }
          if (network.loseRhythmReceipt && request.method === 'POST' && /\/rhythm\/questions\/[^/]+\/results$/.test(pathname) && upstream.status === 204) {
            network.loseRhythmReceipt = false;
            response.writeHead(502, { ...resultHeaders, 'content-length': '0' }); response.end(); return;
          }
          // Inject transport/protocol failures after the real Worker has served
          // the synthetic attachment. Successful responses retain real CORS.
          if (request.method === 'GET' && /\/attachments\/[^/]+\/file$/.test(pathname) && network.attachmentFault) {
            const fault = network.attachmentFault;
            if (fault === 'hidden') resultHeaders['access-control-expose-headers'] = resultHeaders['access-control-expose-headers'].split(',').filter(value => value.trim().toLowerCase() !== 'x-attachment-revision').join(',');
            else if (fault === 403) {
              await upstream.body?.cancel(); delete resultHeaders['x-attachment-revision'];
              response.writeHead(403, { ...resultHeaders, 'content-length': '0' }); response.end(); return;
            }
          }
          const cookies = upstream.headers.getSetCookie();
          if (cookies.length) resultHeaders['set-cookie'] = cookies;
          const readFault = request.method === 'GET' && upstream.ok && network.readFault?.(entry, pathname);
          if (readFault === 'headers') { await upstream.body?.cancel(); return; }
          if (readFault === 'truncate') {
            const bytes = Buffer.from(await upstream.arrayBuffer());
            response.writeHead(upstream.status, { ...resultHeaders, 'content-length': bytes.length });
            response.write(bytes.subarray(0, Math.floor(bytes.length / 2)), () => response.destroy());
            return;
          }
          if (typeof readFault === 'number') {
            await upstream.body?.cancel(); response.writeHead(readFault, { ...resultHeaders, 'content-length': '0' }); response.end(); return;
          }
          if (fault === 'body') {
            await upstream.arrayBuffer();
            resultHeaders['content-length'] = '1000';
            response.writeHead(upstream.status, resultHeaders); response.write('{"choir":'); return;
          }
          response.writeHead(upstream.status, resultHeaders);
          if (upstream.body) Readable.fromWeb(upstream.body).on('error', () => response.destroy()).pipe(response);
          else response.end();
        } catch { if (!response.headersSent) response.writeHead(502); response.end(); }
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      const host = entry === 'direct' ? 'app' : entry === 'backup' ? 'alt' : 'vps';
      origins[entry] = `https://${host}.127.0.0.1.nip.io:${server.address().port}`;
    }
    fixture = await startStorageFixture({ authenticated: true, previewEntry: false, invite, nonMember, productAdmin, releaseChannels, script: 'dev', connectionOrigins: origins });
    return { ...fixture, origins, network, loseNextUploadResponse, stop: async () => {
      for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      await fixture.stop(); await rm(temporary, { recursive: true, force: true });
    } };
  } catch (error) {
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    await fixture?.stop(); await rm(temporary, { recursive: true, force: true }); throw error;
  }
}
