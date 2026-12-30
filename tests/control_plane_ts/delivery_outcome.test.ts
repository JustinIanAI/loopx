import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluateTurnScopedSettlement,
  explainTurnScopedSettlementGap,
  isTurnScopedBlockerSettlement,
  qualifiesTurnScopedSettlement,
} from "../../loopx/control_plane/work_items/delivery_outcome.ts";

const WORK_ITEM_ID = "todo_owed_settlement";

function blockedObservation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: "typed_progress_observation_v0",
    result_class: "blocked",
    work_item_id: WORK_ITEM_ID,
    blocker_id: "blocker_owner_gate",
    evidence_ids: ["evidence_owner_gate"],
    ...overrides,
  };
}

test("qualifying outcomes and valid blocked outcome_gap owe no settlement gap", () => {
  for (const [outcome, obs] of [
    ["outcome_progress", null],
    ["primary_goal_outcome", null],
    ["outcome_gap", blockedObservation()],
  ] as const) {
    assert.equal(qualifiesTurnScopedSettlement(outcome, obs, WORK_ITEM_ID, null), true);
    assert.equal(explainTurnScopedSettlementGap(outcome, obs, WORK_ITEM_ID, null), null);
    const evaluated = evaluateTurnScopedSettlement({
      delivery_outcome: outcome,
      progress_observation: obs,
      work_item_id: WORK_ITEM_ID,
      replan_obligation_id: null,
    });
    assert.equal(evaluated.schema_version, "turn_scoped_settlement_evaluation_v0");
    assert.equal(evaluated.qualified, true);
    assert.equal(evaluated.gap, null);
    assert.equal(evaluated.blocker_qualified, outcome === "outcome_gap");
  }
});

test("gap diagnosis names missing, wrong, or ambiguous typed inputs", () => {
  const cases: Array<[unknown, unknown, string, string | null, string | null]> = [
    [null, null, "--delivery-outcome is required", WORK_ITEM_ID, null],
    ["surface_only", null, "--delivery-outcome surface_only cannot settle a Turn", WORK_ITEM_ID, null],
    ["outcome_gap", null, "--progress-result-class blocked", WORK_ITEM_ID, null],
    ["outcome_gap", blockedObservation({ result_class: "advanced" }), "requires --progress-result-class blocked; result_class=advanced", WORK_ITEM_ID, null],
    ["outcome_gap", blockedObservation({ blocker_id: null }), "--progress-blocker-id", WORK_ITEM_ID, null],
    ["outcome_gap", blockedObservation({ evidence_ids: [] }), "--progress-evidence-id", WORK_ITEM_ID, null],
    ["outcome_gap", blockedObservation({ work_item_id: "todo_other" }), "the blocked observation must carry the settlement work item", WORK_ITEM_ID, null],
    ["outcome_gap", blockedObservation(), "--todo-id or --replan-obligation-id", WORK_ITEM_ID, "replan-owed-settlement"],
  ];
  for (const [outcome, obs, expected, workItemId, replanId] of cases) {
    assert.equal(isTurnScopedBlockerSettlement(outcome, obs, workItemId, replanId), false);
    const evaluated = evaluateTurnScopedSettlement({
      delivery_outcome: outcome,
      progress_observation: obs,
      work_item_id: workItemId,
      replan_obligation_id: replanId,
    });
    assert.equal(evaluated.qualified, false);
    assert.equal(evaluated.blocker_qualified, false);
    assert.equal(typeof evaluated.gap, "string");
    assert.ok(String(evaluated.gap).includes(expected), `expected ${expected} in ${evaluated.gap}`);
  }
});
