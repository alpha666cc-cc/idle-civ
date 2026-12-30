/**
 * Pre-built simulation strategies for balance testing.
 * Each strategy implements decision-making logic for worker assignment,
 * building priorities, and battle timing.
 */

import { CivilizationState } from "../../src/game/civilizationState.js";
import { ExpNumber } from "../../src/game/expNumber.js";
import { ageDefinitions } from "../../src/game/ages.js";
import {
  buildingDefinitions,
  type BuildingCost,
  type BuildingKey,
} from "../../src/game/buildings.js";
import {
  encounterDefinitions,
  type EncounterDefinition,
} from "../../src/game/encounters.js";
import { researchDefinitions } from "../../src/game/research.js";
import { upgradeDefinitions } from "../../src/game/upgrades.js";
import {
  simulateBattleSummary,
  type ArmyStack,
} from "../../src/game/battle.js";
import { type FormationId } from "../../src/game/formations.js";
import { DEFAULT_ORDER, type OrderId } from "../../src/game/orders.js";
import {
  optimizeOwnedArmyTactics,
  simulatorCandidates,
  solveBattlePlan,
  solveMinimumArmy,
  type BattleSimulatorContext,
  type SimulatorCostTotal,
  type SimulatorPlan,
  type SimulatorResult,
} from "../../src/game/battleSimulator.js";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";
import { appendProblem, battleProblemForState } from "./battleProblemExport.js";
import {
  type SimulationStrategy,
  type SimulationAction,
  type SimulationContext,
  type MilestoneEvent,
  isResourceGatherable,
} from "./simulation.js";
import {
  producerResourceKeys,
  type ProductionResourceKey,
  type ResourceKey,
} from "../../src/game/attributes.js";
import {
  isBuyableUnit,
  unitDefinitions,
  type UnitDefinition,
} from "../../src/game/units.js";
import {
  getBestRoiAction,
  type BattleRoiPlan,
  type RoiMetricWeights,
  type RoiMilitaryMetric,
} from "./roi.js";
import {
  getTradeRouteAction,
  tradeProfile,
  type TradeProfile,
} from "./tradeAdvisor.js";
import { TRADE_INTENSITY_STOPS } from "../../src/game/trade.js";
import {
  getFastestFundingRoute,
  getFastestWorkerAllocation,
  getWorkerAssignmentAction,
  missingCostSeconds,
  type FundingCost,
  type FundingRoute,
  type WorkerFocus,
} from "./workerFunding.js";
import { currentObjective, helperBuildingAction } from "./objectivePlan.js";

// Enable adaptive funding only for strategies with measured age-1 improvements.
export let ADAPTIVE_WORKER_FUNDING_ENABLED = true;
export const ADAPTIVE_WORKER_FUNDING_STRATEGIES = new Set<string>([
  "cheapest",
  "balanced",
  "economy",
  "production",
  "fast-age",
  "military",
  "research",
  "player",
  "trader",
]);

export const setAdaptiveWorkerFunding = (
  enabled: boolean,
  strategies: Iterable<string> = [],
): void => {
  ADAPTIVE_WORKER_FUNDING_ENABLED = enabled;
  ADAPTIVE_WORKER_FUNDING_STRATEGIES.clear();
  for (const strategy of strategies) {
    ADAPTIVE_WORKER_FUNDING_STRATEGIES.add(strategy);
  }
};

const largestDeficitResource = (
  state: CivilizationState,
  costs: readonly FundingCost[],
): ProductionResourceKey | null => {
  const missing = costs
    .filter(({ resource, base }) => state.resources[resource].lt(base))
    .filter(
      ({ resource }) =>
        isResourceGatherable(state, resource) &&
        producerResourceKeys.includes(resource as ProductionResourceKey),
    );
  if (missing.length === 0) return null;
  missing.sort((left, right) => {
    const leftDeficit = left.base.sub(state.resources[left.resource]);
    const rightDeficit = right.base.sub(state.resources[right.resource]);
    if (leftDeficit.gt(rightDeficit)) return -1;
    if (rightDeficit.gt(leftDeficit)) return 1;
    return left.resource.localeCompare(right.resource);
  });
  return missing[0].resource as ProductionResourceKey;
};

/**
 * Worker assignment ratios for different strategies.
 */
type WorkerRatios = {
  food: number;
  wood: number;
  stone: number;
  gold: number;
  military: number;
  science: number;
  metalwork: number;
  trade: number;
};

/**
 * Building priority lists for different strategies.
 */
type BuildingPriority = {
  building: BuildingKey;
  weight: number;
  targetCount?: number;
}[];

const ageTwoProductionTargets: readonly BuildingKey[] = [
  "farm",
  "lumberYard",
  "quarry",
  "goldMine",
];
const ageTwoProductionTargetCount = 1800;
const ageTwoTownHallTarget: { building: BuildingKey; targetCount: number } = {
  building: "townHall",
  targetCount: 1000,
};
const ageTwoRequiredInfrastructureTargets: readonly {
  building: BuildingKey;
  targetCount: number;
}[] = [{ building: "university", targetCount: 450 }];
const ageTwoOptionalInfrastructureTargets: readonly {
  building: BuildingKey;
  targetCount: number;
}[] = [{ building: "market", targetCount: 350 }];
// ageTwoInfrastructureTargets removed — split into required/optional above.

/**
 * The first unwon encounter in the current age. Encounter order is the
 * progression data; this helper only exposes it to simulation strategies.
 */
export const getRequiredBattle = (state: CivilizationState) =>
  state.getNextBattle();

/**
 * Buyable player units named directly by the next encounter. Encounter data is
 * the source of truth; the strategy does not maintain a parallel battle table.
 */
export const getRequiredBattleUnitTargets = (
  state: CivilizationState,
): UnitDefinition[] => {
  const battle = getRequiredBattle(state);
  if (!battle) return [];
  const enemyUnitIds = new Set(battle.enemyArmy.map(({ unitId }) => unitId));
  const directDefinitions = unitDefinitions.filter(
    (unit) =>
      isBuyableUnit(unit) &&
      unit.age === battle.age &&
      enemyUnitIds.has(unit.key),
  );
  if (directDefinitions.length > 0) {
    return directDefinitions.filter((unit) => !state.isUnitAvailable(unit.key));
  }

  // Beast-only encounters have no buyable player counterpart in the data.
  // Pick the lowest locked unit in the encounter's domain instead of adding
  // a second encounter-specific unit table to the simulation.
  const enemyDomains = new Set(
    battle.enemyArmy
      .map(
        ({ unitId }) =>
          unitDefinitions.find(({ key }) => key === unitId)?.domain,
      )
      .filter(
        (domain): domain is UnitDefinition["domain"] => domain !== undefined,
      ),
  );
  const fallbackTargets = unitDefinitions
    .filter(
      (unit) =>
        isBuyableUnit(unit) &&
        unit.age === battle.age &&
        enemyDomains.has(unit.domain),
    )
    .sort((left, right) => left.tier - right.tier)
    .filter((unit) => !unit.available);
  const firstResearchTarget = fallbackTargets[0];
  return firstResearchTarget && !state.isUnitAvailable(firstResearchTarget.key)
    ? [firstResearchTarget]
    : [];
};

const prerequisiteOrder = (
  researchId: string,
  seen = new Set<string>(),
): string[] => {
  if (seen.has(researchId)) return [];
  const research = researchDefinitions.find(({ key }) => key === researchId);
  if (!research) return [];
  seen.add(researchId);
  return [
    ...research.prerequisites.flatMap((prerequisite) =>
      prerequisiteOrder(prerequisite, seen),
    ),
    researchId,
  ];
};

const hasReachedResearchAge = (
  state: CivilizationState,
  researchAge: number,
): boolean => {
  const currentAge = state.getCurrentAge();
  if (!currentAge) return false;
  const currentAgeIndex = ageDefinitions.findIndex(
    ({ key }) => key === currentAge.key,
  );
  return researchAge <= currentAgeIndex;
};

/**
 * Recorded `player` research buy order, one array per age. The Age-0 order is
 * the buy order of the fastest run to clear it. Age 1 starts with the fastest
 * Age-2 run's recorded order, filtered by age and hand-tuned to buy cheap,
 * available technologies earlier. Age 2 is the verbatim buy order of the first
 * manual run to clear it (`saves/manuallogs/first runage3.json`, dev-logged
 * 2026-10-09). Age 3 is the most common complete order in `saves/261028`
 * (36 saves). Age 4 is the most repeated complete order in `saves/261028`;
 * Age 5 is the purchase order recorded in `saves/261028/a5-26h-b20-0.json`.
 * Age 6 and later fall back to the dynamic heuristic.
 *
 */
const playerResearchOrderByAge: readonly (readonly string[])[] = [
  [
    "agriculture",
    "pottery",
    "writing",
    "sling_throwing",
    "tribal_organization",
    "woodcraft_hulls",
    "forestry",
    "mining",
    "stone_working",
    "city_planning",
    "domestication",
    "trapping",
    "animal_husbandry",
    "weaving",
    "calendar",
    "archery_mechanics",
    "flint_knapping",
    "bronze_smelting",
    "bronze_casting",
    "composite_bowcraft",
    "wheel_axle",
    "galley_design",
    "torsion_physics",
  ],
  [
    "alphabet",
    "philosophy_fundamentals",
    "shipbuilding_principles",
    "currency",
    "mathematics",
    "code_of_laws",
    "irrigation",
    "horsemanship",
    "trade_routes",
    "ram_hulls",
    "iron_mining",
    "iron_working",
    "iron_forging",
    "iron_chariotry",
    "heavy_oar_arrays",
    "iron_shielding",
    "cavalry_formations",
    "masonry",
    "road_networks",
    "metallurgy_prep",
    "engineered_siegecraft",
    "coastal_forts",
    "howdah_mounting",
    "berserker_warbands",
  ],
  [
    "logic",
    "scholasticism",
    "crop_rotation",
    "civil_service",
    "legion_discipline",
    "recurve_archery",
    "shock_cavalry",
    "phalanx_doctrine",
    "martial_drill",
    "subterfuge",
    "drama_poetry",
    "surveying",
    "currency_standard",
    "lumber_mills",
    "architecture",
    "aqueducts",
    "banking_concepts",
    "aesthetics",
    "armor_layering",
    "naval_ramming",
    "armed_merchant_navies",
    "siege_logistics",
    "heavy_counterweights",
    "incendiary_weapons",
  ],
  [
    "plate_armor",
    "craftsmanship",
    "feudalism",
    "yew_bowcraft",
    "professional_men_at_arms",
    "windmills",
    "manorialism",
    "water_power",
    "mining_shafts",
    "clinker_building",
    "raiding_vessels",
    "rigging_sails",
    "trebuchet_physics",
    "almanacs",
    "universities",
    "gothic_architecture",
    "cartography",
    "guilds",
    "patronage",
    "castle_fortification",
    "chivalric_code",
    "steel_crossbows",
    "crossbow_drills",
    "early_black_powder",
  ],
  [
    "perspective_drawing",
    "printing_press",
    "scientific_method",
    "metallurgy",
    "cast_bronze_cannon",
    "broadside_warfare",
    "naval_bombardment",
    "star_fortresses",
    "tercio_formations",
    "humanism",
    "matchlock_mechanisms",
    "clockwork_mechanics",
    "naval_academies",
    "gunpowder_standardization",
    "sailing_rigging",
    "global_exploration",
    "double_entry_bookkeeping",
    "banking_houses",
    "letters_of_marque",
    "mounted_firearms",
    "rock_blasting",
    "enclosure_acts",
    "heavy_cavalry_pistols",
  ],
  [
    "rifled_barrels",
    "corporations",
    "lancer_charges",
    "steam_engine",
    "railroads",
    "internal_combustion",
    "minie_ball_ammunition",
    "industrial_cavalry_tactics",
    "industrialization",
    "telegraph",
    "electricity",
    "ironclad_armor",
    "assembly_line",
    "lighter_than_air_flight",
    "refining",
    "aeronautics",
    "rapid_fire_mechanics",
    "synthetic_fertilizers",
    "pharmaceuticals",
    "trench_warfare",
    "heavy_rifled_artillery",
    "submersible_hulls",
    "stormtrooper_tactics",
  ],
];

const getRecordedPlayerResearchOrder = (
  ageIndex: number,
): readonly string[] | undefined => {
  if (ageIndex === 5) {
    const override = process.env.FF_AGE5_RESEARCH_ORDER;
    if (override) {
      const ids = override
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length > 0) return ids;
    }
  }
  return ageIndex < 0 ? undefined : playerResearchOrderByAge[ageIndex];
};

/**
 * Player research queue: recorded `player` order for all reached ages (0–5)
 * followed by the dynamic research order for Age 6+ / any remaining techs.
 */
export const getPlayerResearchQueue = (state: CivilizationState): string[] => {
  const currentAge = state.getCurrentAge();
  const currentAgeIndex = currentAge
    ? ageDefinitions.findIndex(({ key }) => key === currentAge.key)
    : 0;
  const recorded: string[] = [];
  for (let age = 0; age <= Math.max(0, currentAgeIndex); age += 1) {
    const ageOrder = getRecordedPlayerResearchOrder(age);
    if (ageOrder) recorded.push(...ageOrder);
  }
  const recordedSet = new Set(recorded);
  const remainingDynamic = getDynamicResearchOrder(state, true).filter(
    (id) => !recordedSet.has(id),
  );
  return [...recorded, ...remainingDynamic];
};

const hasResearchBonus = (researchId: string, destination: string): boolean =>
  researchDefinitions
    .find(({ key }) => key === researchId)
    ?.bonuses.some(
      (bonus) =>
        bonus.type === "attributeMultiplier" &&
        bonus.destination === destination,
    ) ?? false;

const getBestResourceResearch = (
  state: CivilizationState,
  resource: ResourceKey,
): string | undefined => {
  let best: { key: string; value: ExpNumber } | undefined;
  for (const research of researchDefinitions) {
    if (!hasReachedResearchAge(state, research.age)) continue;
    const bonus = research.bonuses.find(
      ({ type, destination }) =>
        type === "attributeMultiplier" && destination === resource,
    );
    if (!bonus || (best && !bonus.value.gt(best.value))) continue;
    best = { key: research.key, value: bonus.value };
  }
  return best?.key;
};

/** Research priorities from science throughput, the next army's costs, and unlocks. */
const getResearchAdvisorOrder = (
  state: CivilizationState,
  deferPopulationResearch = false,
): readonly string[] => {
  const order: string[] = [];
  const addPath = (researchId: string) => {
    order.push(...prerequisiteOrder(researchId));
  };

  // NOTE: sorting these by the size of their science multiplier instead of by
  // age was tried and changed nothing at Age 1 — `writing` (x10 science, -50% on
  // every building) is the *only* age-0 research that boosts science, so the list
  // has one element and both orderings are identical. It would only matter from
  // Age 2 on, where several age-N techs compete. Left as-is until it can be
  // measured.
  const scienceBoosts = researchDefinitions
    .filter(
      ({ age, key }) =>
        hasReachedResearchAge(state, age) && hasResearchBonus(key, "science"),
    )
    .sort((left, right) => left.age - right.age);
  for (const research of scienceBoosts) addPath(research.key);

  const populationTarget = getAgeRouteTargetPopulation(state);
  const foodResearch =
    populationTarget > 0 &&
    state.population.lt(ExpNumber.fromNumber(populationTarget))
      ? getBestResourceResearch(state, "food")
      : undefined;
  if (!deferPopulationResearch && foodResearch) addPath(foodResearch);

  const battle = getRequiredBattle(state);
  const battlesWon = battle
    ? encounterDefinitions.filter(
        ({ age, key }) =>
          age === battle.age && state.defeatedEncounters.includes(key),
      ).length
    : 0;
  const shouldPrepareArmy = Boolean(
    battle && (battle.age > 0 || battlesWon > 0),
  );

  // Military research that raises army power for the coming battle: unit
  // unlocks and unit-stat boosts don't pay out in resources directly, but they
  // are the fastest path through the battle chain. Order them before the
  // per-target-unit resource research so shock_cavalry / martial_drill /
  // subterfuge aren't skipped in favour of currency_standard. Age 0 is
  // excluded — its unit unlocks are already reached via the direct enemy
  // match in `getRequiredBattleUnitTargets`.
  if (battle && battle.age > 0 && shouldPrepareArmy) {
    const battleAge = battle.age;
    for (const research of researchDefinitions) {
      if (research.age !== battleAge) continue;
      if (!hasReachedResearchAge(state, research.age)) continue;
      if (state.isResearchBought(research.key)) continue;

      const unlocksUnit = research.unlocks.some((unitId) =>
        unitDefinitions.some(({ key }) => key === unitId),
      );
      const boostsUnitStats = research.bonuses.some(
        (bonus) =>
          bonus.type === "attributeMultiplier" &&
          (bonus.destination.startsWith("tag.") ||
            bonus.destination.startsWith("domain.")),
      );
      if (unlocksUnit || boostsUnitStats) addPath(research.key);
    }
  }

  const targetUnits = shouldPrepareArmy
    ? getRequiredBattleUnitTargets(state)
    : [];
  for (const unit of targetUnits) {
    const costResources = [...unit.costs].sort((left, right) =>
      right.base.gt(left.base) ? 1 : left.base.gt(right.base) ? -1 : 0,
    );
    for (const { resource } of costResources) {
      const booster = getBestResourceResearch(state, resource);
      if (booster) addPath(booster);
    }

    const unlockResearch = researchDefinitions
      .filter(
        ({ age, unlocks }) =>
          hasReachedResearchAge(state, age) && unlocks.includes(unit.key),
      )
      .sort(
        (left, right) =>
          prerequisiteOrder(left.key).length -
          prerequisiteOrder(right.key).length,
      )[0];
    if (unlockResearch) addPath(unlockResearch.key);
  }

  if (deferPopulationResearch && foodResearch) addPath(foodResearch);

  return [...new Set(order)].filter(
    (researchId) => !state.isResearchBought(researchId),
  );
};

const getResearchPriority = (
  state: CivilizationState,
  research: (typeof researchDefinitions)[number],
): number => {
  const battle = getRequiredBattle(state);
  const targetUnits = battle ? getRequiredBattleUnitTargets(state) : [];
  const targetUnitKeys = new Set(targetUnits.map(({ key }) => key));
  const targetResourceKeys = new Set<ResourceKey>();

  for (const unit of targetUnits) {
    for (const { resource } of state.getUnitCost(unit.key, 1)) {
      targetResourceKeys.add(resource as ResourceKey);
    }
  }

  const nextBattleEligible =
    battle &&
    (research.unlocks.includes(battle.key) ||
      research.unlocks.some((unlock) => targetUnitKeys.has(unlock)));

  let score = 0;

  if (nextBattleEligible) score += 2000;
  if (research.unlocks.some((unlock) => targetUnitKeys.has(unlock))) {
    score += 1000;
  }
  // Any unit unlock broadens army composition; worth less than a direct
  // battle target but still significant for progression.
  if (
    research.unlocks.some((unlock) =>
      unitDefinitions.some(({ key }) => key === unlock),
    )
  ) {
    score += 500;
  }

  for (const bonus of research.bonuses) {
    const value = bonus.value.toNumber();
    if (!Number.isFinite(value)) continue;

    if (bonus.type === "attributeMultiplier") {
      score += (value - 1) * 200;
      if (bonus.destination === "science") score += value * 250;
      if (targetResourceKeys.has(bonus.destination as ResourceKey)) {
        score += value * 350;
      }
      // Unit-stat boosts raise army power; score them like resource multipliers.
      if (
        bonus.destination.startsWith("tag.") ||
        bonus.destination.startsWith("domain.")
      ) {
        score += value * 200;
      }
      if (bonus.destination === "military") {
        score += value * 200;
      }
    }

    if (bonus.type === "attributeFlat") {
      if (bonus.destination === "science") score += value * 120;
      if (targetResourceKeys.has(bonus.destination as ResourceKey)) {
        score += value * 150;
      }
    }

    if (
      bonus.type === "costReductionPercent" ||
      bonus.type === "costReductionFactor" ||
      bonus.type === "costReductionBase"
    ) {
      score += value * 150;
    }
  }

  const currentAge = state.getCurrentAge();
  if (currentAge) {
    const currentAgeIndex = ageDefinitions.findIndex(
      ({ key }) => key === currentAge.key,
    );
    if (research.age === currentAgeIndex) score += 180;
    if (research.age < currentAgeIndex) score += 25;
  }

  const isGateForCurrentGoal =
    research.prerequisites.some(
      (prerequisite) =>
        targetUnitKeys.has(prerequisite) ||
        (battle && research.unlocks.includes(prerequisite)),
    ) || research.unlocks.some((unlock) => targetUnitKeys.has(unlock));
  if (isGateForCurrentGoal) score += 400;

  return score;
};

/**
 * Rank research by what it is worth, and prefer what can be bought right now.
 *
 * Worth is `getResearchPriority`, unchanged.
 *
 * Note what price does *not* do here. `getResearchCostForCount` prices the
 * **n-th** tech bought in the current age at `base · factor^(√n − 1)` — by
 * ordinal, not by identity — so every research available in an age costs
 * exactly the same, and any path that buys all 23 Age-0 techs pays the same
 * total whatever order it buys them in. Price therefore cannot rank research
 * options: dividing a value score by it is a division by a constant and cancels.
 * Ranking by price was tried and removed.
 *
 * What price *does* tell you is what a delay costs, which is the reason for the
 * affordability multiplier. Because the price climbs with the number already
 * bought this age, a tech that is within reach now is strictly dearer by the
 * time it is reached behind other work. Within an age every tech shares one
 * price, so this term does not reorder siblings against each other — it
 * separates "buyable now" from "not yet", which is what stops the queue idling.
 */
const getResearchUrgency = (
  state: CivilizationState,
  research: (typeof researchDefinitions)[number],
): number => {
  const priority = getResearchPriority(state, research);
  return state.canBuyResearch(research.key) ? priority * 1.3 : priority;
};

const getDynamicResearchOrder = (
  state: CivilizationState,
  deferPopulationResearch = false,
): string[] => {
  const advisorOrder = new Map(
    getResearchAdvisorOrder(state, deferPopulationResearch).map(
      (researchId, index) => [researchId, index],
    ),
  );

  return researchDefinitions
    .filter(
      (research) =>
        state.isResearchUnlocked(research.key) &&
        !state.isResearchBought(research.key),
    )
    .sort((left, right) => {
      const advisorDelta =
        (advisorOrder.get(left.key) ?? Number.MAX_SAFE_INTEGER) -
        (advisorOrder.get(right.key) ?? Number.MAX_SAFE_INTEGER);
      if (advisorDelta !== 0) return advisorDelta;

      const urgencyDelta =
        getResearchUrgency(state, right) - getResearchUrgency(state, left);
      if (urgencyDelta !== 0) return urgencyDelta;

      // Age first, then key: two techs of identical worth are taken in tree
      // order rather than alphabetically, so the order stays stable and readable
      // across ticks instead of reshuffling on an arbitrary comparison.
      return left.age - right.age || left.key.localeCompare(right.key);
    })
    .map(({ key }) => key);
};

