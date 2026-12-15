import { describe, expect, it } from "vitest";
import {
  searchEnemyComposition,
  type EnemyCounts,
} from "../battleBalanceSearch";

describe("battle balance composition search", () => {
  it("finds independent unit counts instead of preserving a fixed ratio", () => {
    const evaluate = (counts: EnemyCounts) => {
      const a = counts.get("a") ?? 0;
      const b = counts.get("b") ?? 0;
      return {
        minSucceeds: a <= 10 || b >= 2,
        maxSucceeds: a <= 20 || b >= 2,
      };
    };

    const result = searchEnemyComposition({
      initialCounts: new Map([["a", 1], ["b", 1]]),
      evaluate,
      maxEvaluations: 30,
      maxPasses: 2,
      maxCount: 100,
    });

    expect(result.found).toBe(true);
    expect(result.counts.get("a")).toBeGreaterThan(10);
    expect(result.counts.get("b")).toBe(1);
  });

  it("reports when no target composition exists within the budget", () => {
    const result = searchEnemyComposition({
      initialCounts: new Map([["a", 1]]),
      evaluate: () => ({ minSucceeds: true, maxSucceeds: true }),
      maxEvaluations: 10,
      maxPasses: 2,
      maxCount: 100,
    });

    expect(result.found).toBe(false);
  });
});
