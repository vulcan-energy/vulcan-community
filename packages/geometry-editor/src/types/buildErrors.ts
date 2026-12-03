// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryProductSlot } from '../../../geometry-editor-host/src/inspectorContributions';

/** The converter's code for a stated value that expects evidence, on the field that states it. */
export const EVIDENCE_CODE = 'W_TARGET_EVIDENCE';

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

/** What resolves a converter error: place the part again from its values, delete the opening, or detach the part. */
export type IssueFix = 'place_again' | 'delete' | 'detach';
const ISSUE_FIXES: readonly string[] = ['place_again', 'delete', 'detach'] satisfies IssueFix[];
export const isIssueFix = (value: unknown): value is IssueFix => typeof value === 'string' && ISSUE_FIXES.includes(value);

/** Validation by the selected HEM target, e.g. `{ hemVersion: '1.0.0a8', items }`. */
export type TargetValidation = {
  hemVersion: string;
  items: readonly BuildErrorItem[];
  /** Systems that need a product, when the target's conversion uses products. */
  productSlots?: readonly GeometryProductSlot[];
  /** An existing building's distant shading as the target's conversion made it (EPC). */
  distantShading?: DistantShading;
  /** An existing building's ventilation zone height as the target's conversion worked it out from the drawing (EPC); none when the model states it. */
  ventilationZoneHeight?: number;
  /** The conversion's values for system fields, for pickers and placeholders (EPC). */
  systemDefaults?: TargetSystemDefaults;
  /** Whether the target's conversion gives a cylinder primary pipework: stated, drawn or derived (EPC). */
  primaryPipework?: boolean;
  /** The built form the conversion sends (an HEM:EPC `General.build_type`), worked out from the party walls. */
  builtForm?: string;
  /** An existing building's parts as the target's conversion found them (EPC), each with its elements' paths (`/Zone/<zone>/BuildingElement/<name>`). */
  buildingParts?: readonly BuildingPartElements[];
  /**
   * Values an element or system states that the target's conversion leaves out (its schema has no place for them), with
   * the target and pathway they were checked for (`unusedInputsKey`): the panel's kept-values line lists them only while
   * the model is on that target and pathway.
   */
  unusedInputs?: Readonly<{ checkedFor: string; inputs: readonly UnusedInput[] }>;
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

/** A stated value the target's conversion leaves out, by its model path; `message` names its row where the path does not (a system's plant key). */
export type UnusedInput = Readonly<{ path: string; message?: string }>;

/** A building part the conversion found, and the elements it gives it. */
export type BuildingPartElements = Readonly<{ name: string; elements: readonly string[] }>;

/** What the target's conversion offers or derives for system fields. */
export type TargetSystemDefaults = Readonly<{
  /** The curves a heating control may pick (`weather_compensation_curve_id`), each with the heat source and emitter types an existing building takes it for when it states none. */
  weatherCurves: readonly Readonly<{ id: number; gradient: number; default_for: readonly Readonly<{ heat_source_type: string; wet_emitter_type: string }>[] }>[];
  /** The default the conversion uses for a field the model leaves blank, by the system's model path (as product slots name it). */
  derived: readonly Readonly<{ path: string; field: string; value: unknown }>[];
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
  source: 'stated' | 'drawn' | 'none';
  /** The band the drawing gives; absent when nothing is drawn there. */
  drawn?: string;
  roof_shading: boolean;
  roof_source: 'stated' | 'drawn' | 'none';
  drawn_roof?: boolean;
}>;

export type DistantShading = Readonly<{
  reference_orientation: number;
  quadrants: readonly DistantShadingQuadrant[];
  /** Context Shading rows wholly in stated quadrants: they change nothing sent. */
  unused_objects?: readonly string[];
}>;
