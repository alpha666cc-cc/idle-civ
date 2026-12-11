import { describe, expect, it } from "vitest";
import {
  emptyResourceAmounts,
  emptyResourceFactors,
  emptyWorkerAssignments,
} from "../attributes";
import { buildingDefinitions } from "../buildings";
import { CivilizationState } from "../civilizationState";
import { ExpNumber } from "../expNumber";
import {
  sumWorkerAssignmentsByResource,
  workerSourceEfficiency,
  type WorkerSourceDefinition,
} from "../workerSources";

describe("worker sources", () => {
  it("supports new source efficiency maps and sums raw headcounts by resource", () => {
    const elves: WorkerSourceDefinition = {
      id: "elves",
      name: "Elves",
      production: "multiplier",
      capacity: { type: "resource", key: "population" },
      efficiency: {
        type: "fixed",
        base: 0.1,
        overrides: { wood: 1, science: 1 },
      },
    };
    const assignments = {
      workers: { ...emptyWorkerAssignments(), food: ExpNumber.fromNumber(2) },
      power: { ...emptyWorkerAssignments(), food: ExpNumber.fromNumber(3) },
      [elves.id]: {
        ...emptyWorkerAssignments(),
        wood: ExpNumber.fromNumber(4),
      },
    };

    expect(
      workerSourceEfficiency(elves, "wood", () => ExpNumber.ZERO).toNumber(),
    ).toBe(1);
    expect(
      workerSourceEfficiency(elves, "gold", () => ExpNumber.ZERO).toNumber(),
    ).toBe(0.1);
    const totals = sumWorkerAssignmentsByResource(assignments);
    expect(totals.food.toNumber()).toBe(5);
    expect(totals.wood.toNumber()).toBe(4);
    expect(totals.gold.isZero).toBe(true);
  });

  it("keeps race source definitions with zero capacity", () => {
    const state = new CivilizationState(
      undefined,
      undefined,
      { people: 10, powerPlant: 1, market: 1 },
    );
    const raceIds = ["elves", "dwarves", "goblins", "orcs"];
    const availableIds = state.getAvailableWorkerSources().map(({ id }) => id);

    for (const id of raceIds) {
      expect(state.getWorkerSourceCapacity(id).isZero).toBe(true);
      expect(state.getAvailableWorkers(id)).toBe(0);
      expect(availableIds).not.toContain(id);
      expect(
        state.assignWorkerFromSource(id, "wood", 1)
          .getWorkerSourceWorkerCount(id, "wood")
          .isZero,
      ).toBe(true);
    }
  });

  it("ties race source capacity to hidden race buildings", () => {
    const state = new CivilizationState(undefined, undefined, {
      elfSanctuary: 2,
      dwarfStronghold: 3,
      goblinBazaar: 4,
      orcWarcamp: 5,
    });
    const buildings = [
      ["elfSanctuary", "elves", 2],
      ["dwarfStronghold", "dwarves", 3],
      ["goblinBazaar", "goblins", 4],
      ["orcWarcamp", "orcs", 5],
    ] as const;

    for (const [building, source, capacity] of buildings) {
      expect(state.getWorkerSourceCapacity(source).toNumber()).toBe(capacity);
      expect(state.isBuildingAvailable(building)).toBe(false);
    }
  });

  it("caps Power assignments by plants and multiplies base output", () => {
    const state = new CivilizationState(
      emptyResourceAmounts(),
      emptyWorkerAssignments(),
      { people: 10, powerPlant: 2 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
    ).assignWorker("wood", 1);
    const assigned = state.assignWorkerFromSource("power", "wood", 3);

    expect(state.getWorkerSourceCapacity("power").toNumber()).toBe(2);
    expect(assigned.getWorkerSourceWorkerCount("power", "wood").toNumber()).toBe(
      2,
    );
    expect(assigned.getAvailableWorkers("power")).toBe(0);
    expect(assigned.getWorkerSourceEfficiency("power", "wood").toNumber()).toBe(
      0.1,
    );
    const powerFactor = assigned.getFactors("wood").multiplicative.find(
      ([source]) =>
        typeof source === "string"
          ? source === "Power workers"
          : source.label === "Power workers",
    );
    expect(powerFactor?.[1].toNumber()).toBeCloseTo(1.2, 9);
    expect(assigned.computeResourceRate("wood").toNumber()).toBeCloseTo(
      state.computeResourceRate("wood").toNumber() * 1.2,
      9,
    );
  });

  it("gates the plant at age5 and applies the research capacity multipliers", () => {
    const agesBeforeFive = ["age0", "age1", "age2", "age3", "age4"];
    const beforeAge5 = new CivilizationState(
      undefined,
      undefined,
      { people: 10 },
    );
    expect(beforeAge5.isBuildingAvailable("powerPlant")).toBe(false);

    const afterAge5 = new CivilizationState(
      undefined,
      undefined,
      { people: 10 },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agesBeforeFive,
    );
    expect(afterAge5.isBuildingAvailable("powerPlant")).toBe(true);
    expect(afterAge5.getBuildingMax("powerPlant").toNumber()).toBe(10);

    const researched = new CivilizationState(
      emptyResourceAmounts(),
      emptyWorkerAssignments(),
      { people: 10 },
      emptyResourceFactors(),
      {},
      0,
      [],
      [],
      [],
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ["electricity", "steam_engine"],
    );
    expect(researched.getBuildingMax("powerPlant").toNumber()).toBe(200);
  });

  it("uses the authored late-game costs", () => {
    const plant = buildingDefinitions.find(({ key }) => key === "powerPlant")!;

    expect(
      plant.costs.map(({ resource, base, factor, exponent }) => ({
        resource,
        base: base.toString(),
        factor,
        exponent,
      })),
    ).toEqual([
      { resource: "science", base: "1e150", factor: 10, exponent: 1 },
      { resource: "metalwork", base: "1e175", factor: 10, exponent: 1 },
    ]);
  });
});
