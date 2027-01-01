import { hashPassword } from 'better-auth/crypto';
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { provisionChoir } from './choirs/provision';
import worker from './index';
import { cookieFrom, signInWithPassword, TEST_PASSWORD } from './test/auth';

async function call(path: string, init: RequestInit = {}) {
  const execution = createExecutionContext();
  const headers = new Headers(init.headers);
  headers.set('Origin', 'https://same-page.test');
  const response = await worker.fetch(new Request(`https://same-page.test${path}`, { ...init, headers }), env, execution);
  await waitOnExecutionContext(execution);
  return response;
}

const passwordHash = await hashPassword(TEST_PASSWORD);
async function account(name: string, address?: string) {
  const id = crypto.randomUUID(), email = `${id}@sight-singing.test`, now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,1,?,?)').bind(id, name, email, now, now),
    env.DB.prepare("INSERT INTO account(id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES (?,?,'credential',?,?,?,?)")
      .bind(crypto.randomUUID(), id, id, passwordHash, now, now),
  ]);
  const login = await signInWithPassword({ email, callWorker: (path, init) => {
    const headers = new Headers(init?.headers);
    if (address) headers.set('CF-Connecting-IP', address);
    return call(path, { ...init, headers });
  } });
  expect(login.status, await login.clone().text()).toBe(200);
  return { id, cookie: cookieFrom(login) };
}

const score = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list>
  <part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
  <clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>C</step><octave>4</octave></pitch>
  <duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;

async function createSampleDrive() {
  const owner = await account('体验云盘拥有者', '192.0.2.19');
  const { choirId } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: '拥有者',
    inviteSecret: env.INVITE_SECRET, guestAdmissionMode: 'open', isPreviewEntry: true });
  const headers = { cookie: owner.cookie, 'x-same-page-owner-user-id': owner.id };
  return { choirId, owner, headers };
}

it('denies practice questions, leaderboards and result withdrawals even to the public preview drive owner', async ({ onTestFinished }) => {
  const { choirId, headers } = await createSampleDrive();
  onTestFinished(async () => { await env.DB.prepare('UPDATE choirs SET is_preview_entry = 0 WHERE id = ?').bind(choirId).run(); });
  const questionId = crypto.randomUUID();
  for (const kind of ['sight-singing', 'rhythm']) {
    const base = `/api/choirs/${choirId}/${kind}`;
    const question = `${base}/questions/${questionId}`;
    for (const [method, path] of [
      ['GET', `${base}/questions`], ['GET', `${question}/score`], ['HEAD', `${question}/score`],
      ['PUT', question], ['DELETE', question], ['GET', `${base}/leaderboard`],
      ['DELETE', `${question}/results/${crypto.randomUUID()}?version=1`],
    ]) {
      expect((await call(path, { method, headers })).status, `${method} ${kind} ${path}`).toBe(403);
    }
  }
});

it('only publishes confirmed sample versions and never resurfaces private metadata edits', async () => {
  const { choirId, owner, headers } = await createSampleDrive();
  const outsider = await account('Other user');
  const privateDrive = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: 'Owner',
    inviteSecret: env.INVITE_SECRET, guestAdmissionMode: 'open' });
  const catalog = '/api/guest/sight-singing/questions';
  const id = crypto.randomUUID();
  const path = (driveId: string, key = id) => `/api/choirs/${driveId}/sight-singing/questions/${key}`;
  const publish = (driveId: string, user = owner, audience = '?audience=public', key = id) => {
    const form = new FormData();
    form.append('fields', JSON.stringify({ title: 'Sample', first: 0, last: 0, tracks: [0], publication: 'official', expectedVersion: null }));
    form.append('file', new File([score], 'private-filename.musicxml'));
    return call(path(driveId, key) + audience, { method: 'PUT', body: form,
      headers: { cookie: user.cookie, 'x-same-page-owner-user-id': user.id } });
  };
  const file = catalog + '/' + id + '/score?version=1';
  expect((await publish(privateDrive.choirId)).status).toBe(403);
  expect((await publish(privateDrive.choirId, owner, '')).status).toBe(200);
  expect((await publish(choirId, outsider)).status).toBe(403);
  expect((await call(file)).status).toBe(404);
  expect(await (await call(catalog)).json()).toEqual({ questions: [] });
  const response = await publish(choirId);
  expect(response.status, await response.clone().text()).toBe(200);
  const { question } = await response.json<{ question: { snapshot: { editToken: string } } }>();
  const sample = { title: 'Sample', version: 1, first: 0, last: 0, piece: null,
    singing: { restricted: false, parts: [expect.objectContaining({ track: 0 })] } };
  expect(await (await call(catalog)).json()).toEqual({ questions: [{ id, ...sample }] });
  expect(new TextDecoder().decode(await (await call(file)).arrayBuffer())).toBe(score);
  expect((await call(file.replace('version=1', 'version=2'))).status).toBe(404);
  // Two explicitly published questions. A legacy editor renames just one while
  // the drive is private, keeping the same snapshot, range and version.
  const kept = crypto.randomUUID();
  const other = await publish(choirId, owner, '?audience=public', kept);
  const saved = await other.json<{ question: { snapshot: { editToken: string } } }>();
  const switchPreview = (next: string) => env.DB.batch([
    env.DB.prepare('UPDATE choirs SET is_preview_entry = 0 WHERE is_preview_entry = 1'),
    env.DB.prepare('UPDATE choirs SET is_preview_entry = 1 WHERE id = ?').bind(next),
  ]);
  await switchPreview(privateDrive.choirId);
  expect(await (await call(catalog)).json()).toEqual({ questions: [] });
  expect((await call(file)).status).toBe(404);
  const json = { ...headers, 'content-type': 'application/json' };
  expect((await call(path(choirId), { method: 'PUT', headers: json, body: JSON.stringify({
    title: 'Members only', first: 0, last: 0, reuseSnapshot: true,
    expectedVersion: 1, expectedEditToken: question.snapshot.editToken,
  }) })).status).toBe(200);
  await switchPreview(choirId);
  expect(await (await call(catalog)).json()).toEqual({ questions: [{ id: kept, ...sample }] });
  for (const method of ['GET', 'HEAD']) expect((await call(file, { method })).status).toBe(404);
  expect((await publish(choirId)).status).toBe(409);
  const keptFile = file.replace(id, kept);
  expect((await call(keptFile, { method: 'HEAD' })).status).toBe(200);
  const edit = await call(path(choirId, kept) + '?audience=public', { method: 'PUT', headers: json, body: JSON.stringify({
    title: 'Sample', first: 0, last: 0, reuseSnapshot: true, tracks: [0], publication: 'official', destination: { name: 'Group' },
    expectedVersion: 1, expectedEditToken: saved.question.snapshot.editToken,
  }) });
  const updated = await edit.json<{ question: { snapshot: { editToken: string } } }>();
  expect((await call(path(choirId, kept) + '/piece?audience=public', { method: 'PATCH', headers: json,
    body: JSON.stringify({ editToken: updated.question.snapshot.editToken, name: 'Renamed' }) })).status).toBe(204);
  expect(await (await call(catalog)).json()).toMatchObject({ questions: [{ id: kept, piece: { name: 'Renamed' } }] });
  const managed = await (await call(catalog, { headers })).json<{ questions: { snapshot: { editToken: string } }[] }>();
  expect((await call(path(choirId, kept) + '?audience=public', { method: 'DELETE', headers: json,
    body: JSON.stringify({ editToken: managed.questions[0].snapshot.editToken }) })).status).toBe(204);
  expect((await call(keptFile, { method: 'HEAD' })).status).toBe(404);
  expect(await (await call(catalog)).json()).toEqual({ questions: [] });
});

