<!--
SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Vulcan Community CLI

Command-line checks for Home Energy Model (HEM) geometry, from the open-source
[Vulcan Community](https://github.com/vulcan-energy/vulcan-community) editor. It runs
offline on your machine.

```bash
npx @vulcan-energy/community-cli thermal-bridges house.csv --summary
```

| Command | What it does |
| --- | --- |
| `check <csv>` | Validate a geometry CSV with the editor's checks: elements, zones, missing elements and Part F findings. It checks against the schema of the CSV's target (`--profile` overrides it). It does not check for missing inputs that the run needs. Use `convert` or `preflight` to check for these. `--fail-on=none\|critical\|warning` sets the exit code. Source build only; see below. |
| `thermal-bridges <csv>` | Propose a linear thermal bridge for each junction, with Table 3.7 default psi values (`--csv-section` for a pasteable section). |
| `thermal-bridges <csv> --validate` | Validate the CSV's thermal-bridge rows (`--with-auto` adds the proposals). |
| `convert <csv>` | Convert a geometry CSV to HEM input JSON. Source build only; see below. |
| `preflight <csv\|json>` | Future Homes Standard ingest and Part F preflight, without a simulation. Not a compliance result. Source build only, as `convert`. |
| `sizing <model.json> --design-heat-loss <file>` | Size the heat sources and space heating of a preprocessed HEM core model against its static design heat loss. |
| `version` | Version and legal notices. |

The npm package runs `thermal-bridges`, `sizing` and `version`. It does not ship the
Community model WASM, so `check`, `convert`, `preflight`, and `thermal-bridges` on a model with a sloped roof, need the CLI built from source
([Run locally](https://github.com/vulcan-energy/vulcan-community#run-locally)). Given a CSV,
`convert` and `preflight` first read the defaults file its `DefaultsPath` names, relative to the current directory, and
stop with "Defaults file not found" if it is missing; `--defaults <file>` overrides it.

The CSV's target is its `TargetBundleId`: a HEM:EPC 0.13.2 pin is `--profile epc`, and a HEM:FHS 1.0.0a7 pin is FHS.
A CSV with no pin is FHS, or Core when it has `ComplianceValidationEnabled,FALSE`. On another pin, `check` stops unless
you give `--profile`. `convert` and `preflight` stop on another pin, and on a `--profile` that is not the pin's.

`--profile epc` converts to HEM:EPC input instead of FHS input: a new build, or an existing
building (HEMIE) when the CSV's Metadata has `IsExistingBuilding,TRUE`. EPC `preflight` is the
conversion and the HEM:EPC schema check; the EPC wrapper itself is not run.

`sizing` runs no HEM target. It reads a preprocessed HEM core model and its design heat loss
(`{ coldestHourC, setpointC, weatherName, zones, heatPumps, cylinder }`), the output of a Rust HEM:FHS target's `design_heat_loss`
export, which writes both files. Without `heatPumps` (each heat pump's output from the engine), heat pumps are not sized;
released targets do not have that export yet. Exit codes: 0 when sized (a "Too small" verdict is a
result); 3 when `--design-heat-loss` is not given, or its file is missing, cannot be read as JSON, or
lacks `coldestHourC`, `setpointC`, `weatherName` or a `zones` object; 1 when a zone is not an object
or has a missing or non-finite number, and on any other failure (a usage error, or a model file that
is missing or not JSON). `--json`
gives `status` (`sized` or `unavailable`), then `reason` when unavailable, or `coldestHourC`,
`setpointC`, `weatherName`, `zoneCount`, `systems`, `heatSources`, `cylinder` and `notes` when sized.

`sizing` answers three questions for the coldest hour of the weather file: is each heat pump or
boiler big enough, is it too big, and what is the lowest flow temperature at which the radiators
still give enough heat. A heat pump that is too small alone but whose backup heater covers the gap
is "Uses backup". With `cylinder` (the target's standard cylinder size for the dwelling), it also
compares the cylinder volume with that size. It does not judge efficiency over the year (that is the
full run), single rooms, or hot water heating.

Radiator output follows the HEM engine's own formula. Each radiator gives c × (T_mean − T_room)^n,
where T_mean is the mean water temperature, (flow + return) / 2, and T_room is the set-point. With
variable flow, the return is the flow minus `temp_diff_emit_dsgn` while the flow rate stays inside
`min_flow_rate` to `max_flow_rate`; at a limit, or with a fixed `design_flow_rate`, the return
comes from the heat the water carries at that rate. The output line can bend where the pump
reaches its maximum flow rate.

The report suggests a lower design flow temperature, the lowest whole degree at which the
radiators still give enough heat, when all of these are true: every heat source is a heat pump
that serves only this system; the radiators are big enough; each heat pump is still big enough,
and not too big, at the lower flow; the suggestion is at least 1 °C lower; it is not below 30 °C,
the weather compensation lower limit (`min_flow_temp`) or the heat pump's lowest tested flow; and
the design day runs the `design_flow_temp` setting (not a milder, weather-compensated design day). The suggestion then replaces the line
that says where the radiators start to give enough heat.

The report reads like the editor's sizing block. For the HEM:FHS demo model (a heat pump with a
3 kW backup heater, feeding radiators, and a direct electric heater in the same zone), preprocessed on a
Rust a9 build with the export:

```
Heating sizing
Coldest hour in the Bedford weather file: −6.5 °C outside, 21 °C inside.

Heat source "hp": Too small
  It stops at −5 °C and below, so it gives no heat on the design day. The 3.0 kW backup heater cannot cover the 9.0 kW the house needs. Rooms run below set-point.
  House needs 9.0 kW. Heat pump gives 0.0 kW on the design day.

System "radiators" (whole dwelling): Big enough at 55 °C
  Radiators give enough heat from 38.9 °C flow.
  Radiators give 21.3 kW at 55 °C flow. The house needs 9.0 kW.

System "backup" (whole dwelling): Not sized: Direct electric heaters are not sized yet.

Heat sources are sized for space heating only, not for hot water.
```

There is no suggestion here: the heat pump gives no heat on the design day. With a heat pump that
gives heat on the design day and is neither too small nor too big at 39 °C, the system lines read:

```
System "radiators" (whole dwelling): Big enough at 55 °C
  You could lower the design flow temperature to 39 °C. The radiators still give enough heat, and the heat pump runs more efficiently.
  Radiators give 21.3 kW at 55 °C flow. The house needs 9.0 kW.
```

Every command takes `--json` for machine-readable output, for scripts and AI agents. Node.js
22.19 or later.

Geometry CSVs come from the Vulcan Community editor.

Licensed under AGPL-3.0-only with the Vulcan Origin Terms; see `LICENSE`, `NOTICE`,
`ATTRIBUTION.md`, `ADDITIONAL_TERMS.md` and `TRADEMARKS.md`. Third-party material bundled in
`dist/cli.js` is listed with its licences in `dist/THIRD_PARTY_NOTICES.md`. Source:
<https://github.com/vulcan-energy/vulcan-community>.
