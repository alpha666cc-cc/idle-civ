/**
 * Fast-forward play-time estimator.
 *
 * Approximates an active playthrough using coarse time skips (`advanceTime(60)`)
 * instead of per-second ticks:
 *   1. Start with auto-clicker enabled (default 5 clicks/s).
 *   2. Each minute, resolve winnable battles, enter any completed age, and
 *      free-buy everything affordable under current resources (upgrades,
 *      research in `player` order, buildings, roster units) *without* spending
 *      resources.
 *   3. Auto-assign every active worker source (human workers, and power once
 *      power plants unlock) equally across all gatherable production resources.
 *   4. Advance 1 minute (`advanceTime(60)`) and repeat, recording snapshots
 *      every 1 minute (60s) and on age/battle milestones.
 */
import { ageDefinitions } from "../../src/game/ages.js";
import {
  emptyWorkerAssignments,
  producerResourceKeys,
  type ProductionResourceKey,
} from "../../src/game/attributes.js";
import {
  buildingDefinitions,
  type BuildingKey,
} from "../../src/game/buildings.js";
import { CivilizationState } from "../../src/game/civilizationState.js";
import { ExpNumber } from "../../src/game/expNumber.js";
import { findEncounterDefinition } from "../../src/game/encounters.js";
import { researchDefinitions } from "../../src/game/research.js";
import { upgradeDefinitions } from "../../src/game/upgrades.js";
import {
  type SimulationEvent,
  type SimulationEventType,
  type SimulationSnapshot,
  type SnapshotKind,
  type SnapshotTiming,
  resolveAgeId,
} from "./simulation.js";
import {
  ensureDiskCacheLoaded,
  getCachedSimulatorBattlePlan,
  getOptimizedFastForwardBattleTactics,
  getPlayerResearchQueue,
  getSimulatorBattlePlan,
} from "./strategies.js";

export interface FastForwardMilestone {
  label: string;
  at: number;
}

export interface FastForwardConfig {
  /** Initial auto-clicks per second (default 5). */
  autoClicksPerSecond: number;
  /** Simulated seconds per fast-forward step (default 60 = 1 minute). */
  stepSeconds: number;
  /** Seconds between periodic snapshots (default 60 = 1 minute). */
  snapshotIntervalSeconds: number;
  /** Hard cap on simulated seconds (default 864000 = 10 days). */
  maxGameTime: number;
  /** Optional age id to stop at (e.g. "age1"). Defaults to completing age6. */
  targetAge?: string;
  /** Optional encounter id to stop at once it is defeated (e.g. "age5_boss_ww1"). */
  targetEncounter?: string;
  /** Optional population target to stop at (e.g. 1e10). */
  stopPopulation?: ExpNumber;
  /** Starting state; defaults to a fresh CivilizationState. */
  initialState?: CivilizationState;
  /** Whether to record snapshots (default true). */
  recordSnapshots: boolean;
  onSnapshot?: (
    snapshot: SimulationSnapshot,
    index: number,
    state: CivilizationState,
  ) => void;
  onEvent?: (event: SimulationEvent) => void;
  onMilestone?: (milestone: FastForwardMilestone) => void;
  onStepTiming?: (timing: FastForwardStepTiming) => void;
  onTacticsRefresh?: (
    gameTime: number,
    state: CivilizationState,
    tactics: FastForwardBattleTactics,
  ) => void;
}

export interface FastForwardResult {
  success: boolean;
  arrived: boolean;
  gameTime: number;
  wallMs: number;
  terminationReason: string;
  finalState: CivilizationState;
  snapshots: SimulationSnapshot[];
  events: SimulationEvent[];
  milestones: FastForwardMilestone[];
}

export interface FastForwardBuyoutTiming {
  upgradesMs: number;
  researchMs: number;
  /** Included in researchMs; isolates queue construction and ranking. */
  researchQueueMs: number;
  buildingsMs: number;
  unitsMs: number;
  workerAssignmentMs: number;
  economyPasses: number;
  researchPurchases: number;
}

