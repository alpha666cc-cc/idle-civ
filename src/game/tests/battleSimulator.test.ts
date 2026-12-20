import { describe, expect, it } from "vitest";
import {
  mergeSimulatorArmy,
  optimizeBattleTactics,
  solveBattlePlan,
  solveMinimumArmy,
  solveOwnedArmyTactics,
  type SimulatorHistoricalSeed,
  type SimulatorOwnedArmy,
  type SimulatorTotalArmy,
} from "../battleSimulator";
import { ExpNumber } from "../expNumber";
import { simulateBattle, simulateBattleOutcome } from "../battle";
import { findUnitDefinition, unitDefinitions } from "../units";

const battleId = "age0_1_first_fire";
const warrior = findUnitDefinition("warrior");
if (!warrior) throw new Error("The Tribesman definition is missing.");
const wolf = findUnitDefinition("wolf");
if (!wolf) throw new Error("The wolf definition is missing.");

const ownedWarriors = (count: number): SimulatorOwnedArmy =>
  new Map([["warrior", ExpNumber.fromNumber(count)]]);

const context = () => ({
  getCost: (_unitId: string, count: ExpNumber) => [
    {
      resource: "military" as const,
      base: count.mul(ExpNumber.fromNumber(20)),
      factor: 1,
      exponent: 0.5,
    },
  ],
  getResearch: () => ({ ids: [], costs: [] }),
  wins: (total: SimulatorTotalArmy) =>
    (total.get("warrior")?.toNumber() ?? 0) >= 5,
  winsWithFormations: (total: SimulatorTotalArmy) =>
    (total.get("warrior")?.toNumber() ?? 0) >= 5,
  winsWithFormationsAndOrders: (total: SimulatorTotalArmy) =>
    (total.get("warrior")?.toNumber() ?? 0) >= 5,
});

