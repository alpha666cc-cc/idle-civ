/**
 * Battle-simulator Web Worker.
 *
 * The main thread serialises every ExpNumber before posting; this worker
 * deserialises them, runs the optimiser, and posts progress + the final
 * result back. The worker never touches the DOM or React — only pure game
 * domain modules are imported.
 */
import { ExpNumber } from "./expNumber";
import { calculateCostSeries, type CostParameters } from "./buyableCost";
import {
  simulateBattleOutcome,
  simulateBattleSummary,
} from "./battle";
import type { ArmyStack } from "./battle";
import type { FormationId } from "./formations";
import { DEFAULT_FORMATION } from "./formations";
import type { OrderId } from "./orders";
import { DEFAULT_ORDER } from "./orders";
import type { UnitDomain } from "./units";
import {
  solveBattlePlan,
  optimizeBattleTactics,
  type SimulatorArmy,
  type SimulatorOwnedArmy,
  type SimulatorTotalArmy,
  type BattleSimulatorContext,
  type SimulatorCandidate,
  type SimulatorCostTotal,
  type SimulatorBattleMetrics,
  type SimulatorPlan,
  type SimulatorResult,
  type SimulatorHistoricalSeed,
} from "./battleSimulator";
import type { ResourceKey } from "./attributes";

// ---------------------------------------------------------------------------
// Wire types — what goes over postMessage
// ---------------------------------------------------------------------------

export type SerializedExpNumber = { s: number; m: number; e: number };

export type SerializedUnitStats = {
  hp: SerializedExpNumber;
  attack: SerializedExpNumber;
  armor: number;
  range: number;
  speed: number;
  accuracy: number;
};

export type SerializedCostParameters = {
  resource: ResourceKey;
  base: SerializedExpNumber;
  factor: number;
  exponent: number;
  unitBase: SerializedExpNumber;
  unitFactor: SerializedExpNumber;
  reductions: {
    base: SerializedExpNumber;
    factor: SerializedExpNumber;
    percent: SerializedExpNumber;
    flat: SerializedExpNumber;
  };
};

export type SerializedArmyStack = {
  unitId: string;
  count: SerializedExpNumber;
  stats: SerializedUnitStats;
  bonusVsMultiplier?: SerializedExpNumber;
  formation?: FormationId;
  order?: OrderId;
  targetDomain?: UnitDomain;
  targetTag?: string;
};

export type WorkerInput = {
  type: "start";
  solverMode?: "old" | "new";
  battleId: string;
  battleAge: number;
  /** Pre-computed stats for every candidate unit, keyed by unitId. */
  candidateStats: Record<string, SerializedUnitStats>;
  /** Candidate unit IDs in the order the solver should try them. */
  candidateIds: string[];
  /** Candidates with exact unit-cost curve parameters. */
  candidateCosts: [string, SerializedCostParameters[]][];
  /** Unbought unlock-research IDs associated with each available unit. */
  candidateResearchIds: Record<string, string[]>;
  /** Sequential research cost curves indexed by required unique tech count. */
  researchCostsByCount: {
    resource: ResourceKey;
    base: SerializedExpNumber;
  }[][];
  /** Currently owned army counts. */
  ownedArmy: [string, SerializedExpNumber][];
  /** Current global player bonus-versus multiplier. */
  playerBonusVsMultiplier?: SerializedExpNumber;
  /** Current per-unit target selectors used by the live battle. */
  currentTargeting?: [
    string,
    { targetDomain?: UnitDomain; targetTag?: string },
  ][];
  /** Fully serialised enemy stacks for the battle. */
  enemyStacks: SerializedArmyStack[];
  availableFormations: FormationId[];
  availableOrders: OrderId[];
  requireMixed: boolean;
  currentFormations?: [string, FormationId][];
  currentOrders?: [string, OrderId][];
  historicalSeeds?: SimulatorHistoricalSeed[];
};

export type SerializedSimulatorPlan = {
  composition: [string, SerializedExpNumber][];
  totalComposition: [string, SerializedExpNumber][];
  military: SerializedExpNumber;
  totalCost: { resource: string; base: SerializedExpNumber }[];
  research: { ids: string[]; costs: { resource: string; base: SerializedExpNumber }[] };
  formations: [string, FormationId][];
  orders: [string, OrderId][];
};

export type SerializedSimulatorResult = SerializedSimulatorPlan & {
  alternatives?: SerializedSimulatorPlan[];
  searchStats?: {
    tacticTests: number;
    armyRefinementTests: number;
    paretoPlansFound: number;
    paretoPlansTruncated: boolean;
    proofStatus?: "searching" | "proven" | "cancelled" | "failed";
    armyCompositionsTested?: number;
    tacticalSetupsTested?: number;
  };
};

