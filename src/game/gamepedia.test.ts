import { describe, expect, it } from "vitest";
import type { Bonus } from "./bonus";
import {
  gamepedia,
  type GamepediaEntry,
} from "./gamepedia";
import {
  parseUnitStatTarget,
  unitDefinitions,
  unitMatchesStatTarget,
} from "./units";

describe("Gamepedia worker-efficiency relations", () => {
  it("links House and Town Hall bonuses to the affected efficiency stats", () => {
    const basicStats = [
      "foodProductionPerWorker",
      "woodProductionPerWorker",
      "stoneProductionPerWorker",
      "goldProductionPerWorker",
    ];
    const advancedStats = [
      "militaryProductionPerWorker",
      "scienceProductionPerWorker",
      "metalworkProductionPerWorker",
      "tradeProductionPerWorker",
    ];

    for (const statId of basicStats) {
      expect(gamepedia.require("house").relatedIds).toContain(statId);
      expect(gamepedia.require(statId).relatedIds).toContain("house");
    }

    for (const statId of advancedStats) {
      expect(gamepedia.require("townHall").relatedIds).toContain(statId);
      expect(gamepedia.require(statId).relatedIds).toContain("townHall");
    }
  });
});

describe("unlock-hidden building discovery", () => {
  it("respects each building's Gamepedia visibility setting", () => {
    const powerPlant = gamepedia.require("powerPlant").object;
    expect(powerPlant.seen).toBe(false);
    expect(
      gamepedia.visible().some(({ object }) => object.id === "powerPlant"),
    ).toBe(false);

    for (const id of [
      "elfSanctuary",
      "dwarfStronghold",
      "goblinBazaar",
      "orcWarcamp",
    ]) {
      expect(gamepedia.require(id).object.seen).toBe(true);
      expect(gamepedia.visible().some(({ object }) => object.id === id)).toBe(
        true,
      );
    }
  });
});

describe("Gamepedia unit stat bonus relations", () => {
  it("links units to research, battle, and other stat bonus sources", () => {
    const sources = gamepedia.all().filter(({ category }) =>
      ["achievement", "age", "combat", "research", "upgrade"].includes(
        category,
      ),
    );
    const scopes = new Set<string>();
    const sourceCategories = new Set<string>();

    for (const source of sources) {
      const bonuses =
        (source.object as GamepediaEntry["object"] & {
          bonuses?: readonly Bonus[];
        }).bonuses ?? [];

      for (const bonus of bonuses) {
        const target = parseUnitStatTarget(String(bonus.destination));
        if (!target) continue;

        scopes.add(target.scope);
        sourceCategories.add(source.category);
        const matchingUnits = unitDefinitions.filter((unit) =>
          unitMatchesStatTarget(unit, target),
        );

        for (const unit of matchingUnits) {
          expect(source.relatedIds, source.object.id).toContain(unit.key);
          expect(
            gamepedia.require(unit.key).relatedIds,
            unit.key,
          ).toContain(source.object.id);
        }
      }
    }

    expect(scopes).toContain("all");
    expect(scopes).toContain("tag");
    expect(scopes).toContain("domain");
    expect(sourceCategories).toContain("research");
    expect(sourceCategories).toContain("combat");
  });
});
