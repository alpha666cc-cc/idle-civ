import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResourceKey } from "../../src/game/attributes";
import {
  solveBattlePlan,
  simulatorCandidates,
  type BattleSimulatorContext,
  type SimulatorHistoricalSeed,
  type SimulatorOwnedArmy,
  type SimulatorPlan,
  type SimulatorResult,
} from "../../src/game/battleSimulator";
import {
  simulateBattleOutcome,
  simulateBattleSummary,
  type ArmyStack,
} from "../../src/game/battle";
import type { CivilizationState } from "../../src/game/civilizationState";
import { findEncounterDefinition, type EncounterDefinition } from "../../src/game/encounters";
import { ExpNumber } from "../../src/game/expNumber";
import type { FormationId } from "../../src/game/formations";
import type { OrderId } from "../../src/game/orders";
import { researchIdsForBattle } from "../../src/game/research";
import {
  searchEnemyComposition,
  type BattleBalanceStatus,
  type EnemyCounts,
} from "./battleBalanceSearch";
import { loadSaveEntry } from "./saveEntry";

type Options = {
  readonly save: string;
  readonly battle?: string;
  readonly minMinutes: number;
  readonly maxMinutes: number;
  readonly maxEvaluations?: number;
  readonly maxPasses: number;
  readonly maxCount: number;
  readonly output?: string;
};

type BoundaryEvaluation = {
  readonly plan: SimulatorPlan | null;
  readonly affordable: boolean;
  readonly success: boolean;
};

type EvaluationDetails = {
  readonly status: BattleBalanceStatus;
  readonly min: BoundaryEvaluation;
  readonly max: BoundaryEvaluation;
};

const usage = (): string =>
  [
    "Usage:",
    "  npm run balance:battle -- --save <path> --min <minutes> --max <minutes> [options]",
    "",
    "Options:",
    "  --battle <id>       Encounter id; defaults to the save's next battle",
    "  --max-evals <n>     Optional evaluation safety cap (unlimited by default)",
    "  --max-passes <n>    Independent-count coordinate passes (default 4)",
    "  --max-count <n>     Maximum count for each enemy unit (default 1e12)",
    "  --output <path>     Write the JSON report to a file",
    "  --help              Show this help",
  ].join("\n");

