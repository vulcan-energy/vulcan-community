// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  createContext,
  type ComponentType,
  type ReactNode,
} from 'react';

type GeometryInspectorSelection = Readonly<{
  id: string;
  type: 'zone' | 'element' | 'global' | 'dormer';
  isPlaceholder?: boolean;
}>;

type GeometryInspectorEvidenceProviderProps = Readonly<{
  selection: GeometryInspectorSelection;
  documentFileName?: string;
  children: ReactNode;
}>;

/** Writes field values through the form's own commit, as typing them does. */
export type GeometryFieldPut = (values: Readonly<Record<string, number>>) => void;

export interface GeometryInspectorEvidenceBridge {
  /** The host's evidence line for one field of the selected element; null when it has none. */
  renderFieldIndicator(fieldKey: string): ReactNode;
  /**
   * Where the host says a value came from, shown in place of the editor's own source note; null
   * when it has nothing to say. One key: at the right of the field's label row; several: one note
   * under a row of fields. `own` is the editor's note, for the host to keep. `put` writes values
   * through the form's own commit; absent where the form offers none.
   */
  renderFieldSource?(fieldKeys: readonly string[], own: ReactNode, put?: GeometryFieldPut): ReactNode;
}

const unavailableGeometryInspectorEvidenceBridge: GeometryInspectorEvidenceBridge =
  Object.freeze({
    renderFieldIndicator: () => null,
  });

export const GeometryInspectorEvidenceContext =
  createContext<GeometryInspectorEvidenceBridge>(
    unavailableGeometryInspectorEvidenceBridge,
  );

export type GeometryInspectorEvidenceContribution = Readonly<{
  Provider: ComponentType<GeometryInspectorEvidenceProviderProps>;
}>;

export type GeometryDetailedJunctionSolverProps = Readonly<{
  elementId: string;
  onAdoptPsi?: (psiWPerMK: number) => void;
  onHostReadinessAction?: (action: Readonly<{
    elementId: string;
    kind: 'assembly_calculator' | 'open_host_element';
  }>) => void;
  /** In a list: what the button is for; `children` is its word. The list shows `LockNotice` once, not under each button. */
  row?: Readonly<{ name: string; onOpen: () => void }>;
  children?: string;
}>;

type GeometryJunctionModel = Readonly<{
  elementsById: Readonly<Record<string, unknown>>;
  floors: readonly unknown[];
  globalOrientationOffset?: number;
}>;

export type GeometryDetailedJunctionSolverContribution = Readonly<{
  Control: ComponentType<GeometryDetailedJunctionSolverProps>;
  /** Why the calculator is locked, and the way to unlock it; nothing when it is not. */
  LockNotice: ComponentType;
  /** Linear thermal bridges in groups that the calculator takes as one junction. */
  groupAlike(bridges: readonly unknown[], model: GeometryJunctionModel): unknown[][];
  /** What changed at a thermal bridge since its ψ was calculated; null when nothing did. */
  changedSinceCalculation(bridge: unknown, model: GeometryJunctionModel): string | null;
}>;

export type GeometryProductCatalogueSystemContext = Readonly<{
  active: boolean;
  element: unknown;
  elementsById: Readonly<Record<string, unknown>>;
  elementVersion: number;
  onApply(payload: Readonly<{
    subcategory: string;
    extraJson: Record<string, unknown>;
  }>): void;
}>;

type GeometryProductCatalogueAdvancedHotWaterContext = Readonly<{
  element: unknown;
  elementsById: Readonly<Record<string, unknown>>;
  flat: boolean;
  onPatchExtraJson: (
    update: (current: Record<string, unknown>) => Record<string, unknown>,
  ) => void;
}>;

export type GeometryProductCandidate = Readonly<{
  id: number;
  label: string;
  technology_type: string;
  radiator_type?: string;
  height?: string;
  /** Why the target cannot run this product, where it cannot: the picker lists it disabled with this reason. */
  unsupported?: string;
}>;

