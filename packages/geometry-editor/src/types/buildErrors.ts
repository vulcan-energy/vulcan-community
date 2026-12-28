// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryProductSlot } from '../../../geometry-editor-host/src/inspectorContributions';

/** The converter's code for a stated value that expects evidence, on the field that states it. */
export const EVIDENCE_CODE = 'W_TARGET_EVIDENCE';

/** The converter's code for a house with no roof drawn (builder.rs `note_house_without_roof`): its To add row shows it. */
export const NO_ROOF_CODE = 'W_NO_ROOF';

/** A non-blocking converter item listed as a notice: not lodgement evidence (the lodge journey lists it) or a To add row's. */
export const isListedNotice = (item: { severity?: string; code?: string }): boolean =>
  item.severity === 'warning' && item.code !== EVIDENCE_CODE && item.code !== NO_ROOF_CODE;

/**
 * The converter's code for a required input the model does not state, on every target. HEM:EPC raised it as
 * `E_EPC_REQUIRED_INPUT` before FHS did; a saved or older item may still hold that, and reads as this one.
 */
export const REQUIRED_INPUT_CODE = 'E_REQUIRED_INPUT';
export const canonicalErrorCode = <T extends string | undefined>(code: T): T | typeof REQUIRED_INPUT_CODE =>
  code === 'E_EPC_REQUIRED_INPUT' ? REQUIRED_INPUT_CODE : code;

export type BuildErrorItem = {
  /** `engine_preflight`: the target engine's own check of a model the converter passed (a host's live check). */
  source: 'schema' | 'part_f_preflight' | 'fhs_preflight' | 'engine_preflight' | 'build';
  message: string;
  path?: string;
  /** The CSV row the error shows on, where `path` names an object that row built (the converter's `row_path`: `/Wet Emitters/<row>`). */
  rowPath?: string;
  code?: string;
  category?: string;
  userMessage?: string;
  technicalMessage?: string;
  schemaPath?: string;
  keyword?: string;
  /** The model setting (a Metadata row) that resolves the error: a space heating's `E_PRODUCT_REQUIRED` names `Product_radiator` or `Product_ufh`. */
  setting?: string;
  /** The fields of which the model must state exactly one: HEM:EPC's error on an element that states neither its U-value nor its thermal resistance names both. */
  alternatives?: string[];
  /** Non-blocking: shown as a warning, never counted against Save or run. */
  severity?: 'warning';
  /** The converter's one action that resolves the error (`IssueFix`): the part editor offers it as a button. */
  fix?: IssueFix;
};

/**
 * What resolves an error: the converter's (place the part again from its values, delete the opening, detach the
 * part, `link` the model's only candidate, `onlyLink`, or `refit` the fitted roof the element is a plane of: for a
 * fitted roof its walls have left, `roofOffItsWalls`, too), or the editor's own: `rest_on_walls`, for a roof above its
 * walls (`roofAboveWalls`), `wall_below`, for a wall whose base is not the top of the wall below it (`wallBelowIssue`),
 * `eaves_height`, for a wall above the eaves of its fitted roof (`wallOffEaves`), `fit_roof`, for the first wall
 * of a part of its storey that no roof covers (`rooflessParts`), `simplified_bridging_no`, for a zone with simplified
 * thermal bridging on a target that does not take it (`validateZone`), `single_opening`, for window parts a target
 * cannot use (`buildConvertToSingleOpeningPatch`), `stack_height`, for a wall whose top does not meet the storey
 * above (`floorStackWarning`), `zone_base`, for walls drawn at their height above the ground where the ventilation zone
 * base height is another (`ventilationZoneBaseFrame`), and `storey_base`, for a ground floor whose storey's walls stand on the storey's base, not
 * on it (`groundFloorStoreyMiss`).
 */
const CONVERTER_FIXES = ['place_again', 'delete', 'detach', 'link', 'refit'] as const;
/** Every fix: the fault cases (`apps/cli/src/__tests__/faultCases.test.ts`) apply each one. */
export const ISSUE_FIXES = [...CONVERTER_FIXES, 'rest_on_walls', 'wall_below', 'eaves_height', 'fit_roof', 'simplified_bridging_no', 'single_opening', 'stack_height', 'storey_base', 'zone_base'] as const;
export type IssueFix = (typeof ISSUE_FIXES)[number];
/** A fix the converter sends. */
export const isIssueFix = (value: unknown): value is IssueFix => (CONVERTER_FIXES as readonly unknown[]).includes(value);