const hasCompletedPlayerResearch = (state: CivilizationState): boolean => {
  const currentAge = state.getCurrentAge();
  const currentAgeIndex = currentAge
    ? ageDefinitions.findIndex(({ key }) => key === currentAge.key)
    : 0;

  if (currentAgeIndex === 0) {
    return (getRecordedPlayerResearchOrder(0) ?? []).every((researchId) =>
      state.isResearchBought(researchId),
    );
  }

  return researchDefinitions
    .filter((research) => research.age <= currentAgeIndex)
    .every(
      (research) =>
        !state.isResearchUnlocked(research.key) ||
        state.isResearchBought(research.key),
    );
};

const hasCompletedCurrentAgeResearch = (state: CivilizationState): boolean => {
  const age = state.getCurrentAge();
  if (!age) return true;
  const ageIndex = ageDefinitions.findIndex(({ key }) => key === age.key);
  return researchDefinitions
    .filter((research) => research.age === ageIndex)
    .every(
      (research) =>
        !state.isResearchUnlocked(research.key) ||
        state.isResearchBought(research.key),
    );
};

/**
 * The next purchase on the advisor's current science/battle research plan.
 *
 * Falls back to the first research the settlement can actually afford. Without
 * that fallback a single pricey tech at the head of the order stalls the entire
 * queue — and since price rises with the number already bought this age, that
 * stall does not merely delay the cheap work behind it, it makes it dearer.
 */
export const getRequiredResearchAction = (
  state: CivilizationState,
): SimulationAction | null => {
  const order = getDynamicResearchOrder(state);
  const next = order.find((researchId) => state.canBuyResearch(researchId));
  return next ? { type: "buyResearch", researchId: next } : null;
};

/** How well a buyable unit matches the next encounter's enemy force. */
const battleUnitMatchScore = (
  unit: UnitDefinition,
  battle: ReturnType<typeof getRequiredBattle>,
): number => {
  if (!battle) return 0;
  const enemyUnits = battle.enemyArmy
    .map(({ unitId }) => unitDefinitions.find(({ key }) => key === unitId))
    .filter((enemy): enemy is UnitDefinition => enemy !== undefined);
  return enemyUnits.reduce((score, enemy) => {
    let next = score;
    if (unit.key === enemy.key) next = Math.max(next, 3);
    if (unit.domain === enemy.domain) next = Math.max(next, 2);
    if (unit.tags.some((tag) => enemy.tags.includes(tag))) {
      next = Math.max(next, 1);
    }
    if (unit.bonusVs.some((tag) => enemy.tags.includes(tag))) {
      next = Math.max(next, 1);
    }
    return next;
  }, 0);
};

const getBattleUnitCandidates = (
  state: CivilizationState,
): UnitDefinition[] => {
  const battle = getRequiredBattle(state);
  if (!battle) return [];
  return state
    .getRosterUnits()
    .map((unit) => ({ unit, score: battleUnitMatchScore(unit, battle) }))
    .filter(({ score }) => score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || right.unit.tier - left.unit.tier,
    )
    .map(({ unit }) => unit);
};

const getRequiredBattleResourceToGather = (
  state: CivilizationState,
): ProductionResourceKey | null => {
  const unit = getBattleUnitCandidates(state)[0];
  if (!unit) return null;
  const missing = state
    .getUnitCost(unit.key, 1)
    .filter(({ resource }) =>
      isResourceGatherable(state, resource as ResourceKey),
    )
    .filter(({ resource, base }) => state.resources[resource].lt(base))
    .sort((left, right) => {
      const leftDeficit = left.base.sub(state.resources[left.resource]);
      const rightDeficit = right.base.sub(state.resources[right.resource]);
      return rightDeficit.gt(leftDeficit)
        ? -1
        : leftDeficit.gt(rightDeficit)
          ? 1
          : 0;
    });
  const resource = missing[0]?.resource;
  if (
    !resource ||
    !producerResourceKeys.includes(resource as ProductionResourceKey)
  ) {
    return null;
  }
  return resource as ProductionResourceKey;
};

const battleOutcomeCache = new Map<string, boolean>();
const battleOutcomeCacheLimit = 256;
const unitCountSignatureCache = new WeakMap<
  Record<string, ExpNumber>,
  string
>();

const unitCountSignature = (state: CivilizationState): string => {
  const cached = unitCountSignatureCache.get(state.unitCounts);
  if (cached !== undefined) return cached;
  const signature = Object.entries(state.unitCounts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([unitId, count]) => `${unitId}:${count.toString()}`)
    .join(",");
  unitCountSignatureCache.set(state.unitCounts, signature);
  return signature;
};

const battleOutcomeKey = (state: CivilizationState, battleId: string): string =>
  [
    battleId,
    unitCountSignature(state),
    state.boughtResearch.join(","),
    state.boughtUpgrades.join(","),
    state.earnedAchievements.join(","),
    state.defeatedEncounters.join(","),
    state.enteredAges.join(","),
  ].join("|");

const canWinRequiredBattle = (
  state: CivilizationState,
  battleId: string,
): boolean => {
  const key = battleOutcomeKey(state, battleId);
  const cached = battleOutcomeCache.get(key);
  if (cached !== undefined) return cached;

  const canWin = state.simulateEncounterOutcome(battleId) === "player";
  if (battleOutcomeCache.size >= battleOutcomeCacheLimit) {
    const oldest = battleOutcomeCache.keys().next().value;
    if (oldest !== undefined) battleOutcomeCache.delete(oldest);
  }
  battleOutcomeCache.set(key, canWin);
  return canWin;
};

/** Launch the required battle when the current army can win it. */
export const getRequiredBattleAction = (
  state: CivilizationState,
): SimulationAction | null => {
  const nextBattle = getRequiredBattle(state);
  if (!nextBattle) return null;
  if (!canWinRequiredBattle(state, nextBattle.key)) return null;
  return { type: "launchBattle", encounterId: nextBattle.key };
};

/** Advanced production buildings that support the current battle chain. */
const requiredBattleBuildings: readonly BuildingKey[] = [
  "barracks",
  "university",
  "smithy",
];

/**
 * The mandatory route through the first age, in the order the campaign requires.
 *
 * Each battle's victory bonus raises the population cap, so the order is not a
 * preference — it is the only path that works:
 *
 *   1. ramp to 90 people, which unlocks the barracks
 *   2. win the first battle, which raises the cap
 *   3. ramp to ~200 people
 *   4. win the second battle, which raises the cap again
 *   5. raise a university and put the science to work
 *   6. win the remaining battles and ramp to ~1000 people, in either order
 *   7. enter the next age
 *
 * Strategies used to interleave these freely and stall: they spent on a
 * hand-ordered priority list while the step that actually unblocked progress was
 * unaffordable. This returns the next *growth* step whenever the route says
 * population is the thing being waited on, so the ladder cannot wander.
 */
const ageZeroRouteTargets: readonly {
  readonly afterBattle: number;
  readonly pop: number;
}[] = [
  { afterBattle: 0, pop: 90 },
  { afterBattle: 1, pop: 200 },
  { afterBattle: 4, pop: 1000 },
];

/** The population the route is currently working toward, or 0 when none. */
export const getAgeRouteTargetPopulation = (
  state: CivilizationState,
): number => {
  if (state.enteredAges.includes("age0")) {
    return state.population.lt(ExpNumber.fromNumber(1000)) ? 1000 : 0;
  }
  if (state.enteredAges.length > 0) return 0;
  const battlesWon = state.defeatedEncounters.filter((id) =>
    encounterDefinitions.some(
      (battle) => battle.key === id && battle.age === 0,
    ),
  ).length;
  for (const step of ageZeroRouteTargets) {
    if (battlesWon <= step.afterBattle) return step.pop;
  }
  return 0;
};

/**
 * The next mandatory growth step: a citizen when one is affordable, otherwise
 * the food needed to afford it. Returns null when the route is not waiting on
 * population, so the caller falls through to its own priorities.
 *
 * Housing is deliberately exempt from the target check below. The route's
 * population target is about *citizens*, but a settlement can hit that target
 * and still be unable to grow because `peopleCapacity` is full — and the house
 * that lifts it is exactly the purchase the route exists to make. Returning
 * null the moment `population >= target` therefore locked the settlement at
 * whichever capacity it happened to reach: it had `canBuild("house") === true`
 * and thousands of spare resources, but stood at `population === capacity`
 * forever, because the only step that could raise the cap was gated behind the
 * cap it was meant to lift.
 */
export const getAgeRouteGrowthAction = (
  state: CivilizationState,
): SimulationAction | null => {
  // Housing first, and unconditionally: a full settlement cannot grow at all,
  // whatever the population target says.
  //
  // Houses are themselves capacity-limited (`houseCapacity`, 10 by default) and a
  // town hall adds 10 more, so the settlement's population ceiling is finite and
  // small. Past that ceiling the route must stop asking for citizens, because
  // `canBuild("people")` will report "capacity" forever and the route would
  // otherwise gather for a purchase the engine refuses. Detect that case and let
  // the caller fall through to its own priorities.
  if (state.isBuildingAvailable("people")) {
    const cappedByHousing = state.population.gte(
      state.maximumPopulation.floor(),
    );
    if (cappedByHousing) {
      if (state.canBuild("house")) {
        const count = state.getMaxAffordableBuildings("house");
        return count > 0 ? { type: "build", building: "house", count } : null;
      }
      if (state.canBuild("townHall")) {
        const count = state.getMaxAffordableBuildings("townHall");
        return count > 0
          ? { type: "build", building: "townHall", count }
          : null;
      }
    }
  }

  const target = getAgeRouteTargetPopulation(state);
  if (target <= 0) return null;
  if (state.population.gte(ExpNumber.fromNumber(target))) return null;

  if (state.isBuildingAvailable("people")) {
    if (state.canBuild("people")) {
      const count = state.getMaxAffordableBuildings("people");
      return count > 0 ? { type: "build", building: "people", count } : null;
    }
    // Still capped and neither house nor town hall is affordable: gather for
    // whichever one is the next real step up.
    if (state.population.gte(state.maximumPopulation.floor())) {
      const nextHousing =
        state.canBuild("house") || !state.canBuild("townHall")
          ? "house"
          : "townHall";
      const cost = state.getBuildingCost(
        nextHousing,
        state.getBuildingCount(nextHousing),
        1,
      );
      const missing = cost.find(({ resource, base }) =>
        state.resources[resource as ProductionResourceKey]?.lt(base),
      );
      if (
        missing &&
        isResourceGatherable(state, missing.resource as ResourceKey)
      ) {
        return { type: "gather", resource: missing.resource };
      }
    }
  }

  const citizenCost = state
    .getBuildingCost("people", state.getBuildingCount("people"), 1)
    .find(({ resource }) => resource === "food");
  if (citizenCost && state.resources.food.lt(citizenCost.base)) {
    // Gathered food alone cannot break this deadlock. Every citizen drains
    // 1 food/second, so past roughly the first few dozen citizens the drain
    // outruns what a handful of clicks per action adds, and the route gathers
    // forever without ever affording the next citizen. A farm raises the
    // *passive* rate, which is the only thing that scales — so when food is the
    // binding constraint, buy the farm that multiplies food production instead
    // of clicking for more of it.
    if (
      state.isBuildingAvailable("farm") &&
      !state.isBuildingAtCapacity("farm") &&
      state.canBuild("farm")
    ) {
      const count = state.getMaxAffordableBuildings("farm");
      return count > 0 ? { type: "build", building: "farm", count } : null;
    }
    return { type: "gather", resource: "food" };
  }
  return null;
};

/**
 * Prepares the next required battle when its progression building is now
 * available. Builds it if affordable; gathers the bottleneck resource if not.
 * This is strategy policy only; `canBuild()` remains the game rule.
 */
export const getRequiredBattlePreparationAction = (
  state: CivilizationState,
): SimulationAction | null => {
  const requiredBattle = getRequiredBattle(state);
  if (!requiredBattle) return null;
  for (const building of requiredBattleBuildings) {
    if (
      state.getBuildingCount(building) === 0 &&
      state.isBuildingAvailable(building)
    ) {
      if (state.canBuild(building)) {
        return { type: "build", building, count: 1 };
      }
      // Not affordable yet — gather toward the most-missing gatherable resource.
      const costs = state.getBuildingCost(building, 0, 1);
      const missing = costs
        .filter(({ resource, base }) => state.resources[resource]?.lt(base))
        .filter(({ resource }) =>
          isResourceGatherable(state, resource as ResourceKey),
        )
        .sort((left, right) => {
          const leftDeficit = left.base.sub(
            state.resources[left.resource] ?? ExpNumber.ZERO,
          );
          const rightDeficit = right.base.sub(
            state.resources[right.resource] ?? ExpNumber.ZERO,
          );
          if (leftDeficit.gt(rightDeficit)) return -1;
          if (rightDeficit.gt(leftDeficit)) return 1;
          return left.resource.localeCompare(right.resource);
        });
      if (missing[0]) return { type: "gather", resource: missing[0].resource };
      // All costs are either met or not gatherable — do not block on this building.
    }
  }
  return null;
};

export const getRequiredBattlePreparationCosts = (
  state: CivilizationState,
): BuildingCost[] => {
  if (!getRequiredBattle(state)) return [];
  for (const building of requiredBattleBuildings) {
    if (
      state.getBuildingCount(building) === 0 &&
      state.isBuildingAvailable(building)
    ) {
      return state.getBuildingCost(building, 0, 1);
    }
  }
  return [];
};

/**
 * Returns the age transition action once the current age's data-defined
 * requirements are satisfied.
 *
 * `canEnterAge` is the whole game rule — the live era card gates on exactly that
 * and nothing else (every battle in the age won, plus the age's building
 * target). This helper deliberately adds no population requirement of its own:
 * population is capped by housing capacity, so a settlement can legitimately
 * finish an age one citizen short of the *next* age's threshold and still be
 * allowed to advance. Re-deriving a stricter rule here is what previously left
 * the simulation stuck at the end of an age the engine said it could leave.
 */
export const getRequiredAgeAction = (
  state: CivilizationState,
): SimulationAction | null => {
  const currentAge = state.getCurrentAge();
  if (!currentAge) return null;
  return state.canEnterAge(currentAge.key)
    ? { type: "enterAge", ageId: currentAge.key }
    : null;
};

const simulatorWinCache = new Map<string, boolean>();
const simulatorWinCacheLimit = 16_384;

/** The context shared by every headless battle-plan query. */
const simulatorContext = (state: CivilizationState): BattleSimulatorContext => {
  const combatStateKey = [
    state.boughtResearch.join(","),
    state.boughtUpgrades.join(","),
    state.earnedAchievements.join(","),
    state.defeatedEncounters.join(","),
    state.enteredAges.join(","),
  ].join("|");
  const unitStats = new Map<string, ArmyStack["stats"] | undefined>();
  const enemyStacks = new Map<string, ArmyStack[]>();

  const winsWithTactics = (
    composition: ReadonlyMap<string, ExpNumber>,
    battleId: string,
    formations: ReadonlyMap<string, FormationId> = new Map(),
    orders: ReadonlyMap<string, OrderId> = new Map(),
  ): boolean => {
    const armyKey = [...composition]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([unitId, count]) =>
          `${unitId}:${count.toString()}:${formations.get(unitId) ?? "standard"}:${orders.get(unitId) ?? DEFAULT_ORDER}`,
      )
      .join(",");
    const key = `${combatStateKey}|${battleId}|${armyKey}`;
    const cached = simulatorWinCache.get(key);
    if (cached !== undefined) return cached;

    const player: ArmyStack[] = [];
    for (const [unitId, count] of composition) {
      if (!unitStats.has(unitId)) {
        unitStats.set(
          unitId,
          state.getUnitStatsWithResearch(unitId, state.boughtResearch),
        );
      }
      const stats = unitStats.get(unitId);
      if (stats) {
        player.push({
          unitId,
          count,
          stats,
          formation: formations.get(unitId),
          order: orders.get(unitId),
        });
      }
    }

    if (!enemyStacks.has(battleId)) {
      enemyStacks.set(battleId, state.getEnemyStacks(battleId));
    }
    const enemy = enemyStacks.get(battleId) ?? [];
    const wins =
      player.length > 0 &&
      enemy.length > 0 &&
      state.simulateWithStacksOutcome(player, enemy) === "player";
    if (simulatorWinCache.size >= simulatorWinCacheLimit) {
      const oldest = simulatorWinCache.keys().next().value;
      if (oldest !== undefined) simulatorWinCache.delete(oldest);
    }
    simulatorWinCache.set(key, wins);
    return wins;
  };

  return {
    getCost: (unitId, count) =>
      state.costSeriesFrom(state.getUnitCostParameters(unitId), count),
    getResearch: (unitIds) => state.getResearchForUnitTypes(unitIds),
    wins: (composition, battleId) => winsWithTactics(composition, battleId),
    winsWithFormations: (composition, formations, battleId) =>
      winsWithTactics(composition, battleId, formations),
    winsWithFormationsAndOrders: (composition, formations, orders, battleId) =>
      winsWithTactics(composition, battleId, formations, orders),
    getBattleMetrics: (composition, formations, orders, battleId) => {
      const player: ArmyStack[] = [];
      for (const [unitId, count] of composition) {
        if (!unitStats.has(unitId)) {
          unitStats.set(
            unitId,
            state.getUnitStatsWithResearch(unitId, state.boughtResearch),
          );
        }
        const stats = unitStats.get(unitId);
        if (stats) {
          player.push({
            unitId,
            count,
            stats,
            formation: formations.get(unitId),
            order: orders.get(unitId),
          });
        }
      }
      if (!enemyStacks.has(battleId)) {
        enemyStacks.set(battleId, state.getEnemyStacks(battleId));
      }
      const enemy = enemyStacks.get(battleId) ?? [];
      const summary = simulateBattleSummary(player, enemy);
      let playerInitial = ExpNumber.ZERO;
      for (const count of composition.values()) {
        playerInitial = playerInitial.add(count);
      }
      let enemyInitial = ExpNumber.ZERO;
      for (const stack of enemy) {
        enemyInitial = enemyInitial.add(stack.count);
      }
      const playerSurvivors = summary.playerSurvivors;
      const enemySurvivors = summary.enemySurvivors;
      const playerCasualtyRate = playerInitial.isZero
        ? 0
        : playerInitial
            .sub(playerSurvivors)
            .div(playerInitial)
            .mul(ExpNumber.fromNumber(100))
            .toNumber();
      const enemyCasualtyRate = enemyInitial.isZero
        ? 0
        : enemyInitial
            .sub(enemySurvivors)
            .div(enemyInitial)
            .mul(ExpNumber.fromNumber(100))
            .toNumber();
      return {
        playerCasualties: ExpNumber.max(
          ExpNumber.ZERO,
          playerInitial.sub(playerSurvivors),
        ),
        enemyCasualties: ExpNumber.max(
          ExpNumber.ZERO,
          enemyInitial.sub(enemySurvivors),
        ),
        playerCasualtyRate,
        enemyCasualtyRate,
      };
    },
  };
};

/** Candidate units the simulator may consider for the current campaign battle.
 *  Only includes units the player has actually unlocked — no speculative research
 *  unlocks — so the solver works with the actual army that can be fielded today. */
const simulatorBattleCandidates = (
  state: CivilizationState,
): UnitDefinition[] => {
  const battle = getRequiredBattle(state);
  return battle
    ? simulatorCandidates(battle.age).filter((unit) =>
        state.isUnitAvailable(unit.key),
      )
    : [];
};

/**
 * Candidates considered for battle planning with research co-optimization.
 *
 * - Boss battles: Evaluates all candidate units belonging to battle.age and battle.age - 1
 *   (the full age roster).
 * - Standard encounters: Starts with currently unlocked units, and looks ahead along
 *   the research order (next 5 to 7 unbought technologies) to include units unlocked
 *   by those technologies.
 */
export const getCoOptimizedBattleCandidates = (
  state: CivilizationState,
  researchOrder: readonly string[],
  lookaheadHorizon = 7,
): UnitDefinition[] => {
  const battle = getRequiredBattle(state);
  if (!battle) return [];

  const ageCandidates = simulatorCandidates(battle.age);

  // For boss battles, look across all technologies/units of the current age:
  if (battle.isBoss) {
    return ageCandidates;
  }

  // Currently available units are always included:
  const candidateKeys = new Set<string>(
    ageCandidates
      .filter((unit) => state.isUnitAvailable(unit.key))
      .map((unit) => unit.key),
  );

  // Look ahead along the research sequence for the next 5 to 7 unbought technologies:
  let lookaheadCount = 0;
  for (const researchId of researchOrder) {
    if (state.isResearchBought(researchId)) continue;
    if (lookaheadCount >= lookaheadHorizon) break;
    lookaheadCount += 1;

    const research = researchDefinitions.find(({ key }) => key === researchId);
    if (!research) continue;

    for (const unlockKey of research.unlocks) {
      if (ageCandidates.some((u) => u.key === unlockKey)) {
        candidateKeys.add(unlockKey);
      }
    }
  }

  return ageCandidates.filter((unit) => candidateKeys.has(unit.key));
};

const simulatorPlanKey = (
  state: CivilizationState,
  candidates: readonly UnitDefinition[],
): string => {
  // Simplified cache key: only include what actually affects battle solver behavior
  // - Battle key (which encounter we're fighting)
  // - Available unit types (which units are unlocked)
  // - Research that affects units (bonuses matter for battle outcome)
  // Don't include full stats/costs which change constantly but don't affect
  // the minimum army calculation significantly
  const unitIds = candidates
    .map(({ key }) => key)
    .sort()
    .join(",");
  const relevantResearch = state.boughtResearch
    .filter((researchId) => {
      const research = researchDefinitions.find(
        ({ key }) => key === researchId,
      );
      if (!research) return false;
      // Include research that affects unit stats or unlocks units.
      // domain.* bonuses are scored by the battle planner so they must be
      // part of the cache key — missing them causes stale hits after relevant
      // research is bought.
      return (
        research.bonuses.some(
          (bonus) =>
            bonus.type === "attributeMultiplier" &&
            (bonus.destination.startsWith("unit.") ||
              bonus.destination.startsWith("tag.") ||
              bonus.destination.startsWith("domain.")),
        ) || research.unlocks.some((unlock) => unitIds.includes(unlock))
      );
    })
    .sort()
    .join(",");
  return [getRequiredBattle(state)?.key ?? "", unitIds, relevantResearch].join(
    "|",
  );
};

/** Cache hit/miss tracking for battle simulator. */
let simulatorCacheHits = 0;
let simulatorDiskCacheHits = 0;
let simulatorCacheMisses = 0;

const BATTLE_PLAN_CACHE_SCHEMA_VERSION = 2;

