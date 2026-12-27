// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Wall-family form state and derived render values (BuildingElementOpaque/
// Transparent and the adjacent-like types) that ElementCreator still held
// inline after the slice-6 per-family modules: the width/height/area
// canvas sync, the horizontal adjacent-polygon pitch and its heal, the live
// and sloped dimensions with their resets, the unheated-pitched-roof ceiling
// suggestion, the wall shape section, and renderLinearDimensionsFields.
// One orchestrator-invoked hook, called unconditionally in the position the
// inline block occupied (same pattern as useServiceLineFormState and
// useMvhrDuctTerminalManager); its effects keep their order relative to
// ElementCreator's other effects.
//
// `selection` is ElementFormSelection, structurally the non-null Selection
// ElementCreatorContent receives. commitExistingElementDraftRef sits in
// dependency arrays only because the lint rule cannot see a ref is stable
// through an argument.

import React, { useCallback, useEffect, useMemo, type MutableRefObject, type ReactNode } from 'react';
import { DEFAULT_DOOR_HEIGHT, roundToTwoDecimals } from '../../geometry/constants';
import { normalizeHorizontalAdjacentPlanPitch } from '../../geometry/adjacentPlanPitch';
import type {
  BuildingElementOpaque,
  Element,
  ElementType,
  Floor,
} from '../../geometry/types';
import { useKeyedState } from '../../hooks/useKeyedState';
import { calculatePolygonArea } from '../../lib/polygonSync';
import type { CanvasShape } from '../../lib/shapeUtils';
import { getElementShape } from '../../lib/shapeUtils';
import { isOrientationPitchAxis } from '../../lib/slopePitchAxis';
import {
  ADJACENT_LIKE_ELEMENT_TYPES,
  areaFromFace3D,
  isAdjacentLikeElement,
} from '../../lib/elementArea';
import {
  deriveSlopedElementDimensions,
  getPolygonScalarDimensionSemantics,
} from '../../lib/slopedElementDimensions';
import {
  getUnheatedPitchedRoofCeilingElevationM,
  mergeUnheatedPitchedRoofCeilingElevationExtraJson,
} from '../../lib/unheatedPitchedRoofCeiling';
import { openingInHost, outlineSummary, readProfiledLineFace, WALL_SHAPE_FIELD, type ProfilePoint } from '../../lib/profileLineFace';
import { getParentByName } from '../../lib/parentOrientation';
import { isRoofSnapshotStale, wallLeavesRoofsAtM } from '../../lib/wallEdgeFromRoofs';
import { floorsWithEffectiveZones, isStoreyHeightWall, storeyWallHeight, withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { DORMER_DRAWN_SOURCE, getDormerBundleInfo } from '../../lib/dormerGeometry';
import { isPartDrawnWall, isRoofKneeWall, PART_DRAWN_SOURCE } from '../../lib/hemieBundles';
import { kneeHeightTyped, resetKneeToRoofHeight, roofKneeHeight } from '../../lib/roofPart';
import { showNotice } from '../../lib/undoToast';
import { openFloorPicker } from '../../lib/fieldSource';
import type { GeometryStoreApi } from '../../stores/geometryStore';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useFabricPresetRulesVersion } from '../../hooks/useFabricPresetRulesVersion';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { ResetFieldButton } from '../ResetFieldButton';
import { DerivedSource, Readout, SourceNote } from '../FieldSource';
import { WallShapeRows, type OpeningSketch } from '../WallShapeRows';
import { fitWallEdgeToRoofs as fitWallEdgeToRoofsFor, wallShapePatch, type WallShapeCommit } from '../../lib/wallShapePatch';
import { FieldHelpWords } from '../ResolvedFieldLabel';
import { resolveFieldPresentation } from '../../lib/fieldPresentation';
import {
  numericInputProps,
  numericDraftValueOrDefault,
  readExtraJsonRecord,
  type NumericDraftInputBinding,
} from './formPrimitives';
import type { ElementFormRenderCtx, ElementFormSelection, FieldId, RenderFieldLabel } from './types';
import type { WallSharedFormGroup } from './wallShared';