/** A system that needs a product, as the selected target's conversion reports it. */
export type GeometryProductSlot = Readonly<{
  /** Model path of the system object in the converted model. */
  path: string;
  system_type: string;
  product_id?: number | null;
  /** `product`: picked on the element or by a model setting; `default`: chosen by a rule. */
  source: 'product' | 'default';
  label?: string | null;
  /** How the product was chosen, or what the user must pick. */
  rule: string;
  technology_types: readonly string[];
  /** What the slot falls back to when the element's own pick is removed. */
  default_source?: 'single_product' | 'model_setting' | null;
  /** Every product the slot accepts; radiators carry their type and height. */
  candidates: readonly GeometryProductCandidate[];
  /** Name of the Geometry CSV row the system comes from. */
  row?: string;
  /** Model path of that row's own object; `path` is below it. */
  row_path?: string;
}>;

/** Plain words for the HEM Database technology types, for chips and pickers. */
const PRODUCT_TECHNOLOGY_LABELS: Readonly<Record<string, string>> = {
  'Air Powered Showers': 'Air-powered shower',
  'Air Source Heat Pump': 'Air source heat pump',
  'Booster Heat Pump': 'Booster heat pump',
  'Centralised MEV': 'Centralised MEV',
  'Centralised MV': 'Centralised MV',
  'Centralised MVHR': 'Centralised MVHR',
  'Column Radiator': 'Column radiator',
  'Combi Boiler': 'Combi boiler',
  'Convector Radiator': 'Convector radiator',
  'Cooker boiler': 'Cooker boiler',
  'Decentralised MEV': 'Decentralised MEV',
  'Direct Electric': 'Direct electric heater',
  'Electric Battery': 'Electric battery',
  'Electric Boiler': 'Electric boiler',
  'Exhaust Air MEV Heat Pump': 'Exhaust air heat pump (MEV)',
  'Exhaust Air MVHR Heat Pump': 'Exhaust air heat pump (MVHR)',
  'Exhaust Air Mixed Heat Pump': 'Exhaust air heat pump (mixed)',
  'Fan Coils': 'Fan coil',
  'Flue Gas Heat Recovery System': 'Flue gas heat recovery',
  'Ground Source Heat Pump': 'Ground source heat pump',
  'Heat Battery DryCore': 'Dry-core heat battery',
  'Heat Battery PCM': 'PCM heat battery',
  'Heat Interface Unit': 'Heat interface unit',
  'Heat Network': 'Heat network',
  'Hot Water Only Heat Pump': 'Hot-water-only heat pump',
  'Hybrid Heat Pump': 'Hybrid heat pump',
  'Instantaneous WWHRS': 'Instantaneous WWHRS',
  'Primary Thermal Store': 'Primary thermal store',
  'Regular Boiler': 'Regular boiler',
  'Room Heater': 'Room heater',
  'Smart Hot Water Tank': 'Smart hot water tank',
  'Solar Thermal': 'Solar thermal collector',
  'Solid Fuel Boiler': 'Solid fuel boiler',
  'Storage Heaters': 'Storage heater',
  UnderfloorHeating: 'Underfloor heating',
  'Warm Air Heaters': 'Warm air heater',
  'Water Source Heat Pump': 'Water source heat pump',
};

/** A technology type in plain words; a type this table lacks shows as the data names it. */
export const productTechnologyLabel = (type: string): string => PRODUCT_TECHNOLOGY_LABELS[type] ?? type;

export type GeometryProductSlotContext = Readonly<{
  slot: GeometryProductSlot;
  element: Readonly<Record<string, unknown>>;
  /** Merge a change into the element's existing extra_json. */
  onPatchExtraJson(
    update: (current: Record<string, unknown>) => Record<string, unknown>,
  ): void;
}>;

