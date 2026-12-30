import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

import {searchResearchRecords} from "../../deprecated/dashboard/src/features/personal-workspace/research-record-search.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("deprecated/dashboard locates package.json in the active checkout", () => {
  assert.equal(existsSync(join(repoRoot, "deprecated/dashboard/package.json")), true);
});

test("deprecated/dashboard modules import shared loopx modules directly", () => {
  assert.equal(typeof searchResearchRecords, "function");
});
