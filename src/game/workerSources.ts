import { emptyWorkerAssignments } from "./attributes";
import type {
  ProductionResourceKey,
  ResourceKey,
  WorkerAssignments,
} from "./attributes";
import type { BuildingKey } from "./buildings";
import { ExpNumber } from "./expNumber";

export type WorkerCapacityProvider =
  | { type: "resource"; key: ResourceKey }
  | { type: "buildingCount"; building: BuildingKey }
  | { type: "fixed"; amount: number };

export type WorkerEfficiencyProvider =
  | { type: "productionAttribute" }
  | {
      type: "fixed";
      base: number;
      overrides?: Partial<Record<ProductionResourceKey, number>>;
    };

export type WorkerSourceDefinition = {
  id: string;
  name: string;
  showWhenEmpty?: boolean;
  production: "base" | "multiplier";
  capacity: WorkerCapacityProvider;
  efficiency: WorkerEfficiencyProvider;
};

export type WorkerSourceAssignments = Record<string, WorkerAssignments>;

export const workerSourceDefinitions: readonly WorkerSourceDefinition[] = [
  {
    id: "workers",
    name: "Workers",
    showWhenEmpty: true,
    production: "base",
    capacity: { type: "resource", key: "population" },
    efficiency: { type: "productionAttribute" },
  },
  {
    id: "power",
    name: "Power",
    production: "multiplier",
    capacity: { type: "buildingCount", building: "powerPlant" },
    efficiency: { type: "fixed", base: 0.1 },
  },
  {
    id: "elves",
    name: "Elves",
    production: "multiplier",
    capacity: { type: "buildingCount", building: "elfSanctuary" },
    efficiency: {
      type: "fixed",
      base: 0.1,
      overrides: { wood: 1, science: 1 },
    },
  },
  {
    id: "dwarves",
    name: "Dwarves",
    production: "multiplier",
    capacity: { type: "buildingCount", building: "dwarfStronghold" },
    efficiency: {
      type: "fixed",
      base: 0.1,
      overrides: { stone: 1, metalwork: 1 },
    },
  },
  {
    id: "goblins",
    name: "Goblins",
    production: "multiplier",
    capacity: { type: "buildingCount", building: "goblinBazaar" },
    efficiency: {
      type: "fixed",
      base: 0.1,
      overrides: { gold: 1, trade: 1 },
    },
  },
  {
    id: "orcs",
    name: "Orcs",
    production: "multiplier",
    capacity: { type: "buildingCount", building: "orcWarcamp" },
    efficiency: {
      type: "fixed",
      base: 0.1,
      overrides: { food: 1, military: 1 },
    },
  },
];

export const emptyWorkerSourceAssignments = (): WorkerSourceAssignments =>
  Object.fromEntries(
    workerSourceDefinitions.map(({ id }) => [id, emptyWorkerAssignments()]),
  );

export const sumWorkerAssignmentsByResource = (
  assignmentsBySource: Record<string, WorkerAssignments>,
): WorkerAssignments => {
  const total = emptyWorkerAssignments();
  for (const assignments of Object.values(assignmentsBySource)) {
    for (const resource of Object.keys(total) as ProductionResourceKey[]) {
      total[resource] = total[resource].add(assignments[resource]);
    }
  }
  return total;
};

export const workerSourceEfficiency = (
  source: WorkerSourceDefinition,
  resource: ProductionResourceKey,
  getAttributeValue: (key: string) => ExpNumber,
): ExpNumber => {
  if (source.efficiency.type === "productionAttribute") {
    return getAttributeValue(`${resource}ProductionPerWorker`);
  }
  return ExpNumber.fromNumber(
    source.efficiency.overrides?.[resource] ?? source.efficiency.base,
  );
};