export interface FastForwardStepTiming extends FastForwardBuyoutTiming {
  gameTime: number;
  advanceMs: number;
  buyoutMs: number;
  battleMs: number;
  totalMs: number;
}

const DEFAULT_CONFIG: FastForwardConfig = {
  autoClicksPerSecond: 5,
  stepSeconds: 60,
  snapshotIntervalSeconds: 60,
  maxGameTime: 864_000,
  recordSnapshots: true,
};

const POPULATION_GATES = [90, 200, 500, 1000, 5000, 10000] as const;

const MILESTONE_UPGRADES = new Set([
  "wonder0",
  "wonder_a2_military",
  "wonder_a2_science",
  "wonder_a2_trade",
  "wonder_a2_metalwork",
  "wonder_a4_encyclopedia",
  "wonder_a5_dam",
  "wonder_a5_engine",
]);

const workerResourceKeys = Object.keys(
  emptyWorkerAssignments(),
) as ProductionResourceKey[];

export type FastForwardBattleTactics = Pick<
  NonNullable<ReturnType<typeof getOptimizedFastForwardBattleTactics>>,
  "formations" | "orders"
> | null;

export type FastForwardBattleTacticsResolver = (
  state: CivilizationState,
  battleId: string,
) => FastForwardBattleTactics;

/**
 * Tactics are reused until either the encounter or researched technologies change.
 * Army counts and resource costs do not affect this fast-forward decision.
 */
export const createFastForwardBattleTacticsResolver = (
  resolve: (state: CivilizationState) => FastForwardBattleTactics = (state) => {
    return getOptimizedFastForwardBattleTactics(state);
  },
): FastForwardBattleTacticsResolver => {
  const cache = new Map<string, FastForwardBattleTactics>();

  return (state, battleId) => {
    const key = JSON.stringify([
      battleId,
      [...state.boughtResearch].sort(),
    ]);
    if (!cache.has(key)) cache.set(key, resolve(state));
    return cache.get(key) ?? null;
  };
};

/**
 * Distribute each available worker source (human workers, power, etc.) equally
 * across all currently gatherable production resources.
 */
export function assignWorkersEqually(
  state: CivilizationState,
): CivilizationState {
  const gatherable = workerResourceKeys.filter((key) =>
    state.isResourceGatherable(key),
  );
  if (gatherable.length === 0) return state;

  let next = state;
  for (const source of next.getAvailableWorkerSources()) {
    const rawCapacity = next.getWorkerSourceCapacity(source.id).toNumber();
    if (!Number.isFinite(rawCapacity) || rawCapacity < 0) continue;
    const total = Math.floor(rawCapacity);
    const base = Math.floor(total / gatherable.length);
    const remainder = total % gatherable.length;
    const targets = new Map<ProductionResourceKey, number>(
      gatherable.map((resource, index) => [
        resource,
        base + (index < remainder ? 1 : 0),
      ]),
    );

    for (const resource of workerResourceKeys) {
      const current = Math.round(
        next.getWorkerSourceWorkerCount(source.id, resource).toNumber(),
      );
      const target = targets.get(resource) ?? 0;
      if (current > target) {
        next = next.unassignWorkerFromSource(
          source.id,
          resource,
          current - target,
        );
      }
    }

    for (const resource of gatherable) {
      const current = Math.round(
        next.getWorkerSourceWorkerCount(source.id, resource).toNumber(),
      );
      const target = targets.get(resource) ?? 0;
      if (current < target) {
        next = next.assignWorkerFromSource(
          source.id,
          resource,
          target - current,
        );
      }
    }
  }
  return next;
}

