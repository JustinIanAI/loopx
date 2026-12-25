import { EffectRuntimeRequestError } from "../effect_runtime_errors.ts";
import { requireJsonObject } from "../runtime_decode.ts";
import type { JsonObject } from "../effect_program.ts";

export const DELIVERY_OUTCOMES = [
  "surface_only",
  "outcome_gap",
  "outcome_progress",
  "primary_goal_outcome",
] as const;

export const MATERIAL_DELIVERY_OUTCOMES = [
  "outcome_gap",
  "outcome_progress",
  "primary_goal_outcome",
] as const;

export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];
export type MaterialDeliveryOutcome =
  (typeof MATERIAL_DELIVERY_OUTCOMES)[number];

export type DeliveryClaimConflict =
  | "progress_with_preparation_only"
  | "primary_outcome_with_blocker"
  | "primary_outcome_with_followthrough";

/** Validate combinations, not prose or evidence truth. Historical readers use
 * these same codes without rewriting already committed records or receipts. */
export function diagnoseDeliveryClaim(raw: JsonObject): DeliveryClaimConflict[] {
  const outcome = String(raw.delivery_outcome ?? "").trim();
  const kind = String(raw.delivery_turn_kind ?? "").trim();
  const conflicts: DeliveryClaimConflict[] = [];
  if ((outcome === "outcome_progress" || outcome === "primary_goal_outcome")
    && kind === "contract_only_preparation") conflicts.push("progress_with_preparation_only");
  const observation = jsonObject(raw.progress_observation);
  if (outcome === "primary_goal_outcome" && (kind === "blocker_writeback"
    || (observation?.schema_version === "typed_progress_observation_v0" && observation.result_class === "blocked"))) {
    conflicts.push("primary_outcome_with_blocker");
  }
  if (outcome === "primary_goal_outcome" && raw.outcome_followthrough_required === true) {
    conflicts.push("primary_outcome_with_followthrough");
  }
  return conflicts;
}

export function validateDeliveryClaim(value: unknown): JsonObject {
  const conflicts = diagnoseDeliveryClaim(requireJsonObject(value, "delivery claim"));
  return { schema_version: "delivery_claim_validation_v0", valid: conflicts.length === 0, conflicts };
}

const STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const PROGRESS_DELIVERY_OUTCOMES = new Set<DeliveryOutcome>([
  "outcome_progress",
  "primary_goal_outcome",
]);
const PROGRESS_OUTCOME_CHOICES = "outcome_progress or primary_goal_outcome";
export const TURN_SCOPED_SETTLEMENT_GAP_FALLBACK =
  "the settlement names no typed outcome";

export function isProgressDeliveryOutcome(value: unknown): boolean {
  return typeof value === "string" && PROGRESS_DELIVERY_OUTCOMES.has(value as DeliveryOutcome);
}

