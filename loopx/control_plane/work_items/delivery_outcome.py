from __future__ import annotations

from collections.abc import Mapping
from enum import Enum
from typing import Any

from ..effect_runtime import effect_runtime_result


class DeliveryOutcome(str, Enum):
    """Structured machine signal for what a delivery run actually advanced."""

    SURFACE_ONLY = "surface_only"
    OUTCOME_GAP = "outcome_gap"
    OUTCOME_PROGRESS = "outcome_progress"
    PRIMARY_GOAL_OUTCOME = "primary_goal_outcome"


class DeliveryTurnKind(str, Enum):
    """Compact public-safe classification for why a delivery turn counts."""

    CONTRACT_ONLY_PREPARATION = "contract_only_preparation"
    COMPACT_EVIDENCE = "compact_evidence"
    BLOCKER_WRITEBACK = "blocker_writeback"
    PRODUCT_PATH_EXECUTION = "product_path_execution"
    OUTCOME_GAP = "outcome_gap"
    UNKNOWN = "unknown"


DELIVERY_OUTCOME_CHOICES = tuple(outcome.value for outcome in DeliveryOutcome)
DELIVERY_TURN_KIND_CHOICES = tuple(kind.value for kind in DeliveryTurnKind)

MATERIAL_DELIVERY_OUTCOMES = frozenset(
    {
        DeliveryOutcome.OUTCOME_GAP,
        DeliveryOutcome.OUTCOME_PROGRESS,
        DeliveryOutcome.PRIMARY_GOAL_OUTCOME,
    }
)
ACCOUNTABLE_DELIVERY_OUTCOMES = frozenset(
    {
        DeliveryOutcome.OUTCOME_PROGRESS,
        DeliveryOutcome.PRIMARY_GOAL_OUTCOME,
    }
)
PROGRESS_DELIVERY_OUTCOMES = ACCOUNTABLE_DELIVERY_OUTCOMES

TURN_SCOPED_SETTLEMENT_REQUIREMENT = (
    "turn-scoped refresh-state requires a progress outcome or a typed blocked "
    "outcome_gap settlement"
)
TURN_SCOPED_SETTLEMENT_GAP_FALLBACK = "the settlement names no typed outcome"


def _evaluate_turn_scoped_settlement(
    delivery_outcome: Any,
    progress_observation: Mapping[str, Any] | None,
    *,
    work_item_id: str | None = None,
    replan_obligation_id: str | None = None,
) -> Mapping[str, Any]:
    outcome_wire: Any = (
        delivery_outcome.value
        if isinstance(delivery_outcome, DeliveryOutcome)
        else delivery_outcome
    )
    observation_wire: dict[str, Any] | None = (
        dict(progress_observation)
        if isinstance(progress_observation, Mapping)
        else None
    )
    result = effect_runtime_result(
        "work_item.turn_scoped_settlement.evaluate",
        {
            "delivery_outcome": outcome_wire,
            "progress_observation": observation_wire,
            "work_item_id": work_item_id,
            "replan_obligation_id": replan_obligation_id,
        },
    )
    if not isinstance(result, Mapping):
        raise TypeError("typed turn scoped settlement evaluation returned an invalid result")
    return result


def qualifies_turn_scoped_blocker_settlement(
    delivery_outcome: Any,
    progress_observation: Mapping[str, Any] | None,
    *,
    work_item_id: str | None = None,
    replan_obligation_id: str | None = None,
) -> bool:
    """Return whether an outcome gap is a typed, attributable blocker receipt."""
    return bool(
        _evaluate_turn_scoped_settlement(
            delivery_outcome,
            progress_observation,
            work_item_id=work_item_id,
            replan_obligation_id=replan_obligation_id,
        )["blocker_qualified"]
    )


def qualifies_turn_scoped_settlement(
    delivery_outcome: Any,
    progress_observation: Mapping[str, Any] | None,
    *,
    work_item_id: str | None = None,
    replan_obligation_id: str | None = None,
) -> bool:
    """Return whether one delivery record may satisfy a Turn settlement."""
    return bool(
        _evaluate_turn_scoped_settlement(
            delivery_outcome,
            progress_observation,
            work_item_id=work_item_id,
            replan_obligation_id=replan_obligation_id,
        )["qualified"]
    )


def explain_turn_scoped_settlement_gap(
    delivery_outcome: Any,
    progress_observation: Mapping[str, Any] | None,
    *,
    work_item_id: str | None = None,
    replan_obligation_id: str | None = None,
) -> str | None:
    """Name the missing typed input that keeps a Turn from settling."""
    gap = _evaluate_turn_scoped_settlement(
        delivery_outcome,
        progress_observation,
        work_item_id=work_item_id,
        replan_obligation_id=replan_obligation_id,
    )["gap"]
    return str(gap) if isinstance(gap, str) else None


def normalize_delivery_outcome(value: Any) -> DeliveryOutcome | None:
    if isinstance(value, DeliveryOutcome):
        return value
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return DeliveryOutcome(text)
    except ValueError:
        return None


def require_delivery_outcome(value: Any) -> DeliveryOutcome:
    outcome = normalize_delivery_outcome(value)
    if outcome is None:
        raise ValueError("delivery_outcome must be one of: " + ", ".join(DELIVERY_OUTCOME_CHOICES))
    return outcome


def normalize_delivery_turn_kind(value: Any) -> DeliveryTurnKind | None:
    if isinstance(value, DeliveryTurnKind):
        return value
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return DeliveryTurnKind(text)
    except ValueError:
        return None


def require_delivery_turn_kind(value: Any) -> DeliveryTurnKind:
    kind = normalize_delivery_turn_kind(value)
    if kind is None:
        raise ValueError("delivery_turn_kind must be one of: " + ", ".join(DELIVERY_TURN_KIND_CHOICES))
    return kind