export type WorkerOutput =
  | { type: "progress"; phase: string; result?: SerializedSimulatorResult }
  | { type: "done"; result: SerializedSimulatorResult | null }
  | { type: "error"; message: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const serExp = (n: ExpNumber): SerializedExpNumber => ({
  s: n.sign,
  m: n.mantissa,
  e: n.exponent,
});

const deserExp = (s: SerializedExpNumber): ExpNumber =>
  new ExpNumber(s.s, s.m, s.e);

const deserStats = (s: SerializedUnitStats) => ({
  hp: deserExp(s.hp),
  attack: deserExp(s.attack),
  armor: s.armor,
  range: s.range,
  speed: s.speed,
  accuracy: s.accuracy,
});

const serializeResult = (
  composition: SimulatorArmy,
  totalComposition: SimulatorTotalArmy,
  military: ExpNumber,
  totalCost: readonly SimulatorCostTotal[],
  formations: ReadonlyMap<string, FormationId>,
  orders: ReadonlyMap<string, OrderId>,
  extras?: Pick<
    SimulatorResult,
    "alternatives" | "searchStats"
  >,
): SerializedSimulatorResult => ({
  composition: [...composition.entries()].map(([id, n]) => [id, serExp(n)]),
  totalComposition: [...totalComposition.entries()].map(([id, n]) => [id, serExp(n)]),
  military: serExp(military),
  totalCost: totalCost.map(({ resource, base }) => ({ resource, base: serExp(base) })),
  research: { ids: [], costs: [] }, // filled in on the main thread from the result
  formations: [...formations.entries()],
  orders: [...orders.entries()],
  ...(extras?.alternatives
    ? { alternatives: extras.alternatives.map(serializePlan) }
    : {}),
  ...(extras?.searchStats ? { searchStats: extras.searchStats } : {}),
});

const serializePlan = (plan: SimulatorPlan): SerializedSimulatorPlan => ({
  composition: [...plan.composition.entries()].map(([id, n]) => [
    id,
    serExp(n),
  ]),
  totalComposition: [...plan.totalComposition.entries()].map(([id, n]) => [
    id,
    serExp(n),
  ]),
  military: serExp(plan.military),
  totalCost: plan.totalCost.map(({ resource, base }) => ({
    resource,
    base: serExp(base),
  })),
  research: {
    ids: [...plan.research.ids],
    costs: plan.research.costs.map(({ resource, base }) => ({
      resource,
      base: serExp(base),
    })),
  },
  formations: [...plan.formations.entries()],
  orders: [...plan.orders.entries()],
});

// ---------------------------------------------------------------------------
// Worker entry point
// ---------------------------------------------------------------------------

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

self.onmessage = async (event: MessageEvent<WorkerInput>) => {
  if (event.data.type !== "start") return;

  const {
    battleId,
    solverMode = "new",
    candidateStats,
    candidateIds,
    candidateCosts,
    candidateResearchIds,
    researchCostsByCount,
    ownedArmy: rawOwned,
    enemyStacks: rawEnemy,
    availableFormations,
    availableOrders,
    requireMixed,
    currentFormations = [],
    currentOrders = [],
    currentTargeting = [],
    historicalSeeds = [],
  } = event.data;

  try {
    // Deserialise inputs -------------------------------------------------
    const ownedArmy: SimulatorOwnedArmy = new Map(
      rawOwned.map(([id, n]) => [id, deserExp(n)]),
    );

    const enemyStacks: ArmyStack[] = rawEnemy.map((s) => ({
      unitId: s.unitId,
      count: deserExp(s.count),
      stats: deserStats(s.stats),
      bonusVsMultiplier: s.bonusVsMultiplier
        ? deserExp(s.bonusVsMultiplier)
        : undefined,
      formation: s.formation,
      order: s.order,
      targetDomain: s.targetDomain,
      targetTag: s.targetTag,
    }));
    const targetSelectors = new Map(currentTargeting);
    const playerBonusVsMultiplier = event.data.playerBonusVsMultiplier
      ? deserExp(event.data.playerBonusVsMultiplier)
      : undefined;

    // Pre-computed stats for candidates (including owned units present in the army)
    const allStats: Record<string, ReturnType<typeof deserStats>> = {};
    for (const [id, raw] of Object.entries(candidateStats)) {
      allStats[id] = deserStats(raw);
    }

    // Cost lookup table: unitId -> [resource, ExpNumber][]
    const costTable = new Map<string, CostParameters[]>();
    for (const [unitId, pairs] of candidateCosts) {
      costTable.set(
        unitId,
        pairs.map(
          ({
            resource,
            base,
            factor,
            exponent,
            unitBase,
            unitFactor,
            reductions,
          }) => ({
            cost: { resource, base: deserExp(base), factor, exponent },
            unitBase: deserExp(unitBase),
            unitFactor: deserExp(unitFactor),
            reductions: {
              base: deserExp(reductions.base),
              factor: deserExp(reductions.factor),
              percent: deserExp(reductions.percent),
              flat: deserExp(reductions.flat),
            },
          }),
        ),
      );
    }

    // Battle outcome and metrics caches across all search phases
    const outcomeCache = new Map<string, boolean>();
    const metricsCache = new Map<string, SimulatorBattleMetrics>();

    const getStackKey = (stacks: readonly ArmyStack[]): string =>
      stacks
        .map(
          (s) =>
            `${s.unitId}:${s.count.mantissa}e${s.count.exponent}:` +
            `${s.formation ?? DEFAULT_FORMATION}:` +
            `${s.order ?? DEFAULT_ORDER}:` +
            `${s.bonusVsMultiplier?.toString() ?? ""}:` +
            `${s.targetDomain ?? ""}:${s.targetTag ?? ""}`,
        )
        .join(";");

    // Build the context the solver uses -----------------------------------
    const wins = (total: SimulatorTotalArmy): boolean => {
      const playerStacks: ArmyStack[] = buildStacks(
        total,
        allStats,
        undefined,
        undefined,
        targetSelectors,
        playerBonusVsMultiplier,
      );
      if (playerStacks.length === 0 || enemyStacks.length === 0) return false;
      const key = getStackKey(playerStacks);
      const cached = outcomeCache.get(key);
      if (cached !== undefined) return cached;
      const outcome = simulateBattleOutcome(playerStacks, enemyStacks) === "player";
      outcomeCache.set(key, outcome);
      return outcome;
    };

    const winsWithFormations = (
      total: SimulatorTotalArmy,
      formations: ReadonlyMap<string, FormationId>,
      _battleId: string,
    ): boolean => {
      const playerStacks: ArmyStack[] = buildStacks(
        total,
        allStats,
        formations,
        undefined,
        targetSelectors,
        playerBonusVsMultiplier,
      );
      if (playerStacks.length === 0 || enemyStacks.length === 0) return false;
      const key = getStackKey(playerStacks);
      const cached = outcomeCache.get(key);
      if (cached !== undefined) return cached;
      const outcome = simulateBattleOutcome(playerStacks, enemyStacks) === "player";
      outcomeCache.set(key, outcome);
      return outcome;
    };

    const winsWithFormationsAndOrders = (
      total: SimulatorTotalArmy,
      formations: ReadonlyMap<string, FormationId>,
      orders: ReadonlyMap<string, OrderId>,
      _battleId: string,
    ): boolean => {
      const playerStacks: ArmyStack[] = buildStacks(
        total,
        allStats,
        formations,
        orders,
        targetSelectors,
        playerBonusVsMultiplier,
      );
      if (playerStacks.length === 0 || enemyStacks.length === 0) return false;
      const key = getStackKey(playerStacks);
      const cached = outcomeCache.get(key);
      if (cached !== undefined) return cached;
      const outcome = simulateBattleOutcome(playerStacks, enemyStacks) === "player";
      outcomeCache.set(key, outcome);
      return outcome;
    };

    const getBattleMetrics = (
      total: SimulatorTotalArmy,
      formations: ReadonlyMap<string, FormationId>,
      orders: ReadonlyMap<string, OrderId>,
      _battleId: string,
    ): SimulatorBattleMetrics => {
      const playerStacks = buildStacks(
        total,
        allStats,
        formations,
        orders,
        targetSelectors,
        playerBonusVsMultiplier,
      );
      const key = getStackKey(playerStacks);
      const cached = metricsCache.get(key);
      if (cached !== undefined) return cached;
      const simulation = simulateBattleSummary(playerStacks, enemyStacks);
      const playerInitial = playerStacks.reduce(
        (sum, stack) => sum.add(stack.count),
        ExpNumber.ZERO,
      );
      const enemyInitial = enemyStacks.reduce(
        (sum, stack) => sum.add(stack.count),
        ExpNumber.ZERO,
      );
      const playerCasualties = ExpNumber.max(
        ExpNumber.ZERO,
        playerInitial.sub(simulation.playerSurvivors),
      );
      const enemyCasualties = ExpNumber.max(
        ExpNumber.ZERO,
        enemyInitial.sub(simulation.enemySurvivors),
      );
      const percentage = (casualties: ExpNumber, initial: ExpNumber): number =>
        initial.isZero
          ? 0
          : Math.min(
              100,
              Math.max(
                0,
                casualties
                  .div(initial)
                  .mul(ExpNumber.fromNumber(100))
                  .toNumber(),
              ),
            );
      const metrics: SimulatorBattleMetrics = {
        playerCasualties,
        enemyCasualties,
        playerCasualtyRate: percentage(playerCasualties, playerInitial),
        enemyCasualtyRate: percentage(enemyCasualties, enemyInitial),
      };
      metricsCache.set(key, metrics);
      return metrics;
    };

    const context: BattleSimulatorContext = {
      getCost: (unitId, count) => {
        return calculateCostSeries(
          costTable.get(unitId) ?? [],
          ownedArmy.get(unitId) ?? ExpNumber.ZERO,
          count,
        );
      },
      // The solver already merges owned+additional before calling context.wins,
      // so `composition` here is a SimulatorTotalArmy — pass it directly.
      wins: (composition, _bid) => wins(composition),
      winsWithFormations: (composition, formations, _bid) =>
        winsWithFormations(composition, formations, battleId),
      winsWithFormationsAndOrders: (composition, formations, orders, _bid) =>
        winsWithFormationsAndOrders(composition, formations, orders, battleId),
      getBattleMetrics,
      getResearch: (unitIds) => {
        const ids = [
          ...new Set(
            unitIds.flatMap((unitId) => candidateResearchIds[unitId] ?? []),
          ),
        ];
        return {
          ids,
          costs: ids.length
            ? (researchCostsByCount[ids.length - 1] ?? []).map(
                ({ resource, base }) => ({
                  resource,
                  base: deserExp(base),
                }),
              )
            : [],
        };
      },
    };

    const candidateDefs: SimulatorCandidate[] = candidateIds.map((key) => ({
      key,
    }));

    post({
      type: "progress",
      phase:
        solverMode === "old"
          ? "Running the old battle simulator…"
          : "Running the new battle simulator…",
    });
    await tick();

    const result =
      solverMode === "old"
        ? optimizeBattleTactics(
            battleId,
            candidateDefs,
            context,
            requireMixed,
            ownedArmy,
            new Map(currentFormations),
            new Map(currentOrders),
            availableFormations,
            availableOrders,
            (intermediate, phase, improved) => {
              post({
                type: "progress",
                phase: improved ? `Better plan found: ${phase}` : phase,
                result: serializeResult(
                  intermediate.composition,
                  intermediate.totalComposition,
                  intermediate.military,
                  intermediate.totalCost,
                  intermediate.formations,
                  intermediate.orders,
                  intermediate,
                ),
              });
            },
            historicalSeeds,
          )
        : solveBattlePlan(
            battleId,
            candidateDefs,
            context,
            {
              ownedArmy,
              requireMixed,
              availableFormations,
              availableOrders,
              currentFormations: new Map(currentFormations),
              currentOrders: new Map(currentOrders),
              historicalSeeds,
            },
          );

    post({
      type: "done",
      result: result
        ? serializeResult(
            result.composition,
            result.totalComposition,
            result.military,
            result.totalCost,
            result.formations,
            result.orders,
            result,
          )
        : null,
    });
  } catch (err) {
    post({ type: "error", message: String(err) });
  }
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildStacks(
  total: SimulatorTotalArmy,
  allStats: Record<string, { hp: ExpNumber; attack: ExpNumber; armor: number; range: number; speed: number; accuracy: number }>,
  formations: ReadonlyMap<string, FormationId> | undefined,
  orders: ReadonlyMap<string, OrderId> | undefined,
  targetSelectors: ReadonlyMap<
    string,
    { targetDomain?: UnitDomain; targetTag?: string }
  >,
  bonusVsMultiplier: ExpNumber | undefined,
): ArmyStack[] {
  const stacks: ArmyStack[] = [];
  for (const [unitId, count] of total) {
    const stats = allStats[unitId];
    if (!stats) continue;
    stacks.push({
      unitId,
      count,
      stats,
      formation: formations?.get(unitId) ?? DEFAULT_FORMATION,
      order: orders?.get(unitId) ?? DEFAULT_ORDER,
      bonusVsMultiplier,
      targetDomain: targetSelectors.get(unitId)?.targetDomain,
      targetTag: targetSelectors.get(unitId)?.targetTag,
    });
  }
  return stacks;
}

// Typed postMessage wrapper
function post(msg: WorkerOutput): void {
  (self as unknown as { postMessage: (msg: WorkerOutput) => void }).postMessage(msg);
}