describe("battle simulator current army", () => {
  it("uses the attacker's counter damage stat when bonusVs tags match", () => {
    const pair = unitDefinitions.flatMap((attacker) =>
      unitDefinitions
        .filter(
          (target) =>
            attacker.canHit.includes(target.domain) &&
            attacker.bonusVs.some((tag) => target.tags.includes(tag)),
        )
        .map((target) => ({ attacker, target })),
    )[0];
    if (!pair) throw new Error("No counter matchup is available for testing.");

    const simulate = (bonusVsMultiplier: ExpNumber) =>
      simulateBattle(
        [
          {
            unitId: pair.attacker.key,
            count: ExpNumber.fromNumber(1e100),
            stats: pair.attacker.stats,
            bonusVsMultiplier,
          },
        ],
        [
          {
            unitId: pair.target.key,
            count: ExpNumber.fromNumber(1e100),
            stats: pair.target.stats,
          },
        ],
      );
    const findCounterHit = (battle: ReturnType<typeof simulateBattle>) =>
      battle.rounds
        .flatMap((round) => round.attacks)
        .find(
          (attack) =>
            attack.attackerId === pair.attacker.key &&
            attack.targetId === pair.target.key,
        );
    const baseHit = findCounterHit(simulate(ExpNumber.fromNumber(1.5)));
    const doubledHit = findCounterHit(simulate(ExpNumber.fromNumber(3)));

    expect(baseHit).toBeDefined();
    expect(doubledHit).toBeDefined();
    expect(
      doubledHit?.targetDamage.div(baseHit?.targetDamage ?? ExpNumber.ONE)
        .toNumber(),
    ).toBeCloseTo(2, 10);
  });

  it("accepts a matching historical seed as an immediate winning plan", () => {
    const historicalSeeds: readonly SimulatorHistoricalSeed[] = [{
      playerArmy: [{
        unitId: "warrior",
        count: "5",
        formation: "standard",
        order: "focus_weak",
      }],
    }];
    const result = solveBattlePlan(
      battleId,
      [warrior],
      context(),
      {
        ownedArmy: ownedWarriors(4),
        historicalSeeds,
        requireMixed: false,
      },
    );

    expect(result).not.toBeNull();
    expect(result?.composition.get("warrior")?.toNumber()).toBe(1);
    expect(result?.military.toNumber()).toBe(20);
  });

  it("returns a zero-cost plan when the owned army wins", () => {
    const result = solveBattlePlan(
      battleId,
      [warrior],
      context(),
      { ownedArmy: ownedWarriors(5) },
    );

    expect(result).not.toBeNull();
    expect(result?.composition.size).toBe(0);
    expect(result?.military.isZero).toBe(true);
  });

  it("uses the current formations for owned-army checks in both solvers", () => {
    const owned = ownedWarriors(5);
    const formations = new Map([["warrior", "turtle" as const]]);
    const mockContext = {
      ...context(),
      winsWithFormationsAndOrders: (
        total: SimulatorTotalArmy,
        currentFormations: ReadonlyMap<string, string>,
      ) =>
        (total.get("warrior")?.toNumber() ?? 0) >= 5 &&
        currentFormations.get("warrior") === "turtle",
    };

    const modern = solveBattlePlan(
      battleId,
      [warrior],
      mockContext,
      {
        ownedArmy: owned,
        availableFormations: ["standard", "turtle"],
        availableOrders: ["focus_weak"],
        currentFormations: formations,
      },
    );
    const legacy = optimizeBattleTactics(
      battleId,
      [warrior],
      mockContext,
      false,
      owned,
      formations,
      new Map(),
      ["standard", "turtle"],
      ["focus_weak"],
    );

    for (const result of [modern, legacy]) {
      expect(result?.composition.size).toBe(0);
      expect(result?.military.isZero).toBe(true);
      expect(result?.formations.get("warrior")).toBe("turtle");
    }
  });

  it("finds the minimum recruit threshold with the deterministic planner", () => {
    const result = solveBattlePlan(
      battleId,
      [warrior],
      context(),
      { ownedArmy: ownedWarriors(2) },
    );

    expect(result).not.toBeNull();
    expect(result?.composition.get("warrior")?.toNumber()).toBe(3);
    expect(result?.military.toNumber()).toBe(60);
  });

  it("uses a proportional reinforcement seed to retune a close owned army", () => {
    const owned = ownedWarriors(100);
    const mockContext = {
      ...context(),
      winsWithFormationsAndOrders: (
        total: SimulatorTotalArmy,
        formations: ReadonlyMap<string, string>,
      ) =>
        (total.get("warrior")?.toNumber() ?? 0) >= 101 &&
        formations.get("warrior") === "turtle",
    };

    const result = solveBattlePlan(
      "age2_2_cannae",
      [warrior],
      mockContext,
      { ownedArmy: owned },
    );

    expect(result?.composition.get("warrior")?.toNumber()).toBe(1);
    expect(result?.formations.get("warrior")).toBe("turtle");
  });

  it("lets a standard elephant close two positions to attack hoplites", () => {
    const elephant = findUnitDefinition("elephant_iron");
    const hoplite = findUnitDefinition("hoplite");
    if (!elephant || !hoplite)
      throw new Error("The elephant or hoplite definition is missing.");
    const battle = simulateBattle(
      [{ unitId: elephant.key, count: ExpNumber.ONE, stats: elephant.stats }],
      [{ unitId: hoplite.key, count: ExpNumber.ONE, stats: hoplite.stats }],
      { maxRounds: 12 },
    );
    const elephantAttacks = battle.rounds.flatMap((round) =>
      round.attacks.filter((attack) => attack.attackerId === elephant.key),
    );

    expect(elephantAttacks.length).toBeGreaterThan(0);
    expect(elephantAttacks[0].targetId).toBe(hoplite.key);
    expect(elephantAttacks[0].attackerPosition).toBe(0);
    expect(elephantAttacks[0].attackerSide).toBe("player");
    expect(elephantAttacks[0].targetSide).toBe("enemy");
    expect(elephantAttacks[0].reachableTargets).toContain(hoplite.key);
    expect(elephantAttacks[0].reachableTargetSide).toBe("enemy");
    expect(battle.rounds[0].player[0].side).toBe("player");
    expect(battle.rounds[0].enemy[0].side).toBe("enemy");
  });

  it("matches full playback outcomes without producing logs", () => {
    const player = [
      {
        unitId: warrior.key,
        count: ExpNumber.fromNumber(30),
        stats: warrior.stats,
      },
    ];
    const enemy = [
      {
        unitId: wolf.key,
        count: ExpNumber.fromNumber(8),
        stats: wolf.stats,
      },
    ];
    const full = simulateBattle(player, enemy);

    expect(simulateBattleOutcome(player, enemy)).toBe(full.outcome);
    expect(full.rounds.length).toBeGreaterThan(0);
  });

  it("merges owned units into the simulated total without charging them again", () => {
    const owned = ownedWarriors(4);
    const result = solveMinimumArmy(
      battleId,
      [warrior],
      context(),
      false,
      owned,
    );

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.composition.get("warrior")?.toNumber()).toBe(1);
    expect(result.totalComposition.get("warrior")?.toNumber()).toBe(5);
    expect(result.military.toNumber()).toBe(20);
    expect(result.orders.size).toBeGreaterThanOrEqual(0);
  });

  it("chooses a lower-casualty formation instead of the first winning default", () => {
    const fireShip = findUnitDefinition("fire_ship");
    if (!fireShip) throw new Error("The fire ship definition is missing.");
    const result = solveMinimumArmy(
      "age2_2_cannae",
      [warrior, fireShip],
      {
        ...context(),
        wins: (total: SimulatorTotalArmy) =>
          (total.get("warrior")?.toNumber() ?? 0) >= 1 &&
          (total.get("fire_ship")?.toNumber() ?? 0) >= 1,
        winsWithFormationsAndOrders: () => true,
        getBattleMetrics: (
          _total: SimulatorTotalArmy,
          formations: ReadonlyMap<string, string>,
        ) => ({
          playerCasualties: ExpNumber.ZERO,
          enemyCasualties: ExpNumber.ZERO,
          playerCasualtyRate:
            formations.get("warrior") === "backline" ? 0 : 1,
          enemyCasualtyRate: 0,
        }),
      },
      true,
    );

    expect(result?.formations.get("warrior")).toBe("backline");
  });

  it("returns no additional recruits when the current army already wins", () => {
    const owned = ownedWarriors(5);
    const result = solveMinimumArmy(
      battleId,
      [warrior],
      {
        ...context(),
        winsWithFormations: (total: SimulatorTotalArmy) =>
          (total.get("warrior")?.toNumber() ?? 0) >= 5,
        winsWithFormationsAndOrders: (total: SimulatorTotalArmy) =>
          (total.get("warrior")?.toNumber() ?? 0) >= 5,
      },
      false,
      owned,
    );

    expect(result?.composition.size).toBe(0);
    expect(result?.totalComposition.get("warrior")?.toNumber()).toBe(5);
    expect(result?.military.isZero).toBe(true);
    expect(result?.formations.size).toBeGreaterThanOrEqual(0);
    expect(result?.orders.size).toBeGreaterThanOrEqual(0);
  });

  it("skips solo recruit searches that cannot hit every enemy domain", () => {
    const galleon = findUnitDefinition("galleon");
    if (!galleon) throw new Error("The galleon definition is missing.");
    let incompatibleSoloProbes = 0;
    const wins = (total: SimulatorTotalArmy) => {
      const warriorCount = total.get("warrior") ?? ExpNumber.ZERO;
      const galleonCount = total.get("galleon") ?? ExpNumber.ZERO;
      if (warriorCount.gt(ExpNumber.ZERO) && galleonCount.isZero) {
        incompatibleSoloProbes += 1;
      }
      return galleonCount.gte(ExpNumber.ONE);
    };

    const result = solveMinimumArmy(
      "age4_2_lepanto",
      [warrior, galleon],
      {
        ...context(),
        wins,
        winsWithFormations: wins,
        winsWithFormationsAndOrders: wins,
      },
      true,
    );

    expect(warrior.canHit).not.toContain("naval");
    expect(galleon.canHit).toContain("naval");
    expect(incompatibleSoloProbes).toBe(0);
    expect(result?.composition.get("galleon")?.toNumber()).toBe(1);
  });

  it("passes only new unit types to the research cost evaluator", () => {
    const owned = new Map([["warrior", ExpNumber.fromNumber(4)]]);
    const result = solveMinimumArmy(
      battleId,
      [warrior],
      {
        ...context(),
        getResearch: (unitIds) => ({
          ids: unitIds,
          costs: [
            {
              resource: "science",
              base: ExpNumber.fromNumber(100),
              factor: 1,
              exponent: 0.5,
            },
          ],
        }),
        winsWithFormations: (total: SimulatorTotalArmy) =>
          (total.get("warrior")?.toNumber() ?? 0) >= 5,
        winsWithFormationsAndOrders: (total: SimulatorTotalArmy) =>
          (total.get("warrior")?.toNumber() ?? 0) >= 5,
      },
      false,
      owned,
    );

    expect(result?.research.ids).toEqual([]);
  });

  it("adds counts for different unit types", () => {
    const total = mergeSimulatorArmy(
      ownedWarriors(2),
      new Map([
        ["warrior", ExpNumber.fromNumber(3)],
        ["slinger", ExpNumber.fromNumber(4)],
      ]),
    );

    expect(total.get("warrior")?.toNumber()).toBe(5);
    expect(total.get("slinger")?.toNumber()).toBe(4);
  });

  it("solves winning formations and orders for owned army without buying anything", () => {
    const owned = ownedWarriors(3);
    const mockContext = {
      ...context(),
      // Standard loses, but turtle wins!
      winsWithFormationsAndOrders: (
        total: SimulatorTotalArmy,
        formations: ReadonlyMap<string, string>,
      ) => {
        const warriorCount = total.get("warrior")?.toNumber() ?? 0;
        return warriorCount >= 3 && formations.get("warrior") === "turtle";
      },
    };

    const result = solveOwnedArmyTactics(
      battleId,
      mockContext,
      owned,
      ["standard", "turtle", "frontline"],
      ["focus_weak"],
    );

    expect(result).not.toBeNull();
    expect(result?.composition.size).toBe(0);
    expect(result?.military.isZero).toBe(true);
    expect(result?.formations.get("warrior")).toBe("turtle");
  });

  it("returns null from solveOwnedArmyTactics when owned army cannot win", () => {
    const owned = ownedWarriors(1);
    const mockContext = {
      ...context(),
      winsWithFormationsAndOrders: () => false,
    };

    const result = solveOwnedArmyTactics(
      battleId,
      mockContext,
      owned,
      ["standard", "turtle"],
      ["focus_weak"],
    );

    expect(result).toBeNull();
  });
});
