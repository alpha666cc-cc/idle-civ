import { describe, expect, it, vi } from "vitest";
import {
  emptyResourceAmounts,
  emptyResourceFactors,
  emptyWorkerAssignments,
  type ProductionResourceKey,
} from "../../../src/game/attributes";
import { CivilizationState } from "../../../src/game/civilizationState";
import { ExpNumber } from "../../../src/game/expNumber";
import type { FormationId } from "../../../src/game/formations";
import type { OrderId } from "../../../src/game/orders";
import { emptyStatistics } from "../../../src/game/statistics";
import {
  assignWorkersEqually,
  buyAllAffordableFree,
  createFastForwardBattleTacticsResolver,
  resolveAvailableBattles,
  runFastForward,
} from "../fastForward";
import type { FastForwardBattleTactics } from "../fastForward";

describe("fastForward play-time estimator", () => {
  it("distributes workers and power equally across gatherable resources", () => {
    let state = new CivilizationState(
      {
        ...emptyResourceAmounts(),
        food: ExpNumber.fromNumber(1e6),
        wood: ExpNumber.fromNumber(1e6),
        stone: ExpNumber.fromNumber(1e6),
        gold: ExpNumber.fromNumber(1e6),
      },
      emptyWorkerAssignments(),
      {
        townHall: 1,
        house: 2,
        people: 10,
        barracks: 1,
        powerPlant: 5,
      },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      ["age0", "age1", "age2", "age3", "age4"],
      [],
      emptyStatistics(),
    );

    state = assignWorkersEqually(state);

    // food, wood, stone, gold, military are gatherable (5 resources).
    // 10 workers -> 2 each; 5 power -> 1 each.
    const gatherable: ProductionResourceKey[] = [
      "food",
      "wood",
      "stone",
      "gold",
      "military",
    ];
    for (const resource of gatherable) {
      expect(state.getWorkerSourceWorkerCount("workers", resource).toNumber()).toBe(2);
      expect(state.getWorkerSourceWorkerCount("power", resource).toNumber()).toBe(1);
    }
    expect(state.getWorkerSourceWorkerCount("workers", "science").toNumber()).toBe(0);
    expect(state.getWorkerSourceWorkerCount("power", "science").toNumber()).toBe(0);

    // Unlock university -> 6 gatherable resources -> rebalances 10 workers across 6.
    state = new CivilizationState(
      state.resources,
      state.workers,
      { ...state.builtBuildings, university: 1 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      state.enteredAges,
      [],
      emptyStatistics(),
      {},
      ExpNumber.ONE,
      false,
      false,
      false,
      [],
      {},
      {},
      {},
      ExpNumber.ONE,
      {},
      {},
      state.workerAssignments,
    );
    state = assignWorkersEqually(state);
    const assignedSix = [
      ...gatherable,
      "science" as ProductionResourceKey,
    ].map((r) => state.getWorkerSourceWorkerCount("workers", r).toNumber());
    expect(assignedSix.reduce((a, b) => a + b, 0)).toBe(10);
    expect(Math.max(...assignedSix) - Math.min(...assignedSix)).toBeLessThanOrEqual(1);
  });

  it("free-buys affordable upgrades, research (player order), buildings, and units without spending resources", () => {
    const startingResources = {
      ...emptyResourceAmounts(),
      food: ExpNumber.fromNumber(6000),
      wood: ExpNumber.fromNumber(500),
      stone: ExpNumber.fromNumber(500),
      gold: ExpNumber.fromNumber(500),
      military: ExpNumber.fromNumber(200),
      science: ExpNumber.fromNumber(200),
    };
    const state = new CivilizationState(
      startingResources,
      emptyWorkerAssignments(),
      { townHall: 1, house: 1, farm: 9 },
      emptyResourceFactors(),
      {},
      5,
      [],
      ["age0_1_first_fire"],
      [],
      [],
      emptyStatistics(),
    );

    const next = buyAllAffordableFree(state);

    // Resources were never spent.
    expect(next.resources.food.toString()).toBe(startingResources.food.toString());
    expect(next.resources.wood.toString()).toBe(startingResources.wood.toString());
    expect(next.resources.stone.toString()).toBe(startingResources.stone.toString());
    expect(next.resources.gold.toString()).toBe(startingResources.gold.toString());
    expect(next.resources.military.toString()).toBe(startingResources.military.toString());
    expect(next.resources.science.toString()).toBe(startingResources.science.toString());
    expect(Object.keys(next.statistics.resourcesSpent)).toHaveLength(0);

    // Bought first player-order research (agriculture costs 200 science; pottery costs 2400 > 200).
    expect(next.boughtResearch).toEqual(["agriculture"]);

    // Bought buildings and units within resource limits.
    expect(next.getBuildingCount("farm")).toBeGreaterThan(9);
    expect(next.getBuildingCount("people")).toBeGreaterThan(0);
    expect(next.getUnitCount("warrior").toNumber()).toBeGreaterThan(0);
  });

  it("does not reuse a building's resource budget when capacity grows later in the pass", () => {
    const startingResources = {
      ...emptyResourceAmounts(),
      food: ExpNumber.fromNumber(200),
      wood: ExpNumber.fromNumber(100),
      peopleCapacity: ExpNumber.fromNumber(10),
    };
    const state = new CivilizationState(
      startingResources,
      emptyWorkerAssignments(),
      { townHall: 1, house: 1, people: 9 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      [],
      [],
      emptyStatistics(),
    );
    const enoughCapacity = state.upgradeBuildingLimit("people", 1_000);
    const affordablePeople = enoughCapacity.getMaxAffordableBuildings("people");
    const timing = { economyPasses: 0 };

    const next = buyAllAffordableFree(state, ({ economyPasses }) => {
      timing.economyPasses = economyPasses;
    });

    expect(next.getBuildingCount("people")).toBe(9 + affordablePeople);
    expect(next.getBuildingCount("house")).toBeGreaterThan(1);
    expect(timing.economyPasses).toBeLessThan(10);
    expect(next.resources.food.toString()).toBe(startingResources.food.toString());
    expect(next.resources.wood.toString()).toBe(startingResources.wood.toString());
  });

  it("applies unlocked tactics before Age 2 battle attempts", () => {
    const state = new CivilizationState(
      emptyResourceAmounts(),
      emptyWorkerAssignments(),
      { townHall: 1 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      ["age0", "age1"],
      [],
      emptyStatistics(),
      { warrior: ExpNumber.ONE },
    );
    const tactics: FastForwardBattleTactics = {
      formations: new Map([["warrior", "frontline"]]),
      orders: new Map(),
    };
    const resolveTactics = vi.fn(() => tactics);

    expect(state.getCurrentAge()?.key).toBe("age2");
    const next = resolveAvailableBattles(state, resolveTactics);

    expect(resolveTactics).toHaveBeenCalled();
    expect(next.getUnitFormation("warrior")).toBe("frontline");
  });

  it("uses the outcome-only check to avoid full playback for a lost battle", () => {
    const state = new CivilizationState(
      emptyResourceAmounts(),
      emptyWorkerAssignments(),
      { townHall: 1 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      ["age0", "age1"],
      [],
      emptyStatistics(),
      { warrior: ExpNumber.ONE },
    );
    const fullBattle = vi.spyOn(state, "simulateEncounter");

    expect(resolveAvailableBattles(state, () => null)).toBe(state);
    expect(fullBattle).not.toHaveBeenCalled();
  });

  it("reuses battle tactics until research or the encounter changes", () => {
    const makeState = (
      boughtResearch: string[],
      unitCounts: Record<string, ExpNumber> = {},
    ) =>
      new CivilizationState(
        emptyResourceAmounts(),
        emptyWorkerAssignments(),
        { townHall: 1 },
        emptyResourceFactors(),
        {},
        0,
        [],
        [],
        [],
        [],
        emptyStatistics(),
        unitCounts,
        ExpNumber.ONE,
        false,
        false,
        false,
        boughtResearch,
      );
    const tactics: FastForwardBattleTactics = {
      formations: new Map<string, FormationId>([["warrior", "frontline"]]),
      orders: new Map<string, OrderId>([["warrior", "focus_weak"]]),
    };
    const resolve = vi.fn(
      (_state: CivilizationState): FastForwardBattleTactics => tactics,
    );
    const getTactics = createFastForwardBattleTacticsResolver(resolve);

    getTactics(makeState([]), "age3_1_tours");
    getTactics(
      makeState([], { warrior: ExpNumber.fromNumber(100) }),
      "age3_1_tours",
    );
    expect(resolve).toHaveBeenCalledTimes(1);

    getTactics(makeState(["agriculture"]), "age3_1_tours");
    expect(resolve).toHaveBeenCalledTimes(2);

    getTactics(makeState(["agriculture"]), "age3_2_hastings");
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it("starts with autoclick 5, advances 1m steps, and takes 1m snapshots after buyout", () => {
    const stepTimings: Array<{
      gameTime: number;
      advanceMs: number;
      buyoutMs: number;
      battleMs: number;
      upgradesMs: number;
      researchMs: number;
      researchQueueMs: number;
      buildingsMs: number;
      unitsMs: number;
      workerAssignmentMs: number;
      economyPasses: number;
      researchPurchases: number;
      totalMs: number;
    }> = [];
    const result = runFastForward({
      maxGameTime: 180,
      onStepTiming: (timing) => stepTimings.push(timing),
    });

    expect(result.finalState.autoClicksPerSecond).toBe(5);
    expect(result.gameTime).toBe(180);
    expect(stepTimings.map(({ gameTime }) => gameTime)).toEqual([60, 120, 180]);
    expect(
      stepTimings.every(
        ({
          advanceMs,
          buyoutMs,
          battleMs,
          upgradesMs,
          researchMs,
          researchQueueMs,
          buildingsMs,
          unitsMs,
          workerAssignmentMs,
          totalMs,
        }) =>
          advanceMs >= 0 &&
          buyoutMs >= 0 &&
          battleMs >= 0 &&
          upgradesMs >= 0 &&
          researchMs >= 0 &&
          researchQueueMs >= 0 &&
          buildingsMs >= 0 &&
          unitsMs >= 0 &&
          workerAssignmentMs >= 0 &&
          totalMs >= advanceMs + buyoutMs + battleMs,
      ),
    ).toBe(true);

    const periodic = result.snapshots.filter((s) => s.kind === "periodic");
    expect(periodic.map((s) => s.timestamp)).toEqual([60, 120, 180]);
    // Snapshot 1 at 60s reflects the t=60s buyout rather than pre-buyout state.
    expect(periodic[0]?.population).toBeGreaterThan(0);

    const allTimestamps = result.snapshots.map((s) => s.timestamp);
    expect(new Set(allTimestamps).size).toBe(allTimestamps.length);
  }, 15_000);

  it("reports selected tactics after each 15-minute refresh", () => {
    const refreshes: number[] = [];
    const result = runFastForward({
      maxGameTime: 900,
      snapshotIntervalSeconds: 900,
      onTacticsRefresh: (gameTime) => refreshes.push(gameTime),
    });

    expect(result.gameTime).toBe(900);
    expect(refreshes).toEqual([900]);
  }, 15_000);

  it("starts with autoclick 5, advances 1m steps, and respects custom snapshot interval", () => {
    const result = runFastForward({
      maxGameTime: 1200,
      stepSeconds: 60,
      snapshotIntervalSeconds: 600,
      autoClicksPerSecond: 5,
    });

    expect(result.finalState.autoClicksPerSecond).toBe(5);
    expect(result.gameTime).toBe(1200);

    const periodicTimestamps = result.snapshots
      .filter((s) => s.kind === "periodic")
      .map((s) => s.timestamp);
    expect(periodicTimestamps).toEqual([600, 1200]);

    expect(result.finalState.getBuildingCount("people")).toBeGreaterThan(0);
    expect(result.finalState.boughtResearch.length).toBeGreaterThan(0);
  }, 15_000);
});
