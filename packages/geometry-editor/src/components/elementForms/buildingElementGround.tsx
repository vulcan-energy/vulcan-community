// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// BuildingElementGround form family, extracted from ElementCreator's five
// inline structures (slice-6 brief, STAGE 1). Ground is the wall family's
// first extracted member — the other four (Opaque/Transparent/PartyWall/
// Adjacent-like) remain inline until later stages.
//
// Beyond the five ElementFormModule methods, Ground owned a cluster of
// derived useMemo/useCallback/useEffect hooks in ElementCreator that exist
// solely to feed those five methods (the perimeter/area derivations, the
// U-value/extra_json autofill sync effect, and the "sync thickness_walls
// from adjacent wall assemblies" feature). Per the OnSiteGeneration/System
// precedent (arbitrary hooks live inside a module's own useFormState, not
// just the five contract methods), all of that moved into useFormState here
// rather than staying split across ElementCreator.
//
// width/height/area/parentElement are shared with the wall family via
// ctx.shared (same precedent as windowShading/contextShading/vents) —
// captured into this module's own returned state during useFormState so
// hydrate/reset/renderPanel (which mostly don't receive
// ctx) can still reach them. Ground is the first ctx.shared consumer that
// needs `widthInput` (the other five consumers never did), so
// ElementFormSharedCtx gained that one field — see types.ts.
//
// No layers bridge was needed. Ground's own attribute panel has no layers
// interaction at all: the inline layers used by
// Opaque/Ground/PartyWall/AdjacentUnconditioned are rendered
// generically in ElementCreator's own JSX body (outside any per-family
// case), reading only `elementType` — untouched by this move. The
// "Use Assembly" wall-thickness sync feature inside Ground's own panel
// (resyncGroundThicknessWallsFromAssemblies/groundWallThicknessAutofill)
// needed no bridge either — it only reads generic ctx capabilities
// (selection/getElementById/elementsById/updateElement), already exposed.
//
// A handful of ElementCreator's OWN still-inline, orchestrator-retained code
// (elementFieldPresentation's `floorType` prop, the orchestrator-owned
// inline layers' floor type and pitch per decision 10, the
// two elementSupportsGenericElevationControl call sites, and the layers' apply Ground
// branch) reads floorType/thicknessWallsInput. Rather than inventing a bridge for these, this
// module reuses the existing "read the module's own useFormState return
// value directly from orchestrator code" precedent already established for
// systemFormState.systemSubcategory / wetEmitterFormState.subcategory
// (ElementCreator keeps `buildingElementGroundFormState` as a plain local,
// exactly like every other module's `xFormState`) — zero new
// ElementFormStateCtx/ElementFormSharedCtx fields were needed for this.
//
// Two small, genuinely new ElementFormRenderCtx fields WERE needed, both for
// things only reachable at render time:
// - `setSelection`: the wall thickness tag names its source walls, each a
//   link that selects it.
// - `elementElevationInput`: the floor-type dropdown clears the *shared*
//   generic elevation input's draft value when the newly-picked floor type
//   no longer supports a viewer elevation. This input is orchestrator-wide
//   (every family's "Elevation above model ground" field), so only write
//   access via the renderPanel ctx was needed; kept as the full binding for
//   symmetry with heightInput/areaInput on ElementFormSharedCtx.
//
// readFiniteNumber, formatToTwoDecimals,
// INLINE_FIELD_NOTE_STYLE (now the field-source-note class): RESOLVED in slice-6 STAGE 6 — these tiny pure
// helpers/constants used to be duplicated locally (not exported from
// ElementCreator.tsx; importing them would have created an
// orchestrator<->module import cycle) because they had other callers left
// behind in ElementCreator.tsx that couldn't just move with this module. Now
// all four live in formPrimitives.ts — already a dependency of every
// wall-family module, so cycle-free — and both this module and
// ElementCreator.tsx import the same definition; see formPrimitives.ts's own
// comment for the full writeup.
//
// selectedGroundElement/selectedGroundShape are local, Ground-narrowed
// re-derivations of ElementCreator's own generic `selectedElement`/
// `selectedShape` (used by every family, so they stay orchestrator-side) —
// same computation (selection + selectedElementV -> getElementById; then
// getElementShape), just independently computed here instead of threaded
// in. Likewise `derivedGroundArea`'s polygon branch inlines the same
// calculatePolygonArea computation as the orchestrator's generic
// `derivedPolygonArea` (also multi-family, stays put) rather than adding a
// second intermediate memo for a value only Ground's line-vs-polygon branch
// consumes.
//
// latestElementsByIdRef.current (used by the legacy commitGroundPerimeter)
// is replaced with ctx.elementsById: both hold the same current-render
// elementsById snapshot — the ref exists in ElementCreator so effects and
// stored callbacks avoid a stale closure, but useFormState already reruns
// with a fresh ctx every render, so ctx.elementsById is exactly as current.

