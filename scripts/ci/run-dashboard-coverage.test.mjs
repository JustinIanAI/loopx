import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  buildDashboardCoverageSteps,
  createRepoRootAnchorPlugin,
  resolveDashboardCoverageDir,
} from "./run-dashboard-coverage.mjs";

test("dashboard coverage steps resolve deprecated/dashboard and honor LOOPX_DASHBOARD_DIR", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "loopx-cov-runner-deprecated-"));
  try {
    const deprecatedDir = resolve(root, "deprecated/dashboard");
    const customDir = resolve(root, "custom/dashboard");
    await mkdir(deprecatedDir, { recursive: true });
    await writeFile(resolve(deprecatedDir, "package.json"), "{}\n");
    await mkdir(customDir, { recursive: true });
    await writeFile(resolve(customDir, "package.json"), "{}\n");

    const steps = buildDashboardCoverageSteps(root, "");
    assert.equal(steps.length, 3);
    assert.equal(steps[0].cwd, root);
    assert.ok(
      steps[0].args.includes(
        "deprecated/dashboard/src/features/personal-workspace/agent-family.ts",
      ),
    );
    assert.equal(steps[1].cwd, deprecatedDir);
    assert.ok(
      steps[2].args.includes(
        "deprecated/dashboard/smoke/dashboard-coverage-runner.mjs",
      ),
    );
    assert.ok(
      steps[2].args.includes(
        "--include=deprecated/dashboard/node_modules/.cache/loopx-agent-family/agent-family.js",
      ),
    );

    const explicitSteps = buildDashboardCoverageSteps(
      root,
      "custom/dashboard",
    );
    assert.equal(explicitSteps[1].cwd, customDir);
    assert.ok(
      explicitSteps[0].args.includes(
        "custom/dashboard/src/features/personal-workspace/agent-family.ts",
      ),
    );

    assert.throws(
      () => resolveDashboardCoverageDir(root, "../outside"),
      /must stay inside the repository root/,
    );
    assert.throws(
      () => resolveDashboardCoverageDir(root, "missing/dashboard"),
      /does not contain package\.json/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("createRepoRootAnchorPlugin re-anchors relocated depth-3 examples/loopx imports", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "loopx-dashboard-cov-anchor-"));
  try {
    const dashboardDir = resolve(root, "deprecated/dashboard");
    const importer = resolve(dashboardDir, "src/data/status.ts");
    await mkdir(resolve(dashboardDir, "src/data"), { recursive: true });
    await mkdir(resolve(root, "examples"), { recursive: true });
    await writeFile(resolve(root, "examples/status.example.json"), "{}\n", "utf8");

    const plugin = createRepoRootAnchorPlugin(dashboardDir, root);
    let captured = null;
    const context = {
      async resolve(specifier) {
        captured = specifier;
        return { id: specifier };
      },
    };

    const rewritten = await plugin.resolveId.call(
      context,
      "../../../../../examples/status.example.json",
      importer,
      {},
    );
    assert.deepEqual(rewritten, { id: "../../../../examples/status.example.json" });
    assert.equal(captured, "../../../../examples/status.example.json");

    const untouched = await plugin.resolveId.call(
      context,
      "../views/decision-research-surface",
      importer,
      {},
    );
    assert.equal(untouched, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
