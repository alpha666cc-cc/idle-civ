import upgradeData from "./data/upgrades.json";
import { ExpNumber } from "./expNumber";
import { GameObject } from "./gameObject";
import {
  buildingDefinitions,
  DEFAULT_COST_EXPONENT,
  type BuildingCost,
  type BuildingKey,
} from "./buildings";
import {
  parseBonus,
  type Bonus,
  isValidBonusDestination,
} from "./bonus";
import type { ResourceKey } from "./attributes";

/** Building-count gates for an upgrade. Every requirement must be met. */
export type UpgradeRequirement = {
  building: BuildingKey;
  threshold: number;
};

export type UpgradeRequirementProgress = UpgradeRequirement & {
  current: number;
  progress: number;
};

/** A one-shot purchase that permanently applies its bonuses (limit of one). */
export class UpgradeDefinition extends GameObject {
  readonly key: string;
  readonly name: string;
  readonly costs: BuildingCost[];
  readonly bonuses: Bonus[];
  readonly requirements: UpgradeRequirement[];
  readonly visible: UpgradeRequirement[];

  constructor(
    key: string,
    name: string,
    description: string,
    costs: BuildingCost[],
    bonuses: Bonus[],
    requirements: UpgradeRequirement[],
    visible: UpgradeRequirement[],
  ) {
    super(key, description);
    this.key = key;
    this.name = name;
    this.costs = costs;
    this.bonuses = bonuses;
    this.requirements = requirements;
    this.visible = visible;
  }
}

type UpgradeData = {
  key: string;
  name: string;
  description: string;
  requirements: UpgradeRequirement[];
  visible: UpgradeRequirement[];
  tier: number;
  costs: {
    resource: ResourceKey;
    base: number | string;
    factor: number;
    exponent?: number;
  }[];
  bonuses: {
    type: string;
    destination: string;
    value: number;
  }[];
};

const toUpgradeDefinition = (data: UpgradeData): UpgradeDefinition =>
  new UpgradeDefinition(
    data.key,
    data.name,
    data.description,
    data.costs.map(({ resource, base, factor, exponent }) => ({
      resource,
      base: ExpNumber.from(base),
      factor,
      exponent: exponent ?? DEFAULT_COST_EXPONENT,
    })),
    data.bonuses.map(({ type, destination, value }) => {
      const dest = String(destination);
      if (!isValidBonusDestination(dest)) {
        throw new Error(
          `Unknown upgrade bonus destination: ${data.key} → ${dest}`,
        );
      }
      return parseBonus(type, destination, value);
    }),
    data.requirements,
    data.visible,
  );

for (const data of upgradeData as UpgradeData[]) {
  for (const { building } of [...data.requirements, ...data.visible]) {
    if (!buildingDefinitions.some(({ key }) => key === building)) {
      throw new Error(`Unknown upgrade building: ${building}`);
    }
  }
}

export const upgradeDefinitions: UpgradeDefinition[] = (
  upgradeData as UpgradeData[]
).map(toUpgradeDefinition);
