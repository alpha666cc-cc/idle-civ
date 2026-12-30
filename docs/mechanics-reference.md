# Mechanics & boosts reference

**Generated** by `tools/gen/mechanicsReference.mjs` — do not edit by hand.
Regenerate after any change under `src/game/data/`.

An accurate dump for handing to another model or an optimiser.
**Part 1 is the rules** — the part that is easy to get wrong by reading the
tables alone. **Part 2 is the content.**

---

# Part 1 — Rules

## 1.1 How a building boosts production

One formula, `computeResourceRate`:

```
rate = (Σ additional) × (Π multiplicative) × (1 + Σ additiveMultiplier) − Σ drain
```

Four mechanisms, and they do **not** combine the same way:

| term | combining rule |
| --- | --- |
| `additional` | **sums** |
| `multiplicative` | **multiplies** — every source compounds with every other |
| `additiveMultiplier` | sums as a **percentage**: `1 + Σ (perBuilding × count) ^ buildingPower` — exponent-scaled, see the worked example in §1.8 |
| `drain` | **sums, then subtracts** — consumption, never negative |

So two `multiplicative` bonuses of ×2 give ×4, while two
`additiveMultiplier` bonuses of +10% give +20%, not +21%. No tiers or groups.

### The building families

| family | buildings | effect | needs workers? |
| --- | --- | --- | --- |
| **primary** | `farm`, `lumberYard`, `quarry`, `goldMine` | `additiveMultiplier` +10% each on a gatherable | **yes** |
| **advanced** | `barracks`, `university`, `smithy` | `resourceProduction` **+1/s** *and* `additiveMultiplier` +5% | no |
| advanced | `market` | `resourceProduction` +1/s only | no |
| capacity | `house`, `townHall` | `capacityProvided` (raises a building's cap) | no |
| upkeep | `people` | `resourceDrain` −1 food/s **each** | no |

The advanced four boost the *building* resources — `military` (barracks),
`science` (university), `metalwork` (smithy), `trade` (market) — which are
**not** worker-assignable. Primary buildings boost the four gatherables
(`food`/`wood`/`stone`/`gold`) and pay nothing unless a worker is assigned.

Capacity is stored *as a resource* rather than as a bonus, because it is
expected to gain a multiplier variant later. `maxCount` is decorative — the
live limit is the building's capacity resource, 10 by default.

## 1.2 Workers, clicks and science

- A worker on a gatherable yields `productionPerWorker` per action; total is
  `workers × productionPerWorker` plus the auto-clicker term
  `autoClicksPerSecond × productionPerClick`.
- A **manual click** gains
  `clickPower × productionPerWorker × Π multipliers`, drains excluded.
  `clickPower` is one global stat scaling every manual click.
- **Science is a worker resource**, exactly like `food`. A university produces
  only 1/s on its own; the measured optimum was a *science share* of 0.20–0.40
  of all workers, which is far larger than it looks like it should be.
- **There is no automatic clicking in the game.** `autoClicksPerSecond` exists
  on the state but starts at **0** and is only ever set by
  `setAutoClicksPerSecond()` from the **Dev Tools** panel - it is a cheat knob,
  not a mechanic. Nothing in `data/` grants it. A model must not assume
  passive production from clicks.

### Starting state

Read live from `createInitialState()` - this is the exact state every simulation
begins from, and it is bare.

| field | value |
| --- | --- |
| `food`/`wood`/`stone`/`gold` | **0** - no starting stockpile at all |
| `science`/`military`/`metalwork`/`trade` | **0** |
| `population` | **0** |
| `workers` (all eight resources) | **0** - every worker is unassigned |
| `builtBuildings` | `{ townHall: 1 }` |
| `clickPower` | **1** (base; bonuses raise it) |
| `autoClicksPerSecond` | **0** (dev only) |
| `boughtResearch` / `boughtUpgrades` / `enteredAges` / `defeatedEncounters` | empty |

The opening move is therefore **build a citizen** (`people`), which is what
creates population; population is *derived* from the count of `people` built,
not a separately settable resource.

Initial capacity limits (each building's live cap is this resource):

| capacity resource | starts at |
| --- | --- |
| `houseCapacity`, `farmCapacity`, `lumberYardCapacity`, `quarryCapacity`, `goldMineCapacity` | **10** |
| `marketCapacity`, `smithyCapacity`, `barracksCapacity`, `universityCapacity` | **11** |
| `townHallCapacity` | **1** |
| `peopleCapacity` | 0 - raised only by `house` (+10 each) |

### Building unlock conditions

A building is buyable when `available` is true **and** its `unlock` gate is
satisfied. Three gate shapes exist:

| `source` | meaning |
| --- | --- |
| `buildingCount` | satisfied once `building` is built `threshold` times |
| `battle` | satisfied once `encounterId` has been defeated |
| `age` | satisfied once `ageId` has been entered |

| building | unlock |
| --- | --- |
| `barracks` | people built >= 90 |
| `university` | defeat `age0_1_first_fire` |
| `smithy` | townHall built >= 5 |
| `market` | enter `age1` |

Everything else (`people`, `house`, `farm`, `lumberYard`, `quarry`, `goldMine`,
`townHall`) is available from the first tick with no gate.

## 1.3 Simulation settings (what the Part 2 numbers were measured under)

| setting | value | meaning |
| --- | --- | --- |
| `actionsPerSecond` | **5** | the action budget per simulated second |
| `gatherClicksPerAction` | **10** | clicks one gather action is worth |
| tick | **1 simulated second** | `tick()` applies one second of production |
| objective | `{ type: "ageReach", ageId: "age1" }` | run ends at the Iron Age |
| `maxGameTime` | 12 000 s benchmark / 20 000 s searches | horizon; a run that never reaches the objective reports it |
| randomness | **none** | no seed; repeats are bit-identical |

**The action budget is the binding constraint, not resources.** Every gather,
build, purchase *and worker reassignment* consumes one of the 5 slots per
second. A policy was once observed spending 19 995 of 20 000 actions gathering
and never reaching the Iron Age. A reassignment that lands back where it
started costs a slot and changes nothing — the most likely remaining waste.

Tooling consequence: timings are **game time**, not wall-clock, so running
candidates across cores in parallel is safe and only costs wall-clock.

## 1.4 Costs

- **Buildings and units** use a cumulative series `T(n) = base × factor^(n^exponent − 1)`;
  the default exponent is `0.5`, which preserves the square-root curve.
  so the *n*-th unit costs `T(n) − T(n−1)`: cost per unit rises, but far
  slower than linearly.
- **Research is priced by ordinal, not identity.** `getResearchCostForCount(n)`
  prices the *n*-th tech bought in the **current age** at
  `base × factor^(n^exponent − 1)`, keyed on the age, never on which tech it is
  (Ancient: `200 · 12^(√n − 1)` science). Therefore:
  - every tech available in an age costs **exactly the same**;
  - any path buying all 23 Age-0 techs costs the same total (10 131 950
    science) whatever the order — so price **cannot** rank research options;
  - price only prices *delay*, which is why idling research is costly, and
    that is an argument never to stall, never an argument to reorder;
  - a tech bought from an earlier age is priced at the current age's next
    price and does **not** advance `n`.

## 1.5 Gates

Entering an age is gated on **battles won** plus a **building threshold** —
never on research. Research still gates Age-1 indirectly and hard: it unlocks
the bronze units needed to win Wolf Pack and **Troy**, and its bonuses
compound into everything downstream.

## 1.6 Age progression — the exact entry condition

`CivilizationState.canEnterAge(ageId)` is the whole gate. All four must hold:

1. `ageId` is a real age and **not** already in `enteredAges` (idempotent).
2. `getCurrentAge()?.key === ageId` — you may only complete the age you are in.
3. **Every encounter whose `age` equals this age's index is won.**
4. **Total buildings ≥ the target** for this age.

Two details that are easy to get wrong:

- **Research is *not* part of the gate.** No condition reads `boughtResearch`.
  Research still gates Age-1 indirectly: it unlocks the bronze units needed to
  win Wolf Pack and **Troy**, and its bonuses compound downstream.
- **The building target belongs to the *next* age.**
  `getAgeBuildingTarget(age)` returns `ageDefinitions[index + 1].buildingThreshold`,
  falling back to the current age's own. So completing Ancient (index 0) is
  measured against **Iron Age's** threshold, not Ancient's. Ages' `unlocks` fire
  on `enterAge(id)`, so they are **completion rewards** — Ancient's bonuses
  arrive when Ancient is completed.

- **Entering an age is an *action*, not a passive state.** `enterAge` costs one of
  the 5 action slots (§1.3), and the simulation logs a rejected `enterAge` when
  `canEnterAge` is false. Any optimiser must emit the action, not merely satisfy
  the predicate.

| to complete age | key | needs this many buildings |
| --- | --- | --- |
| 0 | `age0` | **1.500e+3** (target of `age1`) |
| 1 | `age1` | **1.500e+4** (target of `age2`) |
| 2 | `age2` | **1.500e+6** (target of `age3`) |
| 3 | `age3` | **1.500e+7** (target of `age4`) |
| 4 | `age4` | **1.500e+8** (target of `age5`) |
| 5 | `age5` | **1.500e+9** (target of `age6`) |
| 6 | `age6` | **1.500e+9** |

## 1.7 The battle algorithm

`src/game/battle.ts`. Fully **deterministic** — damage has no random component,
so the same armies always produce the same battle. The seed is a battle
fingerprint (battle id + both army signatures) kept only for logging/replay.

### Representation and constants

A stack is **one aggregate hit-point pool**, never one object per unit — so a
million spearmen cost the same to simulate as one, and a battle always finishes
in bounded time. Effective hit points per unit:

```
hitPoints  = hp / (1 − min(armor, 0.9))      // armour is a % reduction, capped at 90%
livingCount = ceil(hpPool / hitPoints)
```

| constant | value | meaning |
| --- | --- | --- |
| `initialDistance` | **20** | armies deploy this far apart; range gates who may fire |
| `maximumRounds` | **200** | unresolved by then ⇒ `stalemate`, counted as a loss |
| `bonusVsMultiplier` | **1.5** | derived stat: damage multiplier against a countered tag; Submersible Hulls multiplies it by 2 |
| `screeningShare` | **0.25** | normal and protective screening pools; combined cap **0.50** |

### One round (one second of playback)

The lines close a little, then **every stack that can reach an enemy fires
once, in speed order**, then the lines close again.

**Who can hit whom (`canReach`)** — the attacker's `canHit` domains must include
the target's `domain`; `distance <= attacker.range`; an `air` target needs
`range > 1`; and **ground cannot hit naval at `range <= 3`** — the rule that
makes naval viable at all.

**Damage multipliers (`matchupMultiplier`)** — all four multiply together:

```
×bonusVsMultiplier  attacker.bonusVs intersects target.tags
×1.2            air attacker vs naval target
×(range / 10)   naval attacker vs ground target   ← ships scale WITH their range
×0.3            air target hit by a range<=1 attacker
```

The naval term is **scaling, not flat**: a longer-ranged ship hits ground
harder. That is the sharpest available lever on the naval balance question.

Two **formation-based** multipliers also apply, read from each formation's
data: a formation may declare `damageDealtVs` (e.g. `pike_square` deals ×1.5 vs
`cavalry`, ×0.8 vs `ranged`) and/or `damageTakenVs` (e.g. `turtle` takes ×0.7
from any `ranged` attacker — missile-fire resistance).

### Target selection — orders and target selectors

`Hunt the weak` (`focus_weak`) is the default from Age 0. `standard` is no
longer selectable; existing saves translate it to `focus_weak`.

| unlock age | selectable orders |
| --- | --- |
| 0–2 | `focus_weak` |
| 3+ | `focus_weak`, `focus_strong`, `focus_counter`, `protect_ranged` |

| order | behavior |
| --- | --- |
| `focus_weak` | target the reachable enemy with the lowest remaining HP pool |
| `focus_strong` | target the reachable enemy with the highest remaining HP pool |
| `focus_counter` | target the weakest countered foe, else the weakest |
| `protect_ranged` | keeps weak targeting, screens any ally, and deals 25 % less attack damage |

Target priority is a separate per-unit selector, independent of the order.
Choose either a domain or a tag; setting one clears the other:

| unlock age | selector | behavior |
| --- | --- | --- |
| 5 | `target_domain` | prioritize a selected domain among reachable enemies |
| 6 | `tag_focus` | prioritize a selected tag among reachable enemies |

If the selected domain or tag has a reachable target, the weakest matching
foe is chosen. Otherwise the selected order applies. Every choice falls back
to a reachable target.

### Screening

Ground infantry normally share **25 % total** of an attack aimed at ranged
or siege allies. `protect_ranged` units can screen any ally and share a
separate **25 % total** pool. The combined share is capped at **50 %**; a
normal screener with the order can receive from both pools. Without the
order, the previous-age 25 % total is unchanged. The damage is divided
before each recipient's matchup modifiers are applied.

### Outcome and consequences

`simulateBattle` → `{ rounds, outcome, playerSurvivors, enemySurvivors }`.
**Units are never lost** — `resolveBattle()` restores post-battle counts, so a
defeat costs the opportunity, not the army. Outcome is `player` | `enemy` |
`stalemate`, the last counting as a loss. The UI plays back 1 round/sec.

A battle also feeds `defeatEncounter(id)`: idempotent, appends the id, records
the fastest victory, and applies the encounter's victory bonuses.

### Research costs in full

Each age carries a price schedule in `ages.json`:

```ts
research: { base, factor }
```

and the **n-th** tech bought in that age costs `base × factor^(√n − 1)` science,
with `n` counting only techs bought *in that age*. The schedule is read from
`getCurrentAge()`, so **entering a new age restarts the curve** at that age's
own `base` with a fresh counter — that is the whole reason the bases leap by
orders of magnitude below.

| age | `base` (1st tech) | `factor` (curve climb) |
| --- | --- | --- |
| `age0` | 200 | 12 |
| `age1` | 1.000e+9 | 230 |
| `age2` | 1.000e+21 | 41 |
| `age3` | 1.000e+58 | 4.5 |
| `age4` | 2.000e+87 | 5 |
| `age5` | 1.000e+33 | 2.000e+6 |
| `age6` | 1.000e+39 | 2.000e+7 |

`costMultipliers` (per-age resource price scaling, `getResourceCostMultiplier`)
are **all empty today** — the field is wired but carries no data.

### What the curve actually costs

Computed from the schedules above. Cumulative = everything bought so far in that
age; the ratio is marginal cost ÷ previous marginal cost.

**Ancient** (`age0`, 23 techs, base 200, factor 12)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 200 | 200 | — |
| 2 | 559.811 | 759.811 | 2.80 |
| 3 | 1.233e+3 | 1.993e+3 | 2.20 |
| 4 | 2.400e+3 | 4.393e+3 | 1.95 |
| 5 | 4.315e+3 | 8.708e+3 | 1.80 |
| 6 | 7.333e+3 | 1.604e+4 | 1.70 |
| 7 | 1.194e+4 | 2.798e+4 | 1.63 |
| 8 | 1.880e+4 | 4.679e+4 | 1.57 |
| 9 | 2.880e+4 | 7.559e+4 | 1.53 |
| 10 | 4.310e+4 | 1.187e+5 | 1.50 |
| … | | | |
| 23 | 2.497e+6 | see below | |

All 23: **1.013e+7** science in total. The last tech alone costs **2.497e+6** — 24.6% of everything that age spends on research.

**Iron Age** (`age1`, 24 techs, base 1.000e+9, factor 230)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 1.000e+9 | 1.000e+9 | — |
| 2 | 9.512e+9 | 1.051e+10 | 9.51 |
| 3 | 5.357e+10 | 6.408e+10 | 5.63 |
| 4 | 2.300e+11 | 2.941e+11 | 4.29 |
| 5 | 8.303e+11 | 1.124e+12 | 3.61 |
| 6 | 2.650e+12 | 3.775e+12 | 3.19 |
| 7 | 7.706e+12 | 1.148e+13 | 2.91 |
| 8 | 2.081e+13 | 3.229e+13 | 2.70 |
| 9 | 5.290e+13 | 8.519e+13 | 2.54 |
| 10 | 1.279e+14 | 2.130e+14 | 2.42 |
| … | | | |
| 24 | 1.616e+18 | see below | |

All 24: **3.684e+18** science in total. The last tech alone costs **1.616e+18** — 43.9% of everything that age spends on research.

**Classical** (`age2`, 24 techs, base 1.000e+21, factor 41)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 1.000e+21 | 1.000e+21 | — |
| 2 | 1.258e+22 | 1.358e+22 | 12.58 |
| 3 | 1.158e+23 | 1.293e+23 | 9.20 |
| 4 | 8.889e+23 | 1.018e+24 | 7.68 |
| 5 | 6.024e+24 | 7.042e+24 | 6.78 |
| 6 | 3.716e+25 | 4.420e+25 | 6.17 |
| 7 | 2.127e+26 | 2.569e+26 | 5.73 |
| 8 | 1.145e+27 | 1.402e+27 | 5.38 |
| 9 | 5.854e+27 | 7.257e+27 | 5.11 |
| 10 | 2.861e+28 | 3.587e+28 | 4.89 |
| … | | | |
| 24 | 7.499e+36 | see below | |

All 24: **1.043e+37** science in total. The last tech alone costs **7.499e+36** — 71.9% of everything that age spends on research.

**Middle Ages** (`age3`, 24 techs, base 1.000e+58, factor 4.5)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 1.000e+58 | 1.000e+58 | — |
| 2 | 4.500e+58 | 5.500e+58 | 4.50 |
| 3 | 2.025e+59 | 2.575e+59 | 4.50 |
| 4 | 9.112e+59 | 1.169e+60 | 4.50 |
| 5 | 4.101e+60 | 5.269e+60 | 4.50 |
| 6 | 1.845e+61 | 2.372e+61 | 4.50 |
| 7 | 8.304e+61 | 1.068e+62 | 4.50 |
| 8 | 3.737e+62 | 4.804e+62 | 4.50 |
| 9 | 1.682e+63 | 2.162e+63 | 4.50 |
| 10 | 7.567e+63 | 9.729e+63 | 4.50 |
| … | | | |
| 24 | 1.057e+73 | see below | |

All 24: **1.358e+73** science in total. The last tech alone costs **1.057e+73** — 77.8% of everything that age spends on research.

**Renaissance** (`age4`, 23 techs, base 2.000e+87, factor 5)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 2.000e+87 | 2.000e+87 | — |
| 2 | 1.120e+88 | 1.320e+88 | 5.60 |
| 3 | 6.567e+88 | 7.887e+88 | 5.86 |
| 4 | 3.968e+89 | 4.757e+89 | 6.04 |
| 5 | 2.453e+90 | 2.929e+90 | 6.18 |
| 6 | 1.545e+91 | 1.838e+91 | 6.30 |
| 7 | 9.882e+91 | 1.172e+92 | 6.40 |
| 8 | 6.405e+92 | 7.577e+92 | 6.48 |
| 9 | 4.200e+93 | 4.958e+93 | 6.56 |
| 10 | 2.784e+94 | 3.280e+94 | 6.63 |
| … | | | |
| 23 | 2.553e+105 | see below | |

All 23: **2.965e+105** science in total. The last tech alone costs **2.553e+105** — 86.1% of everything that age spends on research.

**Industrial** (`age5`, 22 techs, base 1.000e+33, factor 2000000)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 1.000e+33 | 1.000e+33 | — |
| 2 | 4.074e+35 | 4.084e+35 | 407.35 |
| 3 | 4.099e+37 | 4.140e+37 | 100.62 |
| 4 | 2.000e+39 | 2.041e+39 | 48.79 |
| 5 | 6.145e+40 | 6.349e+40 | 30.72 |
| 6 | 1.359e+42 | 1.423e+42 | 22.12 |
| 7 | 2.344e+43 | 2.486e+43 | 17.24 |
| 8 | 3.319e+44 | 3.567e+44 | 14.16 |
| 9 | 4.000e+45 | 4.357e+45 | 12.05 |
| 10 | 4.213e+46 | 4.649e+46 | 10.53 |
| … | | | |
| 22 | 1.792e+56 | see below | |

All 22: **2.261e+56** science in total. The last tech alone costs **1.792e+56** — 79.3% of everything that age spends on research.

**Modern / Space** (`age6`, 40 techs, base 1.000e+39, factor 20000000)

| n | marginal | cumulative | ×prev |
| --- | --- | --- | --- |
| 1 | 1.000e+39 | 1.000e+39 | — |
| 2 | 1.057e+42 | 1.058e+42 | 1057.27 |
| 3 | 2.212e+44 | 2.222e+44 | 209.19 |
| 4 | 2.000e+46 | 2.022e+46 | 90.43 |
| 5 | 1.058e+48 | 1.078e+48 | 52.91 |
| 6 | 3.826e+49 | 3.934e+49 | 36.16 |
| 7 | 1.037e+51 | 1.076e+51 | 27.10 |
| 8 | 2.236e+52 | 2.343e+52 | 21.56 |
| 9 | 4.000e+53 | 4.234e+53 | 17.89 |
| 10 | 6.121e+54 | 6.545e+54 | 15.30 |
| … | | | |
| 40 | 7.494e+77 | see below | |

All 40: **1.014e+78** science in total. The last tech alone costs **7.494e+77** — 73.9% of everything that age spends on research.

Three consequences worth internalising:

- **Order is free.** Because the price keys on the ordinal `n`, *not* the tech,
  any ordering of the same 23 Age-0 techs costs the identical total. Research
  order cannot be optimised through cost saving — only through *when* you buy.
- **Buying early is buying cheap.** Every tech you buy raises the price of every
  later one, so idling research is a loan against a rising price. This is the one
  place where "cost-aware" reasoning is real: it argues never to stall, and it
  says nothing about *which* tech to pick.
- **An earlier-age tech bought late costs full current-age price** and does not
  advance `n`. Back-filling Ancient techs in the Iron Age is therefore a pure
  drain on the Iron Age's own curve — it does not get cheaper, and it does not
  earn a discount.

Research is a **buyable**, so it takes the same four cost reductions as
buildings and units (`base → factor → percent → flat`, §13.1, clamped at 0) —
but only ones naming `"research"` explicitly: `allBuildings` never reaches it,
because research is not a building.

### Worked example - how an enhancer reaches `computeResourceRate`

This is the calculation most easily misread, so it is spelled out against real
numbers lifted from a finished `balanced` Age-1 run.

**`farmEnhancer9` (tier 0) grants, verbatim:**

```json
[{"type":"attributeFlat",       "destination":"farmPower",   "value":1},
 {"type":"attributeMultiplier", "destination":"farmCapacity","value":10},
 {"type":"attributeMultiplier", "destination":"food",       "value":2}]
```

At the end of that run: **F = 177 farms**, **2 farm enhancers** bought,
**`farmPower` = 3.6**. The engine's own factors for `food` were:

| term | value | where it comes from |
| --- | --- | --- |
| `additional` | `[251, 2, 3, 6, 21]` | 251 food workers, then research flats |
| `multiplicative` | `[2,2,2,1.2,4,3,2,2,2,10,2,2,2,2,2]` | 2 from each of the 2 enhancers; the rest from research |
| `additiveMultiplier` | `[31095.94]` | **the farms, exponent-scaled** (below) |
| `drain` | `[1000]` | citizens |

### ⚠ Building multipliers are exponent-scaled by `buildingPower`

This is the single most misreadable line in the engine. A building's
`additiveMultiplier` is **not** `perBuilding × count`. It is:

```
  perBuilding x count          raised to the power of  buildingPower
  = (0.10 x F) ^ farmPower
```

Verified against the run above: `(0.10 × 177) ^ 3.6 = 31095.94`, which is
exactly the `additiveMultiplier` entry. At the naive linear reading it would
have been `0.10 × 177 = 17.7` — **wrong by a factor of ~1760**.

So the two "+10% per farm" ideas behave completely differently:

| farmPower | farms=10 | farms=100 | farms=177 | shape |
| --- | --- | --- | --- | --- |
| 1 (base) | 1.0 | 10.0 | 17.7 | linear |
| 2 | 1.0 | 100 | 313.8 | quadratic |
| 3.6 (2 enhancers + Iron Age) | 3.98 | 3981 | 31096 | strongly super-linear |

**`buildingPower` grows**, so the same farm count is worth progressively more:

```
  farmPower = base power (1, from the definition's `power` field)
            + Σ attributeFlat on `farmPower`   (+1 per farm enhancer bought)
            × Π attributeMultiplier on `farmPower` (ages, research, encounters)
```

In that run: `(1 + 2 enhancers) × 1.2 (Iron Age) = 3.6`. Buying enhancers
therefore has a **double effect** - it doubles food directly *and* raises the
exponent on the farm contribution, so existing farms become worth more too.
That coupling is the real reason enhancer tiers are worth chasing, and it is
not visible from the bonus rows alone.

### The full rate for that run

```
  rate = (Σ additional) × (Π multiplicative) × (1 + Σ additiveMultiplier) − Σ drain

       = (251 + 2 + 3 + 6 + 21)   <- 283
         × 2^11 × 1.2 × 4 × 3 × 10 <- 294912   (all 15 multipliers, compounding)
         × (1 + 31095.94)          <- 31096.94  (the farms, super-linear)
         − 1000                     <- 177 citizens draining food
       = 2,595,354,010,563 food/s
```

Reading `attributeMultiplier: 2` as "+2 food" or "+200% food" would both be
wrong: it is a **factor in a product**, and with 15 of them the compounding is
where nearly all of the output comes from - not from the farm count.

### The upgrade chains, and what each tier does

Two families with different shapes. **Primary** chains (farm, lumberYard,
quarry, goldMine) grant capacity; **advanced** chains (barracks, university,
smithy, market) do not:

| tier | unlocks at | primary adds | advanced adds |
| --- | --- | --- | --- |
| 0 | 9 | `farmPower` +1, `farmCapacity` x10, `food` x2 | power +1, resource production +1, resource x2 |
| 1–2 | 98, 980 | as above, + `costReductionPercent` 0.5 from tier 2 | same |
| 3–5 | 9 800 … 980 000 | as above | as above |
| 6–7 | 9.8e6, 9.8e7 | + `costReductionFactor` 0.99 from tier 6 | same |

Each tier is a **one-shot purchase that applies permanently** and then
disappears from the Upgrades tab. Thresholds are ×10 apart, so chains are
logarithmically spaced: the marginal value of the last tier is far lower than
the first. Because advanced chains grant no capacity, `barracks`/`university`/
`smithy`/`market` are hard-capped at 11 and only **tier 0 is reachable** today
- do not plan around their higher tiers without first adding a capacity source.

`costReductionFactor 0.99` means the buyable's growth factor is raised to the
**power 0.99**, i.e. `max(1.001, F^0.99)` - the log-growth exponent scales by
exactly 0.99, so the meaning is "grow at 99% of the default rate" and it means
the same thing at every factor.

---

# Part 2 — Content

## Attributes

Defined in code (`src/game/attributes.ts`), not in a payload: gatherables
`food`, `wood`, `stone`, `gold`; tracked `population`, `science`, `military`,
`metalwork`, `trade`; one capacity resource per building; derived stats
`clickPower`, `autoClickRate`, `armyPower`.

## Buildings (11)

| key | name | costs | max | power | available |
| --- | --- | --- | --- | --- | --- |
| `people` | Citizen | food 10×2.5 | 0 | — | yes |
| `house` | House | wood 10×12 + stone 100×0 | 0 | 0 | yes |
| `farm` | Farm | food 10×8 + wood 10×8 | 10 | 1 | yes |
| `lumberYard` | Lumber Yard | wood 10×8 + stone 5×8 | 10 | 1 | yes |
| `quarry` | Quarry | stone 20×8 | 10 | 1 | yes |
| `goldMine` | Gold Mine | wood 100×8 + stone 50×8 | 10 | 1 | yes |
| `townHall` | Town Hall | wood 1.000e+4×15 + stone 7.500e+3×15 + gold 1.250e+4×15 | 1 | 0 | yes |
| `barracks` | Barracks | wood 1.000e+4×10 + stone 1.000e+3×12 + food 5.000e+3×10 | 10 | 1 | yes |
| `university` | University | wood 1.000e+4×10 + stone 1.000e+4×12 + gold 7.500e+3×10 | 10 | 1 | yes |
| `smithy` | Smithy | wood 1.000e+6×12 + stone 1.000e+6×12 | 10 | 1 | yes |
| `market` | Market | wood 2.500e+7×12 + stone 2.500e+7×12 + gold 1.000e+7×12 | 10 | 1 | yes |

### Building effects (verbatim from the payload)

- **`people`** — `{"resourceDrain":{"resource":"food","amount":1,"power":"none"}}`
- **`house`** — `{"capacityProvided":{"building":"people","perBuilding":10,"power":"none"},"bonus":[{"type":"attributeMultiplier","destination":"basicProduction.worker.efficiency","value":0.00002,"power":"exponent"}]}`
- **`farm`** — `{"additiveMultiplier":{"resource":"food","perBuilding":0.1,"power":"exponent"}}`
- **`lumberYard`** — `{"additiveMultiplier":{"resource":"wood","perBuilding":0.1,"power":"exponent"}}`
- **`quarry`** — `{"additiveMultiplier":{"resource":"stone","perBuilding":0.1,"power":"exponent"}}`
- **`goldMine`** — `{"additiveMultiplier":{"resource":"gold","perBuilding":0.1,"power":"exponent"}}`
- **`townHall`** — `{"capacityProvided":[{"building":"house","perBuilding":10,"power":"none"},{"building":"barracks","perBuilding":1,"power":"none"},{"building":"university","perBuilding":1,"power":"none"},{"building":"smithy","perBuilding":1,"power":"none"},{"building":"market","perBuilding":1,"power":"none"}],"bonus":[{"type":"attributeMultiplier","destination":"advancedProduction.worker.efficiency","value":0.00004,"power":"exponent"}]}`
- **`barracks`** — `{"resourceProduction":{"resource":"military","amount":1,"power":"multiply"},"additiveMultiplier":{"resource":"military","perBuilding":0.05,"power":"exponent"}}`
- **`university`** — `{"resourceProduction":{"resource":"science","amount":1,"power":"multiply"},"additiveMultiplier":{"resource":"science","perBuilding":0.05,"power":"exponent"}}`
- **`smithy`** — `{"resourceProduction":{"resource":"metalwork","amount":1,"power":"multiply"},"additiveMultiplier":{"resource":"metalwork","perBuilding":0.05,"power":"exponent"}}`
- **`market`** — `{"resourceProduction":{"resource":"trade","amount":1,"power":"multiply"},"additiveMultiplier":{"resource":"trade","perBuilding":0.05,"power":"exponent"}}`

## Research (180)

| age | count | ids |
| --- | --- | --- |
| 0 | 23 | `agriculture`, `pottery`, `animal_husbandry`, `sling_throwing`, `mining`, `stone_working`, `forestry`, `weaving`, `writing`, `calendar`, `city_planning`, `tribal_organization`, `archery_mechanics`, `flint_knapping`, `domestication`, `trapping`, `woodcraft_hulls`, `bronze_smelting`, `bronze_casting`, `wheel_axle`, `composite_bowcraft`, `galley_design`, `torsion_physics` |
| 1 | 24 | `iron_mining`, `currency`, `masonry`, `trade_routes`, `mathematics`, `alphabet`, `irrigation`, `code_of_laws`, `road_networks`, `metallurgy_prep`, `shipbuilding_principles`, `philosophy_fundamentals`, `iron_working`, `iron_forging`, `iron_chariotry`, `horsemanship`, `ram_hulls`, `howdah_mounting`, `engineered_siegecraft`, `heavy_oar_arrays`, `iron_shielding`, `cavalry_formations`, `coastal_forts`, `berserker_warbands` |
| 2 | 24 | `aqueducts`, `drama_poetry`, `civil_service`, `logic`, `currency_standard`, `surveying`, `crop_rotation`, `lumber_mills`, `architecture`, `banking_concepts`, `aesthetics`, `scholasticism`, `legion_discipline`, `phalanx_doctrine`, `shock_cavalry`, `recurve_archery`, `heavy_counterweights`, `incendiary_weapons`, `subterfuge`, `armed_merchant_navies`, `armor_layering`, `siege_logistics`, `naval_ramming`, `martial_drill` |
| 3 | 24 | `feudalism`, `guilds`, `windmills`, `water_power`, `gothic_architecture`, `cartography`, `universities`, `patronage`, `manorialism`, `mining_shafts`, `craftsmanship`, `almanacs`, `plate_armor`, `yew_bowcraft`, `steel_crossbows`, `professional_men_at_arms`, `trebuchet_physics`, `clinker_building`, `raiding_vessels`, `early_black_powder`, `rigging_sails`, `castle_fortification`, `crossbow_drills`, `chivalric_code` |
| 4 | 23 | `printing_press`, `double_entry_bookkeeping`, `scientific_method`, `humanism`, `metallurgy`, `perspective_drawing`, `banking_houses`, `enclosure_acts`, `naval_academies`, `clockwork_mechanics`, `global_exploration`, `matchlock_mechanisms`, `tercio_formations`, `mounted_firearms`, `heavy_cavalry_pistols`, `cast_bronze_cannon`, `broadside_warfare`, `sailing_rigging`, `letters_of_marque`, `gunpowder_standardization`, `rock_blasting`, `star_fortresses`, `naval_bombardment` |
| 5 | 22 | `steam_engine`, `industrialization`, `assembly_line`, `electricity`, `corporations`, `railroads`, `telegraph`, `internal_combustion`, `synthetic_fertilizers`, `refining`, `pharmaceuticals`, `rifled_barrels`, `minie_ball_ammunition`, `industrial_cavalry_tactics`, `lancer_charges`, `rapid_fire_mechanics`, `ironclad_armor`, `lighter_than_air_flight`, `aeronautics`, `heavy_rifled_artillery`, `submersible_hulls`, `trench_warfare` |
| 6 | 40 | `radio_broadcasting`, `commercial_aviation`, `synthetic_materials`, `domestic_refrigeration`, `television_broadcasting`, `electronic_engineering`, `computers`, `nuclear_fission`, `internet`, `automation`, `genomics`, `renewable_energy`, `globalization`, `microprocessors`, `spaceflight`, `quantum_computing`, `nanotechnology`, `stormtrooper_tactics`, `combined_arms_armor`, `motorized_infantry`, `armored_warfare`, `piston_engine_fighters`, `strategic_bombing`, `naval_aviation`, `dreadnought_armor`, `assault_rifles`, `composite_armor`, `stealth_technology`, `guided_missiles`, `armored_cavalry_doctrine`, `unmanned_aerial_systems`, `helicopter_rotor_systems`, `rocket_artillery`, `nuclear_propulsion`, `special_operations`, `radar_low_observability`, `orbital_arrays`, `particle_beams`, `exoskeletons`, `interstellar_infantry` |

### Research bonuses — the multipliers actually worth tuning

- **age 0 `agriculture`** (civilian) — attributeMultiplier → food (2); costReductionPercent → farm.costs.all (0.5)
- **age 0 `pottery`** (civilian) — costReductionPercent → house.costs.all (0.5); attributeMultiplier → food (2) prereq: agriculture
- **age 0 `animal_husbandry`** (civilian) — attributeMultiplier → food (2); attributeMultiplier → wood (2) prereq: agriculture
- **age 0 `sling_throwing`** (civilian) — attributeMultiplier → food (2) prereq: pottery unlocks: slinger
- **age 0 `mining`** (civilian) — attributeMultiplier → stone (2); attributeMultiplier → gold (2) prereq: agriculture
- **age 0 `stone_working`** (civilian) — costReductionPercent → allBuildings.costs.all (0.5); attributeMultiplier → stone (10) prereq: mining
- **age 0 `forestry`** (civilian) — attributeMultiplier → wood (2); costReductionPercent → allBuildings.costs.all (0.5) prereq: agriculture
- **age 0 `weaving`** (civilian) — attributeMultiplier → gold (2); attributeMultiplier → food (2) prereq: animal_husbandry
- **age 0 `writing`** (civilian) — attributeMultiplier → science (10); costReductionPercent → allBuildings.costs.all (0.5) prereq: pottery
- **age 0 `calendar`** (civilian) — attributeMultiplier → food (2); costReductionPercent → allBuildings.costs.all (0.5) prereq: writing
- **age 0 `city_planning`** (civilian) — costReductionPercent → allBuildings.costs.all (0.5); attributeMultiplier → allProduction (2) prereq: stone_working, writing
- **age 0 `tribal_organization`** (military) — attributeMultiplier → tag.infantry.attack (1.25); attributeMultiplier → tag.infantry.hp (1.25); attributeMultiplier → military (2) prereq: agriculture
- **age 0 `archery_mechanics`** (military) — costReductionPercent → allUnits.costs.all (0.5); attributeMultiplier → tag.ranged.attack (1.25) prereq: tribal_organization
- **age 0 `flint_knapping`** (military) — attributeMultiplier → tag.ranged.attack (1.25); attributeMultiplier → military (2) prereq: sling_throwing, archery_mechanics unlocks: archer_prehist
- **age 0 `domestication`** (military) — attributeMultiplier → food (10); attributeMultiplier → unitAll.attack (1.25) prereq: tribal_organization
- **age 0 `trapping`** (military) — attributeMultiplier → food (2); attributeMultiplier → gold (2); costReductionPercent → allUnits.costs.all (0.5) prereq: domestication
- **age 0 `woodcraft_hulls`** (military) — costReductionPercent → allUnits.costs.all (0.5) prereq: tribal_organization unlocks: canoe
- **age 0 `bronze_smelting`** (military) — attributeMultiplier → tag.infantry.attack (1.25) prereq: tribal_organization, mining unlocks: spearman_bronze
- **age 0 `bronze_casting`** (military) — attributeMultiplier → tag.infantry.hp (1.25) prereq: bronze_smelting unlocks: axeman_bronze
- **age 0 `wheel_axle`** (military) — attributeMultiplier → unitAll.attack (1.25) prereq: bronze_smelting unlocks: chariot_bronze
- **age 0 `composite_bowcraft`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: flint_knapping, bronze_casting unlocks: bowman_bronze
- **age 0 `galley_design`** (military) — attributeMultiplier → tag.ranged.attack (1.25) prereq: woodcraft_hulls, bronze_casting unlocks: trireme_bronze
- **age 1 `iron_mining`** (civilian) — attributeMultiplier → metalwork (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: stone_working, bronze_smelting
- **age 1 `currency`** (civilian) — attributeMultiplier → trade (3); costReductionPercent → allBuildings.costs.all (0.5) prereq: writing, shipbuilding_principles
- **age 1 `masonry`** (civilian) — attributeMultiplier → TownHall.capacity (2); costReductionPercent → townHall.costs.all (0.5); costReductionFactor → house.costs.all.factor (0.8) prereq: city_planning
- **age 1 `trade_routes`** (civilian) — attributeMultiplier → trade (20); attributeMultiplier → allProduction (2); attributeMultiplier → Market.capacity (2) prereq: currency
- **age 1 `mathematics`** (civilian) — attributeMultiplier → trade (10); attributeMultiplier → University.capacity (2) prereq: currency
- **age 1 `alphabet`** (civilian) — attributeMultiplier → science (3); costReductionPercent → allBuildings.costs.all (0.5); costReductionPercent → people.costs.all (0.9) prereq: writing
- **age 1 `irrigation`** (civilian) — attributeMultiplier → food (100); costReductionPercent → allBuildings.costs.all (0.9) prereq: calendar
- **age 1 `code_of_laws`** (civilian) — costReductionPercent → allBuildings.costs.all (0.75); attributeMultiplier → allProduction (3) prereq: alphabet
- **age 1 `road_networks`** (civilian) — attributeMultiplier → trade (10); attributeMultiplier → science (10); attributeMultiplier → allProduction (2) prereq: trade_routes, masonry
- **age 1 `metallurgy_prep`** (civilian) — attributeMultiplier → stone (100); attributeMultiplier → gold (3); attributeMultiplier → Smithy.capacity (2) prereq: iron_mining
- **age 1 `shipbuilding_principles`** (civilian) — costReductionPercent → tag.naval.costs.all (0.75); attributeMultiplier → trade (3) prereq: galley_design
- **age 1 `philosophy_fundamentals`** (civilian) — attributeMultiplier → science (3); attributeMultiplier → allProduction (3) prereq: alphabet
- **age 0 `torsion_physics`** (military) — attributeMultiplier → unitAll.attack (1.5); costReductionPercent → allUnits.costs.all (0.5) prereq: wheel_axle, composite_bowcraft unlocks: catapult_ancient
- **age 1 `iron_forging`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: iron_working unlocks: swordsman_iron
- **age 1 `iron_chariotry`** (military) — attributeMultiplier → tag.armored.attack (1.5); attributeMultiplier → military (3) prereq: wheel_axle, iron_working unlocks: chariot_iron
- **age 1 `horsemanship`** (military) — attributeMultiplier → tag.armored.attack (1.5); attributeMultiplier → trade (5) prereq: domestication, irrigation unlocks: cavalry_iron
- **age 1 `ram_hulls`** (military) — attributeMultiplier → tag.naval.attack (1.5); attributeMultiplier → wood (100) prereq: galley_design, shipbuilding_principles unlocks: war_galley_iron
- **age 1 `howdah_mounting`** (military) — attributeMultiplier → tag.armored.attack (2) prereq: trapping, iron_working unlocks: elephant_iron
- **age 1 `engineered_siegecraft`** (military) — attributeMultiplier → tag.ranged.attack (5) prereq: torsion_physics, mathematics unlocks: ballista
- **age 1 `heavy_oar_arrays`** (military) — attributeMultiplier → tag.naval.attack (1.5); attributeMultiplier → tag.naval.hp (1.5) prereq: ram_hulls unlocks: quinquereme
- **age 1 `iron_shielding`** (military) — attributeMultiplier → unitAll.hp (1.25); costReductionFactor → domain.ground.costs.all.factor (0.9) prereq: iron_forging
- **age 1 `cavalry_formations`** (military) — attributeMultiplier → tag.armored.attack (1.5); costReductionPercent → tag.cavalry.costs.all (0.75); attributeMultiplier → military (3) prereq: horsemanship
- **age 1 `coastal_forts`** (military) — attributeMultiplier → tag.naval.hp (2); costReductionPercent → tag.naval.costs.all (0.5) prereq: heavy_oar_arrays, masonry
- **age 1 `berserker_warbands`** (military) — attributeMultiplier → unitAll.attack (2) prereq: howdah_mounting, coastal_forts unlocks: berserker
- **age 2 `aqueducts`** (civilian) — attributeMultiplier → House.capacity (2); attributeMultiplier → food (10) prereq: masonry, mathematics, architecture
- **age 2 `drama_poetry`** (civilian) — attributeMultiplier → allProduction (5); costReductionPercent → allBuildings.costs.all (0.5) prereq: alphabet
- **age 2 `civil_service`** (civilian) — attributeMultiplier → allProduction (10); costReductionFactor → people.costs.all.factor (0.9); costReductionFactor → townHall.costs.all.factor (0.95) prereq: code_of_laws, crop_rotation
- **age 2 `logic`** (civilian) — attributeMultiplier → science (20); costReductionPercent → allBuildings.costs.all (0.75) prereq: philosophy_fundamentals
- **age 2 `currency_standard`** (civilian) — attributeMultiplier → gold (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: currency, logic
- **age 2 `surveying`** (civilian) — attributeMultiplier → stone (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: mathematics
- **age 2 `crop_rotation`** (civilian) — attributeMultiplier → food (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: irrigation
- **age 2 `lumber_mills`** (civilian) — attributeMultiplier → wood (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: forestry, iron_mining
- **age 2 `architecture`** (civilian) — costReductionPercent → allBuildings.costs.all (0.95); attributeMultiplier → allProduction (2) prereq: surveying, lumber_mills
- **age 2 `banking_concepts`** (civilian) — attributeMultiplier → gold (10); attributeFlat → tradeRoutes (1); attributeMultiplier → trade (10) prereq: currency_standard
- **age 2 `aesthetics`** (civilian) — attributeMultiplier → trade (10); attributeMultiplier → metalwork (20) prereq: drama_poetry, architecture
- **age 2 `scholasticism`** (civilian) — attributeMultiplier → science (20); attributeMultiplier → advancedProduction.worker.efficiency (3) prereq: logic
- **age 2 `legion_discipline`** (military) — attributeMultiplier → tag.infantry.hp (2); attributeMultiplier → military (10) prereq: iron_forging unlocks: legionary
- **age 2 `phalanx_doctrine`** (military) — attributeMultiplier → tag.infantry.hp (2); attributeMultiplier → military (10) prereq: iron_working, legion_discipline, civil_service unlocks: hoplite
- **age 2 `shock_cavalry`** (military) — attributeMultiplier → tag.armored.attack (2) prereq: horsemanship, cavalry_formations unlocks: companion
- **age 2 `recurve_archery`** (military) — attributeMultiplier → tag.ranged.attack (2); attributeMultiplier → metalwork (10) prereq: composite_bowcraft, civil_service unlocks: archer_classical
- **age 2 `heavy_counterweights`** (military) — attributeMultiplier → tag.siege.attack (2); attributeFlat → tag.siege.range (2) prereq: engineered_siegecraft, naval_ramming, recurve_archery unlocks: onager
- **age 2 `incendiary_weapons`** (military) — attributeMultiplier → tag.naval.attack (2) prereq: heavy_oar_arrays, siege_logistics unlocks: fire_ship
- **age 2 `subterfuge`** (military) — attributeMultiplier → tag.infantry.hp (1.5); attributeMultiplier → domain.ground.attack (1.5) prereq: martial_drill, code_of_laws unlocks: assassin
- **age 2 `armed_merchant_navies`** (military) — attributeMultiplier → tag.naval.attack (2); attributeMultiplier → trade (100); costReductionPercent → tag.naval.costs.all (0.5) prereq: trade_routes, shipbuilding_principles, naval_ramming unlocks: trader_classical
- **age 2 `armor_layering`** (military) — attributeMultiplier → tag.infantry.hp (2); costReductionPercent → allUnits.costs.all (0.75); attributeMultiplier → metalwork (10) prereq: iron_shielding, phalanx_doctrine, currency_standard
- **age 2 `siege_logistics`** (military) — costReductionPercent → tag.siege.costs.all (0.8); attributeMultiplier → unitAll.attack (1.25) prereq: engineered_siegecraft, recurve_archery
- **age 2 `naval_ramming`** (military) — attributeMultiplier → tag.naval.attack (1.5); costReductionPercent → allUnits.costs.all (0.75); attributeMultiplier → spread (0.5) prereq: heavy_oar_arrays, armor_layering
- **age 2 `martial_drill`** (military) — attributeMultiplier → tag.infantry.attack (2); attributeMultiplier → tag.cavalry.attack (2); attributeMultiplier → military (10) prereq: phalanx_doctrine, shock_cavalry
- **age 3 `feudalism`** (civilian) — attributeMultiplier → food (100); attributeMultiplier → military (10); attributeMultiplier → basicProduction.worker.efficiency (1.5) prereq: civil_service, plate_armor
- **age 3 `guilds`** (civilian) — attributeMultiplier → gold (100); attributeMultiplier → advancedProduction.worker.efficiency (3) prereq: banking_concepts, raiding_vessels
- **age 3 `windmills`** (civilian) — attributeMultiplier → food (2); costReductionPercent → people.costs.all (0.8); costReductionPercent → townHall.costs.all (0.8) prereq: feudalism
- **age 3 `water_power`** (civilian) — attributeMultiplier → wood (100); costReductionPercent → basicProductionBuildings.costs.all (0.75) prereq: lumber_mills
- **age 3 `gothic_architecture`** (civilian) — costReductionPercent → allBuildings.costs.all (0.9); attributeMultiplier → allProduction (2) prereq: architecture, trebuchet_physics
- **age 3 `cartography`** (civilian) — attributeMultiplier → trade (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: trade_routes, rigging_sails
- **age 3 `universities`** (civilian) — attributeMultiplier → science (20); attributeMultiplier → advancedProduction.worker.efficiency (2); costReductionPercent → allBuildings.costs.all (0.5) prereq: scholasticism, almanacs
- **age 3 `patronage`** (civilian) — attributeMultiplier → gold (10); costReductionFactor → barracks.costs.all.factor (0.97); attributeMultiplier → advancedProduction.worker.efficiency (2) prereq: guilds, cartography
- **age 3 `manorialism`** (civilian) — attributeMultiplier → science (10); costReductionPercent → house.costs.all (0.5); costReductionPercent → people.costs.all (0.85) prereq: windmills
- **age 3 `mining_shafts`** (civilian) — attributeMultiplier → stone (100); costReductionPercent → goldMine.costs.all (0.8) prereq: metallurgy_prep, water_power, professional_men_at_arms
- **age 3 `craftsmanship`** (civilian) — attributeMultiplier → metalwork (100); costReductionPercent → allBuildings.costs.all (0.75) prereq: plate_armor
- **age 3 `almanacs`** (civilian) — attributeMultiplier → food (10); attributeMultiplier → basicProduction.worker.efficiency (2) prereq: crop_rotation, manorialism
- **age 3 `plate_armor`** (military) — attributeMultiplier → tag.armored.attack (1.25); attributeMultiplier → tag.armored.armor (1.25); attributeMultiplier → metalwork (10) prereq: shock_cavalry, armor_layering unlocks: knight
- **age 3 `yew_bowcraft`** (military) — attributeMultiplier → tag.ranged.attack (1.25); attributeMultiplier → wood (10) prereq: recurve_archery, craftsmanship unlocks: longbow
- **age 3 `steel_crossbows`** (military) — attributeMultiplier → tag.ranged.attack (1.25); attributeMultiplier → metalwork (10) prereq: recurve_archery, chivalric_code unlocks: crossbow
- **age 3 `professional_men_at_arms`** (military) — attributeMultiplier → tag.infantry.hp (1.25); attributeMultiplier → military (10) prereq: legion_discipline unlocks: man_at_arms
- **age 3 `trebuchet_physics`** (military) — attributeMultiplier → unitAll.attack (1.25); attributeMultiplier → tag.siege.accuracy (1.5); attributeMultiplier → metalwork (10) prereq: heavy_counterweights, craftsmanship, mining_shafts unlocks: trebuchet
- **age 3 `clinker_building`** (military) — attributeMultiplier → tag.naval.attack (1.25); attributeMultiplier → military (10) prereq: shipbuilding_principles, craftsmanship, mining_shafts unlocks: cog
- **age 3 `raiding_vessels`** (military) — attributeMultiplier → tag.naval.attack (1.25); attributeMultiplier → trade (10) prereq: clinker_building, feudalism unlocks: longship
- **age 3 `early_black_powder`** (military) — attributeMultiplier → unitAll.attack (1.25); attributeMultiplier → basicProduction (10) prereq: patronage, universities, crossbow_drills unlocks: bombard
- **age 3 `rigging_sails`** (military) — attributeMultiplier → tag.ranged.attack (1.25); attributeMultiplier → trade (10) prereq: clinker_building unlocks: caravel
- **age 3 `castle_fortification`** (military) — attributeMultiplier → unitAll.hp (1.25); costReductionPercent → allUnits.costs.all (0.5); attributeMultiplier → stone (10) prereq: gothic_architecture
- **age 3 `crossbow_drills`** (military) — attributeMultiplier → tag.ranged.attack (1.25); costReductionPercent → tag.ranged.costs.all (0.5); attributeMultiplier → military (10) prereq: steel_crossbows
- **age 3 `chivalric_code`** (military) — attributeMultiplier → tag.armored.speed (1.25); costReductionPercent → tag.cavalry.costs.all (0.5); attributeMultiplier → military (10) prereq: windmills, yew_bowcraft
- **age 4 `printing_press`** (civilian) — attributeMultiplier → science (100); costReductionPercent → allBuildings.costs.all (0.5) prereq: universities, craftsmanship, perspective_drawing
- **age 4 `double_entry_bookkeeping`** (civilian) — attributeMultiplier → gold (100); costReductionFactor → advancedProductionBuildings.costs.all.factor (0.85) prereq: guilds, gunpowder_standardization
- **age 4 `scientific_method`** (civilian) — attributeMultiplier → science (2); attributeFlat → workerDiversityExponent (0.5) prereq: printing_press
- **age 4 `humanism`** (civilian) — attributeMultiplier → advancedProduction.worker.efficiency (4); costReductionPercent → allBuildings.costs.all (0.75); attributeMultiplier → People.capacity (2) prereq: printing_press
- **age 4 `metallurgy`** (civilian) — attributeMultiplier → metalwork (300); costReductionPercent → allBuildings.costs.all (0.75) prereq: mining_shafts
- **age 4 `perspective_drawing`** (civilian) — attributeMultiplier → allProduction (2); costReductionPercent → allBuildings.costs.all (0.95) prereq: architecture
- **age 4 `banking_houses`** (civilian) — attributeMultiplier → gold (2); attributeMultiplier → Market.capacity (2); costReductionFactor → house.costs.all.factor (0.85); costReductionFactor → people.costs.all.factor (0.85) prereq: double_entry_bookkeeping
- **age 4 `enclosure_acts`** (civilian) — attributeMultiplier → food (1.000e+3); attributeMultiplier → House.capacity (2.5) prereq: windmills, banking_houses
- **age 4 `naval_academies`** (civilian) — attributeMultiplier → trade (100); costReductionFactor → basicProductionBuildings.costs.all.factor (0.85) prereq: cartography, star_fortresses, clockwork_mechanics
- **age 4 `clockwork_mechanics`** (civilian) — attributeMultiplier → workerDiversity.Speed (4); attributeMultiplier → allProduction (2); attributeMultiplier → offlineCap (2) prereq: scientific_method
- **age 4 `global_exploration`** (civilian) — attributeFlat → tradeProductionExponent (0.2); attributeMultiplier → University.capacity (2) prereq: sailing_rigging
- **age 4 `matchlock_mechanisms`** (military) — attributeMultiplier → Smithy.capacity (2) prereq: early_black_powder, steel_crossbows, humanism unlocks: musketeer
- **age 4 `tercio_formations`** (military) — attributeMultiplier → tag.infantry.hp (2); attributeMultiplier → military (100) prereq: professional_men_at_arms, star_fortresses unlocks: pikeman_ren
- **age 4 `mounted_firearms`** (military) — attributeMultiplier → tag.ranged.attack (1.25); attributeMultiplier → food (1.000e+3) prereq: matchlock_mechanisms, chivalric_code unlocks: dragoon_ren
- **age 4 `heavy_cavalry_pistols`** (military) — attributeMultiplier → unitAll.attack (1.25); attributeMultiplier → basicProduction.worker.efficiency (5) prereq: mounted_firearms unlocks: cuirassier
- **age 4 `cast_bronze_cannon`** (military) — attributeMultiplier → unitAll.attack (1.25) prereq: early_black_powder, metallurgy unlocks: cannon
- **age 4 `broadside_warfare`** (military) — attributeMultiplier → tag.naval.attack (1.25); attributeMultiplier → wood (200) prereq: rigging_sails, cast_bronze_cannon unlocks: galleon
- **age 4 `sailing_rigging`** (military) — attributeMultiplier → tag.ranged.attack (1.25) prereq: broadside_warfare, gunpowder_standardization, naval_academies unlocks: frigate_sail
- **age 4 `letters_of_marque`** (military) — attributeMultiplier → tag.naval.attack (1.25); attributeMultiplier → allProduction (100) prereq: global_exploration, banking_houses, naval_bombardment unlocks: privateer
- **age 4 `gunpowder_standardization`** (military) — attributeMultiplier → tag.ranged.attack (2); costReductionPercent → tag.ranged.costs.all (0.9); attributeMultiplier → barracks.capacity (2) prereq: matchlock_mechanisms
- **age 4 `rock_blasting`** (civilian) — attributeMultiplier → stone (250); attributeMultiplier → metalwork (50); costReductionFactor → basicProductionBuildings.costs.all.factor (0.85) prereq: gunpowder_standardization
- **age 4 `star_fortresses`** (military) — attributeMultiplier → unitAll.hp (1.5); costReductionPercent → allUnits.costs.all (0.75); attributeMultiplier → military (100) prereq: castle_fortification, cast_bronze_cannon, perspective_drawing
- **age 4 `naval_bombardment`** (military) — attributeMultiplier → tag.naval.attack (1.25); attributeMultiplier → TownHall.power (2); attributeMultiplier → advancedProduction.worker.efficiency (5) prereq: broadside_warfare
- **age 5 `steam_engine`** (civilian) — attributeMultiplier → allProduction (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: clockwork_mechanics, metallurgy, lancer_charges
- **age 5 `industrialization`** (civilian) — attributeMultiplier → allProduction (100) prereq: lancer_charges
- **age 5 `assembly_line`** (civilian) — costReductionPercent → allBuildings.costs.all (0.01); attributeMultiplier → allProduction (100) prereq: ironclad_armor
- **age 5 `electricity`** (civilian) — attributeMultiplier → science (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: scientific_method, internal_combustion
- **age 5 `corporations`** (civilian) — attributeMultiplier → gold (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: banking_houses, rifled_barrels
- **age 5 `railroads`** (civilian) — attributeFlat → clickPower (10); attributeMultiplier → allProduction (100) prereq: steam_engine, road_networks
- **age 5 `telegraph`** (civilian) — attributeFlat → tradeProductionExponent (0.1) prereq: industrialization
- **age 5 `internal_combustion`** (civilian) — attributeMultiplier → allProduction (100) prereq: railroads
- **age 5 `synthetic_fertilizers`** (civilian) — attributeMultiplier → food (1.000e+3); costReductionPercent → allBuildings.costs.all (0.01); attributeMultiplier → gold (100) prereq: enclosure_acts, aeronautics
- **age 5 `refining`** (civilian) — attributeMultiplier → stone (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: internal_combustion
- **age 5 `pharmaceuticals`** (civilian) — attributeMultiplier → People.capacity (5) prereq: refining, synthetic_fertilizers
- **age 5 `rifled_barrels`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: matchlock_mechanisms, gunpowder_standardization unlocks: line_infantry
- **age 5 `minie_ball_ammunition`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: corporations unlocks: rifleman
- **age 5 `industrial_cavalry_tactics`** (military) — attributeMultiplier → tag.ranged.attack (1.5); attributeMultiplier → tag.cavalry.attack (1.5) prereq: mounted_firearms, railroads, minie_ball_ammunition unlocks: dragoon_ind
- **age 5 `lancer_charges`** (military) — attributeMultiplier → tag.armored.attack (1.5) prereq: heavy_cavalry_pistols, corporations unlocks: lancer
- **age 5 `rapid_fire_mechanics`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: assembly_line unlocks: gatling
- **age 5 `ironclad_armor`** (military) — attributeMultiplier → tag.naval.attack (1.5) prereq: broadside_warfare, industrialization unlocks: ironclad
- **age 5 `lighter_than_air_flight`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: assembly_line, telegraph, electricity unlocks: zeppelin
- **age 5 `aeronautics`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: refining, lighter_than_air_flight unlocks: biplane
- **age 5 `submersible_hulls`** (military) — attributeMultiplier → tag.naval.attack (1.5) prereq: synthetic_fertilizers, heavy_rifled_artillery unlocks: sub_early
- **age 5 `trench_warfare`** (military) — attributeMultiplier → unitAll.hp (1.5); costReductionPercent → allUnits.costs.all (0.01) prereq: rapid_fire_mechanics
- **age 6 `radio_broadcasting`** (civilian) — attributeMultiplier → science (2) prereq: electricity, stormtrooper_tactics
- **age 6 `commercial_aviation`** (civilian) — attributeMultiplier → gold (2) prereq: aeronautics, combined_arms_armor
- **age 6 `synthetic_materials`** (civilian) — attributeMultiplier → wood (2) prereq: refining, pharmaceuticals, stormtrooper_tactics
- **age 6 `domestic_refrigeration`** (civilian) — attributeMultiplier → food (2) prereq: electricity, assembly_line, motorized_infantry
- **age 6 `television_broadcasting`** (civilian) — attributeMultiplier → science (2) prereq: radio_broadcasting, electricity
- **age 6 `electronic_engineering`** (civilian) — attributeMultiplier → science (2) prereq: television_broadcasting, synthetic_materials
- **age 6 `computers`** (civilian) — attributeMultiplier → science (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: naval_aviation, strategic_bombing, dreadnought_armor
- **age 6 `nuclear_fission`** (civilian) — attributeMultiplier → allProduction (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: microprocessors
- **age 6 `internet`** (civilian) — attributeMultiplier → science (100) prereq: computers
- **age 6 `automation`** (civilian) — costReductionPercent → allBuildings.costs.all (0.01); attributeMultiplier → allProduction (100) prereq: assembly_line, assault_rifles
- **age 6 `genomics`** (civilian) — attributeMultiplier → food (100) prereq: pharmaceuticals, internet
- **age 6 `renewable_energy`** (civilian) — attributeMultiplier → allProduction (100) prereq: nuclear_fission
- **age 6 `globalization`** (civilian) — attributeMultiplier → gold (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: internet, assault_rifles
- **age 6 `microprocessors`** (civilian) — attributeFlat → clickPower (10); attributeMultiplier → allProduction (100) prereq: stealth_technology, armored_cavalry_doctrine
- **age 6 `spaceflight`** (civilian) — attributeMultiplier → allProduction (100) prereq: renewable_energy, rocket_artillery
- **age 6 `quantum_computing`** (civilian) — attributeMultiplier → science (100) prereq: nuclear_propulsion
- **age 6 `nanotechnology`** (civilian) — attributeMultiplier → allProduction (100); costReductionPercent → allBuildings.costs.all (0.01) prereq: quantum_computing, renewable_energy
- **age 6 `stormtrooper_tactics`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: trench_warfare unlocks: ww1_infantry
- **age 6 `combined_arms_armor`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: radio_broadcasting unlocks: ww2_infantry
- **age 6 `motorized_infantry`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: electronic_engineering unlocks: dragoon_mech
- **age 6 `armored_warfare`** (military) — attributeMultiplier → tag.armored.attack (1.5) prereq: combined_arms_armor, electronic_engineering unlocks: tank_ww2
- **age 6 `piston_engine_fighters`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: aeronautics, commercial_aviation unlocks: fighter_ww2
- **age 6 `strategic_bombing`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: piston_engine_fighters unlocks: bomber_ww2
- **age 6 `naval_aviation`** (military) — attributeMultiplier → tag.naval.attack (1.5) prereq: domestic_refrigeration unlocks: carrier_ww2
- **age 6 `dreadnought_armor`** (military) — attributeMultiplier → tag.naval.attack (1.5) prereq: ironclad_armor, armored_warfare unlocks: battleship
- **age 6 `composite_armor`** (military) — attributeMultiplier → tag.armored.attack (1.5) prereq: automation, genomics unlocks: tank_abrams
- **age 6 `stealth_technology`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: globalization unlocks: fighter_jet
- **age 6 `guided_missiles`** (military) — attributeMultiplier → tag.naval.attack (1.5) prereq: composite_armor, stealth_technology unlocks: destroyer_modern
- **age 6 `armored_cavalry_doctrine`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: automation unlocks: dragoon_modern
- **age 6 `unmanned_aerial_systems`** (military) — attributeMultiplier → tag.ranged.attack (1.5) prereq: stealth_technology, microprocessors unlocks: drone
- **age 6 `helicopter_rotor_systems`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: microprocessors unlocks: attack_heli
- **age 6 `rocket_artillery`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: heavy_rifled_artillery, guided_missiles unlocks: artillery_modern
- **age 6 `special_operations`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: nuclear_propulsion, helicopter_rotor_systems unlocks: special_forces
- **age 6 `radar_low_observability`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: nuclear_propulsion unlocks: bomber_stealth
- **age 6 `orbital_arrays`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: spaceflight, quantum_computing unlocks: satellite
- **age 6 `exoskeletons`** (military) — attributeMultiplier → unitAll.attack (1.5) prereq: special_operations, nanotechnology unlocks: mech_suit
- **age 6 `interstellar_infantry`** (military) — attributeMultiplier → tag.infantry.hp (1.5) prereq: exoskeletons, particle_beams unlocks: starship

## Units (80)

| age | count | ids |
| --- | --- | --- |
| 0 | 12 | `warrior`, `slinger`, `archer_prehist`, `wolf`, `bear`, `canoe`, `spearman_bronze`, `axeman_bronze`, `chariot_bronze`, `bowman_bronze`, `trireme_bronze`, `catapult_ancient` |
| 1 | 9 | `spearman_iron`, `swordsman_iron`, `chariot_iron`, `cavalry_iron`, `war_galley_iron`, `elephant_iron`, `ballista`, `quinquereme`, `berserker` |
| 2 | 8 | `legionary`, `hoplite`, `companion`, `archer_classical`, `onager`, `fire_ship`, `assassin`, `trader_classical` |
| 3 | 9 | `knight`, `longbow`, `crossbow`, `man_at_arms`, `trebuchet`, `cog`, `longship`, `bombard`, `caravel` |
| 4 | 8 | `musketeer`, `pikeman_ren`, `dragoon_ren`, `cuirassier`, `cannon`, `galleon`, `frigate_sail`, `privateer` |
| 5 | 10 | `line_infantry`, `rifleman`, `dragoon_ind`, `lancer`, `gatling`, `ironclad`, `zeppelin`, `biplane`, `howitzer_ind`, `sub_early` |
| 6 | 24 | `ww1_infantry`, `ww2_infantry`, `dragoon_mech`, `tank_ww2`, `fighter_ww2`, `bomber_ww2`, `battleship`, `carrier_ww2`, `soldier_modern`, `tank_abrams`, `fighter_jet`, `destroyer_modern`, `dragoon_modern`, `drone`, `attack_heli`, `artillery_modern`, `sub_nuclear`, `carrier_nuclear`, `special_forces`, `bomber_stealth`, `satellite`, `orbital_laser`, `mech_suit`, `starship` |

### Unit stats

| id | name | domain | tier | hp | attack | armor | range | speed | acc | costs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `warrior` | Tribesman | ground | 1 | 100 | 9 | 0.1 | 1 | 5 | 0.5 | military 150×3.5 + food 5.000e+3×3.5 |
| `slinger` | Slinger | ground | 2 | 50 | 20 | 0 | 4 | 7 | 0.6 | military 500×4.5 + stone 2.000e+4×4.5 |
| `archer_prehist` | Stone Bowman | ground | 3 | 60 | 30 | 0 | 4 | 6 | 0.6 | military 2.000e+3×4.5 + wood 1.000e+5×4.5 |
| `wolf` | Wolf | ground | — | 45 | 12 | 0.05 | 1 | 8 | 0.7 |  |
| `bear` | Bear | ground | — | 150 | 25 | 0.15 | 1 | 4 | 0.85 |  |
| `canoe` | Dugout Canoe | naval | 4 | 80 | 15 | 0.1 | 2 | 6 | 0.7 | military 2.500e+4×4.5 + wood 4.000e+5×4.5 |
| `spearman_bronze` | Bronze Spearman | ground | 5 | 90 | 20 | 0.2 | 2 | 5 | 0.85 | military 1.000e+5×2.5 + metalwork 5.000e+3×2.5 |
| `axeman_bronze` | Bronze Axeman | ground | 6 | 110 | 26 | 0.15 | 1 | 5 | 0.9 | military 3.000e+5×2.5 + metalwork 1.000e+4×2.5 |
| `chariot_bronze` | Bronze Chariot | ground | 7 | 180 | 60 | 0.25 | 2 | 8 | 0.7 | military 2.000e+6×4.5 + metalwork 2.000e+4×4.5 |
| `bowman_bronze` | Bronze Bowman | ground | 8 | 80 | 45 | 0.05 | 5 | 6 | 0.8 | military 2.000e+5×4.5 + metalwork 1.000e+4×4.5 + wood 2.000e+6×4.5 |
| `trireme_bronze` | Bronze Galley | naval | 9 | 250 | 40 | 0.3 | 4 | 6 | 0.65 | military 1.000e+7×4.5 + metalwork 1.000e+5×4.5 + wood 3.000e+8×4.5 |
| `catapult_ancient` | Catapult | ground | 10 | 450 | 250 | 0.1 | 10 | 2 | 0.55 | military 1.000e+7×4 + metalwork 1.000e+5×4 |
| `spearman_iron` | Iron Spearman | ground | 11 | 760 | 192 | 0.25 | 2 | 5 | 0.85 | military 6.953e+7×2.5 + metalwork 6.953e+6×2.5 |
| `swordsman_iron` | Iron Swordsman | ground | 12 | 920 | 240 | 0.3 | 1 | 5 | 0.85 | military 1.410e+8×2.5 + metalwork 1.410e+7×2.5 |
| `chariot_iron` | Iron Chariot | ground | 13 | 1.600e+3 | 320 | 0.35 | 2 | 8 | 0.7 | military 2.859e+8×3.5 + metalwork 2.859e+7×3.5 |
| `cavalry_iron` | Iron Cavalry | ground | 14 | 1.440e+3 | 288 | 0.3 | 1 | 8 | 0.75 | military 5.797e+8×3.5 + metalwork 5.797e+7×3.5 |
| `war_galley_iron` | War Galley | naval | 15 | 2.400e+3 | 280 | 0.35 | 3 | 5 | 0.6 | military 1.176e+9×4.5 + metalwork 1.176e+8×4.5 + wood 2.351e+9×4.5 |
| `elephant_iron` | War Elephant | ground | 16 | 5.000e+3 | 500 | 0.4 | 1 | 4 | 0.75 | military 2.384e+9×4 + metalwork 2.384e+8×4 + food 1.192e+10×4.5 |
| `ballista` | Ballista | ground | 17 | 880 | 440 | 0.15 | 11 | 2 | 0.7 | military 4.834e+9×4 + metalwork 4.834e+8×4 |
| `quinquereme` | Quinquereme | naval | 18 | 3.200e+3 | 360 | 0.45 | 5 | 5 | 0.6 | military 9.802e+9×4.5 + metalwork 9.802e+8×4.5 + wood 1.960e+10×4.5 |
| `berserker` | Berserker | ground | 19 | 5.000e+3 | 1.200e+3 | 0 | 1 | 6 | 0.8 | military 1.450e+10×1.65 + metalwork 1.450e+9×1.65 |
| `legionary` | Legionary | ground | 20 | 7.680e+3 | 1.792e+3 | 0.35 | 1 | 5 | 0.9 | military 2.900e+10×1.3 + metalwork 1.000e+10×1.3 |
| `hoplite` | Hoplite | ground | 21 | 8.320e+3 | 1.920e+3 | 0.4 | 2 | 4 | 0.85 | military 5.000e+10×1.3 + metalwork 1.000e+10×1.3 |
| `companion` | Companion Cavalry | ground | 22 | 1.280e+4 | 2.560e+3 | 0.35 | 1 | 8 | 0.8 | military 1.000e+11×1.5 + metalwork 2.000e+9×1.5 |
| `archer_classical` | Composite Archer | ground | 23 | 4.800e+3 | 1.408e+3 | 0.1 | 6 | 6 | 0.75 | military 3.000e+11×1.6 + metalwork 1.000e+10×1.6 + wood 1.000e+13×1.6 |
| `onager` | Onager | ground | 24 | 7.680e+3 | 3.840e+3 | 0.15 | 10 | 2 | 0.6 | military 1.000e+12×1.9 + metalwork 5.000e+11×1.9 |
| `fire_ship` | Fire Ship | naval | 25 | 9.600e+3 | 3.840e+3 | 0.1 | 2 | 7 | 0.6 | military 1.000e+15×2.2 + metalwork 1.000e+14×2.2 + wood 1.000e+17×2.2 |
| `assassin` | Assassin | ground | 26 | 3.840e+3 | 2.240e+3 | 0.05 | 1 | 9 | 0.9 | military 1.000e+17×1.4 + metalwork 1.000e+15×1.4 |
| `trader_classical` | Trade Galley | naval | 27 | 1.280e+4 | 320 | 0.1 | 1 | 6 | 0.5 | military 1.000e+20×2.2 + metalwork 1.000e+19×2.2 + wood 1.000e+24×2.2 |
| `knight` | Knight | ground | 28 | 1.511e+5 | 3.091e+4 | 0.55 | 1 | 7 | 0.85 | military 1.000e+55×1.1 + metalwork 1.000e+56×1.1 + food 1.000e+85×1.1 |
| `longbow` | Longbowman | ground | 29 | 6.247e+4 | 2.332e+4 | 0.1 | 7 | 6 | 0.78 | military 1.000e+56×1.08 + metalwork 1.000e+55×1.08 + wood 1.000e+70×1.08 |
| `crossbow` | Crossbowman | ground | 30 | 8.614e+4 | 3.243e+4 | 0.2 | 6 | 4 | 0.75 | military 1.000e+57×1.14 + metalwork 1.000e+57×1.14 |
| `man_at_arms` | Man-at-Arms | ground | 31 | 1.854e+5 | 4.326e+4 | 0.45 | 1 | 5 | 0.85 | military 1.000e+58×1.12 + metalwork 1.000e+58×1.12 |
| `trebuchet` | Trebuchet | ground | 32 | 1.959e+5 | 1.205e+5 | 0.1 | 13 | 1 | 0.6 | military 1.582e+61×1.2 + metalwork 4.746e+62×1.2 |
| `cog` | Cog | naval | 33 | 5.511e+5 | 4.593e+4 | 0.25 | 3 | 5 | 0.6 | military 1.389e+61×1.15 + metalwork 2.183e+62×1.15 + wood 2.778e+62×1.15 |
| `longship` | Longship | naval | 34 | 6.275e+5 | 7.844e+4 | 0.2 | 2 | 7 | 0.65 | military 2.544e+61×1.2 + metalwork 5.089e+62×1.2 + wood 4.306e+62×1.2 |
| `bombard` | Bombard Cannon | ground | 35 | 3.828e+5 | 1.914e+5 | 0.15 | 11 | 2 | 0.55 | military 7.439e+60×1.25 + metalwork 2.232e+62×1.25 |
| `caravel` | Caravel | naval | 36 | 1.068e+6 | 1.002e+5 | 0.25 | 5 | 6 | 0.6 | military 3.296e+61×1.25 + metalwork 5.325e+62×1.25 + wood 4.057e+62×1.25 |
| `musketeer` | Musketeer | ground | 37 | 4.000e+5 | 3.000e+5 | 0.15 | 6 | 3 | 0.65 | military 1.000e+68×1.06 + metalwork 1.000e+69×1.06 |
| `pikeman_ren` | Tercio Pikeman | ground | 38 | 5.000e+5 | 2.500e+5 | 0.5 | 3 | 4 | 0.8 | military 1.000e+69×1.065 + metalwork 1.000e+70×1.065 |
| `dragoon_ren` | Dragoon - Renaissance | ground | 39 | 1.000e+7 | 3.500e+5 | 0.25 | 6 | 8 | 0.6 | military 1.000e+70×1.08 + metalwork 1.000e+71×1.08 |
| `cuirassier` | Cuirassier | ground | 40 | 2.000e+6 | 3.000e+5 | 0.5 | 1 | 7 | 0.8 | military 1.000e+71×1.085 + metalwork 1.000e+72×1.085 |
| `cannon` | Field Cannon | ground | 41 | 7.000e+5 | 4.000e+5 | 0.15 | 12 | 2 | 0.7 | military 1.000e+72×1.1 + metalwork 1.000e+73×1.1 |
| `galleon` | Galleon | naval | 42 | 2.000e+6 | 2.500e+5 | 0.4 | 5 | 5 | 0.6 | military 1.000e+76×1.11 + metalwork 1.000e+75×1.11 + wood 1.000e+92×1.11 |
| `frigate_sail` | Sailing Frigate | naval | 43 | 2.500e+6 | 3.000e+5 | 0.35 | 6 | 6 | 0.62 | military 1.000e+79×1.11 + metalwork 3.000e+78×1.11 + wood 5.000e+100×1.11 |
| `privateer` | Privateer | naval | 44 | 4.000e+6 | 6.000e+5 | 0.3 | 5 | 7 | 0.65 | military 1.000e+80×1.11 + metalwork 1.000e+80×1.11 + wood 1.000e+105×1.11 |
| `line_infantry` | Line Infantry | ground | 45 | 5.000e+6 | 1.500e+6 | 0.25 | 7 | 4 | 0.65 | military 2.700e+80×1.07 + metalwork 2.700e+81×1.07 + science 1.350e+81×1.07 |
| `rifleman` | Rifleman | ground | 46 | 3.113e+6 | 1.475e+6 | 0.2 | 8 | 5 | 0.7 | military 3.240e+80×1.08 + metalwork 3.240e+81×1.08 + science 1.620e+81×1.08 |
| `dragoon_ind` | Dragoon - Industrial | ground | 47 | 6.226e+6 | 1.573e+6 | 0.28 | 7 | 8 | 0.7 | military 4.185e+80×1.09 + metalwork 4.185e+81×1.09 + science 2.093e+81×1.09 |
| `lancer` | Lancer | ground | 48 | 6.554e+6 | 1.573e+6 | 0.3 | 2 | 8 | 0.75 | military 4.995e+80×1.1 + metalwork 4.995e+81×1.1 + science 2.498e+81×1.1 |
| `gatling` | Gatling Gun | ground | 49 | 3.932e+6 | 1.966e+6 | 0.2 | 6 | 2 | 0.6 | military 6.075e+80×1.11 + metalwork 6.075e+81×1.11 + science 3.038e+81×1.11 |
| `ironclad` | Ironclad | naval | 50 | 2.294e+7 | 2.294e+6 | 0.65 | 6 | 3 | 0.6 | military 7.290e+80×1.08 + metalwork 7.290e+81×1.08 + wood 1.458e+82×1.08 + science 3.645e+81×1.08 |
| `zeppelin` | Zeppelin | air | 51 | 1.311e+7 | 1.966e+6 | 0.2 | 10 | 4 | 0.55 | military 8.100e+80×1.09 + metalwork 8.100e+81×1.09 + science 4.050e+81×1.09 |
| `biplane` | Biplane | air | 52 | 5.898e+6 | 1.638e+6 | 0.1 | 9 | 9 | 0.65 | military 9.180e+80×1.1 + metalwork 9.180e+81×1.1 + science 4.590e+81×1.1 |
| `howitzer_ind` | Howitzer | ground | 53 | 5.243e+6 | 3.113e+6 | 0.15 | 14 | 2 | 0.65 | military 1.053e+81×1.12 + metalwork 1.053e+82×1.12 + science 5.265e+81×1.12 |
| `sub_early` | Early Submarine | naval | 54 | 1.147e+7 | 2.130e+6 | 0.4 | 5 | 4 | 0.6 | military 1.215e+81×1.11 + metalwork 1.215e+82×1.11 + wood 2.430e+82×1.11 + science 6.075e+81×1.11 |
| `ww1_infantry` | WW1 Infantry | ground | 55 | 2.359e+7 | 9.175e+6 | 0.25 | 7 | 5 | 0.7 | military 1.290e+89×1.08 + metalwork 1.290e+90×1.08 + science 6.450e+89×1.08 |
| `ww2_infantry` | WW2 Infantry | ground | 56 | 2.884e+7 | 1.101e+7 | 0.3 | 8 | 5 | 0.75 | military 1.484e+89×1.08 + metalwork 1.484e+90×1.08 + science 7.418e+89×1.08 |
| `dragoon_mech` | Dragoon - Motorized | ground | 57 | 5.767e+7 | 1.442e+7 | 0.35 | 7 | 9 | 0.75 | military 1.806e+89×1.09 + metalwork 1.806e+90×1.09 + science 9.030e+89×1.09 |
| `tank_ww2` | Sherman Tank | ground | 58 | 1.180e+8 | 2.884e+7 | 0.75 | 8 | 4 | 0.75 | military 2.322e+89×1.1 + metalwork 2.322e+90×1.1 + science 1.161e+90×1.1 |
| `fighter_ww2` | P-51 Fighter | air | 59 | 5.767e+7 | 1.835e+7 | 0.15 | 10 | 10 | 0.72 | military 2.709e+89×1.09 + metalwork 2.709e+90×1.09 + science 1.355e+90×1.09 |
| `bomber_ww2` | B-17 Bomber | air | 60 | 9.175e+7 | 3.932e+7 | 0.25 | 13 | 6 | 0.6 | military 3.096e+89×1.11 + metalwork 3.096e+90×1.11 + science 1.548e+90×1.11 |
| `battleship` | Battleship | naval | 61 | 3.146e+8 | 4.719e+7 | 0.75 | 14 | 3 | 0.65 | military 3.612e+89×1.1 + metalwork 3.612e+90×1.1 + wood 7.224e+90×1.1 + science 1.806e+90×1.1 |
| `carrier_ww2` | Carrier WW2 | naval | 62 | 2.621e+8 | 7.864e+6 | 0.5 | 5 | 4 | 0.5 | military 4.128e+89×1.11 + metalwork 4.128e+90×1.11 + wood 8.256e+90×1.11 + science 2.064e+90×1.11 |
| `soldier_modern` | Modern Soldier | ground | 63 | 3.146e+7 | 1.258e+7 | 0.4 | 8 | 6 | 0.85 | military 4.644e+89×1.09 + metalwork 4.644e+90×1.09 + science 2.322e+90×1.09 |
| `tank_abrams` | Abrams Tank | ground | 64 | 1.835e+8 | 4.194e+7 | 0.82 | 9 | 5 | 0.85 | military 5.289e+89×1.11 + metalwork 5.289e+90×1.11 + science 2.645e+90×1.11 |
| `fighter_jet` | F-35 Fighter | air | 65 | 9.175e+7 | 2.884e+7 | 0.3 | 14 | 10 | 0.88 | military 5.934e+89×1.12 + metalwork 5.934e+90×1.12 + science 2.967e+90×1.12 + gold 1.484e+90×1.12 |
| `destroyer_modern` | Burke Destroyer | naval | 66 | 2.884e+8 | 3.670e+7 | 0.6 | 15 | 7 | 0.82 | military 6.579e+89×1.11 + metalwork 6.579e+90×1.11 + wood 1.316e+91×1.11 + science 3.290e+90×1.11 + gold 1.645e+90×1.11 |
| `dragoon_modern` | Dragoon - Armored | ground | 67 | 1.049e+8 | 1.835e+7 | 0.55 | 8 | 9 | 0.85 | military 7.353e+89×1.1 + metalwork 7.353e+90×1.1 + science 3.676e+90×1.1 |
| `drone` | Reaper Drone | air | 68 | 3.146e+7 | 2.359e+7 | 0.1 | 16 | 10 | 0.92 | military 8.127e+89×1.12 + metalwork 8.127e+90×1.12 + science 4.064e+90×1.12 + gold 2.032e+90×1.12 |
| `attack_heli` | Apache Helicopter | air | 69 | 7.864e+7 | 3.146e+7 | 0.35 | 10 | 9 | 0.85 | military 8.901e+89×1.11 + metalwork 8.901e+90×1.11 + science 4.450e+90×1.11 |
| `artillery_modern` | M270 MLRS | ground | 70 | 6.554e+7 | 4.981e+7 | 0.25 | 18 | 3 | 0.85 | military 9.804e+89×1.12 + metalwork 9.804e+90×1.12 + science 4.902e+90×1.12 |
| `sub_nuclear` | Nuclear Submarine | naval | 71 | 2.359e+8 | 4.194e+7 | 0.65 | 12 | 6 | 0.85 | military 1.071e+90×1.12 + metalwork 1.071e+91×1.12 + wood 2.141e+91×1.12 + science 5.354e+90×1.12 + gold 2.677e+90×1.12 |
| `carrier_nuclear` | Nuclear Carrier | naval | 72 | 4.719e+8 | 1.311e+7 | 0.65 | 8 | 4 | 0.6 | military 1.161e+90×1.11 + metalwork 1.161e+91×1.11 + wood 2.322e+91×1.11 + science 5.805e+90×1.11 |
| `special_forces` | Special Forces | ground | 73 | 2.884e+7 | 1.704e+7 | 0.35 | 7 | 8 | 0.9 | military 1.264e+90×1.1 + metalwork 1.264e+91×1.1 + science 6.321e+90×1.1 |
| `bomber_stealth` | Stealth Bomber | air | 74 | 1.049e+8 | 5.767e+7 | 0.35 | 18 | 8 | 0.8 | military 1.380e+90×1.12 + metalwork 1.380e+91×1.12 + science 6.902e+90×1.12 + gold 3.451e+90×1.12 |
| `satellite` | Military Satellite | air | 75 | 2.621e+7 | 0 | 0.05 | 25 | 0 | 1 | military 1.484e+90×1.09 + metalwork 1.484e+91×1.09 + science 7.418e+90×1.09 + gold 3.709e+90×1.09 |
| `orbital_laser` | Orbital Laser | air | 76 | 1.311e+8 | 7.864e+7 | 0.4 | 32 | 0 | 0.99 | military 1.613e+90×1.12 + metalwork 1.613e+91×1.12 + science 8.063e+90×1.12 + gold 4.031e+90×1.12 |
| `mech_suit` | Mech Suit | ground | 77 | 2.097e+8 | 4.719e+7 | 0.85 | 10 | 6 | 0.9 | military 1.741e+90×1.11 + metalwork 1.741e+91×1.11 + science 8.707e+90×1.11 + gold 4.354e+90×1.11 |
| `starship` | Starship Trooper | air | 78 | 2.621e+8 | 6.554e+7 | 0.9 | 20 | 10 | 0.95 | military 1.935e+90×1.12 + metalwork 1.935e+91×1.12 + science 9.675e+90×1.12 + gold 4.837e+90×1.12 |

### Matchups — `tags`, `canHit` and `bonusVs`

This is the rock-paper-scissors surface, and it is where naval balance lives.

- `tags` — unit classes, used by tag-target selectors and counter orders.
- `canHit` — which domains this unit may target at all.
- `bonusVs` — **tag list this unit deals a damage bonus against** (e.g.
  `spearman_bronze` and `catapult_ancient` both have `bonusVs: ["armored"]`).
  A naval unit with no entry here takes nothing from an armoured line, and
  vice versa — this is the lever for an anti-naval or anti-armour rebalance.

| id | domain | tags | canHit | bonusVs |
| --- | --- | --- | --- | --- |
| `warrior` | ground | infantry | ground | — |
| `slinger` | ground | ranged | ground,air,naval | — |
| `archer_prehist` | ground | ranged | ground,air,naval | — |
| `wolf` | ground | beast | ground | — |
| `bear` | ground | beast | ground | — |
| `canoe` | naval | naval | ground,naval | — |
| `spearman_bronze` | ground | infantry,antiArmor | ground | armored |
| `axeman_bronze` | ground | infantry | ground | — |
| `chariot_bronze` | ground | armored,cavalry | ground | — |
| `bowman_bronze` | ground | ranged | ground,air,naval | — |
| `trireme_bronze` | naval | naval,ranged | naval,ground | — |
| `catapult_ancient` | ground | antiArmor,siege | ground,naval | armored |
| `spearman_iron` | ground | infantry,antiArmor | ground | armored |
| `swordsman_iron` | ground | infantry | ground | — |
| `chariot_iron` | ground | armored,cavalry | ground | — |
| `cavalry_iron` | ground | armored,cavalry | ground | — |
| `war_galley_iron` | naval | naval,armored | naval,ground | — |
| `elephant_iron` | ground | armored,cavalry | ground | — |
| `ballista` | ground | antiArmor,ranged,siege | ground,naval,air | armored,air |
| `quinquereme` | naval | naval,armored | naval,ground | — |
| `berserker` | ground | infantry,barbarian | ground | infantry,ranged |
| `legionary` | ground | infantry,armored | ground | — |
| `hoplite` | ground | infantry,armored | ground | — |
| `companion` | ground | armored,cavalry | ground | — |
| `archer_classical` | ground | ranged | ground,air,naval | — |
| `onager` | ground | antiArmor,siege | ground,naval | armored |
| `fire_ship` | naval | naval | naval | naval |
| `assassin` | ground | infantry | ground | infantry,ranged |
| `trader_classical` | naval | naval |  | — |
| `knight` | ground | armored,cavalry | ground | — |
| `longbow` | ground | ranged | ground,air,naval | air |
| `crossbow` | ground | ranged,antiArmor | ground,air,naval | armored |
| `man_at_arms` | ground | infantry,armored | ground | — |
| `trebuchet` | ground | antiArmor,siege | ground,naval | armored |
| `cog` | naval | naval | naval | — |
| `longship` | naval | naval | naval,ground | infantry |
| `bombard` | ground | antiArmor,siege | ground,naval | armored,naval |
| `caravel` | naval | naval,ranged | naval,ground | — |
| `musketeer` | ground | ranged | ground,air | infantry,siege |
| `pikeman_ren` | ground | infantry,antiArmor | ground | cavalry |
| `dragoon_ren` | ground | ranged,armored,cavalry | ground,air | infantry |
| `cuirassier` | ground | armored,cavalry | ground | infantry,ranged |
| `cannon` | ground | antiArmor,siege | ground,naval | armored,naval |
| `galleon` | naval | naval,armored | naval,ground | — |
| `frigate_sail` | naval | naval,ranged | naval,ground | ranged |
| `privateer` | naval | naval | naval,ground | naval |
| `line_infantry` | ground | infantry | ground,air | — |
| `rifleman` | ground | ranged | ground,air | cavalry |
| `dragoon_ind` | ground | ranged,armored,cavalry | ground,air | infantry |
| `lancer` | ground | armored,cavalry | ground | cavalry |
| `gatling` | ground | ranged,antiArmor | ground,air | infantry |
| `ironclad` | naval | naval,armored | naval,ground | — |
| `zeppelin` | air | air,armored | ground | — |
| `biplane` | air | air,ranged | ground,air | — |
| `howitzer_ind` | ground | antiArmor,siege | ground,naval | armored |
| `sub_early` | naval | naval | naval | naval |
| `ww1_infantry` | ground | infantry | ground,air | — |
| `ww2_infantry` | ground | infantry | ground,air | — |
| `dragoon_mech` | ground | ranged,armored,cavalry | ground,air | infantry |
| `tank_ww2` | ground | armored,antiArmor,cavalry | ground,naval | armored |
| `fighter_ww2` | air | air,ranged | air,ground | air |
| `bomber_ww2` | air | air,antiArmor | ground,naval | ground |
| `battleship` | naval | naval,armored | naval,ground,air | air |
| `carrier_ww2` | naval | naval,armored | air | naval,ground |
| `soldier_modern` | ground | infantry | ground,air | ground |
| `tank_abrams` | ground | armored,antiArmor,cavalry | ground,naval | armored |
| `fighter_jet` | air | air,antiArmor | air,ground,naval | air |
| `destroyer_modern` | naval | naval,antiArmor | naval,air,ground | naval,air |
| `dragoon_modern` | ground | armored,ranged,cavalry | ground,air,naval | infantry |
| `drone` | air | air,ranged | ground | ground |
| `attack_heli` | air | air,antiArmor | ground,naval,air | air |
| `artillery_modern` | ground | antiArmor,siege | ground,naval | ground,naval |
| `sub_nuclear` | naval | naval | naval,ground | naval |
| `carrier_nuclear` | naval | naval,armored | air | ground,air |
| `special_forces` | ground | infantry | ground,air | infantry |
| `bomber_stealth` | air | air,antiArmor | ground,naval | ground,naval |
| `satellite` | air | air |  | ground |
| `orbital_laser` | air | air,antiArmor,siege | ground,naval | ground,naval |
| `mech_suit` | ground | armored,antiArmor,cavalry | ground,air,naval | air |
| `starship` | air | armored,infantry | ground,air,naval | ground,air,naval |

## Encounters (24)

| key | name | age | year | boss | enemy army | victory bonuses | unlocks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `age0_1_first_fire` | First Fire | 0 | -8000 |  | wolf×8 | attributeMultiplier → military (1.5); attributeMultiplier → TownHall.capacity (2); attributeMultiplier → Barracks.capacity (2) | — |
| `age0_2_wolf_pack` | Wolf Pack | 0 | -8000 |  | wolf×35, bear×5 | attributeMultiplier → military (1.5); attributeMultiplier → TownHall.capacity (5); attributeMultiplier → wood (4); attributeMultiplier → science (2) | — |
| `age0_3_bronze_raid` | Bronze Raid | 0 | -3000 |  | axeman_bronze×85, slinger×43 | attributeMultiplier → military (2); attributeMultiplier → metalwork (3); attributeMultiplier → Smithy.capacity (2) | — |
| `age0_boss_troy` | Fall of Troy | 0 | -1180 | **yes** | spearman_bronze×75, bowman_bronze×100, chariot_bronze×10, trireme_bronze×15 | attributeMultiplier → military (4); attributeMultiplier → metalwork (4); attributeMultiplier → University.capacity (2) | — |
| `age1_1_kadesh_iron` | Kadesh | 1 | -1274 |  | chariot_bronze×2500, spearman_bronze×9000, bowman_bronze×1800 | attributeMultiplier → military (3); attributeMultiplier → Barracks.capacity (2) | — |
| `age1_2_assyrian_siege` | Assyrian Siege | 1 | -700 |  | spearman_iron×20000, ballista×10, bowman_bronze×9000, war_galley_iron×900 | attributeMultiplier → trade (3); attributeMultiplier → Market.capacity (2) | — |
| `age1_boss_iron_collapse` | The Sea Peoples | 1 | -500 | **yes** | spearman_iron×90000, cavalry_iron×9000, elephant_iron×200, bowman_bronze×45000, quinquereme×750 | attributeMultiplier → wood (50); attributeMultiplier → food (1.000e+3); attributeMultiplier → stone (50) | — |
| `age2_1_marathon` | Marathon | 2 | -490 |  | archer_classical×90000, hoplite×175000, trader_classical×8500 | attributeMultiplier → military (5); attributeMultiplier → TownHall.capacity (5); attributeMultiplier → wood (10); attributeMultiplier → metalwork (10); costReductionFactor → allBuildings.costs.all.factor (0.8); costReductionFactor → market.costs.all.factor (1) | — |
| `age2_2_cannae` | Cannae | 2 | -216 |  | legionary×150000, assassin×10000, onager×10000, archer_classical×7000000, elephant_iron×10000, fire_ship×15000 | attributeMultiplier → military (5); attributeMultiplier → science (10); attributeMultiplier → stone (10); costReductionFactor → allBuildings.costs.all.factor (0.8) | — |
| `age2_boss_gaugamela` | Gaugamela | 2 | -331 | **yes** | companion×500000, elephant_iron×100000, hoplite×3000000, legionary×1000000, archer_classical×1000000, trader_classical×100000 | attributeMultiplier → food (1.000e+3); attributeMultiplier → science (5); costReductionFactor → allBuildings.costs.all.factor (0.9) | — |
| `age3_1_tours` | Battle of Tours | 3 | 732 |  | knight×37000000, longbow×50000000, hoplite×100000000, companion×2500000, onager×100000, fire_ship×200000, cog×200000 | attributeMultiplier → advancedProduction.worker.efficiency (10); attributeMultiplier → science (1.5); costReductionFactor → allBuildings.costs.all.factor (0.81) | — |
| `age3_2_hastings` | Hastings | 3 | 1066 |  | longbow×100000000, knight×100000000, man_at_arms×120000000, companion×10000000, trebuchet×1000000, longship×200000, caravel×50000 | attributeMultiplier → military (50); costReductionFactor → university.costs.all.factor (0.97); costReductionFactor → allBuildings.costs.all.factor (0.81) | — |
| `age3_boss_castillon` | Castillon | 3 | 1453 | **yes** | knight×240000000, longbow×240000000, crossbow×240000000, man_at_arms×240000000, trebuchet×10000000, cog×20000000, longship×20000000, bombard×10000000, caravel×20000000 | costReductionFactor → allBuildings.costs.all.factor (0.79); costReductionFactor → people.costs.all.factor (0.95); attributeMultiplier → metalwork (50); attributeMultiplier → stone (2) | — |
| `age4_1_pavia` | Pavia | 4 | 1525 |  | knight×400000000, cuirassier×100000000, musketeer×400000000, pikeman_ren×200000000, cannon×100000000, dragoon_ren×100000000, galleon×40000000 | attributeMultiplier → advancedProductionBuildings.capacity (1.25); attributeMultiplier → allProduction (1.000e+3) | — |
| `age4_2_lepanto` | Lepanto | 4 | 1571 |  | war_galley_iron×1000000000, privateer×750000000, galleon×1000000000, frigate_sail×500000000, caravel×500000000, longship×500000000, cannon×10000000000 | costReductionFactor → allBuildings.costs.all.factor (0.87); costReductionFactor → TownHall.costs.all.factor (1.15); attributeMultiplier → allProduction (20) | — |
| `age4_boss_vienna` | Vienna 1683 | 4 | 1683 | **yes** | musketeer×8000000000, pikeman_ren×8000000000, dragoon_ren×80000000000, cuirassier×80000000000, cannon×180000000000, man_at_arms×80000000000, galleon×4000000000, war_galley_iron×8000000000 | costReductionFactor → allBuildings.costs.all.factor (0.87); costReductionFactor → TownHall.costs.all.factor (1.14); attributeMultiplier → basicProduction (20) | — |
| `age5_1_waterloo` | Waterloo | 5 | 1815 |  | line_infantry×1300000, lancer×1100000, howitzer_ind×900000, dragoon_ind×900000, rifleman×700000, cuirassier×600000 | attributeMultiplier → military (1.05) | — |
| `age5_2_gettysburg` | Gettysburg | 5 | 1863 |  | line_infantry×600000, rifleman×780000, lancer×300000, gatling×540000, howitzer_ind×480000, ironclad×300000, dragoon_ind×300000 | attributeMultiplier → military (1.05) | — |
| `age5_boss_somme` | The Somme | 5 | 1916 | **yes** | rifleman×220000, gatling×220000, howitzer_ind×240000, line_infantry×240000, zeppelin×100000, biplane×140000, sub_early×80000, ironclad×80000 | attributeMultiplier → military (1.1); attributeMultiplier → unitAll.hp (1.05); attributeMultiplier → unitAll.attack (1.05) | — |
| `age6_1_midway` | Midway | 6 | 1942 |  | carrier_ww2×3600000, battleship×3600000, fighter_ww2×3600000, bomber_ww2×2800000, sub_early×2400000, ww2_infantry×1600000 | attributeMultiplier → military (1.05) | — |
| `age6_2_berlin_1945` | Berlin 1945 | 6 | 1945 |  | ww2_infantry×19500000, tank_ww2×13500000, dragoon_mech×13500000, fighter_ww2×10500000, bomber_ww2×7500000, howitzer_ind×13500000 | attributeMultiplier → military (1.05) | — |
| `age6_3_desert_storm` | Desert Storm | 6 | 1991 |  | soldier_modern×4400000, tank_abrams×4000000, fighter_jet×2800000, attack_heli×2800000, artillery_modern×3600000, drone×2800000, destroyer_modern×2400000, sub_nuclear×1600000 | attributeMultiplier → military (1.05) | — |
| `age6_4_drone_war` | Drone War | 6 | 2022 |  | tank_abrams×3600000, drone×4400000, artillery_modern×4000000, fighter_jet×3600000, bomber_stealth×2400000, destroyer_modern×3200000, sub_nuclear×2800000, special_forces×2000000 | attributeMultiplier → military (1.05) | — |
| `age6_boss_orbital` | Orbital War | 6 | 2100 | **yes** | mech_suit×33000, orbital_laser×27000, satellite×27000, starship×27000, bomber_stealth×21000, carrier_nuclear×15000, fighter_jet×21000 | attributeMultiplier → military (1.1); attributeMultiplier → unitAll.hp (1.05); attributeMultiplier → unitAll.attack (1.05) | — |

## Ages

| key | name | building threshold | research base | research factor | bonuses |
| --- | --- | --- | --- | --- | --- |
| `age0` | Ancient | 0 | 200 | 12 | attributeMultiplier → TownHall.capacity (5); attributeMultiplier → productionBuilding.power (1.2); costReductionFactor → TownHall.costs.all.factor (1.913) |
| `age1` | Iron Age | 1.500e+3 | 1.000e+9 | 230 | attributeMultiplier → TownHall.capacity (10); attributeMultiplier → productionBuilding.power (1.5); attributeMultiplier → Market.power (2); costReductionFactor → TownHall.costs.all.factor (1.58); costReductionFactor → advancedProductionBuildings.costs.all.factor (1.6); attributeMultiplier → gold (1.000e+4); attributeMultiplier → allProduction.worker.efficiency (2); attributeMultiplier → advancedProduction.worker.efficiency (5); attributeFlat → house.costs.stone.factor (12) |
| `age2` | Classical | 1.500e+4 | 1.000e+21 | 41 | attributeMultiplier → TownHall.capacity (10); attributeMultiplier → productionBuilding.power (1.2); costReductionFactor → university.costs.all.factor (1.1); costReductionFactor → barracks.costs.all.factor (1.1); attributeFlat → house.power (0.92); attributeMultiplier → advancedProduction.worker.efficiency (400); attributeFlat → workerDiversity (2) |
| `age3` | Middle Ages | 1.500e+6 | 1.000e+58 | 4.5 | attributeFlat → TownHall.power (0.9); attributeMultiplier → TownHall.capacity (2); costReductionFactor → allBuildings.costs.gold.factor (1.085); attributeMultiplier → workerDiversity (2); attributeMultiplier → workerDiversity.Speed (2); attributeMultiplier → productionBuilding.power (1.05) |
| `age4` | Renaissance | 1.500e+7 | 2.000e+87 | 5 | attributeMultiplier → workerDiversity (4); attributeMultiplier → workerDiversity.Speed (4) |
| `age5` | Industrial | 1.500e+8 | 1.000e+33 | 2.000e+6 | attributeMultiplier → workerDiversity (4); attributeMultiplier → workerDiversity.Speed (4) |
| `age6` | Modern / Space | 1.500e+9 | 1.000e+39 | 2.000e+7 | attributeMultiplier → workerDiversity (4); attributeMultiplier → workerDiversity.Speed (4) |

## Upgrades

70 upgrades.

| key | name | building | tier | threshold | visible at | costs | bonuses |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `farmEnhancer9` | Enhanced Farm I | farm | 0 | 9 | farm 8 | food 2.086e+3×1 + wood 557×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2) |
| `farmEnhancer98` | Enhanced Farm II | farm | 1 | 98 | farm 94 | food 5.000e+10×1 + wood 1.000e+9×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2) |
| `farmEnhancer980` | Enhanced Farm III | farm | 2 | 980 | farm 931 | food 1.000e+24×1 + wood 5.000e+20×1 + metalwork 1.000e+18×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2); costReductionPercent → farm.costs.all (0.5) |
| `farmEnhancer9800` | Enhanced Farm IV | farm | 3 | 9800 | farm 9310 | food 1.000e+48×1 + wood 2.000e+44×1 + metalwork 1.000e+38×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (200); costReductionPercent → farm.costs.all (0.95) |
| `farmEnhancer98000` | Enhanced Farm V | farm | 4 | 98000 | farm 93100 | food 5.000e+81×1 + wood 5.000e+73×1 + metalwork 2.000e+64×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2); costReductionPercent → farm.costs.all (0.5) |
| `farmEnhancer980000` | Enhanced Farm VI | farm | 5 | 980000 | farm 931000 | food 5.000e+117×1 + wood 1.000e+108×1 + metalwork 1.000e+98×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2); costReductionFactor → farm.costs.all.factor (0.99) |
| `farmEnhancer9800000` | Enhanced Farm VII | farm | 6 | 9800000 | farm 9310000 | food 2.56869223394204e397540×1 + wood 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2); costReductionFactor → farm.costs.all.factor (0.99) |
| `farmEnhancer98000000` | Enhanced Farm VIII | farm | 7 | 98000000 | farm 93100000 | food 6.99968361806327e3975358×1 + wood 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → Farm.power (1); attributeMultiplier → Farm.capacity (10); attributeMultiplier → food (2); costReductionFactor → farm.costs.all.factor (0.99) |
| `lumberYardEnhancer9` | Enhanced Lumber Yard I | lumberYard | 0 | 9 | lumberYard 8 | wood 557×1 + stone 557×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2) |
| `lumberYardEnhancer98` | Enhanced Lumber Yard II | lumberYard | 1 | 98 | lumberYard 94 | wood 1.000e+9×1 + stone 1.000e+9×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2) |
| `lumberYardEnhancer980` | Enhanced Lumber Yard III | lumberYard | 2 | 980 | lumberYard 931 | wood 1.000e+21×1 + stone 1.000e+21×1 + metalwork 1.000e+18×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2); costReductionPercent → lumberYard.costs.all (0.5) |
| `lumberYardEnhancer9800` | Enhanced Lumber Yard IV | lumberYard | 3 | 9800 | lumberYard 9310 | wood 5.000e+43×1 + stone 5.000e+43×1 + metalwork 1.000e+37×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (200); costReductionPercent → lumberYard.costs.all (0.95) |
| `lumberYardEnhancer98000` | Enhanced Lumber Yard V | lumberYard | 4 | 98000 | lumberYard 93100 | wood 5.000e+72×1 + stone 5.000e+73×1 + metalwork 2.000e+64×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2); costReductionPercent → lumberYard.costs.all (0.5) |
| `lumberYardEnhancer980000` | Enhanced Lumber Yard VI | lumberYard | 5 | 980000 | lumberYard 931000 | wood 5.000e+107×1 + stone 5.000e+107×1 + metalwork 1.000e+98×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2); costReductionFactor → lumberYard.costs.all.factor (0.99) |
| `lumberYardEnhancer9800000` | Enhanced Lumber Yard VII | lumberYard | 6 | 9800000 | lumberYard 9310000 | wood 5.000e+152×1 + stone 5.000e+152×1 + metalwork 1.000e+138×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2); costReductionFactor → lumberYard.costs.all.factor (0.99) |
| `lumberYardEnhancer98000000` | Enhanced Lumber Yard VIII | lumberYard | 7 | 98000000 | lumberYard 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → LumberYard.power (1); attributeMultiplier → LumberYard.capacity (10); attributeMultiplier → wood (2); costReductionFactor → lumberYard.costs.all.factor (0.99) |
| `quarryEnhancer9` | Enhanced Quarry I | quarry | 0 | 9 | quarry 8 | stone 557×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2) |
| `quarryEnhancer98` | Enhanced Quarry II | quarry | 1 | 98 | quarry 94 | stone 1.000e+9×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2) |
| `quarryEnhancer980` | Enhanced Quarry III | quarry | 2 | 980 | quarry 931 | stone 1.000e+21×1 + metalwork 1.000e+18×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2); costReductionPercent → quarry.costs.all (0.5) |
| `quarryEnhancer9800` | Enhanced Quarry IV | quarry | 3 | 9800 | quarry 9310 | stone 1.000e+44×1 + metalwork 1.000e+37×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (200); costReductionPercent → quarry.costs.all (0.95) |
| `quarryEnhancer98000` | Enhanced Quarry V | quarry | 4 | 98000 | quarry 93100 | stone 5.000e+72×1 + metalwork 2.000e+64×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2); costReductionPercent → quarry.costs.all (0.5) |
| `quarryEnhancer980000` | Enhanced Quarry VI | quarry | 5 | 980000 | quarry 931000 | stone 5.000e+107×1 + metalwork 1.000e+98×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2); costReductionFactor → quarry.costs.all.factor (0.99) |
| `quarryEnhancer9800000` | Enhanced Quarry VII | quarry | 6 | 9800000 | quarry 9310000 | stone 5.000e+152×1 + metalwork 1.000e+3×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2); costReductionFactor → quarry.costs.all.factor (0.99) |
| `quarryEnhancer98000000` | Enhanced Quarry VIII | quarry | 7 | 98000000 | quarry 93100000 | stone 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → Quarry.power (1); attributeMultiplier → Quarry.capacity (10); attributeMultiplier → stone (2); costReductionFactor → quarry.costs.all.factor (0.99) |
| `goldMineEnhancer9` | Enhanced Gold Mine I | goldMine | 0 | 9 | goldMine 8 | wood 557×1 + stone 557×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2) |
| `goldMineEnhancer98` | Enhanced Gold Mine II | goldMine | 1 | 98 | goldMine 94 | wood 1.000e+9×1 + stone 1.000e+9×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2) |
| `goldMineEnhancer980` | Enhanced Gold Mine III | goldMine | 2 | 980 | goldMine 931 | wood 1.000e+22×1 + stone 1.000e+22×1 + metalwork 1.000e+18×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2); costReductionPercent → goldMine.costs.all (0.5) |
| `goldMineEnhancer9800` | Enhanced Gold Mine IV | goldMine | 3 | 9800 | goldMine 9310 | wood 4.000e+44×1 + stone 1.000e+44×1 + metalwork 1.000e+38×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (200); costReductionPercent → goldMine.costs.all (0.95) |
| `goldMineEnhancer98000` | Enhanced Gold Mine V | goldMine | 4 | 98000 | goldMine 93100 | wood 5.000e+83×1 + stone 5.000e+83×1 + metalwork 2.000e+65×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2); costReductionPercent → goldMine.costs.all (0.5) |
| `goldMineEnhancer980000` | Enhanced Gold Mine VI | goldMine | 5 | 980000 | goldMine 931000 | wood 1.000e+121×1 + stone 1.000e+121×1 + metalwork 5.000e+98×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2); costReductionFactor → goldMine.costs.all.factor (0.99) |
| `goldMineEnhancer9800000` | Enhanced Gold Mine VII | goldMine | 6 | 9800000 | goldMine 9310000 | wood 3.42492297861471e397539×1 + stone 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2); costReductionFactor → goldMine.costs.all.factor (0.99) |
| `goldMineEnhancer98000000` | Enhanced Gold Mine VIII | goldMine | 7 | 98000000 | goldMine 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → GoldMine.power (1); attributeMultiplier → GoldMine.capacity (10); attributeMultiplier → gold (2); costReductionFactor → goldMine.costs.all.factor (0.99) |
| `barracksEnhancer9` | Enhanced Barracks I | barracks | 0 | 9 | barracks 8 | wood 3.000e+5×1 + stone 5.000e+5×1 + food 1.000e+6×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2) |
| `barracksEnhancer98` | Enhanced Barracks II | barracks | 1 | 98 | barracks 94 | wood 4.000e+14×1 + stone 1.000e+14×1 + food 4.535e+15×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2) |
| `barracksEnhancer980` | Enhanced Barracks III | barracks | 2 | 980 | barracks 931 | wood 1.000e+42×1 + stone 1.000e+41×1 + food 1.000e+46×1 + metalwork 4.000e+32×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionPercent → barracks.costs.all (0.5) |
| `barracksEnhancer9800` | Enhanced Barracks IV | barracks | 3 | 9800 | barracks 9310 | wood 4.000e+60×1 + stone 2.000e+60×1 + food 6.000e+62×1 + metalwork 1.000e+52×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionPercent → barracks.costs.all (0.5) |
| `barracksEnhancer98000` | Enhanced Barracks V | barracks | 4 | 98000 | barracks 93100 | wood 2.000e+98×1 + stone 1.000e+98×1 + food 2.000e+108×1 + metalwork 1.000e+89×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionPercent → barracks.costs.all (0.5) |
| `barracksEnhancer980000` | Enhanced Barracks VI | barracks | 5 | 980000 | barracks 931000 | wood 2.63140187246763e39757×1 + stone 2.63140187246763e39757×1 + food 2.63140187246763e39757×1 + metalwork 1.000e+3×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionFactor → barracks.costs.all.factor (0.99) |
| `barracksEnhancer9800000` | Enhanced Barracks VII | barracks | 6 | 9800000 | barracks 9310000 | wood 3.42492297861471e397539×1 + stone 3.42492297861471e397539×1 + food 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionFactor → barracks.costs.all.factor (0.99) |
| `barracksEnhancer98000000` | Enhanced Barracks VIII | barracks | 7 | 98000000 | barracks 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + food 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → Barracks.power (1); attributeMultiplier → military (2); costReductionFactor → barracks.costs.all.factor (0.99) |
| `universityEnhancer9` | Enhanced University I | university | 0 | 9 | university 8 | wood 6.000e+5×1 + stone 1.000e+6×1 + gold 4.000e+5×1 | attributeFlat → University.power (1); attributeMultiplier → science (2) |
| `universityEnhancer98` | Enhanced University II | university | 1 | 98 | university 94 | wood 1.000e+15×1 + stone 4.000e+14×1 + gold 1.000e+14×1 | attributeFlat → University.power (1); attributeMultiplier → science (2) |
| `universityEnhancer980` | Enhanced University III | university | 2 | 980 | university 931 | wood 2.000e+42×1 + stone 2.000e+41×1 + gold 2.000e+41×1 + metalwork 1.000e+32×1 | attributeFlat → University.power (0.1); attributeMultiplier → science (2); costReductionPercent → university.costs.all (0.5) |
| `universityEnhancer9800` | Enhanced University IV | university | 3 | 9800 | university 9310 | wood 2.000e+61×1 + stone 1.000e+61×1 + gold 2.000e+58×1 + metalwork 2.000e+53×1 | attributeFlat → University.power (1); attributeMultiplier → science (2); costReductionPercent → university.costs.all (0.75) |
| `universityEnhancer98000` | Enhanced University V | university | 4 | 98000 | university 93100 | wood 3.000e+98×1 + stone 2.000e+98×1 + gold 3.000e+98×1 + metalwork 4.000e+89×1 | attributeFlat → University.power (1); attributeMultiplier → science (2); costReductionPercent → university.costs.all (0.5) |
| `universityEnhancer980000` | Enhanced University VI | university | 5 | 980000 | university 931000 | wood 2.63140187246763e39757×1 + stone 2.63140187246763e39757×1 + gold 2.63140187246763e39757×1 + metalwork 1.000e+3×1 | attributeFlat → University.power (1); attributeMultiplier → science (2); costReductionFactor → university.costs.all.factor (0.99) |
| `universityEnhancer9800000` | Enhanced University VII | university | 6 | 9800000 | university 9310000 | wood 3.42492297861471e397539×1 + stone 3.42492297861471e397539×1 + gold 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → University.power (1); attributeMultiplier → science (2); costReductionFactor → university.costs.all.factor (0.99) |
| `universityEnhancer98000000` | Enhanced University VIII | university | 7 | 98000000 | university 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + gold 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → University.power (1); attributeMultiplier → science (2); costReductionFactor → university.costs.all.factor (0.99) |
| `smithyEnhancer9` | Enhanced Smithy I | smithy | 0 | 9 | smithy 8 | wood 557×1 + stone 557×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2) |
| `smithyEnhancer98` | Enhanced Smithy II | smithy | 1 | 98 | smithy 94 | wood 2.535e+16×1 + stone 2.535e+16×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2) |
| `smithyEnhancer980` | Enhanced Smithy III | smithy | 2 | 980 | smithy 931 | wood 5.000e+41×1 + stone 5.000e+40×1 + metalwork 2.000e+28×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionPercent → smithy.costs.all (0.5) |
| `smithyEnhancer9800` | Enhanced Smithy IV | smithy | 3 | 9800 | smithy 9310 | wood 3.000e+60×1 + stone 2.000e+60×1 + metalwork 1.000e+47×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionPercent → smithy.costs.all (0.75) |
| `smithyEnhancer98000` | Enhanced Smithy V | smithy | 4 | 98000 | smithy 93100 | wood 1.000e+98×1 + stone 1.000e+98×1 + metalwork 7.000e+80×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionPercent → smithy.costs.all (0.5) |
| `smithyEnhancer980000` | Enhanced Smithy VI | smithy | 5 | 980000 | smithy 931000 | wood 2.63140187246763e39757×1 + stone 2.63140187246763e39757×1 + metalwork 1.000e+3×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionFactor → smithy.costs.all.factor (0.99) |
| `smithyEnhancer9800000` | Enhanced Smithy VII | smithy | 6 | 9800000 | smithy 9310000 | wood 3.42492297861471e397539×1 + stone 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionFactor → smithy.costs.all.factor (0.99) |
| `smithyEnhancer98000000` | Enhanced Smithy VIII | smithy | 7 | 98000000 | smithy 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → Smithy.power (1); attributeMultiplier → metalwork (2); costReductionFactor → smithy.costs.all.factor (0.99) |
| `marketEnhancer9` | Enhanced Market I | market | 0 | 9 | market 8 | wood 557×1 + stone 557×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2) |
| `marketEnhancer98` | Enhanced Market II | market | 1 | 98 | market 94 | wood 4.535e+16×1 + stone 4.535e+16×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2) |
| `marketEnhancer980` | Enhanced Market III | market | 2 | 980 | market 931 | wood 2.000e+43×1 + stone 1.000e+42×1 + metalwork 2.000e+33×1 + gold 1.000e+42×1 | attributeFlat → Market.power (0.5); attributeMultiplier → trade (2); costReductionPercent → market.costs.all (0.5) |
| `marketEnhancer9800` | Enhanced Market IV | market | 3 | 9800 | market 9310 | wood 4.000e+62×1 + stone 4.000e+62×1 + metalwork 1.000e+54×1 | attributeFlat → Market.power (0.5); attributeMultiplier → trade (2); costReductionPercent → market.costs.all (0.5) |
| `marketEnhancer98000` | Enhanced Market V | market | 4 | 98000 | market 93100 | wood 5.000e+98×1 + stone 2.000e+98×1 + metalwork 2.000e+89×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2); costReductionPercent → market.costs.all (0.5) |
| `marketEnhancer980000` | Enhanced Market VI | market | 5 | 980000 | market 931000 | wood 2.63140187246763e39757×1 + stone 2.63140187246763e39757×1 + metalwork 1.000e+3×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2); costReductionFactor → market.costs.all.factor (0.99) |
| `marketEnhancer9800000` | Enhanced Market VII | market | 6 | 9800000 | market 9310000 | wood 3.42492297861471e397539×1 + stone 3.42492297861471e397539×1 + metalwork 1.000e+3×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2); costReductionFactor → market.costs.all.factor (0.99) |
| `marketEnhancer98000000` | Enhanced Market VIII | market | 7 | 98000000 | market 93100000 | wood 9.33291149207092e3975357×1 + stone 9.33291149207092e3975357×1 + metalwork 1.000e+3×1 | attributeFlat → Market.power (1); attributeMultiplier → trade (2); costReductionFactor → market.costs.all.factor (0.99) |
| `wonder0` | Great Monument | people | 0 | 5000 | people 4750 | gold 1.000e+18×1 + wood 5.000e+17×1 + stone 5.000e+18×1 | costReductionFactor → allBuildings.costs.all.factor (0.9); costReductionFactor → allUnits.costs.all.factor (0.8); costReductionFactor → people.costs.all.factor (0.95) |
| `wonder_a2_trade` | The Thousand-Sail Harbor | market | 0 | 1000 | market 950 | wood 1.000e+50×1 + stone 1.000e+50×1 + trade 1.000e+50×1 | attributeMultiplier → trade (1.000e+3); costReductionFactor → allBuildings.costs.all.factor (0.94) |
| `wonder_a2_military` | The Immortal Legion | barracks | 0 | 4000 | barracks 3800 | wood 1.000e+55×1 + stone 1.000e+55×1 + trade 2.000e+57×1 | attributeMultiplier → military (1.000e+3); costReductionFactor → allBuildings.costs.all.factor (0.8); costReductionFactor → allUnits.costs.all.factor (0.9) |
| `wonder_a2_metalwork` | The Colossus Foundry | smithy | 0 | 6500 | smithy 6175 | wood 5.000e+58×1 + stone 2.500e+58×1 + military 8.000e+45×1 | attributeMultiplier → metalwork (1.000e+3); costReductionFactor → allBuildings.costs.all.factor (0.8); costReductionFactor → allUnits.costs.all.factor (0.9) |
| `wonder_a2_science` | The Great Library of Alexandria | university | 0 | 12000 | university 11400 | wood 2.000e+61×1 + stone 1.000e+61×1 + metalwork 5.000e+53×1 | attributeMultiplier → science (1.000e+3); costReductionFactor → allBuildings.costs.all.factor (0.9); costReductionFactor → house.costs.all.factor (0.92); costReductionFactor → basicProductionBuildings.costs.all.factor (0.92); costReductionFactor → people.costs.all.factor (0.9); costReductionFactor → allUnits.costs.all.factor (0.9); attributeMultiplier → food (400) |
| `wonder_a4_encyclopedia` | Diderot's Great Encyclopedia | university + smithy | 0 | 850000 + 900000 | university 807500; smithy 855000 | science 5.000e+107×1 + metalwork 4.000e+123×1 + wood 5.000e+146×1 + gold 1.000e+147×1 | costReductionFactor → basicProductionBuildings.costs.all.factor (0.92); costReductionFactor → advancedProductionBuildings.costs.all.factor (0.92); costReductionFactor → house.costs.all.factor (0.92); costReductionFactor → people.costs.all.factor (0.92) |

---

Payloads in `src/game/data`: `achievements.json`, `ages.json`, `battleSeeds.json`, `buildings.json`, `derivedDefaults.json`, `encounters.json`, `formations.json`, `orders.json`, `research.json`, `researchLayout.json`, `stats.json`, `units.json`, `upgrades.json`. Anything absent above is absent from the dump, not missing from the game.