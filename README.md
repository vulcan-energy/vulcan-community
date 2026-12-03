# Vulcan Community

Vulcan Community is an offline-first 2D/3D building-geometry editor for Home
Energy Model (HEM) and Future Homes Standard (FHS) modellers, assessors and tool
builders. It runs in a Chromium-based browser against a local folder: no account
is required, and project files stay on the user's machine.

It authors and validates HEM and FHS model inputs; it does not run simulations.
The included WASM exposes CSV-to-HEM conversion, FHS preflight and version
reporting, with no simulation run entry point; the `vulcan-community` command
line uses the same WASM. To calculate results, use the
public, MIT-licensed
[upstream HEM engine](https://github.com/communitiesuk/epb-home-energy-model)
separately; this repository pins it as the `hem_engine_upstream` submodule.

The editor includes 2D/3D geometry authoring with undo/redo, service networks
(pipework and MVHR ductwork), Core/FHS fields, local documents and projects,
editable defaults, an assembly calculator, automatic thermal bridges,
CSV-to-HEM conversion and FHS preflight validation. Optional IFC import
is described below.

## Run locally

Clone the repository with its pinned HEM engine and FHS wrapper submodules:

```bash
git clone --recurse-submodules https://github.com/vulcan-energy/vulcan-community.git
cd vulcan-community
```

If you already cloned without `--recurse-submodules`, recover with:

```bash
git submodule update --init --recursive
```

For an isolated task checkout, install the managed hooks once and use the
repository creator:

```bash
./scripts/new-worktree.sh <slug>
```

The default `test` profile initialises recursive submodules and installs the
locked npm workspace. After `./scripts/install-git-hooks.sh` has been run in a
clone, raw `git worktree add` receives the same setup through the tracked
`post-checkout` hook. Use `--profile code` for source-only work, and do not use
`git worktree add --no-checkout` for developer worktrees because it suppresses
the hook.

The editor requires Node.js 22.19 or newer with npm (the lockfile is tested
with npm 10.9.3), plus a POSIX shell with `grep`. Building its local model WASM
also requires `cargo`, `rustc` and `rustup` with the pinned nightly Rust
toolchain, the `rust-src` component, the `wasm32-unknown-unknown` target, and
`wasm-pack`. The build script selects the pinned toolchain itself. Install the
Rust prerequisites:

```bash
rustup toolchain install nightly-2026-05-22 --profile minimal --component rust-src --target wasm32-unknown-unknown
cargo install wasm-pack --version 0.14.0 --locked
```

Install the locked JavaScript dependencies and start the editor:

```bash
npm ci
npm run dev
```

The first run builds the model WASM, then Vite serves the editor at
`http://localhost:5176/`. Open it in a Chromium-based browser and choose a
dedicated local folder when prompted. The editor uses the browser File System
Access API: opening, editing and saving stay on your computer.

IFC import is optional and experimental. It requires a third-party ~11 MB
IfcOpenShell Pyodide wheel that statically contains GPL-3.0-or-later CGAL code.
The binary is not committed to or redistributed by this repository. To enable
IFC import, stop the dev server, fetch the pinned wheel, then restart:

```bash
npm run fetch:ifc-wheel
npm run dev
```

The fetch verifies the SHA-256 recorded in
[`third_party/ifc/dependencies.json`](third_party/ifc/dependencies.json), which
also records the wheel's provenance. When IFC import is explicitly invoked it
loads the pinned Pyodide runtime from jsDelivr; the IFC file bytes remain in the
browser worker.

The starter workspace contains one editable defaults file at
`data/defaults/defaults_template.json`. Open **Global Settings -> Fabric** to
edit it. [Defaults files and fabric presets](docs/PRESETS.md)
describes the formats and how to propose a preset. The Community editor offers the fabric presets in its Fabric tab. Starter assemblies are illustrative and user-editable;
the junction defaults are attributed HEM guidance Building Fabric Table 3.7 data.

Theme and naming configuration lives in
`apps/geometry-editor/src/communityEditorConfig.ts`; forks can change that
composition value without changing editor components.

## Command line

The `vulcan-community` command line in `apps/cli` checks, converts and
preflights geometry CSVs without opening the editor. Like the editor, it does
not run simulations. Build it after the model WASM, from the repository root:

```bash
npm run build:model-wasm
npm run build -w @vulcan-energy/community-cli
node apps/cli/dist/cli.js --help
```

| Command | What it does |
| --- | --- |
| `check <csv>` | Validates a geometry CSV; exits 1 when issues reach `--fail-on` (default `critical`); `--profile` (core, fhs or epc) picks the target schema |
| `thermal-bridges <csv>` | Proposes automatic thermal bridges; `--validate [--with-auto]` checks the CSV's own |
| `convert <csv>` | Writes HEM input JSON to stdout or `--output`; exits 1 on schema failure |
| `preflight <csv\|json>` | Runs FHS preflight on a HEM JSON, or on a CSV after conversion; exits 1 on any issue |
| `sizing <model.json>` | Sizes the heat sources and space heating of a preprocessed HEM model against its design heat loss (`--design-heat-loss <file>`); a "Too small" result exits 0 |
| `version` | Prints the version, HEM core and FHS wrapper versions, and legal notices |

Every command accepts `--json` for machine-readable output. `convert` and
`preflight` take defaults from `--defaults`, else the CSV's `DefaultsPath`
(relative to the current directory), else the bundled template.

## Self-hosting

Self-hosted deployments must be cross-origin isolated for FHS preflight because
it relies on `SharedArrayBuffer`. The [deployment guide](docs/DEPLOYMENT.md)
covers the required COOP/COEP configuration and supported hosting patterns.

## Run the tests

This tree carries its own tests, beside the modules they cover, and its own
harness to run them:

```bash
npm ci
npm test
npm run typecheck
npm run typecheck:document
npm run lint
npm run quality
npm run licence
```

`npm run lint` is the raw ESLint report; the recorded debt is warnings, so it exits zero unless ESLint finds an error.
`npm run quality` is the enforcing ratchet: it accepts the baseline but fails if ESLint or
React Doctor gets worse.

Run installation and tests from the repository root rather than from an
individual workspace package. Nested installs can introduce a second React copy,
which produces misleading hook errors instead of exercising the application.

## Project scope

Vulcan Community covers the browser editor and its local authoring and
validation workflow: geometry, Core/FHS fields, local documents and defaults,
the assembly calculator, automatic thermal bridges, CSV-to-HEM conversion and
FHS preflight, in the editor and the `vulcan-community` command line.
Simulation, SAP/RdSAP calculation and lodgement,
account-backed managed workspaces and other commercial services are separate
[Vulcan products](https://usevulcan.app) and are not part of this repository.

## Licences by path

| Part of the tree | Licence |
| --- | --- |
| `apps/**`, the substantial editor packages, `crates/vulcan-model-transform/**`, `crates/vulcan-model-wasm/**` and classified first-party build entry points | `AGPL-3.0-only` plus the Vulcan Origin Terms in `ADDITIONAL_TERMS.md` |
| `crates/vulcan-csv-codec/**` | `Apache-2.0` |
| This README, approved documentation and the HEF-authored starter assembly data | `CC-BY-4.0` |
| `data/junction_psi_defaults/table_3_7_default_psi.csv` | `OGL-UK-3.0` with Crown attribution |
| The pinned HEM/FHS upstreams and exact copied upstream schemas | Their upstream `MIT` terms |
| Other `third_party/**` material | Its identified upstream terms; never a Vulcan first-party header |

The AGPL-3.0 text is in [`LICENSE`](LICENSE), the upstream MIT text is in
`hem_engine_upstream/LICENSE.md`, and the other standard texts are in
[`LICENSES/`](LICENSES/). [`PATH_RIGHTS.md`](PATH_RIGHTS.md) records the
authoritative path treatment and provenance summary. Every first-party source file carries an
SPDX header; `node scripts/validate-licensing.mjs` checks them.

## Contributing and project policy

Contribution requirements are in [`CONTRIBUTING.md`](CONTRIBUTING.md), and
participation is governed by the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
Report vulnerabilities as described in [`SECURITY.md`](SECURITY.md), not in a
public issue. Project changes are recorded in [`CHANGELOG.md`](CHANGELOG.md).
