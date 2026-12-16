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

const easyStatus = (status: BattleBalanceStatus): boolean =>
  status.minSucceeds && status.maxSucceeds;

const hardStatus = (status: BattleBalanceStatus): boolean =>
  !status.minSucceeds && !status.maxSucceeds;

const countKey = (counts: EnemyCounts): string =>
  [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([unitId, count]) => `${unitId}:${count}`)
    .join("|");

const scaleCounts = (
  counts: EnemyCounts,
  scale: number,
  maxCount: number,
): Map<string, number> =>
  new Map(
    [...counts.entries()].map(([unitId, count]) => [
      unitId,
      Math.min(maxCount, Math.max(1, Math.round(count * scale))),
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

const getSearchReason = (
  evaluations: number,
  maxEvaluations: number | undefined,
): BattleBalanceSearchResult["reason"] =>
  maxEvaluations !== undefined && evaluations >= maxEvaluations
    ? "budget-exhausted"
    : "no-target-found";

export const searchEnemyComposition = ({
  initialCounts,
  evaluate,
  maxEvaluations,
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
    if (
      maxEvaluations !== undefined &&
      evaluations >= maxEvaluations
    ) {
      return undefined;
    }
    const status = evaluate(counts);
    evaluations += 1;
    cache.set(key, status);
    return status;
  };

  const result = (
    found: boolean,
    counts: EnemyCounts,
    status: BattleBalanceStatus | undefined,
    passes: number,
  ): BattleBalanceSearchResult => ({
    found,
    counts,
    status,
    evaluations,
    passes,
    reason: found
      ? "target-found"
      : getSearchReason(evaluations, maxEvaluations),
  });

  const initialStatus = evaluateCached(initialCounts);
  if (!initialStatus) {
    return result(false, initialCounts, undefined, 0);
  }
  if (targetStatus(initialStatus)) {
    return result(true, initialCounts, initialStatus, 0);
  }

  let seedCounts: EnemyCounts = initialCounts;
  let seedStatus = initialStatus;

  const findScaledTarget = (): {
    readonly counts: EnemyCounts;
    readonly status: BattleBalanceStatus;
  } | undefined => {
    if (!easyStatus(initialStatus) && !hardStatus(initialStatus)) {
      return undefined;
    }

    let easyScale = easyStatus(initialStatus) ? 1 : undefined;
    let hardScale = hardStatus(initialStatus) ? 1 : undefined;
    let scale = 1;
    let previousCounts: EnemyCounts = initialCounts;

    for (let step = 0; step < 64; step += 1) {
      if (easyStatus(initialStatus)) {
        scale *= 2;
      } else {
        scale /= 2;
      }

      const counts = scaleCounts(initialCounts, scale, maxCount);
      if (countKey(counts) === countKey(previousCounts)) break;
      const status = evaluateCached(counts);
      if (!status) return undefined;
      if (targetStatus(status)) return { counts, status };
      if (easyStatus(status)) {
        easyScale = scale;
        if (hardScale !== undefined) break;
      } else if (hardStatus(status)) {
        hardScale = scale;
        if (easyScale !== undefined) break;
      } else {
        seedCounts = counts;
        seedStatus = status;
        return undefined;
      }
      previousCounts = counts;
    }

    if (easyScale === undefined || hardScale === undefined) {
      return undefined;
    }

    let lowScale: number = easyScale;
    let highScale: number = hardScale;
    let easyCounts = scaleCounts(initialCounts, lowScale, maxCount);
    let hardCounts = scaleCounts(initialCounts, highScale, maxCount);
    let easy = evaluateCached(easyCounts);
    let hard = evaluateCached(hardCounts);
    if (!easy || !hard) return undefined;

    while (
      countKey(easyCounts) !== countKey(hardCounts)
    ) {
      const middleScale: number = (lowScale + highScale) / 2;
      const middleCounts = scaleCounts(
        initialCounts,
        middleScale,
        maxCount,
      );
      if (
        countKey(middleCounts) === countKey(easyCounts) ||
        countKey(middleCounts) === countKey(hardCounts)
      ) {
        break;
      }
      const status = evaluateCached(middleCounts);
      if (!status) return undefined;
      if (targetStatus(status)) {
        return { counts: middleCounts, status };
      }
      if (easyStatus(status)) {
        lowScale = middleScale;
        easyCounts = middleCounts;
        easy = status;
      } else if (hardStatus(status)) {
        highScale = middleScale;
        hardCounts = middleCounts;
        hard = status;
      } else {
        seedCounts = middleCounts;
        seedStatus = status;
        return undefined;
      }
    }

    seedCounts = hardCounts;
    seedStatus = hard;
    return undefined;
  };

  const scaledTarget = findScaledTarget();
  if (scaledTarget) {
    return result(true, scaledTarget.counts, scaledTarget.status, 0);
  }

  const findTargetCount = (
    counts: EnemyCounts,
    unitId: string,
  ): number | undefined => {
    let low = 1;
    let lowStatus = evaluateCached(withCount(counts, unitId, low));
    if (!lowStatus) return undefined;
    if (targetStatus(lowStatus)) return low;

    let high = Math.max(low, Math.floor(counts.get(unitId) ?? low));
    let highStatus = evaluateCached(withCount(counts, unitId, high));
    if (!highStatus) return undefined;
    if (targetStatus(highStatus)) return high;

    if (easyStatus(lowStatus) && easyStatus(highStatus)) {
      low = high;
      lowStatus = highStatus;
      while (high < maxCount) {
        high = Math.min(maxCount, high * 2);
        highStatus = evaluateCached(withCount(counts, unitId, high));
        if (!highStatus) return undefined;
        if (targetStatus(highStatus)) return high;
        if (!easyStatus(highStatus)) break;
        low = high;
        lowStatus = highStatus;
      }
    }

    if (!easyStatus(lowStatus) || !hardStatus(highStatus)) {
      return undefined;
    }

    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      const status = evaluateCached(withCount(counts, unitId, middle));
      if (!status) return undefined;
      if (targetStatus(status)) return middle;
      if (easyStatus(status)) {
        low = middle;
        lowStatus = status;
      } else if (hardStatus(status)) {
        high = middle;
        highStatus = status;
      } else {
        return undefined;
      }
    }
    return undefined;
  };

  const coordinateSearch = (
    initial: EnemyCounts,
    initialResult: BattleBalanceStatus,
  ): BattleBalanceSearchResult => {
    let counts = new Map(initial);
    let status: BattleBalanceStatus | undefined = initialResult;
    let passes = 0;

    for (let pass = 0; pass < maxPasses; pass += 1) {
      passes = pass + 1;
      let changed = false;
      for (const unitId of [...counts.keys()].sort()) {
        if (!status) break;
        const targetCount = findTargetCount(counts, unitId);
        if (targetCount === undefined) continue;
        const nextCounts = withCount(counts, unitId, targetCount);
        const nextStatus = evaluateCached(nextCounts);
        if (!nextStatus) break;
        if (
          nextStatus.minSucceeds !== status.minSucceeds ||
          nextStatus.maxSucceeds !== status.maxSucceeds ||
          nextCounts.get(unitId) !== counts.get(unitId)
        ) {
          changed = true;
        }
        counts = nextCounts;
        status = nextStatus;
        if (status && targetStatus(status)) {
          return result(true, counts, status, passes);
        }
      }
      if (targetStatus(status)) {
        return result(true, counts, status, passes);
      }
      if (!changed) break;
    }

    return result(false, counts, status, passes);
  };

  const seedResult = coordinateSearch(seedCounts, seedStatus);
  if (seedResult.found) return seedResult;
  if (
    countKey(seedCounts) !== countKey(initialCounts) &&
    (maxEvaluations === undefined || evaluations < maxEvaluations)
  ) {
    return coordinateSearch(initialCounts, initialStatus);
  }
  return seedResult;
};
