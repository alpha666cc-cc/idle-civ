export type BattleBalanceStatus = {
  readonly minSucceeds: boolean;
  readonly maxSucceeds: boolean;
};

export type EnemyCounts = ReadonlyMap<string, number>;

export type BattleBalanceSearchResult = {
  readonly found: boolean;
  readonly counts: EnemyCounts;
  readonly status: BattleBalanceStatus | undefined;
  readonly evaluations: number;
  readonly passes: number;
  readonly reason:
    | "target-found"
    | "budget-exhausted"
    | "no-target-found";
};

type Options = {
  readonly initialCounts: EnemyCounts;
  readonly evaluate: (counts: EnemyCounts) => BattleBalanceStatus;
  readonly maxEvaluations?: number;
  readonly maxPasses?: number;
  readonly maxCount?: number;
};

const targetStatus = (status: BattleBalanceStatus): boolean =>
  !status.minSucceeds && status.maxSucceeds;

const countKey = (counts: EnemyCounts): string =>
  [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([unitId, count]) => `${unitId}:${count}`)
    .join("|");

const scaleCounts = (
  counts: EnemyCounts,
  scale: number,
): Map<string, number> =>
  new Map(
    [...counts.entries()].map(([unitId, count]) => [
      unitId,
      Math.max(1, Math.round(count * scale)),
    ]),
  );

const withCount = (
  counts: EnemyCounts,
  unitId: string,
  count: number,
): Map<string, number> => {
  const next = new Map(counts);
  next.set(unitId, count);
  return next;
};

export const searchEnemyComposition = ({
  initialCounts,
  evaluate,
  maxEvaluations = 40,
  maxPasses = 4,
  maxCount = 1_000_000_000_000,
}: Options): BattleBalanceSearchResult => {
  const cache = new Map<string, BattleBalanceStatus>();
  let evaluations = 0;

  const evaluateCached = (
    counts: EnemyCounts,
  ): BattleBalanceStatus | undefined => {
    const key = countKey(counts);
    const cached = cache.get(key);
    if (cached) return cached;
    if (evaluations >= maxEvaluations) return undefined;
    const status = evaluate(counts);
    evaluations += 1;
    cache.set(key, status);
    return status;
  };

  const initialStatus = evaluateCached(initialCounts);
  if (!initialStatus) {
    return {
      found: false,
      counts: initialCounts,
      status: undefined,
      evaluations,
      passes: 0,
      reason: "budget-exhausted",
    };
  }
  if (targetStatus(initialStatus)) {
    return {
      found: true,
      counts: initialCounts,
      status: initialStatus,
      evaluations,
      passes: 0,
      reason: "target-found",
    };
  }

  let startCounts = new Map(initialCounts);
  let startStatus = initialStatus;

  let scale = 1;
  let scaleDirection = 0;
  if (startStatus.minSucceeds && startStatus.maxSucceeds) {
    scaleDirection = 1;
  } else if (!startStatus.minSucceeds && !startStatus.maxSucceeds) {
    scaleDirection = -1;
  }

  if (scaleDirection !== 0) {
    for (let index = 0; index < 10; index += 1) {
      scale = scaleDirection > 0 ? scale * 2 : scale / 2;
      const scaledCounts = scaleCounts(initialCounts, scale);
      const scaledStatus = evaluateCached(scaledCounts);
      if (!scaledStatus) break;
      startCounts = scaledCounts;
      startStatus = scaledStatus;
      if (targetStatus(scaledStatus)) {
        return {
          found: true,
          counts: scaledCounts,
          status: scaledStatus,
          evaluations,
          passes: 0,
          reason: "target-found",
        };
      }
      if (
        scaleDirection > 0 &&
        (!scaledStatus.minSucceeds && !scaledStatus.maxSucceeds)
      ) {
        break;
      }
      if (
        scaleDirection < 0 &&
        scaledStatus.minSucceeds &&
        scaledStatus.maxSucceeds
      ) {
        break;
      }
    }
  }

  const findTargetCount = (
    counts: EnemyCounts,
    unitId: string,
  ): number | undefined => {
    const low = 1;
    const high = Math.max(
      low,
      Math.floor(
        Math.min(
          maxCount,
          Math.max(
            low,
            (counts.get(unitId) ?? low) * 100,
          ),
        ),
      ),
    );
    const lowStatus = evaluateCached(withCount(counts, unitId, low));
    const highStatus = evaluateCached(withCount(counts, unitId, high));
    if (!lowStatus || !highStatus) return undefined;
    if (targetStatus(lowStatus)) return low;
    if (targetStatus(highStatus)) return high;

    let minFailCount: number | undefined;
    if (!lowStatus.minSucceeds) {
      minFailCount = low;
    } else if (highStatus.minSucceeds) {
      minFailCount = undefined;
    } else {
      let left = low;
      let right = high;
      while (left + 1 < right) {
        const middle = Math.floor((left + right) / 2);
        const status = evaluateCached(
          withCount(counts, unitId, middle),
        );
        if (!status) return undefined;
        if (status.minSucceeds) {
          left = middle;
        } else {
          right = middle;
        }
      }
      minFailCount = right;
    }

    let maxWinCount: number | undefined;
    if (!lowStatus.maxSucceeds) {
      maxWinCount = undefined;
    } else if (highStatus.maxSucceeds) {
      maxWinCount = high;
    } else {
      let left = low;
      let right = high;
      while (left + 1 < right) {
        const middle = Math.floor((left + right) / 2);
        const status = evaluateCached(
          withCount(counts, unitId, middle),
        );
        if (!status) return undefined;
        if (status.maxSucceeds) {
          left = middle;
        } else {
          right = middle;
        }
      }
      maxWinCount = left;
    }

    if (
      minFailCount === undefined ||
      maxWinCount === undefined ||
      minFailCount > maxWinCount
    ) {
      return undefined;
    }
    return minFailCount;
  };

  const coordinateSearch = (
    initial: EnemyCounts,
  ): BattleBalanceSearchResult => {
    let counts = new Map(initial);
    let status = evaluateCached(counts);
    let passes = 0;

    for (let pass = 0; pass < maxPasses; pass += 1) {
      passes = pass + 1;
      let changed = false;
      for (const unitId of [...counts.keys()].sort()) {
        if (!status) break;
        if (targetStatus(status)) {
          return {
            found: true,
            counts,
            status,
            evaluations,
            passes,
            reason: "target-found",
          };
        }
        const targetCount = findTargetCount(counts, unitId);
        if (targetCount === undefined) continue;
        const nextCounts = withCount(counts, unitId, targetCount);
        const nextStatus = evaluateCached(nextCounts);
        if (!nextStatus) break;
        if (nextStatus.minSucceeds !== status.minSucceeds ||
            nextStatus.maxSucceeds !== status.maxSucceeds ||
            nextCounts.get(unitId) !== counts.get(unitId)) {
          changed = true;
        }
        counts = nextCounts;
        status = nextStatus;
        if (targetStatus(status)) {
          return {
            found: true,
            counts,
            status,
            evaluations,
            passes,
            reason: "target-found",
          };
        }
      }
      if (!changed) break;
    }

    return {
      found: false,
      counts,
      status,
      evaluations,
      passes,
      reason:
        evaluations >= maxEvaluations
          ? "budget-exhausted"
          : "no-target-found",
    };
  };

  const scaledResult = coordinateSearch(startCounts);
  if (scaledResult.found) return scaledResult;
  if (evaluations >= maxEvaluations) return scaledResult;

  const initialResult = coordinateSearch(initialCounts);
  if (initialResult.found) return initialResult;
  return initialResult;
};
