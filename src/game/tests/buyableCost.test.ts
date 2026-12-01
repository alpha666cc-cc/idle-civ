import { describe, expect, it } from "vitest";
import type { CostReductions } from "../bonus";
import type { BuildingCost } from "../buildings";
import { calculateCostSeries, type CostParameters } from "../buyableCost";
import { ExpNumber } from "../expNumber";

const maximumUnitPurchase = 1_000_000;

const findLinearCrossoverByScan = (
  factor: number,
  exponent: number,
): number => {
  const curve = (count: number): number =>
    factor ** (count ** exponent - 1);
  const linear = (count: number): number =>
    1 + (factor * (count - 1)) / 25;
  const staysOnLinearFloor = (count: number): boolean =>
    curve(count) - curve(count - 1) <= linear(count);
  let count = 1;
  while (count < maximumUnitPurchase && staysOnLinearFloor(count)) count += 1;
  if (count === maximumUnitPurchase && staysOnLinearFloor(count)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return count - 1;
};

const reductions: CostReductions = {
  base: ExpNumber.ONE,
  factor: ExpNumber.ONE,
  percent: ExpNumber.ONE,
  flat: ExpNumber.ZERO,
};

const expectedCost = (
  unitBase: ExpNumber,
  unitFactor: ExpNumber,
  exponent: number,
  crossover: number,
  owned: number,
  count: number,
): ExpNumber => {
  const slope = unitBase.mul(unitFactor).div(ExpNumber.fromNumber(25));
  const linearSum = (n: number): ExpNumber =>
    unitBase
      .mul(ExpNumber.fromNumber(n))
      .add(slope.mul(ExpNumber.fromNumber((n * (n - 1)) / 2)));
  const exponentCurve = (n: number): ExpNumber =>
    unitBase.mul(unitFactor.pow(n ** exponent - 1));
  const cumulative = (n: number): ExpNumber =>
    n <= crossover
      ? linearSum(n)
      : linearSum(crossover).add(
          exponentCurve(n).sub(exponentCurve(crossover)),
        );
  return cumulative(owned + count).sub(cumulative(owned)).ceil();
};

describe("buyable cost curve crossover", () => {
  it.each([
    [1.01, 0.5],
    [1.1, 0.5],
    [1.6, 0.5],
    [2, 0.5],
    [2.5, 0.5],
    [3, 0.5],
    [5, 0.5],
    [8, 0.5],
    [15, 0.5],
    [2.5, 0.75],
    [2.5, 1],
  ])(
    "matches a linear scan for factor %s and exponent %s",
    (factor, exponent) => {
      const unitBase = ExpNumber.fromNumber(100);
      const unitFactor = ExpNumber.fromNumber(factor);
      const crossover = findLinearCrossoverByScan(factor, exponent);
      const owned =
        crossover === Number.MAX_SAFE_INTEGER
          ? maximumUnitPurchase - 1
          : Math.max(0, crossover - 1);
      const count = 2;
      const cost: BuildingCost = {
        resource: "food",
        base: unitBase,
        factor,
        exponent,
      };
      const parameters: CostParameters = {
        cost,
        unitBase,
        unitFactor,
        reductions,
      };

      const actual = calculateCostSeries(
        [parameters],
        ExpNumber.fromNumber(owned),
        count,
      )[0].base;

      expect(
        actual.eq(
          expectedCost(
            unitBase,
            unitFactor,
            exponent,
            crossover,
            owned,
            count,
          ),
        ),
      ).toBe(true);
    },
  );

  it("keeps the linear floor beyond one million when the curve stays below it", () => {
    const unitBase = ExpNumber.fromNumber(100);
    const unitFactor = ExpNumber.fromNumber(1.01);
    const count = 1_000_001;
    const cost: BuildingCost = {
      resource: "food",
      base: unitBase,
      factor: 1.01,
      exponent: 0.5,
    };
    const parameters: CostParameters = {
      cost,
      unitBase,
      unitFactor,
      reductions,
    };
    const slope = unitBase.mul(unitFactor).div(ExpNumber.fromNumber(25));
    const expected = unitBase
      .mul(ExpNumber.fromNumber(count))
      .add(
        slope.mul(
          ExpNumber.fromNumber((count * (count - 1)) / 2),
        ),
      )
      .ceil();

    const actual = calculateCostSeries(
      [parameters],
      ExpNumber.ZERO,
      count,
    )[0].base;

    expect(actual.div(expected).toNumber()).toBeCloseTo(1, 12);
  });

  it("prices counts above the JavaScript safe-integer range", () => {
    const unitBase = ExpNumber.fromNumber(10);
    const unitFactor = ExpNumber.fromNumber(2);
    const parameters: CostParameters = {
      cost: {
        resource: "food",
        base: unitBase,
        factor: 2,
        exponent: 0.5,
      },
      unitBase,
      unitFactor,
      reductions,
    };

    const cost = calculateCostSeries(
      [parameters],
      ExpNumber.ZERO,
      ExpNumber.from("1e20"),
    )[0].base;

    expect(cost.isFinite).toBe(true);
    expect(cost.exponent).toBeGreaterThan(1_000_000_000);
  });
});
