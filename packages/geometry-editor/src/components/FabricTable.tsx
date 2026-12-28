// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import type { GeometryWorkspaceResourcePort } from "../../../geometry-editor-host/src/workspaceResourcePort";
import type { Element } from "../geometry/types";
import type { DefaultsLookup } from "../lib/defaultsCache";
import { assemblySourceValuesFor } from "../lib/fieldDefault";
import { useTargetRules } from "../hooks/useTargetRules";
import { useFabricPresetRulesVersion } from "../hooks/useFabricPresetRulesVersion";
import {
  builtInFabricPresets,
  FABRIC_PRESET_VERSION,
  FabricPresetFileError,
  fabricPresetKeys,
  fabricPresetProblem,
  fabricRowField,
  fabricRowKey,
  fabricValueLabel,
  followedPreset,
  fabricPresetRulesFailure,
  hasFabricPresetRules,
  ownFabricClear,
  isBuildUpValue,
  ownFabricKeys,
  ownValue,
  presetValueFor,
  parseFabricPreset,
  PRESET_ID_KEY,
  type FabricPreset,
  type FabricRow,
  type TypePreset,
} from "../lib/fabricPreset";
import {
  heldSummary,
  withPairCleared,
  newPresetName,
  ONE_PRESET_ROWS,
  PRESET_ROWS,
  presetFieldLabel,
  presetFieldsOf,
  rowInfo,
  rowPresets,
  withPresetAdded,
  withPresetChange,
  withPresetRemoved,
  withPresetValues,
  giveFirstPreset,
  type PresetBase,
  type PresetEntry,
} from "../lib/modelPresets";
import {
  ELEMENT_PRESETS_DIR,
  fileDiffers,
  loadPresetFiles,
  presetFileName,
  presetNameProblem,
  writePresetFile,
  type PresetFile,
} from "../lib/elementPresetFiles";
import type { PresetField, PresetKind } from "../lib/elementPresetFields";
import { fieldUnitForAdornment, resolveFieldPresentation } from "../lib/fieldPresentation";
import { WIDTH_FRACTION_KEY } from "../lib/windowOpenArea";
import { FieldHelpWords } from "./ResolvedFieldLabel";
import { useGeometrySchemaPort } from "../../../geometry-editor-host/src/editorServicePorts";
import { targetSchemaMode } from "../../../geometry-editor-host/src/schemaPort";
import { AREAL_HEAT_CAPACITY_ENUM, MASS_DISTRIBUTION_CLASS_ENUM } from "../geometry/fieldTargets";
import { MASS_CLASS_LABELS } from "../lib/assemblyAppliedUi";
import { PARTY_WALL_LINING_OPTIONS, PARTY_WALL_PRESET_CAVITY_OPTIONS } from "../lib/assemblyMaterialFabric";
import { fabricPresetRowRequest, subscribeFabricPresetRowRequests } from "../lib/fieldSource";
import { StandardDropdown } from "./StandardDropdown";
import { applyCreationDefaultAssemblyToElement, libraryRowFigure, type CreationDefaultAssemblyIds } from "../lib/multiSelectAssemblyApply";
import type { AssemblyElementMode, AssemblyExample } from "../lib/assemblyTypes";
import { useGeometryStore, useGeometryStoreApi } from "../stores/geometryStore";
import { changeWithUndo, showNotice } from "../lib/undoToast";
import { ask, askText } from "../lib/question";
import { UndoToast } from "./UndoToast";
import { csvMetadataValue } from "../geometry/io/csvSectionRows";
import { FabricTabCloseContext } from "./fabricTabCloseContext";
import { AssemblyLibraryPicker } from "./AssemblyLibraryPicker";
import {
  libraryPresetNameMessage,
  presetFileStem,
  presetNameNoLettersMessage,
  presetSameFileMessage,
  presetFailureReason,
  presetFileNotReadMessage,
  presetNameExistsMessage,
  readPresetLabel,
  samePresetName,
} from "../geometry/parameterLibraryCatalog";
import "./FabricTable.css";
import { Tooltip } from "./Tooltip";

type BuildUpKey = keyof CreationDefaultAssemblyIds;

/** The element a build-up's figure is for: as a new element of its type takes it. */
const BUILD_UP_CONTEXT: Record<BuildUpKey, [AssemblyElementMode, number]> = {
  wall: ["BuildingElementOpaque", 90],
  roof: ["BuildingElementOpaque", 45],
  ground_floor: ["BuildingElementGround", 180],
};

/** A user's saved fabric presets: one JSON file each (name, family, values, build-ups). */
const FABRIC_PRESETS_DIR = "input/fabric_presets";

/** The build-up a type's new elements take, where the type has one: its Global Settings field. */
const BUILD_UP_OF: Readonly<Partial<Record<FabricRow, { buildUp: BuildUpKey; fieldKey: string }>>> = {
  wall: { buildUp: "wall", fieldKey: "DefaultAssemblyWall" },
  roof: { buildUp: "roof", fieldKey: "DefaultAssemblyRoof" },
  ground_floor: { buildUp: "ground_floor", fieldKey: "DefaultAssemblyGroundFloor" },
};
const ROWS: readonly { key: FabricRow; label: string; buildUp?: BuildUpKey; fieldKey?: string }[] = PRESET_ROWS.map(({ row, heading }) => ({
  key: row, label: heading, ...BUILD_UP_OF[row],
}));

/** The defaults file's values for a row: one per element type it covers, without repeats. */
function fileValues(lookup: DefaultsLookup, row: FabricRow, field: string): number[] {
  const read = (): unknown[] => {
    if (row === "window") return [lookup.getDefaultValueForElementField(field, "BuildingElementTransparent")];
    if (row === "ground_floor") return [lookup.getDefaultValueForElementField(field, "BuildingElementGround")];
    if (row === "party_wall") return [lookup.getDefaultValueForElementField(field, "BuildingElementPartyWall")];
    if (row === "adjacent_wall") return [lookup.getDefaultValueForElementField(field, "BuildingElementAdjacentUnconditionedSpace_Simple")];
    if (row === "internal_wall") return [lookup.getDefaultValueForElementField(field, "BuildingElementAdjacentConditionedSpace")];
    return [lookup.getDefaultValueForElementField(field, "BuildingElementOpaque", row === "door" ? "external_door" : row)];
  };
  return [...new Set(read().flatMap((value) => asNumber(value) ?? []))];
}

const asNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const formatNumber = (value: number | undefined) => (value === undefined ? undefined : String(Math.round(value * 1000) / 1000));
/** How a value reads in the table: the U-value bare, the others named. */
const VALUE_PREFIX: Readonly<Record<string, string>> = { u_value: "", u_value_whole_wall: "whole-wall ", g_value: "g ", thermal_resistance_floor_construction: "R " };

/** A key value's prefix in its cell: the column says U-value, so a party wall's needs none. */
const CELL_PREFIX: Readonly<Record<string, string>> = { g_value: "g ", thermal_resistance_floor_construction: "R " };
/** A row's key values as the table reads them: "U 0.26 · g 0.63", each with every value it has. */
const describeValues = (row: FabricRow, values: Readonly<Record<string, readonly number[]>>) => fabricPresetKeys(row)
  .map((key) => `${key === "u_value" ? "U " : key === "u_value_whole_wall" ? `${VALUE_PREFIX[key]}U ` : VALUE_PREFIX[key]}${(values[key] ?? []).map(formatNumber).join(" / ")}`).join(" · ");
/** One more preset's key values, as lists (`describeValues`). */
const entryValues = (row: FabricRow, entry: TypePreset): Record<string, number[]> => Object.fromEntries(fabricPresetKeys(row)
  .map((key) => [key, asNumber(entry.values[key]) === undefined ? [] : [entry.values[key] as number]]));
/** Where the table counts an element: its type and the preset it follows (none: the type's first). */
const followKey = (row: FabricRow, id: string | null) => `${row}\u0000${id ?? ""}`;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const canonical = (value: unknown): unknown => isObject(value)
  ? Object.fromEntries(Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => [key, canonical(value[key])]))
  : value;
/**
 * Two presets are one preset: by their ids when both have one (a file's id is written when it is
 * first saved), else by name. A colleague's preset of the same name is another preset.
 */
const samePresetIdentity = (a: FabricPreset, b: FabricPreset) => (a.id && b.id ? a.id === b.id : a.name === b.name);
/** Two presets state the same values (key order aside). */
const samePreset = (a: FabricPreset | null, b: FabricPreset | null) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
/** A preset name's file (`presetFileStem`, the one owner); null when the name has no letter or digit. */
const presetPath = (name: string): string | null => {
  const stem = presetFileStem(name);
  return stem ? `${FABRIC_PRESETS_DIR}/${stem}.json` : null;
};

type Change = { id: string; name: string; patch: Partial<Element>; to: string };
/** `listed`: the folder was read, so a preset no file holds is known to be the model's alone. */
type SavedPresets = { presets: { preset: FabricPreset; path: string }[]; problems: string[]; listed?: true };


/**
 * A count in a Fabric table: selecting it closes Global Settings and selects those elements, which
 * the canvas highlights in 2D and 3D and the multi-select panel opens on. Plain text at zero.
 */
export function ShowElementsButton({ ids, label, children }: { ids: readonly string[]; label: string; children: string | number }) {
  const close = use(FabricTabCloseContext);
  const { clearElementSelection, setSelectedElementIds, setSelection } = useGeometryStore(useShallow((state) => ({
    clearElementSelection: state.clearElementSelection,
    setSelectedElementIds: state.setSelectedElementIds,
    setSelection: state.setSelection,
  })));
  if (!ids.length) return <>{children}</>;
  return (
    // Its words then what it does, as its name; the hint shows what it does. The name holds both, so the hint adds
    // no description: a row's or sentence's text stays its shown words.
    <Tooltip tier="hint" content={label}>
    <button
      type="button"
      className="fabric-table__count"
      aria-label={`${children}. ${label}`}
      onClick={() => {
        clearElementSelection();
        setSelectedElementIds([...ids]);
        setSelection({ type: "element", id: ids[0]! });
        close?.();
      }}
    >
      {children}
    </button>
    </Tooltip>
  );
}