export function useWallFamilyFormState({
  selection,
  selectedElement,
  selectedShape,
  wallShared,
  transparentMidHeightInput,
  getElementById,
  geometryStore,
  allElements,
  floors,
  commitExistingElementDraftRef,
  elementType,
  renderFieldLabel,
  fieldId,
  renderRowSource,
  fieldUnit,
  getFieldValidationState,
  focusRequest,
}: {
  selection: ElementFormSelection;
  selectedElement: Element | null;
  selectedShape: CanvasShape | null;
  wallShared: WallSharedFormGroup;
  transparentMidHeightInput: NumericDraftInputBinding;
  getElementById: (id: string) => Element | undefined;
  geometryStore: GeometryStoreApi;
  allElements: Element[];
  floors: Floor[];
  commitExistingElementDraftRef: MutableRefObject<(overrides?: Partial<Element>) => void>;
  elementType: ElementType;
  renderFieldLabel: RenderFieldLabel;
  fieldId: (fieldKey: string) => FieldId;
  renderRowSource: ElementFormRenderCtx['renderRowSource'];
  fieldUnit: (fieldKey: string) => string | undefined;
  getFieldValidationState: (
    fieldName: string,
    value: unknown,
  ) => { message: string; variant: 'error' | 'warning' } | null;
  /** The go-to request for this element (`requestGoTo`): one to the Shape rows opens them. */
  focusRequest: { fieldKey: string; seq: number } | null;
}) {
  const isExistingSelection = (selection.type === 'element' || selection.type === 'global');
  const [wallShapeOpen, setWallShapeOpen] = useKeyedState(
    selection.id,
    false,
  );

  useEffect(() => {
    if (!selectedElement || (selection.type !== 'element' && selection.type !== 'global')) return;
    if (
      selectedElement.type !== 'BuildingElementOpaque' &&
      selectedElement.type !== 'BuildingElementTransparent' &&
      !isAdjacentLikeElement(selectedElement)
    ) {
      return;
    }

    const width =
      typeof selectedElement.width === 'number'
        ? roundToTwoDecimals(selectedElement.width)
        : (selectedElement.width ?? '');
    const height =
      typeof selectedElement.height === 'number'
        ? roundToTwoDecimals(selectedElement.height)
        : (selectedElement.height ?? '');
    const area =
      typeof selectedElement.area === 'number'
        ? roundToTwoDecimals(selectedElement.area)
        : (selectedElement.area ?? '');
    wallShared.widthInputSetValueRef.current(width);
    wallShared.heightInputSetValueRef.current(height);
    wallShared.areaInputSetValueRef.current(area);
  // wallShared.*SetValueRef are stable ref objects (useRef never changes identity)
  // — listing them is a no-op for when this effect re-runs, but satisfies
  // exhaustive-deps, which (unlike a same-component useRef) can't verify
  // stability through a property access on another hook's return value.
  }, [
    selection.id,
    selection.type,
    selectedElement,
    wallShared.areaInputSetValueRef,
    wallShared.heightInputSetValueRef,
    wallShared.widthInputSetValueRef,
  ]);

  // Surface-facing control must read pitch from the store (`selectedElement`), not only local
  // `pitch` state — they can diverge, which made re-picking 0 a no-op and mis-saved CSV.
  const horizontalPolygonControlPitch = useMemo(() => {
    if (selection.type !== 'element' || !selectedElement) return wallShared.pitch;
    if (!isAdjacentLikeElement(selectedElement) || getElementShape(selectedElement) !== 'polygon') {
      return wallShared.pitch;
    }
    // 90° is the wall/line default; a flat horizontal polygon reads 0 or 180, as parse and export
    // normalise it. Shown, not written: selecting never writes.
    const p = normalizeHorizontalAdjacentPlanPitch((selectedElement as { pitch?: number }).pitch, selectedElement.coordinates);
    if (typeof p === 'number' && Number.isFinite(p)) {
      return Math.round(p);
    }
    return wallShared.pitch;
  }, [selection.type, selectedElement, wallShared.pitch]);

  const derivedPolygonArea = useMemo((): number => {
    if (!selectedElement?.coordinates || selectedElement.coordinates.length < 3) return 0;
    try { return roundToTwoDecimals(calculatePolygonArea(selectedElement.coordinates)); } catch { return 0; }
  }, [selectedElement]);

  const liveWidthValue = numericDraftValueOrDefault(wallShared.widthInput.value, 0);
  const liveHeightValue = numericDraftValueOrDefault(wallShared.heightInput.value, 0);
  const liveRectArea = useMemo(
    () => roundToTwoDecimals(liveWidthValue * liveHeightValue),
    [liveWidthValue, liveHeightValue],
  );
  const selectedSlopedDimensions = useMemo(() => {
    if (!selectedElement || selectedShape !== 'sloped-polygon') return null;
    if (
      selectedElement.type !== 'BuildingElementOpaque' &&
      selectedElement.type !== 'BuildingElementTransparent' &&
      !ADJACENT_LIKE_ELEMENT_TYPES.includes(selectedElement.type)
    ) {
      return null;
    }
    return deriveSlopedElementDimensions(
      { ...selectedElement, pitch: wallShared.pitch },
      geometryStore.getState().globalOrientationOffset,
    );
  }, [selectedElement, selectedShape, wallShared.pitch, geometryStore]);
  const selectedSlopedDimensionNotes = useMemo(() => {
    if (!selectedElement || !selectedSlopedDimensions) return null;
    const semantics = getPolygonScalarDimensionSemantics(
      selectedElement.coordinates,
      selectedSlopedDimensions.width,
    );
    if (!isOrientationPitchAxis(selectedElement) && !semantics?.usesEquivalentWidth) return null;
    return {
      width: 'Equivalent width: area divided by height',
      height: 'Up-slope length',
    };
  }, [selectedElement, selectedSlopedDimensions]);
  const showSlopedWidthReset =
    !!selectedSlopedDimensions &&
    !!selectedElement &&
    (selectedElement as { _widthUserOverride?: boolean })._widthUserOverride === true &&
    Math.abs(liveWidthValue - selectedSlopedDimensions.width) > 0.01;
  const showSlopedHeightReset =
    !!selectedSlopedDimensions &&
    !!selectedElement &&
    (selectedElement as { _heightUserOverride?: boolean })._heightUserOverride === true &&
    Math.abs(liveHeightValue - selectedSlopedDimensions.height) > 0.01;
  const resetSlopedWidthToCanvas = useCallback(() => {
    if (!selectedSlopedDimensions) return;
    wallShared.widthInput.setValue(selectedSlopedDimensions.width);
    commitExistingElementDraftRef.current({
      width: selectedSlopedDimensions.width,
      _widthUserOverride: false,
    } as Partial<Element>);
  }, [commitExistingElementDraftRef, selectedSlopedDimensions, wallShared.widthInput]);
  const resetSlopedHeightToCanvas = useCallback(() => {
    if (!selectedSlopedDimensions) return;
    wallShared.heightInput.setValue(selectedSlopedDimensions.height);
    commitExistingElementDraftRef.current({
      height: selectedSlopedDimensions.height,
      _heightUserOverride: false,
    } as Partial<Element>);
  }, [commitExistingElementDraftRef, selectedSlopedDimensions, wallShared.heightInput]);

  const unheatedPitchedRoofCeilingElevationSuggestion = useMemo(() => {
    if (!selectedElement || selectedElement.type !== 'BuildingElementOpaque') return null;
    const draftRoof = {
      ...selectedElement,
      pitch: wallShared.pitch,
      base_height: typeof wallShared.baseHeightInput.value === 'number'
        ? wallShared.baseHeightInput.value
        : selectedElement.base_height,
      is_unheated_pitched_roof: true,
      extra_json: mergeUnheatedPitchedRoofCeilingElevationExtraJson(selectedElement.extra_json, ''),
    } as BuildingElementOpaque;
    return getUnheatedPitchedRoofCeilingElevationM(
      draftRoof,
      allElements,
      withEffectiveStoreyHeights(floors, allElements),
    );
  }, [selectedElement, wallShared.pitch, wallShared.baseHeightInput.value, allElements, floors]);

  const canUseWallShape = useMemo(() => {
    if (!selectedElement || selectedShape !== 'line') return false;
    const t = selectedElement.type;
    if (
      t !== 'BuildingElementOpaque'
      && t !== 'BuildingElementTransparent'
      && !ADJACENT_LIKE_ELEMENT_TYPES.includes(t)
    ) {
      return false;
    }
    // A dormer anchor carries `dormer_bundle`, so this also excludes it.
    const ex = readExtraJsonRecord(selectedElement.extra_json);
    return !ex.dormer_bundle && readExtraJsonRecord(ex.geometry_face).kind !== 'planar-face-3d';
  }, [selectedElement, selectedShape]);

  const selectedWallFace = useMemo(
    () => (canUseWallShape && selectedElement ? readProfiledLineFace(selectedElement.extra_json) : null),
    [canUseWallShape, selectedElement],
  );

  const fitWallEdgeToRoofs = useCallback(
    (edge: 'top' | 'bottom', limit: ProfilePoint[]) => (selectedElement
      ? fitWallEdgeToRoofsFor(selectedElement, allElements, floors, geometryStore.getState().globalOrientationOffset, edge, limit)
      : null),
    [selectedElement, allElements, floors, geometryStore],
  );

  /** Commits a wall shape edit: a profiled face with its synced scalars, or a plain height (`wallShapePatch`). */
  const applyWallShape = useCallback(
    (next: WallShapeCommit) => {
      if (!isExistingSelection) return;
      const el = getElementById(selection.id);
      if (!el) return;
      const patch = wallShapePatch(el, next, geometryStore.getState().globalOrientationOffset);
      if (!patch) return;
      commitExistingElementDraftRef.current(patch as Partial<Element>);
      wallShared.widthInput.setValue(patch.width);
      wallShared.heightInput.setValue(patch.height);
      if (patch.mid_height !== undefined) transparentMidHeightInput.setValue(patch.mid_height);
    },
    [
      commitExistingElementDraftRef,
      selection,
      isExistingSelection,
      getElementById,
      wallShared.widthInput,
      wallShared.heightInput,
      transparentMidHeightInput,
      geometryStore,
    ],
  );

  const wallShapeAvailable = canUseWallShape && isExistingSelection;
  const wallShapeExpanded = wallShapeAvailable && wallShapeOpen;
  // A go-to to the shape (WALL_SHAPE_FIELD) opens the rows; `useGoToLanding` then lands on the row once. With no Shape
  // rows no row ever takes the go-to, so it ends here.
  const shapeRequest = focusRequest?.fieldKey === WALL_SHAPE_FIELD ? focusRequest.seq : null;
  useEffect(() => {
    if (shapeRequest === null) return;
    if (wallShapeAvailable) setWallShapeOpen(true);
    else geometryStore.getState().endGoTo(shapeRequest);
  }, [shapeRequest, wallShapeAvailable, setWallShapeOpen, geometryStore]);
  // The Shape button's summary says, while the rows are closed, when a roof-fitted edge no longer fits its roof (the
  // rows offer Refit).
  const roofChanged = !wallShapeExpanded && !!selectedWallFace && (['top', 'bottom'] as const).some((edge) =>
    selectedWallFace[`${edge}_mode`] === 'roof' && isRoofSnapshotStale(
      selectedWallFace[`${edge}_profile`],
      fitWallEdgeToRoofs(edge, edge === 'top' ? selectedWallFace.bottom_profile : selectedWallFace.top_profile)?.profile ?? null,
    ));
  // A wall, window or door's size group starts with Shape (a control beside its label, not a source tag at the right).
  // A window or door in a line then has Width, Height (and a window's Sill) in one row, in that order whether the shape
  // rows are open or not; the sketch draws it as a window or door in its wall.
  const openingKind = selectedElement?.type === 'BuildingElementTransparent' ? 'Window'
    : selectedElement?.type === 'BuildingElementOpaque' && selectedElement.is_external_door === true ? 'Door' : null;
  const openingSketch = useMemo((): OpeningSketch | undefined => {
    if (!openingKind || !canUseWallShape || !selectedElement) return undefined;
    const parentName = typeof selectedElement.parent_element === 'string' ? selectedElement.parent_element : '';
    const host = parentName
      ? getParentByName(Object.fromEntries(allElements.map((el) => [el.id, el])), allElements.map((el) => el.id), parentName, selectedElement.zoneId)
      : undefined;
    return { label: openingKind, baseLabel: openingKind === 'Window' ? 'Sill' : 'Base', host: host ? openingInHost(selectedElement, host) : null };
  }, [openingKind, canUseWallShape, selectedElement, allElements]);
  const shapeSummary = `${outlineSummary(selectedWallFace)}${roofChanged ? ' · roof changed' : ''}`;
  const shapeHeader = wallShapeAvailable ? (
    <div className="opening-shape-row" {...(wallShapeExpanded ? { 'data-field-key': WALL_SHAPE_FIELD } : {})}>
      <span className="element-label"><FieldHelpWords presentation={resolveFieldPresentation({ mode: 'fhs', propertyKey: '_vulcan_ui_shape', elementType })} words="Shape" /></span>
      <button
        type="button"
        className="btn btn-ghost btn-sm outline-disclosure"
        onClick={() => setWallShapeOpen((open) => !open)}
        aria-expanded={wallShapeExpanded}
        aria-label={`Shape: ${shapeSummary}`}
      >
        {shapeSummary}
        <span aria-hidden="true" className="outline-disclosure-chevron">{wallShapeExpanded ? '▾' : '▸'}</span>
      </button>
    </div>
  ) : null;

  // With an outline the width is the drawn line's (the outline sets the area), so it reads as text.
  const widthReadout = selectedWallFace ? <Readout value={wallShared.widthInput.value} unit="m" id={fieldId('width')} /> : null;
  // A sloped surface's width and height come from its drawn shape until typed over (authored markers).
  const slopedSource = (dimension: 'width' | 'height') => {
    if (!selectedSlopedDimensions) return undefined;
    const overridden = dimension === 'width' ? showSlopedWidthReset : showSlopedHeightReset;
    if (!overridden) return <SourceNote>from the drawing</SourceNote>;
    const shown = `${selectedSlopedDimensions[dimension]} m`;
    return (
      <ResetFieldButton
        align="note"
        hint={`Use the drawing: ${shown}`}
        ariaLabel={`${dimension === 'width' ? 'Width' : 'Height'}: use the drawing, ${shown}`}
        label={`Use the drawing: ${shown}`}
        onClick={dimension === 'width' ? resetSlopedWidthToCanvas : resetSlopedHeightToCanvas}
      />
    );
  };

  // A straight wall's height comes from its storey (the floor picker's ceiling height, plus the
  // floor zone where a storey or a room in the roof is over the wall) until typed over.
  const storeyZ = selectedElement && !selectedSlopedDimensions && isStoreyHeightWall(selectedElement)
    ? Math.floor(selectedElement.coordinates[0]?.z ?? 0)
    : null;
  const existingBuilding = useTargetRules().constructionBands;
  // The floor zone comes with the converter's rules: the form renders again when they arrive.
  const rulesVersion = useFabricPresetRulesVersion();
  // Read once per change of the wall, the storeys or the model, not on each keystroke.
  const storeyHeight = useMemo(() => {
    void rulesVersion;
    return storeyZ === null || !selectedElement
      ? 0
      : storeyWallHeight(selectedElement, floorsWithEffectiveZones(floors, existingBuilding), allElements) ?? 0;
  }, [storeyZ, selectedElement, floors, existingBuilding, allElements, rulesVersion]);
  // An external door stands at the default door height until typed over.
  const doorDefaultHeight = !!selectedElement && selectedElement.type === 'BuildingElementOpaque'
    && selectedElement.is_external_door === true && Math.abs(liveHeightValue - DEFAULT_DOOR_HEIGHT) <= 0.005;
  const followsStorey = (storeyHeight > 0 && Math.abs(liveHeightValue - storeyHeight) <= 0.005) || doorDefaultHeight;
  // A wall in the model takes the storey's shape too: the step where a storey above is over part of it.
  const useStoreyHeight = useCallback((height: number) => {
    wallShared.heightInput.setValue(height);
    if (selectedElement && geometryStore.getState().elementsById[selectedElement.id]) geometryStore.getState().applyStoreyWallShape(selectedElement.id);
    else commitExistingElementDraftRef.current({ height } as Partial<Element>);
  }, [commitExistingElementDraftRef, wallShared.heightInput, selectedElement, geometryStore]);
  // A roof part's knee wall with a typed height: one control goes back to the part's Knee wall height (`resetKneeToRoofHeight`).
  const roofKnee = selectedElement && isRoofKneeWall(selectedElement) && kneeHeightTyped(selectedElement)
    ? roofKneeHeight(selectedElement, Object.values(geometryStore.getState().elementsById)) : undefined;
  const roofKneeReset = selectedElement && roofKnee !== undefined ? (
    <ResetFieldButton
      align="note"
      hint={`Use the knee wall height: ${roofKnee} m`}
      ariaLabel={`Height: use the knee wall height, ${roofKnee} m`}
      label={`Use the knee wall height: ${roofKnee} m`}
      onClick={() => {
        const problem = resetKneeToRoofHeight(geometryStore, selectedElement);
        if (problem) showNotice(problem, { error: true });
      }}
    />
  ) : undefined;
  const heightSource = slopedSource('height') ?? roofKneeReset ?? (storeyZ !== null && storeyHeight > 0 ? (
    <DerivedSource
      derived={storeyHeight}
      current={liveHeightValue}
      info={<SourceNote link={fhsFloorCodeForCanvasFloor(storeyZ)} onGo={openFloorPicker} title="Open the floor picker">from the storey ·</SourceNote>}
      useLabel="Use storey height"
      unit="m"
      fieldLabel="Height"
      onUse={useStoreyHeight}
    />
  ) : doorDefaultHeight ? <SourceNote>default</SourceNote> : undefined);

  const renderLinearDimensionsFields = (
    fieldRef: (fieldKey: string) => (el: HTMLDivElement | null) => void,
    options: {
      includeWallShape?: boolean;
      /** A window's sill: width, height and sill share one row, under one source note. */
      sill?: { label: ReactNode; field: ReactNode; put: (value: number) => void };
    },
  ) => {
    // Typed values go through the inputs' own commits, as typing does.
    const putWidth = (value: number) => wallShared.widthInput.commitRawValue(String(value));
    const putHeight = (value: number) => wallShared.heightInput.commitRawValue(String(value));
    const sill = options.sill;
    const inRow = sill ? { inRow: true } : undefined;
    const rowSource = sill ? (
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        {renderRowSource(['width', 'height', 'base_height'], (values) => {
          if (values.width !== undefined) putWidth(values.width);
          if (values.height !== undefined) putHeight(values.height);
          if (values.base_height !== undefined) sill.put(values.base_height);
        })}
      </div>
    ) : null;
    const widthValidation = getFieldValidationState('width', liveWidthValue);
    const heightValidation = getFieldValidationState('height', liveHeightValue);
    // A bay's or conservatory's wall: its part draws its size and shape, so they read as text. So do
    // a dormer's cheek and roof: their face in 3D gives the area, and a size typed here would not change it.
    const faceIn3D = !!selectedElement && areaFromFace3D(selectedElement);
    if (faceIn3D || isPartDrawnWall(selectedElement)) {
      const source = <SourceNote>{!faceIn3D ? PART_DRAWN_SOURCE
        : getDormerBundleInfo(selectedElement) ? DORMER_DRAWN_SOURCE : 'from the drawing'}</SourceNote>;
      return ([['width', 'Width', wallShared.widthInput.value], ['height', 'Height', wallShared.heightInput.value]] as const).map(([key, label, value]) => (
        <React.Fragment key={key}>
          {renderFieldLabel(fieldId(key), `${label} (m):`, elementType, key, source)}
          <div className="element-input" ref={fieldRef(key)}>
            <Readout value={value} unit="m" id={fieldId(key)} />
          </div>
        </React.Fragment>
      ));
    }
    if (openingSketch && options.includeWallShape) {
      const cell = (key: string, label: ReactNode, field: ReactNode) => (
        <div key={key} style={{ display: 'grid', gap: 4, minWidth: 0 }} ref={fieldRef(key)}>
          {label}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>{field}</div>
        </div>
      );
      return (
        <>
          {shapeHeader}
          <div data-opening-size-row data-message-row style={{ display: 'grid', gridTemplateColumns: `repeat(${options.sill ? 3 : 2}, minmax(0, 1fr))`, gap: 8 }}>
            {cell('width', renderFieldLabel(fieldId('width'), 'Width (m):', elementType, 'width', selectedWallFace ? <SourceNote>from the drawing</SourceNote> : undefined, inRow), <>
              {widthReadout ?? <StandardInput id={fieldId('width')} {...numericInputProps(wallShared.widthInput)} unit={fieldUnit('width')}
                variant="ghost" size="md" className="flex-1" />}
              <FieldValidationIndicator hasIssue={!!widthValidation} issue={widthValidation?.message} variant={widthValidation?.variant} />
            </>)}
            {cell('height', renderFieldLabel(fieldId('height'), 'Height (m):', elementType, 'height', selectedWallFace ? undefined : heightSource, inRow), <>
              {/* A shaped outline sets the height (its Top row): it reads as text. */}
              {selectedWallFace ? <Readout value={wallShared.heightInput.value} unit="m" id={fieldId('height')} />
                : <StandardInput id={fieldId('height')} {...numericInputProps(wallShared.heightInput)} unit={fieldUnit('height')}
                  variant="ghost" size="md" className={followsStorey ? 'flex-1 field-value--source' : 'flex-1'} />}
              <FieldValidationIndicator hasIssue={!!heightValidation} issue={heightValidation?.message} variant={heightValidation?.variant} />
            </>)}
            {options.sill ? cell('base_height', options.sill.label, options.sill.field) : null}
          </div>
          {rowSource}
          {wallShapeExpanded && selectedElement ? (
            <WallShapeRows
              key={selectedElement.id}
              widthM={Math.hypot(
                selectedElement.coordinates[1].x - selectedElement.coordinates[0].x,
                selectedElement.coordinates[1].y - selectedElement.coordinates[0].y,
              )}
              face={selectedWallFace}
              // eslint-disable-next-line no-restricted-syntax -- the shape rows only: a wall with no height starts flat at 0, and validation asks for its height.
              height={(selectedElement as { height?: number }).height ?? 0}
              elementType={selectedElement.type}
              roofModes={selectedElement.type !== 'BuildingElementTransparent'}
              fitRoof={fitWallEdgeToRoofs}
              roofEndsAtM={wallLeavesRoofsAtM(selectedElement, allElements)}
              onCommit={applyWallShape}
              opening={openingSketch}
            >
              {null}
            </WallShapeRows>
          ) : null}
        </>
      );
    }
    if (options.sill && !(options.includeWallShape && wallShapeExpanded)) {
      const cell = (key: string, label: ReactNode, field: ReactNode) => (
        <div key={key} style={{ display: 'grid', gap: 4, minWidth: 0 }} ref={fieldRef(key)}>
          {label}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>{field}</div>
        </div>
      );
      return (
        <>
          {options.includeWallShape ? shapeHeader : null}
          <div data-window-size-row data-message-row style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {cell('width', renderFieldLabel(fieldId('width'), 'Width (m):', elementType, 'width', selectedWallFace ? <SourceNote>from the drawing</SourceNote> : slopedSource('width'), inRow), <>
              {widthReadout ?? <StandardInput id={fieldId('width')} {...numericInputProps(wallShared.widthInput)} unit={fieldUnit('width')}
                variant="ghost" size="md" className="flex-1" />}
              <FieldValidationIndicator hasIssue={!!widthValidation} issue={widthValidation?.message} variant={widthValidation?.variant} />
            </>)}
            {cell('height', renderFieldLabel(fieldId('height'), 'Height (m):', elementType, 'height', selectedWallFace ? undefined : heightSource, inRow), <>
              {selectedWallFace ? <Readout value={wallShared.heightInput.value} unit="m" id={fieldId('height')} />
                : <StandardInput id={fieldId('height')} {...numericInputProps(wallShared.heightInput)} unit={fieldUnit('height')}
                  variant="ghost" size="md" className="flex-1" />}
              <FieldValidationIndicator hasIssue={!!heightValidation} issue={heightValidation?.message} variant={heightValidation?.variant} />
            </>)}
            {cell('base_height', options.sill.label, options.sill.field)}
          </div>
          {rowSource}
        </>
      );
    }
    const heightField = (
      <>
        {/* A shaped outline sets the height (its Top row): it reads as text. */}
        {selectedWallFace ? <Readout value={wallShared.heightInput.value} unit="m" id={fieldId('height')} /> : <StandardInput
          id={fieldId('height')}
          {...numericInputProps(wallShared.heightInput)}
          unit={fieldUnit('height')}
          variant="ghost"
          size="md"
          className={(selectedSlopedDimensions && !showSlopedHeightReset) || followsStorey ? 'flex-1 field-value--source' : 'flex-1'}
        />}
        <FieldValidationIndicator
          hasIssue={!!heightValidation}
          issue={heightValidation?.message}
          variant={heightValidation?.variant}
        />
      </>
    );
    return (
      <>
        {options.includeWallShape ? shapeHeader : null}
        {renderFieldLabel(fieldId('width'), 'Width (m):', elementType, 'width', selectedWallFace ? <SourceNote>from the drawing</SourceNote> : slopedSource('width'), { put: (values) => putWidth(values.width) })}
        <div
          className="element-input"
          style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          ref={fieldRef('width')}
        >
          {widthReadout ?? <StandardInput
            id={fieldId('width')}
            {...numericInputProps(wallShared.widthInput)}
            unit={fieldUnit('width')}
            variant="ghost"
            size="md"
            className={selectedSlopedDimensions && !showSlopedWidthReset ? 'flex-1 field-value--source' : 'flex-1'}
          />}
          <FieldValidationIndicator
            hasIssue={!!widthValidation}
            issue={widthValidation?.message}
            variant={widthValidation?.variant}
          />
        </div>
        {selectedSlopedDimensionNotes?.width ? (
          <div className="field-source-note">
            {selectedSlopedDimensionNotes.width}
          </div>
        ) : null}
        {options.includeWallShape && wallShapeExpanded && selectedElement ? (
          <WallShapeRows
            key={selectedElement.id}
            widthM={Math.hypot(
              selectedElement.coordinates[1].x - selectedElement.coordinates[0].x,
              selectedElement.coordinates[1].y - selectedElement.coordinates[0].y,
            )}
            face={selectedWallFace}
            // eslint-disable-next-line no-restricted-syntax -- the shape rows only: a wall with no height starts flat at 0, and validation asks for its height.
            height={(selectedElement as { height?: number }).height ?? 0}
            heightFieldId={fieldId('height')}
            topRef={fieldRef('height')}
            elementType={selectedElement.type}
              roofModes={selectedElement.type !== 'BuildingElementTransparent'}
            fitRoof={fitWallEdgeToRoofs}
            roofEndsAtM={wallLeavesRoofsAtM(selectedElement, allElements)}
            onCommit={applyWallShape}
          >
            {heightField}
          </WallShapeRows>
        ) : (
          <>
            {renderFieldLabel(fieldId('height'), 'Height (m):', elementType, 'height', selectedWallFace ? undefined : heightSource, { put: (values) => putHeight(values.height) })}
            <div
              className="element-input"
              style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
              ref={fieldRef('height')}
            >
              {heightField}
            </div>
          </>
        )}
        {selectedSlopedDimensionNotes?.height ? (
          <div className="field-source-note">
            {selectedSlopedDimensionNotes.height}
          </div>
        ) : null}
        {options.sill ? <>
          {options.sill.label}
          <div className="element-input" style={{ display: 'flex', alignItems: 'center', gap: '8px' }} ref={fieldRef('base_height')}>{options.sill.field}</div>
        </> : null}
      </>
    );
  };

  return {
    horizontalPolygonControlPitch,
    derivedPolygonArea,
    liveWidthValue,
    liveHeightValue,
    liveRectArea,
    selectedSlopedDimensions,
    unheatedPitchedRoofCeilingElevationSuggestion,
    renderLinearDimensionsFields,
  };
}
