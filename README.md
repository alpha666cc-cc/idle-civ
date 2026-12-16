# Idle-civilization

Civilization-themed idle game built with React, TypeScript, and Vite.

See the [project roadmap](docs/roadmap.md) for the planned data-driven definitions, save formats, action multipliers, statistics, and achievements.

## Development

```powershell
npm install
npm run dev
```

The repository also includes VS Code Run and Debug configuration under `.vscode/`.

## Battle balancing

Use the exact battle solver to find an enemy composition whose best tactics fail
after the minimum production time and win before the maximum:

```powershell
npm run balance:battle -- --save saves/261028/a5-4h-b17.json --battle age5_1_waterloo --min 20 --max 40
```

The tool first brackets and bisects a shared count scale to find the requested
window. If that does not work, it searches unit counts independently, so it
does not require the final enemy ratio to match the encounter. `--max-evals <n>`
is an optional safety cap, not a required search target. Use `--output <path>`
to save the JSON report; it includes each tested enemy composition, both boundary
outcomes, required military, and evaluation time.

## Battle simulator seeds

The dev battle simulator reads starting armies from
[`src/game/data/battleSeeds.json`](src/game/data/battleSeeds.json). After a full run,
save the relevant checkpoint(s) and run `npm run gen:battle-seeds` to rebuild this
file from matching `saves/` checkpoints and winning battle logs in
`saves/auto/battle/`. Review the generated changes before committing them.

## Assets & credits

Unit icons are from [game-icons.net](https://game-icons.net/) (CC BY 3.0), vendored
under `public/units/` with per-icon author credits in
[`public/units/ATTRIBUTION.md`](public/units/ATTRIBUTION.md).

## Template notes

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.
