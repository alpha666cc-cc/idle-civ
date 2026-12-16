import type { CostReductions } from "./bonus";
import type { BuildingCost } from "./buildings";
import { ExpNumber } from "./expNumber";

export type CostParameters = {
  readonly cost: BuildingCost;
  readonly unitBase: ExpNumber;
  readonly unitFactor: ExpNumber;
  readonly reductions: CostReductions;
};

const maximumCount = Number.MAX_SAFE_INTEGER;
const flatClampWindow = 256;

const linearSlope = (unitBase: ExpNumber, unitFactor: ExpNumber): ExpNumber =>
  unitBase.mul(unitFactor).div(ExpNumber.fromNumber(25));

const exponentCurve = (
  unitBase: ExpNumber,
  unitFactor: ExpNumber,
  n: number | ExpNumber,
  exponent: number,
): ExpNumber => {
  const factorPower =
    typeof n === "number"
      ? ExpNumber.fromNumber(Math.pow(n, exponent) - 1)
      : n.pow(exponent).sub(ExpNumber.ONE);
  return unitBase.mul(unitFactor.pow(factorPower));
};

const cumulativeCostAt = (
  parameter: CostParameters,
  count: ExpNumber,
): ExpNumber => {
  const { cost, unitBase, unitFactor } = parameter;
  if (unitBase.isZero || !count.gt(ExpNumber.ZERO)) return ExpNumber.ZERO;
  const { crossoverNumber, linearAtCrossover, expAtCrossover } =
    cachedCrossover(unitBase, unitFactor, cost.exponent);
  if (count.lte(crossoverNumber)) {
    const n = count.toNumber();
    const slope = linearSlope(unitBase, unitFactor);
    return unitBase
      .mul(count)
      .add(slope.mul(ExpNumber.fromNumber((n * (n - 1)) / 2)));
  }
  return linearAtCrossover.add(
    exponentCurve(unitBase, unitFactor, count, cost.exponent).sub(
      expAtCrossover,
    ),
  );
};

const crossoverToExponentCurve = (
  unitBase: ExpNumber,
  unitFactor: ExpNumber,
  exponent: number,
): number => {
  const slope = linearSlope(unitBase, unitFactor);
  const linear = (k: number): ExpNumber =>
    unitBase.add(slope.mul(ExpNumber.fromNumber(k - 1)));
  const curvePrice = (k: number): ExpNumber =>
    exponentCurve(unitBase, unitFactor, k, exponent).sub(
      exponentCurve(unitBase, unitFactor, k - 1, exponent),
    );
  const staysOnLinearFloor = (k: number): boolean =>
    curvePrice(k).lte(linear(k));

  let low = 0;
  let high = 1;
  // The marginal curve crosses the linear floor once; bracket it before
  // binary-searching rather than rescanning the prefix for every price probe.
  while (high < maximumCount && staysOnLinearFloor(high)) {
    low = high;
    high = Math.min(high * 2, maximumCount);
  }
  if (high === maximumCount && staysOnLinearFloor(high)) {
    return maximumCount;
  }

  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (staysOnLinearFloor(middle)) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
};

type CrossoverEntry = {
  crossover: number;
  crossoverNumber: ExpNumber;
  linearAtCrossover: ExpNumber;
  expAtCrossover: ExpNumber;
};
const crossoverCache = new Map<string, CrossoverEntry>();
const MAX_CROSSOVER_CACHE = 4096;