import { editorFieldLabel } from '../../lib/modelPresets';
import { readFiniteNumber } from '../../lib/jsonTypes';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatSourceValue } from '../../lib/fieldSource';
import { roundToTwoDecimals } from '../../geometry/constants';
import { calculatePolygonArea } from '../../lib/polygonSync';
import { getElementShape } from '../../lib/shapeUtils';
import {
  deriveAutomaticGroundTotalAreas,
  groundPerimeterProblem,
  groundTotalAreaMismatch,
} from '../../lib/groundFloorArea';
import { GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR } from '../../lib/overrideProvenance';
import {
  computeWeightedExternalWallAssemblyThicknessDetailsForGroundElement,
  computeWeightedExternalWallAssemblyThicknessForGroundElement,
  groundExposedPerimeterManualFlag,
  groundDrawingPerimeter,
  GROUND_EXPOSED_PERIMETER_MANUAL_KEY,
  THICKNESS_WALLS_MANUAL_KEY,
  type SuspendedWallThicknessAutofillResult,
} from '../../lib/groundSuspendedFabricSync';
import {
  GROUND_FLOOR_TYPE_LABELS,
} from '../../lib/groundFloor';
import {
  computeGroundExposedPerimeterDetails,
  drawingGivesPerimeter,
} from '../../lib/groundExposedPerimeter';
import { groundFloorTypeSupportsViewerElevation } from '../../lib/groundFloorSubtype';
import { bayFloorConstruction } from '../../lib/hemieBundles';
import type { BuildingElementGround, Element } from '../../geometry/types';
import { ResetFieldButton } from '../ResetFieldButton';
import { LitButton, Readout, SourceNote } from '../FieldSource';
import { hemieConstructionType, statedBuildType } from '../../lib/hemieFabric';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useGeometryStore } from '../../stores/geometryStore';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import {
  numericInputProps,
  formatConditionalDecimals,
  readExtraJsonRecord,
  useDecimalInput,
  formatToTwoDecimals,
  type NumericDraftInputBinding,
} from './formPrimitives';
import type { ElementFormModule, ElementFormSelection, ElementFormStateCtx } from './types';

const GROUND_LINE_HEIGHT_EXTRA_KEY = '_ground_line_height_m';

type GroundFloorType =
  | ''
  | 'Heated_basement'
  | 'Slab_no_edge_insulation'
  | 'Slab_edge_insulation'
  | 'Suspended_floor'
  | 'Unheated_basement';

// readFiniteNumber/formatToTwoDecimals/
// INLINE_FIELD_NOTE_STYLE (now the field-source-note class): RESOLVED in slice-6 STAGE 6 — all four are now
// imported from formPrimitives.ts (imported above) instead of duplicated
// locally; see that file's own comment for the full writeup.

/** The walls a ground floor's wall thickness comes from, grouped by thickness, for the tag's tooltip: "Wall 1, Wall 2: 0.3 m". */
const groundWallThicknessSourcesText = (sources: SuspendedWallThicknessAutofillResult['sources']) => {
  const byThickness = new Map<number, string[]>();
  for (const source of sources) byThickness.set(source.thicknessM, [...(byThickness.get(source.thicknessM) ?? []), source.label]);
  return [...byThickness].map(([thicknessM, labels]) => `${labels.join(', ')}: ${formatSourceValue(thicknessM)} m`).join(' · ') || undefined;
};

const EMPTY_WALL_THICKNESS_AUTOFILL: SuspendedWallThicknessAutofillResult = {
  valueM: null,
  areaTotalM2: 0,
  sources: [],
  candidateCount: 0,
};

export interface BuildingElementGroundFormState {
  floorType: GroundFloorType;
  setFloorType: (value: GroundFloorType) => void;
  totalAreaInput: NumericDraftInputBinding;
  perimeterInput: NumericDraftInputBinding;
  depthBasementFloorInput: NumericDraftInputBinding;
  thicknessWallsInput: NumericDraftInputBinding;
  groundLineHeightInput: NumericDraftInputBinding;
  /** Shared with the wall family — see module header comment. */
  widthInput: NumericDraftInputBinding;
  heightInput: NumericDraftInputBinding;
  areaInput: NumericDraftInputBinding;
  parentElement: string;
  setParentElement: (value: string) => void;
  derivedGroundEffectiveArea: number;
  autoDerivedTotalArea: number;
  groundTotalAreaManual: boolean;
  groundPerimeterDetails: ReturnType<typeof computeGroundExposedPerimeterDetails> | null;
  groundPerimeterManual: boolean;
  groundPerimeterBreakdownText: string | null;
  resetGroundPerimeterToAuto: () => void;
  resyncGroundThicknessWallsFromAssemblies: () => void;
  groundWallThicknessAutofill: SuspendedWallThicknessAutofillResult;
  liveThicknessWallsValue: number | null;
  selectedGroundShape: ReturnType<typeof getElementShape> | null;
  /** Captured from ElementFormStateCtx so subtype() (which only receives
   * state) can still resolve the currently selected element's persisted
   * floor_type — same precedent as MechanicalVentilationTerminal's
   * getCurrentTerminal. */
  getPersistedFloorType: () => string | undefined;
  /** HEM:EPC takes a park home's ground floor as a park home floor, whatever its floor type (`hemie.rs` floor). */
  parkHomeFloor: boolean;
}