export const DEFAULT_BATTLE_PLAN_CACHE_FILE = "data/battle-plans/plans.jsonl";
export const DEFAULT_BATTLE_PLAN_TRACE = "true";
export const DEFAULT_BATTLE_PLAN_SWITCH = "false";

export let BATTLE_PLAN_SWITCH =
  process.env.BATTLE_PLAN_SWITCH ?? DEFAULT_BATTLE_PLAN_SWITCH;

export let BATTLE_PLAN_CACHE_FILE =
  process.env.BATTLE_PLAN_CACHE_FILE ?? DEFAULT_BATTLE_PLAN_CACHE_FILE;

export const setBattlePlanCacheConfig = (options: {
  cache?: boolean | string;
  cacheFile?: string;
  trace?: boolean | string;
  switch?: boolean | string;
}) => {
  if (
    options.cacheFile !== undefined &&
    options.cacheFile !== BATTLE_PLAN_CACHE_FILE
  ) {
    BATTLE_PLAN_CACHE_FILE = options.cacheFile;
    process.env.BATTLE_PLAN_CACHE_FILE = options.cacheFile;
    diskCacheLoaded = false;
    lastDiskCacheMtime = 0;
    lastDiskCacheSize = 0;
    diskPlanByKey.clear();
    diskPlanByFingerprint.clear();
  }
  if (options.cache !== undefined) {
    process.env.BATTLE_PLAN_CACHE = String(options.cache);
  }
  if (options.trace !== undefined) {
    process.env.BATTLE_PLAN_TRACE = String(options.trace);
  }
  if (options.switch !== undefined) {
    process.env.BATTLE_PLAN_SWITCH = String(options.switch);
    BATTLE_PLAN_SWITCH = String(options.switch);
  }
};

export const getSimulatorCacheStats = () => ({
  hits: simulatorCacheHits,
  diskHits: simulatorDiskCacheHits,
  misses: simulatorCacheMisses,
  hitRate:
    simulatorCacheHits + simulatorCacheMisses > 0
      ? simulatorCacheHits / (simulatorCacheHits + simulatorCacheMisses)
      : 0,
  size: simulatorPlanCache.size,
  diskCachePath: BATTLE_PLAN_CACHE_FILE,
  diskCacheSize: diskPlanByKey.size + diskPlanByFingerprint.size,
});

/** The simulator's advisory plan for the current battle, or null if unavailable. */
const simulatorPlanCache = new Map<string, SimulatorResult | null>();

/** Deserialized plans loaded from the disk JSONL cache. */
let diskCacheLoaded = false;
let lastDiskCacheMtime = 0;
let lastDiskCacheSize = 0;
const diskPlanByFingerprint = new Map<string, SimulatorResult>();
const diskPlanByKey = new Map<string, SimulatorResult>();

const serExp = (value: ExpNumber): { s: number; m: number; e: number } => ({
  s: value.sign,
  m: value.mantissa,
  e: value.exponent,
});

const deserExp = (v: any): ExpNumber => {
  if (!v) return ExpNumber.ZERO;
  if (typeof v === "number" || typeof v === "string") return ExpNumber.from(v);
  if (
    typeof v.s === "number" &&
    typeof v.m === "number" &&
    typeof v.e === "number"
  ) {
    return new ExpNumber(v.s, v.m, v.e);
  }
  return ExpNumber.ZERO;
};

const deserArmy = (obj: any): Map<string, ExpNumber> => {
  const map = new Map<string, ExpNumber>();
  if (!obj || typeof obj !== "object") return map;
  for (const [unitId, count] of Object.entries(obj)) {
    if (typeof count === "number" || typeof count === "string") {
      map.set(unitId, ExpNumber.from(count));
    } else if (count && typeof (count as any).m === "number") {
      map.set(unitId, deserExp(count));
    }
  }
  return map;
};

const deserializeSimulatorPlanCore = (rawPlan: any): SimulatorPlan => {
  const composition = deserArmy(rawPlan.composition);
  const totalComposition = deserArmy(
    rawPlan.totalComposition ?? rawPlan.composition,
  );
  const military = deserExp(rawPlan.military);
  const totalCost: SimulatorCostTotal[] = Array.isArray(rawPlan.totalCost)
    ? rawPlan.totalCost.map((item: any) => ({
        resource: item.resource as ResourceKey,
        base: deserExp(item.base),
      }))
    : [];
  const research = rawPlan.research
    ? {
        ids: Array.isArray(rawPlan.research.ids)
          ? (rawPlan.research.ids as string[])
          : [],
        costs: Array.isArray(rawPlan.research.costs)
          ? rawPlan.research.costs.map((item: any) => ({
              resource: item.resource as ResourceKey,
              base: deserExp(item.base),
            }))
          : [],
      }
    : { ids: [], costs: [] };
  const formations = new Map<string, FormationId>();
  if (rawPlan.formations && typeof rawPlan.formations === "object") {
    for (const [k, v] of Object.entries(rawPlan.formations)) {
      formations.set(k, v as FormationId);
    }
  }
  const orders = new Map<string, OrderId>();
  if (rawPlan.orders && typeof rawPlan.orders === "object") {
    for (const [k, v] of Object.entries(rawPlan.orders)) {
      orders.set(k, v as OrderId);
    }
  }
  return {
    composition,
    totalComposition,
    military,
    totalCost,
    research,
    formations,
    orders,
  };
};

export const deserializeSimulatorPlan = (
  rawPlan: any,
  searchStats?: any,
): SimulatorResult => {
  const plan = deserializeSimulatorPlanCore(rawPlan);
  return {
    ...plan,
    alternatives: Array.isArray(rawPlan.alternatives)
      ? rawPlan.alternatives.map((alternative: any) =>
          deserializeSimulatorPlanCore(alternative),
        )
      : undefined,
    ...(searchStats ? { searchStats } : {}),
  };
};

const appendToDiskCacheThreadSafe = (filePath: string, line: string): void => {
  const maxRetries = 20;
  for (let i = 0; i < maxRetries; i++) {
    try {
      appendFileSync(filePath, line, "utf8");
      return;
    } catch (err: any) {
      if (
        (err?.code === "EBUSY" || err?.code === "EPERM") &&
        i < maxRetries - 1
      ) {
        const jitter = Math.floor(Math.random() * 20) + 10;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, jitter);
        continue;
      }
      throw err;
    }
  }
};

export const ensureDiskCacheLoaded = (): void => {
  if (
    process.env.BATTLE_PLAN_CACHE === "0" ||
    process.env.BATTLE_PLAN_CACHE === "false"
  ) {
    return;
  }
  if (!existsSync(BATTLE_PLAN_CACHE_FILE)) return;
  try {
    const stats = statSync(BATTLE_PLAN_CACHE_FILE);
    if (
      diskCacheLoaded &&
      stats.mtimeMs <= lastDiskCacheMtime &&
      stats.size === lastDiskCacheSize
    ) {
      return;
    }
    lastDiskCacheMtime = stats.mtimeMs;
    lastDiskCacheSize = stats.size;
    diskCacheLoaded = true;

    const content = readFileSync(BATTLE_PLAN_CACHE_FILE, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const record = JSON.parse(trimmed);
        if (
          record.schemaVersion !== BATTLE_PLAN_CACHE_SCHEMA_VERSION ||
          !record.plan
        ) {
          continue;
        }
        const plan = deserializeSimulatorPlan(record.plan, record.searchStats);
        if (record.planKey) {
          diskPlanByKey.set(record.planKey, plan);
        }
        if (record.fingerprint) {
          diskPlanByFingerprint.set(record.fingerprint, plan);
        }
      } catch {
        // Ignore partially written / malformed line
      }
    }
  } catch (error) {
    console.warn(
      `[Battle Plan Cache] failed to load ${BATTLE_PLAN_CACHE_FILE}:`,
      error instanceof Error ? error.message : error,
    );
  }
};

const savePlanToDiskCache = (
  state: CivilizationState,
  battle: EncounterDefinition,
  key: string,
  result: SimulatorResult,
  candidates?: readonly UnitDefinition[],
): void => {
  if (
    process.env.BATTLE_PLAN_CACHE === "0" ||
    process.env.BATTLE_PLAN_CACHE === "false"
  ) {
    return;
  }

  let fingerprint = "";
  let researchHash = "";
  let researchIds: string[] = [];
  try {
    const problem = battleProblemForState(state, battle, {
      kind: "state",
      candidateUnits: candidates,
    });
    fingerprint = problem.fingerprint;
    researchHash = problem.source.researchHash;
    researchIds = problem.researchIds;
  } catch {
    fingerprint = `key:${key}`;
  }

  // Already cached on disk (either locally or written concurrently by another thread)?
  if (
    diskPlanByKey.has(key) ||
    (fingerprint && diskPlanByFingerprint.has(fingerprint))
  ) {
    return;
  }

  diskPlanByKey.set(key, result);
  if (fingerprint) {
    diskPlanByFingerprint.set(fingerprint, result);
  }

  const record = {
    schemaVersion: BATTLE_PLAN_CACHE_SCHEMA_VERSION,
    fingerprint,
    battleId: battle.key,
    planKey: key,
    researchHash,
    researchIds,
    proofStatus: "ts_solved",
    plan: {
      composition: Object.fromEntries(
        [...result.composition.entries()]
          .filter(([, count]) => count.gt(ExpNumber.ZERO))
          .map(([unitId, count]) => [unitId, count.toNumber()]),
      ),
      totalComposition: Object.fromEntries(
        [...result.totalComposition.entries()]
          .filter(([, count]) => count.gt(ExpNumber.ZERO))
          .map(([unitId, count]) => [unitId, count.toNumber()]),
      ),
      military: serExp(result.military),
      totalCost: result.totalCost.map((cost) => ({
        resource: cost.resource,
        base: serExp(cost.base),
      })),
      research: {
        ids: [...result.research.ids],
        costs: result.research.costs.map((cost) => ({
          resource: cost.resource,
          base: serExp(cost.base),
        })),
      },
      formations: Object.fromEntries(result.formations.entries()),
      orders: Object.fromEntries(result.orders.entries()),
      alternatives: result.alternatives?.map((alternative) => ({
        composition: Object.fromEntries(
          [...alternative.composition.entries()]
            .filter(([, count]) => count.gt(ExpNumber.ZERO))
            .map(([unitId, count]) => [unitId, count.toNumber()]),
        ),
        totalComposition: Object.fromEntries(
          [...alternative.totalComposition.entries()]
            .filter(([, count]) => count.gt(ExpNumber.ZERO))
            .map(([unitId, count]) => [unitId, count.toNumber()]),
        ),
        military: serExp(alternative.military),
        totalCost: alternative.totalCost.map((cost) => ({
          resource: cost.resource,
          base: serExp(cost.base),
        })),
        research: {
          ids: [...alternative.research.ids],
          costs: alternative.research.costs.map((cost) => ({
            resource: cost.resource,
            base: serExp(cost.base),
          })),
        },
        formations: Object.fromEntries(alternative.formations.entries()),
        orders: Object.fromEntries(alternative.orders.entries()),
      })),
      battle: {
        outcome: "player",
        playerSurvivors: result.battleMetrics?.playerCasualties
          ? serExp(result.battleMetrics.playerCasualties)
          : { s: 1, m: 1, e: 0 },
        enemySurvivors: { s: 0, m: 0, e: 0 },
      },
    },
    searchStats: result.searchStats,
  };

  try {
    mkdirSync(dirname(BATTLE_PLAN_CACHE_FILE), { recursive: true });
    appendToDiskCacheThreadSafe(
      BATTLE_PLAN_CACHE_FILE,
      JSON.stringify(record) + "\n",
    );
    try {
      const stats = statSync(BATTLE_PLAN_CACHE_FILE);
      lastDiskCacheMtime = stats.mtimeMs;
      lastDiskCacheSize = stats.size;
    } catch {}
  } catch (error) {
    console.warn(
      `[Battle Plan Cache] failed to append to ${BATTLE_PLAN_CACHE_FILE}:`,
      error instanceof Error ? error.message : error,
    );
  }
};

/**
 * Optional dev hook: when BATTLE_PROBLEM_EXPORT=1, every planner cache miss
 * appends the self-contained problem the offline Python solver consumes. The
 * export is scratch-baseline (no owned army/building/upgrades/achievements) and
 * keyed by the state's exact boughtResearch set.
 */
const maybeExportBattleProblem = (
  state: CivilizationState,
  battle: EncounterDefinition | undefined,
): void => {
  if (process.env.BATTLE_PROBLEM_EXPORT !== "1" || !battle) return;
  try {
    appendProblem(
      battleProblemForState(state, battle, { kind: "state" }),
      "sim-output/battle-problems/observed.jsonl",
    );
  } catch (error) {
    console.warn(
      `[Battle Problem Export] failed for ${battle.key}:`,
      error instanceof Error ? error.message : error,
    );
  }
};

let _cachedTraceRaw: string | undefined = undefined;
let _cachedTraceSet: Set<string> = new Set();

const battlePlanTraceBattleIds = (): Set<string> => {
  const raw = (
    process.env.BATTLE_PLAN_TRACE ?? DEFAULT_BATTLE_PLAN_TRACE
  ).trim();
  if (raw === _cachedTraceRaw) return _cachedTraceSet;
  _cachedTraceRaw = raw;
  if (!raw || raw === "0" || raw === "false" || raw === "no") {
    _cachedTraceSet = new Set<string>();
  } else if (raw === "1" || raw === "true" || raw === "yes" || raw === "all") {
    _cachedTraceSet = new Set(encounterDefinitions.map(({ key }) => key));
  } else if (raw === "first-two") {
    _cachedTraceSet = new Set(
      encounterDefinitions.slice(0, 2).map(({ key }) => key),
    );
  } else {
    _cachedTraceSet = new Set(
      raw
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    );
  }
  return _cachedTraceSet;
};

const battlePlanTraceCounts = new Map<string, number>();
const battlePlanLastStateSignature = new Map<string, string>();
const battlePlanLastLoggedPlan = new Map<string, string>();
const globalLoggedPlanSignatures = new Set<string>();
const battleOriginalResearchIds = new Map<string, string[]>();
const currentArmyPlanCache = new Map<string, SimulatorResult | null>();
const CURRENT_ARMY_PLAN_CACHE_MAX = 1024;

const setCurrentArmyPlanCache = (
  key: string,
  plan: SimulatorResult | null,
): void => {
  if (currentArmyPlanCache.size >= CURRENT_ARMY_PLAN_CACHE_MAX) {
    const oldest = currentArmyPlanCache.keys().next().value;
    if (oldest !== undefined) currentArmyPlanCache.delete(oldest);
  }
  currentArmyPlanCache.set(key, plan);
};

const battlePlanTraceLimit = (): number => {
  const parsed = Number(process.env.BATTLE_PLAN_TRACE_LIMIT ?? "0");
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
};

const formatTraceArmy = (
  army: ReadonlyMap<string, ExpNumber>,
): Record<string, string> =>
  Object.fromEntries(
    [...army]
      .filter(([, count]) => count.gt(ExpNumber.ZERO))
      .map(([unitId, count]) => [unitId, count.toString()]),
  );

const formatTracePlan = (plan: SimulatorResult | null): string => {
  if (!plan) return "null";
  return JSON.stringify({
    composition: formatTraceArmy(plan.composition),
    totalComposition: formatTraceArmy(plan.totalComposition),
    military: plan.military.toString(),
    research: plan.research.ids,
  });
};

const withSimulatorDebugSilenced = <T>(run: () => T): T => {
  const original = console.debug;
  console.debug = () => {};
  try {
    return run();
  } finally {
    console.debug = original;
  }
};

const currentOwnedArmy = (state: CivilizationState): Map<string, ExpNumber> => {
  const owned = new Map<string, ExpNumber>();
  for (const [unitId, count] of Object.entries(state.unitCounts)) {
    if (count.gt(ExpNumber.ZERO)) owned.set(unitId, count);
  }
  return owned;
};

const currentArmyPlanKey = (
  battleId: string,
  state: CivilizationState,
): string =>
  [
    battleId,
    unitCountSignature(state),
    state.boughtResearch.join(","),
    state.boughtUpgrades.join(","),
    state.earnedAchievements.join(","),
    state.defeatedEncounters.join(","),
    state.enteredAges.join(","),
  ].join("|");

const solveCurrentArmyPlan = (
  state: CivilizationState,
  battle: EncounterDefinition,
  candidates: readonly UnitDefinition[],
): SimulatorResult | null => {
  const key = currentArmyPlanKey(battle.key, state);
  if (currentArmyPlanCache.has(key))
    return currentArmyPlanCache.get(key) ?? null;
  const plan = withSimulatorDebugSilenced(() =>
    solveMinimumArmy(
      battle.key,
      candidates,
      simulatorContext(state),
      candidates.length > 1,
      currentOwnedArmy(state),
    ),
  );
  setCurrentArmyPlanCache(key, plan);
  return plan;
};

const solveZeroArmyPlan = (
  state: CivilizationState,
  battle: EncounterDefinition,
  candidates: readonly UnitDefinition[],
): SimulatorResult | null => {
  // Include candidate unit IDs in the key: two states with the same research
  // but different unit unlocks (via upgrades/achievements) must not collide.
  const candidateIds = candidates
    .map(({ key }) => key)
    .sort()
    .join(",");
  const key = `zero|${battle.key}|${candidateIds}|${state.boughtResearch.join(",")}|${state.boughtUpgrades.join(",")}|${state.earnedAchievements.join(",")}|${state.defeatedEncounters.join(",")}|${state.enteredAges.join(",")}`;
  if (currentArmyPlanCache.has(key))
    return currentArmyPlanCache.get(key) ?? null;

  // Check if standard simulatorPlanCache or disk cache already has a plan:
  const stdKey = simulatorPlanKey(state, candidates);
  const stdPlan = simulatorPlanCache.get(stdKey) ?? diskPlanByKey.get(stdKey);
  if (stdPlan) {
    setCurrentArmyPlanCache(key, stdPlan);
    return stdPlan;
  }

  const plan = withSimulatorDebugSilenced(() =>
    solveMinimumArmy(
      battle.key,
      candidates,
      simulatorContext(state),
      candidates.length > 1,
      new Map<string, ExpNumber>(),
    ),
  );
  setCurrentArmyPlanCache(key, plan);
  return plan;
};

const traceBattlePlanCall = (
  state: CivilizationState,
  battle: EncounterDefinition,
  candidates: readonly UnitDefinition[],
  cacheHit: boolean,
  cachePlan: SimulatorResult | null,
  returnedPlan: SimulatorResult | null,
  diskHit = false,
): void => {
  const limit = battlePlanTraceLimit();
  const call = (battlePlanTraceCounts.get(battle.key) ?? 0) + 1;
  if (limit > 0 && call > limit) return;

  // Only trace when relevant state changes (research, units, achievements, etc.)
  const stateSignature = [
    state.boughtResearch.join(","),
    state.boughtUpgrades.join(","),
    state.earnedAchievements.join(","),
    state.defeatedEncounters.join(","),
    state.enteredAges.join(","),
    candidates
      .map(({ key }) => key)
      .sort()
      .join(","),
  ].join("|");
  const lastSignature = battlePlanLastStateSignature.get(battle.key);
  if (lastSignature === stateSignature) {
    return;
  }
  battlePlanLastStateSignature.set(battle.key, stateSignature);
  battlePlanTraceCounts.set(battle.key, call);

  const currentPlan = solveCurrentArmyPlan(state, battle, candidates);
  const zeroPlan = solveZeroArmyPlan(state, battle, candidates);

  // Only log when the cached plan (the stored strategy) changes, not when
  // the current army state changes. The stored plan is what matters for
  // the worker pivot decision. Also check globally to avoid logging the
  // same plan signature across different battles.
  const storedPlanSignature = formatTracePlan(cachePlan);
  const lastStoredPlan = battlePlanLastLoggedPlan.get(battle.key);
  if (lastStoredPlan === storedPlanSignature) {
    return;
  }
  // Global deduplication: don't log if this exact plan signature was already logged
  if (globalLoggedPlanSignatures.has(storedPlanSignature)) {
    return;
  }
  globalLoggedPlanSignatures.add(storedPlanSignature);
  battlePlanLastLoggedPlan.set(battle.key, storedPlanSignature);

  // Track the original research IDs from the cached plan
  // This is the plan as it exists on disk before any reduction by owned units
  if (cachePlan && cachePlan.research.ids.length > 0) {
    if (!battleOriginalResearchIds.has(battle.key)) {
      battleOriginalResearchIds.set(battle.key, [...cachePlan.research.ids]);
    }
  }

  const pop = state.population.toString();
  const time = (state.statistics.playTimeMs / 1000).toString();
  const hitType = cacheHit ? (diskHit ? "hit(disk)" : "hit") : "miss";
  const traceLine = `[Battle Plan Trace] ${battle.key} call=${call} pop=${pop} t=${time} cache=${hitType}\n`;
  const storedLine = `  cache: stored=${formatTracePlan(cachePlan)} returned=${formatTracePlan(returnedPlan)}\n`;
  const currentLine = `  current: ${formatTracePlan(currentPlan)}\n`;
  const zeroLine = `  zero: ${formatTracePlan(zeroPlan)}\n`;

  console.log(traceLine.trim());
  console.log(storedLine.trim());
  console.log(currentLine.trim());
  console.log(zeroLine.trim());

  let matchLine = "";
  if (cachePlan && zeroPlan) {
    if (!cachePlan.military.eq(zeroPlan.military)) {
      matchLine = `  [DISCREPANCY] ${battle.key}: cache military=${cachePlan.military} vs computed zero military=${zeroPlan.military}\n`;
    } else {
      const cacheComp = formatTraceArmy(cachePlan.composition);
      const zeroComp = formatTraceArmy(zeroPlan.composition);
      if (JSON.stringify(cacheComp) !== JSON.stringify(zeroComp)) {
        matchLine = `  [DISCREPANCY] ${battle.key}: same military (${cachePlan.military}) but composition differs: cache=${JSON.stringify(cacheComp)} computed=${JSON.stringify(zeroComp)}\n`;
      } else {
        matchLine = `  [MATCH] ${battle.key}: cache and computed zero plan match exactly\n`;
      }
    }
    console.log(matchLine.trim());
  }

  // Write to file if trace file path is set
  const traceFilePath = process.env.BATTLE_PLAN_TRACE_FILE;
  if (traceFilePath && traceFilePath !== "false") {
    try {
      if (!existsSync(dirname(traceFilePath))) {
        mkdirSync(dirname(traceFilePath), { recursive: true });
      }
      appendFileSync(
        traceFilePath,
        traceLine + storedLine + currentLine + zeroLine + matchLine,
        "utf8",
      );
    } catch {
      // Ignore file write errors
    }
  }
};