/** Where a built-in preset's values come from, where its name alone does not say: its choice's hover line. */
const BUILT_IN_FABRIC_PRESET_SOURCES: Readonly<Record<string, string>> = {
  "AD L 2026 limiting values": "U-values at the limits in Approved Document L 2026 Volume 1, Table 3.1. The floor limit is U 0.18. Vulcan works out a floor's U-value from its layers and shape, so this preset gives the floor R 4.5 m²·K/W. Table 3.1 sets no g-value; Vulcan uses 0.63. For a rooflight at 2.2, choose the preset Rooflight on the rooflight.",
  "FHS notional (walls, roofs, doors, windows)": "Notional U-values for walls, roofs, doors and windows; window g-value from the template. Not notional: floors and ceilings next to unheated space and exposed floors take 0.18, rooflights 1.2.",
};

/** A chosen build-up the loaded library does not hold (a preset saved on another computer): new elements take none. */
const missingBuildUp = (library: { examples: readonly { id: string }[] } | null | undefined, ids: CreationDefaultAssemblyIds, buildUp: BuildUpKey) =>
  !!library && !!ids[buildUp] && !library.examples.some((example) => example.id === ids[buildUp]);

/** The targets each preset family is for, as the target picker names them. */
const FAMILY_NAMES: Readonly<Record<FabricPreset["family"], string>> = { fhs: "HEM:FHS", epc: "HEM:EPC new build" };

/** Why a build-up cell is red: the model names a build-up the assembly library does not hold. */
const MISSING_BUILD_UP = "Missing from your assembly library: new elements take no build-up. Choose one from your library.";

/** What a table edit changes: the model, not a preset file. */
const CHANGED_IN_MODEL = "Changed in this model only. Click Save fabric preset… to use the change in other models.";

/** A type's first preset that states no key value: elements get none from it. */
const GIVES_NONE = "This preset gives no fabric values. Enter them in this row, or click Add from library…";
/** The same preset with a build-up chosen: its elements hold the build-up's values (`bareTaking`), the rest is for the row. */
const GIVES_BUILD_UP = "This preset gives no fabric values. Its elements take their values from the build-up. Enter the other values in this row.";

const builtIn = (item: FabricPreset) => builtInFabricPresets().includes(item);