function useFormState(ctx: ElementFormStateCtx): BuildingElementGroundFormState {
  const { selection, getElementById, selectedElementV, elementsById, floors, updateElement } = ctx;
  const [floorType, setFloorType] = useState<GroundFloorType>('');

  const isExistingElementSelection = (): boolean =>
    !!selection && (selection.type === 'element' || selection.type === 'global');

  const commitGroundPerimeter = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = selection as ElementFormSelection;
    const element = getElementById(currentSelection.id);
    if (!element || element.type !== 'BuildingElementGround') {
      ctx.commitExistingElementDraft({ perimeter: value } as Partial<Element>);
      return;
    }

    const extra = readExtraJsonRecord(element.extra_json);
    const nextExtra = { ...extra };
    const autoDetails = computeGroundExposedPerimeterDetails(elementsById, element);
    const autoValue = drawingGivesPerimeter(autoDetails) ? autoDetails.valueM : null;

    if (value === '') {
      delete nextExtra[GROUND_EXPOSED_PERIMETER_MANUAL_KEY];
      ctx.commitExistingElementDraft({
        ...(autoValue != null ? { perimeter: autoValue } : {}),
        extra_json: nextExtra,
      } as Partial<Element>);
      return;
    }

    const rounded = roundToTwoDecimals(value);
    if (autoValue != null && Math.abs(rounded - autoValue) <= 0.01) {
      delete nextExtra[GROUND_EXPOSED_PERIMETER_MANUAL_KEY];
    } else {
      nextExtra[GROUND_EXPOSED_PERIMETER_MANUAL_KEY] = true;
    }
    ctx.commitExistingElementDraft({
      perimeter: rounded,
      extra_json: nextExtra,
    } as Partial<Element>);
  };

  const commitGroundTotalArea = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = selection as ElementFormSelection;
    const current = getElementById(currentSelection.id);
    if (!current || current.type !== 'BuildingElementGround') return;

    const grounds = Object.values(elementsById).filter((element): element is BuildingElementGround =>
      element.type === 'BuildingElementGround' && !element.isPlaceholder,
    );
    const autoValue = deriveAutomaticGroundTotalAreas(grounds).get(current.id) ?? current.area;

    if (value === '' || !Number.isFinite(value) || value <= 0) {
      ctx.commitExistingElementDraft({
        total_area: autoValue,
        [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: false,
      } as Partial<Element>);
      return;
    }

    const rounded = roundToTwoDecimals(value);
    ctx.commitExistingElementDraft({
      total_area: rounded,
      [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: groundTotalAreaMismatch(rounded, autoValue),
    } as Partial<Element>);
  };

  const totalAreaInput = useDecimalInput('', commitGroundTotalArea, { commitOnChange: true });
  const perimeterInput = useDecimalInput('', commitGroundPerimeter, { commitOnChange: true });
  const depthBasementFloorInput = useDecimalInput('', ctx.commitElementNumericField('depth_basement_floor'), { commitOnChange: true });
  const thicknessWallsInput = useDecimalInput('', ctx.commitElementNumericField('thickness_walls'), { commitOnChange: true });
  const groundLineHeightInput = useDecimalInput('', (value) => {
    const element = selection?.type === 'element' ? getElementById(selection.id) : null;
    if (!element || element.type !== 'BuildingElementGround') return;
    const extra = readExtraJsonRecord(element.extra_json);
    updateElement(element.id, {
      extra_json: {
        ...extra,
        [GROUND_LINE_HEIGHT_EXTRA_KEY]: typeof value === 'number' ? value : undefined,
      },
    } as Partial<Element>);
  }, { commitOnChange: true });

  // Keep suspended-ground wall thickness input aligned with the store when `updateElement` bumps `_v`
  // (auto-sync from assemblies, "Use assembly", etc.). The main selection loader intentionally avoids
  // re-running on every selected-element mutation, so we mirror only `thickness_walls` here.
  const thicknessWallsSetValueRef = useRef(thicknessWallsInput.syncValue);
  useEffect(() => {
    thicknessWallsSetValueRef.current = thicknessWallsInput.syncValue;
  }, [thicknessWallsInput.syncValue]);
  useEffect(() => {
    if (selection?.type !== 'element' || !selection.id) return;
    const el = getElementById(selection.id);
    if (!el || el.type !== 'BuildingElementGround') return;
    const tw =
      'thickness_walls' in el && typeof el.thickness_walls === 'number' && Number.isFinite(el.thickness_walls)
        ? roundToTwoDecimals(el.thickness_walls)
        : '';
    thicknessWallsSetValueRef.current(tw);
  }, [selection?.id, selection?.type, selectedElementV, getElementById]);

  // The perimeter follows the walls in the store (`followGroundFabricOnEdit`): mirror it into the
  // field, as for `thickness_walls`, so a resized room shows its new perimeter at once.
  const perimeterSetValueRef = useRef(perimeterInput.syncValue);
  useEffect(() => {
    perimeterSetValueRef.current = perimeterInput.syncValue;
  }, [perimeterInput.syncValue]);
  useEffect(() => {
    if (selection?.type !== 'element' || !selection.id) return;
    const el = getElementById(selection.id);
    if (!el || el.type !== 'BuildingElementGround') return;
    perimeterSetValueRef.current(typeof el.perimeter === 'number' && Number.isFinite(el.perimeter) ? roundToTwoDecimals(el.perimeter) : '');
  }, [selection?.id, selection?.type, selectedElementV, getElementById]);

  // Split out of ElementCreator's combined widthInput/heightInput/areaInput
  // ref-updater effect (which also covers midHeightInput/maxWindowOpenAreaInput,
  // Transparent-owned and left behind) — same "split the combined effect"
  // precedent slice 3 set for serviceLine.tsx / wallShared.tsx.
  const totalAreaInputSetValueRef = useRef(totalAreaInput.syncValue);
  useEffect(() => {
    totalAreaInputSetValueRef.current = totalAreaInput.syncValue;
  }, [totalAreaInput.syncValue]);

  // Ground-narrowed re-derivation of ElementCreator's own generic
  // selectedElement/selectedShape — see module header note.
  const selectedGroundElement = useMemo((): BuildingElementGround | null => {
    void selectedElementV;
    if (!selection?.id) return null;
    const el = getElementById(selection.id);
    return el && el.type === 'BuildingElementGround' ? el : null;
  }, [selection?.id, getElementById, selectedElementV]);

  const selectedGroundShape = useMemo(() => {
    return selectedGroundElement ? getElementShape(selectedGroundElement) : null;
  }, [selectedGroundElement]);

  const derivedGroundArea = useMemo((): number => {
    if (!selectedGroundElement) return 0;
    if (selectedGroundShape === 'line' && selectedGroundElement.coordinates?.length === 2) {
      const [a, b] = selectedGroundElement.coordinates;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const lineHeight = typeof groundLineHeightInput.value === 'number' && Number.isFinite(groundLineHeightInput.value)
        ? Math.max(0, groundLineHeightInput.value)
        : 0;
      return roundToTwoDecimals(length * lineHeight);
    }
    // Same computation as ElementCreator's generic derivedPolygonArea (also
    // used by Opaque/Transparent/Adjacent-like, so it stays orchestrator-side)
    // — inlined rather than threaded, see module header note.
    if (!selectedGroundElement.coordinates || selectedGroundElement.coordinates.length < 3) return 0;
    try {
      return roundToTwoDecimals(calculatePolygonArea(selectedGroundElement.coordinates));
    } catch {
      return 0;
    }
  }, [selectedGroundElement, selectedGroundShape, groundLineHeightInput.value]);

  const derivedGroundEffectiveArea = useMemo((): number => {
    if (!selectedGroundElement) return 0;
    if (selectedGroundShape === 'line') return derivedGroundArea;
    if (typeof selectedGroundElement.area === 'number' && Number.isFinite(selectedGroundElement.area) && selectedGroundElement.area > 0) {
      return roundToTwoDecimals(selectedGroundElement.area);
    }
    return derivedGroundArea;
  }, [selectedGroundElement, selectedGroundShape, derivedGroundArea]);

  const groundTotalsByElement = useMemo(() => {
    const grounds = Object.values(elementsById).filter((element): element is BuildingElementGround =>
      element.type === 'BuildingElementGround' && !element.isPlaceholder,
    );
    if (!selectedGroundElement) return deriveAutomaticGroundTotalAreas(grounds);

    const selectedIndex = grounds.findIndex((element) => element.id === selectedGroundElement.id);
    if (selectedIndex >= 0) {
      const liveGrounds = [...grounds];
      liveGrounds[selectedIndex] = { ...liveGrounds[selectedIndex], area: derivedGroundEffectiveArea };
      return deriveAutomaticGroundTotalAreas(liveGrounds);
    }
    return deriveAutomaticGroundTotalAreas([
      ...grounds,
      { ...selectedGroundElement, area: derivedGroundEffectiveArea },
    ]);
  }, [elementsById, selectedGroundElement, derivedGroundEffectiveArea]);

  const autoDerivedTotalArea = selectedGroundElement
    ? groundTotalsByElement.get(selectedGroundElement.id) ?? derivedGroundEffectiveArea
    : 0;
  const groundTotalAreaManual = selectedGroundElement
    ? selectedGroundElement[GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag] === true
    : false;

  useEffect(() => {
    if (!selectedGroundElement) return;
    const nextTotal = groundTotalAreaManual
      ? selectedGroundElement.total_area
      : autoDerivedTotalArea;
    if (typeof nextTotal === 'number' && Number.isFinite(nextTotal)) {
      totalAreaInputSetValueRef.current(roundToTwoDecimals(nextTotal));
    }
  }, [selectedGroundElement, groundTotalAreaManual, autoDerivedTotalArea]);

  const groundPerimeterDetails = useMemo(() => {
    if (!selectedGroundElement) return null;
    return computeGroundExposedPerimeterDetails(elementsById, selectedGroundElement);
  }, [selectedGroundElement, elementsById]);

  // Entered: marked so, or a stated value that differs from the drawing. Older files carry no
  // marker, so differing reads as entered and is never overwritten.
  const groundPerimeterManual = useMemo((): boolean => {
    if (!selectedGroundElement) return false;
    if (groundExposedPerimeterManualFlag(readExtraJsonRecord(selectedGroundElement.extra_json))) return true;
    const stated = readFiniteNumber(selectedGroundElement.perimeter);
    const drawing = groundDrawingPerimeter(elementsById, selectedGroundElement);
    return stated != null && drawing != null && Math.abs(stated - drawing) > 0.005;
  }, [selectedGroundElement, elementsById]);

  const groundPerimeterBreakdownText = useMemo((): string | null => {
    if (!selectedGroundElement || !groundPerimeterDetails) return null;
    const exposed = groundPerimeterDetails.exposedRuns
      .slice(0, 3)
      .map((run) => `${run.label} ${formatConditionalDecimals(run.lengthM)} m`);
    const exposedSuffix =
      groundPerimeterDetails.exposedRuns.length > exposed.length
        ? ` +${groundPerimeterDetails.exposedRuns.length - exposed.length} more`
        : '';
    const excluded = groundPerimeterDetails.excludedRuns
      .slice(0, 2)
      .map((run) => `${run.label}${run.reason ? ` (${run.reason})` : ''} ${formatConditionalDecimals(run.lengthM)} m`);
    const excludedText = excluded.length > 0 ? ` Left out: ${excluded.join(', ')}.` : '';
    if (drawingGivesPerimeter(groundPerimeterDetails)) {
      return exposed.length > 0 ? `From ${exposed.join(', ')}${exposedSuffix}.${excludedText}` : excludedText.trim() || null;
    }
    if (groundPerimeterDetails.linkedLineCount > 0 && excluded.length > 0) {
      return `No external exposed wall runs on this floor outline.${excludedText}`;
    }
    return `No exposed wall runs found on this floor outline. Drawn outline is ${formatConditionalDecimals(groundPerimeterDetails.shapePerimeterM)} m.`;
  }, [selectedGroundElement, groundPerimeterDetails]);

  const resetGroundPerimeterToAuto = useCallback(() => {
    const details = groundPerimeterDetails;
    if (!selectedGroundElement || !details || !drawingGivesPerimeter(details)) {
      return;
    }
    const extra = { ...readExtraJsonRecord(selectedGroundElement.extra_json) };
    delete extra[GROUND_EXPOSED_PERIMETER_MANUAL_KEY];
    updateElement(selectedGroundElement.id, {
      perimeter: details.valueM,
      extra_json: extra,
    } as Partial<Element>);
  }, [selectedGroundElement, groundPerimeterDetails, updateElement]);

  // The wall-driven fields (perimeter, total area, U-value) and the suspended-floor defaults
  // follow edits in the store (`followGroundFabricOnEdit`), never selection.

  const resyncGroundThicknessWallsFromAssemblies = useCallback(() => {
    if (selection?.type !== 'element') return;
    const current = getElementById(selection.id);
    if (!current || current.type !== 'BuildingElementGround') return;
    const th = computeWeightedExternalWallAssemblyThicknessForGroundElement(elementsById, floors, current);
    if (th == null) return;
    const ex = readExtraJsonRecord(current.extra_json);
    const rest = { ...ex };
    delete rest[THICKNESS_WALLS_MANUAL_KEY];
    updateElement(current.id, {
      thickness_walls: th,
      extra_json: rest,
    } as Partial<Element>);
  }, [selection, getElementById, elementsById, floors, updateElement]);

  const groundWallThicknessAutofill = useMemo((): SuspendedWallThicknessAutofillResult => {
    if (selection?.type !== 'element') return EMPTY_WALL_THICKNESS_AUTOFILL;
    const current = getElementById(selection.id);
    if (!current || current.type !== 'BuildingElementGround') {
      return EMPTY_WALL_THICKNESS_AUTOFILL;
    }
    return computeWeightedExternalWallAssemblyThicknessDetailsForGroundElement(elementsById, floors, current);
  }, [selection, getElementById, elementsById, floors]);

  const liveThicknessWallsValue = thicknessWallsInput.value === '' ? null : thicknessWallsInput.value;

  const getPersistedFloorType = (): string | undefined => {
    if (selection?.type !== 'element' && selection?.type !== 'global') return undefined;
    const el = getElementById(selection.id);
    return el && typeof (el as { floor_type?: string }).floor_type === 'string'
      ? (el as { floor_type: string }).floor_type
      : undefined;
  };

  const { constructionBands } = useTargetRules();
  const buildType = useGeometryStore((s) => statedBuildType(s.complianceSettings));
  const parkHomeFloor = constructionBands && !!selectedGroundElement
    && hemieConstructionType(selectedGroundElement, Object.values(elementsById), buildType) === 'park_home_floor';

  return {
    floorType,
    setFloorType,
    totalAreaInput,
    perimeterInput,
    depthBasementFloorInput,
    thicknessWallsInput,
    groundLineHeightInput,
    widthInput: ctx.shared.widthInput,
    heightInput: ctx.shared.heightInput,
    areaInput: ctx.shared.areaInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
    autoDerivedTotalArea,
    groundTotalAreaManual,
    derivedGroundEffectiveArea,
    groundPerimeterDetails,
    groundPerimeterManual,
    groundPerimeterBreakdownText,
    resetGroundPerimeterToAuto,
    resyncGroundThicknessWallsFromAssemblies,
    groundWallThicknessAutofill,
    liveThicknessWallsValue,
    selectedGroundShape,
    getPersistedFloorType,
    parkHomeFloor,
  };
}