export const getSimulatorBattlePlan = (
  state: CivilizationState,
  candidatesOverride?: readonly UnitDefinition[],
): SimulatorResult | null => {
  const battle = getRequiredBattle(state);
  const traceBattles = battlePlanTraceBattleIds();
  const traceBattle = battle !== undefined && traceBattles.has(battle.key);
  const candidates = candidatesOverride ?? simulatorBattleCandidates(state);
  const key = simulatorPlanKey(state, candidates);

  // 1. In-memory RAM cache
  let cached = simulatorPlanCache.get(key);
  let diskHit = false;

  // 2. Disk cache (plans.jsonl)
  if (cached === undefined && battle && candidates.length > 0) {
    try {
      const problem = battleProblemForState(state, battle, {
        kind: "state",
        candidateUnits: candidates,
      });
      cached = diskPlanByFingerprint.get(problem.fingerprint);
    } catch {
      // Ignore fingerprint computation error
    }
    if (cached !== undefined) {
      diskHit = true;
      simulatorDiskCacheHits += 1;
      if (simulatorPlanCache.size >= 512) {
        const oldest = simulatorPlanCache.keys().next().value;
        if (oldest !== undefined) simulatorPlanCache.delete(oldest);
      }
      simulatorPlanCache.set(key, cached);
    }
  }

  if (cached !== undefined) {
    simulatorCacheHits += 1;
    const returned = cached ? getRemainingSimulatorPlan(state, cached) : null;
    if (traceBattle && battle) {
      traceBattlePlanCall(
        state,
        battle,
        candidates,
        true,
        cached,
        returned,
        diskHit,
      );
    }
    return returned;
  }

  simulatorCacheMisses += 1;
  maybeExportBattleProblem(state, battle);
  const result =
    !battle || candidates.length === 0
      ? null
      : solveBattlePlan(battle.key, candidates, simulatorContext(state), {
          ownedArmy: new Map(Object.entries(state.unitCounts)),
          requireMixed: candidates.length > 1,
        });

  if (result !== null && battle) {
    savePlanToDiskCache(state, battle, key, result, candidates);
  }

  if (simulatorPlanCache.size >= 512) {
    const oldest = simulatorPlanCache.keys().next().value;
    if (oldest !== undefined) simulatorPlanCache.delete(oldest);
  }
  simulatorPlanCache.set(key, result);
  const returned = result ? getRemainingSimulatorPlan(state, result) : null;
  if (traceBattle && battle) {
    traceBattlePlanCall(
      state,
      battle,
      candidates,
      false,
      result,
      returned,
      false,
    );
  }
  return returned;
};

/** First recommended recruit type that the player can legally buy right now. */
const getFirstSimulatorUnit = (
  state: CivilizationState,
  plan: SimulatorResult,
): { readonly unitId: string; readonly count: number } | null => {
  for (const [unitId, count] of plan.composition) {
    if (count.gt(ExpNumber.ZERO) && state.isUnitAvailable(unitId)) {
      return { unitId, count: count.toNumber() };
    }
  }
  return null;
};

/**
 * Recruit purchases for the current plan, one action per unit type the plan
 * recommends.
 *
 * This used to return only the *first* recommended type. That is wrong for any
 * plan with more than one unit type in it, and it is precisely the case that
 * matters: the solver's plan is the minimum army that wins, so leaving out one
 * of its types leaves the army short and the battle unwinnable. Because the
 * runner spends one action per tick, returning a single type also capped
 * recruitment throughput at one recruit per tick, which the geometric unit cost
 * curve outruns — the settlement bought one warrior at a time while the price of
 * the next climbed faster than the army grew, and it could never win the second
 * battle. One action per recommended type keeps the plan intact and buys the
 * whole shortfall in a single tick.
 */
const getSimulatorUnitActions = (
  state: CivilizationState,
  plan: SimulatorResult | null,
): SimulationAction[] => {
  if (!plan) return [];
  const actions: SimulationAction[] = [];
  for (const [unitId, count] of plan.composition) {
    if (!count.gt(ExpNumber.ZERO) || !state.isUnitAvailable(unitId)) continue;
    const maxAffordable = state.getMaxAffordableUnits(unitId);
    if (maxAffordable <= 0) continue;
    actions.push({
      type: "buyUnit",
      unitId,
      count: ExpNumber.min(
        count,
        ExpNumber.fromNumber(maxAffordable),
      ).toNumber(),
    });
  }
  return actions;
};

const getRemainingSimulatorPlan = (
  state: CivilizationState,
  plan: SimulatorResult,
): SimulatorResult => {
  const composition = new Map<string, ExpNumber>();
  let unchanged = true;
  for (const [unitId, targetCount] of plan.totalComposition) {
    const missing = targetCount
      .sub(state.getUnitCount(unitId))
      .ceil()
      .toNumber();
    if (Number.isFinite(missing) && missing > 0) {
      composition.set(unitId, ExpNumber.fromNumber(missing));
    }
    if (missing !== targetCount.toNumber()) unchanged = false;
  }
  return unchanged ? plan : { ...plan, composition };
};

export type FastForwardBattleTactics = {
  readonly formations: ReadonlyMap<string, FormationId>;
  readonly orders: ReadonlyMap<string, OrderId>;
};

/** Cached battle plan for tactics only; never invokes the battle solver. */
export const getCachedSimulatorBattlePlan = (
  state: CivilizationState,
): SimulatorResult | null => {
  const battle = getRequiredBattle(state);
  const candidates = simulatorBattleCandidates(state);
  if (!battle || candidates.length === 0) return null;

  ensureDiskCacheLoaded();
  try {
    const problem = battleProblemForState(state, battle, {
      kind: "state",
      candidateUnits: candidates,
    });
    const cached = diskPlanByFingerprint.get(problem.fingerprint);
    return cached ? getRemainingSimulatorPlan(state, cached) : null;
  } catch {
    return null;
  }
};

/** Optimize tactics for the army the state owns right now. */
export const getOptimizedFastForwardBattleTactics = (
  state: CivilizationState,
): FastForwardBattleTactics | null => {
  const battle = getRequiredBattle(state);
  if (!battle) return null;
  const ownedArmy = new Map<string, ExpNumber>();
  for (const [unitId, count] of Object.entries(state.unitCounts)) {
    if (count.gt(ExpNumber.ZERO)) ownedArmy.set(unitId, count);
  }
  if (ownedArmy.size === 0) return null;
  const result = optimizeOwnedArmyTactics(
    battle.key,
    simulatorContext(state),
    ownedArmy,
    state.getAvailableFormations(),
    state.getAvailableOrders(),
    new Map(
      [...ownedArmy.keys()].map((unitId) => [
        unitId,
        state.getUnitFormation(unitId),
      ]),
    ),
    new Map(
      [...ownedArmy.keys()].map((unitId) => [
        unitId,
        state.getUnitOrder(unitId),
      ]),
    ),
    false,
  );
  return result
    ? { formations: result.formations, orders: result.orders }
    : null;
};

export type LiveBattlePlanFundingSelection = {
  readonly plan: SimulatorPlan;
  readonly route: FundingRoute;
  readonly directSeconds: number;
};

const remainingArmyCosts = (
  state: CivilizationState,
  plan: SimulatorPlan,
): FundingCost[] => {
  const totals = new Map<ResourceKey, ExpNumber>();
  for (const [unitId, targetCount] of plan.totalComposition) {
    const owned = state.getUnitCount(unitId);
    const missing = ExpNumber.max(
      ExpNumber.ZERO,
      targetCount.sub(owned),
    ).ceil();
    if (missing.lte(ExpNumber.ZERO)) continue;
    for (const cost of state.getUnitCost(unitId, missing.toNumber())) {
      totals.set(
        cost.resource,
        (totals.get(cost.resource) ?? ExpNumber.ZERO).add(cost.base),
      );
    }
  }
  return [...totals].map(([resource, base]) => ({ resource, base }));
};

/** Rank proved Pareto plans by live time-to-afford, with no combat replay. */
export const getLiveBattlePlanFundingSelection = (
  state: CivilizationState,
  plan: SimulatorResult,
): LiveBattlePlanFundingSelection | null => {
  const candidates: readonly SimulatorPlan[] = [
    plan,
    ...(plan.alternatives ?? []),
  ];
  let best: LiveBattlePlanFundingSelection | null = null;
  for (const candidate of candidates) {
    const armyCosts = remainingArmyCosts(state, candidate);
    const missingResearch = candidate.research.ids.filter(
      (researchId) => !state.isResearchBought(researchId),
    );
    const researchCosts =
      missingResearch.length > 0
        ? state
            .getResearchCostForCount(missingResearch.length)
            .map(({ resource, base }) => ({ resource, base }))
        : [];
    if (armyCosts.length === 0 && researchCosts.length === 0) continue;

    const route = getFastestFundingRoute(state, armyCosts, researchCosts);
    const directSeconds = missingCostSeconds(state, [
      ...armyCosts,
      ...researchCosts,
    ]);
    if (
      !best ||
      (Number.isFinite(route.seconds) &&
        (!Number.isFinite(best.route.seconds) ||
          route.seconds < best.route.seconds))
    ) {
      best = { plan: candidate, route, directSeconds };
    }
  }
  return best;
};

/** Unlock research required for the new unit types in the simulator plan. */
const getSimulatorResearchIds = (
  state: CivilizationState,
  plan: SimulatorResult,
): string[] => {
  const battle = getRequiredBattle(state);
  if (!battle) return [];
  // The solver's explicit research list is deliberately narrower than the
  // historical research it applies while scoring stats: it contains the unlock
  // prerequisites for genuinely new unit types, which are the research purchases
  // the strategy should make.
  return plan.research.ids.filter(
    (researchId) => !state.isResearchBought(researchId),
  );
};

/** Research that unlocks a unit the simulator plan actually recommends. */
const getSimulatorResearchAction = (
  state: CivilizationState,
  plan: SimulatorResult | null,
): SimulationAction | null => {
  if (!plan) return null;
  const researchIds = getSimulatorResearchIds(state, plan);
  for (const researchId of researchIds) {
    if (state.canBuyResearch(researchId)) {
      return { type: "buyResearch", researchId };
    }
  }
  return null;
};

/**
 * Whether a cost resource can be obtained at all right now: either it is
 * directly gatherable, or something already produces it. A purchase blocked on
 * a resource with neither property is blocked on infrastructure, not on
 * gathering, so chasing it would starve the economy that unblocks it.
 */
const isCostResourceReachable = (
  state: CivilizationState,
  resource: string,
): boolean =>
  isResourceGatherable(state, resource as ResourceKey) ||
  (producerResourceKeys.includes(resource as ProductionResourceKey) &&
    state
      .computeResourceRate(resource as ProductionResourceKey)
      .gt(ExpNumber.ZERO));

/** An affordable advisor purchase (research unlock or recruit) for the current plan. */
export const getRecommendedBattlePurchase = (
  state: CivilizationState,
  plan: SimulatorResult | null,
): SimulationAction | null => {
  if (!plan) return null;
  return (
    getSimulatorResearchAction(state, plan) ??
    getSimulatorUnitActions(state, plan)[0] ??
    null
  );
};

/**
 * The ROI evaluator's view of the battle simulator: the recruits a battle still
 * needs, what they cost, and the research that unlocks them. Injected rather than
 * imported so `roi.ts` stays independent of the strategy layer.
 */
const planBattleForRoi = (
  state: CivilizationState,
  battleId: string,
  planOverride?: SimulatorResult | null,
): BattleRoiPlan | null => {
  if (state.getNextBattle()?.key !== battleId) return null;
  const sourcePlan =
    planOverride === undefined ? getSimulatorBattlePlan(state) : planOverride;
  if (!sourcePlan) return null;
  const plan = getRemainingSimulatorPlan(state, sourcePlan);
  const costTotals = new Map<ResourceKey, ExpNumber>();
  for (const [unitId, count] of plan.composition) {
    for (const { resource, base } of state.getUnitCost(unitId, count)) {
      costTotals.set(
        resource,
        (costTotals.get(resource) ?? ExpNumber.ZERO).add(base),
      );
    }
  }
  return {
    composition: plan.composition,
    costs: [...costTotals].map(([resource, base]) => ({ resource, base })),
    research: plan.research.ids,
  };
};

/**
 * A resource needed by the next recommended purchase, when gatherable. Returns
 * null when the purchase is blocked on a resource the settlement cannot produce
 * yet, so the caller falls through to the economy priorities that unblock it.
 */
const getSimulatorGatherAction = (
  state: CivilizationState,
  plan: SimulatorResult | null,
): SimulationAction | null => {
  if (!plan) return null;
  const unit = getFirstSimulatorUnit(state, plan);
  if (unit) {
    // Always price the *next single unit* — pricing the whole remaining
    // batch inflates food's raw deficit above military's, crowding out the
    // real bottleneck. One-at-a-time pricing keeps the sort honest.
    const costs = state.getUnitCost(unit.unitId, 1);
    if (
      costs.every(({ resource }) => isCostResourceReachable(state, resource))
    ) {
      const missing = costs
        .filter(({ resource }) =>
          isResourceGatherable(state, resource as ResourceKey),
        )
        .filter(({ resource, base }) => state.resources[resource].lt(base))
        .sort((left, right) => {
          const leftDeficit = left.base.sub(state.resources[left.resource]);
          const rightDeficit = right.base.sub(state.resources[right.resource]);
          if (leftDeficit.gt(rightDeficit)) return -1;
          if (rightDeficit.gt(leftDeficit)) return 1;
          return left.resource.localeCompare(right.resource);
        });
      const resource = missing[0]?.resource;
      if (
        resource &&
        producerResourceKeys.includes(resource as ProductionResourceKey)
      ) {
        return { type: "gather", resource };
      }
    }
  }
  const researchIds = getSimulatorResearchIds(state, plan);
  const researchId = researchIds.find((id) => state.isResearchUnlocked(id));
  if (researchId) {
    const cost = state.getResearchNextCost()[0];
    if (
      cost &&
      isResourceGatherable(state, cost.resource as ResourceKey) &&
      state.resources[cost.resource].lt(cost.base)
    ) {
      return { type: "gather", resource: cost.resource };
    }
  }
  return null;
};

/**
 * One legal next purchase considered by the cheapest strategy.
 *
 * `costs` is always the price of a *single* copy, because the candidate ranking
 * compares one-of-each: choosing the cheapest purchase and then buying the max
 * affordable of it is two separate decisions, and collapsing them would rank a
 * cheap building that scales well against an expensive one that does not.
 */
type PurchaseCandidate = {
  readonly action: SimulationAction;
  readonly costs: readonly BuildingCost[];
  readonly order: number;
};

/** The repeatable purchases: the two buyables the engine can bulk-buy. */
type RepeatableAction = Extract<
  SimulationAction,
  { type: "build" } | { type: "buyUnit" }
>;

const isRepeatableAction = (
  action: SimulationAction,
): action is RepeatableAction =>
  action.type === "build" || action.type === "buyUnit";

const purchaseCost = (costs: readonly BuildingCost[]): ExpNumber =>
  costs.reduce((total, { base }) => total.add(base), ExpNumber.ZERO);

const missingPurchaseCosts = (
  state: CivilizationState,
  costs: readonly BuildingCost[],
): BuildingCost[] =>
  costs.filter(({ resource, base }) => state.resources[resource].lt(base));

const canGatherResource = (
  state: CivilizationState,
  resource: string,
): boolean =>
  producerResourceKeys.includes(resource as ProductionResourceKey) &&
  isResourceGatherable(state, resource as ResourceKey);

const canProgressPurchase = (
  state: CivilizationState,
  candidate: PurchaseCandidate,
): boolean => {
  const missing = missingPurchaseCosts(state, candidate.costs);
  return (
    missing.length === 0 ||
    missing.every(({ resource }) => canGatherResource(state, resource))
  );
};

const isPurchaseAffordable = (
  state: CivilizationState,
  candidate: PurchaseCandidate,
): boolean => missingPurchaseCosts(state, candidate.costs).length === 0;

const comparePurchaseCost = (
  left: PurchaseCandidate,
  right: PurchaseCandidate,
): number => {
  const leftCost = purchaseCost(left.costs);
  const rightCost = purchaseCost(right.costs);
  if (leftCost.lt(rightCost)) return -1;
  if (rightCost.lt(leftCost)) return 1;
  return left.order - right.order;
};

const getPurchaseCandidates = (
  state: CivilizationState,
): PurchaseCandidate[] => {
  const candidates: PurchaseCandidate[] = [];
  let order = 0;
  const add = (action: SimulationAction, costs: readonly BuildingCost[]) => {
    candidates.push({ action, costs, order });
    order += 1;
  };

  for (const building of buildingDefinitions) {
    if (
      !state.isBuildingAvailable(building.key) ||
      state.isBuildingAtCapacity(building.key)
    ) {
      continue;
    }
    const currentCount = state.getBuildingCount(building.key);
    const costs = state.freeBuildings
      ? []
      : state.getBuildingCost(building.key, currentCount, 1);
    add({ type: "build", building: building.key, count: 1 }, costs);
  }

  for (const unit of state.getRosterUnits()) {
    const costs = state.freeUnits ? [] : state.getUnitCost(unit.key, 1);
    add({ type: "buyUnit", unitId: unit.key, count: 1 }, costs);
  }

  for (const research of researchDefinitions) {
    if (
      state.isResearchBought(research.key) ||
      !state.isResearchUnlocked(research.key)
    ) {
      continue;
    }
    add(
      { type: "buyResearch", researchId: research.key },
      state.getResearchNextCost(),
    );
  }

  for (const upgrade of upgradeDefinitions) {
    if (
      state.isUpgradeBought(upgrade.key) ||
      !state.isUpgradeUnlocked(upgrade.key)
    ) {
      continue;
    }
    add(
      { type: "buyUpgrade", upgradeId: upgrade.key },
      state.freeUpgrades ? [] : state.getUpgradeCost(upgrade.key),
    );
  }

  return candidates;
};

const getCheapestPurchaseCandidate = (
  state: CivilizationState,
): PurchaseCandidate | null => {
  const candidates = getPurchaseCandidates(state).filter((candidate) =>
    canProgressPurchase(state, candidate),
  );
  const affordable = candidates
    .filter((candidate) => isPurchaseAffordable(state, candidate))
    .sort(comparePurchaseCost);
  if (affordable.length > 0) return affordable[0];
  return candidates.sort(comparePurchaseCost)[0] ?? null;
};

/**
 * The candidate's action with its count raised to the most the settlement can
 * afford right now, for the two repeatable buyables. Research and upgrades are
 * one-shot, so their actions pass through untouched.
 *
 * The MAX probes are capacity-aware, so this cannot overbuild: a building stops
 * at its cap (and `people` additionally at the housing limit) and units stop at
 * what is payable. The result is still re-clamped to at least 1 because the
 * caller has already proven one copy is affordable — this only ever widens a
 * purchase that was going to happen anyway, never introduces a new one.
 */
const withMaxAffordableCount = (
  state: CivilizationState,
  candidate: PurchaseCandidate,
): SimulationAction => {
  const { action } = candidate;
  if (!isRepeatableAction(action)) return action;
  const maxAffordable =
    action.type === "build"
      ? state.getMaxAffordableBuildings(action.building)
      : state.getMaxAffordableUnits(action.unitId);
  return { ...action, count: Math.max(1, maxAffordable) };
};

/**
 * Gather target for a settlement that is not producing anything yet: the
 * resource owed by its cheapest reachable purchase. With no worker assigned every
 * production rate ties at zero, so a lowest-rate heuristic would keep choosing
 * the same arbitrary resource and the economy would never bootstrap. Returns
 * null once any worker is assigned, because rates are meaningful after that.
 */
export const getBootstrapGatherResource = (
  state: CivilizationState,
): string | null => {
  if (state.assignedWorkers !== 0) return null;
  const candidate = getCheapestPurchaseCandidate(state);
  return candidate ? gatherForPurchase(state, candidate) : null;
};

const gatherForPurchase = (
  state: CivilizationState,
  candidate: PurchaseCandidate,
): string | null => {
  const missing = missingPurchaseCosts(state, candidate.costs).filter(
    ({ resource }) => canGatherResource(state, resource),
  );
  if (missing.length === 0) return null;
  return missing.sort((left, right) => {
    const leftDeficit = left.base.sub(state.resources[left.resource]);
    const rightDeficit = right.base.sub(state.resources[right.resource]);
    if (leftDeficit.gt(rightDeficit)) return -1;
    if (rightDeficit.gt(leftDeficit)) return 1;
    return left.resource.localeCompare(right.resource);
  })[0].resource;
};

/**
 * Base strategy class with common utilities.
 */
abstract class BaseStrategy implements SimulationStrategy {
  abstract name: string;
  abstract description: string;
  private adaptiveFundingRoute:
    | { signature: string; updatedAt: number; route: FundingRoute }
    | undefined;
  private perBattleFundingSelection:
    | { signature: string; updatedAt: number; ratios: WorkerRatios }
    | undefined;
  private gatherWorkerFocus:
    | {
        readonly resource: ProductionResourceKey;
        readonly until: number;
        readonly snapshots: SimulationContext["snapshots"];
      }
    | undefined;
  private cachedSimulatorPlan:
    | {
        snapshots: SimulationContext["snapshots"];
        battleId: string;
        plannedAt: number;
        plan: SimulatorResult | null;
      }
    | undefined;

  protected computeSimulatorPlan(
    state: CivilizationState,
  ): SimulatorResult | null {
    return getSimulatorBattlePlan(state);
  }