it('keeps one best score per version, voice and speed and withdraws only the selected owned entry', async () => {
  const owner = await account('版主'), singer = await account('演唱者'), outsider = await account('访客');
  const { choirId, joinCode } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: '管理员', inviteSecret: env.INVITE_SECRET });
  const joined = await call('/api/choirs/join', {
    method: 'POST', headers: { cookie: singer.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ admission: 'invite', joinCode, displayName: '云盘里的 Alto' }),
  });
  expect(joined.status).toBe(201);
  const questionId = crypto.randomUUID(), questionsPath = `/api/choirs/${choirId}/sight-singing/questions`, questionPath = `${questionsPath}/${questionId}`;
  let editToken: string | undefined;
  async function freezeVersion(expectedVersion: number | null, pitch: string) {
    const form = new FormData();
    form.append('fields', JSON.stringify({ title: '和声练习', first: 0, last: 0, expectedVersion, expectedEditToken: editToken }));
    form.append('file', new File([score.replace('<step>C</step>', `<step>${pitch}</step>`)], 'score.musicxml', { type: 'application/vnd.recordare.musicxml+xml' }));
    const response = await call(questionPath, { method: 'PUT', body: form, headers: { cookie: owner.cookie, 'x-same-page-owner-user-id': owner.id } });
    expect(response.status, await response.clone().text()).toBe(200);
    const payload = await response.json<{ question: { snapshot: { editToken: string } } }>();
    expect(payload).toMatchObject({ question: { id: questionId, version: (expectedVersion ?? 0) + 1 } });
    editToken = payload.question.snapshot.editToken;
  }
  await freezeVersion(null, 'C');
  await freezeVersion(1, 'E');

  const resultPath = `${questionPath}/results`, listPath = `${resultPath}?version=1`;
  const read = (path: string, viewer = singer) => call(path, { headers: { cookie: viewer.cookie } });
  const resultFields = { id: crypto.randomUUID(), version: 1, score: 84, speed: 1, voiceId: '0:0:0', voiceName: 'Alto' };
  const result = { ...resultFields, perfect: false, writtenOctave: false };
  const send = (body: unknown = result, author = singer, userId = author.id, path = resultPath) => call(path, {
    method: 'POST', headers: { cookie: author.cookie, 'content-type': 'application/json', 'x-same-page-owner-user-id': userId },
    body: JSON.stringify(body),
  });

  expect(await (await read(listPath)).json()).toMatchObject({ results: [] });
  expect((await read(listPath, outsider)).status).toBe(403);
  expect((await send(result, outsider)).status).toBe(403);
  expect((await send(result, singer, owner.id)).status).toBe(403);
  expect((await send({ ...result, version: 3 })).status).toBe(404);
  expect((await send(result, singer, singer.id, `${questionsPath}/${crypto.randomUUID()}/results`)).status).toBe(404);
  expect((await send({ ...result, recording: 'RIFF', notes: [{ midi: 64 }] })).status).toBe(400);
  expect((await send({ ...result, speed: undefined })).status).toBe(400);
  expect((await send({ ...result, writtenOctave: true })).status).toBe(400);

  const own = { ...resultFields, questionId, displayName: '云盘里的 Alto', own: true };
  const first = await send();
  expect(first.status, await first.clone().text()).toBe(200);
  expect(await first.json()).toMatchObject({ result: own, published: true });
  const receipt = (viewer: typeof singer, version = 1) => call(`${resultPath}/${result.id}?version=${version}`, {
    headers: { cookie: viewer.cookie, 'x-same-page-owner-user-id': viewer.id },
  });
  const confirmed = await receipt(singer);
  expect(confirmed.status).toBe(204);
  expect(confirmed.headers.get('Cache-Control')).toBe('no-store');
  expect((await receipt(owner)).status).toBe(404);
  expect((await receipt(singer, 2)).status).toBe(404);
  expect((await receipt(outsider)).status).toBe(403);
  // The original fingerprint omits the badge slot entirely.
  expect(await env.DB.prepare('SELECT fingerprint FROM sight_singing_result_receipts WHERE choir_id = ? AND question_id = ? AND id = ?')
    .bind(choirId, questionId, result.id).first('fingerprint')).toBe('ada1163003a43a157c4617328505548a1019e9c49555c9a69a03f64c773e7855');
  expect(await (await send()).json()).toMatchObject({ result: own, published: true });
  expect((await send({ ...result, score: 99 })).status).toBe(409);
  expect((await send(result, owner)).status).toBe(409);
  expect(await (await read(`${resultPath}?version=2`)).json()).toMatchObject({ results: [] });

  const publicList = await read(listPath, owner);
  expect(publicList.headers.get('Cache-Control')).toBe('no-store');
  expect(await publicList.json()).toMatchObject({ results: [{ ...own, own: false }] });

  const bestPath = resultPath;
  const newTake = (fields: { version?: number; score: number; speed: number; voiceName?: string }) =>
    ({ ...result, id: crypto.randomUUID(), ...fields });
  const tie = newTake({ score: 84, speed: 1, voiceName: 'Soprano' });
  expect(await (await send(tie, singer, singer.id, bestPath)).json()).toMatchObject({ published: false });
  const better = newTake({ score: 94, speed: 1.5 }), inferior = newTake({ score: 89, speed: 1.5 });
  const concurrent = await Promise.all([send(better, singer, singer.id, bestPath), send(inferior, singer, singer.id, bestPath)]);
  expect(concurrent.map(response => response.status)).toEqual([200, 200]);
  const slower = newTake({ score: 82, speed: .5 });
  expect(await (await send(slower)).json()).toMatchObject({ published: true });
  expect(await (await read(bestPath)).json()).toMatchObject({ results: [{ id: better.id, score: 94, speed: 1.5 }] });
  const standardSpeed = bestPath + '?version=1&voice=Alto&speed=1.00';
  expect(await (await read(standardSpeed)).json()).toMatchObject({ results: [{ id: result.id, score: 84, speed: 1 }] });
  expect(await (await read(bestPath + '?speed=0.50')).json()).toMatchObject({ results: [{ id: slower.id, score: 82 }] });
  expect((await read(bestPath + '?speed=1.75')).status).toBe(400);
  expect(await (await read(bestPath + '?speed=all')).json()).toEqual({ error: 'invalid_speed' });
  const v2 = newTake({ version: 2, score: 70, speed: 1.25 });
  expect(await (await send(v2, singer, singer.id, bestPath)).json()).toMatchObject({ published: true });
  expect(await (await read(bestPath + '?version=2')).json()).toMatchObject({ results: [{ id: v2.id, version: 2 }] });
  expect(await (await read(bestPath)).json()).toMatchObject({ results: [{ id: better.id, score: 94 }] });

  const withdraw = (author: typeof singer) => call(`${resultPath}/${better.id}?version=1`, {
    method: 'DELETE', headers: { cookie: author.cookie, 'x-same-page-owner-user-id': author.id },
  });
  expect((await withdraw(outsider)).status).toBe(403);
  expect((await withdraw(owner)).status).toBe(204);
  expect(await (await read(bestPath)).json()).toMatchObject({ results: [{ id: better.id }] });
  expect((await withdraw(singer)).status).toBe(204);
  expect(await (await read(bestPath + '?speed=1.5')).json()).toMatchObject({ results: [] });
  expect(await (await send(better, singer, singer.id, bestPath)).json()).toMatchObject({ published: false });
  expect(await (await send(inferior, singer, singer.id, bestPath)).json()).toMatchObject({ published: false });
  expect(await (await read(bestPath)).json()).toMatchObject({ results: [{ id: result.id, score: 84 }] });
  const fresh = newTake({ score: 77, speed: 1.5 });
  expect(await (await send(fresh, singer, singer.id, bestPath)).json()).toMatchObject({ published: true });
  expect(await (await read(bestPath + '?version=1&speed=1.5')).json()).toMatchObject({ results: [{ id: fresh.id, score: 77 }] });

  const overview = `/api/choirs/${choirId}/sight-singing/leaderboard`;
  expect((await read(overview, outsider)).status).toBe(403);
  const fourth = await account('第四位歌者', '192.0.2.4');
  for (const person of [outsider, fourth]) await env.DB.prepare(
    "INSERT INTO memberships(id,choir_id,user_id,display_name,status) VALUES (?,?,?,?,'active')",
  ).bind(crypto.randomUUID(), choirId, person.id, person === outsider ? '次中音团员' : '第四位歌者').run();
  const partTake = (score: number, version: number, tenor = false) => ({
    ...newTake({ score, version, speed: 1, voiceName: tenor ? 'Tenor' : 'Alto' }),
    voiceId: tenor ? '1:0:0' : '0:0:0',
  });
  const altoV1 = partTake(89, 1), tenorV1 = partTake(78, 1, true), altoV2 = partTake(72, 2);
  const ownerV2 = partTake(85, 2), otherV2 = { ...partTake(81, 2, true), voiceName: 'Alto' }, fourthV2 = partTake(68, 2);
  for (const [attempt, author] of [[altoV1, singer], [tenorV1, singer], [altoV2, singer],
    [ownerV2, owner], [otherV2, outsider], [fourthV2, fourth]] as const) {
    expect(await (await send(attempt, author, author.id, bestPath)).json()).toMatchObject({ published: true });
  }
  expect(await (await send(partTake(77, 1, true), singer, singer.id, bestPath)).json()).toMatchObject({ published: false });
  const listing = bestPath;
  expect(await (await read(listing + '?voice=Tenor&version=1')).json()).toMatchObject({
    results: [{ id: tenorV1.id, score: 78 }], voices: ['Alto', 'Tenor'],
  });
  expect(await (await read(listing + '?voiceId=1:0:0&version=2')).json()).toMatchObject({
    results: [{ id: otherV2.id }], voiceId: '1:0:0',
  });
  const missingEdition = await read(listing + '?version=3');
  expect(missingEdition.status).toBe(404);
  expect(await missingEdition.json()).toEqual({ error: 'question_version_not_found' });
  expect((await read(listing + '?voiceId=Tenor&version=2')).status).toBe(400);
  const readOverview = async () => {
    const response = await read(overview);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { results, participants } = await response.json<{
      results: { id: string }[];
      participants: { questionId: string; count: number }[];
    }>();
    return { topIds: results.map(row => row.id), participants };
  };
  expect(await readOverview()).toEqual({
    topIds: [altoV1.id, ownerV2.id, otherV2.id],
    participants: [{ questionId, count: 4 }],
  });
  const personalOverview = (viewer: typeof singer, userId = viewer.id) =>
    call(overview, { headers: { cookie: viewer.cookie, 'x-same-page-owner-user-id': userId } });
  expect((await personalOverview(singer, fourth.id)).status).toBe(403);
  expect(await (await read(overview)).json()).toMatchObject({ participants: [{ questionId, count: 4 }] });
  expect(await (await personalOverview(fourth)).json()).toMatchObject({
    results: [{ id: altoV1.id }, { id: ownerV2.id }, { id: otherV2.id }],
    participants: [{ questionId, count: 4, personal: { id: fourthV2.id, place: 4, score: 68, tied: false } }],
  });
  expect(await (await personalOverview(singer)).json()).toMatchObject({
    participants: [{ questionId, personal: { id: altoV1.id, place: 1, score: 89, tied: false } }],
  });
  const withdrawnPart = await call(`${resultPath}/${tenorV1.id}?version=1`, {
    method: 'DELETE', headers: { cookie: singer.cookie, 'x-same-page-owner-user-id': singer.id },
  });
  expect(withdrawnPart.status).toBe(204);
  expect(await (await read(listing + '?voice=Tenor&version=1')).json()).toMatchObject({ results: [] });
  expect(await (await send(tenorV1, singer, singer.id, bestPath)).json()).toMatchObject({ published: false });
  expect(await (await read(listing + '?voice=Alto&version=1')).json()).toMatchObject({ results: [{ id: altoV1.id }] });
  const ownerPrecise = { ...partTake(89.4, 2), perfect: true };
  const singerPrecise = { ...partTake(89.41, 1), speed: .5, perfect: true, writtenOctave: true };
  expect(await (await send(ownerPrecise, owner)).json()).toMatchObject({ published: true });
  expect(await (await send(singerPrecise)).json()).toMatchObject({ published: true });
  expect(await (await send(singerPrecise)).json()).toMatchObject({ published: true });
  expect((await send({ ...singerPrecise, writtenOctave: false })).status).toBe(409);
  expect(await (await send({ ...partTake(89.4, 1), speed: .5 })).json()).toMatchObject({ published: false });
  expect((await send(partTake(89.401, 1))).status).toBe(400);
  const podium = await (await read(overview)).json<{ results: object[] }>();
  expect(podium.results).toMatchObject([
    { id: singerPrecise.id, score: 89.41, perfect: true, writtenOctave: true, speed: .5 },
    { id: ownerPrecise.id, score: 89.4, perfect: true },
    { id: otherV2.id, score: 81 },
  ]);
  expect(podium.results[1]).not.toHaveProperty('writtenOctave');
  const recentPart = listing + '?voice=Alto&version=1';
  expect(await (await read(recentPart)).json()).toMatchObject({
    results: [{ id: singerPrecise.id, score: 89.41, perfect: true, writtenOctave: true }],
  });
  const replacement = { ...partTake(92, 1), speed: 1.5 };
  expect(await (await send(replacement)).json()).toMatchObject({ published: true });
  const afterReplacement = (await (await read(recentPart)).json<{ results: object[] }>()).results[0];
  expect(afterReplacement).toMatchObject({ id: replacement.id, score: 92, speed: 1.5 });
  expect(afterReplacement).not.toHaveProperty('perfect');
  expect(afterReplacement).not.toHaveProperty('writtenOctave');
  expect(await (await read(standardSpeed)).json()).toMatchObject({ results: [{ id: altoV1.id, score: 89, speed: 1 }] });

  const fourthTie = partTake(81, 2);
  expect(await (await send(fourthTie, fourth, fourth.id, bestPath)).json()).toMatchObject({ published: true });
  // Both singers at the cutoff share third place.
  expect(await readOverview()).toEqual({
    topIds: [replacement.id, ownerPrecise.id, otherV2.id, fourthTie.id],
    participants: [{ questionId, count: 4 }],
  });
  expect(await (await personalOverview(fourth)).json()).toMatchObject({
    participants: [{ questionId, personal: { id: fourthTie.id, place: 3, score: 81, tied: true } }],
  });
  const withdrawal = await call(`${resultPath}/${fourthTie.id}?version=2`, {
    method: 'DELETE', headers: { cookie: fourth.cookie, 'x-same-page-owner-user-id': fourth.id },
  });
  expect(withdrawal.status).toBe(204);
  expect(await (await read(overview)).json()).toMatchObject({ participants: [{ questionId, count: 3 }] });

  expect(await (await personalOverview(fourth)).json()).toMatchObject({ participants: [{ questionId, count: 3 }] });
  const onTie = await send(partTake(89.4, 2), singer, singer.id, bestPath);
  expect(await onTie.json()).toMatchObject({ published: true, standing: {
    place: 1, tied: true, participants: 3, previous: { place: 1, score: 92 },
    nearby: [{ score: 89.4, place: 1, position: 1 }, { score: 81, place: 2, position: 2 }],
  } });
  const belowBest = await send(partTake(86, 2), singer, singer.id, bestPath);
  expect(await belowBest.json()).toMatchObject({ published: false, standing: {
    place: 2, tied: false, participants: 3, previous: { place: 1, score: 92 },
  } });
  const acrossParts = await send(partTake(94, 2, true), owner, owner.id, bestPath);
  expect(await acrossParts.json()).toMatchObject({ published: true, standing: {
    place: 1, tied: false, participants: 3, previous: { place: 2, score: 89.4 },
    nearby: [{ score: 92 }, { score: 81 }],
  } });

  const secondLine = { ...partTake(90, 2), voiceId: '0:1:0', voiceName: 'Alto · Staff 2 · Voice 1' };
  expect((await send(secondLine, owner, owner.id, bestPath)).status).toBe(200);
  const samePart = await (await read(listing + '?version=2&partId=0')).json();
  expect(samePart).toMatchObject({ partId: '0', results: [{ id: secondLine.id }, { score: 89.4 }] });
  const allEditions = await (await read(listing + '?partName=Alto')).json<{ results: object[] }>();
  expect(allEditions).toMatchObject({ partName: 'Alto', results: [{ id: replacement.id }, { id: secondLine.id }, { id: otherV2.id }] });
  expect(allEditions.results[0]).not.toHaveProperty('memberKey');
  expect((await read(listing + '?partId=*')).status).toBe(400);

  await env.DB.prepare("UPDATE memberships SET status = 'removed' WHERE choir_id = ? AND user_id = ?").bind(choirId, singer.id).run();
  expect((await read(listPath)).status).toBe(403);
  expect((await send()).status).toBe(403);
  expect(await (await read(listPath, owner)).json()).toMatchObject({ results: [] });
  expect(await (await read(overview, owner)).json()).toMatchObject({ participants: [{ questionId, count: 2 }] });
});