/** Resolve every currently winnable battle using the selected tactics. */
export function resolveAvailableBattles(
  state: CivilizationState,
  getBattleTactics: FastForwardBattleTacticsResolver =
    createFastForwardBattleTacticsResolver(),
): CivilizationState {
  let next = state;
  while (true) {
    const battle = next.getNextBattle();
    if (!battle) break;
    const tactics = getBattleTactics(next, battle.key);
    if (tactics) {
      for (const [unitId, formation] of tactics.formations) {
        next = next.setUnitFormation(unitId, formation);
      }
      for (const [unitId, order] of tactics.orders) {
        next = next.setUnitOrder(unitId, order);
      }
    }
    if (next.simulateEncounterOutcome(battle.key) !== "player") break;
    const simulation = next.simulateEncounter(battle.key);
    if (!simulation || simulation.outcome !== "player") break;
    const resolved = next.resolveBattle(battle.key, simulation);
    if (resolved === next) break;
    next = resolved;
  }
  return next;
}

/**
 * Buy everything affordable under current resources (upgrades, research in
 * `player` order, buildings, and roster units) without deducting resources.
 */
export function buyAllAffordableFree(
  state: CivilizationState,
  onTiming?: (timing: FastForwardBuyoutTiming) => void,
): CivilizationState {
  let next = state;
  const timing: FastForwardBuyoutTiming = {
    upgradesMs: 0,
    researchMs: 0,
    researchQueueMs: 0,
    buildingsMs: 0,
    unitsMs: 0,
    workerAssignmentMs: 0,
    economyPasses: 0,
    researchPurchases: 0,
  };
  let economyChanged = true;
  const buildingBudgets = new Map<string, CivilizationState["resources"]>();
  while (economyChanged) {
    timing.economyPasses += 1;
    economyChanged = false;

    let phaseStarted = performance.now();
    for (const upgrade of upgradeDefinitions) {
      if (next.getUpgradeFailureReason(upgrade.key) === null) {
        const bought = next
          .setFreeUpgrades(true)
          .buyUpgrade(upgrade.key)
          .setFreeUpgrades(false);
        if (bought !== next) {
          next = bought;
          economyChanged = true;
        }
      }
    }
    timing.upgradesMs += performance.now() - phaseStarted;

    phaseStarted = performance.now();
    while (true) {
      // Research purchases share the next ordinal cost: if that cost is under
      // the current science balance, buy the next unlocked tech without
      // deducting from that balance.
      const nextResearchCost = next.getResearchNextCost();
      if (
        nextResearchCost.some(
          ({ resource, base }) => next.resources[resource].lt(base),
        )
      ) break;
      const queueStarted = performance.now();
      const queue = getPlayerResearchQueue(next);
      timing.researchQueueMs += performance.now() - queueStarted;
      const nextResearch = queue.find(
        (id) => !next.isResearchBought(id) && next.isResearchUnlocked(id),
      );
      if (!nextResearch) break;
      const bought = next.buyResearch(nextResearch, true);
      if (bought === next) break;
      next = bought;
      timing.researchPurchases += 1;
      economyChanged = true;
    }
    timing.researchMs += performance.now() - phaseStarted;

    phaseStarted = performance.now();
    for (const building of buildingDefinitions) {
      if (!next.isBuildingAvailable(building.key)) continue;
      if (next.isBuildingAtCapacity(building.key)) continue;
      let budget = buildingBudgets.get(building.key);
      if (!budget) {
        budget = { ...next.resources };
        buildingBudgets.set(building.key, budget);
      }
      const count = next.getMaxAffordableBuildings(building.key, budget);
      if (count > 0) {
        const cost = next.getBuildingCost(
          building.key,
          next.getBuildingCount(building.key),
          count,
        );
        const built = next
          .setFreeBuildings(true)
          .build(building.key, count)
          .setFreeBuildings(false);
        if (built !== next) {
          next = built;
          budget = { ...budget };
          for (const { resource, base } of cost) {
            budget[resource] = ExpNumber.max(
              ExpNumber.ZERO,
              budget[resource].sub(base),
            );
          }
          buildingBudgets.set(building.key, budget);
          economyChanged = true;
        }
      }
    }
    timing.buildingsMs += performance.now() - phaseStarted;
  }

  let phaseStarted = performance.now();
  for (const unit of next.getRosterUnits()) {
    const count = next.getMaxAffordableUnits(unit.key);
    if (count > 0) {
      next = next
        .setFreeUnits(true)
        .buyUnit(unit.key, count)
        .setFreeUnits(false);
    }
  }
  timing.unitsMs = performance.now() - phaseStarted;

  phaseStarted = performance.now();
  next = assignWorkersEqually(next);
  timing.workerAssignmentMs = performance.now() - phaseStarted;
  onTiming?.(timing);
  return next;
}

