# Defaults files and fabric presets

This page is for contributors. It describes the defaults files and the fabric
presets that Vulcan Community ships, how the converter applies them, and how to
propose a new fabric preset.

## Defaults files

| File | For |
| --- | --- |
| `data/defaults/defaults_template.json` | FHS and core models |
| `data/defaults/defaults_template_epc.json` | HEM:EPC models |

A defaults file is a complete HEM input. The converter takes from it each value
that the geometry CSV does not state. The HEM:EPC file states no U-values.

The command line takes the defaults file from `--defaults`, else from the CSV's
`DefaultsPath`, else from the file for its `--profile`. The editor's starter
workspace copies `defaults_template.json` to
`input/defaults/defaults_template.json` when that file is not there. It never
replaces a file that is there.

These two files are the defaults files that Vulcan's pinned HEM model versions
run, byte for byte, and a run on a pinned version accepts only them. Do not
change them in a pull request to change one value. Set the value in the model,
or propose a fabric preset.

## Fabric presets

A preset is a named set of values for one construction type (a wall, a window).
A model holds its presets as JSON in the geometry CSV's `Metadata` row
`FabricPreset`: each type's first preset (`values`) and, from version 2, more
presets per type (`presets`). From version 3, internal walls are a type of
their own. A fabric preset is a saved set of them.
The built-in presets are `BUILT_IN_FABRIC_PRESETS` in
`crates/vulcan-model-transform/src/fabric_preset.rs`.

The converter, and so the command line, applies the fabric preset that a model
states. The Community editor offers the fabric presets in its Fabric tab.

```json
{
  "name": "Plot 7 spec",
  "family": "fhs",
  "version": 3,
  "values": {
    "wall": { "u_value": 0.26 },
    "ground_floor": { "thermal_resistance_floor_construction": 4.5 },
    "window": { "u_value": 1.6, "g_value": 0.63 }
  },
  "presets": [
    { "id": "b6f1c0de-1", "row": "window", "name": "Plot 7 window",
      "values": { "u_value": 1.4, "g_value": 0.63 },
      "copied": { "width": 1.2, "height": 1.5, "base_height": 0.9 },
      "file": "plot_7_window.json" }
  ]
}
```

| Field | Rule |
| --- | --- |
| `version` | Optional. `1` (the same as none), `2` or `3`. A preset with `presets` must state `2` or `3`. The editor writes `3`. |
| `name` | Required. Not empty. |
| `family` | `"fhs"` or `"epc"`. See below. |
| `values` | Required. Each construction type's first preset. Keys are construction types; each takes only the values in the next table. |
| `presets` | Optional, version 2 or 3. More presets: each has an `id` (text, one per preset), a `row` (a construction type), a `name` (one per type) and `values`, and may have a `buildUp` id, `copied` (the values an element takes once: a window's `width`, `height`, `base_height` above its own wall and `shading`, a door's `height`) and `file` (the name of its file in `input/batch_parameters/element_presets/`). The converter does not read `buildUp`, `copied` or `file`. |
| `buildUps` | Optional. Build-up ids (`wall`, `roof`, `ground_floor`) for new elements. The converter does not read it. |
| `id` | Optional. Text the editor writes when it first saves the file, so a model's preset matches its own file, not another file of the same name. The converter does not read it. |

The converter refuses any other key, and any other version, so a newer preset
never runs as if part of it were not there.