it('round-trips new badges without changing legacy responses and deletes an authorized question and its results', async () => {
  const owner = await account('Owner', '198.51.100.41'), member = await account('Member', '198.51.100.42');
  const { choirId, joinCode } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: 'Owner', inviteSecret: env.INVITE_SECRET });
  expect((await call('/api/choirs/join', {
    method: 'POST', headers: { cookie: member.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ admission: 'invite', joinCode, displayName: 'Member' }),
  })).status).toBe(201);

  const base = `/api/choirs/${choirId}/sight-singing`, questionId = crypto.randomUUID(), otherId = crypto.randomUUID();
  const questionPath = `${base}/questions/${questionId}`, resultPath = `${questionPath}/results`;
  const publish = async (id: string) => {
    const form = new FormData();
    form.set('fields', JSON.stringify({ title: 'Practice', first: 0, last: 0, expectedVersion: null, publication: 'official' }));
    form.set('file', new File([score], 'score.musicxml', { type: 'application/vnd.recordare.musicxml+xml' }));
    const result = await call(`${base}/questions/${id}`, { method: 'PUT', body: form,
      headers: { cookie: owner.cookie, 'x-same-page-owner-user-id': owner.id } });
    expect(result.status, await result.clone().text()).toBe(200);
    return (await result.json<{ question: { snapshot: { editToken: string } } }>()).question.snapshot.editToken;
  };
  const token = await publish(questionId);
  await publish(otherId);
  const originalSnapshot = await env.DB.prepare('SELECT snapshot_id AS id FROM sight_singing_question_versions WHERE choir_id = ? AND question_id = ?')
    .bind(choirId, questionId).first<{ id: string }>();
  // Model another edition referencing the same stored snapshot, rather than duplicating the bytes.
  await env.DB.prepare('UPDATE sight_singing_question_versions SET snapshot_id = ? WHERE choir_id = ? AND question_id = ?')
    .bind(originalSnapshot!.id, choirId, otherId).run();
  const payload = { id: crypto.randomUUID(), version: 1, score: 100, speed: 1, voiceId: '0:0:0', voiceName: 'Alto',
    perfect: true, writtenOctave: true, badge: 5 };
  const send = (body: typeof payload) => call(resultPath, { method: 'POST',
    headers: { cookie: member.cookie, 'content-type': 'application/json', 'x-same-page-owner-user-id': member.id },
    body: JSON.stringify(body),
  });
  expect((await send({ ...payload, score: 99.99 })).status).toBe(400);
  expect(await (await send(payload)).json()).toMatchObject({ result: { badge: 5 }, published: true });
  expect(await env.DB.prepare('SELECT fingerprint FROM sight_singing_result_receipts WHERE choir_id = ? AND question_id = ? AND id = ?')
    .bind(choirId, questionId, payload.id).first('fingerprint')).toBe('85bcc214dd42b89974fde86848b3a905a3fbab739a692a22e5508aab1c134f82');
  expect(await (await send(payload)).json()).toMatchObject({ result: { badge: 5 }, published: true });
  const read = (path: string) => call(path, { headers: { cookie: member.cookie } });
  for (const path of [resultPath, `${base}/leaderboard`]) {
    const older = await (await read(path)).json<{ results: object[] }>();
    expect(older.results[0]).toMatchObject({ perfect: true, writtenOctave: true });
    expect(older.results[0]).not.toHaveProperty('badge');
    expect(await (await read(path + '?badges=1')).json()).toMatchObject({ results: [{ badge: 5 }] });
  }

  const remove = (editToken: string, user = owner) => call(questionPath, { method: 'DELETE',
    headers: { cookie: user.cookie, 'content-type': 'application/json', 'x-same-page-owner-user-id': user.id },
    body: JSON.stringify({ editToken }),
  });
  expect((await remove(token, member)).status).toBe(403);
  expect((await remove(crypto.randomUUID())).status).toBe(409);
  expect((await read(resultPath)).status).toBe(200);
  expect((await remove(token)).status).toBe(204);
  expect((await read(resultPath)).status).toBe(404);
  expect((await send(payload)).status).toBe(404);
  expect(await (await read(`${base}/leaderboard?badges=1`)).json()).toEqual({ results: [], participants: [] });
  expect((await read(`${base}/questions/${otherId}/score`)).status).toBe(200);
  expect(await env.DB.prepare('SELECT 1 FROM sight_singing_result_receipts WHERE choir_id = ? AND question_id = ?')
    .bind(choirId, questionId).first()).toBeNull();
});

