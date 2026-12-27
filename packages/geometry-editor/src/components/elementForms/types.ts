// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Contract for per-element-family form modules extracted from ElementCreator.
// A module owns one family's slice of the five parallel structures the
// orchestrator used to carry inline: state declarations, hydrate-on-select,
// reset, build-new-element payload, and the attribute-panel fields. The
// orchestrator calls every module's useFormState unconditionally on each
// render (hook-rule requirement — matching the old always-declared state) and
// dispatches the other operations through its registry by element type.

import type { ReactNode } from 'react';
import type { GeometrySchemaMode, GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import type { GeometryFieldPut } from '../../../../geometry-editor-host/src/inspectorContributions';
import type {
  GeometryDetailedJunctionSolverContribution,
  GeometryProductCatalogueContribution,
  GeometryWorkspaceResourcePort,
} from '../../../../geometry-editor-host/src';
import type { BuildingElementTransparent, Element, ElementType, Floor } from '../../geometry/types';
import type { CanvasShape } from '../../lib/shapeUtils';
import type { ThermalMethod } from '../../lib/thermalMethod';
import type { SlopedElementDimensions } from '../../lib/slopedElementDimensions';
import type { TransparentOpeningDerivedValues } from '../../lib/transparentOpeningDerivedFields';
import type { UnheatedPitchedRoofCeilingElevation } from '../../lib/unheatedPitchedRoofCeiling';
import type { NumericDraftInputBinding } from './formPrimitives';
import type { ServiceLineFormGroup } from './serviceLine';
import type { pvShadingNow, TargetSystemDefaults } from '../../types/buildErrors';
import type { TargetBlocked } from '../../lib/buildErrorDisplay';

/** A field control's id, from `fieldId`: unique in the editor. */
export type FieldId = string & { readonly __fieldId: true };
/**
 * What a field label names: the control with this id (the label is its `<label htmlFor>`), or a `group` of controls
 * (a segmented control, a table of rows), whose `aria-labelledby` is this id.
 */
export type FieldLabelTarget = FieldId | { readonly group: FieldId };
export type RenderFieldLabel = (
  target: FieldLabelTarget,
  fieldLabel: string,
  targetElementType?: string,
  evidenceFieldKey?: string,
  source?: ReactNode,
  options?: FieldSourceOptions,
) => ReactNode;

/** Mirrors the orchestrator's locally-defined `Selection` type structurally
 * (that type isn't exported, so modules use this shape instead). */
export interface ElementFormSelection {
  type: 'zone' | 'element' | 'global' | 'dormer';
  id: string;
  isPlaceholder?: boolean;
}

/** OnSiteGeneration's soft host-roof link: derived pitch/orientation360/
 * base_height from the roof a panel sits on, computed by the orchestrator
 * (it needs the full elementsById + floors graph, not just this module's
 * state) and passed straight through for the "From <roof>" hint + Reset. */
interface OnSiteHostDerivation {
  hostId: string;
  hostName: string;
  derived: { base_height?: number; pitch?: number; orientation360?: number };
}

/** Bindings onto the wall family's shared state (BuildingElementOpaque/
 * Transparent/Ground/PartyWall/Adjacent), owned by useWallSharedFormState
 * (wallShared.tsx); the derived wall values come from useWallFamilyFormState
 * (wallFamily.tsx). WindowShading, ContextShading, and Vents share pieces of this
 * state with the wall family and MUST read/write it only through these bindings. Captured once by
 * a module's useFormState (which does receive ctx) and carried in its returned
 * state so hydrate/reset/renderPanel (which mostly don't) can
 * still reach it — the same passthrough precedent as OnSiteGeneration's
 * getCurrentOrientation. */
interface ElementFormSharedCtx {
  /** WindowShading/ContextShading's editable height field; also
   * BuildingElementGround's hydrate (elementForms/
   * buildingElementGround.tsx) — Ground never renders it, but preserves the
   * legacy hydrate write for byte-identical behaviour. */
  heightInput: NumericDraftInputBinding;
  /** WindowShading's editable distance field; ContextShading's read-only computed
   * distance display. */
  distanceInput: NumericDraftInputBinding;
  /** The unextracted wall family's (Opaque/Transparent/adjacent) width field;
   * also BuildingElementGround's (elementForms/buildingElementGround.tsx) —
   * Ground is the first ctx.shared consumer to need this one (the five
   * earlier consumers never did). */
  widthInput: NumericDraftInputBinding;
  /** The unextracted wall family's (Opaque/Transparent/Ground/adjacent) area
   * field; also WetEmitter's UFH-only area field (elementForms/wetEmitter.tsx),
   * read/written ONLY via ctx.shared — same precedent as heightInput/
   * distanceInput above. */
  areaInput: NumericDraftInputBinding;
  /** The wall family's (Opaque/Transparent) Base Height (m) schema field —
   * Transparent's first ctx.shared consumer (elementForms/
   * buildingElementTransparent.tsx, slice-6 brief STAGE 3). Distinct from
   * Adjacent-like's own exclusive `_base_height`-backed
   * adjacentViewerBaseHeightInput (see adjacentLikeElement.tsx's header) and
   * from Ground, which has no schema base_height field at all. */
  baseHeightInput: NumericDraftInputBinding;
  parentElement: string;
  setParentElement: (value: string) => void;
  pitch: number;
  setPitch: (value: number) => void;
  /** Draft-string commit for the typed pitch input (origin/main PR #31 "Let pitch carry
   * decimals") — one shared instance owned by wallShared.tsx, bridged the same way as
   * `pitch`/`setPitch` above so wallPitchField.tsx's renderWallPitchField (and any future
   * consumer) can read it via ctx.shared without each wall-family module standing up its
   * own useNumericDraftInput call (which would violate Rules of Hooks: only one of
   * Opaque/Transparent/Adjacent-like's build()/renderPanel() runs per render). */
  pitchDraftInput: NumericDraftInputBinding;
  orientation360: number;
  setOrientation360: (value: number) => void;
  /** Commits an edited orientation360, rotating sloped polygons/2-point lines in
   * plan — the same wall-family geometry logic used by Vents' own copy of the
   * pitch/orientation editing UI; stays orchestrator-owned since walls use it too. */
  applyOrientationToGeometry: (desiredOrientationDeg: number) => void;
  /** Sets WetEmitter's selected SpaceHeatSystem name (elementForms/wetEmitter.tsx) —
   * NOT a wall-family field, but bridged here for the same structural reason:
   * ElementFormRenderCtx.renderSpaceHeatSystemPicker (the orchestrator-owned
   * System<->WetEmitter bridge, slice-5 brief decision (f).1) is a zero-arg
   * callback that both displays and writes this value from handlers defined
   * earlier in ElementCreator's render than WetEmitter's module state would
   * exist, so it cannot receive that state as a call-time argument. Keeping
   * spaceHeatSystem as orchestrator state bridged through ctx.shared — same
   * shape as parentElement/pitch/orientation360 above — resolves the seam
   * without changing the picker callback's locked `() => ReactNode` contract.
   * See elementForms/wetEmitter.tsx's header for the full writeup. */
  setSpaceHeatSystem: (value: string) => void;
}

export interface ElementFormStateCtx {
  schemaPort: GeometrySchemaPort;
  schemaMode: GeometrySchemaMode;
  /** The orchestrator's current "active family" UI state (the still-inline
   * ElementTypePicker/hydrate-effect-driven `elementType` local state) — added
   * for System's module (slice-5 stage 3): several of System's moved pieces
   * (systemPresetDirectory's useKeyedState key, selectedSystemElement(+Full),
   * systemSwitchNeedsWarning/requestSystemUiMode's isSystemElementType check)
   * must gate on "is System currently the displayed family", which is this
   * flag, not derivable from selection alone (selection can point at a System
   * element while the user has manually retyped the *displayed* family via
   * ElementTypePicker without an intervening selection change — a real,
   * legacy-preserved edge case). No other extracted module has needed this;
   * System-only consumer. */
  elementType: ElementType;
  commitElementNumericField: (field: string) => (value: number | '') => void;
  /** Needed by modules (e.g. Lighting's powerInput) whose numeric-input commit
   * callback writes more than a single field and must go through the generic
   * existing-element draft committer instead of commitElementNumericField. */
  commitExistingElementDraft: (overrides?: Partial<Element>) => void;
  /** Appliance's valid-keys list, sourced from the schema port + FHS/core
   * mode — orchestrator-wide concerns this module doesn't own. */
  applianceKeyOptions: readonly string[];
  /** Needed by OnSiteGeneration's commit/sync helpers, which read the
   * currently selected element directly (legacy behaviour). */
  selection: ElementFormSelection | null;
  getElementById: (id: string) => Element | undefined;
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
  setSlopePitchAxis: (id: string, axis: 'bottom-edge' | 'orientation') => void;
  /** OnSiteGeneration's sloped-panel orientation commit needs the current
   * global plan-rotation offset to rotate coordinates in place. */
  getGlobalOrientationOffset: () => number;
  /** The storeys, subscribed: a wall's area net of its openings depends on them. */
  floors: Floor[];
  /** OnSiteGeneration's canvas-sync effect needs the shared orientation
   * calculation (walls, roofs, and panels all recompute it the same way);
   * it stays orchestrator-owned since other, non-extracted cases use it too. */
  getCurrentOrientation: (element: Element) => number | undefined;
  /** Version counter bumped when the selected element's coordinates change on
   * canvas — drives OnSiteGeneration's re-sync effect. */
  selectedElementV: number;
  /** Wall-family bindings shared with WindowShading/ContextShading/Vents — see
   * ElementFormSharedCtx. */
  shared: ElementFormSharedCtx;
  /** Full element index, needed by WindowShading/ContextShading/Vents' parent-
   * and window-by-name lookups — the same `elementIds.map(id => elementsById[id])`
   * pattern used throughout the orchestrator. */
  elementIds: readonly string[];
  elementsById: Record<string, Element>;
  /** Service-line trio shared form group (TBL/MVD/WP) — single instance created by
   * the orchestrator via useServiceLineFormState; the orchestrator also reads `mode`
   * for the shared shape picker, which is why it is not module-owned. */
  serviceLine: ServiceLineFormGroup;
  /** System's preset IO (readText/list of input/batch_parameters/{dir}/*.json) —
   * the same host-provided port ElementCreator receives as a prop, threaded
   * through so System's module can read/write presets without the
   * orchestrator's `workspaceResourcePort` prop leaking into the generic ctx
   * by any other name. */
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** System's `applySystemPresetChange` needs the selected element's zone
   * NAME (not just its id) to seed a preset's `Zone` field, rather than
   * exposing the raw zones/getZoneById store surface generically.
   * System-only consumer. */
  getZoneNameForElementZoneId: (zoneId: unknown) => string | null;
  /** Derived base_height from the selected floor's Z-level and cumulative
   * storey heights below (effective storey heights bake in wall-derived
   * heights + user overrides) — orchestrator-owned because it closes over
   * elementFloorId/floors/allElements, none of which a module holds.
   * Transparent's hydrate-time auto-sync effect (elementForms/
   * buildingElementTransparent.tsx, slice-6 brief STAGE 3) uses it as the
   * base_height fallback for deriving the window's mid-height when no
   * explicit base_height is set — same underlying local already exposed at
   * render time via ElementFormRenderCtx.derivedBaseHeight below (stage 2),
   * now also needed at hook time. Transparent-only consumer as of this
   * stage. */
  derivedBaseHeight: number;
  /** Transparent's hydrate needs the derived opening mid-height/max-open-
   * area (computed from the full floors + elements graph via
   * geometryStore.getState(), not the reactive per-render locals — same
   * hydrate-time-freshness reasoning as legacy) to seed the refs its own
   * render-time auto-sync effect guards against clobbering manual overrides
   * with. Orchestrator-owned because it needs that full graph, same
   * "computed orchestrator-side, threaded as a callback" precedent as
   * getGlobalOrientationOffset/getCurrentOrientation above. Transparent-only
   * consumer. */
  getTransparentOpeningDerivedValues: (element: BuildingElementTransparent) => TransparentOpeningDerivedValues;
}

/** How the host may name a field's source: `put` writes through the form's commit; `inRow` leaves it to the row's note. */
export type FieldSourceOptions = { put?: GeometryFieldPut; inRow?: boolean };

export interface ElementFormRenderCtx {
  elementType: ElementType;
  fieldUnit: (fieldKey: string) => string | undefined;
  /** The id of a field's control in this editor (`renderFieldLabel` and the control take the same one). */
  fieldId: (fieldKey: string) => FieldId;
  /** A field label tied to its control or group (`FieldLabelTarget`), with its tooltip, evidence line and source. */
  renderFieldLabel: RenderFieldLabel;
  /** The host's one note under a row of fields (a window's width, height and sill); null when it has none. */
  renderRowSource: (fieldKeys: readonly string[], put: GeometryFieldPut) => ReactNode;
  renderFieldLabelWithComparisonIndicator: (
    target: FieldLabelTarget,
    label: string,
    elementType: string,
    indicatorMessages?: readonly string[],
    evidenceFieldKey?: string,
    source?: ReactNode,
  ) => ReactNode;
  registerBaseFieldRefs: (fieldKeys: string | string[]) => (node: HTMLDivElement | null) => void;
  /** Singular variant used verbatim by OnSiteGeneration's legacy render code
   * — unlike registerBaseFieldRefs, it does not also register a camelCase key. */
  registerBaseFieldRef: (fieldKey: string) => (node: HTMLDivElement | null) => void;
  getFieldValidationIssue: (fieldName: string, value: unknown) => string | null;
  /** The field's error or warning (a local check first, then the element's own validation). */
  getFieldValidationState: (fieldName: string, value: unknown) => { message: string; variant: 'error' | 'warning' } | null;
  /** Element/global-scoped source-comparison indicators for the CURRENT
   * selection, from `sourceComparisonPort.elementInfo(selection.id)`. Same
   * name as the orchestrator's own local (verbatim-greppability bias) —
   * distinguish by scope, not name: this is per-selection, while
   * globalComparisonFieldIndicators below is workspace-wide. Read by
   * MechanicalVentilation's Ventilation Type field and by several
   * not-yet-extracted wall-family fields (e.g. Area). */
  comparisonFieldIndicators: Record<string, readonly string[]>;
  /** Workspace-wide source-comparison indicators, from
   * `sourceComparisonPort.globalInfo()` — unlike comparisonFieldIndicators
   * above, not scoped to the current selection. */
  globalComparisonFieldIndicators: Record<string, readonly string[]>;
  commitExistingElementDraft: (overrides?: Partial<Element>) => void;
  /** Needed by Lighting's guided-mode helpers and OnSiteGeneration's
   * footprint/orientation helpers, which read the currently selected element
   * directly (legacy behaviour, not routed through state). */
  selection: ElementFormSelection | null;
  getElementById: (id: string) => Element | undefined;
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
  /** Generic "change the current selection" capability: a form's link to another element selects it. */
  setSelection: (selection: ElementFormSelection) => void;
  getGlobalOrientationOffset: () => number;
  /** Storeys, for derived values that need elevations (a roof's covered area). */
  getFloors: () => Floor[];
  /** Orchestrator-wide "Elevation above model ground" field (every family's
   * generic elevation control, see elementSupportsGenericElevationControl).
   * BuildingElementGround's panel clears its draft value when a newly-picked
   * floor type no longer supports a viewer elevation — same legacy behaviour,
   * write-only use. */
  elementElevationInput: NumericDraftInputBinding;
  onSiteHostDerivation: OnSiteHostDerivation | null;
  selectedPvDimensionNotes: { width: string; height: string } | null;
  /** Selected element's zone, needed by WindowShading's linked-window dropdown to
   * only list windows from the same zone. */
  elementZoneId: string;
  /** Full element index — see ElementFormStateCtx.elementIds/elementsById. */
  elementIds: readonly string[];
  elementsById: Record<string, Element>;
  /** ThermalBridgeLinear's detailed-junction integration. The Control is a host
   * inspector contribution (an ElementCreator prop) and the readiness action drives
   * orchestrator-owned selection/assembly-calculator state, so both stay
   * orchestrator-provided. */
  thermalBridgeJunction: {
    DetailedJunctionControl: GeometryDetailedJunctionSolverContribution['Control'] | undefined;
    onHostReadinessAction: (action: { elementId: string; kind: 'assembly_calculator' | 'open_host_element' }) => void;
  };
  /** Orchestrator-owned MVHR duct/terminal manager: creates Ductwork/Terminal
   * elements and reads store-level state (selectedMvhrUnit, addElement,
   * geometryStore.getState(), generateUniqueElementName, draw-mode props) with
   * no dependency on MechanicalVentilation's own module state, so it stays in
   * ElementCreator and is injected as a callback. Invoked from
   * MechanicalVentilation's panel when the selected unit is an MVHR. */
  renderMvhrDuctAndTerminalManager: () => ReactNode;
  /** The host's product-catalogue contribution (inspectorContributions.
   * productCatalogue) — System's Sample/PCDB source toggle and PCDB apply flow.
   * Same host-contribution precedent as thermalBridgeJunction above;
   * System-only consumer (not-yet-extracted module), nullable because the host
   * may not provide one. */
  productCatalogue: GeometryProductCatalogueContribution | null;
  /** Host fields for the selected glazed element, shown under Open area. */
  openingFields: ReactNode;
  /**
   * A window's "Thermal values" block (method, then its inputs), shown after its size and position;
   * a party wall's "Thermal values from" control, placed after its cavity type and before its U-value inputs.
   */
  thermalValues: ReactNode;
  /** The selected element's "Thermal values from" method; undefined when it has none. */
  thermalMethod: ThermalMethod | undefined;
  /** A window's "On Wall (S) · faces S" line, first on its panel. */
  windowHost: ReactNode;
  /** A linear bridge's junction type (an `AdvancedFieldsEditor` of that one field), first on its panel. */
  junctionType: ReactNode;
  /** "Edit all N windows": selects every window of this kind for the bulk edit; null for the only one. */
  windowEditAll: ReactNode;
  /** Host fields for one row of the selected window's opening parts; null when the host has none. */
  renderOpeningPartFields: ((partIndex: number) => ReactNode) | null;
  /** Window keys the host's part fields move onto part 1 when a second part is added. */
  openingPartKeys: readonly string[];
  /** The selected System row has a product slot: its picker chooses the system's product, so
   * the sample Category and Preset do not show. */
  systemHasProductSlot: boolean;
  /** The selected element's product slots (`ProductSlotChips`), each a field of its form: the form places them
   * under the type they depend on. Null when nothing is selected. */
  productSlots: ReactNode;
  /** The target's systems take HEM Database products: the FHS sample presets do not show. */
  hemDatabaseProducts: boolean;
  /** An existing-building model (EPC). */
  existingBuilding: boolean;
  /** A field of the selected element the target does not read (`TargetRules.hiddenFields`): no form shows it, and the kept-values line lists a stated one. */
  hidden: (field: string) => boolean;
  /** The values the target's converter derived for blank inputs, by model path (`targetValidation.systemDefaults.derived`). */
  derivedDefaults: TargetSystemDefaults['derived'] | undefined;
  /** An existing home's Fabric tab answers, which a window's own blank fields follow. */
  hemieSettings: Readonly<Record<string, string>> | undefined;
  /** A solar panel array's close shading from the drawn walls (`pvShadingNow`). */
  pvShading: (id: string) => ReturnType<typeof pvShadingNow>;
  /** The drawing changed since the check (`drawingChangedSinceCheck`): the close shading figures are for an older drawing. */
  pvShadingStale: boolean;
  /** With a live target check, the model paths of the fields it blocks the run on (`targetBlockedFields`), or pending: only those are required. */
  targetBlocked: TargetBlocked | undefined;
  /** Orchestrator-owned System<->WetEmitter cross-creation bridge (slice-5
   * brief decision (f).1, CONSERVATIVE option): renders WetEmitter's
   * space-heat-system dropdown, including the "Create space heating"
   * option and the edit-jump link to the selected System element. The six
   * underlying handlers stay in ElementCreator (they read/write allElements,
   * addElement, setSelection/setSelectedElementIds — none of which the generic
   * ctx exposes, matching the renderMvhrDuctAndTerminalManager precedent
   * above). Store-level cross-creation consolidation is explicitly out of
   * scope for this slice. Invoked from WetEmitter's panel. */
  renderSpaceHeatSystemPicker: () => ReactNode;
  /** Orchestrator-owned System<->WetEmitter cross-creation bridge, the System
   * side: renders the linked-emitters dropdown (SpaceHeatSystemEmitterDropdown)
   * and its "Create" actions (radiator, underfloor heating, fan coil) for a selected wet-distribution
   * SpaceHeatSystem. Same decision/precedent as renderSpaceHeatSystemPicker
   * above. Invoked from System's (not-yet-extracted) panel. */
  renderSpaceHeatSystemEmitterManager: () => ReactNode;
  /** Wall-family generic derived render values — computed once per render
   * from the current selection/coordinates and shared by Opaque/Transparent
   * (still inline) and Adjacent-like (elementForms/adjacentLikeElement.tsx,
   * slice-6 brief STAGE 2 — its first consumer). Read-only, render-time-only
   * values, so they live here rather than on ElementFormStateCtx.shared
   * (which is for state multiple modules read AND write). */
  selectedElement: Element | null;
  selectedShape: CanvasShape | null;
  /** Derived from the selected floor + cumulative storey heights below —
   * also read by Opaque's (still inline) base-height reset-target helper. */
  derivedBaseHeight: number;
  derivedPolygonArea: number;
  liveWidthValue: number;
  liveHeightValue: number;
  liveRectArea: number;
  /** Surface-facing dropdown's pitch value for horizontal (0deg/180deg)
   * polygons — reads from the STORE element when possible (they can diverge
   * from local pitch state), not just `pitch`, so re-picking 0deg isn't a
   * no-op. See the orchestrator's own comment at its definition. */
  horizontalPolygonControlPitch: number;
  /** Opaque/Transparent's (still inline) and Adjacent-like's shared Width +
   * Height input pair (with sloped-shape "Use shape calculated" resets and
   * validation). Orchestrator-owned because it closes over several
   * not-yet-extracted locals (getFieldValidationState,
   * selectedSlopedDimensions, wallShapeToggle, etc.) — same render-bridge
   * precedent as renderMvhrDuctAndTerminalManager above. */
  renderLinearDimensionsFields: (
    fieldRef: (fieldKey: string) => (node: HTMLDivElement | null) => void,
    options: { includeWallShape?: boolean; sill?: { label: ReactNode; field: ReactNode; put: (value: number) => void } },
  ) => ReactNode;
  /** Sloped-polygon rectangle dimensions derived from the selected element's
   * coordinates + pitch (null when not a sloped-polygon or dimensions can't
   * be derived) — generic wall-family value, joining the group above in
   * slice-6 brief STAGE 3. NOT Transparent-exclusive (Opaque's not-yet-
   * extracted "Use shape-calculated sloped width/height" reset buttons read
   * the same orchestrator local), but Transparent's sloped-opening
   * rebuild-opening button (elementForms/buildingElementTransparent.tsx) is
   * its first extracted-module consumer — same "generic value, first module
   * consumer" precedent derivedBaseHeight itself set in stage 2. */
  selectedSlopedDimensions: SlopedElementDimensions | null;
  /** Sets the shared parentElement/pitch/orientation360 from a chosen host
   * element by name, then patches the selected element's own coordinates/
   * pitch/orientation to match (BuildingHostedLinearParentPatch). Used by
   * Opaque's dormer host-roof picker (still inline) and Transparent's
   * "Linked Wall" picker (elementForms/buildingElementTransparent.tsx,
   * slice-6 brief STAGE 3) — orchestrator-owned because it closes over
   * elementIds/elementsById/geometryStore/selection, none of which a module
   * holds; same renderLinearDimensionsFields-style render-bridge precedent
   * above. */
  /** Returns why a window or door cannot go on that host, and then changes nothing. */
  applyHostedParentElement: (value: string, emptyParentValue: string | null) => string | null;
  /** Orchestrator-owned dormer bundle machinery (slice-6 brief decision 2):
   * renders Opaque's dormer-anchor editing fields (host roof, dormer shape/
   * dimensions, roof pitches, window parameters). Dormers write across the
   * Opaque anchor AND its Transparent siblings (regenerateDormerAnchor + the
   * per-sibling regeneration loop) — no single module may own that, so this
   * stays a zero-arg callback closing over the dormer draft inputs/
   * commitDormerAnchorChanges/etc., same renderMvhrDuctAndTerminalManager /
   * renderSpaceHeatSystemPicker precedent. Invoked from Opaque's module
   * (elementForms/buildingElementOpaque.tsx, slice-6 brief STAGE 4) when
   * `isDormerAnchorElement(selectedElement)` is true — see that module's
   * header for how the dormer-anchor check itself reaches the module
   * (reusing selectedElement above, not a new boolean field). Stage 5
   * (dormer bundle proper) still owns everything this callback closes over. */
  renderDormerBundleEditor: () => ReactNode;
  /** Opaque's "Flip 180°" wall-orientation action (elementForms/
   * buildingElementOpaque.tsx, slice-6 brief STAGE 4) — a dedicated
   * geometry-aware store action (rotates coordinates, not a plain field
   * patch), so it can't be reconstructed from the generic `updateElement`
   * patcher above. Opaque-only consumer as of this stage. */
  flipElementOrientation: (elementId: string) => void;
  /** Opaque's "Ceiling / heat-loss boundary elevation" suggestion
   * (elementForms/buildingElementOpaque.tsx, slice-6 brief STAGE 4) —
   * orchestrator-computed because it needs the full floors + elements graph
   * (via withEffectiveStoreyHeights), which no module holds — same
   * "computed orchestrator-side, threaded as a plain render-time value"
   * precedent as onSiteHostDerivation/selectedPvDimensionNotes above (not a
   * callback: already fully resolved for the current selection by render
   * time). Opaque-only consumer. */
  unheatedPitchedRoofCeilingElevationSuggestion: UnheatedPitchedRoofCeilingElevation | null;
}

export interface ElementFormModule<S> {
  type: ElementType;
  /** Hook: must be called unconditionally by the orchestrator every render. */
  useFormState(ctx: ElementFormStateCtx): S;
  /** Populate form state from a selected element. One path for element and
   * global selections — extract separate paths only if the legacy branches
   * genuinely differed for this family. */
  hydrate(state: S, element: Element): void;
  /** This family's share of the legacy resetFormFields. */
  reset(state: S): void;
  /** This family's case of renderAttributePanel. */
  renderPanel(state: S, ctx: ElementFormRenderCtx): ReactNode;
  /** Fields this family puts under the advanced editor's "More" (`hostMoreFields`), when it has any. */
  renderMore?(state: S, ctx: ElementFormRenderCtx): ElementFormMore | null;
  /** This family's case of getElementSubtype, when it has one. Several legacy
   * cases return `x || undefined` rather than a bare string, so this must
   * allow undefined too. */
  subtype?(state: S): string | undefined;
}

/** A module bound to its live state for uniform dispatch by the orchestrator. */
export interface ElementFormInstance {
  hydrate(element: Element): void;
  reset(): void;
  renderPanel(ctx: ElementFormRenderCtx): ReactNode;
  renderMore(ctx: ElementFormRenderCtx): ElementFormMore | null;
  subtype(): string | undefined;
}

/** `reveal`: the keys of its fields that need a value now; each new one opens More (`GroupAccordion`). */
export type ElementFormMore = { fields: ReactNode; stated: boolean; labels: readonly string[]; keys?: readonly string[]; reveal?: string };

export function bindElementFormModule<S>(
  module: ElementFormModule<S>,
  state: S,
): ElementFormInstance {
  return {
    hydrate: (element) => module.hydrate(state, element),
    reset: () => module.reset(state),
    renderPanel: (ctx) => module.renderPanel(state, ctx),
    renderMore: (ctx) => module.renderMore?.(state, ctx) ?? null,
    subtype: () => module.subtype?.(state),
  };
}