  protected getCachedSimulatorPlan(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulatorResult | null {
    const battle = getRequiredBattle(state);
    if (!battle) {
      this.cachedSimulatorPlan = undefined;
      return null;
    }

    const cached = this.cachedSimulatorPlan;
    if (
      !cached ||
      cached.snapshots !== context.snapshots ||
      cached.battleId !== battle.key ||
      context.gameTime - cached.plannedAt >= 60
    ) {
      const plan = this.computeSimulatorPlan(state);
      this.cachedSimulatorPlan = {
        snapshots: context.snapshots,
        battleId: battle.key,
        plannedAt: context.gameTime,
        plan,
      };
    }
    const current = this.cachedSimulatorPlan ?? cached;
    return current?.plan ?? null;
  }

  private getPerBattleFundingRatios(
    state: CivilizationState,
  ): WorkerRatios | null {
    const battle = getRequiredBattle(state);
    if (!battle) return null;
    const enabled = BATTLE_PLAN_SWITCH.split(",")
      .map((battleId) => battleId.trim())
      .filter(Boolean);
    if (
      enabled.length === 0 ||
      (enabled[0] !== "true" && !enabled.includes(battle.key))
    ) {
      return null;
    }
    const plan = getSimulatorBattlePlan(state);
    if (!plan || plan.composition.size === 0) return null;
    if (getSimulatorResearchIds(state, plan).length > 0) return null;

    const selection = getLiveBattlePlanFundingSelection(state, plan);
    if (!selection?.route.focus) return null;
    if (!Number.isFinite(selection.route.seconds)) return null;
    if (!Number.isFinite(selection.directSeconds)) return null;
    const routeImprovement = selection.directSeconds - selection.route.seconds;
    if (
      routeImprovement < 30 ||
      selection.route.seconds > selection.directSeconds * 0.85
    ) {
      return null;
    }

    const assignments = selection.route.focus.assignments;
    let assigned = 0;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      assigned += assignments[resource] ?? 0;
    }
    if (assigned <= 0) return null;
    const routeMilitaryShare = (assignments.military ?? 0) / assigned;
    const totalWorkers = state.assignedWorkers + state.availableWorkers;
    const currentMilitaryShare =
      totalWorkers > 0 ? state.workers.military.toNumber() / totalWorkers : 0;
    if (routeMilitaryShare < currentMilitaryShare + 0.05) return null;

    const signature = [
      battle.key,
      [...selection.plan.totalComposition]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([unitId, count]) => `${unitId}:${count}`)
        .join(","),
      Object.entries(assignments)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([resource, count]) => `${resource}:${count}`)
        .join(","),
    ].join("|");
    const gameTime = state.statistics.playTimeMs / 1000;
    if (
      this.perBattleFundingSelection &&
      this.perBattleFundingSelection.signature === signature &&
      gameTime - this.perBattleFundingSelection.updatedAt < 120
    ) {
      return this.perBattleFundingSelection.ratios;
    }

    const ratios: WorkerRatios = {
      food: 0,
      wood: 0,
      stone: 0,
      gold: 0,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
    let total = 0;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      const share = assignments[resource] ?? 0;
      ratios[resource] = share;
      total += share;
    }
    if (total <= 0) return null;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      ratios[resource] /= total;
    }
    this.perBattleFundingSelection = {
      signature,
      updatedAt: gameTime,
      ratios,
    };
    return ratios;
  }

  protected getWorkerRatios(_state?: CivilizationState): WorkerRatios {
    return {
      food: 0.4,
      wood: 0.3,
      stone: 0.2,
      gold: 0.1,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
  }

  /**
   * How much this strategy leans on the market's trade routes, or `null` for none.
   *
   * Trade is opt-in per strategy rather than a step in the shared ladder, because
   * it is the one economy lever with no default: an unused trade power reserve is
   * inert, and a strategy that never opens a route must behave exactly as it did
   * before routes existed.
   */
  protected getTradeProfile(): TradeProfile | null {
    return null;
  }

  /**
   * The market route the settlement should be running, when this strategy trades.
   * Null for every strategy that does not, which is what keeps the ladder below
   * free of a trade branch.
   */
  protected getTradeAction(state: CivilizationState): SimulationAction | null {
    const profile = this.getTradeProfile();
    return profile ? getTradeRouteAction(state, profile) : null;
  }

  protected getWorkerRebalanceThreshold(): number {
    return 4;
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 8 },
      { building: "farm", weight: 7 },
      { building: "lumberYard", weight: 6 },
      { building: "quarry", weight: 5 },
      { building: "goldMine", weight: 4 },
      { building: "market", weight: 3 },
      { building: "townHall", weight: 2 },
    ];
  }

  /**
   * Whether this strategy is willing to take the next campaign battle at all.
   *
   * The default is the normal case: yes, take it. A strategy that wants to stay
   * out of the campaign (or hold its army back for a later push) overrides this
   * to return `false`.
   *
   * There is deliberately **no winnability check here**. "Aggressive, but never
   * blind" is already enforced one line below, by `getRequiredBattleAction`,
   * which refuses to emit a `launchBattle` unless the battle simulator says the
   * army actually wins. Re-implementing that test as a boolean here made this
   * method an exact restatement of `getRequiredBattleAction(state) !== null`,
   * so the wrapper was an identity function that ran the same un-memoized
   * battle simulation twice per decision — and the runner runs it a third time
   * in `launchBattle`. One authority for "can we win", here.
   */
  protected shouldLaunchBattle(state: CivilizationState): boolean {
    const target = getAgeRouteTargetPopulation(state);
    return target <= 0 || state.population.gte(ExpNumber.fromNumber(target));
  }

  protected getAgeTransitionAction(
    state: CivilizationState,
  ): SimulationAction | null {
    return getRequiredAgeAction(state);
  }

  /**
   * The battle to launch this turn, or null. The single entry point every
   * `decideAction` uses for combat, so `shouldLaunchBattle` is genuinely wired
   * in rather than a dead override — and because the win check lives in
   * `getRequiredBattleAction`, overriding this can only ever make a strategy
   * fight *less*, never launch a battle it would lose.
   */
  protected getBattleLaunchAction(
    state: CivilizationState,
  ): SimulationAction | null {
    if (!this.shouldLaunchBattle(state)) return null;
    return getRequiredBattleAction(state);
  }

  protected getResearchAction(
    state: CivilizationState,
  ): SimulationAction | null {
    return getRequiredResearchAction(state);
  }

  /**
   * Advisory battle plan from the shared simulator, as the purchases it calls
   * for. A null plan means the simulator has no reachable candidate; an empty
   * plan is deliberately treated as advisory only, so the real battle check
   * above still decides launches.
   *
   * Every unit type the plan recommends is returned, not just the first. The
   * runner applies one action per tick, so a mixed plan needs one action per
   * type to actually be bought; see `getSimulatorUnitActions`.
   *
   * Only purchases are returned here. Gathering toward the plan is handled by
   * `getSimulatorGatherAction` after the economy priorities, because a plan
   * blocked on a resource the settlement cannot produce yet must not starve the
   * buildings and workers that unblock it.
   */
  protected getSimulatorActions(state: CivilizationState): SimulationAction[] {
    const plan = getSimulatorBattlePlan(state);
    const research = getSimulatorResearchAction(state, plan);
    if (research) return [research];
    return getSimulatorUnitActions(state, plan);
  }

  /**
   * Gathering that targets the advisor's next purchase. Deliberately demoted
   * below worker assignment and building purchases: it is a hint about *what* to
   * save for, never a reason to stop growing the economy.
   */
  protected getSimulatorGather(
    state: CivilizationState,
  ): SimulationAction | null {
    return getSimulatorGatherAction(state, getSimulatorBattlePlan(state));
  }

  protected getGatherWorkerFocus(
    context: SimulationContext,
  ): ProductionResourceKey | undefined {
    const focus = this.gatherWorkerFocus;
    if (
      !focus ||
      focus.snapshots !== context.snapshots ||
      context.gameTime >= focus.until
    ) {
      this.gatherWorkerFocus = undefined;
      return undefined;
    }
    return focus.resource;
  }

  protected focusWorkersForGather(
    state: CivilizationState,
    action: SimulationAction,
    context: SimulationContext,
  ): SimulationAction {
    if (
      action.type !== "gather" ||
      !producerResourceKeys.includes(action.resource as ProductionResourceKey)
    ) {
      return action;
    }

    const resource = action.resource as ProductionResourceKey;
    const currentFocus = this.getGatherWorkerFocus(context);
    const focusResource =
      resource === "food" ? "food" : (currentFocus ?? resource);
    if (!currentFocus || currentFocus === resource || resource === "food") {
      this.gatherWorkerFocus = {
        resource: focusResource,
        until: context.gameTime + 10,
        snapshots: context.snapshots,
      };
    }
    return (
      this.assignWorkersByRatio(
        state,
        this.getWorkerRatios(state),
        this.getGatherWorkerFocus(context),
      ) ?? action
    );
  }

  protected getUnitAction(state: CivilizationState): SimulationAction | null {
    const nextBattle = getRequiredBattle(state);
    const candidates = nextBattle
      ? getBattleUnitCandidates(state)
      : [...state.getRosterUnits()].sort(
          (left, right) => right.tier - left.tier,
        );
    const unit = candidates.find(
      (candidate) => state.getMaxAffordableUnits(candidate.key) > 0,
    );
    if (!unit) return null;
    return {
      type: "buyUnit",
      unitId: unit.key,
      count: Math.min(state.getMaxAffordableUnits(unit.key), 100),
    };
  }

  protected getAdaptiveResearchTarget(state: CivilizationState): string | null {
    if (!this.shouldFundResearch(state)) return null;
    return (
      getDynamicResearchOrder(state).find(
        (researchId) =>
          state.isResearchUnlocked(researchId) &&
          !state.isResearchBought(researchId),
      ) ?? null
    );
  }

  protected shouldFundResearch(state: CivilizationState): boolean {
    return state.defeatedEncounters.includes("age0_1_first_fire");
  }

  protected getAdaptiveWorkerFundingCosts(
    state: CivilizationState,
  ): FundingCost[] | null {
    const preparation = getRequiredBattlePreparationAction(state);
    if (preparation?.type === "gather") {
      return getRequiredBattlePreparationCosts(state).map(
        ({ resource, base }) => ({ resource, base }),
      );
    }

    const plan = getSimulatorBattlePlan(state);
    const canFundResearch = this.shouldFundResearch(state);
    const planResearch = canFundResearch
      ? plan?.research.ids.find(
          (researchId) =>
            state.isResearchUnlocked(researchId) &&
            !state.isResearchBought(researchId),
        )
      : undefined;
    const researchId = planResearch ?? this.getAdaptiveResearchTarget(state);
    if (researchId && !state.canBuyResearch(researchId)) {
      return state.getResearchNextCost().map(({ resource, base }) => ({
        resource,
        base,
      }));
    }

    const growth = getAgeRouteGrowthAction(state);
    if (growth?.type === "gather") {
      const atHousingCeiling = state.population.gte(
        state.maximumPopulation.floor(),
      );
      const building = atHousingCeiling
        ? state.canBuild("house") || !state.canBuild("townHall")
          ? "house"
          : "townHall"
        : growth.resource === "food"
          ? "people"
          : null;
      if (building) {
        return state
          .getBuildingCost(building, state.getBuildingCount(building), 1)
          .map(({ resource, base }) => ({ resource, base }));
      }
    }

    if (plan && plan.composition.size > 0) {
      return plan.totalCost.map(({ resource, base }) => ({
        resource,
        base,
      }));
    }

    for (const { building, targetCount } of this.getBuildingPriority(state)) {
      if (
        targetCount !== undefined &&
        state.getBuildingCount(building) >= targetCount
      ) {
        continue;
      }
      if (
        !state.isBuildingAvailable(building) ||
        state.isBuildingAtCapacity(building) ||
        state.getBuildFailureReason(building) !== "resources"
      ) {
        continue;
      }
      return state
        .getBuildingCost(building, state.getBuildingCount(building), 1)
        .map(({ resource, base }) => ({ resource, base }));
    }
    return null;
  }

  protected getAdaptiveWorkerFundingEnabled(): boolean {
    if (!ADAPTIVE_WORKER_FUNDING_ENABLED) return false;
    return ADAPTIVE_WORKER_FUNDING_STRATEGIES.has(this.name);
  }

  private adaptiveWorkerAction(
    state: CivilizationState,
  ): SimulationAction | null | undefined {
    if (!this.getAdaptiveWorkerFundingEnabled()) return undefined;
    const costs = this.getAdaptiveWorkerFundingCosts(state);
    if (!costs || costs.length === 0) return undefined;

    const fundingProgress = costs.map(({ resource, base }) => {
      const fraction = base.lte(ExpNumber.ZERO)
        ? 1
        : state.resources[resource].div(base).toNumber();
      return [resource, Math.floor(Math.max(0, Math.min(1, fraction)) * 20)];
    });
    const signature = JSON.stringify({
      costs: costs.map(({ resource, base }) => [resource, base.toString()]),
      buildings: state.builtBuildings,
      units: Object.fromEntries(
        Object.entries(state.unitCounts).map(([id, count]) => [
          id,
          count.toString(),
        ]),
      ),
      research: state.boughtResearch,
      battles: state.defeatedEncounters,
      ages: state.enteredAges,
      workforce: state.assignedWorkers + state.availableWorkers,
      workers: Object.fromEntries(
        (producerResourceKeys as ProductionResourceKey[]).map((resource) => [
          resource,
          state.workers[resource].toString(),
        ]),
      ),
      fundingProgress,
    });
    if (
      !this.adaptiveFundingRoute ||
      this.adaptiveFundingRoute.signature !== signature ||
      state.statistics.playTimeMs / 1000 -
        this.adaptiveFundingRoute.updatedAt >=
        30
    ) {
      const gameTime = state.statistics.playTimeMs / 1000;
      this.adaptiveFundingRoute = {
        signature,
        updatedAt: gameTime,
        route: getFastestFundingRoute(state, costs),
      };
    }

    const route = this.adaptiveFundingRoute.route;
    if (!route.building) return undefined;
    if (route.building && state.canBuild(route.building)) {
      return { type: "build", building: route.building, count: 1 };
    }
    if (route.focus) {
      const assignment = getWorkerAssignmentAction(state, route.focus);
      if (assignment) return assignment;
    }
    const resource = largestDeficitResource(state, route.costs);
    return resource ? { type: "gather", resource } : null;
  }

  /**
   * Rebalance workers toward the strategy ratio. Surplus workers are removed
   * first; the next action can then assign those workers to a deficit resource.
   */
  protected assignWorkersByRatio(
    state: CivilizationState,
    ratios: WorkerRatios,
    priorityResource?: ProductionResourceKey,
  ): SimulationAction | null {
    const adaptiveAction = this.adaptiveWorkerAction(state);
    if (adaptiveAction !== undefined) return adaptiveAction;

    const perBattleRatios = this.getPerBattleFundingRatios(state);
    const focusedRatios = perBattleRatios
      ? { ...perBattleRatios }
      : { ...ratios };
    let total = Object.values(focusedRatios).reduce((sum, r) => sum + r, 0);

    if (priorityResource && total > 0) {
      const focusShare = 0.5;
      const foodShare = priorityResource === "food" ? 0 : 0.25;
      const otherWeight =
        total -
        ratios[priorityResource] -
        (priorityResource === "food" ? 0 : ratios.food);
      if (ratios[priorityResource] / total < focusShare && otherWeight > 0) {
        for (const resource of producerResourceKeys as ProductionResourceKey[]) {
          if (resource === priorityResource) {
            focusedRatios[resource] = focusShare;
          } else if (resource === "food" && priorityResource !== "food") {
            focusedRatios[resource] = foodShare;
          } else {
            focusedRatios[resource] =
              (ratios[resource] / otherWeight) * (1 - focusShare - foodShare);
          }
        }
        total = 1;
      }
    }

    const available = state.availableWorkers; // always integer from engine
    const assigned = state.assignedWorkers; // always integer from engine

    if (total === 0) return null;

    const totalWorkers = assigned + available;
    const rebalanceThreshold = priorityResource
      ? 1
      : this.getWorkerRebalanceThreshold();
    // Calculate target assignments for all production resources (integer floors)
    const targets: Record<ProductionResourceKey, number> = {
      food: Math.floor((focusedRatios.food / total) * totalWorkers),
      wood: Math.floor((focusedRatios.wood / total) * totalWorkers),
      stone: Math.floor((focusedRatios.stone / total) * totalWorkers),
      gold: Math.floor((focusedRatios.gold / total) * totalWorkers),
      military: Math.floor((focusedRatios.military / total) * totalWorkers),
      science: Math.floor((focusedRatios.science / total) * totalWorkers),
      metalwork: Math.floor((focusedRatios.metalwork / total) * totalWorkers),
      trade: Math.floor((focusedRatios.trade / total) * totalWorkers),
    };

    // Distribute remainder to food
    const targetAssigned = Object.values(targets).reduce(
      (sum, t) => sum + t,
      0,
    );
    targets.food += totalWorkers - targetAssigned;

    if (priorityResource && available > 0) {
      if (!isResourceGatherable(state, priorityResource as ResourceKey)) {
        // Priority resource is not available, skip it
        priorityResource = undefined;
      } else {
        const current = Math.round(
          state.workers[priorityResource]?.toNumber() || 0,
        );
        const target = targets[priorityResource] || 0;
        const diff = target - current;
        if (diff >= rebalanceThreshold) {
          return {
            type: "assignWorker",
            resource: priorityResource,
            count: diff,
          };
        }
        if (diff <= -rebalanceThreshold) {
          return {
            type: "unassignWorker",
            resource: priorityResource,
            count: Math.abs(diff),
          };
        }
      }
    }

    let surplusResource: ProductionResourceKey | null = null;
    let surplus = 0;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      const current = Math.round(state.workers[resource]?.toNumber() || 0);
      const excess = current - (targets[resource] || 0);
      if (excess >= rebalanceThreshold && excess > surplus) {
        surplus = excess;
        surplusResource = resource;
      }
    }
    if (surplusResource) {
      return {
        type: "unassignWorker",
        resource: surplusResource,
        count: surplus,
      };
    }

    // Find the resource with the largest remaining deficit.
    let bestResource: ProductionResourceKey = "food";
    let bestDiff = 0;

    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      if (!isResourceGatherable(state, resource as ResourceKey)) continue;
      const current = Math.round(state.workers[resource]?.toNumber() || 0);
      const target = targets[resource] || 0;
      const diff = target - current;

      if (diff >= rebalanceThreshold && diff > bestDiff) {
        bestDiff = diff;
        bestResource = resource;
      }
    }

    if (available <= 0 || bestDiff < rebalanceThreshold) {
      return null;
    }

    // bestDiff is already an integer (integer target minus integer current)
    return { type: "assignWorker", resource: bestResource, count: bestDiff };
  }

  /**
   * Find the best building to build based on priority and affordability.
   */
  protected findBestBuilding(
    state: CivilizationState,
    priority: BuildingPriority,
  ): BuildingKey | null {
    for (const { building, targetCount } of priority) {
      // Check if at target count (if specified)
      if (targetCount && (state.builtBuildings[building] || 0) >= targetCount) {
        continue;
      }

      // Check if at capacity (hard limit)
      if (state.isBuildingAtCapacity(building)) {
        continue;
      }

      // Check if can build
      if (state.canBuild(building)) {
        return building;
      }
    }
    return null;
  }

  /**
   * Find the first priority building that is blocked only by resources,
   * and return the resource to gather for it.
   */
  protected findPriorityBuildingToGatherFor(
    state: CivilizationState,
    priority: BuildingPriority,
  ): string | null {
    for (const { building, targetCount } of priority) {
      // Check if at target count (if specified)
      if (targetCount && (state.builtBuildings[building] || 0) >= targetCount) {
        continue;
      }

      // Check if at capacity (hard limit)
      if (state.isBuildingAtCapacity(building)) {
        continue;
      }

      if (state.getBuildFailureReason(building) === "resources") {
        const costs = state.getBuildingCost(
          building,
          state.getBuildingCount(building),
          1,
        );
        const missing = missingPurchaseCosts(state, costs).filter(
          ({ resource }) => canGatherResource(state, resource),
        );
        if (missing.length > 0) {
          // Sort missing by deficit descending
          return missing.sort((left, right) => {
            const leftDeficit = left.base.sub(state.resources[left.resource]);
            const rightDeficit = right.base.sub(
              state.resources[right.resource],
            );
            if (leftDeficit.gt(rightDeficit)) return -1;
            if (rightDeficit.gt(leftDeficit)) return 1;
            return left.resource.localeCompare(right.resource);
          })[0].resource;
        }
      }
    }
    return null;
  }

  /**
   * Default decision logic that can be overridden.
   */
  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const requiredAgeAction = this.getAgeTransitionAction(state);
    if (requiredAgeAction) return requiredAgeAction;

    const requiredBattleAction = this.getBattleLaunchAction(state);
    if (requiredBattleAction) return requiredBattleAction;

    const requiredPreparationAction = getRequiredBattlePreparationAction(state);
    if (requiredPreparationAction) {
      return this.focusWorkersForGather(
        state,
        requiredPreparationAction,
        context,
      );
    }

    const researchAction = this.getResearchAction(state);
    if (researchAction) return researchAction;

    // The battle simulator is advisory: it guides the next purchase, but the
    // real `simulateEncounter` check above is the only launch gate. Only its
    // purchases run this early; its gather hint is demoted to priority 7.
    const simulatorActions = this.getSimulatorActions(state);
    if (simulatorActions.length > 0) return simulatorActions[0];

    // Priority 1.5: point the market's trade route at the settlement's largest
    // imbalance. Configuring a route spends no resources and builds nothing, so it
    // never competes with growth. It sits here rather than lower because the
    // ladder's last resort is `gather`, and a gather consumes the whole simulated
    // second — a route waiting below it would almost never get a turn at all.
    const tradeAction = this.getTradeAction(state);
    if (tradeAction) return tradeAction;

    const routeAction = getAgeRouteGrowthAction(state);
    if (routeAction) {
      return this.focusWorkersForGather(state, routeAction, context);
    }

    // Priority 2: Grow the army before attempting the next battle.
    const unitAction = this.getUnitAction(state);
    if (unitAction) return unitAction;

    // Priority 3: Buy affordable unlocked upgrades
    const upgradeAction = this.getBestUpgrade(state);
    if (upgradeAction) return upgradeAction;

    // Priority 5: Assign workers
    const workerAction = this.assignWorkersByRatio(
      state,
      this.getWorkerRatios(state),
      this.getGatherWorkerFocus(context),
    );
    if (workerAction) return workerAction;

    // Priority 6: Build buildings (try to build multiple if affordable)
    const building = this.findBestBuilding(
      state,
      this.getBuildingPriority(state),
    );
    if (building) {
      // Check how many we can afford
      const maxAffordable = state.getMaxAffordableBuildings(building);
      if (maxAffordable > 0) {
        const count = maxAffordable;
        return { type: "build", building, count };
      }
    }

    // Priority 7: Buy the cheapest legal purchase when nothing above is
    // affordable. Without this the ladder can stall on a hand-ordered priority
    // list: the priority building stays unaffordable while cheap buildings and
    // units — which is what actually grows the settlement — go unpurchased.
    // This is the same fallback the `cheapest` strategy always takes, so every
    // strategy inherits at least its progress, then adds its own priorities.
    const cheapest = getCheapestPurchaseCandidate(state);
    if (cheapest && isPurchaseAffordable(state, cheapest)) {
      return cheapest.action;
    }

    // Priority 8: Food safety. A citizen eats 1 food/second and the next citizen
    // costs more than the first (the cost curve is per-copy), so a settlement
    // with one citizen can sit at a small non-zero food balance it can never
    // spend — one worker cannot out-produce the citizen's own drain. Waiting for
    // food to hit exactly zero is too late: the buffer never gets there. This is
    // the general form of the age route's own food step, kept as a backstop for
    // once the route stops watching population.
    const citizenCost = state
      .getBuildingCost("people", state.getBuildingCount("people"), 1)
      .find(({ resource }) => resource === "food");
    if (
      state.isBuildingAvailable("people") &&
      citizenCost &&
      state.resources.food.lt(citizenCost.base)
    ) {
      return this.focusWorkersForGather(
        state,
        { type: "gather", resource: "food" },
        context,
      );
    }
    // Priority 8.5: Gather for the highest-priority unaffordable building.
    // If we want a building but can't afford it, actively gather its missing resources.
    const priorityGather = this.findPriorityBuildingToGatherFor(
      state,
      this.getBuildingPriority(state),
    );
    if (priorityGather) {
      return this.focusWorkersForGather(
        state,
        { type: "gather", resource: priorityGather },
        context,
      );
    }

    // Priority 9: Gather toward the advisor's next purchase, if it is reachable.
    // This sits below workers and buildings on purpose: gathering for a plan
    // blocked on infrastructure must never prevent building that infrastructure.
    const simulatorGather = this.getSimulatorGather(state);
    if (simulatorGather) {
      return this.focusWorkersForGather(state, simulatorGather, context);
    }

    // Priority 10: Gather resources
    const resourceToGather = this.getResourceToGather(state);
    if (resourceToGather) {
      return this.focusWorkersForGather(
        state,
        { type: "gather", resource: resourceToGather },
        context,
      );
    }

    // Nothing to do - wait
    return null;
  }

  /**
   * Find the cheapest affordable unlocked upgrade.
   */
  protected getBestUpgrade(state: CivilizationState): SimulationAction | null {
    // upgradeDefinitions is not directly accessible here — we use state methods
    // Try to buy the cheapest affordable upgrade by scanning known upgrade ids
    // We rely on state.getUpgradeFailureReason being null for buyable ones
    const candidates = state.getAffordableUpgrades?.() ?? [];
    if (candidates.length > 0) {
      return { type: "buyUpgrade", upgradeId: candidates[0] };
    }
    return null;
  }

  protected getResourceToGather(state: CivilizationState): string | null {
    const requiredBattleResource = getRequiredBattleResourceToGather(state);
    if (requiredBattleResource) return requiredBattleResource;

    const bootstrapResource = getBootstrapGatherResource(state);
    if (bootstrapResource) return bootstrapResource;

    // Only consider resources that are currently unlocked
    const available = (producerResourceKeys as ProductionResourceKey[]).filter(
      (key) => isResourceGatherable(state, key as ResourceKey),
    );

    if (available.length === 0) return "food";

    // Gather the unlocked resource with lowest production rate
    let lowestResource = available[0];
    let lowestRate = state.computeResourceRate(lowestResource);

    for (const resource of available) {
      const rate = state.computeResourceRate(resource);
      if (rate.lt(lowestRate)) {
        lowestRate = rate;
        lowestResource = resource;
      }
    }

    return lowestResource;
  }

  onMilestone?(_event: MilestoneEvent, _state: CivilizationState): void {
    // Override in subclasses for milestone-specific behavior
  }
}