it('keeps rhythm bests per edition, voice and speed while accepting optional playback settings', async () => {
  const owner = await account('节奏题作者', '192.0.2.17');
  const outsider = await account('榜单访客', '192.0.2.18');
  const { choirId } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: '作者', inviteSecret: env.INVITE_SECRET });
  const base = `/api/choirs/${choirId}`;
  const ownerHeaders = { cookie: owner.cookie, 'x-same-page-owner-user-id': owner.id };
  const rhythmId = crypto.randomUUID(), singingId = crypto.randomUUID();
  const freeze = async (kind: 'rhythm' | 'sight-singing', id: string, expectedVersion: number | null, expectedEditToken?: string) => {
    const form = new FormData();
    form.set('fields', JSON.stringify({ title: '合成习题', first: 0, last: 0, expectedVersion, expectedEditToken }));
    form.set('file', new File([score], 'test.musicxml', { type: 'application/xml' }));
    const response = await call(`${base}/${kind}/questions/${id}`, { method: 'PUT', body: form, headers: ownerHeaders });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json<{ question: { snapshot: { editToken: string } } }>()).question.snapshot.editToken;
  };
  const token = await freeze('rhythm', rhythmId, null);
  await freeze('rhythm', rhythmId, 1, token);
  await freeze('sight-singing', singingId, null);
  const path = `${base}/rhythm/questions/${rhythmId}/results`;
  const podium = `${base}/rhythm/leaderboard`;
  const listing = (version = 1, voice = '0:0:0') => `${path}?version=${version}&voiceId=${voice}`;
  const read = (target: string, cookie = owner.cookie) => call(target, { headers: { cookie } });
  const write = (body: unknown, target = path, headers = ownerHeaders) => call(target, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const a = { id: crypto.randomUUID(), version: 1, voiceId: '0:0:0', voiceName: 'Alto', score: 82.6, speed: 1, delay: -100, metronome: true, backing: false };
  expect((await read(listing(), outsider.cookie)).status).toBe(403);
  for (const query of ['?version=1', '?voiceId=0:0:0', '?version=1&speed=2']) {
    const response = await read(path + query);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_question_version' });
  }
  expect(await (await read(listing() + '&speed=2')).json()).toEqual({ error: 'invalid_speed' });
  expect((await read(podium, '')).status).toBe(403);
  expect((await read(podium, outsider.cookie)).status).toBe(403);
  const staleHeaders = { cookie: owner.cookie, 'x-same-page-owner-user-id': outsider.id };
  expect((await call(podium + '?speed=all', { headers: staleHeaders })).status).toBe(403);
  expect((await write(a, path, staleHeaders)).status).toBe(403);
  for (const change of [{ speed: .83 }, { delay: 301 }, { delay: -301 }, { delay: .5 }, { score: 0 }]) {
    expect((await write({ ...a, ...change })).status).toBe(400);
  }
  expect((await write(a, `${base}/rhythm/questions/${singingId}/results`)).status).toBe(404);
  expect((await read(`${base}/sight-singing/questions/${rhythmId}/results?version=1`)).status).toBe(404);
  expect((await write(a)).status).toBe(204);
  expect((await call(`${path}/${a.id}?version=1`, { headers: ownerHeaders })).status).toBe(204);
  expect(await env.DB.prepare('SELECT fingerprint FROM rhythm_result_receipts WHERE choir_id = ? AND question_id = ? AND id = ?')
    .bind(choirId, rhythmId, a.id).first('fingerprint')).toBe('7b3df580b852936be0bb4c261acbe5f625803f43dfa0a028fcc539f852c5ee66');
  expect((await write(a)).status).toBe(204);
  expect((await write({ ...a, score: 99 })).status).toBe(409);
  expect((await write({ ...a, delay: 100 })).status).toBe(409);
  expect((await write({ ...a, id: crypto.randomUUID(), score: 70, delay: 100 })).status).toBe(204);
  const edition = await read(listing());
  expect(edition.headers.get('cache-control')).toBe('no-store');
  expect(await edition.json()).toMatchObject({ results: [{ id: a.id, score: 82.6, own: true }] });
  expect(await (await read(listing(2))).json()).toMatchObject({ results: [] });
  const missingEdition = await read(listing(3));
  expect(missingEdition.status).toBe(404);
  expect(await missingEdition.json()).toEqual({ error: 'question_version_not_found' });
  expect(await (await read(listing(1, '1:0:0'))).json()).toMatchObject({ results: [] });
  expect(await (await read(`${base}/sight-singing/leaderboard`)).json()).toMatchObject({ results: [], participants: [] });
  expect(await (await read(podium)).json()).toEqual({ boards: [] });

  expect(await (await read(podium + '?scope=overall')).json()).toMatchObject({
    results: [{ id: a.id, version: 1 }], participants: [{ count: 1 }],
  });
  const perfect = { ...a, id: crypto.randomUUID(), version: 2, score: 100, rhythmBadge: 'perfect' };
  const alternate = { ...perfect, id: crypto.randomUUID(), voiceId: '1:0:0', voiceName: 'Tenor', rhythmBadge: undefined };
  expect((await write({ ...perfect, score: 99.99 })).status).toBe(400);
  expect((await write(perfect)).status).toBe(204);
  expect((await write(perfect)).status).toBe(204);
  expect((await write({ ...perfect, rhythmBadge: 'all' })).status).toBe(409);
  expect((await write(alternate)).status).toBe(204);
  const assisted = { ...a, id: crypto.randomUUID(), version: 2, speed: .75, backing: true, metronome: false, score: 99.5 };
  expect((await write(assisted)).status).toBe(204);
  expect((await write(assisted)).status).toBe(204);
  expect((await write({ ...assisted, speed: 1.25 })).status).toBe(409);
  expect(await (await read(listing(2) + '&speed=.75')).json()).toMatchObject({
    speed: .75, results: [{ id: assisted.id, score: 99.5, own: true }],
  });
  expect(await (await read(listing(2, alternate.voiceId) + '&speed=.75')).json()).toMatchObject({ results: [] });
  const tied = await Promise.all([96, 90, 90, 85].map(async (points, index) => {
    const userId = crypto.randomUUID(), memberId = crypto.randomUUID(), resultId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,1,1,1)')
        .bind(userId, `成员 ${index}`, `${userId}@sight-singing.test`),
      env.DB.prepare("INSERT INTO memberships(id,choir_id,user_id,display_name,status) VALUES (?,?,?,?,'active')")
        .bind(memberId, choirId, userId, `成员 ${index}`),
      env.DB.prepare(`INSERT INTO rhythm_best_results
        (choir_id,question_id,version,membership_id,id,voice_id,voice_name,score_hundredths,achieved_order)
        VALUES (?,?,2,?,?,'0:0:0','Alto',?,?)`).bind(choirId, rhythmId, memberId, resultId, points * 100, 100 + index),
    ]);
    return resultId;
  }));
  const overall = (url: string) => call(url + '?scope=overall&speed=all&badges=1', { headers: ownerHeaders });
  expect(await (await overall(podium)).json()).toMatchObject({
    participants: [{ questionId: rhythmId, count: 5, personal: { id: perfect.id, score: 100, place: 1 } }],
  });
  expect(await (await overall(path)).json()).toMatchObject({
    results: [{ id: perfect.id, own: true }, ...tied.map(id => ({ id }))],
  });
  const board = await read(podium);
  expect(board.headers.get('cache-control')).toBe('no-store');
  expect(await board.json()).toMatchObject({ boards: [
    { questionId: rhythmId, version: 2, voiceId: '0:0:0', count: 5, results: [
      { id: perfect.id, rhythmBadge: 'perfect' },
      ...tied.slice(0, 3).map(id => ({ id })),
    ] },
    { questionId: rhythmId, version: 2, voiceId: '1:0:0', count: 1, results: [{ id: alternate.id, score: 100 }] },
  ] });
  const legacy = await (await read(listing(2, alternate.voiceId) + '&badges=1')).json<{ results: object[] }>();
  expect(legacy.results[0]).not.toHaveProperty('rhythmBadge');
  const oldClient = await (await read(listing(2))).json<{ results: object[] }>();
  expect(oldClient.results[0]).not.toHaveProperty('rhythmBadge');
  expect(await (await read(listing(2) + '&badges=1')).json()).toMatchObject({
    results: [{ id: perfect.id, rhythmBadge: 'perfect', own: true }, ...tied.map(id => ({ id }))],
  });
  expect(await (await read(listing(2) + '&speed=all')).json()).toMatchObject({
    speed: 'all', results: [{ id: perfect.id, speed: 1 }, ...tied.map(id => ({ id }))],
  });
  expect(await (await read(podium + '?speed=all')).json()).toMatchObject({
    boards: [{ count: 5, results: [{ id: perfect.id }, ...tied.slice(0, 3).map(id => ({ id }))] }, { count: 1 }],
  });
  expect((await call(`${path}/${perfect.id}?version=2`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(204);
  expect(await (await read(podium + '?speed=all')).json()).toMatchObject({
    boards: [{ count: 5, results: [{ id: assisted.id, speed: .75 }, ...tied.slice(0, 3).map(id => ({ id }))] }, { count: 1 }],
  });
  expect((await call(`${path}/${assisted.id}?version=2`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(204);
  expect((await write(assisted)).status).toBe(204);
  expect(await (await read(listing(2) + '&speed=.75')).json()).toMatchObject({ results: [] });

  expect((await call(`${path}/${a.id}?version=1`, { method: 'DELETE', headers: ownerHeaders })).status).toBe(204);
  expect((await write(a)).status).toBe(204);
  expect(await (await read(listing())).json()).toMatchObject({ results: [] });
});

it('organizes an existing edition without losing receipts or reopening removed voices', async ({ onTestFinished }) => {
  const owner = await account('出题人', '192.0.2.87');
  const { choirId } = await provisionChoir({ binding: env.DB, ownerUserId: owner.id, ownerDisplayName: '管理员', inviteSecret: env.INVITE_SECRET });
  const path = `/api/choirs/${choirId}/sight-singing/questions/${crypto.randomUUID()}`;
  const headers = { cookie: owner.cookie, 'x-same-page-owner-user-id': owner.id };
  const form = new FormData();
  const fields = { title: '合唱', first: 0, last: 0 };
  form.append('fields', JSON.stringify({ ...fields, expectedVersion: null }));
  const xml = score.replace('</part-list>', '<score-part id="P2"><part-name>Bass</part-name></score-part></part-list>')
    .replace('</score-partwise>', score.slice(score.indexOf('<part id=')).replace('P1', 'P2'));
  form.append('file', new File([xml], 'score.musicxml'));
  const legacy = await (await call(path, { method: 'PUT', headers, body: form })).json<{question: {snapshot: {editToken: string}}}>();
  const json = (body: unknown, method = 'PUT', url = path) => call(url, {
    method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = { id: crypto.randomUUID(), version: 1, score: 85, speed: 1, voiceId: '0:0:0', voiceName: 'Alto', perfect: false, writtenOctave: false };
  const send = (body: unknown) => json(body, 'POST', path + '/results');
  expect((await send(result)).status).toBe(200);
  const edit = { ...fields, expectedVersion: 1, expectedEditToken: legacy.question.snapshot.editToken, reuseSnapshot: true };
  for (const tracks of [[], [2], [1, 1]]) expect((await json({ ...edit, tracks })).status).toBe(400);
  for (const tags of [{ 0: '其他' }, { 1: ' ' }, { 1: 'x'.repeat(17) }]) {
    expect((await json({ ...edit, tracks: [1], tags })).status).toBe(400);
  }
  const saved = await json({ ...edit, title: '尾声', tracks: [1], tags: { 1: '低声部' }, destination: { name: '春日' } });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const { question } = await saved.json<{question: {snapshot: {editToken: string}}}>();
  expect(question).toMatchObject({ version: 1, title: '尾声', piece: { name: '春日' }, singing: { parts: [{ name: 'Bass', tag: '低声部' }] } });
  expect((await json({ ...edit, title: '过期' })).status).toBe(409);
  expect((await send(result)).status).toBe(200);
  expect((await send({ ...result, id: crypto.randomUUID() })).status).toBe(409);
  expect((await send({ ...result, id: crypto.randomUUID(), voiceId: '1:0:0', voiceName: 'Bass' })).status).toBe(200);
  // A title edit must leave the edition untouched, even when the client resends the same parts.
  await env.DB.prepare(`CREATE TRIGGER reject_redundant_parts BEFORE UPDATE OF singing_parts ON sight_singing_question_versions
    WHEN NEW.singing_parts IS OLD.singing_parts BEGIN SELECT RAISE(ABORT, 'redundant parts update'); END`).run();
  onTestFinished(async () => { await env.DB.exec('DROP TRIGGER reject_redundant_parts'); });
  const retitle = await json({ ...edit, title: '序曲', expectedEditToken: question.snapshot.editToken, tracks: [1], tags: { 1: '低声部' } });
  expect(retitle.status).toBe(200);
  const updated = await retitle.json<typeof legacy>();
  expect(updated.question).toMatchObject({ title: '序曲', version: 1 });
  const rename = await json({ ...edit, expectedEditToken: updated.question.snapshot.editToken });
  const renamed = await rename.json<typeof legacy>();
  expect(renamed).toMatchObject({ question: { version: 1, piece: { name: '春日' }, singing: { restricted: true, parts: [{ tag: '低声部' }] } } });
  const reset = await json({ ...edit, expectedEditToken: renamed.question.snapshot.editToken, tracks: [1], tags: {} });
  const restored = await reset.json<{ question: { version: number; singing: { parts: unknown[] } } }>();
  expect(restored.question.version).toBe(1);
  expect(restored.question.singing.parts).toEqual([{ track: 1, name: 'Bass', voices: ['1:0:0'] }]);
  expect(await (await call(path + '/results?version=1', { headers })).json()).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ id: result.id })]) });
});