export const buildingElementGroundFormModule: ElementFormModule<BuildingElementGroundFormState> = {
  type: 'BuildingElementGround',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'BuildingElementGround') return;
    // Round numeric values to 2dp when loading from file
    const width = 'width' in element && typeof element.width === 'number' ? roundToTwoDecimals(element.width) : (element.width ?? '');
    const height = 'height' in element && typeof element.height === 'number' ? roundToTwoDecimals(element.height) : (element.height ?? '');
    const area = 'area' in element && typeof element.area === 'number' ? roundToTwoDecimals(element.area) : (element.area ?? '');
    const totalArea = 'total_area' in element && typeof element.total_area === 'number' ? roundToTwoDecimals(element.total_area) : (element.total_area ?? '');
    const perimeter = 'perimeter' in element && typeof element.perimeter === 'number' ? roundToTwoDecimals(element.perimeter) : (element.perimeter ?? '');
    const depthBasementFloor = 'depth_basement_floor' in element && typeof element.depth_basement_floor === 'number'
      ? roundToTwoDecimals(element.depth_basement_floor) : (element.depth_basement_floor ?? '');
    const thicknessWalls = 'thickness_walls' in element && typeof element.thickness_walls === 'number'
      ? roundToTwoDecimals(element.thickness_walls) : (element.thickness_walls ?? '');
    const extra = readExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
    const groundLineHeight = readFiniteNumber(extra[GROUND_LINE_HEIGHT_EXTRA_KEY]) ?? '';

    state.widthInput.setValue(width);
    state.heightInput.setValue(height);
    state.setParentElement('parent_element' in element ? element.parent_element ?? '' : '');
    state.areaInput.setValue(area);
    state.totalAreaInput.setValue(totalArea);
    state.perimeterInput.setValue(perimeter);
    state.setFloorType('floor_type' in element ? element.floor_type ?? '' : '');
    state.depthBasementFloorInput.setValue(depthBasementFloor);
    state.thicknessWallsInput.setValue(thicknessWalls);
    state.groundLineHeightInput.setValue(groundLineHeight);
  },

  reset(state) {
    state.totalAreaInput.setValue('');
    state.perimeterInput.setValue('');
    state.setFloorType('');
    state.groundLineHeightInput.setValue('');
    state.depthBasementFloorInput.setValue('');
    state.thicknessWallsInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      derivedGroundEffectiveArea,
      totalAreaInput,
      autoDerivedTotalArea,
      groundTotalAreaManual,
      perimeterInput,
      groundPerimeterManual,
      groundPerimeterDetails,
      resetGroundPerimeterToAuto,
      groundPerimeterBreakdownText,
      selectedGroundShape,
      groundLineHeightInput,
      floorType,
      setFloorType,
      depthBasementFloorInput,
      thicknessWallsInput,
      groundWallThicknessAutofill,
      liveThicknessWallsValue,
      resyncGroundThicknessWallsFromAssemblies,
    } = state;
    const {
      elementType,
      comparisonFieldIndicators,
      registerBaseFieldRef,
      registerBaseFieldRefs,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      getFieldValidationIssue,
      commitExistingElementDraft,
      elementElevationInput,
      setSelection,
    } = ctx;

    // A bay floor's type is the ground floor's it extends, unless typed: shown as the placeholder.
    const selected = ctx.selection?.type === 'element' ? ctx.getElementById(ctx.selection.id) : undefined;
    const extendedType = selected && selected.type === 'BuildingElementGround' && !selected.floor_type
      ? bayFloorConstruction(selected, Object.values(ctx.elementsById)).floor_type : undefined;
    const perimeterProblem = selected?.type === 'BuildingElementGround' ? groundPerimeterProblem(ctx.elementsById, selected) : undefined;
    const thicknessFollowsWalls =
      groundWallThicknessAutofill.valueM != null &&
      liveThicknessWallsValue != null &&
      Math.abs(liveThicknessWallsValue - groundWallThicknessAutofill.valueM) <= 1e-5;

    return (
      <>
        {renderFieldLabel(fieldId('floor_type'), 'Floor type:', elementType, undefined, state.parkHomeFloor ? <SourceNote>from Built form</SourceNote> : undefined)}
        <div className="element-input" ref={registerBaseFieldRefs(['floorType', 'floor_type'])}>
          {state.parkHomeFloor ? <Readout value="Park home" id={fieldId('floor_type')} /> : <StandardDropdown
            id={fieldId('floor_type')}
            value={floorType}
            onChange={(value) => {
              const nextValue = value as GroundFloorType;
              setFloorType(nextValue);
              if (!groundFloorTypeSupportsViewerElevation(nextValue)) {
                elementElevationInput.setValue('');
              }
              commitExistingElementDraft({ floor_type: nextValue || undefined } as Partial<Element>);
            }}
            options={Object.entries(GROUND_FLOOR_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
            placeholder={extendedType ? `${(GROUND_FLOOR_TYPE_LABELS as Readonly<Record<string, string>>)[extendedType] ?? extendedType} (ground floor)` : undefined}
            variant="ghost"
            size="md"
          />}
        </div>
        {/* Only show depth_basement_floor for Heated_basement and Unheated_basement */}
        {(floorType === 'Heated_basement' || floorType === 'Unheated_basement') && (
          <>
        {renderFieldLabel(fieldId('depth_basement_floor'), 'Basement floor depth (m):', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs(['depthBasementFloor', 'depth_basement_floor'])}>
          <StandardInput
            id={fieldId('depth_basement_floor')}
            {...numericInputProps(depthBasementFloorInput)}
            unit={fieldUnit('depth_basement_floor')}
            variant="ghost"
            size="md"
          />
        </div>
          </>
        )}
        {/* Where Total area is the same number (shown as its placeholder), the Area readout repeats it: shown only when it differs or the total is its own value. */}
        {(ctx.hidden('total_area') || groundTotalAreaManual
          || roundToTwoDecimals(autoDerivedTotalArea) !== roundToTwoDecimals(derivedGroundEffectiveArea)) && <>
        {renderFieldLabelWithComparisonIndicator(fieldId('area'), 'Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
        <div className="element-input" ref={registerBaseFieldRef('area')}>
          <Readout value={formatToTwoDecimals(derivedGroundEffectiveArea)} unit={fieldUnit('area')} id={fieldId('area')} />
        </div>
        </>}
        {!ctx.hidden('total_area') && <>
        {renderFieldLabel(
          fieldId('total_area'),
          'Total area (m²):',
          elementType,
          undefined,
          groundTotalAreaManual ? (
            <ResetFieldButton
              align="note"
              hint={`Use the drawing: ${formatConditionalDecimals(autoDerivedTotalArea)} m²`}
              ariaLabel={`Total area: use the drawing, ${formatConditionalDecimals(autoDerivedTotalArea)} m²`}
              label={`Use the drawing: ${formatConditionalDecimals(autoDerivedTotalArea)} m²`}
              onClick={() => {
                const current = ctx.selection?.type === 'element' ? ctx.getElementById(ctx.selection.id) : undefined;
                if (!current || current.type !== 'BuildingElementGround') return;
                ctx.updateElement(current.id, {
                  total_area: autoDerivedTotalArea,
                  [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: false,
                } as Partial<Element>);
              }}
            />
          ) : autoDerivedTotalArea > 0 ? <SourceNote>from the floors drawn</SourceNote> : undefined,
        )}
        <div className="element-input" ref={registerBaseFieldRefs(['totalArea', 'total_area'])}>
          <StandardInput
            id={fieldId('total_area')}
            {...numericInputProps(totalAreaInput)}
            unit={fieldUnit('total_area')}
            variant="ghost"
            size="md"
            className={groundTotalAreaManual ? 'flex-1' : 'flex-1 field-value--source'}
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('totalArea', totalAreaInput.value)} issue={getFieldValidationIssue('totalArea', totalAreaInput.value) || undefined} />
        </div>
        </>}
        {!ctx.hidden('perimeter') && <>
        {renderFieldLabel(
          fieldId('perimeter'),
          `${editorFieldLabel('perimeter')} (m):`,
          elementType,
          undefined,
          drawingGivesPerimeter(groundPerimeterDetails) ? (
            groundPerimeterManual ? (
              <ResetFieldButton
                align="note"
                hint={`Use the drawing: ${formatConditionalDecimals(groundPerimeterDetails?.valueM ?? 0)} m`}
                ariaLabel={`Exposed perimeter: use the drawing, ${formatConditionalDecimals(groundPerimeterDetails?.valueM ?? 0)} m`}
                label={`Use the drawing: ${formatConditionalDecimals(groundPerimeterDetails?.valueM ?? 0)} m`}
                onClick={resetGroundPerimeterToAuto}
              />
            ) : <SourceNote>from the exposed walls</SourceNote>
          ) : undefined,
        )}
        <div className="element-input" ref={registerBaseFieldRefs('perimeter')}>
          <StandardInput
            id={fieldId('perimeter')}
            {...numericInputProps(perimeterInput)}
            unit={fieldUnit('perimeter')}
            variant="ghost"
            size="md"
            className={!groundPerimeterManual && drawingGivesPerimeter(groundPerimeterDetails) ? 'flex-1 field-value--source' : 'flex-1'}
          />
          <FieldValidationIndicator hasIssue={!!perimeterProblem} issue={perimeterProblem} />
        </div>
        {groundPerimeterBreakdownText ? (
          <div className="field-source-note">
            {groundPerimeterBreakdownText}
          </div>
        ) : null}
        </>}
        {selectedGroundShape === 'line' && (
          <>
            {renderFieldLabel(fieldId('height'), 'Ground wall height (m):', elementType)}
            <div className="element-input">
              <StandardInput
                id={fieldId('height')}
                {...numericInputProps(groundLineHeightInput)}
                unit={fieldUnit('height')}
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
        {!ctx.hidden('thickness_walls') && <>
        {renderFieldLabel(
          fieldId('thickness_walls'),
          'Wall thickness:',
          elementType,
          'thickness_walls',
          groundWallThicknessAutofill.valueM == null ? undefined : thicknessFollowsWalls ? (
            // The walls it comes from, each a link that selects it; their thicknesses are the hover text.
            <SourceNote title={groundWallThicknessSourcesText(groundWallThicknessAutofill.sources)}>
              from {groundWallThicknessAutofill.sources.length === 0 ? 'the wall assemblies' : groundWallThicknessAutofill.sources.map((source, index) => (
                <Fragment key={source.elementId}>
                  {index > 0 ? ', ' : null}
                  <LitButton className="field-source-note__link" lightIds={[source.elementId]} onClick={() => setSelection({ type: 'element', id: source.elementId })}>
                    {source.label}
                  </LitButton>
                </Fragment>
              ))}
            </SourceNote>
          ) : (
            <ResetFieldButton
              align="note"
              hint={`Use the wall assemblies: ${groundWallThicknessAutofill.valueM} m (${groundWallThicknessSourcesText(groundWallThicknessAutofill.sources) ?? ''})`}
              ariaLabel={`Wall thickness: use the wall assemblies, ${groundWallThicknessAutofill.valueM} m`}
              label={`Use the wall assemblies: ${groundWallThicknessAutofill.valueM} m`}
              onClick={resyncGroundThicknessWallsFromAssemblies}
            />
          ),
        )}
        <div
          className="element-input"
          ref={registerBaseFieldRefs(['thicknessWalls', 'thickness_walls'])}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'stretch',
            gap: 4,
          }}
        >
          <StandardInput
            id={fieldId('thickness_walls')}
            {...numericInputProps(thicknessWallsInput)}
            unit={fieldUnit('thickness_walls')}
            variant="ghost"
            size="md"
            className={thicknessFollowsWalls ? 'field-value--source' : undefined}
          />
            {/* No wall gives a thickness: the live check's message asks for it under the field (FieldIssueMessages). */}
        </div>
        </>}
      </>
    );
  },

  subtype(state) {
    // Persisted `floor_type` on the element (store) is authoritative; local `floorType` can lag after updates.
    return state.getPersistedFloorType() || state.floorType || undefined;
  },
};