/**
 * Cheapest-purchase strategy: buy the lowest-cost legal purchase every time.
 *
 * Costs are compared as the sum of the purchase's current resource amounts. The
 * game has no exchange rate between resources, so this is deliberately a
 * magnitude comparison, with definition order as a deterministic tie-breaker.
 * Research keeps the engine's global next-purchase price; units and buildings use
 * the same state-aware cost evaluators the live game uses. If nothing is
 * affordable, the strategy gathers the resource that is blocking the cheapest
 * progress-able purchase instead of buying a more expensive item.
 */
export class CheapestStrategy extends BaseStrategy {
  name = "cheapest";
  description = "Always buy the cheapest legal purchase";

  protected shouldLaunchBattle(_state: CivilizationState): boolean {
    return true;
  }

  protected getWorkerRatios(_state?: CivilizationState): WorkerRatios {
    return {
      food: 0.504,
      wood: 0.126,
      stone: 0.27,
      gold: 0.1,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
  }

  /**
   * `cheapest` deliberately ships NO age-1 override.
   *
   * The seed-save search loved a gold-heavy split for it (21995 s -> 15686 s on
   * the age-1 entry save), but that winner LOST end-to-end: 21944 s -> 24506 s
   * from a fresh start, i.e. 11.7 % SLOWER. Both runs reached age2 well inside
   * their horizons, so this is a real regression and not a truncated baseline.
   *
   * The lesson is about the method, not the strategy: a seed save freezes the
   * opening's leftover buildings, resources and research, so a split can be
   * optimal *given that frozen state* while being pessimal when the age-0 phase
   * is played for real and arrives with different leftovers. Cheapest is the
   * strategy most sensitive to this because it spends the opening on food for
   * citizens, so its age-1 entry state differs most from the seed's.
   *
   * The other seven strategies were all re-verified from a fresh start before
   * their overrides shipped; `cheapest` is the one that failed, so it keeps the
   * shipped split and waits for a re-search that measures the full run.
   */

  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const requiredAgeAction = getRequiredAgeAction(state);
    if (requiredAgeAction) return requiredAgeAction;

    const requiredBattleAction = this.getBattleLaunchAction(state);
    if (requiredBattleAction) return requiredBattleAction;

    const requiredPreparationAction = getRequiredBattlePreparationAction(state);
    if (requiredPreparationAction) {
      return this.focusWorkersForGather(
        state,
        requiredPreparationAction,
        context,
      );
    }

    const requiredResearchAction = this.getResearchAction(state);
    if (requiredResearchAction) return requiredResearchAction;

    const plan = this.getCachedSimulatorPlan(state, context);
    const remainingPlan = plan ? getRemainingSimulatorPlan(state, plan) : null;
    if (plan) {
      const researchAction = getSimulatorResearchAction(state, plan);
      if (researchAction) return researchAction;

      const unitActions = getSimulatorUnitActions(state, remainingPlan!);
      if (unitActions.length > 0) return unitActions[0];
    }

    const candidate = getCheapestPurchaseCandidate(state);
    if (candidate && isPurchaseAffordable(state, candidate)) {
      return withMaxAffordableCount(state, candidate);
    }

    const workerAction = this.assignWorkersByRatio(
      state,
      this.getWorkerRatios(state),
      this.getGatherWorkerFocus(context),
    );
    if (workerAction) return workerAction;

    if (remainingPlan) {
      const simulatorGather = getSimulatorGatherAction(state, remainingPlan);
      if (simulatorGather) {
        return this.focusWorkersForGather(state, simulatorGather, context);
      }
    }

    if (candidate) {
      const resource = gatherForPurchase(state, candidate);
      if (resource) {
        return this.focusWorkersForGather(
          state,
          { type: "gather", resource: resource as ProductionResourceKey },
          context,
        );
      }
    }

    const resourceToGather = this.getResourceToGather(state);
    return resourceToGather
      ? this.focusWorkersForGather(
          state,
          {
            type: "gather",
            resource: resourceToGather as ProductionResourceKey,
          },
          context,
        )
      : null;
  }
}

/**
 * Balanced strategy: equal focus on production and military.
 */
export class BalancedStrategy extends BaseStrategy {
  name = "balanced";
  description = "Balanced approach to production and military development";

  // Cache simulator plan to avoid expensive repeated calls
  private balancedSimulatorPlan: SimulatorResult | null = null;
  private balancedPlanBattleKey: string | null = null;
  private balancedPlanResearchCount = 0;
  private balancedPlanBattleCount = 0;
  private liveFundingSelection:
    | {
        readonly signature: string;
        readonly updatedAt: number;
        readonly ratios: WorkerRatios;
      }
    | undefined;

  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Battle plan-based worker allocation when a pending battle needs military production
    if (BATTLE_PLAN_SWITCH === "true") {
      const plan = this.getBalancedSimulatorPlan(state!);
      if (plan && plan.composition.size > 0) {
        const researchNeeded = getSimulatorResearchIds(state!, plan);
        const hasSignificantPlan = plan.military.gt(ExpNumber.fromNumber(1e4));
        if (researchNeeded.length === 0 && hasSignificantPlan) {
          const ratios = this.getLiveFundingBattleRatios(state!, plan);
          if (ratios) return ratios;
        }
      }
    }
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (18290 s -> 13319 s, -27.2 %). The big move
    // is science: the opening's 0.2 share costs age 1 ~5000 s, because the
    // university already makes science passively and the age-1 gate is bought
    // with gold instead.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.223,
        wood: 0.278,
        stone: 0.145,
        gold: 0.354,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    return {
      food: 0.248,
      wood: 0.31,
      stone: 0.162,
      gold: 0.08,
      military: 0,
      science: 0.2,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "farm", weight: 8 },
      { building: "lumberYard", weight: 7 },
      { building: "quarry", weight: 6 },
      { building: "goldMine", weight: 5 },
      { building: "barracks", weight: 4, targetCount: 3 },
      { building: "university", weight: 3, targetCount: 3 },
      { building: "smithy", weight: 3, targetCount: 2 },
      { building: "market", weight: 2 },
      { building: "townHall", weight: 1 },
    ];
  }

  private getBalancedSimulatorPlan(
    state: CivilizationState,
  ): SimulatorResult | null {
    // Invalidate cache when research or battles change
    const currentBattle = getRequiredBattle(state);
    const currentBattleKey = currentBattle?.key ?? null;
    const currentResearchCount = state.boughtResearch.length;
    const currentBattleCount = state.defeatedEncounters.length;

    if (
      this.balancedSimulatorPlan === null ||
      this.balancedPlanBattleKey !== currentBattleKey ||
      this.balancedPlanResearchCount !== currentResearchCount ||
      this.balancedPlanBattleCount !== currentBattleCount ||
      (this.balancedPlanBattleKey !== null &&
        state.defeatedEncounters.includes(this.balancedPlanBattleKey))
    ) {
      // Recompute plan
      if (!currentBattle) {
        this.balancedSimulatorPlan = null;
        this.balancedPlanBattleKey = null;
        return null;
      }
      const candidates = simulatorCandidates(currentBattle.age);
      this.balancedSimulatorPlan = getSimulatorBattlePlan(state, candidates);
      this.balancedPlanBattleKey = currentBattleKey;
      this.balancedPlanResearchCount = currentResearchCount;
      this.balancedPlanBattleCount = currentBattleCount;
    }
    return this.balancedSimulatorPlan;
  }

  private getLiveFundingBattleRatios(
    state: CivilizationState,
    plan: SimulatorResult,
  ): WorkerRatios | null {
    const battle = getRequiredBattle(state);
    // Early battles remain conservative unless a live route is materially faster.
    if (!battle || battle.age === 0) return null;

    const selection = getLiveBattlePlanFundingSelection(state, plan);
    if (!selection?.route.focus) return null;
    if (!Number.isFinite(selection.route.seconds)) return null;
    // Do not spend worker movements on a short, uncertain early-army ETA.
    if (selection.route.seconds < 60) return null;

    const assignments = selection.route.focus.assignments;
    const signature = [
      battle.key,
      selection.plan.totalComposition
        ? [...selection.plan.totalComposition]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([unitId, count]) => `${unitId}:${count}`)
            .join(",")
        : "",
      Object.entries(assignments)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([resource, count]) => `${resource}:${count}`)
        .join(","),
    ].join("|");
    const gameTime = state.statistics.playTimeMs / 1000;
    if (
      this.liveFundingSelection &&
      this.liveFundingSelection.signature === signature &&
      gameTime - this.liveFundingSelection.updatedAt < 120
    ) {
      return this.liveFundingSelection.ratios;
    }

    const ratios: WorkerRatios = {
      food: 0,
      wood: 0,
      stone: 0,
      gold: 0,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
    let total = 0;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      const share = assignments[resource] ?? 0;
      ratios[resource] = share;
      total += share;
    }
    if (total <= 0) return null;
    for (const resource of producerResourceKeys as ProductionResourceKey[]) {
      ratios[resource] /= total;
    }

    this.liveFundingSelection = {
      signature,
      updatedAt: gameTime,
      ratios,
    };
    return ratios;
  }
}

class PlayerOpeningStrategy extends BalancedStrategy {
  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const action = super.decideAction(state, context);
    if (
      action?.type !== "buyResearch" ||
      state.defeatedEncounters.includes("age0_1_first_fire")
    ) {
      return action;
    }
    const resource =
      getRequiredBattleResourceToGather(state) ??
      this.getResourceToGather(state);
    return resource &&
      producerResourceKeys.includes(resource as ProductionResourceKey)
      ? this.focusWorkersForGather(state, { type: "gather", resource }, context)
      : null;
  }

  protected getResearchAction(
    state: CivilizationState,
  ): SimulationAction | null {
    return state.defeatedEncounters.includes("age0_1_first_fire")
      ? super.getResearchAction(state)
      : null;
  }

  protected getSimulatorActions(state: CivilizationState): SimulationAction[] {
    return state.defeatedEncounters.includes("age0_1_first_fire")
      ? super.getSimulatorActions(state)
      : getSimulatorUnitActions(state, getSimulatorBattlePlan(state));
  }

  protected getSimulatorGather(
    state: CivilizationState,
  ): SimulationAction | null {
    return state.defeatedEncounters.includes("age0_1_first_fire")
      ? super.getSimulatorGather(state)
      : null;
  }
}

class PlayerOpeningWoodStrategy extends PlayerOpeningStrategy {
  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    if (state?.getCurrentAge()?.key === "age1") {
      return super.getWorkerRatios(state);
    }
    return {
      food: 0.3,
      wood: 0.4,
      stone: 0.2,
      gold: 0.1,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "lumberYard", weight: 8 },
      { building: "quarry", weight: 7 },
      { building: "farm", weight: 6 },
      { building: "goldMine", weight: 5 },
      { building: "barracks", weight: 4, targetCount: 3 },
      { building: "university", weight: 3, targetCount: 3 },
      { building: "smithy", weight: 3, targetCount: 2 },
      { building: "townHall", weight: 2 },
    ];
  }
}

/**
 * Production-focused strategy: maximize resource generation.
 */
export class ProductionStrategy extends BaseStrategy {
  name = "production";
  description = "Focus on maximizing resource production, minimal military";

  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (18680 s -> 12545 s, -32.8 %, the largest
    // gain of any strategy). Same story as the others: age 1 is bought with
    // gold, so the opening's 0.2 science share is dead weight here.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.307,
        wood: 0.198,
        stone: 0.142,
        gold: 0.353,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    return {
      food: 0.347,
      wood: 0.223,
      stone: 0.16,
      gold: 0.07,
      military: 0,
      science: 0.2,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "farm", weight: 8 },
      { building: "lumberYard", weight: 8 },
      { building: "quarry", weight: 7 },
      { building: "goldMine", weight: 7 },
      { building: "market", weight: 5 },
      { building: "townHall", weight: 4 },
    ];
  }
}

/**
 * Military-focused strategy: early military investment.
 */
export class MilitaryStrategy extends BaseStrategy {
  name = "military";
  description = "Early military investment, aggressive battle engagement";

  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (14299 s -> 12039 s, -15.8 %). Age 1 is
    // gated by battles and the Iron Age research line, and gold buys both the
    // units and the tech, so gold takes ~46 % here against the opening's 15 %.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.241,
        wood: 0.126,
        stone: 0.172,
        gold: 0.46,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    return {
      food: 0.35,
      wood: 0.25,
      stone: 0.25,
      gold: 0.15,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "farm", weight: 7 },
      { building: "lumberYard", weight: 6 },
      { building: "quarry", weight: 6 },
      { building: "barracks", weight: 8, targetCount: 5 },
      { building: "university", weight: 7, targetCount: 3 },
      { building: "smithy", weight: 7, targetCount: 3 },
      { building: "goldMine", weight: 5 },
      { building: "market", weight: 3 },
      { building: "townHall", weight: 2 },
    ];
  }

  protected getResourceToGather(_state: CivilizationState): string | null {
    // Prioritize gathering resources for military buildings
    return "gold";
  }
}

/**
 * Fast-age strategy: push population growth to age up quickly.
 */
export class FastAgeStrategy extends BaseStrategy {
  name = "fast-age";
  description = "Prioritize population growth to reach new ages quickly";

  protected getWorkerRebalanceThreshold(): number {
    return 10;
  }

  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (17268 s -> 12749 s, -26.2 %). The one
    // winner that keeps a science share: fast-age's whole job is to clear the
    // age's research line, so ~18 % science still pays here while every other
    // strategy dropped it to zero.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.1,
        wood: 0.174,
        stone: 0.211,
        gold: 0.339,
        military: 0,
        science: 0.176,
        metalwork: 0,
        trade: 0,
      };
    }
    return {
      food: 0.263,
      wood: 0.198,
      stone: 0.24,
      gold: 0.099,
      military: 0,
      science: 0.2,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 10 },
      { building: "farm", weight: 9 },
      { building: "townHall", weight: 8 },
      { building: "lumberYard", weight: 5 },
      { building: "quarry", weight: 4 },
      { building: "goldMine", weight: 3 },
      { building: "market", weight: 2 },
    ];
  }
}

/**
 * Economy strategy: maximize gold and trade.
 */
export class EconomyStrategy extends BaseStrategy {
  name = "economy";
  description = "Focus on gold production and trade buildings";

  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (23671 s -> 17892 s, -24.4 %). The biggest
    // surprise of the sweep: economy's opening spends 40 % on science and only
    // 6 % on gold, and in age 1 that is backwards — dropping science to zero
    // and going wood/food heavy is worth a quarter of the window.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.333,
        wood: 0.46,
        stone: 0.107,
        gold: 0.1,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    return {
      food: 0.2,
      wood: 0.276,
      stone: 0.064,
      gold: 0.06,
      military: 0,
      science: 0.4,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "goldMine", weight: 9 },
      { building: "market", weight: 8, targetCount: 5 },
      { building: "farm", weight: 6 },
      { building: "lumberYard", weight: 5 },
      { building: "quarry", weight: 4 },
      { building: "townHall", weight: 3 },
    ];
  }

  protected getResourceToGather(_state: CivilizationState): string | null {
    return "gold";
  }
}

/** Invest in the broad early research path before pushing the next battle. */
export class ResearchStrategy extends BaseStrategy {
  name = "research";
  description = "Prioritize early research and science infrastructure";
  private openingStrategy: SpeedrunStrategy | undefined;

  protected shouldFundResearch(state: CivilizationState): boolean {
    return (
      state.defeatedEncounters.includes("age0_1_first_fire") &&
      !hasCompletedCurrentAgeResearch(state)
    );
  }

  protected getAgeTransitionAction(
    state: CivilizationState,
  ): SimulationAction | null {
    return hasCompletedCurrentAgeResearch(state)
      ? super.getAgeTransitionAction(state)
      : null;
  }

  protected getResearchAction(
    state: CivilizationState,
  ): SimulationAction | null {
    if (hasCompletedCurrentAgeResearch(state)) return null;
    if (!state.defeatedEncounters.includes("age0_1_first_fire")) return null;
    const nextResearch = getDynamicResearchOrder(state, true).find(
      (researchId) => state.isResearchUnlocked(researchId),
    );
    if (!nextResearch || !state.canBuyResearch(nextResearch)) return null;
    return { type: "buyResearch", researchId: nextResearch };
  }

  /**
   * Age-1 split, searched on the `entered age1 -> entered age2` window.
   *
   * The age-aware getter pins this split for age 1 and uses the dynamic
   * research dial in other ages.
   *
   * Measured from the age-1 entry save, 25 000 s cap: 15 740 s -> 12 147 s
   * (-22.8 %), reproduced exactly in an independent process. Gold rises from
   * 0.10 to 0.49, matching every other strategy's optimum on this window.
   */
  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (15740 s -> 12147 s, -22.8 %).
    //
    // Keep the searched age-1 starting split in the same state-aware resolver
    // as the research dial used in other ages.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.18,
        wood: 0.08,
        stone: 0.253,
        gold: 0.487,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    return state
      ? this.getResearchWorkerRatios(state)
      : super.getWorkerRatios(state);
  }

  protected getResearchWorkerRatios(state: CivilizationState): WorkerRatios {
    return hasCompletedCurrentAgeResearch(state)
      ? {
          food: 0.6,
          wood: 0.2,
          stone: 0.1,
          gold: 0.1,
          military: 0,
          science: 0,
          metalwork: 0,
          trade: 0,
        }
      : {
          food: 0.3,
          wood: 0.15,
          stone: 0.15,
          gold: 0.05,
          military: 0.05,
          science: 0.3,
          metalwork: 0,
          trade: 0,
        };
  }

  protected getSimulatorActions(state: CivilizationState): SimulationAction[] {
    if (!hasCompletedCurrentAgeResearch(state)) {
      return super.getSimulatorActions(state);
    }
    return getSimulatorUnitActions(state, getSimulatorBattlePlan(state));
  }

  protected getSimulatorGather(
    state: CivilizationState,
  ): SimulationAction | null {
    return hasCompletedCurrentAgeResearch(state)
      ? null
      : super.getSimulatorGather(state);
  }

  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    if (!state.defeatedEncounters.includes("age0_1_first_fire")) {
      this.openingStrategy ??= new SpeedrunStrategy();
      return this.openingStrategy.decideAction(state, context);
    }

    const requiredAgeAction = this.getAgeTransitionAction(state);
    if (requiredAgeAction) return requiredAgeAction;

    const requiredBattleAction = this.getBattleLaunchAction(state);
    if (requiredBattleAction) return requiredBattleAction;

    const requiredPreparationAction = getRequiredBattlePreparationAction(state);
    if (requiredPreparationAction) {
      return this.focusWorkersForGather(
        state,
        requiredPreparationAction,
        context,
      );
    }

    const researchAction = this.getResearchAction(state);
    if (researchAction) return researchAction;

    if (
      !hasCompletedCurrentAgeResearch(state) &&
      state.defeatedEncounters.includes("age0_1_first_fire") &&
      state.getBuildingCount("university") < 2 &&
      state.canBuild("university")
    ) {
      const affordable = state.getMaxAffordableBuildings("university");
      const remaining = 2 - state.getBuildingCount("university");
      if (affordable > 0) {
        return {
          type: "build",
          building: "university",
          count: Math.min(affordable, remaining),
        };
      }
    }

    return super.decideAction(state, context);
  }
}

/** Uses the faster research order from the historical v4 Age-1 save. */
export class PlayerStrategy extends ResearchStrategy {
  name = "player";
  description = "Follow the fastest save-derived Age-1 research and opening";
  protected playerOpeningStrategy = new PlayerOpeningWoodStrategy();

  protected getOpeningBarracksTarget(): number {
    return 1;
  }

  /**
   * Age-1 split, searched on the `entered age1 -> entered age2` window.
   *
   * Overrides `ResearchStrategy`'s own override: `player` follows a save-derived
   * opening and its wood-driven start means its optimum is *not* research's.
   * Leaving this out would silently hand `player` the `research` numbers.
   *
   * Measured from the age-1 entry save, 25 000 s cap: 11 115 s -> 7 540 s
   * (-32.2 %), reproduced exactly in an independent process. It keeps far more
   * wood than any other strategy (0.197) because its opening is wood-gated,
   * while food drops to 0.088 — the largest food cut measured.
   */
  protected getWorkerRatios(state?: CivilizationState): WorkerRatios {
    // Searched on the `entered age1 -> entered age2` window from this
    // strategy's own shipped split (11115 s -> 7540 s, -32.2 %, the second
    // largest gain). This class overrides the same seam for the same reason as
    // `ResearchStrategy` — see the note there.
    if (state?.getCurrentAge()?.key === "age1") {
      return {
        food: 0.088,
        wood: 0.197,
        stone: 0.25,
        gold: 0.465,
        military: 0,
        science: 0,
        metalwork: 0,
        trade: 0,
      };
    }
    if (state?.getCurrentAge()?.key === "age2") {
      const researchAffordable = state.hasResourcesForResearch();
      const scienceShare = researchAffordable ? 0.05 : 0.2;
      const rest = 1 - scienceShare;
      return {
        food: rest * 0.4,
        wood: rest * 0.25,
        stone: rest * 0.2,
        gold: rest * 0.15,
        military: 0,
        science: scienceShare,
        metalwork: 0,
        trade: 0,
      };
    }
    return super.getWorkerRatios(state);
  }