/** The converter's hidden dwelling inputs (`hidden_dwelling_inputs`). */
export type DrawnDwellingSize = Readonly<{ building_length: number; building_width: number; ground_floor_area: number; General?: Readonly<{ storeys_in_dwelling: number }> }>;

/** One close shading item the converter worked out for a solar panel array from a drawn wall (`pv_shading.rs` `PvShadingItem`). */
export type PvShadingItem = Readonly<{
  /** The element it comes from, by its name. */
  source: string;
  /** The HEM shading object: a side fin (`depth`, `distance`) or an obstacle (`height`, `distance`). */
  shading: Readonly<{ type: 'sidefinleft' | 'sidefinright' | 'obstacle'; depth?: number; height?: number; distance: number }>;
  /** The share of the array's direct sun it keeps off over the year, 0 to 1. */
  shaded: number;
}>;

/** Validation by the selected HEM target, e.g. `{ hemVersion: '1.0.0a8', items }`. */
export type TargetValidation = {
  hemVersion: string;
  items: readonly BuildErrorItem[];
  /** Systems that need a product, when the target's conversion uses products. */
  productSlots?: readonly GeometryProductSlot[];
  /** An existing building's distant shading as the target's conversion made it (EPC). */
  distantShading?: DistantShading;
  /** Each Context Shading part as the conversion sends it, after any join: the link pills show these values. */
  contextShading?: readonly SentShadingPart[];
  /** An existing building's ventilation zone height as the target's conversion worked it out from the drawing (EPC); none when the model states it. */
  ventilationZoneHeight?: number;
  /** The conversion's values for system fields, for pickers and placeholders (EPC). */
  systemDefaults?: TargetSystemDefaults;
  /** Whether the target's conversion gives a cylinder primary pipework: stated, drawn or derived (EPC). */
  primaryPipework?: boolean;
  /** Each solar panel array's close shading from the drawn walls, by array name, as the target's conversion worked it out. */
  pvShading?: Readonly<Record<string, readonly PvShadingItem[]>>;
  /** The built form the conversion sends (an HEM:EPC `General.build_type`), worked out from the party walls. */
  builtForm?: string;
  /** The dwelling's size as the conversion measured it on the drawing, where the model states none (EPC): its run sizes the hot water pipework from it. */
  drawnSize?: DrawnDwellingSize;
  /** An existing building's parts as the target's conversion found them (EPC), each with its elements' paths (`/Zone/<zone>/BuildingElement/<name>`). */
  buildingParts?: readonly BuildingPartElements[];
  /**
   * Values an element or system states that the target's conversion leaves out (its schema has no place for them), with
   * the target and pathway they were checked for (`unusedInputsKey`): the panel's kept-values line lists them only while
   * the model is on that target and pathway.
   */
  unusedInputs?: Readonly<{ checkedFor: string; inputs: readonly UnusedInput[] }>;
  /**
   * The target engine has checked the model the converter passed (its check answered, pass or fail). The engine owns
   * its own checks (FHS Part F): the editor's estimate of them no longer stops the run (`toAddBlocksRun`).
   */
  engineChecked?: boolean;
  /** The elements the checked text was written from. An element whose object differs has changed since. */
  elementsById?: Readonly<Record<string, unknown>>;
};

/**
 * Whether an element has changed since the check: its messages, product slots and sizing describe
 * an older version of it, so the inspector does not show them until the next check. A check that
 * names no elements is current.
 */
export const changedSinceCheck = (check: TargetValidation | null | undefined, elementsById: Readonly<Record<string, unknown>>, id: string): boolean =>
  !!check?.elementsById && check.elementsById[id] !== elementsById[id];

/** The path of a check's message on the drawing as a whole ("The model has no wall lines", a storey outline). */
export const DRAWING_ISSUE_PATH = '/Zone';

