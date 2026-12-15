import { verifyAuthSchema } from "./verify-auth-schema.mjs";
import assert from "node:assert/strict";
import { createMigrationFixture } from "./migration-fixture.mjs";

const { execute: query, applyMigrations, runCli, dispose } = await createMigrationFixture();
const migration = "0026_auth_provider_identity.sql";
try {
  await applyMigrations("0001_auth_and_choirs.sql");
  await query(`INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES
    ('u1','Existing','existing@example.test',1,100,200),
    ('u2','Other','other@example.test',1,100,200);
    INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id) VALUES ('s1',9999999999999,'fixture-token',100,200,'u1');
    INSERT INTO account VALUES
    ('a1','local:credential','u1','credential','u1',NULL,NULL,NULL,NULL,NULL,NULL,'fixture-hash',100,200),
    ('a2','https://accounts.google.com','google-sub','google','u1','fixture-access','fixture-refresh',NULL,300,400,'openid email',NULL,100,200),
    ('a3','other-issuer','google-sub','google','u2',NULL,NULL,NULL,NULL,NULL,NULL,NULL,100,200);`);
  const [before] = await query("SELECT * FROM account ORDER BY id");
  await assert.rejects(applyMigrations(migration), /UNIQUE constraint failed/, "Duplicate identities must stop migration");
  assert.deepEqual((await query("SELECT * FROM account ORDER BY id"))[0], before);
  assert.equal((await query("SELECT name FROM sqlite_master WHERE name IN ('account_compat','account_provider_accountId_preflight')"))[0].length, 0);
  await query("DELETE FROM account WHERE id = 'a3'");
  const snapshotSql = "SELECT * FROM account ORDER BY id; SELECT * FROM user ORDER BY id; SELECT * FROM session ORDER BY id";
  const snapshot = await query(snapshotSql);
  await runCli(targetArgs => verifyAuthSchema("before", targetArgs));
  await applyMigrations(migration);
  await runCli(targetArgs => verifyAuthSchema("after", targetArgs));
  assert.deepEqual(await query(snapshotSql), snapshot, "Migration must preserve every stored field");
  assert.equal((await query("PRAGMA table_info(account)"))[0].find((c) => c.name === "issuer").notnull, 0);
  assert.equal((await query("PRAGMA foreign_key_check"))[0].length, 0);
  // Old and new writers coexist; distinct providers may have identical subjects.
  await query(`INSERT INTO account(id,issuer,account_id,provider_id,user_id,password,updated_at)
    VALUES ('old-write','local:credential','u2','credential','u2','old-hash',200);
    INSERT INTO account(id,account_id,provider_id,user_id,updated_at)
    VALUES ('new-write','u2','google','u2',200);`);
  await assert.rejects(query(`INSERT INTO account(id,account_id,provider_id,user_id,updated_at)
    VALUES ('duplicate','u2','google','u1',200)`), /UNIQUE constraint failed/);
  assert.equal((await query("SELECT issuer FROM account WHERE id='new-write'"))[0][0].issuer, null);
  await query("DELETE FROM user WHERE id='u2'");
  assert.equal((await query("SELECT id FROM account WHERE user_id='u2'"))[0].length, 0);
  assert.equal((await query("PRAGMA foreign_key_check"))[0].length, 0);
  console.log("Auth migration verified in local D1: conflict rollback, exact data preservation, old/new writes, uniqueness and cascade.");
} finally {
  await dispose();
}