const buildStateSummary = (state: CivilizationState) => {
  const buildingByCapacityKey = new Map(
    buildingDefinitions.map((building) => [
      `${building.key}Capacity`,
      building.key,
    ]),
  );
  const resources = Object.fromEntries(
    Object.entries(state.resources).map(([resource, amount]) => {
      const buildingKey = buildingByCapacityKey.get(resource);
      const value = buildingKey ? state.getBuildingMax(buildingKey) : amount;
      return [resource, value.toString()];
    }),
  );
  const productionRates = Object.fromEntries(
    producerResourceKeys.map((key) => [
      key,
      state.computeResourceRate(key).toString(),
    ]),
  );
  return {
    age: state.getCurrentAge()?.key ?? "unknown",
    population: state.population.toNumber(),
    resources,
    workers: Object.fromEntries(
      Object.entries(state.workers).map(([key, count]) => [
        key,
        count.toString(),
      ]),
    ),
    researches: [...state.boughtResearch],
    buildings: Object.entries(state.builtBuildings).map(([building, count]) => ({
      building: building as BuildingKey,
      count: count ?? 0,
    })),
    units: Object.entries(state.unitCounts)
      .filter(([, count]) => count.gt(ExpNumber.ZERO))
      .map(([unit, count]) => ({ unit, count: count.toString() })),
    productionRates,
    battlesWon: state.defeatedEncounters.length,
    totalBuildings: Object.values(state.builtBuildings).reduce(
      (sum, count) => sum + (count ?? 0),
      0,
    ),
    militaryPower: state.getArmyPower().toNumber(),
  };
};

const isTargetReached = (
  state: CivilizationState,
  resolvedTargetAge: string | undefined,
  stopPopulation: ExpNumber | undefined,
  stopEncounterId?: string,
): boolean => {
  if (stopPopulation && state.population.gte(stopPopulation)) return true;
  if (stopEncounterId && state.defeatedEncounters.includes(stopEncounterId))
    return true;
  if (resolvedTargetAge) {
    return (
      state.getCurrentAge()?.key === resolvedTargetAge ||
      state.enteredAges.includes(resolvedTargetAge)
    );
  }
  if (!stopPopulation) {
    return state.enteredAges.includes("age6");
  }
  return false;
};

/**
 * Run the fast-forward play-time estimator from an initial state (or a fresh
 * settlement with `autoClicksPerSecond = 5`).
 */