| Construction type | Values | Range |
| --- | --- | --- |
| `wall`, `door` | `u_value` or `thermal_resistance_construction`, `colour`, `solar_absorption_coeff`, `areal_heat_capacity`, `mass_distribution_class` | U above 0, up to 10 W/m²·K; R above 0, up to 20 m²·K/W; solar absorption 0 to 1; colour Light, Intermediate or Dark; heat capacity a class or a number above 0 |
| `roof` | the wall's (the drawing decides whether a roof is an unheated pitched roof) | as above |
| `adjacent_wall` (walls, floors and ceilings next to unheated space) | `u_value`, `areal_heat_capacity`, `mass_distribution_class` | as above |
| `internal_wall` (walls between heated spaces, version 3) | `u_value`, `areal_heat_capacity`, `mass_distribution_class` | as above |
| `party_wall` | `u_value_whole_wall`, `thermal_resistance_construction`, `party_wall_cavity_type`, `party_wall_lining_type`, `areal_heat_capacity`, `mass_distribution_class` | whole-wall U 0 up to 10 W/m²·K; R above 0, up to 20 m²·K/W, from the room to the cavity; cavity `solid`, `unfilled_unsealed`, `unfilled_sealed`, `filled_sealed` or `filled_unsealed` (not `defined_resistance`, which needs the cavity's own resistance); lining `wet_plaster` or `dry_lined`, only with an unfilled or a filled and unsealed cavity; heat capacity as above |
| `ground_floor` | `thermal_resistance_floor_construction`, `areal_heat_capacity`, `mass_distribution_class` | above 0, up to 20 m²·K/W; heat capacity as above |
| `window` | `u_value` or `thermal_resistance_construction`, `g_value`, `free_area_height`, `frame_area_fraction`, `treatment`, `window_sections`; how the window opens: `_vulcan_ui_opening_part` (Part that opens), `_vulcan_overheating_opening_style` (How it opens), `_vulcan_overheating_opening_angle` (Opens to), `_vulcan_width_fraction` (Width); and `window_part_list`, the parts that open | g and frame area fraction 0 to 1; free area height above 0, up to 20 m; `window_sections` a list; part `whole`, `top` or `bottom`; style `side_hung`, `top_hung`, `bottom_hung`, `centre_pivot`, `sash`, `sliding` or `tilt_and_turn`; angle 10 to 90 in steps of 10; width above 0, up to 1 (a share of the window width); each part holds the same opening keys, its `free_area_height` and an optional `max_window_open_area`, and no mid height (the drawing gives it) |

These are the values elements follow. The editor's list of preset fields
(`packages/geometry-editor/src/lib/elementPresetFields.ts`) holds them too, with
the values an element takes once, when it is placed (a window's size, sill and
shading, a door's height, a build-up). A wall or roof preset holds no size: the
storey gives it. A window's own parts list, or its own free area height or open area, keeps the
preset's parts list off; the one-entry airflow list every single-opening window holds does not.

A preset gives no ground floor U-value: the floor calculation derives it from
the construction resistance and the drawing.

A party wall's whole-wall U-value is for both leaves. Only targets that take a
whole-wall U-value use it; it is for the compliance report, not the energy
calculation. Its construction resistance is the one the party wall states, from
the room to the cavity; HEM adds the cavity's resistance from the cavity type.
A party wall that states its own cavity type does not take the preset's lining.

A heat capacity class or number goes to the target as the element's own does:
the target's check refuses one it does not take. The built-in presets hold no
heat capacity or mass distribution.

In versions 1 and 2, `adjacent_wall` was internal walls too. A version 1 or 2
preset with `adjacent_wall` values and no `internal_wall` values gives internal
walls the `adjacent_wall` values, so it runs as it did. The editor writes
version 3, with both.

A built-in that a release renames keeps working: a model that states the old
built-in, with its values, takes the new one (`RENAMED_FABRIC_PRESETS`). The
built-in "Part L 2021" is now "AD L 2026 limiting values".

"AD L 2026 limiting values" has a second window preset, "Rooflight", at the
table's rooflight limit, U 2.2. A rooflight takes it when the assessor chooses
it in the element editor; a rooflight that chooses none takes the window value.

### The `family` field

`family` says which models can use the preset:

- `"fhs"`: models on the FHS and core profiles.
- `"epc"`: HEM:EPC new builds.

The converter does not use a preset of the other family. It uses no preset on a
HEM:EPC existing building: the age band and constructions give its fabric. The
preset stays in the CSV, so a change back to a new build uses it again.

The `"epc"` built-in, "FHS notional (walls, roofs, doors, windows)", is a choice
for the assessor, never a default: an EPC rates what was built.

## How values apply

An element follows its type's first preset, or the one its `extra_json`
`preset_id` names. For each value, the converter uses the first it finds:

1. The element's own value. A build-up counts as its own value.
2. The preset the element follows.
3. The defaults file.

The converter writes the preset's value into the element's row, where the
element's own would be, before anything else reads the row. A free area height
above the window's height is the window's height. A window that takes its free
area height from its preset, and states no open area of its own, takes its
width (to 0.01 m) times that height as its open area, as the editor works it
out. A wall between heated spaces
takes a preset's U-value, resistance and heat capacity number as the whole
construction's (`construction_basis` `full`): its own would be for half of it.
The divided-half contract halves a whole heat capacity number; the
full-partition contract keeps it. A heat capacity class is never scaled. A wall
that states half-construction numbers of its own takes none of the preset's
numbers, but takes its class.

An element that names a preset the model does not have, or one for another
construction type, does not convert (E073), and the message names it.

The construction type comes from the element: a transparent element is a
`window`, a ground element a `ground_floor`, a wall between heated spaces an
`internal_wall`, an element next to unheated space an `adjacent_wall`. Another opaque element is a `door` when it is an external door,
else a `roof` by its pitch, else a `wall`. So an exposed floor counts as a wall.

These element values keep a preset value off:

| Preset value | Kept off by |
| --- | --- |
| A wall, adjacent wall, roof or door `u_value` or `thermal_resistance_construction` | `u_value`, `thermal_resistance_construction` or a build-up |
| A window `u_value` or `thermal_resistance_construction` | `u_value` or `thermal_resistance_construction` |
| `areal_heat_capacity` | the same value or a build-up |
| `colour` or `solar_absorption_coeff` | either of them |
| `free_area_height` | the same value or a `window_part_list` |
| `thermal_resistance_floor_construction` | the same value or a build-up |
| Any other value | the same value |

The merged HEM input holds the preset's values as ordinary element values. A
model whose preset is not valid does not convert, and the message says what is
wrong.

The converter owns these rules. The crate exposes them as `fabric_presets` (the
built-ins, the values per construction type and their names),
`fabric_preset_problem` (what is wrong with a preset), `fabric_preset_element`
(an element's construction type, the preset it follows and the values it takes) and
`fabric_preset_family` (the family a profile takes). An editor that shows
presets must read these, not repeat the rules.

A model keeps its own copy of its preset. A later change to a built-in preset
does not change a saved model.

## Propose a fabric preset

1. Open an issue first. Name the public source of every value, with its version
   and table, and say which `family` the preset is for.
2. Add the preset to `BUILT_IN_FABRIC_PRESETS`. Give it a name that says what it
   is. Above the list, add a comment that names the source.
3. Update the count in `the_built_in_presets_are_valid_and_keep_their_text`,
   and add the cases you need to
   `crates/vulcan-model-transform/tests/fixtures/fabric_preset_parity.json`.
4. In `crates/vulcan-model-transform`, run `cargo test`. Then run the checks in
   `CONTRIBUTING.md`.

A preset is a choice that the user makes. Do not propose a preset that only
repeats the defaults file, or that sets a value the defaults file must own.
