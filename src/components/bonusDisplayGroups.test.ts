import { describe, expect, it } from "vitest";
import { buildingDefinitions } from "../game/buildings";
import { parseBonus } from "../game/bonus";
import { bonusEffectLabel } from "./gamepediaBonusDescription";
import {
  bonusDisplayNote,
  displayBonusForGroup,
  groupBonusesForDisplay,
} from "./bonusDisplayGroups";

describe("bonus display groups", () => {
  it("combines a unit-wide multiplier with an inverse tag exception", () => {
    const unitHealth = parseBonus(
      "attributeMultiplier",
      "unitAll.hp",
      100,
    );
    const infantryHealth = parseBonus(
      "attributeMultiplier",
      "tag.infantry.hp",
      0.01,
    );

    const groups = groupBonusesForDisplay([unitHealth, infantryHealth]);

    expect(groups).toEqual([
      {
        kind: "unitTagException",
        bonus: unitHealth,
        exceptions: [{ bonus: infantryHealth, tag: "infantry" }],
      },
    ]);
    expect(
      bonusDisplayNote(groups[0], (value) => String(value.toNumber())),
    ).toBe("except infantry");
  });

  it("summarizes matching building-cost bonuses for all but one building", () => {
    const bonuses = buildingDefinitions
      .filter(({ key }) => key !== "townHall")
      .map(({ key }) =>
        parseBonus("costReductionPercent", `${key}.costs.all`, 0.5),
      );
    const groups = groupBonusesForDisplay(bonuses);

    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe("buildingCostScope");
    if (groups[0].kind !== "buildingCostScope") {
      throw new Error("Expected a grouped building cost scope");
    }
    expect(groups[0].excludedBuildings.map(({ key }) => key)).toEqual([
      "townHall",
    ]);
    expect(displayBonusForGroup(groups[0]).destination).toBe(
      "allBuildings.costs.all",
    );
    expect(bonusDisplayNote(groups[0], (value) => value.toString())).toBe(
      "except Town Hall",
    );
  });

  it("shows a building-specific net when it offsets an all-buildings bonus", () => {
    const allBuildings = parseBonus(
      "costReductionFactor",
      "allBuildings.costs.all.factor",
      0.87,
    );
    const townHall = parseBonus(
      "costReductionFactor",
      "TownHall.costs.all.factor",
      1.15,
    );
    const groups = groupBonusesForDisplay([allBuildings, townHall]);

    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe("buildingCostException");
    expect(
      bonusDisplayNote(groups[0], (value) =>
        Number(value.toNumber().toFixed(4)).toString(),
      ),
    ).toBe("except Town Hall; net ^1.0005");
    const townHallBonus = displayBonusForGroup(groups[0], "townHall");
    expect(townHallBonus.destination).toBe("townHall.costs.all.factor");
    expect(townHallBonus.value.toNumber()).toBeCloseTo(1.0005, 10);
    expect(bonusEffectLabel(townHallBonus)).toBe(
      "Town Hall costs growth factor",
    );
  });

  it("leaves non-inverse unit stat modifiers separate", () => {
    const unitHealth = parseBonus(
      "attributeMultiplier",
      "unitAll.hp",
      100,
    );
    const infantryHealth = parseBonus(
      "attributeMultiplier",
      "tag.infantry.hp",
      0.02,
    );

    expect(groupBonusesForDisplay([unitHealth, infantryHealth])).toEqual([
      { kind: "single", bonus: unitHealth },
      { kind: "single", bonus: infantryHealth },
    ]);
  });
});