const cachedCrossover = (
  unitBase: ExpNumber,
  unitFactor: ExpNumber,
  exponent: number,
): CrossoverEntry => {
  const key = `${unitBase.mantissa}:${unitBase.exponent}:${unitFactor.mantissa}:${unitFactor.exponent}:${exponent}`;
  const hit = crossoverCache.get(key);
  if (hit !== undefined) return hit;
  const crossover = crossoverToExponentCurve(unitBase, unitFactor, exponent);
  const crossoverNumber = ExpNumber.fromNumber(crossover);
  const slope = linearSlope(unitBase, unitFactor);
  const linearAtCrossover = unitBase
    .mul(crossoverNumber)
    .add(slope.mul(ExpNumber.fromNumber((crossover * (crossover - 1)) / 2)));
  const expAtCrossover = exponentCurve(
    unitBase,
    unitFactor,
    crossoverNumber,
    exponent,
  );
  const entry = {
    crossover,
    crossoverNumber,
    linearAtCrossover,
    expAtCrossover,
  };
  if (crossoverCache.size >= MAX_CROSSOVER_CACHE) {
    crossoverCache.clear();
  }
  crossoverCache.set(key, entry);
  return entry;
};

/**
 * Cumulative cost of count units starting at alreadyBuilt, with the same
 * per-unit reductions and piecewise curve used by CivilizationState.
 */
export const calculateCostSeries = (
  parameters: readonly CostParameters[],
  alreadyBuilt: ExpNumber,
  count: number | ExpNumber,
): BuildingCost[] => {
  const owned = alreadyBuilt;
  const requested = ExpNumber.max(
    ExpNumber.ZERO,
    count instanceof ExpNumber ? count : ExpNumber.fromNumber(count),
  );
  const one = ExpNumber.ONE;
  return parameters.map(({ cost, unitBase, unitFactor, reductions }) => {
    const exponent = cost.exponent;
    if (!requested.gt(ExpNumber.ZERO)) {
      return { ...cost, base: ExpNumber.ZERO };
    }
    const {
      crossoverNumber,
      linearAtCrossover,
      expAtCrossover,
    } = cachedCrossover(unitBase, unitFactor, exponent);
    const slope = linearSlope(unitBase, unitFactor);
    const linearSum = (n: number): ExpNumber =>
      unitBase
        .mul(ExpNumber.fromNumber(n))
        .add(slope.mul(ExpNumber.fromNumber((n * (n - 1)) / 2)));
    const cumulative = (n: ExpNumber): ExpNumber =>
      n.lte(crossoverNumber)
        ? linearSum(n.toNumber())
        : linearAtCrossover.add(
            exponentCurve(unitBase, unitFactor, n, exponent).sub(
              expAtCrossover,
            ),
          );
    const unitPrice = (n: ExpNumber): ExpNumber =>
      cumulative(n)
        .sub(cumulative(n.sub(one)))
        .mul(reductions.percent);
    let clamped = 0;
    if (reductions.flat.gt(ExpNumber.ZERO)) {
      while (
        clamped < flatClampWindow &&
        ExpNumber.fromNumber(clamped).lt(requested)
      ) {
        if (
          unitPrice(owned.add(ExpNumber.fromNumber(clamped + 1))).gt(
            reductions.flat,
          )
        ) {
          break;
        }
        clamped += 1;
      }
    }
    const clampedCount = ExpNumber.fromNumber(clamped);
    const remaining = requested.sub(clampedCount);
    const gross = cumulative(owned.add(requested))
      .sub(cumulative(owned.add(clampedCount)))
      .mul(reductions.percent);
    const payable = ExpNumber.max(
      ExpNumber.ZERO,
      gross.sub(reductions.flat.mul(remaining)),
    );
    const floored = payable.floor();
    const snapped = payable
      .sub(floored)
      .lte(
        ExpNumber.max(payable, ExpNumber.ONE).mul(ExpNumber.fromNumber(1e-9)),
      )
      ? floored
      : payable;
    return { ...cost, base: snapped.ceil() };
  });
};

const maxCountBySearch = (
  canAfford: (count: number) => boolean,
  upperBound: number,
): number => {
  if (upperBound <= 0) return 0;
  if (upperBound === 1) return canAfford(1) ? 1 : 0;
  if (!canAfford(1)) return 0;
  let low = 1;
  let high = Math.min(2, upperBound);
  while (high < upperBound && canAfford(high)) {
    low = high;
    high = Math.min(high * 2, upperBound);
  }
  if (canAfford(high)) return high;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (canAfford(middle)) low = middle;
    else high = middle;
  }
  return low;
};

