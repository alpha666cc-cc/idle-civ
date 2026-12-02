import { describe, expect, it } from "vitest";
import {
  costTargetMatchesBuyable,
  expandBuildingAttributeDestination,
  isValidBonusDestination,
  normalizeBonusDestination,
  parseBonus,
  parseCostParameterTarget,
  parseBonusType,
} from "../bonus";
import { buildingDefinitions } from "../buildings";
import { CivilizationState } from "../civilizationState";
import { attributeDefinitions, type AttributeKey } from "../attributes";
import { encounterDefinitions } from "../encounters";
import { gamepedia } from "../gamepedia";

describe("bonus destination paths", () => {
  it("normalizes the requested target families to stable ids", () => {
    expect(normalizeBonusDestination("Market.costs.all")).toBe(
      "market.costs.all",
    );
    expect(normalizeBonusDestination("Farm.costs.wood")).toBe(
      "farm.costs.wood",
    );
    expect(normalizeBonusDestination("Market.power")).toBe("marketPower");
    expect(normalizeBonusDestination("TownHall.capacity")).toBe(
      "townHallCapacity",
    );
    expect(
      parseBonus("attributeMultiplier", "Market.power", 2).destination,
    ).toBe("marketPower");
    expect(
      normalizeBonusDestination("allProduction.worker.efficiency"),
    ).toBe("allProductionPerWorker");
    expect(normalizeBonusDestination("workerDiversity.Speed")).toBe(
      "workerDiversitySpeed",
    );
    expect(
      parseBonus("attributeFlat", "workerDiversity", 2).destination,
    ).toBe("workerDiversity");
    expect(
      parseBonus("attributeMultiplier", "workerDiversity.Speed", 4)
        .destination,
    ).toBe("workerDiversitySpeed");
    expect(
      normalizeBonusDestination("advancedProduction.worker.efficiency"),
    ).toBe("advancedProductionPerWorker");
    expect(
      normalizeBonusDestination("domain.Ground.costs.all.factor"),
    ).toBe("domain.ground.costs.all.factor");
    expect(normalizeBonusDestination("domain.Ground.attack")).toBe(
      "domain.ground.attack",
    );
    expect(normalizeBonusDestination("tag.Cavalry.costs.all")).toBe(
      "tag.cavalry.costs.all",
    );
    expect(
      normalizeBonusDestination("tag.AntiArmor.costs.all.factor"),
    ).toBe("tag.antiArmor.costs.all.factor");
    expect(normalizeBonusDestination("Wood.worker")).toBe(
      "woodProductionPerWorker",
    );
    expect(normalizeBonusDestination("Wood.worker.efficiency")).toBe(
      "woodProductionPerWorker",
    );
    expect(
      normalizeBonusDestination("allunits.costs.wood.factor"),
    ).toBe("allUnits.costs.wood.factor");
    expect(
      normalizeBonusDestination("productionBuilding.power"),
    ).toBe("buildingPower");
  });

  it("normalizes and validates building-group capacity and power paths", () => {
    const aliases = [
      ["ProductionBuildings", "productionBuildings"],
      ["civilBuildings", "civilBuildings"],
      ["basicProductionBuilding", "basicProductionBuildings"],
      ["basicProductionBuildings", "basicProductionBuildings"],
      ["advancedProductionBuildings", "advancedProductionBuildings"],
    ] as const;

    for (const [alias, group] of aliases) {
      for (const attribute of ["capacity", "power"]) {
        const destination = `${alias}.${attribute}`;
        expect(normalizeBonusDestination(destination)).toBe(
          `${group}.${attribute}`,
        );
        expect(isValidBonusDestination(destination)).toBe(true);
      }
    }

    expect(
      expandBuildingAttributeDestination("productionBuildings.capacity"),
    ).toEqual([
      "farmCapacity",
      "lumberYardCapacity",
      "quarryCapacity",
      "goldMineCapacity",
      "barracksCapacity",
      "universityCapacity",
      "smithyCapacity",
      "marketCapacity",
    ]);
    expect(
      expandBuildingAttributeDestination("civilBuildings.power"),
    ).toEqual(["housePower", "townHallPower"]);
    expect(
      expandBuildingAttributeDestination("basicProductionBuilding.capacity"),
    ).toEqual([
      "farmCapacity",
      "lumberYardCapacity",
      "quarryCapacity",
      "goldMineCapacity",
    ]);
    expect(
      expandBuildingAttributeDestination("advancedProductionBuildings.power"),
    ).toEqual([
      "barracksPower",
      "universityPower",
      "smithyPower",
      "marketPower",
    ]);
    expect(normalizeBonusDestination("productionBuilding.power")).toBe(
      "buildingPower",
    );
  });

  it("applies an advanced-production capacity group bonus to every member", () => {
    const encounter = encounterDefinitions.find(({ bonuses }) =>
      bonuses.some(
        ({ destination }) =>
          destination === "advancedProductionBuildings.capacity",
      ),
    );
    expect(encounter).toBeDefined();
    if (!encounter) return;

    const before = new CivilizationState();
    const after = before.defeatEncounter(encounter.key);
    for (const building of [
      "barracks",
      "university",
      "smithy",
      "market",
    ] as const) {
      expect(after.getBuildingMax(building).toNumber()).toBeCloseTo(
        before.getBuildingMax(building).toNumber() * 2,
        9,
      );
    }
  });

  it("links grouped capacity bonuses to each concrete capacity page", () => {
    const encounter = encounterDefinitions.find(({ bonuses }) =>
      bonuses.some(
        ({ destination }) =>
          destination === "advancedProductionBuildings.capacity",
      ),
    );
    expect(encounter).toBeDefined();
    if (!encounter) return;

    expect(gamepedia.require(encounter.key).relatedIds).toEqual(
      expect.arrayContaining([
        "barracksCapacity",
        "universityCapacity",
        "smithyCapacity",
        "marketCapacity",
      ]),
    );
  });

  it("applies a production-building power group bonus to each member", () => {
    const encounter = encounterDefinitions.find(({ bonuses }) =>
      bonuses.some(
        ({ destination }) =>
          destination === "advancedProductionBuildings.capacity",
      ),
    );
    expect(encounter).toBeDefined();
    if (!encounter) return;

    const originalBonusCount = encounter.bonuses.length;
    encounter.bonuses.push(
      parseBonus("attributeMultiplier", "ProductionBuildings.power", 2),
    );
    try {
      const state = new CivilizationState().defeatEncounter(encounter.key);
      for (const building of [
        "farm",
        "lumberYard",
        "quarry",
        "goldMine",
        "barracks",
        "university",
        "smithy",
        "market",
      ] as const) {
        expect(state.getAttributeValue(`${building}Power`).toNumber()).toBe(2);
      }
    } finally {
      encounter.bonuses.length = originalBonusCount;
    }
  });

  it("validates cost targets, groups, and field-scoped additions", () => {
    expect(isValidBonusDestination("Civilbuildings")).toBe(true);
    expect(isValidBonusDestination("workerDiversity")).toBe(true);
    expect(isValidBonusDestination("workerDiversity.Speed")).toBe(true);
    expect(isValidBonusDestination("offlineCap")).toBe(true);
    expect(() => parseBonusType("workerDiversity")).toThrow(
      "Unknown bonus type: workerDiversity",
    );
    expect(isValidBonusDestination("house.costs.stone.factor")).toBe(true);
    expect(isValidBonusDestination("all.costs.all.exponent")).toBe(true);
    expect(
      isValidBonusDestination("advancedProductionBuildings.costs.all.factor"),
    ).toBe(true);
    const productionBuildingCosts = parseCostParameterTarget(
      "productionBuildings.costs.all.factor",
    );
    expect(productionBuildingCosts).toEqual({
      buyable: "productionBuildings",
      resource: "all",
      field: "factor",
    });
    expect(
      costTargetMatchesBuyable(productionBuildingCosts!, "farm"),
    ).toBe(true);
    expect(
      costTargetMatchesBuyable(productionBuildingCosts!, "market"),
    ).toBe(true);
    expect(
      costTargetMatchesBuyable(productionBuildingCosts!, "house"),
    ).toBe(false);
    expect(isValidBonusDestination("domain.ground.costs.all.factor")).toBe(
      true,
    );
    expect(isValidBonusDestination("domain.ground.attack")).toBe(true);
    expect(isValidBonusDestination("tag.cavalry.costs.all")).toBe(true);
    expect(isValidBonusDestination("tag.antiArmor.costs.all.factor")).toBe(
      true,
    );
    expect(isValidBonusDestination("Market.factor")).toBe(false);
    expect(isValidBonusDestination("Market.exponent")).toBe(false);
    expect(isValidBonusDestination("farm.costs.notAResource.factor")).toBe(
      false,
    );
    expect(
      parseBonus(
        "attributeFlat",
        "all.costs.all.exponent",
        0.01,
      ).destination,
    ).toBe("all.costs.all.exponent");
    expect(() =>
      parseBonus("attributeFlat", "Market.costs.all", 1),
    ).toThrow("Flat cost bonuses require a cost field target");
    expect(() =>
      parseBonusType("costParameterAdd"),
    ).toThrow("Unknown bonus type: costParameterAdd");
  });

  it("declares power mode for every building effect and bonus", () => {
    for (const building of buildingDefinitions) {
      for (const entries of Object.values(building.effects)) {
        for (const effect of entries ?? []) {
          expect(["none", "multiply", "exponent"]).toContain(effect.power);
        }
      }
    }
  });

  it("preserves capacity grants that do not scale with building power", () => {
    const house = buildingDefinitions.find(b => b.key === "house");
    const townHall = buildingDefinitions.find(b => b.key === "townHall");

    const houseCapacity = house?.effects.capacityProvided?.[0];
    const townHallCapacity = townHall?.effects.capacityProvided?.[0];

    expect(houseCapacity?.power).toBe("none");
    expect(townHallCapacity?.power).toBe("none");

    const barracksCapacity = townHall?.effects.capacityProvided?.find(
      (e) => e.building === "barracks",
    );
    expect(barracksCapacity?.power).toBe("none");
  });

  it("matches the cost resource and buyable scope", () => {
    const target = parseCostParameterTarget(
      "allUnits.costs.wood.factor",
    );
    expect(target).toEqual({
      buyable: "allUnits",
      resource: "wood",
      field: "factor",
    });
    expect(costTargetMatchesBuyable(target!, "warrior")).toBe(true);
    expect(costTargetMatchesBuyable(target!, "farm")).toBe(false);

    const groundTarget = parseCostParameterTarget(
      "domain.ground.costs.all.factor",
    );
    const infantryTarget = parseCostParameterTarget(
      "tag.infantry.costs.all",
    );
    const antiArmorTarget = parseCostParameterTarget(
      "tag.antiArmor.costs.all.factor",
    );
    expect(costTargetMatchesBuyable(groundTarget!, "warrior")).toBe(true);
    expect(costTargetMatchesBuyable(infantryTarget!, "warrior")).toBe(true);
    expect(costTargetMatchesBuyable(infantryTarget!, "slinger")).toBe(false);
    expect(costTargetMatchesBuyable(antiArmorTarget!, "spearman_bronze")).toBe(
      true,
    );
    expect(costTargetMatchesBuyable(antiArmorTarget!, "warrior")).toBe(false);
  });

  it("buildings with explicit power get power attributes registered", () => {
    const house = buildingDefinitions.find(b => b.key === "house");
    const townHall = buildingDefinitions.find(b => b.key === "townHall");

    expect(house?.power?.toString()).toBe("0");
    expect(townHall?.power?.toString()).toBe("0");

    const housePowerAttr = attributeDefinitions.find(
      (a) => a.key === ("housePower" as AttributeKey),
    );
    const townHallPowerAttr = attributeDefinitions.find(
      (a) => a.key === ("townHallPower" as AttributeKey),
    );

    expect(housePowerAttr).toBeDefined();
    expect(townHallPowerAttr).toBeDefined();
    expect(housePowerAttr?.family).toBe("derived");
    expect(townHallPowerAttr?.family).toBe("derived");
  });

  it("house and townhall have no production effects even with power", () => {
    const house = buildingDefinitions.find(b => b.key === "house");
    const townHall = buildingDefinitions.find(b => b.key === "townHall");

    // These buildings only provide capacity, not production
    expect(house?.effects.additiveMultiplier).toBeUndefined();
    expect(house?.effects.resourceProduction).toBeUndefined();
    expect(townHall?.effects.additiveMultiplier).toBeUndefined();
    expect(townHall?.effects.resourceProduction).toBeUndefined();

    // Power alone without effects doesn't boost production
    expect(house?.effects.capacityProvided).toBeDefined();
    expect(townHall?.effects.capacityProvided).toBeDefined();
  });
});