/**
 * Whether the drawing has changed since the check: an element added or removed, or one with new coordinates. The
 * check's messages on the drawing as a whole then describe an older drawing. A check that names no elements is current.
 */
export const drawingChangedSinceCheck = (check: TargetValidation | null | undefined, elementsById: Readonly<Record<string, unknown>>): boolean => {
  const checked = check?.elementsById;
  if (!checked || checked === elementsById) return false;
  const coordinates = (element: unknown) => (element as { coordinates?: unknown } | undefined)?.coordinates;
  const ids = Object.keys(elementsById);
  return ids.length !== Object.keys(checked).length || ids.some((id) => {
    if (!(id in checked)) return true;
    const [before, now] = [coordinates(checked[id]), coordinates(elementsById[id])];
    return before !== now && JSON.stringify(before) !== JSON.stringify(now);
  });
};

/**
 * The close shading of the solar panel array `id` as the check worked it out, each item with the names its wall has now
 * (two where walls in two zones hold the name): the check names the panel and the walls as they were. An item whose
 * wall is gone is left out.
 */
export function pvShadingNow(check: TargetValidation | null | undefined, elementsById: Readonly<Record<string, unknown>>, id: string): Array<{ item: PvShadingItem; walls: string[] }> {
  type Named = { name?: string; type?: string } | undefined;
  const checked = (check?.elementsById ?? elementsById) as Readonly<Record<string, Named>>;
  return (check?.pvShading?.[checked[id]?.name ?? ''] ?? []).flatMap((item) => {
    const walls = Object.entries(checked).flatMap(([wall, was]) => (was?.type === 'BuildingElementOpaque' && was.name === item.source
      ? (elementsById[wall] as Named)?.name ?? [] : []));
    return walls.length ? [{ item, walls: [...new Set(walls)] }] : [];
  });
}

/** A stated value the target's conversion leaves out, by its model path; `message` names its row where the path does not (a system's plant key). */
/** `rowPath`: the CSV row it is on, where `path` names an object that row built (the converter's `row_path`). */
export type UnusedInput = Readonly<{ path: string; rowPath?: string; message?: string }>;

/** A building part the conversion found, and the elements it gives it. */
export type BuildingPartElements = Readonly<{ name: string; elements: readonly string[] }>;

/** What the target's conversion offers or derives for system fields. */
export type TargetSystemDefaults = Readonly<{
  /** The curves a heating control may pick (`weather_compensation_curve_id`), each with the heat source and emitter types an existing building takes it for when it states none. */
  weatherCurves: readonly Readonly<{ id: number; gradient: number; default_for: readonly Readonly<{ heat_source_type: string; wet_emitter_type: string }>[] }>[];
  /** The default the conversion uses for a field the model leaves blank, by the system's model path (as product slots name it). */
  derived: readonly Readonly<{ path: string; field: string; value: unknown; /** Where the value comes from, when the field's tag names it ("living room"). */ from?: string;
    /** The field states its own value: the default is for its reset chip only. */ stated?: boolean }>[];
}>;

/** One of the four distant shading quadrants, as converted. */
export type DistantShadingQuadrant = Readonly<{
  /** The segment key the stated row is keyed by. */
  key: string;
  /** Front, Right, Back or Left, looking out of the front door. */
  name: string;
  /** Bearing of the quadrant's centre (degrees). */
  centre: number;
  shading_fraction: string;
  /** The level sent, in the words the editor shows ("Moderate" reads "Average"). */
  level_label: string;
  source: 'stated' | 'drawn' | 'none';
  /** The band the drawing gives; absent when nothing is drawn there. */
  drawn?: string;
  /** The drawing's band in the words the editor shows. */
  drawn_label?: string;
  roof_shading: boolean;
  roof_source: 'stated' | 'drawn' | 'none';
  drawn_roof?: boolean;
}>;

/** One Context Shading part as the conversion sends it: the object's name, its arc in whole degrees, its distance. */
export type SentShadingPart = Readonly<{ name: string; from: number; to: number; distance?: number }>;

export type DistantShading = Readonly<{
  reference_orientation: number;
  quadrants: readonly DistantShadingQuadrant[];
  /** Context Shading rows wholly in stated quadrants: they change nothing sent. */
  unused_objects?: readonly string[];
}>;