function normalizeDeliveryOutcomeValue(value: unknown): DeliveryOutcome | null {
  if (value === null || value === undefined) return null;
  const candidate = String(value).trim();
  if (!candidate) return null;
  return DELIVERY_OUTCOMES.some((item) => item === candidate)
    ? (candidate as DeliveryOutcome)
    : null;
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stableIdentifier(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const candidate = String(value).trim();
  return candidate && STABLE_ID_PATTERN.test(candidate) ? candidate : null;
}

function isValidBlockedObservation(
  progressObservation: unknown,
  expectedSettlementBindingId: string | null,
): boolean {
  if (expectedSettlementBindingId === null) return false;
  const observation = jsonObject(progressObservation);
  if (
    !observation ||
    observation.schema_version !== "typed_progress_observation_v0" ||
    observation.result_class !== "blocked" ||
    stableIdentifier(observation.work_item_id) !== expectedSettlementBindingId ||
    stableIdentifier(observation.blocker_id) === null ||
    !Array.isArray(observation.evidence_ids) ||
    observation.evidence_ids.length === 0
  ) {
    return false;
  }
  return observation.evidence_ids.every(
    (evidenceId) => stableIdentifier(evidenceId) !== null,
  );
}

export function isTurnScopedSettlementOutcome(
  deliveryOutcome: unknown,
  progressObservation: unknown,
  expectedSettlementBindingId: string | null,
): boolean {
  const normalizedOutcome = normalizeDeliveryOutcomeValue(deliveryOutcome);
  if (isProgressDeliveryOutcome(normalizedOutcome)) return true;
  if (normalizedOutcome !== "outcome_gap") return false;
  return isValidBlockedObservation(progressObservation, expectedSettlementBindingId);
}

export function isTurnScopedBlockerSettlement(
  deliveryOutcome: unknown,
  progressObservation: unknown,
  workItemId: unknown = null,
  replanObligationId: unknown = null,
): boolean {
  if (
    normalizeDeliveryOutcomeValue(deliveryOutcome) !== "outcome_gap" ||
    Boolean(workItemId) === Boolean(replanObligationId)
  ) {
    return false;
  }
  const expectedBindingId = stableIdentifier(workItemId || replanObligationId);
  return isValidBlockedObservation(progressObservation, expectedBindingId);
}

export function qualifiesTurnScopedSettlement(
  deliveryOutcome: unknown,
  progressObservation: unknown,
  workItemId: unknown = null,
  replanObligationId: unknown = null,
): boolean {
  const normalized = normalizeDeliveryOutcomeValue(deliveryOutcome);
  return isProgressDeliveryOutcome(normalized) || isTurnScopedBlockerSettlement(
    normalized,
    progressObservation,
    workItemId,
    replanObligationId,
  );
}

export function explainTurnScopedSettlementGap(
  deliveryOutcome: unknown,
  progressObservation: unknown,
  workItemId: unknown = null,
  replanObligationId: unknown = null,
): string | null {
  if (
    qualifiesTurnScopedSettlement(
      deliveryOutcome,
      progressObservation,
      workItemId,
      replanObligationId,
    )
  ) {
    return null;
  }
  const normalized = normalizeDeliveryOutcomeValue(deliveryOutcome);
  if (normalized === null) {
    return (
      `--delivery-outcome is required: name ${PROGRESS_OUTCOME_CHOICES}, ` +
      "or outcome_gap together with --progress-result-class blocked"
    );
  }
  if (!isProgressDeliveryOutcome(normalized)) {
    if (normalized !== "outcome_gap") {
      return (
        `--delivery-outcome ${normalized} cannot settle a Turn: name ` +
        `${PROGRESS_OUTCOME_CHOICES}, or outcome_gap together with ` +
        "--progress-result-class blocked"
      );
    }
    const observation = jsonObject(progressObservation);
    if (
      !observation ||
      observation.schema_version !== "typed_progress_observation_v0"
    ) {
      return (
        "--delivery-outcome outcome_gap also requires a typed blocked " +
        "observation: send --progress-result-class blocked with " +
        "--progress-blocker-id and --progress-evidence-id"
      );
    }
    const resultClass = observation.result_class;
    if (resultClass !== "blocked") {
      return (
        "--delivery-outcome outcome_gap requires --progress-result-class " +
        `blocked; result_class=${resultClass || "missing"} cannot settle a Turn`
      );
    }
    if (stableIdentifier(observation.blocker_id) === null) {
      return (
        "--delivery-outcome outcome_gap with a blocked observation also " +
        "requires a stable --progress-blocker-id"
      );
    }
    const evidenceIds = observation.evidence_ids;
    if (
      !Array.isArray(evidenceIds) ||
      evidenceIds.length === 0 ||
      !evidenceIds.every((evidenceId) => stableIdentifier(evidenceId) !== null)
    ) {
      return (
        "--delivery-outcome outcome_gap with a blocked observation also " +
        "requires --progress-evidence-id"
      );
    }
    if (Boolean(workItemId) === Boolean(replanObligationId)) {
      return (
        "name exactly one settlement identity: --todo-id or " +
        "--replan-obligation-id"
      );
    }
    const expectedWorkItem = stableIdentifier(workItemId || replanObligationId);
    if (stableIdentifier(observation.work_item_id) !== expectedWorkItem) {
      return (
        "the blocked observation must carry the settlement work item; " +
        `work_item_id=${observation.work_item_id || "missing"}`
      );
    }
  }
  return TURN_SCOPED_SETTLEMENT_GAP_FALLBACK;
}

export function evaluateTurnScopedSettlement(value: unknown): JsonObject {
  const raw = requireJsonObject(value, "turn scoped settlement request");
  const deliveryOutcome = raw.delivery_outcome ?? null;
  const progressObservation = raw.progress_observation ?? null;
  const workItemId = raw.work_item_id ?? null;
  const replanObligationId = raw.replan_obligation_id ?? null;
  const blockerQualified = isTurnScopedBlockerSettlement(
    deliveryOutcome,
    progressObservation,
    workItemId,
    replanObligationId,
  );
  const qualified = qualifiesTurnScopedSettlement(
    deliveryOutcome,
    progressObservation,
    workItemId,
    replanObligationId,
  );
  const gap = qualified
    ? null
    : explainTurnScopedSettlementGap(
        deliveryOutcome,
        progressObservation,
        workItemId,
        replanObligationId,
      );
  return {
    schema_version: "turn_scoped_settlement_evaluation_v0",
    blocker_qualified: blockerQualified,
    qualified,
    gap,
  };
}

export function decodeOptionalDeliveryOutcome(
  value: unknown,
  label = "delivery_outcome",
): DeliveryOutcome | null {
  if (value === null || value === undefined || value === "") return null;
  if (DELIVERY_OUTCOMES.some((candidate) => candidate === value)) {
    return value as DeliveryOutcome;
  }
  throw new EffectRuntimeRequestError(`${label} is unsupported`);
}

export function decodeOptionalMaterialDeliveryOutcome(
  value: unknown,
  label = "delivery_outcome",
): MaterialDeliveryOutcome | null {
  const outcome = decodeOptionalDeliveryOutcome(value, label);
  if (
    outcome === null ||
    MATERIAL_DELIVERY_OUTCOMES.some((candidate) => candidate === outcome)
  ) {
    return outcome as MaterialDeliveryOutcome | null;
  }
  throw new EffectRuntimeRequestError(`${label} is not a material delivery outcome`);
}

export function isMaterialDeliveryOutcome(
  value: DeliveryOutcome | null,
): value is MaterialDeliveryOutcome {
  return MATERIAL_DELIVERY_OUTCOMES.some((candidate) => candidate === value);
}
