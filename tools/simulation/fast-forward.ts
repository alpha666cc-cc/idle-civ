/**
 * CLI runner for the fast-forward play-time estimator.
 *
 * Usage:
 *   npm run simulate:fast-forward -- [options]
 *   npx tsx tools/simulation/fast-forward.ts [options]
 *
 * Options:
 *   --horizon <seconds>      Maximum simulated time (default: 864000 = 10 days)
 *   --interval <seconds>     Seconds between snapshots (default: 60 = 1 minute)
 *   --auto-click <n>         Initial auto-clicks per second (default: 5)
 *   --age <id>               Stop when this age is reached (e.g. age1, age6)
 *   --battle <id>            Stop when this encounter is defeated (e.g. age5_boss_ww1)
 *   --population <n>         Stop when population reaches n (e.g. 1e10)
 *   --save <path>            Start from an existing save file
 *   --save-out <path>        Write the final state as a save file
 *   --out <dir>              Output directory (default: sim-output)
 *   --quiet                  Do not print periodic snapshots to stdout (still writes logs)
 *   --help                   Show this help
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import {
  emptyWorkerAssignments,
  producerResourceKeys,
  type ProductionResourceKey,
  type ResourceKey,
} from "../../src/game/attributes.js";
import {
  buildingDefinitions,
  type BuildingCost,
  type BuildingKey,
} from "../../src/game/buildings.js";
import type { CivilizationState } from "../../src/game/civilizationState.js";
import { ExpNumber } from "../../src/game/expNumber.js";
import {
  tradeableResourceKeys,
  tradeIntensityStop,
  type TradeResourceKey,
} from "../../src/game/trade.js";
import {
  isBuyableUnit,
  unitDefinitions,
  unitPower,
} from "../../src/game/units.js";
import { runFastForward } from "./fastForward.js";
import {
  describeSaveEntry,
  loadSaveEntry,
  writeSaveEntry,
  type SaveEntry,
} from "./saveEntry.js";
import { formatExpoNumber } from "./simFormat.js";
import type {
  SimulationEvent,
  SimulationSnapshot,
  SnapshotTiming,
} from "./simulation.js";

const DEFAULT_OUT_DIR = "sim-output";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    horizon: "864000",
    interval: "60",
    autoClick: "5",
    age: "",
    battle: "",
    population: "",
    save: "",
    saveOut: "",
    out: DEFAULT_OUT_DIR,
    quiet: false,
  };

  const readValue = (arg: string, i: number): [string, number] => {
    const eq = arg.indexOf("=");
    if (eq >= 0) return [arg.slice(eq + 1), i];
    return [args[i + 1] ?? "", i + 1];
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      showHelp();
      process.exit(0);
    } else if (arg === "--quiet") {
      options.quiet = true;
    } else if (arg.startsWith("--horizon")) {
      [options.horizon, i] = readValue(arg, i);
    } else if (arg.startsWith("--interval")) {
      [options.interval, i] = readValue(arg, i);
    } else if (arg.startsWith("--auto-click")) {
      [options.autoClick, i] = readValue(arg, i);
    } else if (arg.startsWith("--age")) {
      [options.age, i] = readValue(arg, i);
    } else if (arg.startsWith("--battle")) {
      [options.battle, i] = readValue(arg, i);
    } else if (arg.startsWith("--population")) {
      [options.population, i] = readValue(arg, i);
    } else if (arg.startsWith("--save-out")) {
      [options.saveOut, i] = readValue(arg, i);
    } else if (arg.startsWith("--save")) {
      [options.save, i] = readValue(arg, i);
    } else if (arg.startsWith("--out")) {
      [options.out, i] = readValue(arg, i);
    } else {
      console.error(`Unknown option: ${arg}`);
      showHelp();
      process.exit(1);
    }
  }
  return options;
}

function showHelp(): void {
  console.log(`
Fast-Forward Play-Time Estimator
================================

Usage: npm run simulate:fast-forward -- [options]

Options:
  --horizon <seconds>      Maximum simulated time (default: 864000 = 10 days)
  --interval <seconds>     Seconds between snapshots (default: 60 = 1m)
  --auto-click <n>         Initial auto-clicks per second (default: 5)
  --age <id>               Stop when this age is reached (default: complete age6)
  --battle <id>            Stop when this encounter is defeated (e.g. age5_boss_ww1)
  --population <n>         Stop when population reaches n (e.g. 1e10)
  --save <path>            Start from a save file
  --save-out <path>        Write the final state out as a save
  --out <dir>              Output directory (default: sim-output)
  --quiet                  Suppress periodic snapshots on stdout (still logs to files)
  --help                   Show this help
`);
}

const clock = (seconds: number): string => {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}h${String(mins).padStart(2, "0")}m${String(secs).padStart(2, "0")}s`
    : `${mins}m${String(secs).padStart(2, "0")}s`;
};

const fmtTime = (seconds: number): string => {
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${total}s (${mins}m ${String(secs).padStart(2, "0")}s)`;
};

const UNITS = unitDefinitions.filter((unit) => isBuyableUnit(unit));
const workerResourceKeys = Object.keys(
  emptyWorkerAssignments(),
) as ProductionResourceKey[];
const WORKER_KEYS = new Set<string>(workerResourceKeys);
const WORKER_RESOURCES = new Map<BuildingKey, ResourceKey>(
  buildingDefinitions.flatMap((building) => {
    const candidates = [
      ...(building.effects.additiveMultiplier ?? []),
      ...(building.effects.resourceProduction ?? []),
    ];
    const hit = candidates.find(({ resource }) => WORKER_KEYS.has(resource));
    return hit ? [[building.key, hit.resource] as const] : [];
  }),
);
const WORKER_BUILDINGS = buildingDefinitions.filter(({ key }) =>
  WORKER_RESOURCES.has(key),
);

const factor = (value: ExpNumber | number | undefined): string => {
  if (value === undefined) return "";
  const n = typeof value === "number" ? value : value.toNumber();
  if (!Number.isFinite(n)) return String(value);
  return n.toPrecision(6).replace(/\.?0+$/, "");
};

const rateCell = (state: CivilizationState, key: BuildingKey): string => {
  const resource = WORKER_RESOURCES.get(key);
  return resource ? factor(state.computeResourceRate(resource)) : "";
};

const workerCell = (state: CivilizationState, key: BuildingKey): string => {
  const resource = WORKER_RESOURCES.get(key);
  if (!resource) return "";
  const assigned = (state.workers as Record<string, ExpNumber | undefined>)[
    resource
  ];
  return String(Math.floor(assigned?.toNumber() ?? 0));
};

const costCell = (costs: readonly BuildingCost[]): string =>
  costs.map((c) => `${c.resource}=${c.base.toString()}`).join("|");

const bonusCell = (
  state: CivilizationState,
  key: BuildingKey,
  count: number,
): string => {
  if (count === 0) return "";
  const effects = state.getBuildingEffects(key, count);
  const parts: string[] = [];
  for (const effect of effects.additiveMultiplier ?? []) {
    const percent = effect.perBuilding.mul(ExpNumber.fromNumber(100));
    parts.push(`${effect.resource}=+${factor(percent)}%`);
  }
  for (const effect of effects.resourceProduction ?? []) {
    parts.push(`${effect.resource}=+${factor(effect.amount)}/s`);
  }
  for (const effect of effects.resourceDrain ?? []) {
    parts.push(`${effect.resource}=-${factor(effect.amount)}/s`);
  }
  for (const effect of effects.capacityProvided ?? []) {
    parts.push(`${effect.building}Capacity=+${factor(effect.perBuilding)}`);
  }
  return parts.join("|");
};

const routeCell = (
  state: CivilizationState,
  resource: TradeResourceKey,
): string => {
  const route = state.getTradeRoute(resource);
  return route.enabled
    ? `${route.mode}@${tradeIntensityStop(route.intensity)}`
    : "off";
};

const header: string[] = [
  "sim_seconds",
  "clock",
  "age",
  "population",
  "people_capacity",
  "total_buildings",
  "battles_won",
  "trade_power",
  "trade_power_rate",
  "trade_routes_active",
  ...tradeableResourceKeys.map((resource) => `route.${resource}`),
];
const stepTimingHeader =
  "sim_seconds,advance_ms,buyout_ms,buyout_upgrades_ms,buyout_research_ms,buyout_research_queue_ms,buyout_buildings_ms,buyout_units_ms,buyout_worker_assignment_ms,buyout_economy_passes,buyout_research_purchases,battle_ms,total_ms\n";
for (const building of WORKER_BUILDINGS) {
  header.push(
    `bld.${building.key}.count`,
    `bld.${building.key}.workers`,
    `bld.${building.key}.production`,
  );
}
for (const resource of workerResourceKeys) {
  header.push(`power.${resource}`);
}
header.push(
  "research_bought",
  "research_cost_next",
  "research_cost_next_factor",
  "army_power_total",
);
for (const building of buildingDefinitions) {
  header.push(
    `bld.${building.key}.next_cost`,
    `bld.${building.key}.bonus`,
    `bld.${building.key}.red_base`,
    `bld.${building.key}.red_factor`,
    `bld.${building.key}.red_percent`,
    `bld.${building.key}.red_flat`,
    `bld.${building.key}.scale_factor`,
  );
}
for (const unit of UNITS) {
  header.push(
    `unit.${unit.key}.count`,
    `unit.${unit.key}.next_cost`,
    `unit.${unit.key}.power_each`,
    `unit.${unit.key}.formation`,
    `unit.${unit.key}.order`,
  );
}
for (const resource of producerResourceKeys) {
  header.push(`spent.${resource}`);
}
header.push("achievements_done", "upgrades_done", "research_done");
header.push(
  "snap.index",
  "snap.ticks",
  "snap.tick_mean_ms",
  "snap.tick_max_ms",
  "snap.decisions",
  "snap.decision_mean_ms",
  "snap.decision_max_ms",
);

const timingCells = (timing: SnapshotTiming): string[] => [
  String(timing.ticks),
  timing.tickMeanMs.toFixed(4),
  timing.tickMaxMs.toFixed(4),
  String(timing.decisions),
  timing.decisionMeanMs.toFixed(4),
  timing.decisionMaxMs.toFixed(4),
];

const csvCell = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
const csvLine = (cells: string[]): string => cells.map(csvCell).join(",");

const buildCsvRow = (
  state: CivilizationState,
  t: number,
  timing: SnapshotTiming,
  index: number,
): string[] => {
  const cells: string[] = [
    String(t),
    clock(t),
    state.getCurrentAge()?.key ?? "",
    state.population.toString(),
    state.resources.peopleCapacity.toString(),
    String(
      Object.values(state.builtBuildings).reduce(
        (sum, count) => sum + (count ?? 0),
        0,
      ),
    ),
    String(state.defeatedEncounters.length),
    state.resources.trade.toString(),
    state.getTradePowerRate().toString(),
    String(state.getActiveTradeRoutes().length),
    ...tradeableResourceKeys.map((resource) => routeCell(state, resource)),
  ];

  for (const building of WORKER_BUILDINGS) {
    const key = building.key as BuildingKey;
    cells.push(
      String(state.getBuildingCount(key)),
      workerCell(state, key),
      rateCell(state, key),
    );
  }

  for (const resource of workerResourceKeys) {
    cells.push(
      String(
        Math.floor(state.getWorkerSourceWorkerCount("power", resource).toNumber()),
      ),
    );
  }

  cells.push(
    String(state.boughtResearch.length),
    costCell(state.getResearchNextCost()),
    factor(state.getResearchNextCost()[0]?.factor ?? 0),
    state.getArmyPower().toString(),
  );

  for (const building of buildingDefinitions) {
    const key = building.key as BuildingKey;
    const count = state.getBuildingCount(key);
    const parameters = state.getBuildingCostParameters(key);
    cells.push(
      state.isBuildingAvailable(key)
        ? costCell(state.getBuildingCost(key, count, 1))
        : "",
      bonusCell(state, key, count),
      factor(parameters[0]?.reductions.base ?? 0),
      factor(parameters[0]?.reductions.factor ?? 0),
      factor(parameters[0]?.reductions.percent ?? 0),
      factor(parameters[0]?.reductions.flat ?? 0),
      parameters.map((p) => factor(p.unitFactor)).join("|"),
    );
  }

  for (const unit of UNITS) {
    const owned = state.getUnitCount(unit.key);
    const available = state.isUnitAvailable(unit.key);
    const stats = available ? state.getUnitStats(unit.key) : undefined;
    cells.push(
      owned.sign > 0 ? owned.toString() : "0",
      available ? costCell(state.getUnitCost(unit.key, 1)) : "",
      stats ? factor(unitPower(stats)) : "",
      owned.sign > 0 ? state.getUnitFormation(unit.key) : "",
      owned.sign > 0 ? state.getUnitOrder(unit.key) : "",
    );
  }

  for (const resource of producerResourceKeys) {
    cells.push(
      (state.statistics.resourcesSpent[resource] ?? ExpNumber.ZERO).toString(),
    );
  }

  cells.push(
    state.earnedAchievements.join("|"),
    state.boughtUpgrades.join("|"),
    state.boughtResearch.join("|"),
  );
  cells.push(String(index), ...timingCells(timing));
  return cells;
};

const formatTraceBlock = (
  headerLine: string,
  data: SimulationSnapshot | SimulationEvent,
  state?: CivilizationState,
): string[] => {
  const time = "timestamp" in data ? data.timestamp : data.time;
  const powerLine =
    state && state.getWorkerSourceCapacity("power").gt(ExpNumber.ZERO)
      ? [
          `  Power: { ${Object.entries(state.getWorkerSourceAssignments("power"))
            .map(([k, v]) => `${k}: ${formatExpoNumber(v.toString())}`)
            .join(", ")} }`,
        ]
      : [];
  return [
    "",
    headerLine,
    `  Time: ${fmtTime(time)}`,
    `  Age: ${data.age}`,
    `  Population: ${formatExpoNumber(data.population)}`,
    `  Researches: [${data.researches.length ? data.researches.join(", ") : "none"}]`,
    `  Resources: { ${Object.entries(data.resources)
      .map(([k, v]) => `${k}: ${formatExpoNumber(v)}`)
      .join(", ")} }`,
    `  Workers: { ${Object.entries(data.workers)
      .map(([k, v]) => `${k}: ${formatExpoNumber(v)}`)
      .join(", ")} }`,
    ...powerLine,
    `  Production: { ${Object.entries(data.productionRates)
      .map(([k, v]) => `${k}: ${formatExpoNumber(v)}/s`)
      .join(", ")} }`,
    `  Buildings: [${data.buildings.map((b) => `${b.building} x${b.count}`).join(", ")}] (${data.totalBuildings} total)`,
    `  Units: [${data.units.map((u) => `${u.unit} x${formatExpoNumber(u.count)}`).join(", ") || "none"}]`,
    `  Battles Won: ${data.battlesWon}`,
    ...(data.militaryPower
      ? [`  Military Power: ${formatExpoNumber(data.militaryPower)}`]
      : []),
  ];
};

function main(): void {
  const options = parseArgs();
  const horizon = Number(options.horizon);
  const stepSeconds = 60;
  const interval = Number(options.interval);
  const autoClicksPerSecond = Number(options.autoClick);

  if (!Number.isFinite(horizon) || horizon <= 0) {
    console.error("--horizon must be a positive number");
    process.exit(1);
  }
  if (!Number.isFinite(interval) || interval <= 0) {
    console.error("--interval must be a positive number");
    process.exit(1);
  }
  if (!Number.isFinite(autoClicksPerSecond) || autoClicksPerSecond < 0) {
    console.error("--auto-click must be a non-negative number");
    process.exit(1);
  }

  let saveEntry: SaveEntry | null = null;
  if (options.save) {
    try {
      saveEntry = loadSaveEntry(options.save);
    } catch (error) {
      console.error(`Could not load save: ${String(error)}`);
      process.exit(1);
    }
    console.log(describeSaveEntry(saveEntry));
  }

  const stopPopulation = options.population
    ? ExpNumber.from(options.population)
    : undefined;

  mkdirSync(options.out, { recursive: true });
  const csvFile = `${options.out}/fast-forward.csv`;
  const traceFile = `${options.out}/trace-fast-forward.log`;
  const milestoneFile = `${options.out}/fast-forward-milestones.txt`;
  const stepTimingFile = `${options.out}/step-timing.csv`;
  const stepTimingRows: string[] = [];
  const flushStepTimingRows = (): void => {
    if (stepTimingRows.length === 0) return;
    appendFileSync(stepTimingFile, stepTimingRows.join(""), "utf8");
    stepTimingRows.length = 0;
  };

  writeFileSync(csvFile, `${csvLine(header)}\n`, "utf8");
  writeFileSync(stepTimingFile, stepTimingHeader, "utf8");
  writeFileSync(
    traceFile,
    `# fast-forward  horizon=${horizon}s  step=${stepSeconds}s  interval=${interval}s  autoClick=${autoClicksPerSecond}\n`,
    "utf8",
  );
  writeFileSync(milestoneFile, "", "utf8");

  console.log(
    `Starting fast-forward estimator (step=${stepSeconds}s, interval=${interval}s, autoClick=${autoClicksPerSecond}, horizon=${clock(horizon)})`,
  );

  const result = runFastForward({
    autoClicksPerSecond,
    stepSeconds,
    snapshotIntervalSeconds: interval,
    maxGameTime: horizon,
    targetAge: options.age || undefined,
    targetEncounter: options.battle || undefined,
    stopPopulation,
    initialState: saveEntry?.state,
    recordSnapshots: true,
    onMilestone: (milestone) => {
      const line = `fast-forward  ${milestone.label.padEnd(26)} ${clock(milestone.at).padStart(12)}`;
      appendFileSync(milestoneFile, `${line}\n`, "utf8");
    },
    onStepTiming: (timing) => {
      stepTimingRows.push(
        `${timing.gameTime},${timing.advanceMs.toFixed(4)},${timing.buyoutMs.toFixed(4)},${timing.upgradesMs.toFixed(4)},${timing.researchMs.toFixed(4)},${timing.researchQueueMs.toFixed(4)},${timing.buildingsMs.toFixed(4)},${timing.unitsMs.toFixed(4)},${timing.workerAssignmentMs.toFixed(4)},${timing.economyPasses},${timing.researchPurchases},${timing.battleMs.toFixed(4)},${timing.totalMs.toFixed(4)}\n`,
      );
      if (stepTimingRows.length >= 10) flushStepTimingRows();
    },
    onTacticsRefresh: (gameTime, state, tactics) => {
      const battle = state.getNextBattle();
      const lines = [
        "",
        `[TACTICS REFRESH] ${clock(gameTime)}; next battle: ${battle?.key ?? "none"}; optimizer: ${tactics ? "selected tactics" : "no plan"}`,
      ];
      const ownedStacks = Object.entries(state.unitCounts)
        .filter(([, count]) => count.gt(ExpNumber.ZERO))
        .sort(([left], [right]) => left.localeCompare(right));
      for (const [unitId, count] of ownedStacks) {
        lines.push(
          `  ${unitId}: x${count.toString()}; formation=${tactics?.formations.get(unitId) ?? state.getUnitFormation(unitId)}; order=${tactics?.orders.get(unitId) ?? state.getUnitOrder(unitId)}`,
        );
      }
      appendFileSync(traceFile, `${lines.join("\n")}\n`, "utf8");
    },
    onEvent: (event) => {
      if (event.type === "age" || event.type === "battle") {
        appendFileSync(
          traceFile,
          `\n[EVENT] ${event.type}: ${event.id} (${fmtTime(event.time)})\n`,
          "utf8",
        );
      }
    },
    onSnapshot: (snap, index, state) => {
      const label =
        snap.kind === "periodic"
          ? `Snapshot ${(snap.periodicIndex ?? 0) + 1}`
          : snap.kind === "final"
            ? "Final state"
            : snap.kind === "age"
              ? `Age ${snap.milestoneId}`
              : `Battle ${snap.milestoneId}`;
      const block = formatTraceBlock(`[SNAPSHOT] ${label}:`, snap, state);
      appendFileSync(traceFile, `${block.join("\n")}\n`, "utf8");
      if (!options.quiet && (snap.kind === "periodic" || snap.kind === "final")) {
        console.log(block.join("\n"));
      }
      const line = csvLine(
        buildCsvRow(state, snap.timestamp, snap.timing, index),
      );
      appendFileSync(csvFile, `${line}\n`, "utf8");
    },
  });
  flushStepTimingRows();

  console.log("\n=== Fast-Forward Play-Time Estimate ===");
  console.log(`Termination: ${result.terminationReason}`);
  console.log(
    `Estimated Play Time: ${result.gameTime}s (${clock(result.gameTime)}, ${(result.gameTime / 3600).toFixed(2)} hours)`,
  );
  console.log(`Real Wall Time: ${(result.wallMs / 1000).toFixed(2)}s`);
  console.log(`Final Age: ${result.finalState.getCurrentAge()?.key ?? "unknown"}`);
  console.log(`Entered Ages: [${result.finalState.enteredAges.join(", ") || "none"}]`);
  console.log(`Final Population: ${formatExpoNumber(result.finalState.population.toString())}`);
  console.log(`Battles Won: ${result.finalState.defeatedEncounters.length}`);
  console.log(`Researches Bought: ${result.finalState.boughtResearch.length}`);
  console.log(`Snapshots Recorded: ${result.snapshots.length}`);
  console.log("\nMilestones:");
  for (const milestone of result.milestones) {
    const percent = Math.round(
      (milestone.at / Math.max(1, result.gameTime)) * 100,
    );
    console.log(
      `  ${milestone.label.padEnd(28)} ${clock(milestone.at).padStart(12)}  (${percent}%)`,
    );
  }
  console.log(`\nOutputs:`);
  console.log(`  CSV:        ${csvFile}`);
  console.log(`  Step times: ${stepTimingFile}`);
  console.log(`  Trace:      ${traceFile}`);
  console.log(`  Milestones: ${milestoneFile}`);

  if (options.saveOut) {
    const written = writeSaveEntry(
      options.saveOut,
      result.finalState,
      saveEntry ? { from: saveEntry } : {},
    );
    console.log(
      `  Save:       ${written.path} (${written.format}, v${written.version})`,
    );
  }
}

main();
