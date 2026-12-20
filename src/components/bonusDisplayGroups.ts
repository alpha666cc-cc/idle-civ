import {
  buildingDefinitions,
  type BuildingDefinition,
  type BuildingKey,
} from "../game/buildings";
import {
  parseCostParameterTarget,
  type Bonus,
} from "../game/bonus";
import { ExpNumber } from "../game/expNumber";

type UnitTagException = {
  bonus: Bonus;
  tag: string;
};

type BuildingCostException = {
  building: BuildingDefinition;
  netValue: ExpNumber;
  bonuses: Bonus[];
};

export type BonusDisplayGroup =
  | { kind: "single"; bonus: Bonus }
  | {
      kind: "unitTagException";
      bonus: Bonus;
      exceptions: UnitTagException[];
    }
  | {
      kind: "buildingCostScope";
      bonus: Bonus;
      destination: string;
      excludedBuildings: BuildingDefinition[];
    }
  | {
      kind: "buildingCostException";
      bonus: Bonus;
      exceptions: BuildingCostException[];
    };

type CostTarget = {
  buyable: string;
  building?: BuildingDefinition;
  resource: string;
  field?: string;
};

const unitStatPattern =
  /^unitAll\.(hp|attack|armor|range|speed|accuracy)$/i;
const unitTagStatPattern =
  /^tag\.([^.]+)\.(hp|attack|armor|range|speed|accuracy)$/i;

const findBuilding = (value: string): BuildingDefinition | undefined =>
  buildingDefinitions.find(
    ({ key, name }) =>
      key.toLowerCase() === value.toLowerCase() ||
      name.toLowerCase() === value.toLowerCase(),
  );

const getCostTarget = (bonus: Bonus): CostTarget | undefined => {
  if (!bonus.type.startsWith("costReduction")) return undefined;
  const destination = String(bonus.destination);
  const parsed = parseCostParameterTarget(destination);
  if (parsed) {
    return {
      buyable: parsed.buyable,
      building: findBuilding(parsed.buyable),
      resource: parsed.resource,
      field: parsed.field,
    };
  }
  const building = findBuilding(destination);
  return building
    ? { buyable: building.key, building, resource: "all" }
    : undefined;
};

const addGroup = (
  groups: Map<number, BonusDisplayGroup>,
  consumed: Set<number>,
  firstIndex: number,
  indices: number[],
  group: BonusDisplayGroup,
): void => {
  if (indices.some((index) => consumed.has(index))) return;
  groups.set(firstIndex, group);
  for (const index of indices) consumed.add(index);
};

const combineCostValues = (
  type: Bonus["type"],
  values: readonly ExpNumber[],
): ExpNumber => {
  if (type === "costReductionFlat") {
    return values.reduce((total, value) => total.add(value), ExpNumber.ZERO);
  }
  if (type === "costReductionPercent") {
    const remaining = values.reduce(
      (total, value) =>
        total.mul(
          ExpNumber.max(ExpNumber.ZERO, ExpNumber.ONE.sub(value)),
        ),
      ExpNumber.ONE,
    );
    return ExpNumber.ONE.sub(remaining);
  }
  return values.reduce(
    (total, value) => total.mul(value),
    ExpNumber.ONE,
  );
};

const costScopeKey = (
  bonus: Bonus,
  target: CostTarget,
): string =>
  [bonus.type, target.resource, target.field ?? ""].join(":");