  protected getResearchAction(
    state: CivilizationState,
  ): SimulationAction | null {
    if (!state.defeatedEncounters.includes("age0_1_first_fire")) return null;
    const nextResearch = this.getPlayerResearchOrder(state).find(
      (researchId) => !state.isResearchBought(researchId),
    );
    if (!nextResearch) return null;
    // Prioritize fixed order research over battle plan research
    // Wait for the research to become unlockable rather than switching to battle plan research
    if (!state.isResearchUnlocked(nextResearch)) return null;
    if (!state.canBuyResearch(nextResearch)) return null;
    return { type: "buyResearch", researchId: nextResearch };
  }

  protected getPlayerResearchOrder(
    state?: CivilizationState,
  ): readonly string[] {
    const currentAge = state?.getCurrentAge();
    const currentAgeIndex = currentAge
      ? ageDefinitions.findIndex(({ key }) => key === currentAge.key)
      : 0;
    return (
      getRecordedPlayerResearchOrder(currentAgeIndex) ??
      (state ? getDynamicResearchOrder(state, true) : [])
    );
  }

  private isResearchPaused(state: CivilizationState): boolean {
    // Research is paused if the first battle hasn't been defeated yet.
    // The battle-plan-based logic in getResearchWorkerRatios handles
    // pausing research during military production when required.
    return !state.defeatedEncounters.includes("age0_1_first_fire");
  }

  protected shouldFundResearch(state: CivilizationState): boolean {
    return (
      state.defeatedEncounters.includes("age0_1_first_fire") &&
      !this.isResearchPaused(state)
    );
  }

  protected getSimulatorPlan(
    _state: CivilizationState,
  ): SimulatorResult | null {
    // Battle plan switch disabled for PlayerStrategy
    // PlayerStrategy uses fixed research order; battle plans are only used
    // by other strategies that can dynamically adjust research
    return null;
  }

  protected override getSimulatorActions(
    state: CivilizationState,
  ): SimulationAction[] {
    // PlayerStrategy uses fixed research order only, not battle plan research
    // The battle plan only controls worker allocation (military vs science mode)
    return getSimulatorUnitActions(state, this.getSimulatorPlan(state));
  }

  protected override getSimulatorGather(
    state: CivilizationState,
  ): SimulationAction | null {
    return this.isResearchPaused(state)
      ? null
      : getSimulatorGatherAction(state, this.getSimulatorPlan(state));
  }

  protected getResearchWorkerRatios(_state: CivilizationState): WorkerRatios {
    // Battle plan switch disabled for PlayerStrategy
    // Use standard research worker ratios

    // Searched over food x science x metalwork x military (this path ignores any
    // static ratio, so `getResearchWorkerRatios` is the only dial that reaches
    // `player`). Two changes from the hand-authored values, both measured:
    //   food 0.15 -> 0.08   -119 s
    //   metalwork 0.174 -> 0, i.e. never staff metalwork
    // The smithy share was the larger of the two. A smithy produces 1 metalwork/s,
    // so a sixth of the workforce sat on a resource the settlement cannot spend
    // fast enough to matter, while food is the binding constraint on the build
    // ladder that reaches the age gate. Dropping metalwork and moving that share
    // into the food tail is worth ~100 s on its own.
    return {
      food: 0.08,
      wood: 0.14,
      stone: 0.105,
      gold: 0.025,
      military: 0.025,
      science: hasCompletedCurrentAgeResearch(_state) ? 0 : 0.5,
      metalwork: 0,
      trade: 0,
    };
  }

  protected focusWorkersForGather(
    state: CivilizationState,
    action: SimulationAction,
    _context: SimulationContext,
  ): SimulationAction {
    return action.type === "gather"
      ? (this.assignWorkersByRatio(state, this.getWorkerRatios(state)) ??
          action)
      : action;
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    const currentAge = _state.getCurrentAge();
    const inAge2 = currentAge?.key === "age2";

    // In Age 2, use unlimited expansion (no targetCount)
    // Town hall has higher priority because it expands capacity for other buildings
    if (inAge2) {
      return [
        { building: "people", weight: 10 },
        { building: "townHall", weight: 9 },
        { building: "house", weight: 8 },
        { building: "farm", weight: 7 },
        { building: "lumberYard", weight: 6 },
        { building: "quarry", weight: 5 },
        { building: "goldMine", weight: 4 },
        { building: "university", weight: 4 },
        { building: "barracks", weight: 3 },
        { building: "smithy", weight: 3 },
      ];
    }

    // In Age 0-1, use static targetCount for progression
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9, targetCount: 100 },
      { building: "farm", weight: 8, targetCount: 100 },
      { building: "lumberYard", weight: 7, targetCount: 100 },
      { building: "quarry", weight: 6, targetCount: 100 },
      { building: "goldMine", weight: 5, targetCount: 100 },
      { building: "barracks", weight: 4, targetCount: 40 },
      { building: "university", weight: 4, targetCount: 40 },
      { building: "smithy", weight: 4, targetCount: 40 },
      { building: "townHall", weight: 3, targetCount: 10 },
    ];
  }

  private getHousingAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const targetPopulation = getAgeRouteTargetPopulation(state);
    // In Age 2, ignore the population target to allow unlimited expansion
    const inAge2 = state.getCurrentAge()?.key === "age2";
    if (
      !inAge2 &&
      (targetPopulation <= 0 ||
        state.population.gte(ExpNumber.fromNumber(targetPopulation)) ||
        state.population.lt(state.maximumPopulation.floor()))
    ) {
      return null;
    }

    const housingBuilding =
      state.getBuildFailureReason("house") === "capacity"
        ? "townHall"
        : "house";
    if (state.canBuild(housingBuilding)) {
      return {
        type: "build",
        building: housingBuilding,
        count: Math.max(1, state.getMaxAffordableBuildings(housingBuilding)),
      };
    }

    const costs = state.getBuildingCost(
      housingBuilding,
      state.getBuildingCount(housingBuilding),
      1,
    );
    const missing = costs
      .filter(({ resource, base }) => state.resources[resource].lt(base))
      .filter(({ resource }) =>
        isResourceGatherable(state, resource as ResourceKey),
      )
      .sort((left, right) => {
        const leftDeficit = left.base.sub(state.resources[left.resource]);
        const rightDeficit = right.base.sub(state.resources[right.resource]);
        return rightDeficit.compareTo(leftDeficit);
      })[0];
    if (!missing) return null;
    return this.focusWorkersForGather(
      state,
      { type: "gather", resource: missing.resource as ProductionResourceKey },
      context,
    );
  }

  private hasCompletedAgeTwoEconomyTargets(state: CivilizationState): boolean {
    const productionComplete = ageTwoProductionTargets.every((building) => {
      const targetUpgrade = upgradeDefinitions.find(({ requirements }) =>
        requirements.some(
          ({ building: requiredBuilding, threshold }) =>
            requiredBuilding === building &&
            threshold === ageTwoProductionTargetCount,
        ),
      );
      return (
        state.getBuildingCount(building) >= ageTwoProductionTargetCount &&
        (!targetUpgrade || state.isUpgradeBought(targetUpgrade.key))
      );
    });
    const infrastructureComplete =
      state.getBuildingCount(ageTwoTownHallTarget.building) >=
        ageTwoTownHallTarget.targetCount &&
      ageTwoRequiredInfrastructureTargets.every(
        ({ building, targetCount }) =>
          state.getBuildingCount(building) >= targetCount,
      );
    return productionComplete && infrastructureComplete;
  }

  private getProductionUpgradeAction(
    state: CivilizationState,
    building: BuildingKey,
    context: SimulationContext,
  ): SimulationAction | null {
    const buildingCount = state.getBuildingCount(building);
    const nextUpgrade = upgradeDefinitions.find(
      ({ key, requirements }) =>
        requirements.some(
          ({ building: requiredBuilding, threshold }) =>
            requiredBuilding === building &&
            threshold <= ageTwoProductionTargetCount &&
            threshold <= buildingCount,
        ) &&
        !state.isUpgradeBought(key) &&
        state.isUpgradeUnlocked(key),
    );
    if (!nextUpgrade) return null;

    const failure = state.getUpgradeFailureReason(nextUpgrade.key);
    if (failure === "locked") return null;
    if (failure === null) {
      return { type: "buyUpgrade", upgradeId: nextUpgrade.key };
    }

    const missing = state
      .getUpgradeCost(nextUpgrade.key)
      .filter(({ resource, base }) => state.resources[resource].lt(base))
      .filter(
        ({ resource }) =>
          producerResourceKeys.includes(resource as ProductionResourceKey) &&
          isResourceGatherable(state, resource),
      )
      .sort((left, right) => {
        const leftDeficit = left.base.sub(state.resources[left.resource]);
        const rightDeficit = right.base.sub(state.resources[right.resource]);
        return rightDeficit.compareTo(leftDeficit);
      })[0];
    return missing
      ? this.focusWorkersForGather(
          state,
          {
            type: "gather",
            resource: missing.resource as ProductionResourceKey,
          },
          context,
        )
      : null;
  }

  protected getAgeTwoProductionAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    if (state.getCurrentAge()?.key !== "age2") return null;

    const housingAction = getAgeRouteGrowthAction(state);
    if (housingAction) {
      return this.focusWorkersForGather(state, housingAction, context);
    }

    let deferredEconomyAction: SimulationAction | null = null;
    const townHallAction = this.getBuildingTargetAction(
      state,
      ageTwoTownHallTarget.building,
      ageTwoTownHallTarget.targetCount,
      context,
    );
    if (townHallAction) {
      if (townHallAction.type === "build") return townHallAction;
      deferredEconomyAction = townHallAction;
    }

    // Build university first: age-2 research is priced in science, and without
    // enough science production the strategy can never buy the techs that unlock
    // age-2 units.
    for (const {
      building,
      targetCount,
    } of ageTwoRequiredInfrastructureTargets) {
      // If building is at capacity, prioritize town hall expansion to increase capacity
      if (state.isBuildingAtCapacity(building)) {
        const townHallAction = this.getBuildingTargetAction(
          state,
          ageTwoTownHallTarget.building,
          ageTwoTownHallTarget.targetCount,
          context,
        );
        if (townHallAction) {
          if (townHallAction.type === "build") return townHallAction;
          deferredEconomyAction ??= townHallAction;
        }
      }

      const infrastructureAction = this.getBuildingTargetAction(
        state,
        building,
        targetCount,
        context,
      );
      if (infrastructureAction) {
        if (infrastructureAction.type === "build") return infrastructureAction;
        deferredEconomyAction ??= infrastructureAction;
      }
    }

    for (const building of ageTwoProductionTargets) {
      const upgradeAction = this.getProductionUpgradeAction(
        state,
        building,
        context,
      );
      if (upgradeAction) {
        if (upgradeAction.type === "buyUpgrade") return upgradeAction;
        deferredEconomyAction ??= upgradeAction;
      }

      if (state.getBuildingCount(building) < ageTwoProductionTargetCount) {
        // If building is at capacity, prioritize town hall expansion to increase capacity
        if (state.isBuildingAtCapacity(building)) {
          const townHallAction = this.getBuildingTargetAction(
            state,
            ageTwoTownHallTarget.building,
            ageTwoTownHallTarget.targetCount,
            context,
          );
          if (townHallAction) {
            if (townHallAction.type === "build") return townHallAction;
            deferredEconomyAction ??= townHallAction;
          }
        }

        const buildingAction = this.getBuildingTargetAction(
          state,
          building,
          ageTwoProductionTargetCount,
          context,
        );
        if (buildingAction) {
          if (buildingAction.type === "build") return buildingAction;
          deferredEconomyAction ??= buildingAction;
        }
      }
    }

    for (const {
      building,
      targetCount,
    } of ageTwoOptionalInfrastructureTargets) {
      const infrastructureAction = this.getBuildingTargetAction(
        state,
        building,
        targetCount,
        context,
      );
      if (infrastructureAction) {
        if (infrastructureAction.type === "build") return infrastructureAction;
        deferredEconomyAction ??= infrastructureAction;
      }
    }

    if (this.hasCompletedAgeTwoEconomyTargets(state)) return null;
    return (
      deferredEconomyAction ??
      this.focusWorkersForGather(
        state,
        { type: "gather", resource: "food" },
        context,
      )
    );
  }

  /**
   * Check if an enhancer upgrade should be bought based on affordability.
   * Returns true if the upgrade can be afforded within 10 minutes (600 seconds)
   * of current production rates.
   */
  private shouldBuyEnhancerUpgrade(
    state: CivilizationState,
    upgradeKey: string,
  ): boolean {
    const upgrade = upgradeDefinitions.find(({ key }) => key === upgradeKey);
    if (!upgrade) return false;

    // Skip if already bought or not unlocked
    if (
      state.isUpgradeBought(upgradeKey) ||
      !state.isUpgradeUnlocked(upgradeKey)
    ) {
      return false;
    }

    const costs = state.getUpgradeCost(upgradeKey);
    const TEN_MINUTES_SECONDS = 600;

    for (const { resource, base } of costs) {
      // Calculate production rate for this resource
      let productionRate = ExpNumber.ZERO;
      if (producerResourceKeys.includes(resource as ProductionResourceKey)) {
        productionRate = state.computeResourceRate(
          resource as ProductionResourceKey,
        );
      }

      // If no production, can't afford
      if (productionRate.lte(ExpNumber.ZERO)) {
        return false;
      }

      // Calculate time to afford this resource
      const currentAmount = state.resources[resource];
      const needed = base.sub(currentAmount);
      if (needed.gt(ExpNumber.ZERO)) {
        const timeToAfford = needed.div(productionRate).toNumber();
        if (timeToAfford > TEN_MINUTES_SECONDS) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Check if a building should be bought based on cost vs production.
   * Returns true if the building can be afforded within 1 second of production.
   */
  private shouldBuyBuildingInstantly(
    state: CivilizationState,
    buildingKey: BuildingKey,
  ): boolean {
    if (!state.isBuildingAvailable(buildingKey)) return false;
    if (state.isBuildingAtCapacity(buildingKey)) return false;

    const currentCount = state.getBuildingCount(buildingKey);
    const costs = state.getBuildingCost(buildingKey, currentCount, 1);
    const ONE_SECOND = 1;

    for (const { resource, base } of costs) {
      // Calculate production rate for this resource
      let productionRate = ExpNumber.ZERO;
      if (producerResourceKeys.includes(resource as ProductionResourceKey)) {
        productionRate = state.computeResourceRate(
          resource as ProductionResourceKey,
        );
      }

      // If no production, can't afford instantly
      if (productionRate.lte(ExpNumber.ZERO)) {
        return false;
      }

      // Calculate time to afford this resource
      const currentAmount = state.resources[resource];
      const needed = base.sub(currentAmount);
      if (needed.gt(ExpNumber.ZERO)) {
        const timeToAfford = needed.div(productionRate).toNumber();
        if (timeToAfford > ONE_SECOND) {
          return false;
        }
      }
    }

    return true;
  }

  private getBattleTwoInfrastructureAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    if (state.defeatedEncounters.includes("age0_2_wolf_pack")) return null;

    const barracksAction = this.getBuildingTargetAction(
      state,
      "barracks",
      3,
      context,
    );
    if (barracksAction) return barracksAction;

    return this.getBuildingTargetAction(state, "university", 2, context);
  }

  private getBuildingTargetAction(
    state: CivilizationState,
    building: BuildingKey,
    targetCount: number,
    context: SimulationContext,
  ): SimulationAction | null {
    const currentCount = state.getBuildingCount(building);
    if (currentCount >= targetCount) return null;

    if (state.canBuild(building)) {
      const affordable = state.getMaxAffordableBuildings(building);
      if (affordable > 0) {
        return {
          type: "build",
          building,
          count: Math.min(affordable, targetCount - currentCount),
        };
      }
    }
    if (state.getBuildFailureReason(building) !== "resources") return null;

    const missing = state
      .getBuildingCost(building, currentCount, 1)
      .filter(({ resource, base }) => state.resources[resource].lt(base))
      .filter(({ resource }) =>
        isResourceGatherable(state, resource as ResourceKey),
      )
      .sort((left, right) => {
        const leftDeficit = left.base.sub(state.resources[left.resource]);
        const rightDeficit = right.base.sub(state.resources[right.resource]);
        return rightDeficit.compareTo(leftDeficit);
      })[0];
    return missing
      ? this.focusWorkersForGather(
          state,
          {
            type: "gather",
            resource: missing.resource as ProductionResourceKey,
          },
          context,
        )
      : null;
  }

  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    if (!state.defeatedEncounters.includes("age0_1_first_fire")) {
      const openingBarracksTarget = this.getOpeningBarracksTarget();
      if (
        openingBarracksTarget > 0 &&
        state.population.gte(ExpNumber.fromNumber(90))
      ) {
        const barracksAction = this.getBuildingTargetAction(
          state,
          "barracks",
          openingBarracksTarget,
          context,
        );
        if (barracksAction) return barracksAction;
      }
      return this.playerOpeningStrategy.decideAction(state, context);
    }

    if (hasCompletedPlayerResearch(state)) {
      const workerAction = this.assignWorkersByRatio(
        state,
        this.getWorkerRatios(state),
      );
      if (workerAction) return workerAction;
    }

    // In age 2, buy research and upgrades before building economy: age-2
    // research unlocks the units the battle simulator needs, and upgrades boost
    // production so research becomes affordable sooner.
    if (state.getCurrentAge()?.key === "age2") {
      // Adaptive worker allocation based on next objective.
      const nextBattle = state.getNextBattle();
      const hasAge2Units = state
        .getRosterUnits()
        .some((unit) => unit.age === 2 && state.isUnitAvailable(unit.key));

      let scienceShare = 0.05;
      let militaryShare = 0;
      let metalworkShare = 0;
      let tradeShare = 0;

      if (!state.hasResourcesForResearch()) {
        // 50% science, 50% economy: balances research speed and economy building.
        scienceShare = 0.5;
      } else if (nextBattle && hasAge2Units) {
        // Battle pending and units unlocked → check if we can win.
        const plan = this.getSimulatorPlan(state);
        if (plan) {
          // Need to buy units → allocate to military/metalwork.
          militaryShare = 0.3;
          metalworkShare = 0.2;
        }
      } else {
        // Economy building phase → allocate to food/wood/stone/gold.
        scienceShare = 0.1;
      }

      // Check if any wonder is unlocked and affordable.
      const affordableWonders = upgradeDefinitions.filter(
        (u) =>
          u.key.startsWith("wonder_a2") &&
          !state.isUpgradeBought(u.key) &&
          state.isUpgradeUnlocked(u.key) &&
          state.hasResourcesForUpgrade(u.key),
      );
      if (affordableWonders.length > 0) {
        tradeShare = 0.3;
      }

      const rest = Math.max(
        0.05,
        1 - scienceShare - militaryShare - metalworkShare - tradeShare,
      );
      const workerAction = this.assignWorkersByRatio(state, {
        food: rest * 0.35,
        wood: rest * 0.25,
        stone: rest * 0.25,
        gold: rest * 0.15,
        military: militaryShare,
        science: scienceShare,
        metalwork: metalworkShare,
        trade: tradeShare,
      });
      if (workerAction) return workerAction;

      // PRIORITY: Always expand housing in Age 2
      const housingAction = this.getHousingAction(state, context);
      if (housingAction) return housingAction;

      // Always expand population when under capacity
      if (state.population.lt(state.maximumPopulation.floor())) {
        if (state.canBuild("people")) {
          const affordable = state.getMaxAffordableBuildings("people");
          if (affordable > 0) {
            return { type: "build", building: "people", count: affordable };
          }
        }
      }

      // After battle 8, build economy before research if university count < 600.
      const battle8Won = state.defeatedEncounters.includes("age2_1_marathon");
      if (battle8Won) {
        const uniCount = state.getBuildingCount("university");
        if (uniCount < 600) {
          // Expand university capacity first if needed
          const uniCapacity = state.getBuildingMax("university");
          if (uniCount >= uniCapacity.floor().toNumber()) {
            // At capacity - build town halls to expand
            if (state.canBuild("townHall")) {
              const affordable = state.getMaxAffordableBuildings("townHall");
              if (affordable > 0) {
                return {
                  type: "build",
                  building: "townHall",
                  count: Math.min(affordable, 100),
                };
              }
            }
          }
          const ageTwoProductionAction = this.getAgeTwoProductionAction(
            state,
            context,
          );
          if (ageTwoProductionAction) return ageTwoProductionAction;
        }
      }
      const battle9Ready =
        state.defeatedEncounters.includes("age2_1_marathon") &&
        state.isResearchBought("martial_drill") &&
        state.isResearchBought("subterfuge");

      // After martial_drill + subterfuge, prioritize units and battle 9.
      if (battle9Ready) {
        const hasAge2Units = state
          .getRosterUnits()
          .some((unit) => unit.age === 2 && state.isUnitAvailable(unit.key));
        if (hasAge2Units) {
          const simulatorAction = this.getSimulatorActions(state)[0];
          if (simulatorAction) return simulatorAction;
          const battleAction = this.getBattleLaunchAction(state);
          if (battleAction) return battleAction;
        }
      }

      // Buy buildings instantly if they cost less than 1 second of production.
      // Check economy buildings first, then infrastructure.
      for (const building of [
        "farm",
        "lumberYard",
        "quarry",
        "goldMine",
        "university",
        "barracks",
        "smithy",
        "market",
        "townHall",
      ] as BuildingKey[]) {
        if (this.shouldBuyBuildingInstantly(state, building)) {
          const affordable = state.getMaxAffordableBuildings(building);
          if (affordable > 0) {
            return { type: "build", building, count: affordable };
          }
        }
      }

      // Buy affordable enhancer upgrades first (boosts production).
      // Prioritize enhancers that can be bought within 10 minutes.
      for (const building of [
        "quarry",
        "lumberYard",
        "goldMine",
        "university",
        "farm",
        "barracks",
        "smithy",
        "market",
      ] as BuildingKey[]) {
        // Find the next available enhancer for this building
        const buildingCount = state.getBuildingCount(building);
        const nextUpgrade = upgradeDefinitions.find(
          ({ key, requirements }) =>
            requirements.some(
              ({ building: requiredBuilding, threshold }) =>
                requiredBuilding === building &&
                threshold <= 10000 &&
                threshold <= buildingCount,
            ) &&
            !state.isUpgradeBought(key) &&
            state.isUpgradeUnlocked(key),
        );
        if (
          nextUpgrade &&
          this.shouldBuyEnhancerUpgrade(state, nextUpgrade.key)
        ) {
          const upgradeAction = this.getProductionUpgradeAction(
            state,
            building,
            context,
          );
          if (upgradeAction?.type === "buyUpgrade") return upgradeAction;
        }
      }
      // After battle 8, build economy before buying research.
      const battle8Won2 = state.defeatedEncounters.includes("age2_1_marathon");
      if (battle8Won2) {
        const uniCount = state.getBuildingCount("university");
        if (uniCount < 600) {
          // Expand university capacity first if needed
          const uniCapacity = state.getBuildingMax("university");
          if (uniCount >= uniCapacity.floor().toNumber()) {
            // At capacity - build town halls to expand
            if (state.canBuild("townHall")) {
              const affordable = state.getMaxAffordableBuildings("townHall");
              if (affordable > 0) {
                return {
                  type: "build",
                  building: "townHall",
                  count: Math.min(affordable, 100),
                };
              }
            }
          }
          const ageTwoProductionAction = this.getAgeTwoProductionAction(
            state,
            context,
          );
          if (ageTwoProductionAction) return ageTwoProductionAction;
        }
      }
      const researchAction = this.getResearchAction(state);
      if (researchAction) return researchAction;
      // Only buy units if age-2 units are actually unlocked (research done).
      if (hasAge2Units) {
        const simulatorAction = this.getSimulatorActions(state)[0];
        if (simulatorAction) return simulatorAction;
        const battleAction = this.getBattleLaunchAction(state);
        if (battleAction) return battleAction;
      }
    }

    const ageTwoProductionAction = this.getAgeTwoProductionAction(
      state,
      context,
    );
    if (ageTwoProductionAction) return ageTwoProductionAction;

    const ageAction = this.getAgeTransitionAction(state);
    if (ageAction) return ageAction;

    const battleAction = this.getBattleLaunchAction(state);
    if (battleAction) return battleAction;

    const preparationAction = getRequiredBattlePreparationAction(state);
    if (preparationAction) {
      return this.focusWorkersForGather(state, preparationAction, context);
    }

    const simulatorAction = this.getSimulatorActions(state)[0];
    if (simulatorAction) return simulatorAction;

    const infrastructureAction = this.getBattleTwoInfrastructureAction(
      state,
      context,
    );
    if (infrastructureAction) return infrastructureAction;

    const researchAction = this.getResearchAction(state);
    if (researchAction) return researchAction;

    const housingAction2 = this.getHousingAction(state, context);
    if (housingAction2) return housingAction2;

    const universityCount = state.getBuildingCount("university");
    if (universityCount < 40 && state.canBuild("university")) {
      const affordable = state.getMaxAffordableBuildings("university");
      if (affordable > 0) {
        return {
          type: "build",
          building: "university",
          count: Math.min(affordable, 40 - universityCount),
        };
      }
    }

    return super.decideAction(state, context);
  }
}