/** A value cell: edited in place, committed on Enter or on leaving the field. */
function ValueInput({ label, value, onCommit }: { label: string; value: string; onCommit: (text: string) => void }) {
  return (
    <input
      className="fabric-table__value"
      type="text"
      inputMode="decimal"
      aria-label={label}
      defaultValue={value}
      placeholder="—"
      onBlur={(event) => { if (event.currentTarget.value.trim() !== value) onCommit(event.currentTarget.value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { event.currentTarget.value = value; event.currentTarget.blur(); }
      }}
    />
  );
}

/** The preview of "Apply to all elements…": which elements' own values it replaces. */
/** A preset's more presets, with the version they need; nothing when there are none. */
const morePresets = (presets: readonly TypePreset[] | undefined) => (presets?.length ? { version: FABRIC_PRESET_VERSION, presets } : {});

type TableRow = (typeof ROWS)[number];

/**
 * The elements that use a preset the model does not have: the run stops for them (E073). The count
 * selects them; Use the first preset gives each its type's first preset, in one undo step.
 */
function MissingPresetsLine({ elements }: { elements: readonly Element[] }) {
  const store = useGeometryStoreApi();
  if (!elements.length) return null;
  const useFirst = () => giveFirstPreset(store, elements.map((element) => element.id), "fabric");
  return (
    <p className="fabric-table__help fabric-table__help--error">
      <ShowElementsButton ids={elements.map((element) => element.id)} label="Show these elements on the drawing">
        {elements.length === 1 ? "1 element" : `${elements.length} elements`}
      </ShowElementsButton>
      {` ${elements.length === 1 ? "uses" : "use"} a preset that this model does not have for its type, so the model cannot run. `}
      <button type="button" className="btn btn-secondary btn-small" onClick={useFirst}>Use the first preset</button>
    </p>
  );
}

/**
 * The preset each element follows (its type's first, or one more of the type), and the elements
 * whose preset is not known: the run stops for them (E073). With no preset in the model
 * (`noPreset`), an element that names one follows a preset the model does not have.
 */
function usePresetFollowing(byRow: ReadonlyMap<FabricRow, Element[]>, preset: FabricPreset | null, noPreset: boolean) {
  return useMemo(() => {
    const counted = new Map<string, Element[]>();
    const missing: Element[] = [];
    for (const [row, elements] of byRow) {
      for (const element of elements) {
        const named = (element.extra_json as Record<string, unknown> | undefined)?.[PRESET_ID_KEY];
        const followed = preset ? followedPreset(element, preset) : undefined;
        if (followed?.missing || (noPreset && typeof named === "string" && named.trim())) {
          missing.push(element);
          continue;
        }
        const key = followKey(row, followed?.id ?? null);
        counted.set(key, [...(counted.get(key) ?? []), element]);
      }
    }
    return { counted, missing };
  }, [byRow, preset, noPreset]);
}

/** A preset's Used by cell: the elements that use it, and those with values of their own; `children` below. */
function UsedByCell({ elements, label, children }: { elements: readonly Element[]; label: string; children?: ReactNode }) {
  const { arealHeatCapacity } = useTargetRules();
  // A build-up's values are its layers', not typed ones; an element with a build-up and a value typed over it is in both.
  const layered = elements.filter((element) => (element.extra_json as Record<string, unknown> | undefined)?.vulcan_assembly_v1);
  const typed = elements.filter((element) => {
    const fromBuildUp = assemblySourceValuesFor(element, arealHeatCapacity);
    return ownFabricKeys(element).some((key) => key !== "vulcan_assembly_v1"
      && !isBuildUpValue(ownValue(element, key), fromBuildUp, key));
  });
  const note = (ids: readonly Element[], text: string) => ids.length ? (
    <span className="fabric-table__note"> · <ShowElementsButton ids={ids.map((element) => element.id)} label="Show these elements on the drawing">{`${ids.length} ${text}`}</ShowElementsButton></span>
  ) : null;
  return (
    <td>
      <ShowElementsButton ids={elements.map((element) => element.id)} label={label}>{elements.length}</ShowElementsButton>
      {note(layered, "with a build-up")}
      {note(typed, "with own values")}
      {children}
    </td>
  );
}

/**
 * A preset's build-up, from the assembly library: the one a new element drawn with it takes. A type's
 * first preset's is the type's (`creationDefaultAssemblyIds`); another preset's is its own (`value`,
 * `onPick`). Null for a type with none.
 */
function BuildUpPicker({ row, own, onPickFirst }: { row: TableRow; own?: { value: string | undefined; onPick: (id: string | undefined) => void; name: string }; onPickFirst?: (id: string | undefined) => void }) {
  const { ids, library } = useGeometryStore(useShallow((state) => ({ ids: state.creationDefaultAssemblyIds, library: state.bundledAssemblyLibrary })));
  const buildUp = row.buildUp;
  if (!buildUp) return null;
  const value = own ? own.value : ids[buildUp];
  const missing = missingBuildUp(library, { [buildUp]: value }, buildUp);
  return (
    <span
        className={`fabric-table__dropdown${missing ? " fabric-table__dropdown--missing" : ""}`}
        data-field-key={row.fieldKey}
        title={missing ? MISSING_BUILD_UP : undefined}
        aria-description={missing ? MISSING_BUILD_UP : undefined}
      >
        <AssemblyLibraryPicker
          library={library}
          elementType={buildUp}
          figure={(example: AssemblyExample) => (library ? libraryRowFigure(example, library, ...BUILD_UP_CONTEXT[buildUp]) : null)}
          value={value ?? ""}
          placeholder="None"
          none
          triggerVariant="standard"
          triggerSize="sm"
          menuZIndex={13000}
          aria-label={own ? `Build-up, ${own.name}` : `Build-up, ${row.label}`}
          onPick={(picked) => (own ? own.onPick(picked?.id) : onPickFirst?.(picked?.id))}
        />
      </span>
  );
}

/**
 * A fabric preset picked in Add from library…, with every other preset the model holds: elements that use
 * them keep them (the choice's own come first; `none` stands for the file's values). A string when
 * the choice has a preset of the same type and name as one of the model's: nothing is changed.
 */
function keepModelPresets(item: FabricPreset | null, model: FabricPreset | null, none: FabricPreset): FabricPreset | null | string {
  const own = item?.presets ?? [];
  const kept = (model?.presets ?? []).filter((entry) => !own.some((other) => other.id === entry.id));
  if (!kept.length) return item;
  const clash = kept.find((entry) => own.some((other) => other.row === entry.row && other.name === entry.name));
  if (clash) return `Not changed: this model and ${item!.name} each have a preset named ${clash.name} for ${rowInfo(clash.row).plural}. Change the name in the preset file, then choose it again.`;
  return { ...(item ?? none), ...morePresets([...own, ...kept]) };
}

/**
 * The model's first presets a newly chosen fabric preset (`item`; null for the defaults file)
 * replaces, as more presets of their type: each keeps its name, values and build-up. Left out: a type
 * the model's preset states nothing for (the defaults file's own values), one the choice states the
 * same values for, and one whose name a preset of the type already has.
 */
function formerFirstPresets(model: FabricPreset | null, item: FabricPreset | null, buildUps: CreationDefaultAssemblyIds): TypePreset[] {
  if (!model) return [];
  return ROWS.flatMap((row) => {
    const values = model.values[row.key];
    if (!values || !Object.keys(values).length || JSON.stringify(canonical(values)) === JSON.stringify(canonical(item?.values[row.key] ?? {}))) return [];
    if ([...(item?.presets ?? []), ...(model.presets ?? [])].some((entry) => entry.row === row.key && samePresetName(entry.name, model.name))) return [];
    const buildUp = row.buildUp ? buildUps[row.buildUp] : undefined;
    return [{ id: crypto.randomUUID(), row: row.key, name: model.name, values: { ...values }, ...(buildUp ? { buildUp } : {}) }];
  });
}

function ApplyPreview({ preview, onApply, onClose }: { preview: readonly Change[]; onApply: () => void; onClose: () => void }) {
  return (
    <section className="fabric-table__preview" aria-label="Apply to all elements">
      {preview.length ? (
        <>
          <p className="fabric-table__help">This replaces the own values of {preview.length === 1 ? "this element" : `these ${preview.length} elements`}:</p>
          <ul>
            {preview.map((change) => <li key={change.id}>{change.name}: {change.to}</li>)}
          </ul>
          <div className="fabric-table__actions">
            <button type="button" className="btn btn-primary btn-small" onClick={onApply}>Apply</button>
            <button type="button" className="btn btn-secondary btn-small" onClick={onClose}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="fabric-table__help">Every element already follows this table.</p>
          <div className="fabric-table__actions">
            <button type="button" className="btn btn-secondary btn-small" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * The Fabric tab body for targets with fabric values: the dwelling's presets, grouped by
 * construction type (each type's first preset, then its more), each with the elements that use
 * it, its key values and the build-up new elements take. A name opens its row, with every field
 * its type can hold. + Add preset adds one; Add from library… takes a fabric preset (each type's
 * first preset) or one preset from a file. The model stores the presets once; the converter gives
 * each element the values it does not state itself. "Apply to all elements…" clears the elements'
 * own fabric values, after a preview.
 */
type SavedCopy = { preset: FabricPreset; path: string };

const presetText = (item: FabricPreset) => `${JSON.stringify(item, null, 2)}\n`;

/** The name Save fabric preset… asks for; null when cancelled, a built-in's name, or a file the user keeps. */
async function askPresetName(port: GeometryWorkspaceResourcePort, initial: string, saved: readonly SavedCopy[]): Promise<string | null> {
  const name = (await askText({ title: "Save fabric preset", message: "Vulcan saves the dwelling's presets under this name.", label: "Name", initial, answer: "Save" }))?.trim();
  if (!name) return null;
  const refuse = (message: string) => {
    showNotice(message, { at: "fabric", error: true });
    return null;
  };
  if (builtInFabricPresets().some((item) => samePresetName(item.name, name))) return refuse(libraryPresetNameMessage(name));
  const path = presetPath(name);
  if (!path) return refuse(presetNameNoLettersMessage);
  // A name is one preset: a saved preset with this name in another file is not replaced here.
  if (saved.some((item) => samePresetName(item.preset.name, name) && item.path !== path)) return refuse(presetNameExistsMessage(name));
  if (!await port.exists(path)) return name;
  // The file holds a preset with another name ("Plot 7-8" for "Plot 7/8"): never replace it.
  const other = await readPresetLabel(port, path);
  if (other !== null && !samePresetName(other, name)) return refuse(presetSameFileMessage(name, other));
  return await ask({ title: "Replace preset", message: `A fabric preset named "${name}" exists. Replace it?`, answer: "Replace", danger: true }) ? name : null;
}

/**
 * Renames a saved preset and its file. Returns the renamed preset (with `problem` when the old file
 * stays too), why not, or null for no change.
 */
async function renamePresetFile(port: GeometryWorkspaceResourcePort, from: SavedCopy, name: string, taken: ReadonlySet<string>): Promise<{ copy: SavedCopy; problem?: string } | string | null> {
  if (!name || name === from.preset.name) return null;
  const path = presetPath(name);
  if (!path) return `Not renamed: ${presetNameNoLettersMessage}`;
  if ([...taken].some((other) => samePresetName(other, name) && !samePresetName(other, from.preset.name))) return `Not renamed: a preset named "${name}" exists.`;
  if (path !== from.path && await port.exists(path)) {
    const other = await readPresetLabel(port, path);
    return `Not renamed: ${other !== null && !samePresetName(other, name) ? presetSameFileMessage(name, other) : `a preset named "${name}" exists.`}`;
  }
  const copy = { preset: { ...from.preset, name }, path };
  try {
    await port.writeText(path, presetText(copy.preset));
  } catch (error: unknown) {
    return `Not renamed: ${presetFailureReason(error, "Vulcan could not rename the file. Try again")}.`;
  }
  if (path === from.path) return { copy };
  try {
    await port.removeFile(from.path);
    return { copy };
  } catch {
    return { copy, problem: `Renamed to ${name}, but the file ${from.path.split("/").pop()} stays as well: both files exist.` };
  }
}

/** Where saved models are; `draft_model` is the model not yet saved. */
const SAVED_MODELS_DIR = "input/base_models";

/** How many saved models hold the preset `name` (each holds its own copy), and how many could not be read. */
async function savedModelsUsing(port: GeometryWorkspaceResourcePort, preset: FabricPreset): Promise<{ count: number; unread: number }> {
  let entries: Awaited<ReturnType<GeometryWorkspaceResourcePort["list"]>>;
  try {
    entries = await port.list(SAVED_MODELS_DIR, { withKind: true });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "NotFoundError") return { count: 0, unread: 0 };
    throw error;
  }
  const files = entries.flatMap((entry) => {
    const file = typeof entry === "string" ? entry : entry.kind === "file" ? entry.name : "";
    return file.endsWith(".csv") && file !== "draft_model.csv" ? [`${SAVED_MODELS_DIR}/${file}`] : [];
  });
  const uses = await Promise.all(files.map(async (path) => {
    try {
      const text = csvMetadataValue(await port.readText(path), "FabricPreset");
      if (!text) return false;
      const stored = JSON.parse(text) as { name?: unknown; id?: unknown };
      return typeof stored.name === "string" && samePresetIdentity({ ...preset, name: stored.name, id: typeof stored.id === "string" ? stored.id : undefined }, preset);
    } catch {
      return null;
    }
  }));
  return { count: uses.filter((use) => use === true).length, unread: uses.filter((use) => use === null).length };
}

/** The confirm text of Delete: what the delete changes, and what it does not. */
function deleteQuestion(name: string, { count, unread }: { count: number; unread: number }): string {
  const use = count === 0 ? "No saved model uses it."
    : count === 1 ? "1 saved model uses it. It keeps its fabric values."
    : `${count} saved models use it. They keep their fabric values.`;
  const notRead = unread === 0 ? "" : ` Vulcan could not read ${unread === 1 ? "1 saved model" : `${unread} saved models`}.`;
  return `Delete the fabric preset "${name}"? ${use}${notRead}`;
}

/**
 * Rename and ✕ (delete) on a row of the user's own fabric preset in Add from library…. A model holds its own
 * copy of its preset, so neither changes a saved model; the open model takes a new name.
 */
function OwnPresetActions({ port, item, taken, reload }: {
  port: GeometryWorkspaceResourcePort;
  item: SavedCopy;
  taken: () => ReadonlySet<string>;
  reload: () => void;
}) {
  const store = useGeometryStoreApi();
  const [renaming, setRenaming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = item.preset.name;
  const rename = async (raw: string) => {
    setRenaming(false);
    const result = await renamePresetFile(port, item, raw.trim(), taken());
    setProblem(typeof result === "string" ? result : result?.problem ?? null);
    if (result === null || typeof result === "string") return;
    // The open model takes the new name only: its values stay its own (they may differ from the file).
    const current = store.getState().fabricPreset;
    if (current && samePresetIdentity(current, item.preset)) store.getState().setFabricPreset({ ...current, name: result.copy.preset.name });
    reload();
  };
  const remove = async () => {
    try {
      if (!await ask({ title: "Delete fabric preset", message: deleteQuestion(name, await savedModelsUsing(port, item.preset)), answer: "Delete", danger: true })) return;
      await port.removeFile(item.path);
      setProblem(null);
    } catch (error: unknown) {
      setProblem(`Not deleted: ${presetFailureReason(error, "Vulcan could not delete the file. Try again")}.`);
    }
    reload();
  };
  return (
    <span className="fabric-source__actions">
      {renaming ? (
        <input
          ref={(input) => input?.focus()}
          className="fabric-table__value fabric-source__rename"
          aria-label={`New name of ${name}`}
          defaultValue={name}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.currentTarget.value = name;
              event.currentTarget.blur();
            }
          }}
          onBlur={(event) => void rename(event.currentTarget.value)}
        />
      ) : (
        <>
          <button type="button" className="btn btn-ghost btn-sm" aria-label={`Rename ${name}`} onClick={() => setRenaming(true)}>Rename</button>
          <Tooltip tier="hint"><button type="button" className="btn btn-ghost btn-sm" aria-label={`Delete ${name}`} onClick={() => void remove()}>✕</button></Tooltip>
        </>
      )}
      {problem ? <span className="fabric-table__help fabric-table__help--error" role="alert">{problem}</span> : null}
    </span>
  );
}

/**
 * The user's saved presets with their files, and a reason line for each file left out: one that
 * cannot be read, is not a valid preset, has a library preset's name, or has a name already listed.
 */
async function loadSavedPresets(workspaceResourcePort: GeometryWorkspaceResourcePort): Promise<SavedPresets> {
  // A missing folder holds no presets; any other failure to list it is a problem, and nothing is listed.
  let entries: Awaited<ReturnType<GeometryWorkspaceResourcePort["list"]>>;
  try {
    entries = await workspaceResourcePort.list(FABRIC_PRESETS_DIR);
  } catch (error: unknown) {
    if ((error as { name?: unknown } | null)?.name === "NotFoundError") return { presets: [], problems: [], listed: true };
    return { presets: [], problems: [`Vulcan could not list your saved fabric presets: ${presetFailureReason(error, "the folder did not open. Try again")}.`] };
  }
  const names = entries.flatMap((entry) => {
    const name = typeof entry === "string" ? entry : entry.name;
    return name.endsWith(".json") ? [name] : [];
  }).sort();
  // What is wrong with the file, as the converter's check says it; any other failure is in the console.
  const reason = (error: unknown) => {
    if (error instanceof FabricPresetFileError) return ` ${error.message}`;
    console.error('[FabricPresets]', error);
    return '';
  };
  const read = await Promise.all(names.map(async (name): Promise<{ path: string; preset?: FabricPreset; problem?: string }> => {
    const path = `${FABRIC_PRESETS_DIR}/${name}`;
    let text: string;
    try {
      text = await workspaceResourcePort.readText(path);
    } catch (error: unknown) {
      // A cloud-only file that does not download, say: not the same as a file that is not a preset.
      console.warn(`[FabricPresets] Could not read ${path}`, error);
      return { path, problem: presetFileNotReadMessage(name) };
    }
    try {
      return { path, preset: parseFabricPreset(text) };
    } catch (error: unknown) {
      return { path, problem: `Left out, ${name} is not a valid preset.${reason(error)}` };
    }
  }));
  // A preset's name and its id each stand for one file: a second file with a name or an id already
  // listed (a copy made by hand, or a cloud conflict copy) is left out.
  const byName = new Map<string, string>();
  const byId = new Map<string, string>();
  const presets: SavedPresets["presets"] = [];
  const problems: string[] = [];
  // The file named for the preset (`presetPath`) keeps the name; another copy is the one left out.
  const canonicalFirst = [...read].sort((a, b) => Number(!!b.preset && presetPath(b.preset.name) === b.path) - Number(!!a.preset && presetPath(a.preset.name) === a.path));
  for (const item of canonicalFirst) {
    if (item.problem) problems.push(item.problem);
    if (!item.preset) continue;
    // A built-in's name is the built-in's: a file with that name would be a second row of one name.
    if (builtInFabricPresets().some((builtInPreset) => samePresetName(builtInPreset.name, item.preset!.name))) {
      problems.push(`Left out, ${item.path.split("/").pop()} has the name of a library preset. Rename or delete the file in the input/fabric_presets folder.`);
      continue;
    }
    const { id } = item.preset;
    const first = byName.get(item.preset.name);
    const sameId = id ? byId.get(id) : undefined;
    if (first) problems.push(`Left out, ${item.path.split("/").pop()} has the same preset name as ${first.split("/").pop()}. Rename or delete one of the files in the input/fabric_presets folder.`);
    else if (sameId) problems.push(`Left out, ${item.path.split("/").pop()} is a copy of ${sameId.split("/").pop()}: it has the same id. Delete one of the files in the input/fabric_presets folder.`);
    else {
      byName.set(item.preset.name, item.path);
      if (id) byId.set(id, item.path);
      presets.push({ preset: item.preset, path: item.path });
    }
  }
  return { presets, problems, listed: true };
}

type FabricTableProps = {
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** The family the target takes (`fabricPresetFamily`); none under construction bands, where the table does not show. */
  family: FabricPreset["family"] | undefined;
  /** The defaults file's name: the name of each type's first preset while the model has none. */
  fileLabel: string;
};

/** The converter owns the presets: a host without its rules says so here, until they arrive or with why they could not. */
export function FabricTable(props: FabricTableProps) {
  const rulesVersion = useFabricPresetRulesVersion();
  if (!hasFabricPresetRules()) {
    const failure = fabricPresetRulesFailure();
    if (failure) return <p className="fabric-table__help" role="alert">Fabric presets could not load. {failure}</p>;
    return <p className="fabric-table__help">Fabric presets are not available. Reload the page. A preset in the model is still used when you run it.</p>;
  }
  const { family, ...rest } = props;
  if (!family) return null;
  return <FabricPresetTable key={rulesVersion} {...rest} family={family} />;
}

/**
 * The model's preset and the one the table uses. A preset that is not valid is not used (the
 * converter refuses it, E068): the table shows the file's values. One opened before the rules
 * arrived is checked here. A preset for the other family (FHS on HEM:EPC, say) waits unused.
 */
function useModelPreset(family: FabricPreset["family"]) {
  const { storedPreset, unusable } = useGeometryStore(useShallow((state) => ({ storedPreset: state.fabricPreset, unusable: state.fabricPresetUnusable })));
  const presetProblem = useMemo(
    () => unusable?.problem ?? (storedPreset ? fabricPresetProblem(storedPreset) : undefined),
    [storedPreset, unusable],
  );
  const preset = !presetProblem && storedPreset?.family === family ? storedPreset : null;
  return { storedPreset, unusable, presetProblem, preset };
}

/** A preset row's key: its type and id (none for the type's first). */
const entryKey = (entry: Pick<PresetEntry, "row" | "id">) => `${entry.row}\u0000${entry.id ?? ""}`;

/**
 * A menu under its button, in the tab: closes on a choice, a click outside or Escape. `children`
 * gets `close`.
 */
function Menu({ label, className, children }: { label: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div ref={ref} className={`fabric-menu${className ? ` ${className}` : ""}`}>
      <button type="button" className="btn btn-secondary btn-small" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((value) => !value)}>{label}</button>
      {open ? <div className="fabric-menu__panel" role="menu" aria-label={label}>{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

/** A number in the open row: committed on Enter or on leaving the field; blank takes it out of the preset. */
function NumberField({ label, value, placeholder, unit, onCommit, inputRef }: {
  label: string;
  value: number | undefined;
  placeholder: string;
  unit?: string;
  onCommit: (text: string) => void;
  inputRef?: (input: HTMLInputElement | null) => void;
}) {
  const text = formatNumber(value) ?? "";
  return (
    <span className="fabric-preset-field__control fabric-preset-field__number">
      <input
        key={text}
        ref={inputRef}
        className="standard-input standard-input-sm"
        type="text"
        inputMode="decimal"
        aria-label={label}
        defaultValue={text}
        placeholder={placeholder}
        onBlur={(event) => { if (event.currentTarget.value.trim() !== text) onCommit(event.currentTarget.value); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") { event.currentTarget.value = text; event.currentTarget.blur(); }
        }}
      />
      {unit ? <span className="fabric-preset-field__unit">{unit}</span> : null}
    </span>
  );
}

/** The element type each kind of preset is for: its fields take that type's help and units. */
const TYPE_OF_KIND: Readonly<Record<PresetKind, Element["type"]>> = {
  wall: "BuildingElementOpaque", roof: "BuildingElementOpaque", door: "BuildingElementOpaque", window: "BuildingElementTransparent",
  party_wall: "BuildingElementPartyWall", adjacent_wall: "BuildingElementAdjacentUnconditionedSpace_Simple",
  internal_wall: "BuildingElementAdjacentConditionedSpace", ground_floor: "BuildingElementGround", pv: "OnSiteGeneration",
};
const NOT_STATED = "Not stated";
const COLOURS = ["Light", "Intermediate", "Dark"];

/** A list a preset holds (shading, the part that opens, blinds or curtains), in words. */
function listWords(key: string, value: unknown): string {
  if (!Array.isArray(value)) return "Stated";
  if (key === "shading") {
    return value.map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type.replace(/_/g, " ") : "shading";
      const depth = typeof record.depth === "number" ? ` ${formatNumber(record.depth)} m` : "";
      return `${type[0]!.toUpperCase()}${type.slice(1)}${depth}`;
    }).join(" · ");
  }
  if (key === "window_sections") return value.length === 1 ? "1 part" : `${value.length} parts`;
  return value.length === 1 ? "1 stated" : `${value.length} stated`;
}

/**
 * One field of an open preset row, with the element editor's label and its control: a number, a
 * choice, or a list in words with Clear (a list is saved from an element: Save as preset…, ↻).
 * Blank, the field reads "Not stated": the preset does not hold it.
 */
function PresetFieldRow({ kind, field, value, placeholder, prefix, onChange }: {
  kind: PresetKind;
  field: PresetField;
  value: unknown;
  /** The defaults file's value of a type's first preset, shown where it states none. */
  placeholder?: string;
  /** The preset's name, for the control's accessible name. */
  prefix: string;
  onChange: (value: unknown) => void;
}) {
  const schemaPort = useGeometrySchemaPort();
  const label = presetFieldLabel(field.key, kind);
  const presentation = resolveFieldPresentation({
    mode: targetSchemaMode(schemaPort), propertyKey: field.key, elementType: TYPE_OF_KIND[kind], label,
    opaqueFabricVariant: kind === "door" ? "external_door" : kind === "wall" || kind === "roof" ? kind : undefined,
  }, schemaPort);
  // The part's width is a share of the window: the element editor shows it in %.
  const percent = field.key === WIDTH_FRACTION_KEY;
  const unit = percent ? "%" : fieldUnitForAdornment(presentation);
  const aria = `${prefix} ${label}`;
  const choice = (options: readonly { value: string; label: string }[]) => (
    <StandardDropdown
      aria-label={aria}
      value={typeof value === "string" ? value : ""}
      onChange={(next) => onChange(next === "" ? undefined : next)}
      options={[{ value: "", label: NOT_STATED }, ...options]}
      placeholder={NOT_STATED}
      size="sm"
      variant="ghost"
    />
  );
  let control: ReactNode;
  if (field.key === "colour") control = choice(COLOURS.map((item) => ({ value: item, label: item })));
  else if (field.key === "areal_heat_capacity") {
    control = typeof value === "number"
      ? <NumberField label={aria} value={value} placeholder={NOT_STATED} unit="J/m²·K" onCommit={(text) => onChange(text.trim() === "" ? undefined : Number(text.trim()))} />
      : choice(AREAL_HEAT_CAPACITY_ENUM.map((item) => ({ value: item, label: item })));
  } else if (field.key === "mass_distribution_class") control = choice(MASS_DISTRIBUTION_CLASS_ENUM.map((item) => ({ value: item, label: MASS_CLASS_LABELS[item] })));
  else if (field.key === "party_wall_cavity_type") control = choice(PARTY_WALL_PRESET_CAVITY_OPTIONS);
  else if (field.key === "party_wall_lining_type") control = choice(PARTY_WALL_LINING_OPTIONS);
  else if (field.key === "treatment" || field.key === "window_sections" || field.key === "shading") {
    control = (
      <span className="fabric-preset-field__control fabric-preset-field__list">
        {value === undefined ? <span className="fabric-table__note">{NOT_STATED}</span> : <span>{listWords(field.key, value)}</span>}
        {value === undefined ? null : <button type="button" className="field-source-note__link" aria-label={`Clear ${aria}`} onClick={() => onChange(undefined)}>Clear</button>}
      </span>
    );
  } else {
    control = (
      <NumberField
        label={aria}
        value={percent && typeof value === "number" ? value * 100 : asNumber(value)}
        placeholder={placeholder ?? NOT_STATED}
        unit={unit === "fraction" ? undefined : unit}
        onCommit={(text) => onChange(text.trim() === "" ? undefined : Number(text.trim()) / (percent ? 100 : 1))}
      />
    );
  }
  return (
    <div className="fabric-preset-field">
      <span className="fabric-preset-field__label"><FieldHelpWords presentation={presentation} words={label} /></span>
      {control}
    </div>
  );
}

/** The heading of the values a new element takes once: "Copied when a window takes this preset". */
const copiedHeading = (row: FabricRow, first: boolean) => {
  const one = rowInfo(row).one;
  const article = /^[aeiou]/.test(one) ? "an" : "a";
  // A type's first preset gives its build-up to each new element drawn; another preset gives its own
  // to an element drawn with it; a window or door takes the rest when it takes the preset.
  if (first) return `Copied when ${article} ${one} is drawn`;
  return BUILD_UP_OF[row] ? `Copied when ${article} ${one} is drawn with this preset` : `Copied when ${article} ${one} takes this preset`;
};

/**
 * A preset's row, open: its name (a type's first preset takes the model's preset name), every
 * field its type can hold under "Elements follow these" and the values a new element takes once,
 * the file it is saved in, and Remove (not on a type's first preset, which elements fall back to).
 */
function PresetEditor({ entry, defaults, onValue, onCopied, onRename, onRemove, buildUp }: {
  entry: PresetEntry;
  /** The defaults file's values of a type's first preset. */
  defaults: Readonly<Record<string, number>>;
  onValue: (key: string, value: unknown) => void;
  onCopied: (key: string, value: unknown) => void;
  onRename: (name: string) => void;
  onRemove: (() => void) | null;
  buildUp: ReactNode;
}) {
  const kind = entry.row as PresetKind;
  const { followed, copied } = presetFieldsOf(kind, entry.values);
  const copiedShown = copied.filter((field) => field.key !== "vulcan_assembly_v1");
  // The build-up a new element drawn with the preset takes.
  const hasBuildUp = !!BUILD_UP_OF[entry.row];
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <section className="fabric-preset-editor" aria-label={`${entry.name}, open`}>
      <div className="fabric-preset-field">
        <span className="fabric-preset-field__label">Name</span>
        {entry.id === null ? (
          <span className="fabric-preset-field__control">{entry.name}</span>
        ) : (
          <span className="fabric-preset-field__control">
            <input
              ref={nameRef}
              key={entry.name}
              className="standard-input standard-input-sm"
              aria-label={`Name of ${entry.name}`}
              defaultValue={entry.name}
              onBlur={(event) => { if (event.currentTarget.value.trim() !== entry.name) onRename(event.currentTarget.value.trim()); }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") { event.currentTarget.value = entry.name; event.currentTarget.blur(); }
              }}
            />
          </span>
        )}
      </div>
      <div className="fabric-preset-editor__subhead">Elements follow these</div>
      <p className="fabric-preset-editor__note">A value not stated is not in the preset: each element keeps its own value, or the default.</p>
      {/* The converter takes these as the whole construction's (`construction_basis` full, `fabric_preset.rs`). */}
      {entry.row === "internal_wall" ? <p className="fabric-preset-editor__note">The U-value and the heat capacity number are for the whole wall, not for half of it.</p> : null}
      {followed.map((field) => (
        <PresetFieldRow
          key={field.key}
          kind={kind}
          field={field}
          value={entry.values[field.key]}
          placeholder={entry.id === null && defaults[field.key] !== undefined ? formatNumber(defaults[field.key]) : undefined}
          prefix={entry.name}
          onChange={(value) => onValue(field.key, value)}
        />
      ))}
      {(entry.id !== null && copiedShown.length) || hasBuildUp ? <div className="fabric-preset-editor__subhead">{copiedHeading(entry.row, entry.id === null)}</div> : null}
      {hasBuildUp ? (
        <div className="fabric-preset-field">
          <span className="fabric-preset-field__label">{presetFieldLabel("vulcan_assembly_v1")}</span>
          <span className="fabric-preset-field__control">{buildUp}</span>
        </div>
      ) : null}
      {entry.id === null ? null : copiedShown.map((field) => (
        <PresetFieldRow key={field.key} kind={kind} field={field} value={entry.copied?.[field.key]} prefix={entry.name} onChange={(value) => onCopied(field.key, value)} />
      ))}
      <div className="fabric-preset-editor__footer">
        <span className="fabric-table__note">
          {entry.file ? `Saved as ${entry.file} in your presets folder` : entry.id === null ? "Save fabric preset… saves it with the dwelling's other presets." : "Saved in this model only. It has no file."}
        </span>
        {onRemove ? <button type="button" className="btn btn-secondary btn-small" onClick={onRemove}>Remove</button> : null}
      </div>
    </section>
  );
}


/**
 * Save fabric preset…: saves the dwelling's presets as a preset of the user's, under a name the
 * user gives, and returns it for the model to take; null when no name was given. The file keeps the
 * id of the preset it replaces, else takes a new one. A named preset saves what it states, so a
 * partial one stays partial; the defaults file's own values, changed here or not, save in full
 * (`table`), as the table shows them.
 */
async function saveFabricPresetFile(
  port: GeometryWorkspaceResourcePort,
  saved: readonly SavedCopy[],
  preset: FabricPreset | null,
  base: PresetBase,
  buildUps: CreationDefaultAssemblyIds | undefined,
  table: FabricPreset["values"],
): Promise<FabricPreset | null> {
  const own = preset ? saved.find((item) => samePresetIdentity(item.preset, preset)) : undefined;
  const name = await askPresetName(port, own?.preset.name ?? `${preset?.name ?? base.name} copy`, saved);
  if (!name) return null;
  const path = presetPath(name)!;
  const replaced = saved.find((item) => item.path === path)?.preset;
  const id = replaced?.id ?? (preset && samePresetName(preset.name, name) ? preset.id : undefined) ?? crypto.randomUUID();
  const namedAsFile = !!preset && preset.name === base.name && !own;
  const copy: FabricPreset = {
    version: FABRIC_PRESET_VERSION, name, id, family: base.family,
    // The defaults file's own values in full, with every other value the first presets hold here (a colour, say).
    values: !preset ? table : namedAsFile ? withRowsOf(table, preset.values) : preset.values,
    ...(buildUps ? { buildUps } : {}), ...morePresets(preset?.presets),
  };
  await port.ensureDirectory(FABRIC_PRESETS_DIR);
  await port.writeText(path, presetText(copy));
  return copy;
}

/** Each type's values from `table`, with those `own` states over them. */
const withRowsOf = (table: FabricPreset["values"], own: FabricPreset["values"]): FabricPreset["values"] => Object.fromEntries(
  [...new Set([...Object.keys(table), ...Object.keys(own)])].map((row) => [row, { ...table[row as FabricRow], ...own[row as FabricRow] }]),
);

/** The open row: one at a time. "Edit <preset>…" and a "from <preset>" tag ask for one. */
function useOpenRow() {
  const [openKey, setOpenKey] = useState<string | null>(() => {
    const requested = fabricPresetRowRequest(true);
    return requested ? entryKey({ row: requested.row as FabricRow, id: requested.id }) : null;
  });
  useEffect(() => subscribeFabricPresetRowRequests(() => {
    const request = fabricPresetRowRequest(true);
    if (request) setOpenKey(entryKey({ row: request.row as FabricRow, id: request.id }));
  }), []);
  return [openKey, setOpenKey] as const;
}

/** The user's saved fabric presets and the preset files (library and the user's), each with the files left out. */
function usePresetLibrary(port: GeometryWorkspaceResourcePort) {
  const ready = port.availability === "available";
  const [saved, setSaved] = useState<SavedPresets>({ presets: [], problems: [] });
  const [presetFiles, setPresetFiles] = useState<{ files: PresetFile[]; problems: string[] }>({ files: [], problems: [] });
  const loadSaved = useCallback(
    async (): Promise<SavedPresets> => (ready ? loadSavedPresets(port) : { presets: [], problems: [] }),
    [ready, port],
  );
  const loadFiles = useCallback(async () => (ready ? loadPresetFiles(port) : { files: [], problems: [] }), [ready, port]);
  useEffect(() => {
    let cancelled = false;
    void loadSaved().then((result) => { if (!cancelled) setSaved(result); });
    void loadFiles().then((result) => { if (!cancelled) setPresetFiles(result); });
    return () => { cancelled = true; };
  }, [loadFiles, loadSaved]);
  return { saved, setSaved, loadSaved, presetFiles, reloadFiles: () => void loadFiles().then(setPresetFiles) };
}

type RowValues = ReadonlyMap<FabricRow, Readonly<Record<string, readonly number[]>>>;

/** The defaults file's own values of a type, for the first preset's open row. */
const fileDefaults = (lookup: DefaultsLookup, row: FabricRow): Record<string, number> => Object.fromEntries(fabricPresetKeys(row).flatMap((key) => {
  const list = fileValues(lookup, row, key);
  return list.length === 1 ? [[key, list[0]!]] : [];
}));

/** The table as preset values (one value per key): what a fabric preset saved from the defaults file holds. */
const tableValues = (values: RowValues): FabricPreset["values"] => Object.fromEntries(ROWS.flatMap((row) => {
  const rowValues = Object.fromEntries(fabricPresetKeys(row.key).flatMap((key) => {
    const list = values.get(row.key)![key]!;
    return list.length === 1 ? [[key, list[0]!]] : [];
  }));
  return Object.keys(rowValues).length ? [[row.key, rowValues]] : [];
}));

/**
 * What "Apply to all" changes: the elements with fabric values of their own lose them, so they
 * take the values of the preset each follows (the type's first: the preset's, else the file's).
 */
function applyChanges(
  values: RowValues,
  entriesOf: (row: FabricRow) => TypePreset[],
  followers: (row: FabricRow, id: string | null) => Element[],
  buildUpValues: (element: Element) => Record<string, unknown>,
  firstName: string,
): Change[] {
  return ROWS.flatMap((row) => [null, ...entriesOf(row.key)].flatMap((entry) => {
    const rowValues = entry ? entryValues(row.key, entry) : values.get(row.key)!;
    if (fabricPresetKeys(row.key).every((key) => !rowValues[key]!.length)) return [];
    return followers(row.key, entry?.id ?? null).flatMap((element) => {
      const own = ownFabricKeys(element);
      if (!own.length) return [];
      const layered = own.includes("vulcan_assembly_v1");
      const to = `${describeValues(row.key, rowValues)} from ${entry?.name ?? firstName}`
        + (layered ? "; its build-up is removed, with the values it set (such as the heat capacity)" : "");
      return [{ id: element.id, name: element.name, patch: ownFabricClear(element, layered ? buildUpValues(element) : {}), to }];
    });
  }));
}

/** + Add preset and Add from library…, above the table. */
function PresetMenus({ port, choices, ownPresets, fileLabel, files, problems, presetNames, reloadSaved, onAdd, onChoose, onAddFile, onDeleteFile }: {
  port: GeometryWorkspaceResourcePort;
  choices: readonly FabricPreset[];
  ownPresets: readonly SavedCopy[];
  fileLabel: string;
  files: { files: readonly PresetFile[]; problems: readonly string[] };
  problems: readonly string[];
  presetNames: () => ReadonlySet<string>;
  reloadSaved: () => void;
  onAdd: (row: FabricRow) => void;
  onChoose: (item: FabricPreset | null) => void;
  onAddFile: (file: PresetFile) => void;
  onDeleteFile: (file: PresetFile) => void;
}) {
  const kinds = PRESET_ROWS.filter((item) => !ONE_PRESET_ROWS.has(item.row));
  const single = [...files.files.filter((file) => file.source === "library"), ...files.files.filter((file) => file.source === "user")];
  return (
    <div className="fabric-table__toolbar">
      <Menu label="+ Add preset">
        {(close) => (
          <>
            <div className="fabric-menu__heading">A new preset for</div>
            {kinds.map((item) => (
              <button key={item.row} type="button" role="menuitem" className="fabric-menu__item" onClick={() => { close(); onAdd(item.row); }}>{item.heading}</button>
            ))}
          </>
        )}
      </Menu>
      <Menu label="Add from library…">
        {(close) => (
          <>
            <div className="fabric-menu__heading">Fabric presets: one preset for each kind</div>
            {choices.map((item) => {
              const own = !builtIn(item) ? ownPresets.find((copy) => samePresetIdentity(copy.preset, item)) : undefined;
              return (
                <div key={`${item.name}\u0000${item.id ?? ""}`} className="fabric-menu__row">
                  <Tooltip tier="hint" text={BUILT_IN_FABRIC_PRESET_SOURCES[item.name] ?? null}>
                    <button type="button" role="menuitem" className="fabric-menu__item" onClick={() => { close(); onChoose(item); }}>{item.name}</button>
                  </Tooltip>
                  <span className="fabric-menu__badge">{own ? "Yours" : "Library"}</span>
                  {own ? <OwnPresetActions port={port} item={own} taken={presetNames} reload={reloadSaved} /> : null}
                </div>
              );
            })}
            <div className="fabric-menu__row">
              <button type="button" role="menuitem" className="fabric-menu__item" onClick={() => { close(); onChoose(null); }}>{fileLabel}</button>
              <span className="fabric-menu__badge">defaults file</span>
            </div>
            <div className="fabric-menu__heading">Single presets</div>
            {single.map((file) => (
              <div key={file.file} className="fabric-menu__row">
                <button type="button" role="menuitem" className="fabric-menu__item" onClick={() => { close(); onAddFile(file); }}>{file.label}</button>
                <span className="fabric-menu__badge">{file.source === "user" ? "Yours" : "Library"}</span>
                {file.source === "user" ? (
                  <Tooltip tier="hint"><button type="button" className="btn btn-ghost btn-sm" aria-label={`Delete ${file.label}`} onClick={() => onDeleteFile(file)}>✕</button></Tooltip>
                ) : null}
              </div>
            ))}
            {[...problems, ...files.problems].map((problem) => <p key={problem} className="fabric-menu__problem">{problem}</p>)}
          </>
        )}
      </Menu>
    </div>
  );
}

/** One preset's row, and its open part when open (`PresetEditor`). */
function PresetRow({ row, entry, index, open, onToggle, elements, shown, changedFile, revision, buildUpPicker, buildUpName, hasBuildUp, defaults, editCell, editor }: {
  row: TableRow;
  entry: PresetEntry;
  index: number;
  open: boolean;
  onToggle: () => void;
  elements: readonly Element[];
  shown: Readonly<Record<string, readonly number[]>>;
  /** Update from file, when the preset's file is not as the model holds it. */
  changedFile: (() => void) | null;
  revision: number;
  buildUpPicker: ReactNode;
  buildUpName: ReactNode;
  /** A build-up is chosen on this row. */
  hasBuildUp: boolean;
  defaults: Readonly<Record<string, number>>;
  editCell: (key: string, text: string) => void;
  editor: Pick<Parameters<typeof PresetEditor>[0], "onValue" | "onCopied" | "onRename" | "onRemove">;
}) {
  const first = entry.id === null;
  const held = heldSummary(row.key as PresetKind, entry, fabricPresetKeys(row.key));
  const cellLabel = first ? row.label : entry.name;
  // A type's first preset with no key value (a defaults file with no fabric, such as the EPC template) gives new elements none.
  const givesNone = first && fabricPresetKeys(row.key).length > 0 && fabricPresetKeys(row.key).every((valueKey) => !shown[valueKey]!.length);
  return (
    <>
      <tr
        className={open ? "fabric-table__entry fabric-table__entry--open" : "fabric-table__entry"}
        data-fabric-row={first ? row.key : undefined}
        data-fabric-preset={first ? undefined : entry.id!}
        data-field-key={index === 0 ? fabricRowField(row.key) : undefined}
      >
        <td>
          <button type="button" className="fabric-table__name" aria-expanded={open} onClick={onToggle}>
            {open ? <span className="fabric-table__row-arrow" aria-hidden="true">▾ </span> : null}
            {entry.name}
          </button>
          {held ? <div className="fabric-table__held">{held}</div> : null}
          {givesNone ? <div className="fabric-table__held">{hasBuildUp ? GIVES_BUILD_UP : GIVES_NONE}</div> : null}
        </td>
        <UsedByCell elements={elements} label={`Show the elements that use ${entry.name} on the drawing`}>
          {changedFile ? (
            <div className="fabric-table__note">
              Its file has changed.{" "}
              <button type="button" className="fabric-table__count" onClick={changedFile}>Update from file</button>
            </div>
          ) : null}
        </UsedByCell>
        <td>
          <span className="fabric-table__values">
            {fabricPresetKeys(row.key).map((valueKey) => {
              const text = shown[valueKey]!.map(formatNumber).join(" / ");
              return (
                <span key={`${valueKey}-${revision}-${text}`} className="fabric-table__value-field">
                  {CELL_PREFIX[valueKey] ? <span className="fabric-table__note">{CELL_PREFIX[valueKey]}</span> : null}
                  {open ? <span className="fabric-table__value-text">{text || "—"}</span> : (
                    <ValueInput label={`${cellLabel} ${fabricValueLabel(valueKey)}`} value={text} onCommit={(next) => editCell(valueKey, next)} />
                  )}
                </span>
              );
            })}
          </span>
        </td>
        <td>{open ? buildUpName : buildUpPicker ?? "—"}</td>
      </tr>
      {open ? (
        <tr className="fabric-table__editor-row">
          <td colSpan={4}>
            <PresetEditor key={revision} entry={entry} defaults={defaults} buildUp={buildUpPicker ?? "—"} {...editor} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Apply to all elements… (with its preview) and Save fabric preset…. */
function ApplyAndSave({ changes, updateElement, ready, onSave }: {
  changes: () => Change[];
  updateElement: (id: string, patch: Partial<Element>, batch?: boolean) => void;
  ready: boolean;
  onSave: () => void;
}) {
  // The preview of "Apply to all", or how many elements the last apply changed.
  const [step, setStep] = useState<{ preview: Change[] } | { applied: number } | null>(null);
  const preview = step && "preview" in step ? step.preview : null;
  if (preview) {
    return (
      <ApplyPreview
        preview={preview}
        onApply={() => {
          preview.forEach((change, index) => updateElement(change.id, change.patch, index < preview.length - 1));
          setStep({ applied: preview.length });
        }}
        onClose={() => setStep(null)}
      />
    );
  }
  return (
    <div className="fabric-table__actions">
      <button type="button" className="btn btn-secondary btn-small" onClick={() => setStep({ preview: changes() })}>
        Apply to all elements…
      </button>
      <button type="button" className="btn btn-secondary btn-small" disabled={!ready} onClick={onSave}>
        Save fabric preset…
      </button>
      {step && "applied" in step ? <span className="fabric-table__note">Applied to {step.applied === 1 ? "1 element" : `${step.applied} elements`}. Undo restores their values.</span> : null}
    </div>
  );
}

/**
 * Add from library…, a fabric preset (`item`; null for the defaults file, `none`): each type's
 * first preset, with every other preset the model holds. The first presets it replaces stay as more
 * presets of their type (`formerFirstPresets`); a row kept from an earlier choice of this same
 * preset is its first preset again, so it goes, unless elements use it (`used`). A string when
 * nothing changes, with why.
 */
function chosenFabricPreset(item: FabricPreset | null, preset: FabricPreset | null, ids: CreationDefaultAssemblyIds, none: FabricPreset, used: (entry: TypePreset) => boolean): { next: FabricPreset | null; message: string } | string {
  const former = item && preset && samePresetIdentity(item, preset) ? [] : formerFirstPresets(preset, item, ids);
  const name = item?.name ?? none.name;
  const again = (entry: TypePreset) => entry.name === name && !used(entry)
    && JSON.stringify(canonical(entry.values)) === JSON.stringify(canonical(item?.values[entry.row] ?? {}));
  const others = (preset?.presets ?? []).filter((entry) => !again(entry));
  const model = preset && (former.length || others.length !== (preset.presets ?? []).length)
    ? { ...preset, presets: undefined, ...morePresets([...others, ...former]) } : preset;
  const next = keepModelPresets(item, model, none);
  if (typeof next === "string") return next;
  const kept = former.length ? ` ${preset!.name} stays in the list as a preset of ${former.length === 1 ? rowInfo(former[0]!.row).plural : "each kind it has values for"}.` : "";
  return { next, message: `Each kind's first preset is now ${next?.name ?? none.name}.${kept}` };
}

/**
 * ✕ on one of the user's preset files: the file goes, with Undo, which writes it back. Presets in
 * models keep their values; this model's presets of that file are its own from then on.
 */
async function deletePresetFileWithUndo(port: GeometryWorkspaceResourcePort, store: ReturnType<typeof useGeometryStoreApi>, file: PresetFile, reloadFiles: () => void) {
  const path = `${ELEMENT_PRESETS_DIR}/${file.file}`;
  let text: string;
  try {
    text = await port.readText(path);
    await port.removeFile(path);
  } catch (error: unknown) {
    showNotice(`Not deleted: ${presetFailureReason(error, "Vulcan could not delete the file. Try again")}.`, { at: "fabric", error: true });
    return;
  }
  reloadFiles();
  const restore = () => void port.writeText(path, text).then(reloadFiles, (error: unknown) => {
    showNotice(`${file.file} was not put back: ${presetFailureReason(error, "Vulcan could not write the file. Try again")}.`, { at: "fabric", error: true });
  });
  const current = store.getState().fabricPreset;
  const held = current?.presets?.filter((entry) => entry.file === file.file) ?? [];
  if (!current || !held.length) {
    showNotice(`Deleted ${file.file}.`, { at: "fabric", actions: [{ label: "Undo", run: restore }] });
    return;
  }
  const message = `Deleted ${file.file}. ${held.length === 1 ? `${held[0]!.name} stays in this model` : "Its presets stay in this model"}, with no file.`;
  changeWithUndo(store, message, () => store.getState().setFabricPreset(held.reduce((next, entry) => withPresetChange(next, entry.id, { file: undefined }), current)), { at: "fabric", undone: restore });
}

function FabricPresetTable({ workspaceResourcePort, family, fileLabel }: FabricTableProps & { family: FabricPreset["family"] }) {
  const { elementsById, defaultsJson, ids, library, libraryLoading, libraryError, lookup } = useGeometryStore(
    useShallow((state) => ({
      elementsById: state.elementsById,
      // Re-read the file's values when it changes.
      defaultsJson: state.defaultsJson,
      ids: state.creationDefaultAssemblyIds,
      library: state.bundledAssemblyLibrary,
      libraryLoading: state.bundledAssemblyLibraryLoading,
      libraryError: state.bundledAssemblyLibraryError,
      lookup: state.getDefaultsLookup(),
    })),
  );
  const { storedPreset, unusable, presetProblem, preset } = useModelPreset(family);
  const setPreset = useGeometryStore((state) => state.setFabricPreset);
  const updateElement = useGeometryStore((state) => state.updateElement);
  const { arealHeatCapacity } = useTargetRules();
  // Bumped to put the value cells back after an edit that did not go through.
  const [revision, setRevision] = useState(0);
  const [openKey, setOpenKey] = useOpenRow();
  const store = useGeometryStoreApi();
  const base: PresetBase = { name: fileLabel, family };
  const ready = workspaceResourcePort.availability === "available";
  const { saved, setSaved, loadSaved, presetFiles, reloadFiles } = usePresetLibrary(workspaceResourcePort);

  // HEM:EPC new build is offered the FHS notional U-values as a choice; the FHS built-ins are FHS only.
  const choices = useMemo(() => [
    ...builtInFabricPresets().filter((item) => item.name !== fileLabel),
    ...saved.presets.map((item) => item.preset),
  ].filter((item) => item.family === family), [family, fileLabel, saved]);

  const byRow = useMemo(() => {
    const rows = new Map<FabricRow, Element[]>(ROWS.map((row) => [row.key, []]));
    for (const element of Object.values(elementsById)) {
      const key = fabricRowKey(element);
      if (key) rows.get(key)!.push(element);
    }
    return rows;
  }, [elementsById]);

  const following = usePresetFollowing(byRow, preset, !storedPreset && !unusable);
  const followers = (row: FabricRow, id: string | null) => following.counted.get(followKey(row, id)) ?? [];
  const entriesOf = (row: FabricRow) => (preset?.presets ?? []).filter((entry) => entry.row === row);

  // The table's values: the preset's, else the defaults file's.
  const values = useMemo(() => {
    void defaultsJson;
    return new Map(ROWS.map((row) => [row.key, Object.fromEntries(fabricPresetKeys(row.key).map((key) => {
      const own = asNumber(preset?.values[row.key]?.[key]);
      return [key, own !== undefined ? [own] : fileValues(lookup, row.key, key)];
    }))]));
  }, [defaultsJson, lookup, preset]);
  const changes = (): Change[] => applyChanges(values, entriesOf, followers, (element) => assemblySourceValuesFor(element, arealHeatCapacity), preset?.name ?? fileLabel);

  const presetNames = () => new Set([...builtInFabricPresets(), ...saved.presets.map((item) => item.preset)].map((item) => item.name));
  const reloadSaved = () => void loadSaved().then(setSaved);
  // The user's own presets of this family: their rows in Add from library… rename and delete them.
  const ownPresets = saved.presets.filter((item) => item.preset.family === family);
  const savePreset = async () => {
    try {
      const copy = await saveFabricPresetFile(workspaceResourcePort, saved.presets, preset, base, Object.keys(ids).length ? { ...ids } : undefined, tableValues(values));
      if (!copy) return;
      setSaved(await loadSaved());
      setPreset(copy);
    } catch (error: unknown) {
      showNotice(`The fabric preset was not saved: ${presetFailureReason(error, "Vulcan could not write the file. Try again")}.`, { at: "fabric", error: true });
    }
  };

  /**
   * Takes a change of one preset into the model, as one undo step, when it is a valid preset: the
   * elements that follow it change with it. A preset with a file rewrites its file and the toast
   * names it; one without changes this model only.
   */
  const commit = (changed: FabricPreset, entry: PresetEntry | null, message?: string, oldFile?: string, also?: () => void): boolean => {
    // The defaults file's own values with none left changed: the model takes the file's again.
    const next = !Object.keys(changed.values).length && !changed.presets?.length && !changed.id && !changed.buildUps && changed.name === fileLabel ? null : changed;
    const problem = next && fabricPresetProblem(next);
    if (problem) {
      showNotice(`Not changed: ${problem.reason}.`, { at: "fabric", error: true });
      setRevision((current) => current + 1);
      return false;
    }
    if (samePreset(next, preset)) {
      setRevision((current) => current + 1);
      return false;
    }
    const written = entry?.id ? next?.presets?.find((item) => item.id === entry.id) : undefined;
    const text = message ?? (written?.file ? `Changed ${written.name}.` : CHANGED_IN_MODEL);
    let fileUndo: (() => Promise<void>) | null = null;
    const toast = changeWithUndo(store, text, () => { setPreset(next); also?.(); }, { at: "fabric", undone: () => { void fileUndo?.(); } });
    if (written?.file && ready) {
      void writePresetFile(workspaceResourcePort, written, { id: toast, message: text, at: "fabric" }, oldFile).then((done) => {
        fileUndo = done?.undo ?? null;
        reloadFiles();
      });
    }
    return true;
  };

  /** An edited key value cell or open-row field of one preset; blank takes the value out of it. */
  const editEntryValue = (entry: PresetEntry, key: string, value: unknown) => {
    const next: Record<string, unknown> = { ...entry.values };
    if (value === undefined || (typeof value === "number" && Number.isNaN(value))) {
      if (value !== undefined) {
        showNotice(`Not changed: the ${fabricValueLabel(key)} is not a number.`, { at: "fabric", error: true });
        setRevision((current) => current + 1);
        return;
      }
      delete next[key];
      commit(withPresetValues(preset, base, entry.row, entry.id, next), entry);
      return;
    }
    // A U-value and a resistance, a colour and a solar absorption: the preset holds one of each pair.
    commit(withPresetValues(preset, base, entry.row, entry.id, { ...withPairCleared(next, key), [key]: value }), entry);
  };
  /** A key value cell, as text. */
  const editCell = (entry: PresetEntry, key: string, text: string) => editEntryValue(entry, key, text.trim() === "" ? undefined : Number(text.trim()));

  const editCopied = (entry: PresetEntry, key: string, value: unknown) => {
    if (entry.id === null) return;
    const copied: Record<string, unknown> = { ...entry.copied };
    if (value === undefined) delete copied[key];
    else if (typeof value === "number" && (Number.isNaN(value) || (key === "base_height" ? value < 0 : value <= 0))) {
      // A sill may be 0 (a full-height window); a width or height must be more.
      showNotice(`Not changed: the ${presetFieldLabel(key).toLowerCase()} must be a number ${key === "base_height" ? "of 0 or more" : "above 0"}.`, { at: "fabric", error: true });
      setRevision((current) => current + 1);
      return;
    } else copied[key] = value;
    commit(withPresetChange(preset!, entry.id, { copied: Object.keys(copied).length ? copied : undefined }), entry);
  };

  /**
   * The elements that follow a preset with no fabric of their own, as they are with the build-up `id` (`row.buildUp`)
   * written in, and the toast that counts them. An element that would lose a value its preset gives (the build-up keeps
   * it off) takes nothing: the preset stays in force. Empty for none.
   */
  const bareTaking = (row: TableRow, presetId: string | null, id: string | undefined) => {
    const state = store.getState();
    const example = id ? state.bundledAssemblyLibrary?.examples.find((item) => item.id === id) : undefined;
    const bare = example ? followers(row.key, presetId).flatMap((element) => {
      if (ownFabricKeys(element).length) return [];
      const taken = applyCreationDefaultAssemblyToElement(element, { library: state.bundledAssemblyLibrary, ids: { [row.buildUp!]: id }, arealHeatCapacity });
      if (taken === element) return [];
      // A value the preset gave that the build-up keeps off (its U-value under AD L 2026) stays: no write.
      const after = presetValueFor(taken, preset);
      return Object.keys(presetValueFor(element, preset)).some((key) => !(key in after)) ? [] : [taken];
    }) : [];
    const info = rowInfo(row.key);
    const text = bare.length ? `${bare.length === 1 ? `1 ${info.one} with no fabric of its own takes` : `${bare.length} ${info.plural} with no fabric of their own take`} the build-up ${example!.name}.` : "";
    const write = () => bare.forEach((element, index) => updateElement(element.id, { extra_json: element.extra_json } as Partial<Element>, index < bare.length - 1));
    return { text, write };
  };

  /**
   * A type's first preset's build-up, which each new element of the type takes. The elements that follow the preset
   * with no fabric of their own take it too, in the same undo step (`bareTaking`).
   */
  const pickFirstBuildUp = (row: TableRow, id: string | undefined) => {
    const state = store.getState();
    const { text, write } = bareTaking(row, null, id);
    if (!text) {
      state.setCreationDefaultAssemblyIds({ [row.buildUp!]: id });
      return;
    }
    changeWithUndo(store, text, () => {
      state.setCreationDefaultAssemblyIds({ [row.buildUp!]: id });
      write();
    }, { at: "fabric" });
  };

  /** Another preset's own build-up, which an element drawn with it takes, and its bare followers (`bareTaking`); none takes it out. */
  const editBuildUp = (row: TableRow, entry: PresetEntry, id: string | undefined) => {
    if (entry.id === null || id === entry.buildUp) return;
    const { text, write } = bareTaking(row, entry.id, id);
    const changed = entry.file ? `Changed ${entry.name}.` : CHANGED_IN_MODEL;
    commit(withPresetChange(preset!, entry.id, { buildUp: id }), entry, text ? `${changed} ${text}` : undefined, undefined, write);
  };

  /** A new name for one more preset: one name per type, and, with a file, the file takes the name. */
  const rename = async (entry: PresetEntry, name: string) => {
    if (entry.id === null) return;
    const problem = await presetNameProblem(entry.file ? workspaceResourcePort : null, name, entry.row, preset, base, entry);
    if (problem) {
      showNotice(`Not renamed: ${problem}`, { at: "fabric", error: true });
      setRevision((current) => current + 1);
      return;
    }
    const file = entry.file ? presetFileName(name) : undefined;
    commit(withPresetChange(preset!, entry.id, { name, ...(file ? { file } : {}) }), entry, `Renamed ${entry.name} to ${name}.`, entry.file);
  };

  /** + Add preset: a new preset of the type, open for its name; its file is saved under that name, never over another file. */
  const addPreset = async (row: FabricRow) => {
    const taken = rowPresets(preset, row, base).map((entry) => entry.name);
    let name = newPresetName(row, taken);
    while (ready && await workspaceResourcePort.exists(`${ELEMENT_PRESETS_DIR}/${presetFileName(name)}`)) {
      taken.push(name);
      name = newPresetName(row, taken);
    }
    const entry: TypePreset = { id: crypto.randomUUID(), row, name, values: {}, ...(ready ? { file: presetFileName(name) } : {}) };
    if (commit(withPresetAdded(preset, base, entry), entry, `Added ${name} to ${rowInfo(row).plural}.`)) setOpenKey(entryKey(entry));
  };

  /** Remove: the preset leaves the dwelling (its file stays); its elements take the type's first, in one step. */
  const removePreset = (entry: PresetEntry) => {
    if (entry.id === null || !preset) return;
    const moved = followers(entry.row, entry.id);
    const first = rowPresets(preset, entry.row, base)[0]!.name;
    const info = rowInfo(entry.row);
    const text = moved.length
      ? `Removed ${entry.name}. ${moved.length === 1 ? `1 ${info.one} now uses` : `${moved.length} ${info.plural} now use`} ${first}.`
      : `Removed ${entry.name}.`;
    changeWithUndo(store, text, () => {
      setPreset(withPresetRemoved(preset, entry.id!));
      moved.forEach((element) => {
        const extra = { ...(element.extra_json ?? {}) } as Record<string, unknown>;
        delete extra[PRESET_ID_KEY];
        updateElement(element.id, { extra_json: extra } as Partial<Element>, true);
      });
    }, { at: "fabric" });
    setOpenKey(null);
  };

  /** Add from library…, one preset: added as a row under its type; the user's own keeps its file. */
  const addFromFile = (file: PresetFile) => {
    const row = file.entry.row;
    if (rowPresets(preset, row, base).some((entry) => samePresetName(entry.name, file.label))) {
      showNotice(`Not added: this model has a preset named ${file.label} for ${rowInfo(row).plural}.`, { at: "fabric", error: true });
      return;
    }
    const entry: TypePreset = { id: crypto.randomUUID(), name: file.label, ...file.entry, ...(file.source === "user" ? { file: file.file } : {}) };
    if (commit(withPresetAdded(preset, base, entry), null, `Added ${file.label} to ${rowInfo(row).plural}.`)) setOpenKey(entryKey(entry));
  };

  /** Update from file: the preset takes its file's values again, with Undo. */
  const updateFromFile = (entry: PresetEntry, file: PresetFile) => {
    if (entry.id === null) return;
    commit(withPresetChange(preset!, entry.id, { values: { ...file.entry.values }, copied: file.entry.copied }), null, `${entry.name} now has the values in ${file.file}.`);
  };

  const deletePresetFile = (file: PresetFile) => deletePresetFileWithUndo(workspaceResourcePort, store, file, reloadFiles);

  /** Add from library…, a fabric preset (`chosenFabricPreset`), in one undo step. */
  const choose = (item: FabricPreset | null) => {
    const chosen = chosenFabricPreset(item, preset, ids, { name: fileLabel, family, values: {} }, (entry) => followers(entry.row, entry.id).length > 0);
    if (typeof chosen === "string") showNotice(chosen, { at: "fabric", error: true });
    else if (!samePreset(storedPreset, chosen.next) || unusable) changeWithUndo(store, chosen.message, () => setPreset(chosen.next), { at: "fabric" });
  };

  const renderEntry = (row: TableRow, entry: PresetEntry, index: number) => {
    const key = entryKey(entry);
    const first = entry.id === null;
    const file = entry.file ? presetFiles.files.find((item) => item.source === "user" && item.file === entry.file) : undefined;
    const buildUpPicker = !row.buildUp ? null : first ? <BuildUpPicker row={row} onPickFirst={(id) => pickFirstBuildUp(row, id)} /> : (
      <BuildUpPicker row={row} own={{ value: entry.buildUp, name: entry.name, onPick: (id) => editBuildUp(row, entry, id) }} />
    );
    return (
      <PresetRow
        key={key}
        row={row}
        entry={entry}
        index={index}
        open={openKey === key}
        onToggle={() => setOpenKey(openKey === key ? null : key)}
        elements={followers(row.key, entry.id)}
        shown={first ? values.get(row.key)! : entryValues(row.key, entry as TypePreset)}
        changedFile={file && fileDiffers(entry, file) ? () => updateFromFile(entry, file) : null}
        revision={revision}
        buildUpPicker={buildUpPicker}
        buildUpName={buildUpName(!row.buildUp ? undefined : first ? ids[row.buildUp] : entry.buildUp)}
        hasBuildUp={!!row.buildUp && !!(first ? ids[row.buildUp] : entry.buildUp)}
        defaults={first ? fileDefaults(lookup, row.key) : {}}
        editCell={(valueKey, text) => editCell(entry, valueKey, text)}
        editor={{
          onValue: (valueKey, value) => editEntryValue(entry, valueKey, value),
          onCopied: (valueKey, value) => editCopied(entry, valueKey, value),
          onRename: (name) => void rename(entry, name),
          onRemove: first ? null : () => removePreset(entry),
        }}
      />
    );
  };
  // A build-up's name in a cell that reads as text.
  const buildUpName = (id: string | undefined) => (!id ? "—" : library?.examples.find((example) => example.id === id)?.name
    ?? (library ? <span className="fabric-table__dropdown--missing" title={MISSING_BUILD_UP} aria-description={MISSING_BUILD_UP}>Missing</span> : "—"));

  return (
    <div className="fabric-table-group">
      <PresetMenus
        port={workspaceResourcePort}
        choices={choices}
        ownPresets={ownPresets}
        fileLabel={fileLabel}
        files={presetFiles}
        problems={saved.problems}
        presetNames={presetNames}
        reloadSaved={reloadSaved}
        onAdd={(row) => void addPreset(row)}
        onChoose={choose}
        onAddFile={addFromFile}
        onDeleteFile={(file) => void deletePresetFile(file)}
      />
      <UndoToast kind="fabric" />
      {!presetProblem && storedPreset && storedPreset.family !== family ? (
        <p className="fabric-table__help">{`The model's fabric preset ${storedPreset.name} is for ${FAMILY_NAMES[storedPreset.family]}. ${FAMILY_NAMES[family]} does not use it. Choose a fabric preset for ${FAMILY_NAMES[family]} in Add from library….`}</p>
      ) : null}
      {presetProblem ? <p className="fabric-table__help fabric-table__help--error">{`The model's fabric preset is not valid, so the model cannot run: ${presetProblem.reason}. Choose a fabric preset in Add from library….`}</p> : null}
      <table className="fabric-table fabric-table--preset">
        <thead>
          <tr><th>Preset</th><th>Used by</th><th>U-value <span className="fabric-table__note">W/m²·K</span></th><th>Build-up</th></tr>
        </thead>
        <tbody>
          {ROWS.map((row) => [
            <tr key={`${row.key}-heading`} className="fabric-table__kind"><th colSpan={4} scope="colgroup">{row.label}</th></tr>,
            ...rowPresets(preset, row.key, base).map((entry, index) => renderEntry(row, entry, index)),
          ])}
        </tbody>
      </table>
      <MissingPresetsLine elements={following.missing} />
      {libraryLoading && !library ? <p className="fabric-table__help">Loading the assembly library…</p>
        : libraryError ? <p className="fabric-table__help fabric-table__help--error">Could not load the assembly library: {libraryError}</p> : null}
      <p className="fabric-table__help">
        Elements take these values when they have none of their own. New elements take the first preset of each kind, at the top, and its build-up.
      </p>
      <ApplyAndSave changes={changes} updateElement={updateElement} ready={ready} onSave={() => void savePreset()} />
    </div>
  );
}
