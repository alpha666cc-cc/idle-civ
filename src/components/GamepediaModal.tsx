import { Fragment, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Building2,
  ChartColumn,
  Coins,
  Leaf,
  Pickaxe,
  Search,
  Sparkles,
  Swords,
  Trophy,
  Users,
  Wheat,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { BuildingDefinition } from "../game/buildings";
import type { EncounterDefinition } from "../game/encounters";
import type { AgeDefinition } from "../game/ages";
import {
  unitStatKeys,
  unitStatLabels,
  type UnitDefinition,
  type UnitStatKey,
} from "../game/units";
import type { AchievementDefinition } from "../game/achievements";
import type { Bonus } from "../game/bonus";
import type { UpgradeDefinition } from "../game/upgrades";
import { researchDefinitions, type ResearchDefinition } from "../game/research";
import type { CivilizationState } from "../game/civilizationState";
import {
  gamepedia,
  type GamepediaCategory,
  type GamepediaEntry,
} from "../game/gamepedia";
import {
  productionDefinitions,
  type ProductionResourceKey,
  type ResourceFactor,
  type ResourceKey,
} from "../game/attributes";
import { ExpNumber } from "../game/expNumber";
import {
  formatGamepediaNumber,
  formatWholeNumber,
  type NumberFormat,
} from "../game/numberFormat";
import {
  bonusEffectLabel,
  bonusValueText,
} from "./gamepediaBonusDescription";
import {
  bonusDisplayNote,
  displayBonusForGroup,
  groupBonusesForDisplay,
} from "./bonusDisplayGroups";

type GamepediaModalProps = {
  gameState: CivilizationState;
  onClose: () => void;
  focusId?: string | null;
  numberFormat: NumberFormat;
};

type CategoryTab = {
  category: GamepediaCategory;
  label: string;
  icon: LucideIcon;
};

type FactorTab =
  | "additional"
  | "additiveMultiplier"
  | "multiplicative"
  | "drain";

const categoryTabs: CategoryTab[] = [
  { category: "resource", label: "Resources", icon: Leaf },
  { category: "building", label: "Buildings", icon: Building2 },
  { category: "unit", label: "Units", icon: Swords },
  { category: "upgrade", label: "Upgrades", icon: ArrowUpRight },
  { category: "achievement", label: "Achievements", icon: Trophy },
  { category: "stat", label: "Stats", icon: ChartColumn },
  { category: "research", label: "Research", icon: BookOpen },
  { category: "age", label: "Ages", icon: Sparkles },
  { category: "combat", label: "Battles", icon: Swords },
  { category: "formation", label: "Formations", icon: Swords },
  { category: "order", label: "Orders", icon: Swords },
];

const categoryLabels: Record<GamepediaCategory, string> = {
  resource: "Resources",
  capacity: "Capacity",
  building: "Buildings",
  unit: "Units",
  upgrade: "Upgrades",
  achievement: "Achievements",
  stat: "Stats",
  research: "Research",
  age: "Ages",
  combat: "Battles",
  formation: "Formations",
  order: "Orders",
};

const factorTabLabels: Record<FactorTab, string> = {
  additional: "Add",
  additiveMultiplier: "Bonus",
  multiplicative: "Mult",
  drain: "Drain",
};

const displayName = (object: { id: string }): string => {
  const definition = object as { id: string; name?: string; label?: string };
  return definition.name ?? definition.label ?? definition.id;
};

/** Strip the formation: or order: namespace prefix for display */
const stripNamespace = (id: string): string => {
  if (id.startsWith("formation:")) return id.slice("formation:".length);
  if (id.startsWith("order:")) return id.slice("order:".length);
  return id;
};

const capacityLabel = (buildingKey: string): string => {
  const entry = gamepedia.get(`${buildingKey}Capacity`);
  return entry ? displayName(entry.object) : `${buildingKey} capacity`;
};

const formatFactorValue = (
  tab: FactorTab,
  value: ExpNumber | number,
  format: NumberFormat,
): string => {
  const positive = typeof value === "number" ? value > 0 : value.sign > 0;
  // Bonus fractions render as percentages (0.1 -> +10%), like unit armour.
  if (tab === "additiveMultiplier") {
    const percent =
      typeof value === "number"
        ? value * 100
        : value.mul(ExpNumber.fromNumber(100));
    const percentText = formatGamepediaNumber(percent, format);
    return positive ? `+${percentText}%` : `${percentText}%`;
  }
  const text = formatGamepediaNumber(value, format);
  if (tab === "multiplicative") return `×${text}`;
  if (tab === "drain") return positive ? `−${text}` : text;
  return positive ? `+${text}` : text;
};

const factorSourceLabel = (source: ResourceFactor[0]): string =>
  typeof source === "string" ? source : source.label;

const factorSourceId = (source: ResourceFactor[0]): string | undefined =>
  typeof source === "string" ? source : undefined;

const factorSourceIcon = (source: ResourceFactor[0]): LucideIcon => {
  if (typeof source !== "string") return Users;
  const normalizedSource = source.toLowerCase();
  if (normalizedSource.includes("lumber") || normalizedSource.includes("wood"))
    return Leaf;
  if (normalizedSource.includes("farm") || normalizedSource.includes("food"))
    return Wheat;
  if (normalizedSource.includes("quarry") || normalizedSource.includes("stone"))
    return Pickaxe;
  if (normalizedSource.includes("gold")) return Coins;
  if (
    normalizedSource.includes("science") ||
    normalizedSource.includes("academy")
  )
    return Sparkles;
  return Sparkles;
};

export default function GamepediaModal({
  gameState,
  onClose,
  focusId,
  numberFormat,
}: GamepediaModalProps) {
  const formatAmount = (amount: ExpNumber | number): string =>
    formatGamepediaNumber(amount, numberFormat);
  const formatCount = (amount: ExpNumber | number): string =>
    formatWholeNumber(amount, numberFormat);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] =
    useState<GamepediaCategory>("resource");
  const [selectedId, setSelectedId] = useState<string | null>(focusId ?? null);

  const visibleEntries = query.trim()
    ? gamepedia.search(query)
    : gamepedia.visible();
  const selectedEntry = selectedId ? gamepedia.get(selectedId) : undefined;

  const categoryCount = (category: GamepediaCategory): number =>
    visibleEntries.filter(
      ({ category: entryCategory }) => entryCategory === category,
    ).length;

  const openEntry = (id: string) => setSelectedId(id);
  const goBack = () => setSelectedId(null);
  const selectCategory = (category: GamepediaCategory) => {
    setActiveCategory(category);
    setSelectedId(null);
  };

  const renderReference = (id: string, label?: string) => {
    const entry = gamepedia.get(id);
    if (!entry)
      return <span className="gamepedia-plain-ref">{label ?? id}</span>;
    return (
      <button
        type="button"
        className="gamepedia-ref-link"
        onClick={() => openEntry(id)}
        title={`Open ${displayName(entry.object)}`}
      >
        {label ?? displayName(entry.object)}
      </button>
    );
  };

  const renderRelated = (entry: GamepediaEntry) => {
    const related = gamepedia.relatedTo(entry.object.id);
    if (related.length === 0) return null;
    return (
      <div>
        <p className="gamepedia-category">Related</p>
        <div className="gamepedia-related-grid">
          {related.map(({ object }) => (
            <button
              type="button"
              className="gamepedia-related-chip"
              key={object.id}
              onClick={() => openEntry(object.id)}
              title={`Open ${displayName(object)}`}
            >
              <span>{displayName(object)}</span>
              <small>{stripNamespace(object.id)}</small>
            </button>
          ))}
        </div>
      </div>
    );
  };

  const renderDetailHeader = (entry: GamepediaEntry) => (
    <div className="gamepedia-detail-header">
      <button
        type="button"
        className="gamepedia-back"
        onClick={goBack}
        aria-label="Back to gamepedia list"
      >
        <ArrowLeft size={15} />
      </button>
      <div>
        <p className="eyebrow">{categoryLabels[entry.category]}</p>
        <h3>{displayName(entry.object)}</h3>
      </div>
      <span className="gamepedia-detail-id">
        {stripNamespace(entry.object.id)}
      </span>
    </div>
  );

  const renderBuildingDetail = (entry: GamepediaEntry) => {
    const building = entry.object as BuildingDefinition;
    const count = gameState.getBuildingCount(building.key);
    const costs = gameState.getBuildingCost(building.key, count);
    const effects = gameState.getBuildingEffects(building.key);
    const totalEffects = gameState.getBuildingEffects(building.key, count);
    const totalBuildingBonuses = gameState.getBuildingBonuses(
      building.key,
      count,
    );
    const parameters = gameState.getBuildingCostParameters(building.key);
    const { sources, multiplierSources, reductions, globalMultiplier } =
      gameState.getBuildingCostModifiers(building.key);
    const parameterSources = gameState.getCostParameterSources(building.key);

    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{building.description}</p>

        <p className="gamepedia-category">Price</p>
        <div className="gamepedia-cost-list">
          {costs
            .filter(({ base }) => !base.isZero)
            .map(({ resource, base }) => {
              const parameter = parameters.find(
                ({ cost }) => cost.resource === resource,
              );
              return (
                <div className="gamepedia-cost-row" key={resource}>
                  <div className="gamepedia-cost-copy">
                    {renderReference(resource)}
                    {parameter && (
                      <span className="gamepedia-cost-meta">
                        {parameter.cost.factor === 0
                          ? "disabled (factor 0)"
                          : `growth ×${formatAmount(
                              parameter.unitFactor,
                            )}^(n^${formatGamepediaNumber(
                              parameter.cost.exponent,
                              numberFormat,
                            )}) (effective)`}
                      </span>
                    )}
                  </div>
                  <strong className="gamepedia-cost-next">
                    {formatAmount(base)} next
                  </strong>
                </div>
              );
            })}
        </div>

        <p className="gamepedia-category">Cost modifiers</p>
        <div className="gamepedia-recap">
          <p>
            Per unit: base → growth → percentage → flat, on a base ×
            growth^(n^exponent − 1) curve. A zero growth factor disables that
            cost row until it is raised above zero.
          </p>
          <p>Base multiplier: ×{formatAmount(reductions.base)}</p>
          <p>Growth power: ^{formatAmount(reductions.factor)}</p>
          <p>
            Cost remaining after percentage reductions:{" "}
            {formatAmount(reductions.percent.mul(ExpNumber.fromNumber(100)))}%
          </p>
          <p>
            Flat reduction per cost resource: {formatAmount(reductions.flat)}
          </p>
          {parameters.map(({ cost, unitBase, unitFactor }) => (
            <div key={cost.resource}>
              {renderReference(cost.resource)}
              <p>
                Base: {formatAmount(cost.base)} → {formatAmount(unitBase)}
              </p>
              <p>
                Growth: ×{formatAmount(cost.factor)} → ×
                {formatAmount(unitFactor)}
              </p>
            </div>
          ))}
          <p>
            {renderReference("buildingCostMultiplier")}: ×
            {formatGamepediaNumber(globalMultiplier, numberFormat)}
          </p>
          {multiplierSources.map(([source, bonus], index) => (
            <p key={`stat-${source}-${index}`}>
              {renderReference(source)} — {bonusEffectLabel(bonus)}:{" "}
              {bonusValueText(bonus, numberFormat)}
            </p>
          ))}
          {sources.length === 0 &&
            parameterSources.length === 0 &&
            globalMultiplier.eq(ExpNumber.ONE) && (
              <p>No active cost modifiers.</p>
            )}
          {renderBuildingCostRows(sources, building.key)}
          {parameterSources.map(([source, bonus], index) => (
            <p key={`parameter-${source}-${index}`}>
              {renderReference(source)} — {bonusEffectLabel(bonus)}:{" "}
              {bonusValueText(bonus, numberFormat)}
            </p>
          ))}
        </div>

        <p className="gamepedia-category">Effects</p>
        <p className="gamepedia-recap">
          {renderReference(`${building.key}Power`)}: ×
          {formatAmount(gameState.getAttributeValue(`${building.key}Power`))}.
          Each effect below states how building power scales it.
        </p>
        <div className="gamepedia-effect-list">
          {effects.resourceProduction?.map((effect, index) => (
            <div
              className="gamepedia-effect-row"
              key={`production-${effect.resource}-${index}`}
            >
              <div className="gamepedia-effect-copy">
                {renderReference(effect.resource)}
                <span className="gamepedia-effect-meta">
                  +{formatAmount(effect.amount)}/s per building · power:{" "}
                  {effect.power}
                </span>
              </div>
              <strong className="gamepedia-effect-total">
                +
                {formatAmount(
                  totalEffects.resourceProduction?.[index]?.amount ??
                    effect.amount,
                )}
                /s now
              </strong>
            </div>
          ))}
          {effects.additiveMultiplier?.map((effect, index) => (
            <div
              className="gamepedia-effect-row"
              key={`multiplier-${effect.resource}-${index}`}
            >
              <div className="gamepedia-effect-copy">
                {renderReference(effect.resource)}
                <span className="gamepedia-effect-meta">
                  {formatFactorValue(
                    "additiveMultiplier",
                    effect.perBuilding,
                    numberFormat,
                  )}{" "}
                  per building · power: {effect.power}
                </span>
              </div>
              <strong className="gamepedia-effect-total">
                {formatFactorValue(
                  "additiveMultiplier",
                  totalEffects.additiveMultiplier?.[index]?.perBuilding ??
                    effect.perBuilding,
                  numberFormat,
                )}{" "}
                now
              </strong>
            </div>
          ))}
          {effects.resourceDrain?.map((effect, index) => (
            <div
              className="gamepedia-effect-row"
              key={`drain-${effect.resource}-${index}`}
            >
              <div className="gamepedia-effect-copy">
                {renderReference(effect.resource)}
                <span className="gamepedia-effect-meta">
                  {formatAmount(effect.amount)}/s per building · power:{" "}
                  {effect.power}
                </span>
              </div>
              <strong className="gamepedia-effect-total">
                {formatAmount(
                  totalEffects.resourceDrain?.[index]?.amount ?? effect.amount,
                )}
                /s now
              </strong>
            </div>
          ))}
          {effects.capacityProvided?.map((effect, index) => (
            <div
              className="gamepedia-effect-row"
              key={`capacity-${effect.building}-${index}`}
            >
              <div className="gamepedia-effect-copy">
                {renderReference(effect.building)}
                <span className="gamepedia-effect-meta">
                  +{formatCount(effect.perBuilding)}{" "}
                  {capacityLabel(effect.building)} per building · power:{" "}
                  {effect.power}
                </span>
              </div>
              <strong className="gamepedia-effect-total">
                +
                {formatCount(
                  totalEffects.capacityProvided?.[index]?.perBuilding ??
                    effect.perBuilding,
                )}{" "}
                now
              </strong>
            </div>
          ))}
          {effects.bonus?.map((effect, index) => {
            const bonus = totalBuildingBonuses[index];
            if (!bonus) return null;
            const unscaledBonus = {
              type: effect.type,
              destination: effect.destination,
              value: ExpNumber.fromNumber(effect.value),
            } as Bonus;
            return (
              <div
                className="gamepedia-effect-row"
                key={`bonus-${effect.destination}-${index}`}
              >
                <div className="gamepedia-effect-copy">
                  <span className="gamepedia-effect-meta">
                    {bonusEffectLabel(unscaledBonus)} —{" "}
                    {effect.type === "attributeMultiplier"
                      ? `scaling coefficient ×${unscaledBonus.value.toString()}`
                      : `${bonusValueText(
                          unscaledBonus,
                          numberFormat,
                        )} per building`}
                    {" · power: "}
                    {effect.power}
                  </span>
                </div>
                <strong className="gamepedia-effect-total">
                  {bonusValueText(bonus, numberFormat)} total
                </strong>
              </div>
            );
          })}
        </div>

        <p className="gamepedia-category">Capacity</p>
        <div className="gamepedia-effect-list">
          <div className="gamepedia-effect-row" key="capacity">
            <div className="gamepedia-effect-copy">
              {renderReference(`${building.key}Capacity`)}
              <span className="gamepedia-effect-meta">
                current capacity for this building
              </span>
            </div>
            <strong className="gamepedia-effect-total">
              {count} / {formatCount(gameState.getBuildingMax(building.key))}
            </strong>
          </div>
        </div>

        {renderRelated(entry)}
      </div>
    );
  };
  const renderModifierRecap = (key: string, derived = false) => {
    const summary = gameState.getModifierSummary(key);
    const unit = derived ? "" : "/s";
    return (
      <div className="gamepedia-recap">
        {derived && <p>Base: {formatAmount(summary.base)}</p>}
        <p>
          Additions (sum): {formatAmount(summary.additional)}
          {unit}
        </p>
        {summary.additiveMultiplier.gt(ExpNumber.ZERO) && (
          <p>
            Building bonuses (sum):{" "}
            {formatFactorValue(
              "additiveMultiplier",
              summary.additiveMultiplier,
              numberFormat,
            )}
          </p>
        )}
        <p>Multipliers (product): ×{formatAmount(summary.multiplier)}</p>
        <p>
          Drains (sum): {formatAmount(summary.drain)}
          {unit}
        </p>
        <p>
          {derived && `(${formatAmount(summary.base)} + `}
          {formatAmount(summary.additional)}
          {derived && ")"}
          {" × "}
          {formatAmount(summary.totalMultiplier)} −{" "}
          {formatAmount(summary.drain)}
          {" = "}
          <strong>
            {formatAmount(summary.result)}
            {unit}
          </strong>
        </p>
      </div>
    );
  };

  const renderResourceDetail = (entry: GamepediaEntry) => {
    const key = entry.object.id as ResourceKey;
    const resources = gameState.resources as Record<string, ExpNumber>;
    const rate = gameState.computeResourceRate(key);
    const factors = gameState.getProductionFactors(key);
    const factorTabs: FactorTab[] = [
      "additional",
      "additiveMultiplier",
      "multiplicative",
      "drain",
    ];
    const isPopulation = key === "population";
    const hasWorkers = productionDefinitions.some(
      ({ key: resourceKey }) => resourceKey === key,
    );
    const workerProduction = hasWorkers
      ? gameState.getWorkerProduction(key as ProductionResourceKey)
      : undefined;
    const workerSourceProduction = hasWorkers
      ? gameState.getAvailableWorkerSources().map((source) => {
          const workers = gameState.getWorkerSourceWorkerCount(
            source.id,
            key as ProductionResourceKey,
          );
          const efficiency = gameState.getWorkerSourceEfficiency(
            source.id,
            key as ProductionResourceKey,
          );
          const output = workers.mul(efficiency);
          return {
            source,
            workers,
            efficiency,
            output:
              source.production === "base"
                ? output
                : ExpNumber.ONE.add(output),
          };
        })
      : [];
    const totalMultiplier = gameState.getModifierSummary(key).totalMultiplier;

    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description}
        </p>

        {isPopulation ? (
          <>
            <div className="gamepedia-stats">
              <div className="gamepedia-stat">
                <span>Available workers</span>
                <strong>{gameState.availableWorkers}</strong>
              </div>
              <div className="gamepedia-stat">
                <span>All workers</span>
                <strong>{gameState.assignedWorkers}</strong>
              </div>
              <div className="gamepedia-stat">
                <span>Worker capacity</span>
                <strong>{formatCount(gameState.maximumPopulation)}</strong>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="gamepedia-stats">
              <div className="gamepedia-stat">
                <span>Stored</span>
                <strong>{formatAmount(resources[key] ?? 0)}</strong>
              </div>
              <div className="gamepedia-stat">
                <span>Rate</span>
                <strong>
                  {rate.sign > 0 ? "+" : ""}
                  {formatAmount(rate)}/s
                </strong>
              </div>
            </div>
            <p className="gamepedia-category">Production</p>
            <div className="gamepedia-stats">
              {workerSourceProduction.map(
                ({ source, workers, efficiency, output }) => (
                  <Fragment key={source.id}>
                    <div className="gamepedia-stat">
                      <span>Assigned {source.name.toLowerCase()}</span>
                      <strong>{formatCount(workers)}</strong>
                    </div>
                    <div className="gamepedia-stat">
                      <span>{source.name} efficiency</span>
                      <strong>
                        {source.efficiency.type === "productionAttribute"
                          ? renderReference(
                              `${key}ProductionPerWorker`,
                              formatAmount(efficiency),
                            )
                          : formatAmount(efficiency)}
                      </strong>
                    </div>
                    <div className="gamepedia-stat">
                      <span>
                        {source.production === "base"
                          ? `${source.name} output`
                          : `${source.name} multiplier`}
                      </span>
                      <strong>
                        {source.production === "base" ? (
                          `${formatAmount(output)}/s`
                        ) : (
                          <>×{formatAmount(output)}</>
                        )}
                      </strong>
                    </div>
                  </Fragment>
                ),
              )}
              {workerProduction !== undefined && (
                <div className="gamepedia-stat">
                  <span>Auto</span>
                  <strong>
                    +{formatAmount(workerProduction.autoClickProduction)}/s
                  </strong>
                </div>
              )}
              <div className="gamepedia-stat">
                <span>Multipliers</span>
                <strong>
                  {formatFactorValue(
                    "multiplicative",
                    totalMultiplier,
                    numberFormat,
                  )}
                </strong>
              </div>
              {hasWorkers && (
                <div className="gamepedia-stat">
                  <span>Worker diversity (current / ceiling)</span>
                  <strong>
                    ×{formatAmount(gameState.getWorkerDiversityMultiplier())}
                    {" / ×"}
                    {formatAmount(gameState.getWorkerDiversityCeiling())}
                  </strong>
                </div>
              )}
            </div>

            <p className="gamepedia-category">Modifiers</p>
            {renderModifierRecap(key)}
            {factorTabs.map((tab) => {
              const group = factors[tab];
              if (group.length === 0) return null;
              return (
                <div key={tab}>
                  <p className="gamepedia-category">{factorTabLabels[tab]}</p>
                  <div className="factor-list">
                    {group.map(([source, value], index) => {
                      const sourceId = factorSourceId(source);
                      const entryForSource = sourceId
                        ? gamepedia.get(sourceId)
                        : undefined;
                      const Icon = factorSourceIcon(source);
                      return (
                        <div
                          className="factor-row"
                          key={`${sourceId ?? factorSourceLabel(source)}-${index}`}
                        >
                          <span className="factor-source-icon">
                            <Icon size={16} strokeWidth={1.8} />
                          </span>
                          {entryForSource ? (
                            <button
                              type="button"
                              className="factor-link"
                              onClick={() =>
                                openEntry(entryForSource.object.id)
                              }
                              title={`Open ${displayName(entryForSource.object)}`}
                            >
                              {factorSourceLabel(source)}
                            </button>
                          ) : (
                            <span className="factor-source">
                              {factorSourceLabel(source)}
                            </span>
                          )}
                          <strong>
                            {formatFactorValue(tab, value, numberFormat)}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </>
        )}

        {renderRelated(entry)}
      </div>
    );
  };
  const renderGenericDetail = (entry: GamepediaEntry) => (
    <div className="gamepedia-detail">
      {renderDetailHeader(entry)}
      <p className="gamepedia-detail-description">{entry.object.description}</p>
      {renderRelated(entry)}
    </div>
  );

  const renderBonusRows = (
    bonuses: readonly Bonus[],
    source?: string,
  ) =>
    groupBonusesForDisplay(bonuses).map((group, index) => {
      const bonus = displayBonusForGroup(group);
      const note = bonusDisplayNote(group, (value) =>
        formatGamepediaNumber(value, numberFormat),
      );
      return (
        <div
          className="gamepedia-effect-row"
          key={`${source ?? ""}-${bonus.type}-${bonus.destination}-${index}`}
        >
          <div className="gamepedia-effect-copy">
            {source && <>{renderReference(source)} — </>}
            <span className="gamepedia-effect-meta">
              {bonusEffectLabel(bonus)}
              {note ? ` (${note})` : ""}
            </span>
          </div>
          <strong className="gamepedia-effect-total">
            {bonusValueText(bonus, numberFormat)}
          </strong>
        </div>
      );
    });

  const renderSourcedBonusRows = (
    bonuses: readonly (readonly [string, Bonus])[],
  ) => {
    const bySource = new Map<string, Bonus[]>();
    for (const [source, bonus] of bonuses) {
      const sourceBonuses = bySource.get(source) ?? [];
      sourceBonuses.push(bonus);
      bySource.set(source, sourceBonuses);
    }
    return [...bySource].flatMap(([source, sourceBonuses]) =>
      renderBonusRows(sourceBonuses, source),
    );
  };

  const renderBuildingCostRows = (
    bonuses: readonly (readonly [string, Bonus])[],
    buildingKey: string,
  ) => {
    const bySource = new Map<string, Bonus[]>();
    for (const [source, bonus] of bonuses) {
      const sourceBonuses = bySource.get(source) ?? [];
      sourceBonuses.push(bonus);
      bySource.set(source, sourceBonuses);
    }

    return [...bySource].flatMap(([source, sourceBonuses]) => {
      const mergedBonuses = new Map<Bonus, Bonus | null>();
      const consumedBonuses = new Set<Bonus>();
      for (const group of groupBonusesForDisplay(sourceBonuses)) {
        if (
          group.kind !== "buildingCostException" ||
          !group.exceptions.some(
            ({ building }) => building.key === buildingKey,
          )
        ) {
          continue;
        }

        const mergedBonus = displayBonusForGroup(group, buildingKey);
        const isNeutral =
          mergedBonus.type === "costReductionFlat" ||
          mergedBonus.type === "costReductionPercent"
            ? mergedBonus.value.isZero
            : mergedBonus.value.eq(ExpNumber.ONE);
        mergedBonuses.set(group.bonus, isNeutral ? null : mergedBonus);
        for (const exception of group.exceptions) {
          if (exception.building.key === buildingKey) {
            for (const bonus of exception.bonuses) {
              consumedBonuses.add(bonus);
            }
          }
        }
      }

      return sourceBonuses.flatMap((bonus, index) => {
        if (mergedBonuses.has(bonus)) {
          const mergedBonus = mergedBonuses.get(bonus);
          return mergedBonus
            ? [
                <p key={`${source}-${index}`}>
                  {renderReference(source)} —{" "}
                  {bonusEffectLabel(mergedBonus)}:{" "}
                  {bonusValueText(mergedBonus, numberFormat)}
                </p>,
              ]
            : [];
        }
        if (consumedBonuses.has(bonus)) return [];
        return [
          <p key={`${source}-${index}`}>
            {renderReference(source)} — {bonusEffectLabel(bonus)}:{" "}
            {bonusValueText(bonus, numberFormat)}
          </p>,
        ];
      });
    });
  };

  const renderBonusList = (bonuses: readonly Bonus[], heading: string) =>
    bonuses.length > 0 ? (
      <>
        <p className="gamepedia-category">{heading}</p>
        <div className="gamepedia-effect-list">
          {renderBonusRows(bonuses)}
        </div>
      </>
    ) : null;

  const renderAgeDetail = (entry: GamepediaEntry) => {
    const age = entry.object as AgeDefinition;
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{age.description}</p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Building threshold</span>
            <strong>{formatGamepediaNumber(age.buildingThreshold, numberFormat)}</strong>
          </div>
        </div>
        {renderBonusList(age.bonuses, "Age bonuses")}
        {renderRelated(entry)}
      </div>
    );
  };

  const renderCapacityDetail = (entry: GamepediaEntry) => {
    const resources = gameState.resources as Record<string, ExpNumber>;
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description}
        </p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Current</span>
            <strong>{formatCount(resources[entry.object.id] ?? 0)}</strong>
          </div>
        </div>
        {renderRelated(entry)}
      </div>
    );
  };

  const renderUpgradeDetail = (entry: GamepediaEntry) => {
    const upgrade = entry.object as UpgradeDefinition;

    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description}
        </p>

        <p className="gamepedia-category">Cost</p>
        <div className="gamepedia-stats">
          {upgrade.costs.map(({ resource, base }) => (
            <div className="gamepedia-stat" key={resource}>
              <span>{renderReference(resource)}</span>
              <strong>{formatAmount(base)}</strong>
            </div>
          ))}
        </div>

        <p className="gamepedia-category">Effects</p>
        <div className="gamepedia-effect-list">
          {renderBonusRows(upgrade.bonuses)}
        </div>

        {renderRelated(entry)}
      </div>
    );
  };

  const renderResearchDetail = (entry: GamepediaEntry) => {
    const research = entry.object as ResearchDefinition;
    const ageName = gameState.getCurrentAge()?.name;
    const unlockedResearch = researchDefinitions.filter((candidate) =>
      candidate.prerequisites.includes(research.key),
    );

    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description}
        </p>

        {research.prerequisites.length > 0 && (
          <>
            <p className="gamepedia-category">Prerequisites</p>
            <div className="gamepedia-reference-list">
              {research.prerequisites.map((id) => (
                <span key={id}>{renderReference(id)}</span>
              ))}
            </div>
          </>
        )}

        <p className="gamepedia-category">Cost</p>
        <div className="gamepedia-stats">
          {gameState.getResearchNextCost().map(({ resource, base }) => (
            <div className="gamepedia-stat" key={resource}>
              <span>{renderReference(resource)}</span>
              <strong>{formatAmount(base)}</strong>
            </div>
          ))}
        </div>
        <p className="gamepedia-recap">
          Research is priced by the age you are in ({ageName ?? "unknown"}), not
          by the tech's own age, and the counter restarts on every age change —{" "}
          {gameState.getResearchCount()} bought this age. Buying a tech from an
          earlier age costs this same price and does not advance the counter.
        </p>

        {research.bonuses.length > 0 && (
          <>
            <p className="gamepedia-category">Effects</p>
            <div className="gamepedia-effect-list">
              {renderBonusRows(research.bonuses)}
            </div>
          </>
        )}

        {research.unlocks.length > 0 && (
          <>
            <p className="gamepedia-category">Unlocks</p>
            <div className="gamepedia-reference-list">
              {research.unlocks.map((id) => (
                <span key={id}>{renderReference(id)}</span>
              ))}
            </div>
          </>
        )}

        {unlockedResearch.length > 0 && (
          <>
            <p className="gamepedia-category">Unlocks research</p>
            <div className="gamepedia-reference-list">
              {unlockedResearch.map((candidate) => (
                <span key={candidate.key}>
                  {renderReference(candidate.key, candidate.name)}
                </span>
              ))}
            </div>
          </>
        )}

        {renderRelated(entry)}
      </div>
    );
  };

  const renderAchievementDetail = (entry: GamepediaEntry) => {
    const achievement = entry.object as AchievementDefinition;
    const earned = gameState.isAchievementEarned(achievement.key);
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description.replaceAll("/sec", "/s")}
        </p>

        <p className="gamepedia-category">Record</p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Status</span>
            <strong>{earned ? "Earned" : "Locked"}</strong>
          </div>
        </div>

        {achievement.bonuses.length > 0 && (
          <>
            <p className="gamepedia-category">Reward</p>
            <div className="gamepedia-effect-list">
              {renderBonusRows(achievement.bonuses)}
            </div>
          </>
        )}

        {renderRelated(entry)}
      </div>
    );
  };

  const renderStatDetail = (entry: GamepediaEntry) => {
    const statKey = entry.object.id;
    const factors = gameState.getDerivedAttributeFactors(statKey);
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">
          {entry.object.description}
        </p>

        <p className="gamepedia-category">Current value</p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Value</span>
            <strong>
              {statKey === "buildingCostMultiplier" && "×"}
              {formatGamepediaNumber(gameState.getAttributeValue(statKey), numberFormat)}
            </strong>
          </div>
        </div>

        {factors && (
          <>
            <p className="gamepedia-category">Composition</p>
            {renderModifierRecap(statKey, true)}
            <div className="gamepedia-effect-list">
              <div className="gamepedia-effect-row" key="base">
                <div className="gamepedia-effect-copy">
                  <span className="gamepedia-effect-meta">Base value</span>
                </div>
                <strong className="gamepedia-effect-total">
                  {formatFactorValue("additional", factors.base, numberFormat)}
                </strong>
              </div>
              {factors.additional.map(([source, value], index) => {
                const sourceId = factorSourceId(source);
                return (
                  <div
                    className="gamepedia-effect-row"
                    key={`flat-${sourceId ?? index}`}
                  >
                    <div className="gamepedia-effect-copy">
                      <span className="gamepedia-effect-meta">
                        {sourceId !== undefined
                          ? renderReference(sourceId)
                          : factorSourceLabel(source)}
                      </span>
                    </div>
                    <strong className="gamepedia-effect-total">
                      {formatFactorValue("additional", value, numberFormat)}
                    </strong>
                  </div>
                );
              })}
              {factors.multiplicative.map(([source, value], index) => {
                const sourceId = factorSourceId(source);
                return (
                  <div
                    className="gamepedia-effect-row"
                    key={`mult-${sourceId ?? index}`}
                  >
                    <div className="gamepedia-effect-copy">
                      <span className="gamepedia-effect-meta">
                        {sourceId !== undefined
                          ? renderReference(sourceId)
                          : factorSourceLabel(source)}
                      </span>
                    </div>
                    <strong className="gamepedia-effect-total">
                      {formatFactorValue("multiplicative", value, numberFormat)}
                    </strong>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {renderRelated(entry)}
      </div>
    );
  };

  /** "Health 12 · Arm 25%" style text; fractions render as percentages. */
  const unitStatText = (
    key: UnitStatKey,
    value: ExpNumber | number,
  ): string => {
    if (key === "armor" || key === "accuracy") {
      return `${Math.round(Number(value) * 100)}%`;
    }
    return formatGamepediaNumber(value, numberFormat);
  };

  const renderUnitDetail = (entry: GamepediaEntry) => {
    const unit = entry.object as UnitDefinition;
    const effective = gameState.getUnitStats(unit.key) ?? unit.stats;
    const unitCosts = gameState.getUnitCost(unit.key);
    const costParameters = gameState.getUnitCostParameters(unit.key);
    const { sources, reductions } = gameState.getUnitCostModifiers(unit.key);
    const parameterSources = gameState.getCostParameterSources(unit.key);
    const statModifiers = gameState.getUnitStatModifiers(unit.key);
    const owned = gameState.getUnitCount(unit.key);
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{unit.description}</p>
        <p className="gamepedia-category">
          Icon:{" "}
          <a href="https://game-icons.net/" target="_blank" rel="noreferrer">
            game-icons.net
          </a>{" "}
          (CC BY 3.0 — see public/units/ATTRIBUTION.md)
        </p>
        <p className="gamepedia-category">{unit.typeSummary}</p>
        <p className="gamepedia-category">
          Can hit: {unit.targetSummary || "—"}
        </p>
        <p className="gamepedia-category">Stats (current, bonuses applied)</p>
        <div className="gamepedia-stats">
          {unitStatKeys.map((key) => (
            <div className="gamepedia-stat" key={key}>
              <span>{unitStatLabels[key]}</span>
              <strong>{unitStatText(key, effective[key])}</strong>
            </div>
          ))}
        </div>
        {unit.costs.length > 0 ? (
          <>
            <p className="gamepedia-category">Price (next unit)</p>
            <div className="gamepedia-cost-list">
              {unitCosts
                .filter(({ base }) => !base.isZero)
                .map(({ resource, base }) => {
                  const parameter = costParameters.find(
                    ({ cost }) => cost.resource === resource,
                  );
                  return (
                    <div className="gamepedia-cost-row" key={resource}>
                      <div className="gamepedia-cost-copy">
                        {renderReference(resource)}
                        {parameter && (
                          <span className="gamepedia-cost-meta">
                            {parameter.cost.factor === 0
                              ? "disabled (factor 0)"
                              : `growth ×${formatAmount(
                                  parameter.unitFactor,
                                )}^(n^${formatGamepediaNumber(
                                  parameter.cost.exponent,
                                  numberFormat,
                                )}) (effective)`}
                          </span>
                        )}
                      </div>
                      <strong className="gamepedia-cost-next">
                        {formatAmount(base)} next
                      </strong>
                    </div>
                  );
                })}
            </div>
            <p className="gamepedia-category">Cost modifiers</p>
            <div className="gamepedia-recap">
              <p>
                Owned: {formatCount(owned)}. Per unit: base → growth →
                percentage → flat, on a base × growth^(n^exponent − 1) curve. A
                zero growth factor disables that cost row until it is raised
                above zero.
              </p>
              <p>Base multiplier: ×{formatAmount(reductions.base)}</p>
              <p>Growth power: ^{formatAmount(reductions.factor)}</p>
              <p>
                Cost remaining after percentage reductions:{" "}
                {formatAmount(
                  reductions.percent.mul(ExpNumber.fromNumber(100)),
                )}
                %
              </p>
              <p>
                Flat reduction per cost resource:{" "}
                {formatAmount(reductions.flat)}
              </p>
              {costParameters.map(({ cost, unitBase, unitFactor }) => (
                <div key={cost.resource}>
                  {renderReference(cost.resource)}
                  <p>
                    Base: {formatAmount(cost.base)} → {formatAmount(unitBase)}
                  </p>
                  <p>
                    Growth: ×{formatAmount(cost.factor)} → ×
                    {formatAmount(unitFactor)}
                  </p>
                </div>
              ))}
              {sources.length === 0 && parameterSources.length === 0 && (
                <p>No active cost modifiers.</p>
              )}
              {sources.map(([source, bonus], index) => (
                <p key={`${source}-${index}`}>
                  {renderReference(source)} — {bonusEffectLabel(bonus)}:{" "}
                  {bonusValueText(bonus, numberFormat)}
                </p>
              ))}
              {parameterSources.map(([source, bonus], index) => (
                <p key={`parameter-${source}-${index}`}>
                  {renderReference(source)} — {bonusEffectLabel(bonus)}:{" "}
                  {bonusValueText(bonus, numberFormat)}
                </p>
              ))}
            </div>
          </>
        ) : (
          <p className="gamepedia-category">Enemy-only unit</p>
        )}
        <p className="gamepedia-category">Unit stat bonuses</p>
        <div className="gamepedia-effect-list">
          {statModifiers.length === 0 ? (
            <p>No active stat bonuses.</p>
          ) : (
            renderSourcedBonusRows(statModifiers)
          )}
        </div>
        {renderRelated(entry)}
      </div>
    );
  };

  const renderBattleDetail = (entry: GamepediaEntry) => {
    const encounter = entry.object as EncounterDefinition;
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{encounter.description}</p>
        {encounter.historical && (
          <p className="gamepedia-detail-description">{encounter.historical}</p>
        )}
        <p className="gamepedia-category">Enemy army</p>
        <div className="gamepedia-effect-list">
          {encounter.enemyArmy.map((stack) => (
            <div className="gamepedia-effect-row" key={stack.unitId}>
              <div className="gamepedia-effect-copy">
                <span className="gamepedia-effect-meta">
                  {stack.label ?? renderReference(stack.unitId)}
                </span>
              </div>
              <strong className="gamepedia-effect-total">
                ×{formatGamepediaNumber(stack.count, numberFormat)}
              </strong>
            </div>
          ))}
        </div>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Year</span>
            <strong>{encounter.year}</strong>
          </div>
          <div className="gamepedia-stat">
            <span>Boss</span>
            <strong>{encounter.isBoss ? "Yes" : "No"}</strong>
          </div>
        </div>
        {renderBonusList(encounter.bonuses, "Battle rewards")}
        {renderRelated(entry)}
      </div>
    );
  };

  const renderFormationDetail = (entry: GamepediaEntry) => {
    const formation = entry.object as unknown as {
      id: string;
      name: string;
      description: string;
      unlockAge: number;
      unlockType: string;
      researchId?: string;
      positionOffset: number;
      movementSpeed: number;
      statBonuses?: readonly { attribute: string; multiplier: number }[];
      damageTakenVs?: readonly { tag: string; multiplier: number }[];
      damageDealtVs?: readonly { tag: string; multiplier: number }[];
    };
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{formation.description}</p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Unlock age</span>
            <strong>{formation.unlockAge}</strong>
          </div>
          <div className="gamepedia-stat">
            <span>Unlock type</span>
            <strong>{formation.unlockType}</strong>
          </div>
          {formation.researchId && (
            <div className="gamepedia-stat">
              <span>Research</span>
              <strong>{renderReference(formation.researchId)}</strong>
            </div>
          )}
          <div className="gamepedia-stat">
            <span>Position offset</span>
            <strong>{formation.positionOffset}</strong>
          </div>
          <div className="gamepedia-stat">
            <span>Movement speed</span>
            <strong>
              ×{formatGamepediaNumber(formation.movementSpeed, numberFormat)}
            </strong>
          </div>
        </div>
        {formation.statBonuses && formation.statBonuses.length > 0 && (
          <>
            <p className="gamepedia-category">Stat bonuses</p>
            <div className="gamepedia-effect-list">
              {formation.statBonuses.map((bonus, index) => (
                <div className="gamepedia-effect-row" key={`stat-${index}`}>
                  <div className="gamepedia-effect-copy">
                    <span className="gamepedia-effect-meta">
                      {bonus.attribute}
                    </span>
                  </div>
                  <strong className="gamepedia-effect-total">
                    ×{formatGamepediaNumber(bonus.multiplier, numberFormat)}
                  </strong>
                </div>
              ))}
            </div>
          </>
        )}
        {formation.damageTakenVs && formation.damageTakenVs.length > 0 && (
          <>
            <p className="gamepedia-category">Damage taken from tags</p>
            <div className="gamepedia-effect-list">
              {formation.damageTakenVs.map((rule, index) => (
                <div className="gamepedia-effect-row" key={`taken-${index}`}>
                  <div className="gamepedia-effect-copy">
                    <span className="gamepedia-effect-meta">{rule.tag}</span>
                  </div>
                  <strong className="gamepedia-effect-total">
                    ×{formatGamepediaNumber(rule.multiplier, numberFormat)}
                  </strong>
                </div>
              ))}
            </div>
          </>
        )}
        {formation.damageDealtVs && formation.damageDealtVs.length > 0 && (
          <>
            <p className="gamepedia-category">Damage dealt to tags</p>
            <div className="gamepedia-effect-list">
              {formation.damageDealtVs.map((rule, index) => (
                <div className="gamepedia-effect-row" key={`dealt-${index}`}>
                  <div className="gamepedia-effect-copy">
                    <span className="gamepedia-effect-meta">{rule.tag}</span>
                  </div>
                  <strong className="gamepedia-effect-total">
                    ×{formatGamepediaNumber(rule.multiplier, numberFormat)}
                  </strong>
                </div>
              ))}
            </div>
          </>
        )}
        {renderRelated(entry)}
      </div>
    );
  };

  const renderOrderDetail = (entry: GamepediaEntry) => {
    const order = entry.object as unknown as {
      id: string;
      name: string;
      description: string;
      unlockAge: number;
    };
    return (
      <div className="gamepedia-detail">
        {renderDetailHeader(entry)}
        <p className="gamepedia-detail-description">{order.description}</p>
        <div className="gamepedia-stats">
          <div className="gamepedia-stat">
            <span>Unlock age</span>
            <strong>{order.unlockAge}</strong>
          </div>
        </div>
        {renderRelated(entry)}
      </div>
    );
  };

  const renderDetail = (entry: GamepediaEntry) => {
    if (entry.category === "unit") return renderUnitDetail(entry);
    if (entry.category === "combat") return renderBattleDetail(entry);
    if (entry.category === "age") return renderAgeDetail(entry);
    if (entry.category === "building") return renderBuildingDetail(entry);
    if (entry.category === "resource") return renderResourceDetail(entry);
    if (entry.category === "capacity") return renderCapacityDetail(entry);
    if (entry.category === "upgrade") return renderUpgradeDetail(entry);
    if (entry.category === "research") return renderResearchDetail(entry);
    if (entry.category === "achievement") return renderAchievementDetail(entry);
    if (entry.category === "stat") return renderStatDetail(entry);
    if (entry.category === "formation") return renderFormationDetail(entry);
    if (entry.category === "order") return renderOrderDetail(entry);
    return renderGenericDetail(entry);
  };

  const renderList = () => {
    const listEntries = visibleEntries.filter(
      ({ category }) => category === activeCategory,
    );
    if (listEntries.length === 0) {
      return (
        <p className="gamepedia-empty">
          Nothing discovered here yet. Build and research to reveal new entries.
        </p>
      );
    }
    return (
      <div className="gamepedia-list">
        {listEntries.map(({ object }) => (
          <button
            type="button"
            className="gamepedia-row"
            key={object.id}
            onClick={() => openEntry(object.id)}
            title={`Open ${displayName(object)}`}
          >
            <span className="gamepedia-row-id">
              {stripNamespace(object.id)}
            </span>
            <strong>{displayName(object)}</strong>
            <small>{object.description}</small>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="gamepedia-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gamepedia-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="gamepedia-header">
          <div>
            <p className="eyebrow">Codex of the settlement</p>
            <h3 id="gamepedia-modal-title">Gamepedia</h3>
          </div>
          <button
            className="modal-close"
            onClick={onClose}
            aria-label="Close gamepedia"
          >
            <X size={18} />
          </button>
        </header>

        <div className="gamepedia-search">
          <Search size={15} />
          <input
            type="search"
            placeholder="Search discoveries…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search gamepedia"
          />
        </div>

        <div
          className="gamepedia-tabs"
          role="tablist"
          aria-label="Gamepedia categories"
        >
          {categoryTabs.map(({ category, label, icon: Icon }) => {
            const count = categoryCount(category);
            return (
              <button
                type="button"
                key={category}
                role="tab"
                aria-selected={activeCategory === category}
                className={`gamepedia-tab ${activeCategory === category ? "active" : ""}`}
                onClick={() => selectCategory(category)}
              >
                <Icon size={13} strokeWidth={1.9} />
                <span>{label}</span>
                <em>{count}</em>
              </button>
            );
          })}
        </div>

        <div className="gamepedia-content">
          {selectedEntry ? renderDetail(selectedEntry) : renderList()}
        </div>
      </section>
    </div>
  );
}
