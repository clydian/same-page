import * as fc from "fast-check";
import { noCapabilities } from "../../shared/drive-permissions";
import { beforeEach, describe, expect, it } from "vitest";

import {
  cachedDriveName,
  captureDriveLibraryOwner,
  clearDriveLibraryCache,
  driveCacheOwnerKey,
  getDriveLibraryCacheDiagnostics,
  invalidateDriveLibrary,
  prepareDriveLibraryReturn,
  readDriveSummary,
  readDriveLibrary,
  readReturningDriveCacheOwner,
  rememberDriveLibrary,
  rememberDriveSummary,
} from "./drive-library-cache";

const result = {
  scores: [],
  storage: { usedBytes: 0, limitBytes: 1_073_741_824 },
  permissions: { capabilities: noCapabilities() },
};

describe("drive library cache", () => {
  beforeEach(clearDriveLibraryCache);

  it("keeps only the active account's snapshots, headings and prepared return", async () => {
    const drives = ["one", "two"];
    const owners = ["alice", "bob"].map(user => driveCacheOwnerKey(user, "one"));
    const first = { owner: owners[0], id: drives[0] };
    const step = fc.record({
      action: fc.constantFrom("save", "summary", "read", "deny", "return", "logout"),
      owner: fc.constantFrom(...owners),
      id: fc.constantFrom(...drives),
    });

    await fc.assert(fc.property(fc.array(step, { maxLength: 24 }), steps => {
      clearDriveLibraryCache();
      const names = new Map<string, string>();
      const versions = new Map<string, number>();
      let active: typeof owners[number] | undefined;
      let returning: string | undefined;
      let session: AbortSignal | undefined;

      for (const [version, { action, owner, id }] of steps.entries()) {
        // Preparing a return (possibly from a stale page) cannot start a session.
        const logout = action === "logout";
        const switched = action !== "return" && owner !== active;
        if (logout || switched) {
          active = logout ? undefined : owner;
          names.clear();
          versions.clear();
          returning = undefined;
        }
        const choir = { id, name: owner + version, guestAdmissionMode: "invite" as const };
        if (logout) clearDriveLibraryCache();
        if (action === "read") expect(readDriveLibrary(owner, id)?.updatedAt).toBe(versions.get(id));
        if (action === "save") {
          rememberDriveLibrary(owner, id, { choir, result }, version);
          versions.set(id, version);
          names.set(id, choir.name);
        }
        if (action === "summary") {
          rememberDriveSummary(owner, choir);
          names.set(id, choir.name);
        }
        if (action === "deny") {
          invalidateDriveLibrary(owner, id);
          names.delete(id);
          versions.delete(id);
          if (returning === id) returning = undefined;
        }
        if (action === "return") {
          prepareDriveLibraryReturn(owner, id);
          if (active === owner && versions.has(id)) returning = id;
        }

        if (session) expect(session.aborted).toBe(logout || switched);
        for (const drive of drives) {
          for (const user of owners) {
            expect(cachedDriveName(user, drive)).toBe(user === active ? names.get(drive) : undefined);
          }
          expect(readReturningDriveCacheOwner(drive)).toBe(returning === drive ? active : null);
          if (!active) continue;
          expect(readDriveSummary(active, drive)?.name).toBe(names.get(drive));
          const version = versions.get(drive);
          expect(readDriveLibrary(active, drive)).toEqual(version === undefined ? null : {
            choir: { ...choir, id: drive, name: active + version }, result, updatedAt: version,
          });
        }
        session = active && captureDriveLibraryOwner(active);
        if (active) expect(session?.aborted).toBe(false);
      }
    }), {
      seed: 1337, numRuns: 48,
      // Pin the successful return and selective denial even when random paths are short.
      examples: [[[
        { ...first, action: "save" },
        { ...first, action: "save", id: drives[1] },
        { ...first, action: "return" },
        { ...first, action: "deny" },
        { ...first, action: "return", id: drives[1] },
        { ...first, action: "deny" },
        { ...first, action: "logout" },
      ]]],
    });
  });

  it("exposes only sanitized cache lifecycle diagnostics", () => {
    const owner = driveCacheOwnerKey("private-user-id", "private-drive-id");
    rememberDriveLibrary(owner, "private-drive-id", {
      choir: {
        id: "private-drive-id",
        name: "Private drive name",
        guestAdmissionMode: "invite",
      },
      result,
    });
    prepareDriveLibraryReturn(owner, "private-drive-id");
    readDriveLibrary(owner, "private-drive-id");

    const diagnostics = getDriveLibraryCacheDiagnostics();
    expect(diagnostics.at(-1)).toMatchObject({
      event: "read-hit",
      ownerKind: "user",
      libraryCount: 1,
      hasReturningDrive: true,
    });
    expect(JSON.stringify(diagnostics)).not.toContain("private");
  });
});
