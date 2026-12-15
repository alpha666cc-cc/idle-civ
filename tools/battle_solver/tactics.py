"""Optimize formations and orders for fixed compositions from battle plans."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from .battle import simulate_battle_summary
from .expnumber import ExpNumber
from .problems import iter_problems

DEFAULT_FORMATION = "standard"
DEFAULT_ORDER = "focus_weak"


def _serialize_count(count: int) -> dict:
    return ExpNumber.from_number(count).serialize()


def _serialize_exp(value: ExpNumber) -> dict:
    return value.serialize()


def _load_json_lines(path: Path) -> list[dict]:
    rows: list[dict] = []
    with open(path, "r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as error:
                raise ValueError(f"{path}:{line_number}: invalid JSON: {error}") from error
    return rows


def _player_stacks(
    problem: dict,
    composition: dict[str, int],
    formations: dict[str, str],
    orders: dict[str, str],
) -> list[dict]:
    stacks: list[dict] = []
    for unit_id, count in sorted(composition.items()):
        if count <= 0:
            continue
        stats = problem["candidateStats"].get(unit_id)
        if stats is None:
            raise ValueError(f"missing candidate stats for {unit_id}")
        stacks.append(
            {
                "unitId": unit_id,
                "count": _serialize_count(count),
                "stats": stats,
                "formation": formations[unit_id],
                "order": orders[unit_id],
            }
        )
    return stacks


def _casualty_rate(initial: ExpNumber, survivors: ExpNumber) -> float:
    if initial.is_zero:
        return 0.0
    return initial.sub(survivors).div(initial).mul(ExpNumber.from_number(100)).to_number()


def _evaluate(
    problem: dict,
    composition: dict[str, int],
    formations: dict[str, str],
    orders: dict[str, str],
) -> tuple[tuple[int, float], dict]:
    summary = simulate_battle_summary(
        problem,
        _player_stacks(problem, composition, formations, orders),
        problem["enemyStacks"],
        int(problem.get("maximumRounds", 101)),
    )
    initial_players = ExpNumber.from_number(sum(composition.values()))
    initial_enemies = ExpNumber.ZERO
    for stack in problem["enemyStacks"]:
        initial_enemies = initial_enemies.add(ExpNumber.from_serialized(stack["count"]))

    player_survivors = summary["playerSurvivors"]
    enemy_survivors = summary["enemySurvivors"]
    player_casualties = ExpNumber.max(
        ExpNumber.ZERO,
        initial_players.sub(player_survivors),
    )
    enemy_casualties = ExpNumber.max(
        ExpNumber.ZERO,
        initial_enemies.sub(enemy_survivors),
    )
    player_rate = _casualty_rate(initial_players, player_survivors)
    enemy_rate = _casualty_rate(initial_enemies, enemy_survivors)
    outcome_priority = {
        "player": 0,
        "stalemate": 1,
        "enemy": 2,
    }.get(summary["outcome"], 3)
    objective = (outcome_priority, player_rate)
    result = {
        "formations": dict(formations),
        "orders": dict(orders),
        "outcome": summary["outcome"],
        "playerCasualties": _serialize_exp(player_casualties),
        "enemyCasualties": _serialize_exp(enemy_casualties),
        "playerCasualtyRate": player_rate,
        "enemyCasualtyRate": enemy_rate,
    }
    return objective, result


def _optimize(
    problem: dict,
    composition: dict[str, int],
    passes: int,
) -> tuple[tuple[int, float], dict, dict, int, tuple[int, float]]:
    unit_ids = sorted(composition)
    available_formations = sorted(problem["availableFormations"])
    available_orders = sorted(problem["availableOrders"])
    if DEFAULT_FORMATION not in available_formations:
        raise ValueError(f"problem lacks {DEFAULT_FORMATION} formation")
    if DEFAULT_ORDER not in available_orders:
        raise ValueError(f"problem lacks {DEFAULT_ORDER} order")

    formations = {unit_id: DEFAULT_FORMATION for unit_id in unit_ids}
    orders = {unit_id: DEFAULT_ORDER for unit_id in unit_ids}
    baseline_objective, baseline = _evaluate(
        problem,
        composition,
        formations,
        orders,
    )
    current_objective = baseline_objective
    simulations = 1

    for _ in range(passes):
        changed = False
        for unit_id in unit_ids:
            best_objective = current_objective
            best_formation = formations[unit_id]
            best_order = orders[unit_id]
            for formation in available_formations:
                for order in available_orders:
                    trial_formations = dict(formations)
                    trial_orders = dict(orders)
                    trial_formations[unit_id] = formation
                    trial_orders[unit_id] = order
                    objective, _ = _evaluate(
                        problem,
                        composition,
                        trial_formations,
                        trial_orders,
                    )
                    simulations += 1
                    if objective < best_objective:
                        best_objective = objective
                        best_formation = formation
                        best_order = order
            if (
                best_formation != formations[unit_id]
                or best_order != orders[unit_id]
            ):
                formations[unit_id] = best_formation
                orders[unit_id] = best_order
                current_objective = best_objective
                changed = True
        if not changed:
            break

    optimized_objective, optimized = _evaluate(
        problem,
        composition,
        formations,
        orders,
    )
    simulations += 1
    return (
        baseline_objective,
        baseline,
        optimized,
        simulations,
        optimized_objective,
    )


def _plan_entry(
    plan_row: dict,
    problem: dict,
    passes: int,
) -> dict:
    composition = {
        unit_id: int(count)
        for unit_id, count in plan_row["plan"]["composition"].items()
        if int(count) > 0
    }
    (
        baseline_objective,
        baseline,
        optimized,
        simulations,
        optimized_objective,
    ) = _optimize(
        problem,
        composition,
        passes,
    )
    return {
        "sourceFingerprint": plan_row["fingerprint"],
        "battleId": plan_row["battleId"],
        "researchHash": plan_row["researchHash"],
        "researchCount": len(plan_row["researchIds"]),
        "unitComposition": composition,
        "availableFormations": sorted(problem["availableFormations"]),
        "availableOrders": sorted(problem["availableOrders"]),
        "baseline": baseline,
        "optimized": optimized,
        "improved": optimized_objective < baseline_objective,
        "searchStats": {
            "simulations": simulations,
            "passes": passes,
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Optimize formations and orders for fixed battle plans.",
    )
    parser.add_argument("--plans", default="data/battle-plans/plans.jsonl")
    parser.add_argument("--problems", default="sim-output/battle-problems/problems.jsonl")
    parser.add_argument("--output", default="sim-output/battle-tactics-optimized.jsonl")
    parser.add_argument("--passes", type=int, default=4)
    args = parser.parse_args(argv)

    plan_rows = _load_json_lines(Path(args.plans))
    problems = {
        problem["fingerprint"]: problem
        for problem in iter_problems(Path(args.problems))
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)

    matched = 0
    written = 0
    skipped = 0
    with open(output, "w", encoding="utf-8") as handle:
        for plan_row in plan_rows:
            problem = problems.get(plan_row.get("fingerprint"))
            if problem is None or "plan" not in plan_row:
                skipped += 1
                continue
            matched += 1
            entry = _plan_entry(plan_row, problem, args.passes)
            handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
            handle.flush()
            written += 1
            print(
                f"{entry['battleId']} {entry['sourceFingerprint'][:12]} "
                f"-> {'improved' if entry['improved'] else 'unchanged'}"
            )

    print(
        f"Processed {len(plan_rows)} plan row(s); matched {matched}; "
        f"wrote {written}; skipped {skipped} to {output}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