const inverseCumulativeCost = (
  parameter: CostParameters,
  target: ExpNumber,
): number | undefined => {
  const { cost, unitBase, unitFactor } = parameter;
  if (
    !unitBase.gt(ExpNumber.ZERO) ||
    !unitFactor.gt(ExpNumber.ONE) ||
    !Number.isFinite(cost.exponent) ||
    cost.exponent <= 0
  ) {
    return undefined;
  }

  const { linearAtCrossover, expAtCrossover } = cachedCrossover(
    unitBase,
    unitFactor,
    cost.exponent,
  );
  if (target.lte(linearAtCrossover)) {
    const ratio = target.div(unitBase).toNumber();
    const factor = unitFactor.toNumber();
    if (!Number.isFinite(ratio) || !Number.isFinite(factor)) return undefined;
    const slopeRatio = factor / 25;
    const linearCoefficient = 1 - slopeRatio / 2;
    const discriminant =
      linearCoefficient ** 2 + 2 * slopeRatio * ratio;
    if (!Number.isFinite(discriminant) || discriminant < 0) return undefined;
    return (2 * ratio) / (Math.sqrt(discriminant) + linearCoefficient);
  }

  const curveTarget = target.sub(linearAtCrossover).add(expAtCrossover);
  const logFactor = unitFactor.log10();
  const logCurveRatio = curveTarget.div(unitBase).log10();
  const curvePower = 1 + logCurveRatio / logFactor;
  const count = Math.pow(curvePower, 1 / cost.exponent);
  return Number.isFinite(count) ? count : undefined;
};

/**
 * Maximum count affordable from the current resource balances. The usual
 * exponential series is inverted directly; flat reductions and precision-edge
 * cases retain an exact search against the shared cost-series evaluator.
 */
export const maxAffordableCostSeriesCount = (
  parameters: readonly CostParameters[],
  alreadyBuilt: ExpNumber,
  resources: Readonly<Record<string, ExpNumber>>,
  upperBound: number,
): number => {
  if (upperBound <= 0) return 0;
  let affordable = Math.floor(upperBound);

  for (const parameter of parameters) {
    const budget = resources[parameter.cost.resource] ?? ExpNumber.ZERO;
    const canAfford = (count: number): boolean =>
      calculateCostSeries([parameter], alreadyBuilt, count)[0].base.lte(
        budget,
      );
    if (canAfford(affordable)) continue;
    if (!canAfford(1)) return 0;

    const { reductions } = parameter;
    if (
      !reductions.flat.isZero ||
      reductions.percent.isZero ||
      !Number.isSafeInteger(alreadyBuilt.toNumber()) ||
      !Number.isSafeInteger(alreadyBuilt.toNumber() + affordable)
    ) {
      affordable = Math.min(
        affordable,
        maxCountBySearch(canAfford, affordable),
      );
      continue;
    }

    const target = cumulativeCostAt(parameter, alreadyBuilt).add(
      budget.div(reductions.percent),
    );
    const total = inverseCumulativeCost(parameter, target);
    if (total === undefined) {
      affordable = Math.min(
        affordable,
        maxCountBySearch(canAfford, affordable),
      );
      continue;
    }

    let candidate = Math.max(
      0,
      Math.min(affordable, Math.floor(total - alreadyBuilt.toNumber())),
    );
    let corrections = 0;
    while (candidate > 0 && !canAfford(candidate) && corrections < 8) {
      candidate -= 1;
      corrections += 1;
    }
    while (
      candidate < affordable &&
      canAfford(candidate + 1) &&
      corrections < 8
    ) {
      candidate += 1;
      corrections += 1;
    }
    if (
      (candidate > 0 && !canAfford(candidate)) ||
      (candidate < affordable && canAfford(candidate + 1))
    ) {
      candidate = maxCountBySearch(canAfford, affordable);
    }
    affordable = Math.min(affordable, candidate);
  }

  return affordable;
};