/**
 * Trade-focused strategy: bank trade power at the market and route it at whatever
 * the settlement is most out of balance on.
 *
 * The market unlocks in the Iron Age, so this strategy's route — like every other
 * strategy's — is dormant until then and starts from an empty reserve. Until the
 * reserve can move something, the advisor refuses to open a route at all rather
 * than holding the single slot on a dead one.
 */
export class TradeStrategy extends BaseStrategy {
  name = "trader";
  description =
    "Bank trade power at the market and route it to the settlement's largest imbalance";

  protected getTradeProfile(): TradeProfile | null {
    // The whole reserve, scaled by the flow the advisor wants to move.
    return tradeProfile(TRADE_INTENSITY_STOPS, "auto");
  }

  protected getWorkerRatios(_state?: CivilizationState): WorkerRatios {
    return {
      food: 0.225,
      wood: 0.322,
      stone: 0.303,
      gold: 0.15,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
  }

  protected getBuildingPriority(_state: CivilizationState): BuildingPriority {
    return [
      { building: "people", weight: 10 },
      { building: "house", weight: 9 },
      { building: "market", weight: 8 },
      { building: "farm", weight: 7 },
      { building: "goldMine", weight: 7 },
      { building: "lumberYard", weight: 6 },
      { building: "quarry", weight: 5 },
      { building: "barracks", weight: 4 },
      { building: "university", weight: 3 },
      { building: "smithy", weight: 3 },
      { building: "townHall", weight: 2 },
    ];
  }

  protected getResourceToGather(_state: CivilizationState): string | null {
    // Gold is the numeraire every route is priced in, so it is also the fuel.
    return "gold";
  }
}
/**
 * `player` with the research pause removed.
 *
 * ## Why this exists
 *
 * `PlayerStrategy` withholds research until First Fire is won *and* pottery is
 * bought with population at 200. Measured on the current engine (the one where
 * `assignWorker` is gated by `isResourceGatherable`, so science workers do
 * nothing until a university exists), the science share is a large lever and it
 * peaks at 0.5:
 *
 *   science share | no pause
 *   ------------- | --------
 *   0             | 2988 s
 *   0.25          | 2352 s
 *   0.5           | 2169 s
 *   0.7           | 2308 s
 *
 * The pause was measured on the *previous* engine, before `assignWorker` was
 * gated, and it was a small net negative there: "no pause" and "pause until
 * First Fire" came out identical in every science row, because First Fire lands
 * early enough that the gate rarely binds, while the extra `pop200` condition
 * cost time. That comparison has **not** been re-run on the current engine, so
 * treat the size of the gain as unverified; the direction is what motivated this
 * subclass, and the "no pause" column above is current-engine data.
 *
 * This subclass removed only the pause and inherited everything else — the
 * research order, the science-heavy worker ratios, the opening, the building
 * plan — so a `player` vs `unpaused` comparison would have isolated exactly one
 * variable. **It was built, measured, and then deleted.** On the current engine
 * it arrives at 2147 s, bit-identical to `player`: the pause is inert. Fixing
 * `assignWorker` to respect `isResourceGatherable` gated science workers behind
 * the university, which unlocks on First Fire — so the engine now enforces the
 * ordering the pause was hand-enforcing. The finding that *was* real on the
 * previous engine does not survive the fix, and a strategy that duplicates
 * `player` is worse than no strategy.
 *
 * The measurement worth keeping from all of this is the science share itself,
 * which is a large lever and is already at its optimum here: 0 -> 2988 s,
 * 0.25 -> 2352 s, 0.5 -> 2169 s, 0.7 -> 2308 s (peak at 0.5, current engine).
 */

/**
 * ROI-first speedrun strategy. Required campaign actions remain authoritative;
 * otherwise it asks the shared ROI evaluator for the best time-adjusted buy.
 */
export class SpeedrunStrategy extends BaseStrategy {
  name = "speedrun";
  description = "Buy the best time-adjusted ROI purchase for fast progression";
  /**
   * This strategy's valuation profile, applied only to its own ROI calls.
   *
   * The evaluator's weights are a shared objective function, so tuning them in
   * place re-ranks every strategy at once — measured in
   * `docs/age1-optimization.md` §11, where raising the shared `military` weight
   * cost six other strategies 3–7 minutes each. Overriding the profile here keeps
   * the dial local: `military` is raised so a recruit competes with research on
   * equal terms, instead of losing to it by two orders of magnitude. Unspecified
   * keys inherit the shared defaults.
   *
   * Only `military` is raised. Pulling `researchTime` down as well was measured
   * too, and it is a trap: `military: 100, researchTime: 8` left all nine other
   * strategies bit-identical (confirming the override really is local) but made
   * `speedrun` stop completing the age at all — it builds an army and never
   * researches the units that army needs. The tech line is load-bearing.
   */
  protected readonly metricWeights: Partial<RoiMetricWeights> = {
    military: 12,
    researchTime: 8,
    campaignTime: 8,
  };

  /**
   * How this strategy measures a purchase's military value.
   *
   * `"threatClosure"` scores a recruit by the fraction of the shortfall to the
   * pending enemy it closes, rather than by the change in `log10` of army power.
   * The default is the wrong shape for a stockpile being filled toward a fixed
   * enemy: 3812 → 5000 is a 31% gain but 0.12 of a decade, so each incremental
   * recruit scored ~0.1 and this strategy stopped recruiting altogether — the
   * army froze at 46 warriors for 3000 seconds of the age.
   *
   * `metricWeights.military` alone does *not* fix it (measured: 7448 s, worse
   * than the 6531 s baseline). The metric shape is what matters; the weight only
   * scales a signal that was already wrong.
   */
  protected readonly militaryMetric: RoiMilitaryMetric = "threatClosure";
  private roiGatherFocus:
    | {
        readonly resource: ProductionResourceKey;
        readonly until: number;
        readonly snapshots: SimulationContext["snapshots"];
      }
    | undefined;

  /**
   * Worker split derived from whatever is currently blocking progress, instead
   * of a hardcoded table.
   *
   * This is the whole point of the strategy. The previous version hardcoded
   * `science: 0.05` alongside a hand-picked food/wood/stone/gold mix, and
   * measured 8243 s — eighth of ten. The science share is the single largest
   * lever in the economy (0 -> 2988 s, 0.25 -> 2352 s, 0.5 -> 2169 s,
   * 0.7 -> 2308 s), and hardcoding it meant the strategy was pinned to whatever
   * the balance happened to be on the day it was written. It also could not
   * survive a rebalance, which is the failure mode that matters most.
   *
   * The principle instead — *longest pole gets the workers*:
   *
   *   1. collect the resources the next few purchases need (the remaining army
   *      for the next battle, the next tech, the next building);
   *   2. for each resource compute how long it would take to afford, i.e.
   *      `deficit / rate`, using the engine's own `computeResourceRate`;
   *   3. give each resource a share proportional to that time.
   *
   * The resource that blocks longest therefore attracts labour automatically.
   * There are no content ids in this method: every number comes from live
   * state, so it holds at age 1 and after any cost or multiplier change.
   */
  private deriveWorkerRatios(state: CivilizationState): WorkerRatios {
    const deficit = new Map<ProductionResourceKey, number>();

    /** Add a cost entry to the running demand for its resource. */
    const demand = (resource: string, base: ExpNumber): void => {
      const key = resource as ProductionResourceKey;
      if (!producerResourceKeys.includes(key)) return;
      const value = base.toNumber();
      if (!Number.isFinite(value)) return;
      deficit.set(key, (deficit.get(key) ?? 0) + value);
    };

    // The army the battle plan still needs.
    const plan = getSimulatorBattlePlan(state);
    if (plan) {
      for (const [unitId, count] of plan.composition) {
        if (!count.gt(ExpNumber.ZERO) || !state.isUnitAvailable(unitId))
          continue;
        for (const { resource, base } of state.getUnitCost(unitId, count)) {
          demand(resource, base);
        }
      }
      for (const { resource, base } of plan.research.costs) {
        demand(resource, base);
      }
    }

    // The next tech, and the next building the route is waiting on.
    for (const { resource, base } of state.getResearchNextCost()) {
      demand(resource, base);
    }
    const populationTarget = getAgeRouteTargetPopulation(state);
    if (populationTarget > 0) {
      for (const { resource, base } of state.getBuildingCost(
        "people",
        state.getBuildingCount("people"),
        1,
      )) {
        demand(resource, base);
      }
    }

    // Time-to-afford per resource: the longer a resource blocks, the more of
    // the workforce it earns. Resources with nothing pending fall to a floor so
    // they are not abandoned entirely (they still drain upkeep and fund the
    // next purchase once demand shifts).
    const blocking = new Map<ProductionResourceKey, number>();
    // `producerResourceKeys` is typed as ResourceKey[]; the worker map and the
    // demand map are keyed by the narrower ProductionResourceKey, so narrow once.
    const gatherableKeys = producerResourceKeys as ProductionResourceKey[];
    let totalBlocking = 0;
    for (const [resource, need] of deficit) {
      const rate = state.computeResourceRate(resource).toNumber();
      const shortfall = Math.max(
        0,
        need - state.resources[resource].toNumber(),
      );
      // A resource already in surplus blocks for zero seconds.
      const seconds =
        rate > 0 ? shortfall / rate : shortfall > 0 ? Infinity : 0;
      const weight = Number.isFinite(seconds) ? seconds : 1e12;
      blocking.set(resource, weight);
      totalBlocking += weight;
    }

    const ratios: WorkerRatios = {
      food: 0,
      wood: 0,
      stone: 0,
      gold: 0,
      military: 0,
      science: 0,
      metalwork: 0,
      trade: 0,
    };
    if (totalBlocking <= 0) {
      // Nothing is pending (e.g. research complete and no battle due): fall back
      // to food, which is the resource every citizen drains.
      ratios.food = 1;
      return ratios;
    }
    for (const key of gatherableKeys) {
      if (!state.isResourceGatherable(key)) continue;
      ratios[key] = (blocking.get(key) ?? 0) / totalBlocking;
    }
    // Normalise over the resources that can actually take a worker.
    let assigned = 0;
    for (const key of gatherableKeys) {
      if (state.isResourceGatherable(key)) assigned += ratios[key];
    }
    if (assigned > 0) {
      for (const key of gatherableKeys) {
        ratios[key] /= assigned;
      }
    } else {
      ratios.food = 1;
    }
    return ratios;
  }

  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const roiAction = getBestRoiAction(state, {
      // Units are evaluated as standalone purchases too. With `includeUnits`
      // off the evaluator can see the army a battle needs but never issues the
      // recruit itself, so the run reaches the 1500-building target and then
      // spends the remainder of the age fighting battles it never armed for.
      includeUnits: true,
      populationTarget: getAgeRouteTargetPopulation(state),
      metricWeights: this.metricWeights,
      militaryMetric: this.militaryMetric,
      planBattle: (battleState, battleId) =>
        planBattleForRoi(
          battleState,
          battleId,
          this.getCachedSimulatorPlan(battleState, context),
        ),
    });
    if (roiAction && roiAction.type !== "gather") {
      this.roiGatherFocus = undefined;
      return roiAction;
    }

    const previousFocus = this.roiGatherFocus;
    const focusIsCurrent =
      previousFocus?.snapshots === context.snapshots &&
      context.gameTime < previousFocus.until;
    const resource = focusIsCurrent
      ? previousFocus.resource
      : roiAction?.type === "gather"
        ? (roiAction.resource as ProductionResourceKey)
        : null;
    if (resource) {
      this.roiGatherFocus = {
        resource,
        until: context.gameTime + 1,
        snapshots: context.snapshots,
      };
      const focusedAction = this.focusWorkersForGather(
        state,
        {
          type: "gather",
          resource,
        },
        context,
      );
      return focusedAction;
    }
    this.roiGatherFocus = undefined;

    // NOTE: an "army reserve" (recruit toward N x the minimum winning army) was
    // tried here and removed. It is the obvious fix for the army freezing at 46
    // warriors for fifty minutes, and it does not work at this layer:
    //   - run BEFORE the ROI evaluator, it never yields — the settlement spends
    //     everything on recruits, never researches, never unlocks the bronze
    //     units, and stalls at the second battle (measured: never reaches the
    //     Iron Age, at both a 2x and a 1.5x reserve);
    //   - run HERE, it never fires — the evaluator always has some cheaper
    //     purchase queued, so the fallback is unreachable (7751 s either way).
    // The stall is not a "buy more soldiers" problem; the minimum-army plan is
    // simply empty once satisfied, so army growth has to be *valued inside* the
    // evaluator's own benefit metric, not appended to its output.
    const workerAction = this.assignWorkersByRatio(
      state,
      this.deriveWorkerRatios(state),
    );
    if (workerAction) return workerAction;

    const resourceToGather = this.getResourceToGather(state);
    return resourceToGather
      ? { type: "gather", resource: resourceToGather }
      : null;
  }
}

/**
 * Follow an explicit per-age objective plan, funding whatever is first and
 * unfinished from that objective's own cost set.
 */
export class ObjectiveStrategy implements SimulationStrategy {
  name = "objective";
  description =
    "Follow an explicit per-age objective plan and fund each one from its own cost set";

  private focus:
    | { signature: string; updatedAt: number; focus: WorkerFocus | null }
    | undefined;

  // Once the plan is finished the settlement keeps playing under a generic
  // strategy rather than freezing on the idle tail. A fresh instance, not the
  // registry singleton — see the note on `strategyRegistry` about per-run state.
  private readonly fallback = new BalancedStrategy();
  private planCompleteAnnounced = false;

  decideAction(
    state: CivilizationState,
    context: SimulationContext,
  ): SimulationAction | null {
    const ageAction = getRequiredAgeAction(state);
    if (ageAction) return ageAction;

    const objective = currentObjective(state);
    if (!objective) {
      // The plan is finished. Hand off to the generic strategy so the
      // settlement keeps growing, and say so loudly once — everything logged
      // after this banner is generic play, not the authored objective plan.
      this.announcePlanComplete();
      return this.fallback.decideAction(state, context);
    }

    const purchase = objective.purchase(state);
    if (purchase) return purchase;

    const launch = getRequiredBattleAction(state);
    if (launch) return launch;

    // Buy science-boosting research (writing, etc.) only for population objectives, not battles
    if (objective.id.startsWith("pop")) {
      const boughtResearch = new Set(state.boughtResearch);
      const currentAge = state.getCurrentAge();
      const currentAgeIndex = currentAge
        ? ageDefinitions.findIndex(({ key }) => key === currentAge.key)
        : -1;

      for (const research of researchDefinitions) {
        if (boughtResearch.has(research.key)) continue;
        if (currentAgeIndex < 0 || research.age !== currentAgeIndex) continue;
        if (
          research.prerequisites.some((prereq) => !boughtResearch.has(prereq))
        ) {
          continue;
        }

        // Check if research boosts science production
        const boostsScience = research.bonuses.some((bonus) => {
          if (bonus.type === "attributeMultiplier") {
            return (
              bonus.destination === "science" ||
              bonus.destination === "allProduction"
            );
          }
          if (bonus.type === "costReductionPercent") {
            return bonus.destination === "allBuildings.costs.all";
          }
          return false;
        });

        if (!boostsScience) continue;

        if (
          state.isResearchUnlocked(research.key) &&
          state.getResearchFailureReason(research.key) === null
        ) {
          return { type: "buyResearch", researchId: research.key };
        }
      }
    }

    const costs = objective.costs(state);
    if (costs.length > 0) {
      const focus = this.focusFor(state, costs, objective.id, context.gameTime);
      if (focus) {
        const reassignment = getWorkerAssignmentAction(state, focus);
        if (reassignment) return reassignment;
      }
      const helper = helperBuildingAction(state, costs);
      if (helper) return helper;
      const deficit = largestDeficitResource(state, costs);
      if (deficit) return { type: "gather", resource: deficit };
    }

    const bootstrap = getBootstrapGatherResource(state);
    if (bootstrap) return { type: "gather", resource: bootstrap };
    const idle = getCheapestPurchaseCandidate(state);
    if (!idle) return null;
    // Affordable: buy it (widened to the most we can pay for). Not yet: gather
    // toward it instead of emitting a build the engine refuses forever — that
    // unguarded `count: 1` is the `built 0/1` freeze, spinning on one building
    // the settlement cannot afford while no gather rung is ever reached.
    if (isPurchaseAffordable(state, idle)) {
      return withMaxAffordableCount(state, idle);
    }
    const towardIdle = gatherForPurchase(state, idle);
    return towardIdle
      ? { type: "gather", resource: towardIdle }
      : withMaxAffordableCount(state, idle);
  }

  /**
   * One loud line marking the end of the authored objective plan. Everything a
   * run logs after this is generic `balanced` play, so a reader of the log can
   * tell exactly where the planned work stops and free-form play begins.
   */
  private announcePlanComplete(): void {
    if (this.planCompleteAnnounced) return;
    this.planCompleteAnnounced = true;
    console.warn(
      [
        "",
        "########################################################################",
        "#  END OF OBJECTIVE PLAN — generic `balanced` strategy engaged.",
        "#  Everything logged AFTER this line is free-form play, NOT part of the",
        "#  authored age-0 objective plan. This banner marks the boundary of the",
        "#  current objective work.",
        "########################################################################",
        "",
      ].join("\n"),
    );
  }

  private focusFor(
    state: CivilizationState,
    costs: readonly FundingCost[],
    objectiveId: string,
    gameTime: number,
  ): WorkerFocus | null {
    const signature = JSON.stringify({
      objective: objectiveId,
      costs: costs.map(({ resource, base }) => [resource, base.toString()]),
      buildings: state.builtBuildings,
      units: Object.fromEntries(
        Object.entries(state.unitCounts).map(([id, count]) => [
          id,
          count.toString(),
        ]),
      ),
      research: state.boughtResearch,
      battles: state.defeatedEncounters,
      enteredAges: state.enteredAges,
      workforce: state.assignedWorkers + state.availableWorkers,
    });
    if (
      !this.focus ||
      this.focus.signature !== signature ||
      gameTime - this.focus.updatedAt >= 30
    ) {
      this.focus = {
        signature,
        updatedAt: gameTime,
        focus: getFastestWorkerAllocation(state, costs),
      };
    }
    return this.focus.focus;
  }
}

/**
 * Strategy registry for easy access.
 */
export const strategyRegistry: Record<string, SimulationStrategy> = {
  cheapest: new CheapestStrategy(),
  balanced: new BalancedStrategy(),
  production: new ProductionStrategy(),
  military: new MilitaryStrategy(),
  "fast-age": new FastAgeStrategy(),
  economy: new EconomyStrategy(),
  research: new ResearchStrategy(),
  player: new PlayerStrategy(),
  speedrun: new SpeedrunStrategy(),
  trader: new TradeStrategy(),
  objective: new ObjectiveStrategy(),
};

/**
 * A strategy instance carries mutable state across a run — `ResearchStrategy`
 * lazily caches its opening strategy, `PlayerStrategy` holds one as a field.
 * Handing out the registry's singleton therefore makes a second run of the same
 * strategy in the same process start from wherever the first one left off, which
 * two identical `balanced` runs proved did not produce the same final state.
 *
 * Every caller wants an independent strategy, so construct a fresh one per call.
 * The registry is kept only to map a name to its class.
 */
const strategyRegistryNames: Record<string, new () => SimulationStrategy> = {
  cheapest: CheapestStrategy,
  balanced: BalancedStrategy,
  production: ProductionStrategy,
  military: MilitaryStrategy,
  "fast-age": FastAgeStrategy,
  economy: EconomyStrategy,
  research: ResearchStrategy,
  player: PlayerStrategy,
  speedrun: SpeedrunStrategy,
  trader: TradeStrategy,
  objective: ObjectiveStrategy,
};

/** Get a strategy by name. Always a fresh instance — see the note above. */
export function getStrategy(name: string): SimulationStrategy | undefined {
  const Ctor = strategyRegistryNames[name];
  return Ctor ? new Ctor() : undefined;
}

/**
 * Get all available strategy names.
 */
export function getStrategyNames(): string[] {
  return Object.keys(strategyRegistryNames);
}