export type GeometryProductCatalogueContribution = Readonly<{
  hasAppliedSystemData(extraJson: unknown): boolean;
  /** The picker shown under a product slot's source chip; without it the chip only informs. */
  renderProductSlot?(context: GeometryProductSlotContext): ReactNode;
  /** The picker already shows the slot's product by the chip's name, so the chip would repeat it. */
  pickerShowsProduct?(slot: GeometryProductSlot, element: Readonly<Record<string, unknown>>): boolean;
  prefetchSystemSource?(): void;
  renderSystemSource(context: GeometryProductCatalogueSystemContext): ReactNode;
  renderAdvancedHotWaterAction(
    context: GeometryProductCatalogueAdvancedHotWaterContext,
  ): ReactNode;
}>;

export type GeometryConstructionDetailCandidate = Readonly<{
  key: string;
  label: string;
  psiWPerMK: number;
  value: unknown;
}>;

export type GeometryConstructionDetailsContribution = Readonly<{
  isEnabled(): boolean;
  listCandidates(
    profile: unknown,
    junctionType: string,
  ): readonly GeometryConstructionDetailCandidate[];
  selectedCandidateKey(extraJson: unknown): string;
  mergeCandidate(
    extraJson: Record<string, unknown>,
    candidate: GeometryConstructionDetailCandidate | undefined,
  ): Record<string, unknown>;
}>;