const parseNumber = (
  value: string | undefined,
  name: string,
): number => {
  if (!value) throw new Error(`Missing value for ${name}`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a finite number`);
  }
  return parsed;
};

const parseArgs = (argv: readonly string[]): Options | null => {
  let save = "";
  let battle: string | undefined;
  let minMinutes: number | undefined;
  let maxMinutes: number | undefined;
  let maxEvaluations: number | undefined;
  let maxPasses = 4;
  let maxCount = 1_000_000_000_000;
  let output: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help") {
      console.log(usage());
      return null;
    }
    if (arg === "--save") {
      save = argv[++index] ?? "";
    } else if (arg === "--battle") {
      battle = argv[++index];
    } else if (arg === "--min") {
      minMinutes = parseNumber(argv[++index], "--min");
    } else if (arg === "--max") {
      maxMinutes = parseNumber(argv[++index], "--max");
    } else if (arg === "--max-evals") {
      maxEvaluations = Math.floor(
        parseNumber(argv[++index], "--max-evals"),
      );
    } else if (arg === "--max-passes") {
      maxPasses = Math.floor(
        parseNumber(argv[++index], "--max-passes"),
      );
    } else if (arg === "--max-count") {
      maxCount = parseNumber(argv[++index], "--max-count");
    } else if (arg === "--output") {
      output = argv[++index];
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!save) throw new Error("--save is required");
  if (minMinutes === undefined) throw new Error("--min is required");
  if (maxMinutes === undefined) throw new Error("--max is required");
  if (minMinutes < 0 || maxMinutes <= minMinutes) {
    throw new Error("--min must be >= 0 and --max must be greater");
  }
  if (maxMinutes > 1440) {
    throw new Error("--max cannot exceed 1440 minutes");
  }
  if (maxEvaluations !== undefined && maxEvaluations <= 0) {
    throw new Error("--max-evals must be greater than 0");
  }
  if (maxPasses <= 0) {
    throw new Error("--max-passes must be greater than 0");
  }
  if (maxCount <= 1) {
    throw new Error("--max-count must be greater than 1");
  }

  return {
    save,
    battle,
    minMinutes,
    maxMinutes,
    maxEvaluations,
    maxPasses,
    maxCount,
    output,
  };
};

const countKey = (counts: EnemyCounts): string =>
  [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([unitId, count]) => `${unitId}:${count}`)
    .join("|");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

type BattleSeedEntry = {
  readonly battleId: string;
  readonly playerArmy: SimulatorHistoricalSeed["playerArmy"];
};

const isBattleSeedUnit = (
  value: unknown,
): value is SimulatorHistoricalSeed["playerArmy"][number] =>
  isRecord(value) &&
  typeof value.unitId === "string" &&
  typeof value.count === "string" &&
  typeof value.formation === "string" &&
  typeof value.order === "string";

const isBattleSeedEntry = (value: unknown): value is BattleSeedEntry =>
  isRecord(value) &&
  typeof value.battleId === "string" &&
  Array.isArray(value.playerArmy) &&
  value.playerArmy.every(isBattleSeedUnit);

const loadHistoricalSeeds = (
  battleId: string,
): SimulatorHistoricalSeed[] => {
  const file = resolve(
    process.cwd(),
    "src",
    "game",
    "data",
    "battleSeeds.json",
  );
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    !Array.isArray(parsed.seeds)
  ) {
    throw new Error(`Invalid battle seed file: ${file}`);
  }

  return parsed.seeds
    .filter(isBattleSeedEntry)
    .filter(({ battleId: seedBattleId }) => seedBattleId === battleId)
    .map(({ playerArmy }) => ({ playerArmy }));
};

const planAffordable = (
  state: CivilizationState,
  plan: SimulatorPlan,
): boolean => {
  const totals = new Map<ResourceKey, ExpNumber>();
  for (const cost of [...plan.totalCost, ...plan.research.costs]) {
    totals.set(
      cost.resource,
      (totals.get(cost.resource) ?? ExpNumber.ZERO).add(cost.base),
    );
  }
  return [...totals.entries()].every(([resource, base]) =>
    state.resources[resource].gte(base),
  );
};

const solveBoundary = (
  state: CivilizationState,
  battle: EncounterDefinition,
  enemyCounts: EnemyCounts,
  historicalSeeds: readonly SimulatorHistoricalSeed[],
): SimulatorResult | null => {
  const candidates = simulatorCandidates(battle.age).filter((unit) =>
    state.isUnitAvailable(unit.key),
  );
  const ownedArmy: SimulatorOwnedArmy = new Map(
    state
      .getArmyStacks()
      .map(({ unitId, count }) => [unitId, count] as const),
  );
  const allCandidateIds = [
    ...new Set([
      ...candidates.map(({ key }) => key),
      ...ownedArmy.keys(),
    ]),
  ];
  const researchIds = researchIdsForBattle(
    battle.age,
    allCandidateIds,
  );
  const allStats = new Map(
    allCandidateIds.map((unitId) => [
      unitId,
      state.getUnitStatsWithResearch(unitId, researchIds),
    ]),
  );
  const enemyStacks = state.getEnemyStacks(battle.key).map((stack) => ({
    ...stack,
    count: ExpNumber.fromNumber(
      enemyCounts.get(stack.unitId) ?? stack.count.toNumber(),
    ),
  }));
  const targetSelectors = new Map(
    allCandidateIds.map((unitId) => [
      unitId,
      {
        targetDomain: state.getUnitTargetDomain(unitId),
        targetTag: state.getUnitTargetTag(unitId),
      },
    ]),
  );
  const bonusVsMultiplier = state.getAttributeValue("bonusVsMultiplier");

  const buildStacks = (
    composition: ReadonlyMap<string, ExpNumber>,
    formations?: ReadonlyMap<string, FormationId>,
    orders?: ReadonlyMap<string, OrderId>,
  ): ArmyStack[] =>
    [...composition.entries()].flatMap(([unitId, count]) => {
      const stats = allStats.get(unitId);
      if (!stats) return [];
      return [
        {
          unitId,
          count,
          stats,
          bonusVsMultiplier,
          formation: formations?.get(unitId),
          order: orders?.get(unitId),
          targetDomain: targetSelectors.get(unitId)?.targetDomain,
          targetTag: targetSelectors.get(unitId)?.targetTag,
        },
      ];
    });

  const context: BattleSimulatorContext = {
    getCost: (unitId, count) => state.getUnitCost(unitId, count),
    getResearch: (unitIds) => {
      const research = state.getResearchForUnitTypes(unitIds);
      return {
        ids: research.ids,
        costs: research.costs.map(({ resource, base }) => ({
          resource,
          base,
        })),
      };
    },
    wins: (composition) =>
      simulateBattleOutcome(buildStacks(composition), enemyStacks) === "player",
    winsWithFormations: (composition, formations) =>
      simulateBattleOutcome(
        buildStacks(composition, formations),
        enemyStacks,
      ) === "player",
    winsWithFormationsAndOrders: (
      composition,
      formations,
      orders,
    ) =>
      simulateBattleOutcome(
        buildStacks(composition, formations, orders),
        enemyStacks,
      ) === "player",
    getBattleMetrics: (composition, formations, orders) => {
      const playerStacks = buildStacks(composition, formations, orders);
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
      const percentage = (
        casualties: ExpNumber,
        initial: ExpNumber,
      ): number =>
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
      return {
        playerCasualties,
        enemyCasualties,
        playerCasualtyRate: percentage(
          playerCasualties,
          playerInitial,
        ),
        enemyCasualtyRate: percentage(
          enemyCasualties,
          enemyInitial,
        ),
      };
    },
  };

  const originalDebug = console.debug;
  const originalLog = console.log;
  console.debug = () => {};
  console.log = () => {};
  try {
    return solveBattlePlan(
      battle.key,
      candidates.map(({ key }) => ({ key })),
      context,
      {
        ownedArmy,
        requireMixed: true,
        availableFormations: [...state.getAvailableFormations()],
        availableOrders: [...state.getAvailableOrders()],
        currentFormations: new Map(
          Object.entries(state.unitFormations) as [
            string,
            FormationId,
          ][],
        ),
        currentOrders: new Map(
          Object.entries(state.unitOrders) as [
            string,
            OrderId,
          ][],
        ),
        historicalSeeds,
      },
    );
  } finally {
    console.debug = originalDebug;
    console.log = originalLog;
  }
};

const evaluateBoundary = (
  state: CivilizationState,
  result: SimulatorResult | null,
): BoundaryEvaluation => {
  const plans = result
    ? [result, ...(result.alternatives ?? [])]
    : [];
  const affordablePlan = plans.find((plan) => planAffordable(state, plan));
  const plan = affordablePlan ?? plans[0] ?? null;
  const affordable = affordablePlan !== undefined;
  return {
    plan,
    affordable,
    success: plan !== null && affordable,
  };
};

const serializePlan = (
  plan: SimulatorPlan,
  affordable: boolean,
) => ({
  military: plan.military.toString(),
  affordable,
  composition: [...plan.composition.entries()].map(
    ([unitId, count]) => [unitId, count.toString()],
  ),
  totalComposition: [...plan.totalComposition.entries()].map(
    ([unitId, count]) => [unitId, count.toString()],
  ),
  totalCost: plan.totalCost.map(({ resource, base }) => ({
    resource,
    base: base.toString(),
  })),
  research: {
    ids: plan.research.ids,
    costs: plan.research.costs.map(({ resource, base }) => ({
      resource,
      base: base.toString(),
    })),
  },
  formations: [...plan.formations.entries()],
  orders: [...plan.orders.entries()],
});

const serializeBoundary = (boundary: BoundaryEvaluation) => ({
  success: boundary.success,
  affordable: boundary.affordable,
  plan: boundary.plan
    ? serializePlan(boundary.plan, boundary.affordable)
    : null,
});

const serializeEnemyCounts = (counts: EnemyCounts) =>
  [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([unitId, count]) => ({ unitId, count }));

const run = (options: Options): {
  readonly report: object;
  readonly found: boolean;
} => {
  const entry = loadSaveEntry(options.save);
  const battle =
    (options.battle
      ? findEncounterDefinition(options.battle)
      : entry.state.getNextBattle()) ?? undefined;
  if (!battle) {
    throw new Error(
      options.battle
        ? `Unknown battle: ${options.battle}`
        : "The save has no next battle",
    );
  }
  const historicalSeeds = loadHistoricalSeeds(battle.key);

  const minState = entry.state.advanceTime(options.minMinutes * 60);
  const maxState = entry.state.advanceTime(options.maxMinutes * 60);
  const initialCounts: EnemyCounts = new Map(
    battle.enemyArmy.map(({ unitId, count }) => [
      unitId,
      count,
    ]),
  );
  const detailsCache = new Map<string, EvaluationDetails>();
  const evaluationTrace: {
    readonly enemyArmy: ReturnType<typeof serializeEnemyCounts>;
    readonly durationMs: number;
    readonly min: {
      readonly success: boolean;
      readonly affordable: boolean;
      readonly requiredMilitary: string | null;
    };
    readonly max: {
      readonly success: boolean;
      readonly affordable: boolean;
      readonly requiredMilitary: string | null;
    };
  }[] = [];

  const evaluateCounts = (counts: EnemyCounts): EvaluationDetails => {
    const key = countKey(counts);
    const cached = detailsCache.get(key);
    if (cached) return cached;
    const startedAt = Date.now();
    const result = solveBoundary(minState, battle, counts, historicalSeeds);
    const min = evaluateBoundary(minState, result);
    const max = evaluateBoundary(maxState, result);
    const durationMs = Date.now() - startedAt;
    const details = {
      status: {
        minSucceeds: min.success,
        maxSucceeds: max.success,
      },
      min,
      max,
    };
    evaluationTrace.push({
      enemyArmy: serializeEnemyCounts(counts),
      durationMs,
      min: {
        success: min.success,
        affordable: min.affordable,
        requiredMilitary: min.plan?.military.toString() ?? null,
      },
      max: {
        success: max.success,
        affordable: max.affordable,
        requiredMilitary: max.plan?.military.toString() ?? null,
      },
    });
    detailsCache.set(key, details);
    console.error(
      `[balance:battle] ${countKey(counts)}: ` +
      `min=${min.success ? "win" : "lose"}, ` +
      `max=${max.success ? "win" : "lose"} (${durationMs}ms)`,
    );
    return details;
  };

  const search = searchEnemyComposition({
    initialCounts,
    evaluate: (counts) => evaluateCounts(counts).status,
    maxEvaluations: options.maxEvaluations,
    maxPasses: options.maxPasses,
    maxCount: options.maxCount,
  });
  const finalDetails = evaluateCounts(search.counts);
  const report = {
    save: options.save,
    battle: battle.key,
    historicalSeedCount: historicalSeeds.length,
    minMinutes: options.minMinutes,
    maxMinutes: options.maxMinutes,
    found: search.found,
    reason: search.reason,
    evaluations: search.evaluations,
    passes: search.passes,
    evaluationTrace,
    initialEnemyArmy: serializeEnemyCounts(initialCounts),
    enemyArmy: serializeEnemyCounts(search.counts),
    status: finalDetails.status,
    min: serializeBoundary(finalDetails.min),
    max: serializeBoundary(finalDetails.max),
  };
  return { report, found: search.found };
};

const main = (): number => {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (!options) return 0;
    const { report, found } = run(options);
    const json = JSON.stringify(report, null, 2);
    if (options.output) {
      writeFileSync(options.output, `${json}\n`, "utf8");
      console.log(`Wrote battle balance report to ${options.output}`);
    } else {
      console.log(json);
    }
    return found ? 0 : 1;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : String(error),
    );
    return 1;
  }
};

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  process.exitCode = main();
}