export function runFastForward(
  partialConfig: Partial<FastForwardConfig> = {},
): FastForwardResult {
  ensureDiskCacheLoaded();
  const startedAt = Date.now();
  const config: FastForwardConfig = { ...DEFAULT_CONFIG, ...partialConfig };
  const stepSeconds = Math.max(1, Math.floor(config.stepSeconds));
  const snapshotInterval = Math.max(
    1,
    Math.floor(config.snapshotIntervalSeconds),
  );
  const resolvedTargetAge = config.targetAge
    ? resolveAgeId(config.targetAge)
    : undefined;
  if (config.targetAge && !resolvedTargetAge) {
    throw new Error(
      `Unknown age ID "${config.targetAge}". Valid age IDs: ${ageDefinitions.map(({ key }) => key).join(", ")}`,
    );
  }
  if (
    config.targetEncounter &&
    !findEncounterDefinition(config.targetEncounter)
  ) {
    throw new Error(`Unknown encounter ID "${config.targetEncounter}".`);
  }
  const resolvedTargetEncounter = config.targetEncounter;

  let state = (config.initialState ?? new CivilizationState())
    .setAutoClicksPerSecond(config.autoClicksPerSecond);
  state = assignWorkersEqually(state);
  const tacticMode =
    process.env.FAST_FORWARD_TACTIC_MODE?.trim().toLowerCase() ??
    "optimizer";
  const resolveBattleTactics = (tacticState: CivilizationState) => {
    if (tacticMode === "cache") {
      const plan = getCachedSimulatorBattlePlan(tacticState);
      return plan
        ? { formations: plan.formations, orders: plan.orders }
        : null;
    }
    if (tacticMode === "solver") {
      const plan = getSimulatorBattlePlan(tacticState);
      return plan
        ? { formations: plan.formations, orders: plan.orders }
        : null;
    }
    return getOptimizedFastForwardBattleTactics(tacticState);
  };
  let optimizedBattleTactics = resolveBattleTactics(state);
  const getBattleTactics: FastForwardBattleTacticsResolver = () =>
    optimizedBattleTactics;
  const enterCompletedAge = (currentState: CivilizationState) => {
    const currentAge = currentState.getCurrentAge();
    return currentAge && currentState.canEnterAge(currentAge.key)
      ? currentState.enterAge(currentAge.key)
      : currentState;
  };

  let gameTime = 0;
  let stepCount = 0;
  let stepTotalMs = 0;
  let stepMaxMs = 0;

  const snapshots: SimulationSnapshot[] = [];
  const events: SimulationEvent[] = [];
  const milestones: FastForwardMilestone[] = [];
  const milestoneLabels = new Set<string>();
  const seenEvents = new Set<string>();
  const notedResearchAges = new Set<number>();
  const notedFirstResearchAges = new Set<number>();
  let snapshotCount = 0;
  let periodicCount = 0;
  let nextPeriodicTime = snapshotInterval;
  let lastCurrentAge = state.getCurrentAge()?.key;
  let lastEnteredAgesCount = state.enteredAges.length;
  let lastMilestoneBattles = state.defeatedEncounters.length;

  const primeBaseline = (): void => {
    for (const [type, ids] of [
      ["age", state.enteredAges],
      ["upgrade", state.boughtUpgrades],
      ["achievement", state.earnedAchievements],
      ["battle", state.defeatedEncounters],
      ["research", state.boughtResearch],
    ] as const) {
      for (const id of ids) seenEvents.add(`${type}:${id}`);
    }
  };
  primeBaseline();

  const currentTiming = (): SnapshotTiming => ({
    ticks: stepCount,
    tickMeanMs: stepCount === 0 ? 0 : stepTotalMs / stepCount,
    tickMaxMs: stepMaxMs,
    decisions: stepCount,
    decisionMeanMs: stepCount === 0 ? 0 : stepTotalMs / stepCount,
    decisionMaxMs: stepMaxMs,
  });

  const recordMilestone = (label: string, at: number): void => {
    if (milestoneLabels.has(label)) return;
    milestoneLabels.add(label);
    const milestone = { label, at };
    milestones.push(milestone);
    config.onMilestone?.(milestone);
  };

  const recordSnapshot = (kind: SnapshotKind, milestoneId?: string): void => {
    if (!config.recordSnapshots) return;
    const periodicIndex = kind === "periodic" ? periodicCount : undefined;
    if (kind === "periodic") periodicCount += 1;

    const snapshot: SimulationSnapshot = {
      ...buildStateSummary(state),
      kind,
      milestoneId,
      periodicIndex,
      index: snapshotCount,
      timing: currentTiming(),
      timestamp: gameTime,
      resourcesSpent: Object.fromEntries(
        Object.entries(state.statistics.resourcesSpent).map(([key, value]) => [
          key,
          value.toString(),
        ]),
      ),
    };
    snapshots.push(snapshot);
    snapshotCount += 1;
    config.onSnapshot?.(snapshot, snapshots.length - 1, state);
  };

  const recordNewEvents = (
    type: SimulationEventType,
    ids: readonly string[],
  ): void => {
    for (const id of ids) {
      const key = `${type}:${id}`;
      if (seenEvents.has(key)) continue;
      seenEvents.add(key);
      const event: SimulationEvent = {
        ...buildStateSummary(state),
        time: gameTime,
        type,
        id,
      };
      events.push(event);
      config.onEvent?.(event);
    }
  };

  const checkMilestonesAndEvents = (skipMilestoneSnapshot = false): void => {
    recordNewEvents("age", state.enteredAges);
    recordNewEvents("upgrade", state.boughtUpgrades);
    recordNewEvents("achievement", state.earnedAchievements);
    recordNewEvents("battle", state.defeatedEncounters);
    recordNewEvents("research", state.boughtResearch);

    for (const gate of POPULATION_GATES) {
      if (state.population.gte(ExpNumber.fromNumber(gate))) {
        recordMilestone(
          gate === 90 ? "90 pop (barracks)" : `${gate} pop`,
          gameTime,
        );
      }
    }

    for (const id of state.defeatedEncounters) {
      recordMilestone(`won ${id.replace(/^age\d_/, "")}`, gameTime);
    }

    for (const id of MILESTONE_UPGRADES) {
      if (state.isUpgradeBought(id)) {
        recordMilestone(`built ${id}`, gameTime);
      }
    }

    const currentAge = state.getCurrentAge();
    if (currentAge) {
      recordMilestone(`entered ${currentAge.key}`, gameTime);
      const ageIndex = ageDefinitions.findIndex(
        ({ key }) => key === currentAge.key,
      );
      if (ageIndex >= 0) {
        const ageTechs = researchDefinitions.filter(
          (r) => r.age === ageIndex,
        );
        if (
          !notedFirstResearchAges.has(ageIndex) &&
          ageTechs.some((r) => state.isResearchBought(r.key))
        ) {
          notedFirstResearchAges.add(ageIndex);
          recordMilestone(`first ${currentAge.name} research`, gameTime);
        }
        const finished =
          ageTechs.length > 0 &&
          ageTechs.every(
            (r) =>
              !state.isResearchUnlocked(r.key) || state.isResearchBought(r.key),
          );
        if (finished && !notedResearchAges.has(ageIndex)) {
          notedResearchAges.add(ageIndex);
          recordMilestone(`${currentAge.name} research done`, gameTime);
        }
      }
    }

    if (state.enteredAges.includes("age6")) {
      recordMilestone("completed age6", gameTime);
    }

    const currentAgeKey = currentAge?.key;
    if (
      currentAgeKey &&
      (lastCurrentAge !== currentAgeKey ||
        state.enteredAges.length > lastEnteredAgesCount)
    ) {
      const completedAge =
        state.enteredAges[state.enteredAges.length - 1] ?? currentAgeKey;
      lastCurrentAge = currentAgeKey;
      lastEnteredAgesCount = state.enteredAges.length;
      if (!skipMilestoneSnapshot) {
        recordSnapshot("age", completedAge);
      }
    }

    const battlesWon = state.defeatedEncounters.length;
    if (battlesWon > lastMilestoneBattles) {
      const newBattle = state.defeatedEncounters[battlesWon - 1];
      lastMilestoneBattles = battlesWon;
      if (
        !skipMilestoneSnapshot &&
        snapshots[snapshots.length - 1]?.timestamp !== gameTime
      ) {
        recordSnapshot("battle", newBattle);
      }
    }
  };

  // Initial buyout/check at t = 0 (useful when resuming from a save).
  state = buyAllAffordableFree(state);
  state = resolveAvailableBattles(state, getBattleTactics);
  state = enterCompletedAge(state);
  checkMilestonesAndEvents();

  if (
    isTargetReached(
      state,
      resolvedTargetAge,
      config.stopPopulation,
      resolvedTargetEncounter,
    )
  ) {
    if (config.recordSnapshots) {
      recordSnapshot("final");
    }
    return {
      success: true,
      arrived: true,
      gameTime,
      wallMs: Date.now() - startedAt,
      terminationReason: "Objective reached",
      finalState: state,
      snapshots,
      events,
      milestones,
    };
  }

  while (gameTime < config.maxGameTime) {
    const stepStarted = performance.now();
    const dt = Math.min(stepSeconds, config.maxGameTime - gameTime);
    const advanceStarted = performance.now();
    state = state.advanceTime(dt);
    const advanceMs = performance.now() - advanceStarted;
    gameTime += dt;

    const buyoutStarted = performance.now();
    let buyoutTiming: FastForwardBuyoutTiming = {
      upgradesMs: 0,
      researchMs: 0,
      researchQueueMs: 0,
      buildingsMs: 0,
      unitsMs: 0,
      workerAssignmentMs: 0,
      economyPasses: 0,
      researchPurchases: 0,
    };
    state = buyAllAffordableFree(state, (timing) => (buyoutTiming = timing));
    const buyoutMs = performance.now() - buyoutStarted;

    const battleStarted = performance.now();
    state = resolveAvailableBattles(state, getBattleTactics);
    const battleMs = performance.now() - battleStarted;
    state = enterCompletedAge(state);

    if (gameTime % 900 === 0) {
      optimizedBattleTactics = resolveBattleTactics(state);
      config.onTacticsRefresh?.(gameTime, state, optimizedBattleTactics);
    }

    const elapsed = performance.now() - stepStarted;
    stepCount += 1;
    stepTotalMs += elapsed;
    stepMaxMs = Math.max(stepMaxMs, elapsed);
    config.onStepTiming?.({
      gameTime,
      advanceMs,
      buyoutMs,
      battleMs,
      ...buyoutTiming,
      totalMs: elapsed,
    });

    const periodicDue = gameTime >= nextPeriodicTime;
    checkMilestonesAndEvents(periodicDue);

    if (periodicDue) {
      recordSnapshot("periodic");
      nextPeriodicTime =
        (Math.floor(gameTime / snapshotInterval) + 1) * snapshotInterval;
    }

    if (
      isTargetReached(
        state,
        resolvedTargetAge,
        config.stopPopulation,
        resolvedTargetEncounter,
      )
    ) {
      if (
        config.recordSnapshots &&
        snapshots[snapshots.length - 1]?.timestamp !== gameTime
      ) {
        recordSnapshot("final");
      }
      return {
        success: true,
        arrived: true,
        gameTime,
        wallMs: Date.now() - startedAt,
        terminationReason: "Objective reached",
        finalState: state,
        snapshots,
        events,
        milestones,
      };
    }
  }

  const arrived = isTargetReached(
    state,
    resolvedTargetAge,
    config.stopPopulation,
    resolvedTargetEncounter,
  );
  if (
    config.recordSnapshots &&
    snapshots[snapshots.length - 1]?.timestamp !== gameTime
  ) {
    recordSnapshot("final");
  }

  return {
    success: arrived || (!resolvedTargetAge && !config.stopPopulation),
    arrived,
    gameTime,
    wallMs: Date.now() - startedAt,
    terminationReason: arrived ? "Objective reached" : "Time limit reached",
    finalState: state,
    snapshots,
    events,
    milestones,
  };
}