export type GeometryInspectorElementFieldsContext = Readonly<{
  /** The one element currently shown in the Details inspector. */
  element: Readonly<Record<string, unknown>>;
  /**
   * Merge a host-owned field into the element's existing extra_json. With several selected, `update`
   * runs once for each of them and gets that element as `target`; the writes are one undo step.
   */
  onPatchExtraJson(
    update: (current: Record<string, unknown>, target?: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  ): void;
  /**
   * Several elements are selected: `element` holds the extra_json values they share, and a
   * patch applies to each of them.
   */
  multiple?: boolean;
  /** With several selected, each of them. */
  elements?: readonly Readonly<Record<string, unknown>>[];
  /** With several elements selected, the extra_json keys whose values differ between them. */
  mixed?: readonly string[];
  /** With several selected: they share one construction (the planes of one roof), so a mixed value is an error. */
  mustMatch?: boolean;
  /**
   * The element's "Thermal values from" method (geometry-editor `lib/thermalMethod.ts`): with
   * 'band' the age band and construction show; otherwise only the fields HEM still reads.
   * Absent: no method applies, so all show.
   */
  thermalMethod?: 'band' | 'calculation' | 'u_value';
  /**
   * 'more': render only the fields that go under the editor's "More" group. 'age_band': only the
   * age band, for selected elements of several construction types. Absent: the others.
   */
  section?: 'more' | 'age_band';
  /** Shown directly under the element's age band (an existing building's "Select this part"). */
  ageBandNote?: ReactNode;
  /** The form shows a value the home already answers as a line, with one source for the group (UI conventions §3). */
  lines?: boolean;
  /** The age band shows once elsewhere (one for selected elements of several construction types): leave it out. */
  omitAgeBand?: boolean;
}>;

type GeometryInspectorElementFieldsContribution = Readonly<{
  /** Element types for which this host-provided Details field is relevant. */
  elementTypes: readonly string[];
  render: ComponentType<GeometryInspectorElementFieldsContext>;
}>;

/**
 * Host fields shown on a glazed element right after its Opening section. A field marks
 * its row with `data-host-field-key` so validation rows can focus it.
 */
type GeometryInspectorOpeningFieldsContribution = Readonly<{
  /** Also shown for several selected windows (`multiple`), where a change applies to each. */
  render: ComponentType<GeometryInspectorElementFieldsContext>;
  /** Window extra_json keys the next window drawn takes from the last one (lib/windowCarry.ts). */
  carryKeys?: readonly string[];
}>;

export type GeometryInspectorOpeningPartFieldsContext = Readonly<{
  /** The glazed element whose `window_part_list` holds the part. */
  element: Readonly<Record<string, unknown>>;
  /** The part's position in `window_part_list`; its row is labelled "Opening {partIndex + 1}". */
  partIndex: number;
  /** Replace the part's list entry. Host keys on it start with `_`, so the converter drops them. */
  onPatchPart(update: (current: Record<string, unknown>) => Record<string, unknown>): void;
}>;

/**
 * Host fields in each row of a window with two or more opening parts. A field marks its row with
 * `data-host-field-key` so validation rows can focus it.
 */
type GeometryInspectorOpeningPartFieldsContribution = Readonly<{
  render: ComponentType<GeometryInspectorOpeningPartFieldsContext>;
  /**
   * Window extra_json keys that describe its one opening. Adding a second part moves them onto part 1; when one part
   * is left, its `_` keys move back onto the window.
   */
  openingKeys?: readonly string[];
}>;

/** A host's one-line note under a window's Blinds / curtains, from its saved treatment; null for none. */
type GeometryWindowTreatmentNoteContribution = Readonly<{
  note(treatment: unknown, treatmentUi: unknown): string | null;
}>;

export type GeometrySpaceLabelFieldsContext = Readonly<{
  /** The Space Labeller row this field belongs to. */
  label: Readonly<{ id: string; name: string; room_type: string; extra_json?: Record<string, unknown> }>;
  /** Merge a host-owned field into the label's existing extra_json. */
  onPatchExtraJson(
    update: (current: Record<string, unknown>) => Record<string, unknown>,
  ): void;
}>;

export type GeometrySpaceLabelFieldsContribution = Readonly<{
  render: ComponentType<GeometrySpaceLabelFieldsContext>;
  /** A control above the rows that changes what every row shows; renders nothing when it has nothing to offer. */
  header?: ComponentType;
}>;

/**
 * Element values the host keeps but is not using now (overheating's, while it is off): the panel's kept-values line
 * lists those the selected elements hold, with Clear. `reason` finishes "Not used while ...". A key a host component
 * on the panel still shows must not be here.
 */
export type GeometryUnusedKeysContribution = Readonly<{
  reason: string;
  keys: readonly Readonly<{ key: string; label: string; unit?: string }>[];
}>;

export type GeometryInspectorContributions = Readonly<{
  evidence: GeometryInspectorEvidenceContribution | null;
  detailedJunctionSolver: GeometryDetailedJunctionSolverContribution | null;
  productCatalogue: GeometryProductCatalogueContribution | null;
  constructionDetails: GeometryConstructionDetailsContribution | null;
  elementFields: GeometryInspectorElementFieldsContribution | null;
  openingFields: GeometryInspectorOpeningFieldsContribution | null;
  openingPartFields: GeometryInspectorOpeningPartFieldsContribution | null;
  windowTreatmentNote: GeometryWindowTreatmentNoteContribution | null;
  spaceLabelFields: GeometrySpaceLabelFieldsContribution | null;
  unusedKeys: GeometryUnusedKeysContribution | null;
}>;

export function defineGeometryInspectorContributions(
  contributions: Partial<GeometryInspectorContributions>,
): GeometryInspectorContributions {
  return Object.freeze({
    evidence: contributions.evidence ?? null,
    detailedJunctionSolver: contributions.detailedJunctionSolver ?? null,
    productCatalogue: contributions.productCatalogue ?? null,
    constructionDetails: contributions.constructionDetails ?? null,
    elementFields: contributions.elementFields ?? null,
    openingFields: contributions.openingFields ?? null,
    openingPartFields: contributions.openingPartFields ?? null,
    windowTreatmentNote: contributions.windowTreatmentNote ?? null,
    spaceLabelFields: contributions.spaceLabelFields ?? null,
    unusedKeys: contributions.unusedKeys ?? null,
  });
}

export const emptyGeometryInspectorContributions =
  defineGeometryInspectorContributions({});
