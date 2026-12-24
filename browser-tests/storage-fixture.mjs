import { hashPassword } from "better-auth/crypto";
import { createHash, createHmac, randomUUID, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { getPlatformProxy } from "wrangler";
import { createSampleScorePdf } from "../visual-report/fixtures.mjs";
import { preparePreviewRelease } from "../scripts/preview-release-fixture.mjs";
import { startViteServer } from "../scripts/vite-server.mjs";

// Each call owns a fresh local Worker store. Bindings are disposed before Vite
// opens them, so the seed and server never contend for the same SQLite files.
export async function startStorageFixture({ assistantProbe = false, secondScore = false, authenticated = false, invite = false, nonMember = false, previewEntry = true, script = "preview", pdf = createSampleScorePdf(), pageCount = 2, productAdmin = false, releaseChannels = false, connectionOrigins, authOrigin, seedFrontendReleases, transcriptionMusicXml, cwd = process.cwd() } = {}) {
  const { buildId } = JSON.parse(await readFile(path.join(cwd, "dist/client/build.json"), "utf8"));
  const accounts = authenticated ? [0, 1].map(() => ({ id: randomUUID(), email: `${randomUUID()}@example.test`, password: randomBytes(24).toString("hex") })) : [];
  const joinCode = invite ? Array.from(randomBytes(8), value => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[value & 31]).join("") : null;
  const choirId = randomUUID(), scoreId = randomUUID(), versionId = randomUUID();
  const adminDriveId = randomUUID(), adminScoreId = randomUUID(), adminVersionId = randomUUID(), adminOwnerMembershipId = randomUUID();
  const fileName = "本地链路测试.pdf";
  const hash = createHash("sha256").update(pdf).digest("hex");
  const server = await startViteServer({
    script, cwd, timeoutMs: 30_000, seedPreviewRelease: false,
    env: { ...process.env, ...(script === "preview" ? { SAME_PAGE_BUILD_ID: buildId } : {}),
      ...(connectionOrigins ? { VITE_CONNECTIONS_ENABLED: "true", VITE_CONNECTION_PRIMARY_ORIGIN: connectionOrigins.direct, VITE_CONNECTION_BACKUP_ORIGIN: connectionOrigins.backup, VITE_CONNECTION_BACKUP2_ORIGIN: connectionOrigins.backup2 ?? "" } : {}),
    },
    prepare: async ({ statePath, configPath, signal }) => {
      if (assistantProbe || connectionOrigins || authOrigin || seedFrontendReleases || transcriptionMusicXml) {
        const config = JSON.parse(await readFile(configPath, "utf8"));
        // The browser stubs all inference. Only authenticated probes run in workerd.
        if (assistantProbe) Object.assign(config.vars, {
          ASSISTANT_ENABLED: "1", ASSISTANT_OPENAI: "1", ASSISTANT_OPENAI_KEY: "fixture-only",
        });
        if (connectionOrigins || authOrigin) config.vars.BETTER_AUTH_URL = connectionOrigins?.direct ?? authOrigin;
        if (connectionOrigins) Object.assign(config.vars, { CONNECTIONS_ENABLED: "true", CONNECTION_BACKUP_ORIGIN: connectionOrigins.backup, CONNECTION_BACKUP2_ORIGIN: connectionOrigins.backup2 ?? "" });
        else if (authOrigin) config.vars.CONNECTIONS_ENABLED = "false";
        if (seedFrontendReleases) config.vars.RELEASE_CHANNELS_ENABLED = "true";
        if (transcriptionMusicXml) config.vars.TRANSCRIPTION_LOCAL_FIXTURE = { pdfSha256: hash, musicXml: transcriptionMusicXml };
        await writeFile(configPath, JSON.stringify(config));
      }
      const platform = await getPlatformProxy({ configPath, persist: { path: path.join(statePath, "v3") } });
      try {
        signal.throwIfAborted();
        const { DB, SCORES_BUCKET } = platform.env;
        for (const migration of await readD1Migrations(path.resolve(cwd, "migrations"))) {
          signal.throwIfAborted();
          await DB.batch(migration.queries.map((query) => DB.prepare(query)));
        }
        signal.throwIfAborted();
        const objectKey = `${choirId}/${scoreId}/${versionId}.pdf`;
        const object = await SCORES_BUCKET.put(objectKey, pdf, { httpMetadata: { contentType: "application/pdf" } });
        const ownerMembershipId = randomUUID();
        const accountStatements = [];
        const seedAccounts = accounts.length ? accounts : [{ id: randomUUID(), email: `${randomUUID()}@example.test`, password: randomBytes(24).toString("hex") }];
        for (const [index, account] of seedAccounts.entries()) {
          const now = Date.now();
          accountStatements.push(
            DB.prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, '本地测试用户', ?, 1, ?, ?)").bind(account.id, account.email, now, now),
            DB.prepare("INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)").bind(randomUUID(), account.id, account.id, await hashPassword(account.password), now, now),
            ...(nonMember && index === 1 ? [] : [DB.prepare("INSERT INTO memberships (id, choir_id, user_id, display_name, status) VALUES (?, ?, ?, '本地测试成员', 'active')").bind(index === 0 ? ownerMembershipId : randomUUID(), choirId, account.id)]),
          );
        }
        await DB.batch([
          DB.prepare("INSERT INTO choirs (id, owner_membership_id, name, guest_admission_mode, is_preview_entry, storage_used_bytes) VALUES (?, ?, '本地链路云盘', 'open', ?, ?)").bind(choirId, ownerMembershipId, previewEntry ? 1 : 0, pdf.length),
          DB.prepare("INSERT INTO scores (id, choir_id, file_name, file_name_key, current_version_id) VALUES (?, ?, ?, ?, ?)").bind(scoreId, choirId, fileName, fileName, versionId),
          DB.prepare("INSERT INTO score_versions (id, choir_id, score_id, version_number, object_key, size_bytes, sha256, etag, page_count, state) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 'ready')").bind(versionId, choirId, scoreId, objectKey, pdf.length, hash, object.etag, pageCount),
          ...accountStatements,
          ...(assistantProbe ? [DB.prepare("INSERT INTO product_administrators(user_id) VALUES(?)").bind(accounts[0].id)] : []),
        ]);
        if (secondScore) {
          const id = randomUUID(), version = randomUUID(), key = `${choirId}/${id}/${version}.pdf`;
          const copy = await SCORES_BUCKET.put(key, pdf, { httpMetadata: { contentType: "application/pdf" } });
          await DB.batch([
            DB.prepare("INSERT INTO scores(id,choir_id,file_name,file_name_key,current_version_id) VALUES(?,?,'另一份原谱.pdf','另一份原谱.pdf',?)").bind(id, choirId, version),
            DB.prepare("INSERT INTO score_versions(id,choir_id,score_id,version_number,object_key,size_bytes,sha256,etag,page_count,state) VALUES(?,?,?,1,?,?,?,?,?,'ready')").bind(version, choirId, id, key, pdf.length, hash, copy.etag, pageCount),
          ]);
        }
        if (transcriptionMusicXml) {
          await DB.batch([
            DB.prepare("INSERT INTO credit_entries VALUES('personal', ?, 'test', 'grant', 1, 0)").bind(accounts[1].id),
            DB.prepare("INSERT INTO credit_entries VALUES('drive', ?, 'test', 'grant', 1, 0)").bind(choirId),
          ]);
        }
        if (productAdmin) {
          if (accounts.length < 2) throw new Error("Product admin fixture requires authenticated accounts");
          const secondKey = `${adminDriveId}/${adminScoreId}/${adminVersionId}.pdf`;
          const secondObject = await SCORES_BUCKET.put(secondKey, pdf, { httpMetadata: { contentType: "application/pdf" } });
          await DB.batch([
            DB.prepare("INSERT INTO choirs(id,owner_membership_id,name,guest_admission_mode,storage_used_bytes) VALUES(?,?,'第二个云盘','open',?)").bind(adminDriveId,adminOwnerMembershipId,pdf.length),
            DB.prepare("INSERT INTO memberships(id,choir_id,user_id,display_name,status) VALUES(?,?,?,'拥有者','active')").bind(adminOwnerMembershipId,adminDriveId,accounts[0].id),
            DB.prepare("INSERT INTO scores(id,choir_id,file_name,file_name_key,current_version_id) VALUES(?,?,'另一份原谱.pdf','另一份原谱.pdf',?)").bind(adminScoreId,adminDriveId,adminVersionId),
            DB.prepare("INSERT INTO score_versions(id,choir_id,score_id,version_number,object_key,size_bytes,sha256,etag,page_count,state) VALUES(?,?,?,1,?,?,?,?,2,'ready')").bind(adminVersionId,adminDriveId,adminScoreId,secondKey,pdf.length,hash,secondObject.httpEtag),
            DB.prepare("INSERT INTO product_administrators(user_id) VALUES(?)").bind(accounts[1].id),
          ]);
        }
        if (releaseChannels) {
          // Synthetic catalog for dev-mode UI captures; it is never published.
          const id = "a".repeat(40);
          const contract = "same-page-storage-v15-sync-v1";
          const seal = JSON.stringify({ buildId: id, contract, probeDigest: "0".repeat(64), storageDigest: "0".repeat(64), files: {} });
          await platform.env.FRONTEND_RELEASES.put(`releases/${id}/sealed.json`, seal);
          await DB.batch([
            DB.prepare("INSERT INTO frontend_releases VALUES(?,?,?,?,1)").bind(id, createHash("sha256").update(seal).digest("hex"), contract, Date.now()),
            DB.prepare("INSERT INTO release_channels VALUES(1,?,?,1)").bind(id, id),
          ]);
        }
        if (seedFrontendReleases) await seedFrontendReleases(platform.env, signal, { configPath, statePath });
        else if (script === "preview") await preparePreviewRelease({ cwd, bindings: platform.env });
        if (joinCode) {
          const inviteHash = createHmac("sha256", platform.env.INVITE_SECRET).update(`join-code:${joinCode}`).digest("base64url");
          await DB.prepare("UPDATE choirs SET guest_admission_mode = 'invite', is_preview_entry = 0, join_code_hash = ? WHERE id = ?").bind(inviteHash, choirId).run();
        }
        await DB.batch([
          ["E", "Ensemble", "#a12652"], ["S", "Soprano", "#3566a6"],
          ["A", "Alto", "#8a5a13"], ["T", "Tenor", "#52763a"], ["B", "Bass", "#75529b"],
        ].flatMap(([slot, name, color], order) => [
          DB.prepare("INSERT INTO choir_shared_layer_settings (choir_id, slot, name, sort_order, default_color) VALUES (?, ?, ?, ?, ?)").bind(choirId, slot, name, order, color),
          DB.prepare("INSERT INTO annotation_layers (id, choir_id, score_id, kind, default_slot, name, sort_order, default_color) VALUES (?, ?, ?, 'shared', ?, ?, ?, ?)").bind(randomUUID(), choirId, scoreId, slot, name, order, color),
        ]));
      } finally { await platform.dispose(); }
    },
  });
  return { ...server, choirId, scoreId, versionId, fileName, pdf, buildId, accounts, joinCode, adminDriveId, adminScoreId, adminVersionId };
}