export const groupBonusesForDisplay = (
  bonuses: readonly Bonus[],
): BonusDisplayGroup[] => {
  const groups = new Map<number, BonusDisplayGroup>();
  const consumed = new Set<number>();

  bonuses.forEach((bonus, index) => {
    if (bonus.type !== "attributeMultiplier") return;
    const allTarget = unitStatPattern.exec(String(bonus.destination));
    if (!allTarget) return;
    const stat = allTarget[1].toLowerCase();
    const matchingGlobalCount = bonuses.filter(
      (candidate) =>
        candidate.type === "attributeMultiplier" &&
        unitStatPattern
          .exec(String(candidate.destination))?.[1]
          .toLowerCase() === stat,
    ).length;
    if (matchingGlobalCount !== 1) return;

    const exceptions: UnitTagException[] = [];
    const exceptionIndices: number[] = [];
    const seenTags = new Set<string>();
    bonuses.forEach((candidate, candidateIndex) => {
      if (candidate.type !== "attributeMultiplier") return;
      const tagTarget = unitTagStatPattern.exec(
        String(candidate.destination),
      );
      if (
        !tagTarget ||
        tagTarget[2].toLowerCase() !== stat ||
        !bonus.value.mul(candidate.value).eq(ExpNumber.ONE)
      ) {
        return;
      }
      const tag = tagTarget[1].toLowerCase();
      if (seenTags.has(tag)) return;
      seenTags.add(tag);
      exceptions.push({ bonus: candidate, tag });
      exceptionIndices.push(candidateIndex);
    });

    if (exceptions.length === 0) return;
    const indices = [index, ...exceptionIndices];
    addGroup(groups, consumed, Math.min(...indices), indices, {
      kind: "unitTagException",
      bonus,
      exceptions,
    });
  });

  const costTargets = bonuses.flatMap((bonus, index) => {
    const target = getCostTarget(bonus);
    return target ? [{ index, bonus, target }] : [];
  });
  const globalCostBuckets = new Map<
    string,
    typeof costTargets
  >();
  const buildingCostBuckets = new Map<
    string,
    typeof costTargets
  >();
  for (const entry of costTargets) {
    const key = costScopeKey(entry.bonus, entry.target);
    const buckets = entry.target.buyable === "allBuildings"
      ? globalCostBuckets
      : entry.target.building
        ? buildingCostBuckets
        : undefined;
    if (!buckets) continue;
    const bucket = buckets.get(key) ?? [];
    bucket.push(entry);
    buckets.set(key, bucket);
  }

  for (const [key, globalEntries] of globalCostBuckets) {
    const specificEntries = buildingCostBuckets.get(key) ?? [];
    const byBuilding = new Map<
      BuildingKey,
      typeof specificEntries
    >();
    for (const entry of specificEntries) {
      if (!entry.target.building) continue;
      const buildingKey = entry.target.building.key;
      const entries = byBuilding.get(buildingKey) ?? [];
      entries.push(entry);
      byBuilding.set(buildingKey, entries);
    }
    if (
      globalEntries.length !== 1 ||
      byBuilding.size === 0 ||
      byBuilding.size >= buildingDefinitions.length
    ) {
      continue;
    }

    const global = globalEntries[0];
    const exceptions = [...byBuilding.values()].map((entries) => ({
      building: entries[0].target.building!,
      netValue: combineCostValues(global.bonus.type, [
        global.bonus.value,
        ...entries.map(({ bonus }) => bonus.value),
      ]),
      bonuses: entries.map(({ bonus }) => bonus),
    }));
    const indices = [
      global.index,
      ...[...byBuilding.values()].flatMap((entries) =>
        entries.map(({ index }) => index),
      ),
    ];
    addGroup(
      groups,
      consumed,
      Math.min(...indices),
      indices,
      { kind: "buildingCostException", bonus: global.bonus, exceptions },
    );
  }

  const buildingKeys = new Set(
    buildingDefinitions.map(({ key }) => key),
  );
  const costBuckets = new Map<
    string,
    { index: number; bonus: Bonus; target: CostTarget }[]
  >();
  for (const entry of costTargets) {
    if (!entry.target.building || entry.target.buyable === "allBuildings") {
      continue;
    }
    const key = [
      costScopeKey(entry.bonus, entry.target),
      entry.bonus.value.toString(),
    ].join(":");
    const bucket = costBuckets.get(key) ?? [];
    bucket.push(entry);
    costBuckets.set(key, bucket);
  }
  for (const bucket of costBuckets.values()) {
    const covered = new Set(
      bucket.map(({ target }) => target.building?.key),
    );
    if (
      bucket.length !== covered.size ||
      covered.size < buildingKeys.size - 1 ||
      covered.size > buildingKeys.size
    ) {
      continue;
    }
    const excludedBuildings = buildingDefinitions.filter(
      ({ key }) => !covered.has(key),
    );
    if (excludedBuildings.length > 1) continue;

    const first = bucket[0];
    const destination =
      `allBuildings.costs.${first.target.resource}` +
      (first.target.field ? `.${first.target.field}` : "");
    const indices = bucket.map(({ index }) => index);
    addGroup(
      groups,
      consumed,
      Math.min(...indices),
      indices,
      {
        kind: "buildingCostScope",
        bonus: first.bonus,
        destination,
        excludedBuildings,
      },
    );
  }

  const result: BonusDisplayGroup[] = [];
  bonuses.forEach((bonus, index) => {
    const group = groups.get(index);
    if (group) result.push(group);
    if (!consumed.has(index)) result.push({ kind: "single", bonus });
  });
  return result;
};

export const displayBonusForGroup = (
  group: BonusDisplayGroup,
  buildingKey?: string,
): Bonus => {
  if (group.kind === "buildingCostException" && buildingKey) {
    const exception = group.exceptions.find(
      ({ building }) => building.key === buildingKey,
    );
    const target = parseCostParameterTarget(
      String(group.bonus.destination),
    );
    if (exception && target) {
      return {
        ...group.bonus,
        destination:
          `${exception.building.key}.costs.${target.resource}` +
          (target.field ? `.${target.field}` : ""),
        value: exception.netValue,
      };
    }
  }
  if (group.kind === "buildingCostScope") {
    return { ...group.bonus, destination: group.destination };
  }
  return group.bonus;
};

const netCostValueIsNeutral = (
  type: Bonus["type"],
  value: ExpNumber,
): boolean => {
  if (type === "costReductionPercent" || type === "costReductionFlat") {
    return value.isZero;
  }
  return value.eq(ExpNumber.ONE);
};

const netCostValueLabel = (
  type: Bonus["type"],
  value: ExpNumber,
  fmt: (value: ExpNumber) => string,
): string => {
  if (type === "costReductionPercent") {
    return `net −${fmt(value.mul(ExpNumber.fromNumber(100)))}%`;
  }
  if (type === "costReductionFlat") return `net −${fmt(value)}`;
  if (type === "costReductionFactor") return `net ^${fmt(value)}`;
  return `net ×${fmt(value)}`;
};

export const bonusDisplayNote = (
  group: BonusDisplayGroup,
  fmt: (value: ExpNumber) => string,
): string | undefined => {
  if (group.kind === "unitTagException") {
    return `except ${group.exceptions.map(({ tag }) => tag).join(", ")}`;
  }
  if (group.kind === "buildingCostScope" && group.excludedBuildings.length > 0) {
    const names = group.excludedBuildings.map(({ name }) => name);
    const last = names.pop();
    return `except ${names.length > 0 ? `${names.join(", ")} and ` : ""}${last}`;
  }
  if (group.kind === "buildingCostException") {
    return group.exceptions
      .map(({ building, netValue }) =>
        netCostValueIsNeutral(group.bonus.type, netValue)
          ? `except ${building.name}`
          : `except ${building.name}; ${netCostValueLabel(
              group.bonus.type,
              netValue,
              fmt,
            )}`,
      )
      .join("; ");
  }
  return undefined;
};
