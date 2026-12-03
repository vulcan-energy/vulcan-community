// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// BuildingElementTransparent (windows/rooflights) — extracted from
// ElementCreator's five inline structures (slice-6 brief, STAGE 3).
//
// DECISION 6 VERDICT (registerBaseFieldRef singular vs registerBaseFieldRefs
// plural — see wallPitchField.tsx's WallPitchFieldOptions.refRegistrar):
// PRESERVED AS SINGULAR, byte-for-byte, with evidence. registerBaseFieldRefs
// (ElementCreator.tsx) registers a field under BOTH its literal key and
// `toCamelCase(key)` (replacing `_x` with uppercase `X`); registerBaseFieldRef
// registers only the literal key. For the 'pitch' field specifically,
// `toCamelCase('pitch') === 'pitch'` — no underscore, so the "extra" alias
// the plural form adds is the SAME string as the literal key, already a
// no-op duplicate. The one consumer that reads baseFieldNodes by a
// possibly-different-cased key, `focusFieldKey` (ElementCreator.tsx, the
// selection.focusFieldKey effect that scrolls/focuses a field from a
// validation or evidence link), only falls back to `toCamelCase(fieldKey)`
// when the literal key ISN'T already registered — which, per the above, is
// never the gap for 'pitch': `baseFieldNodes.has('pitch')` is true under
// EITHER registration form. There is no demonstrated functionality this
// module's singular registration drops for its pitch field, so it stays
// exactly as legacy had it: `refRegistrar: ctx.registerBaseFieldRef`.
// (Note for future reference, out of this stage's scope: Transparent's OTHER
// fields also register singular throughout its whole legacy panel —
// 'width'/'height' via renderLinearDimensionsFields, 'area', 'freeAreaHeight',
// 'midHeight', 'maxWindowOpenArea', 'frame_area_fraction', 'orientation360',
// 'base_height' — preserved verbatim below for all of them too, since this
// stage's brief scoped the investigation to the pitch field specifically
// (the one wallPitchField.tsx unifies). Unlike 'pitch', 'frame_area_fraction'
// and 'base_height' DO have non-trivial camelCase aliases
// ('frameAreaFraction'/'baseHeight') — if this singular/plural pattern is
// ever audited codebase-wide, those two would be the ones worth checking,
// not 'pitch'.)
//
// Moved verbatim from ElementCreator:
// - freeAreaHeightInput/midHeightInput/maxWindowOpenAreaInput (the three
//   useDecimalInput declarations, each committing through
//   ctx.commitElementNumericField) and their SetValueRef pair
//   (midHeightInputSetValueRef/maxWindowOpenAreaInputSetValueRef + the small
//   ref-updater effect) — same "split the combined effect" precedent
//   wallShared.tsx's header describes (that combined effect covered
//   width/height/area too; this module owns only its own two-input slice of
//   it now).
// - freeAreaFractionInput/commitTransparentFrameAreaFraction — the window's
//   Frame Area Fraction field. Legacy wired its hydrate-time write through
//   `lateNumericInputSettersRef.current.freeAreaFraction`, a late-setter
//   indirection that existed ONLY because freeAreaFractionInput was declared
//   (line ~3824 of the old monolith) far AFTER the hydrate effect (line
//   ~2833) that needed to call its setter. That ordering problem doesn't
//   exist inside a single useFormState call, so this module calls
//   state.freeAreaFractionInput.setValue directly in its own hydrate(); the
//   `freeAreaFraction` key is REMOVED from ElementCreator's
//   lateNumericInputSettersRef (grep-verified zero remaining callers — see
//   ElementCreator.tsx's diff). That ref still serves 8 dormer-exclusive
//   slots (decision 2, orchestrator-retained), so the ref itself stays.
// - derivedWindowMidHeight/derivedWindowMaxOpenArea (the two useMemo
//   calculations) and the auto-sync useEffect that writes them into
//   midHeightInput/maxWindowOpenAreaInput while preserving manual overrides
//   — gated on `ctx.elementType === 'BuildingElementTransparent'` exactly
//   like legacy gated on the orchestrator's own `elementType` local (same
//   "module owns its elementType-gated effect" precedent
//   buildingElementGround.tsx's totalAreaInputSetValueRef effect set).
//   derivedBaseHeight (the base_height fallback for mid-height) is threaded
//   in via ElementFormStateCtx.derivedBaseHeight (new this stage — see
//   types.ts).
// - The element-selection hydrate branch's Transparent-exclusive tail
//   (window-specific fields) AND the shared Opaque/Transparent prefix,
//   factored once into wallShared.tsx's hydrateWallSharedFields (see that
//   file's header for the full "risky seam" writeup — this module is one of
//   its two call sites). The hydrate-time snapshot read that seeds
//   prevDerivedWindowMidHeight/MaxOpenAreaRef is threaded in via
//   ElementFormStateCtx.getTransparentOpeningDerivedValues (new this stage
//   — needs the full floors+elements graph, which no module holds; same
//   "computed orchestrator-side" precedent as getGlobalOrientationOffset).
//   The GLOBAL-selection hydrate branch has no Opaque/Transparent case at
//   all (checked per the brief's item 3 — window elements are always
//   zone-coordinate 'element' selections, never 'global' objects).
// - The reset lines (freeAreaFraction/freeAreaHeight/midHeight/
//   maxWindowOpenArea — all four, matching legacy's four calls exactly).
// - The renderAttributePanel case: Linked Wall (ParentElementDropdown),
//   width/height (via ctx.renderLinearDimensionsFields), the sloped-opening
//   rebuild button, Area, Free Area Height, Mid Height, Open
//   Area, Frame Area Fraction, Pitch (now via wallPitchField.tsx's
//   renderWallPitchField — this stage's SECOND caller, converging the
//   dedup's second of three copies per decision 9; Adjacent-like was the
//   first in Stage 2, Opaque will be the third in Stage 4), Orientation,
//   Base Height.
// - selectedSlopedTransparentNeedsRebuild/showSlopedTransparentRebuildOpening/
//   rebuildSelectedSlopedTransparentOpening — all three were Transparent-
//   exclusive (gated on `selectedElement?.type === 'BuildingElementTransparent'`
//   throughout, single render call site). They depended on
//   `selectedSlopedDimensions`, a GENERIC wall-family value Opaque's
//   not-yet-extracted "Use shape-calculated sloped width/height" reset
//   buttons also read — so that one stays orchestrator-computed and joins
//   ElementFormRenderCtx (see types.ts), while these three Transparent-only
//   derivations are now computed inline in renderPanel from it (no useMemo:
//   renderPanel is a plain function, not a hook, called conditionally by
//   ElementCreator's own switch).
// - getElementSubtype: grepped ElementCreator's switch — no
//   BuildingElementTransparent case exists, so this module's optional
//   `subtype()` is simply omitted (matching every other module with no
//   legacy subtype).
//
// NOT moved (checked, deliberately left in ElementCreator.tsx):
// - applyElementPreset/buildPresetJson (the "Element preset selector" —
//   shown generically for Opaque/Transparent/OnSiteGeneration, per the
//   `PRESET_ELEMENT_TYPES` array and the JSX comment at its render site):
//   both read/write Opaque AND OnSiteGeneration fields too, so neither can
//   move without breaking those not-yet-extracted families. They now write
//   this module's moved inputs by reading `buildingElementTransparentFormState`
//   directly (a plain orchestrator local, like every other module's
//   `xFormState`) — same "read the module's own useFormState return value
//   directly" precedent buildingElementGround.tsx's header documents for
//   systemFormState.systemSubcategory / wetEmitterFormState.subcategory /
//   adjacentLikeElementFormState.adjacentViewerBaseHeightInput.
// - syncFloorMoveHeightInputs (generic floor-move sync shared with
//   Opaque/OnSiteGeneration/Adjacent-like) and applyLineProfileHeights
//   (generic "profile top heights" popover apply, shared with Opaque/
//   Adjacent-like line elements) — both special-case
//   `element.type === 'BuildingElementTransparent'` to also patch
//   mid_height, but are themselves generic multi-family orchestrator
//   callbacks; only their one `midHeightInput.setValue(...)` line was
//   redirected to `buildingElementTransparentFormState.midHeightInput.setValue(...)`.
// - applyHostedParentElement (the "Linked Wall" / dormer "Host Roof" picker
//   handler) — shared with Opaque's still-inline dormer host-roof dropdown,
//   closes over elementIds/elementsById/geometryStore/selection/
//   updateElement, none of which a module holds. Threaded through
//   ElementFormRenderCtx (new this stage — see types.ts), same
//   renderLinearDimensionsFields-style render-bridge precedent.
// - getCurrentElementData — still has one OTHER caller (the advanced fields
//   editor's `currentData` prop) besides the orientation-field fallback that
//   moved with this module, so it stays put (same "two other callers, stays"
//   reasoning adjacentLikeElement.tsx's header gives for the same helper).
//   This module reimplements the one line it needs as a small ctx-driven
//   local (renderPanel's `currentElementForOrientationFallback`), same
//   precedent as that module's own getCurrentElementExtraJson
//   reimplementation.
// - The dormer bundle machinery. Grep-verified Transparent's hydrate/
//   renderPanel have ZERO dormer-conditional branches: a
//   dormer's window sibling is a completely ordinary BuildingElementTransparent
//   element (no special dormer flag on it), and selecting it directly hits
//   this module's normal case with no pre-check — unlike Opaque's dispatch
//   site, which ternaries on `selectedIsDormerAnchor` BEFORE reaching its
//   case body. The dormer bundle's own window-parameter draft inputs
//   (dormerWindowWidthInput etc.) are entirely separate orchestrator/dormer-
//   retained state (decision 2) that regenerates the window sibling via
//   direct `updateElement` store writes, orthogonal to this module and to
//   whichever element happens to be selected.
//
// Shared with the wall family via ctx.shared (same precedent as
// windowShading/contextShading/vents/BuildingElementGround/Adjacent-like):
// widthInput, heightInput, areaInput, baseHeightInput (this module's first
// consumer — see types.ts), parentElement/setParentElement, pitch/setPitch,
// orientation360/setOrientation360, applyOrientationToGeometry.

import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from 'react';
import { useNumericDraftInput } from '../numericDraftInput';
import { roundToTwoDecimals } from '../../geometry/constants';
import { calculateDerivedWindowMidHeight } from '../../lib/zoneDerivation';
import { areaRepeatsSize, lineFaceEnvelope } from '../../lib/profileLineFace';
import {
  buildSlopedPolygonRectangleDimensionPatch,
  slopedPolygonNeedsRectangleRebuild,
} from '../../lib/slopedElementDimensions';
import { DerivedSource, FieldLabelRow, PresetSourceTag, Readout, SourceNote } from '../FieldSource';
import { fabricPresetForTarget } from '../../lib/fabricPreset';
import { clearOwnPatch } from '../../lib/modelPresets';
import { fabricPresetSourceFor, type FabricPresetSource } from '../../lib/fieldDefault';
import { useFabricPresetRulesVersion } from '../../hooks/useFabricPresetRulesVersion';
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import { isOverridden } from '../../lib/fieldSource';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { WINDOW_OPENING_TYPES, conservatoryGlazingOpeningType, isConservatoryGlazing, partOfRoof, windowSections, withConservatoryGlazingOpeningType, withWindowSections } from '../../lib/hemieBundles';
import { CompactSegmentedControl, YesNoControl } from '../WindowDetailControls';
import { FieldValidationIndicator } from '../ValidationIndicator';
import type { Element } from '../../geometry/types';
import {
  numericInputProps,
  useDecimalInput,
  formatToTwoDecimals,
  readExtraJsonRecord,
  type NumericDraftInputBinding,
} from './formPrimitives';
import { hydrateWallSharedFields } from './wallShared';
import { renderWallPitchField } from './wallPitchField';
import { isOrientationPitchAxis } from '../../lib/slopePitchAxis';
import { facingHost, baseForHeightOnWall, heightOnWall } from '../../lib/parentOrientation';
import { useGeometryStore } from '../../stores/geometryStore';
import { CloseShadingFields } from './CloseShadingFields';
import { SecurityRiskField, WindowOpeningParts } from './WindowOpeningParts';
import { openAreaOf, windowTargetInputs, type CloseShadingKind, type WindowTargetInput } from '../../lib/windowOpenings';
import { useTargetRules } from '../../hooks/useTargetRules';
import {
  buildWindowOpeningFieldPatch,
  classifyWindowOpenings,
  syncWindowPartListToMidHeight,
  windowHasSingleOpening,
  windowOpeningPart,
  withWindowOpeningPart,
  type WindowOpeningPart,
  windowOpeningRepairMessages,
  windowOpeningsUseTable,
  windowPartsArePhysical,
  type WindowOpeningField,
  type WindowOpeningRow,
  type WindowOpeningSource,
} from '../../lib/windowOpenings';
import type {
  ElementFormModule,
  ElementFormMore,
  ElementFormRenderCtx,
  ElementFormStateCtx,
} from './types';

// INLINE_FIELD_NOTE_STYLE (now the field-source-note class)/formatToTwoDecimals: RESOLVED in slice-6 STAGE 6 —
// now imported from formPrimitives.ts above instead of duplicated locally;
// see that file's own comment.

export interface BuildingElementTransparentFormState {
  /** The per-window inputs the target takes (windowTargetInputs), as multi-select offers them. */
  windowInputs: readonly WindowTargetInput[];
  /** The target takes an existing building's description: opening type is stated, FHS opening inputs are not. */
  constructionBands: boolean;
  /** The active schema's window parts are physical openings (a8/a9). */
  windowPartsPhysical: boolean;
  /** The active schema's window parts are airflow divisions (a7, Core): their list, with each part's mid height, shows in the advanced fields. */
  windowPartsLegacy: boolean;
  commitOpeningField: (field: WindowOpeningField) => (value: number | '') => void;
  /** Shared with the wall family — see module header comment. */
  widthInput: NumericDraftInputBinding;
  heightInput: NumericDraftInputBinding;
  areaInput: NumericDraftInputBinding;
  baseHeightInput: NumericDraftInputBinding;
  /** The window's Sill (heightOnWall), committed as base_height above the ground. */
  sillInput: NumericDraftInputBinding;
  parentElement: string;
  setParentElement: (value: string) => void;
  pitch: number;
  setPitch: (value: number) => void;
  /** Shared with the wall family — see wallShared.tsx's own doc comment
   * (origin/main PR #31 "Let pitch carry decimals" port). */
  pitchDraftInput: NumericDraftInputBinding;
  orientation360: number;
  setOrientation360: (value: number) => void;
  applyOrientationToGeometry: (desiredOrientationDeg: number) => void;
  /** Captured from ElementFormStateCtx so hydrate/renderPanel (which only
   * receive state/ctx-render, not the full state ctx) can still resolve the
   * current orientation — same precedent as adjacentLikeElement.tsx's
   * getGlobalOrientationOffset threading. */
  getCurrentOrientation: (element: Element) => number | undefined;
  setSlopePitchAxis: ElementFormStateCtx['setSlopePitchAxis'];
  /** Captured from ElementFormStateCtx so hydrate() can seed
   * prevDerivedWindowMidHeightRef/prevDerivedWindowMaxOpenAreaRef below —
   * same threading precedent as getCurrentOrientation above. */
  getTransparentOpeningDerivedValues: ElementFormStateCtx['getTransparentOpeningDerivedValues'];
  /** Window-exclusive state. */
  freeAreaFractionInput: NumericDraftInputBinding;
  freeAreaHeightInput: NumericDraftInputBinding;
  midHeightInput: NumericDraftInputBinding;
  maxWindowOpenAreaInput: NumericDraftInputBinding;
  derivedWindowMidHeight: number;
  /** What the mid height follows ("the drawing"), for its `from …` tag and "Use" chip. */
  midHeightSource: string;
  derivedWindowMaxOpenArea: number;
  /** The values the window's preset gives it (`from <preset>`); none when it follows no preset that holds any. */
  presetSource: FabricPresetSource | undefined;
  /** Which part of a single opening opens; `null` when the choice does not apply. */
  openingPart: WindowOpeningPart | null;
  chooseOpeningPart: (part: WindowOpeningPart) => void;
  /** a8/a9: the window states no openings (an empty part list), which the converter writes as closed. */
  fixed: boolean;
  chooseOpening: (choice: WindowOpeningPart | 'fixed') => void;
  /** Exposed so hydrate() can seed these on selection change — same
   * "expose the ref on state for module-method access" idiom
   * buildingElementGround.tsx's totalAreaInputSetValueRef uses. */
  prevDerivedWindowMidHeightRef: MutableRefObject<number | null>;
  prevDerivedWindowMaxOpenAreaRef: MutableRefObject<number | null>;
}

/** One opening on a8/a9 reads from the row the converter will use; otherwise the stored columns. */
function displayedOpeningValues(
  element: Extract<Element, { type: 'BuildingElementTransparent' }>,
  windowPartsPhysical: boolean,
): Record<WindowOpeningField, number | ''> {
  const openings = windowPartsPhysical ? classifyWindowOpenings(element as unknown as WindowOpeningSource) : null;
  const opening: WindowOpeningRow | undefined =
    openings?.kind === 'rows' && openings.rows.length === 1 ? openings.rows[0] : undefined;
  const display = (key: WindowOpeningField): number | '' => opening?.[key] ?? element[key] ?? '';
  return {
    free_area_height: display('free_area_height'),
    mid_height: display('mid_height'),
    max_window_open_area: display('max_window_open_area'),
  };
}

function useFormState(ctx: ElementFormStateCtx): BuildingElementTransparentFormState {
  const targetRules = useTargetRules();
  const { constructionBands } = targetRules;
  const windowPartsKind = windowPartsArePhysical(ctx.schemaPort, ctx.schemaMode);
  const windowPartsPhysical = windowPartsKind === true;
  const isExistingElementSelection = (): boolean =>
    !!ctx.selection && (ctx.selection.type === 'element' || ctx.selection.type === 'global');

  const commitTransparentFrameAreaFraction = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    ctx.commitExistingElementDraft({
      frame_area_fraction: value === '' ? undefined : value,
    } as Partial<Element>);
  };
  const freeAreaFractionInput = useDecimalInput(
    '',
    commitTransparentFrameAreaFraction,
    { commitOnChange: false, formatOnBlur: 'preserve' },
  );

  const selectedWindow = ctx.selection ? ctx.getElementById(ctx.selection.id) : undefined;
  const commitOpeningField = (field: WindowOpeningField) => (value: number | '') => {
    if (!windowPartsPhysical || selectedWindow?.type !== 'BuildingElementTransparent') {
      ctx.commitElementNumericField(field)(value);
      return;
    }
    ctx.commitExistingElementDraft(
      buildWindowOpeningFieldPatch(selectedWindow as unknown as WindowOpeningSource, field, value) as Partial<Element>,
    );
  };
  // The sill is shown and typed above the window's wall foot on every floor; base_height stays above the ground.
  const floors = useGeometryStore((s) => s.floors);
  const sillWindow = selectedWindow?.type === 'BuildingElementTransparent' ? selectedWindow : undefined;
  const sillInput = useNumericDraftInput(
    sillWindow ? heightOnWall(sillWindow, { elementsById: ctx.elementsById, floors }) ?? '' : '',
    (sill) => {
      if (!sillWindow) return;
      const base = sill === '' ? '' : baseForHeightOnWall(sillWindow, sill, { elementsById: ctx.elementsById, floors });
      ctx.shared.baseHeightInput.setValue(base);
      ctx.commitElementNumericField('base_height')(base);
    },
    { commitOnChange: true, syncExternal: true, formatOnBlur: 'fixed2' },
  );
  const freeAreaHeightInput = useDecimalInput('', commitOpeningField('free_area_height'), { commitOnChange: true });
  const midHeightInput = useDecimalInput('', commitOpeningField('mid_height'), { commitOnChange: true });
  const maxWindowOpenAreaInput = useDecimalInput('', commitOpeningField('max_window_open_area'), { commitOnChange: true, formatOnBlur: 'number' });

  // Table edits and "Convert to a single opening" write the store outside these inputs.
  const storedOpening = windowPartsPhysical && selectedWindow?.type === 'BuildingElementTransparent'
    ? displayedOpeningValues(selectedWindow, true)
    : null;
  const syncFreeAreaHeight = freeAreaHeightInput.syncValue;
  const syncMidHeight = midHeightInput.syncValue;
  const syncMaxOpenArea = maxWindowOpenAreaInput.syncValue;
  useEffect(() => {
    if (!storedOpening) return;
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncFreeAreaHeight(storedOpening.free_area_height);
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncMidHeight(storedOpening.mid_height);
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncMaxOpenArea(storedOpening.max_window_open_area);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sync callbacks change identity every render; only the stored values should trigger a re-read.
  }, [storedOpening?.free_area_height, storedOpening?.mid_height, storedOpening?.max_window_open_area]);

  const midHeightInputSetValueRef = useRef(midHeightInput.syncValue);
  const maxWindowOpenAreaInputSetValueRef = useRef(maxWindowOpenAreaInput.syncValue);
  useEffect(() => {
    midHeightInputSetValueRef.current = midHeightInput.syncValue;
    maxWindowOpenAreaInputSetValueRef.current = maxWindowOpenAreaInput.syncValue;
  }, [maxWindowOpenAreaInput.syncValue, midHeightInput.syncValue]);

  const windowSource = selectedWindow?.type === 'BuildingElementTransparent' ? selectedWindow as unknown as WindowOpeningSource : null;
  const openingPart = windowSource && isExistingElementSelection() && windowHasSingleOpening(windowSource)
    ? windowOpeningPart(windowSource)
    : null;
  /** Opening mid-height in Vulcan's ground-relative editor coordinates: the centre of the part that opens. */
  const midHeightFor = (part: WindowOpeningPart): number => {
    const h = Number(ctx.shared.heightInput.value) || 0;
    const baseM =
      typeof ctx.shared.baseHeightInput.value === 'number' &&
      ctx.shared.baseHeightInput.value > 0
        ? ctx.shared.baseHeightInput.value
        : ctx.derivedBaseHeight;
    const freeH = typeof freeAreaHeightInput.value === 'number' ? freeAreaHeightInput.value : undefined;
    return calculateDerivedWindowMidHeight(baseM + (selectedWindow ? lineFaceEnvelope(selectedWindow).bottom : 0), h, part, freeH,
      selectedWindow?.type === 'BuildingElementTransparent' ? selectedWindow.pitch : undefined);
  };
  const derivedWindowMidHeight = midHeightFor(openingPart ?? 'whole');
  // A roof window's height runs up the slope; its mid height is a height above ground.
  // Whichever part opens, and on a roof its pitch too, the drawing gives it (UI conventions §1).
  const midHeightSource = 'the drawing';

  /** Choosing the part moves a mid height that follows the drawing; a typed one stays. */
  const chooseOpeningPart = (part: WindowOpeningPart) => {
    if (!windowSource || part === openingPart) return;
    const current = typeof midHeightInput.value === 'number' ? midHeightInput.value : null;
    const next = midHeightFor(part);
    const follows = next > 0 && (current == null || current <= 0 || !isOverridden(derivedWindowMidHeight, current));
    // a7: a list that follows the mid height keeps following it, as on a8/a9.
    const followingList = !follows || windowPartsPhysical || typeof windowSource.mid_height !== 'number'
      ? null
      : syncWindowPartListToMidHeight(windowSource, windowSource.mid_height, next);
    const midPatch: { mid_height?: number | ''; extra_json?: Record<string, unknown> } = !follows
      ? {}
      : windowPartsPhysical
        ? buildWindowOpeningFieldPatch(windowSource, 'mid_height', next)
        : { mid_height: next, ...(followingList ? { extra_json: followingList } : {}) };
    ctx.commitExistingElementDraft({
      ...midPatch,
      extra_json: withWindowOpeningPart({ ...windowSource, extra_json: midPatch.extra_json ?? windowSource.extra_json }, part),
    } as Partial<Element>);
    if (follows) midHeightInput.setValue(next);
  };

  // An empty part list is a window that does not open: the converter gives it one zero-area opening
  // the height of the window (`insert_closed_opening`), so it needs no free height or open area.
  const statedParts = windowSource ? readExtraJsonRecord(windowSource.extra_json).window_part_list : undefined;
  const fixed = windowPartsPhysical && isExistingElementSelection() && Array.isArray(statedParts) && statedParts.length === 0;
  const chooseOpening = (choice: WindowOpeningPart | 'fixed') => {
    if (!windowSource) return;
    if (choice === 'fixed') {
      if (!fixed) ctx.commitExistingElementDraft({ extra_json: { ...withWindowOpeningPart(windowSource, 'whole'), window_part_list: [] } } as Partial<Element>);
      return;
    }
    if (!fixed) { chooseOpeningPart(choice); return; }
    const extra = { ...readExtraJsonRecord(windowSource.extra_json) };
    delete extra.window_part_list;
    ctx.commitExistingElementDraft({ extra_json: withWindowOpeningPart({ ...windowSource, extra_json: extra }, choice) } as Partial<Element>);
  };

  // The values the window's preset gives it: shown as "from <preset>", and its free height as the run takes it.
  const storedPreset = useGeometryStore((s) => s.fabricPreset);
  const presetRulesVersion = useFabricPresetRulesVersion();
  const presetSource = useMemo(() => {
    void presetRulesVersion;
    return selectedWindow?.type === 'BuildingElementTransparent' ? fabricPresetSourceFor(selectedWindow, fabricPresetForTarget(storedPreset, targetRules)) : undefined;
  }, [presetRulesVersion, selectedWindow, storedPreset, targetRules]);
  const presetFreeHeight = typeof presetSource?.values.free_area_height === 'number' ? presetSource.values.free_area_height : undefined;

  /** Max openable area from geometry (`openAreaOf`): the free height is the window's own, else its preset's. */
  const derivedWindowMaxOpenArea = useMemo(() => openAreaOf(
    Number(ctx.shared.widthInput.value) || 0,
    Number(ctx.shared.heightInput.value) || 0,
    Number(freeAreaHeightInput.value === '' ? presetFreeHeight ?? 0 : freeAreaHeightInput.value) || 0,
  ), [freeAreaHeightInput.value, presetFreeHeight, ctx.shared.heightInput.value, ctx.shared.widthInput.value]);

  const prevDerivedWindowMidHeightRef = useRef<number | null>(null);
  const prevDerivedWindowMaxOpenAreaRef = useRef<number | null>(null);

  // Keep derived window fields in sync while preserving manual overrides:
  // auto-update only when the current value still matches the previous
  // derived value (or is empty), so user-entered custom values are not
  // clobbered.
  useEffect(() => {
    if (ctx.elementType !== 'BuildingElementTransparent') {
      prevDerivedWindowMidHeightRef.current = derivedWindowMidHeight;
      prevDerivedWindowMaxOpenAreaRef.current = derivedWindowMaxOpenArea;
      return;
    }

    const nextMid = derivedWindowMidHeight;
    const prevMid = prevDerivedWindowMidHeightRef.current;
    const currentMid = typeof midHeightInput.value === 'number' ? midHeightInput.value : null;
    // a8/a9: selecting or finishing an edit never rewrites an authored window. Only a geometry
    // change moves a value, and only when it writes what the converter reads.
    const authoredWindow = windowPartsPhysical && isExistingElementSelection();
    const openingState = authoredWindow && selectedWindow?.type === 'BuildingElementTransparent'
      ? classifyWindowOpenings(selectedWindow as unknown as WindowOpeningSource)
      : null;
    const columnsAreRead = openingState?.kind === 'needs_input'
      || (openingState?.kind === 'rows' && openingState.source !== 'parts');
    const movedWithGeometry = (current: number | null, previous: number | null, next: number) =>
      columnsAreRead
      && previous != null
      && Math.abs(next - previous) > 0.005
      && (current == null || Math.abs(current - previous) <= 0.005);
    // An existing window is never rewritten on selection: the store derives these on geometry
    // edits, and only a8/a9 moves an authored value here (above). The rest covers a new window.
    const existingWindow = isExistingElementSelection();
    const shouldSyncMid =
      !midHeightInput.isEditing &&
      (existingWindow
        ? authoredWindow && movedWithGeometry(currentMid, prevMid, nextMid)
        : (currentMid == null || currentMid <= 0 || prevMid == null || Math.abs(currentMid - prevMid) <= 0.005));
    if (nextMid > 0 && shouldSyncMid && (currentMid == null || Math.abs(currentMid - nextMid) > 0.005)) {
      midHeightInputSetValueRef.current(nextMid);
      if (existingWindow) {
        commitOpeningField('mid_height')(nextMid);
      }
    }
    prevDerivedWindowMidHeightRef.current = nextMid;

    const nextOpenArea = derivedWindowMaxOpenArea;
    const prevOpenArea = prevDerivedWindowMaxOpenAreaRef.current;
    const currentOpenArea =
      typeof maxWindowOpenAreaInput.value === 'number' ? maxWindowOpenAreaInput.value : null;
    const shouldSyncOpenArea =
      !maxWindowOpenAreaInput.isEditing &&
      freeAreaHeightInput.value !== '' &&
      (existingWindow
        ? authoredWindow && movedWithGeometry(currentOpenArea, prevOpenArea, nextOpenArea)
        : (
            currentOpenArea == null ||
            (nextOpenArea > 0 && currentOpenArea <= 0) ||
            prevOpenArea == null ||
            Math.abs(currentOpenArea - prevOpenArea) <= 0.005
          ));
    if (
      shouldSyncOpenArea &&
      (currentOpenArea == null || Math.abs(currentOpenArea - nextOpenArea) > 0.005)
    ) {
      maxWindowOpenAreaInputSetValueRef.current(nextOpenArea);
      if (existingWindow) {
        commitOpeningField('max_window_open_area')(nextOpenArea);
      }
    }
    prevDerivedWindowMaxOpenAreaRef.current = nextOpenArea;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ctx is a fresh object literal every render (see ElementCreator.tsx's elementFormStateCtx); depending on the whole object would defeat memoization for no benefit (same idiom as system.tsx/thermalBridgeLinear.tsx's ctx.* dep arrays). The legacy dep array also listed isExistingElementSelection (a useCallback); dropping it is inert because hydrate() writes the two listed input deps on every selection change, so the effect already re-runs whenever selection observably changes — the only skipped case is a redundant repair-write when consecutive selections share identical derived values.
  }, [
    ctx.elementType,
    derivedWindowMidHeight,
    derivedWindowMaxOpenArea,
    midHeightInput.value,
    maxWindowOpenAreaInput.value,
    midHeightInput.isEditing,
    maxWindowOpenAreaInput.isEditing,
    freeAreaHeightInput.value,
  ]);

  return {
    windowInputs: windowTargetInputs(constructionBands),
    constructionBands,
    windowPartsPhysical,
    windowPartsLegacy: windowPartsKind === false,
    commitOpeningField,
    widthInput: ctx.shared.widthInput,
    heightInput: ctx.shared.heightInput,
    areaInput: ctx.shared.areaInput,
    baseHeightInput: ctx.shared.baseHeightInput,
    sillInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
    pitch: ctx.shared.pitch,
    setPitch: ctx.shared.setPitch,
    pitchDraftInput: ctx.shared.pitchDraftInput,
    orientation360: ctx.shared.orientation360,
    setOrientation360: ctx.shared.setOrientation360,
    applyOrientationToGeometry: ctx.shared.applyOrientationToGeometry,
    getCurrentOrientation: ctx.getCurrentOrientation,
    setSlopePitchAxis: ctx.setSlopePitchAxis,
    getTransparentOpeningDerivedValues: ctx.getTransparentOpeningDerivedValues,
    freeAreaFractionInput,
    freeAreaHeightInput,
    midHeightInput,
    maxWindowOpenAreaInput,
    derivedWindowMidHeight,
    midHeightSource,
    derivedWindowMaxOpenArea,
    presetSource,
    openingPart,
    chooseOpeningPart,
    fixed,
    chooseOpening,
    prevDerivedWindowMidHeightRef,
    prevDerivedWindowMaxOpenAreaRef,
  };
}

const OPENING_PART_OPTIONS: Array<{ value: WindowOpeningPart; label: string }> = [
  { value: 'whole', label: 'Whole' },
  { value: 'top', label: 'Top' },
  { value: 'bottom', label: 'Bottom' },
];
const OPENING_CHOICES: Array<{ value: WindowOpeningPart | 'fixed'; label: string }> = [...OPENING_PART_OPTIONS, { value: 'fixed', label: 'Fixed' }];

const SECTION_BUTTONS_STYLE = { display: 'flex', gap: 8, flexWrap: 'wrap' } as const;

/** The window's form: its main fields, and the derived values under More. */
function windowView(state: BuildingElementTransparentFormState, ctx: ElementFormRenderCtx): { main: ReactNode; more: ElementFormMore | null } {
    const {
      elementType,
      selection,
      getElementById,
      commitExistingElementDraft,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRef,
      getFieldValidationIssue,
      fieldUnit,
      comparisonFieldIndicators,
      selectedElement,
      selectedShape,
      derivedPolygonArea,
      liveRectArea,
      selectedSlopedDimensions,
      renderLinearDimensionsFields,
      openingFields,
      renderOpeningPartFields,
      openingPartKeys,
      derivedDefaults,
    } = ctx;
    // The preset's free height and frame area fraction, which a blank field follows.
    const presetFree = typeof state.presetSource?.values.free_area_height === 'number' ? state.presetSource.values.free_area_height : undefined;
    const presetFrame = typeof state.presetSource?.values.frame_area_fraction === 'number' ? state.presetSource.values.frame_area_fraction : undefined;
    // A blank frame area fraction, as the converter fills it (`WINDOW_FRAME_AREA_FRACTION`).
    const frameAreaFractionDefault = selectedElement?.name
      ? rowDerivedDefaults(derivedDefaults, `/Window Elements/${encodePointerToken(selectedElement.name)}`)?.frame_area_fraction as number | undefined
      : undefined;

    // ElementCreator's getCurrentElementData has one OTHER call site (the
    // advanced fields editor's currentData prop) besides this module's
    // orientation-field fallback, so it stays orchestrator-owned; this is a
    // small ctx-driven reimplementation of the one line this module needs —
    // see module header note.
    const currentElementForOrientationFallback = (): Element | Record<string, never> => {
      if (selection?.type !== 'element' && selection?.type !== 'global') return {};
      const element = getElementById(selection.id);
      return element || {};
    };

    const showSlopedTransparentRebuildOpening =
      selectedElement?.type === 'BuildingElementTransparent' &&
      selectedShape === 'sloped-polygon' &&
      !!selectedSlopedDimensions &&
      slopedPolygonNeedsRectangleRebuild({
        coordinates: selectedElement.coordinates,
        widthM: selectedSlopedDimensions.width,
        heightM: selectedSlopedDimensions.height,
        pitchDegrees: typeof selectedElement.pitch === 'number' ? selectedElement.pitch : state.pitch,
      });
    const showSlopePitchAxis =
      selectedElement?.type === 'BuildingElementTransparent' &&
      selectedShape === 'sloped-polygon' &&
      !selectedElement.parent_element;
    const orientationPitchAxis = showSlopePitchAxis && isOrientationPitchAxis(selectedElement);
    const rebuildSelectedSlopedTransparentOpening = () => {
      if (
        selectedElement?.type !== 'BuildingElementTransparent' ||
        selectedShape !== 'sloped-polygon' ||
        !selectedSlopedDimensions
      ) return;
      const nextWidth =
        typeof state.widthInput.value === 'number' && state.widthInput.value > 0
          ? state.widthInput.value
          : selectedSlopedDimensions.width;
      const nextHeight =
        typeof state.heightInput.value === 'number' && state.heightInput.value > 0
          ? state.heightInput.value
          : selectedSlopedDimensions.height;
      const patch = buildSlopedPolygonRectangleDimensionPatch({
        coordinates: selectedElement.coordinates,
        widthM: nextWidth,
        heightM: nextHeight,
        pitchDegrees: typeof selectedElement.pitch === 'number' ? selectedElement.pitch : state.pitch,
      });
      if (!patch) return;
      if (typeof patch.width === 'number') state.widthInput.setValue(patch.width);
      if (typeof patch.height === 'number') state.heightInput.setValue(patch.height);
      if (typeof patch.area === 'number') state.areaInput.setValue(patch.area);
      commitExistingElementDraft(patch);
    };

    const windowSource = selectedElement?.type === 'BuildingElementTransparent'
      ? selectedElement as unknown as WindowOpeningSource
      : null;
    const openingsInTable = state.windowPartsPhysical && !!windowSource && windowOpeningsUseTable(windowSource);
    const hidden = ctx.hidden;
    // The single opening's inputs, where the target reads them and no part table holds them.
    const opensHere = !openingsInTable && !hidden('free_area_height');
    const openings = state.windowPartsPhysical && windowSource ? classifyWindowOpenings(windowSource) : null;
    const openingNote = !openingsInTable && openings?.kind === 'repair'
      ? `${windowOpeningRepairMessages(openings).join('. ')}${openings.reason === 'conflicting_heights' ? ' Entering a mid height replaces the parts with one opening.' : ''}`
      : null;

    // A window in a wall: width, height and sill in one row. A hosted window's pitch and
    // orientation are its wall's ("On Wall (S) · faces S"), so only a free one, or one in a
    // Non-Exposed wall (the converter keeps its own), shows them.
    const lineWindow = selectedElement?.type === 'BuildingElementTransparent' && selectedElement.coordinates?.length === 2;
    const hosted = !!selectedElement && !!facingHost(selectedElement, ctx.elementsById);
    // HEM:EPC takes a conservatory roof's glazing with no close shading or security risk.
    // (Its own, saved before roofs were roof parts, or its roof part's: only a conservatory's roof is glazed.)
    const conservatoryRoofGlazing = selectedElement?.type === 'BuildingElementTransparent' && !!partOfRoof(selectedElement);
    const baseHeightInput = (
      <StandardInput
        {...numericInputProps(state.sillInput)}
        unit={fieldUnit('base_height')}
        step="0.01"
        min="0"
        variant="ghost"
        size="md"
        className={lineWindow ? 'flex-1' : undefined}
        aria-label={lineWindow ? 'Sill' : undefined}
      />
    );
    // A window with no wall faces its own way: its pitch and orientation come first, under On.
    const ownFacing = hosted ? null : (
      <>
      {renderWallPitchField(
        {
          pitch: state.pitch,
          setPitch: state.setPitch,
          pitchDraftInput: state.pitchDraftInput,
          parentElement: state.parentElement,
        },
        ctx,
        {
          disabledWhenParented: false,
          // DECISION 6 (see module header): preserved singular, byte-for-
          // byte — the plural form's extra camelCase alias is a no-op for
          // 'pitch' (no underscore to convert), so there is nothing this
          // demonstrably drops.
          refRegistrar: registerBaseFieldRef,
        },
      )}
      {showSlopePitchAxis ? (
        <>
          {renderFieldLabel('Pitch axis:')}
          <div className="element-input">
            <CompactSegmentedControl
              value={orientationPitchAxis ? 'orientation' : 'bottom-edge'}
              options={[
                { value: 'bottom-edge', label: 'Bottom edge' },
                { value: 'orientation', label: 'Orientation' },
              ]}
              onChange={(axis) => state.setSlopePitchAxis(selectedElement.id, axis)}
              ariaLabel="Pitch axis"
            />
          </div>
        </>
      ) : null}
      {renderFieldLabel('Orientation (degrees):', elementType, 'orientation360')}
      <div className="element-input" ref={registerBaseFieldRef('orientation360')}>
        <StandardInput
          type="number"
          value={Number.isFinite(state.orientation360) ? state.orientation360 : (state.getCurrentOrientation(currentElementForOrientationFallback() as Element) ?? '')}
          unit={fieldUnit('orientation360')}
          // StandardInput passes on only text that reads as a number; a blank keeps the drawn orientation.
          onChange={(e) => { if (e.target.value.trim() !== '') state.setOrientation360(Number(e.target.value)); }}
          onBlur={(e) => {
            if (e.currentTarget.value.trim() === '') return;
            const typed = Number(e.currentTarget.value);
            state.setOrientation360(typed);
            state.applyOrientationToGeometry(typed);
          }}
          min="0"
          max="360"
          variant="ghost"
          size="md"
        />
      </div>
      </>
    );
    // The frame area fraction: its preset's, or the default while blank, tagged in its label row.
    const frameTag = presetFrame !== undefined ? (
      <PresetSourceTag preset={state.presetSource!} value={presetFrame} own={state.freeAreaFractionInput.value} fieldLabel="Frame area fraction"
        onUse={() => { state.freeAreaFractionInput.setValue(''); commitExistingElementDraft({ frame_area_fraction: undefined } as Partial<Element>); }} />
    ) : frameAreaFractionDefault !== undefined && state.freeAreaFractionInput.value === '' ? <SourceNote>default</SourceNote> : undefined;
    // With a source (a preset or the default) the run has a value, so it goes under More (UI conventions §3).
    const frameHasSource = presetFrame !== undefined || frameAreaFractionDefault !== undefined;
    const frameField = (
      <>
        {renderFieldLabel('Frame area fraction', elementType, 'frame_area_fraction', frameTag)}
        <div className="element-input" ref={registerBaseFieldRef('frame_area_fraction')}>
          <StandardInput
            {...numericInputProps(state.freeAreaFractionInput)}
            placeholder={presetFrame !== undefined ? String(presetFrame) : frameAreaFractionDefault === undefined ? undefined : String(frameAreaFractionDefault)}
            unit={fieldUnit('frame_area_fraction')}
            step="0.01"
            min="0"
            max="1"
            variant="ghost"
            size="md"
          />
        </div>
      </>
    );
    const main = (
      <>
        {ctx.windowHost}
        {ownFacing}
        {selectedShape !== 'polygon' && (
          renderLinearDimensionsFields(registerBaseFieldRef, {
            widthStep: '0.01',
            heightStep: '0.01',
            includeWallShape: true,
            sill: lineWindow ? {
              label: renderFieldLabel('Sill (m):', elementType, 'base_height'),
              field: baseHeightInput,
            } : undefined,
          })
        )}
        {ctx.windowEditAll}
        {showSlopedTransparentRebuildOpening ? (
          <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="btn editor-action-btn editor-action-btn--secondary"
              onClick={rebuildSelectedSlopedTransparentOpening}
            >
              Rebuild opening
            </button>
          </div>
        ) : null}
        {!areaRepeatsSize(selectedElement, selectedShape) && <>
          {renderFieldLabelWithComparisonIndicator('Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
          <div className="element-input" ref={registerBaseFieldRef('area')}>
            <Readout
              value={formatToTwoDecimals(selectedShape === 'polygon' ? derivedPolygonArea : liveRectArea)}
              unit={fieldUnit('area')}
              label="Area"
            />
          </div>
        </>}
        {/* Thermal values follow the size: the inputs every window states, before how it opens. */}
        {ctx.thermalValues}
        {opensHere && <>
        {state.openingPart || state.fixed ? <>
          <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>Part that opens</div>
          <div className="element-input" ref={registerBaseFieldRef('openingPart')}>
            <CompactSegmentedControl<WindowOpeningPart | 'fixed'>
              value={state.fixed ? 'fixed' : state.openingPart!}
              options={state.windowPartsPhysical ? OPENING_CHOICES : OPENING_PART_OPTIONS}
              onChange={state.chooseOpening}
              ariaLabel="Part that opens"
            />
          </div>
        </> : null}
        {!state.fixed && <>
        {renderFieldLabel('Free area height (m)', elementType, undefined, presetFree === undefined ? undefined : (
          <PresetSourceTag preset={state.presetSource!} value={presetFree} own={state.freeAreaHeightInput.value} unit="m" fieldLabel="Free area height"
            onUse={() => {
              // The open area worked out from its own free height goes with it (`clearOwnPatch`).
              if (!selectedElement) return;
              const patch = clearOwnPatch(selectedElement, 'window', ['free_area_height']);
              state.freeAreaHeightInput.setValue('');
              if ('max_window_open_area' in patch) state.maxWindowOpenAreaInput.setValue('');
              commitExistingElementDraft(patch);
            }} />
        ))}
        <div
          className="element-input"
          style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          ref={registerBaseFieldRef('freeAreaHeight')}
        >
          <StandardInput
            {...numericInputProps(state.freeAreaHeightInput)}
            placeholder={presetFree === undefined ? undefined : String(presetFree)}
            unit={fieldUnit('free_area_height')}
            step="0.01"
            min="0"
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('freeAreaHeight', state.freeAreaHeightInput.value)} issue={getFieldValidationIssue('freeAreaHeight', state.freeAreaHeightInput.value) || undefined} />
        </div>
        </>}
        </>}
        {openingNote ? <div className="field-source-note">{openingNote}</div> : null}
        {windowSource && state.windowPartsPhysical && !hidden('window_part_list') && (
          <WindowOpeningParts source={windowSource} commit={(patch) => commitExistingElementDraft(patch as Partial<Element>)}
            renderPartFields={renderOpeningPartFields} openingKeys={openingPartKeys} />
        )}
        {selectedElement?.type === 'BuildingElementTransparent' && (state.windowInputs.includes('opening_type') || isConservatoryGlazing(selectedElement, ctx.elementsById)) ? (
          <>
            {isConservatoryGlazing(selectedElement, ctx.elementsById) ? (() => {
              // The converter takes blank as closed, so an older file's stated "closed" shows as the blank choice.
              const stated = conservatoryGlazingOpeningType(selectedElement);
              const shown = stated === 'closed' ? '' : stated ?? '';
              return <>
              <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>
                <FieldLabelRow label="Opening type" labelExtra={shown ? undefined : <SourceNote>default</SourceNote>} />
              </div>
              <div className="element-input" ref={registerBaseFieldRef('window_sections')}>
                <StandardDropdown
                  value={shown}
                  onChange={(value) => commitExistingElementDraft({
                    extra_json: withConservatoryGlazingOpeningType(selectedElement, value || null),
                  })}
                  options={[
                    { value: '', label: 'Closed' },
                    { value: 'half opening top', label: 'Half opening (top)' },
                    { value: 'top third opening', label: 'Third opening (top)' },
                  ]}
                  aria-label="Opening type"
                  variant="ghost"
                  size="md"
                />
              </div>
              </>;
            })() : (() => {
              // One section by default; a window of several panes (a fixed pane beside a casement) states each, left to right.
              const stated = windowSections(selectedElement);
              const sections = stated.length ? stated : [{ windowType: '' }];
              const save = (next: typeof sections) => commitExistingElementDraft({
                extra_json: withWindowSections(selectedElement, next.every((section) => !section.windowType) && next.length === 1 ? [] : next),
              });
              const patchSection = (index: number, change: Partial<(typeof sections)[number]>) =>
                save(sections.map((section, i) => (i === index ? { ...section, ...change } : section)));
              return (
                <>
                <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>Opening type</div>
                <div className="element-input" ref={registerBaseFieldRef('window_sections')} style={{ display: 'grid', gap: 6 }}>
                  {sections.map((section, index) => (
                    // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- sections are positional (left to right) and carry no id.
                    <div key={index} style={{ display: 'grid', gap: 4 }}>
                      {sections.length > 1 && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Section {index + 1}</div>}
                      <StandardDropdown
                        value={section.windowType}
                        onChange={(value) => patchSection(index, { windowType: value })}
                        options={[
                          { value: '', label: 'Choose' },
                          ...WINDOW_OPENING_TYPES.map((type) => ({ value: type, label: type.charAt(0).toUpperCase() + type.slice(1) })),
                        ]}
                        aria-label={sections.length > 1 ? `Section ${index + 1} opening type` : 'Opening type'}
                        variant="ghost"
                        size="md"
                      />
                      {sections.length > 1 && (
                        <StandardInput
                          type="number"
                          label="Width fraction"
                          placeholder="Equal share"
                          min="0.01"
                          max="1"
                          step="0.05"
                          value={section.widthFraction?.toString() ?? ''}
                          onChange={(e) => {
                            const value = e.target.value === '' ? undefined : Number(e.target.value);
                            patchSection(index, { widthFraction: value !== undefined && Number.isFinite(value) ? value : undefined });
                          }}
                          variant="ghost"
                          size="md"
                        />
                      )}
                      {section.windowType && section.windowType !== 'closed' && (
                        <StandardDropdown
                          label="Opening angle"
                          labelExtra={section.openingAngle ? undefined : <SourceNote>default</SourceNote>}
                          value={section.openingAngle ?? ''}
                          onChange={(value) => patchSection(index, { openingAngle: value || undefined })}
                          options={[
                            { value: '', label: 'Standard' },
                            { value: 'full', label: 'Full' },
                            { value: 'restricted', label: 'Restricted' },
                          ]}
                          variant="ghost"
                          size="md"
                        />
                      )}
                      {sections.length > 1 && (
                        <button type="button" className="btn btn-small btn-secondary" onClick={() => save(sections.filter((_, i) => i !== index))}>
                          Remove glazing section {index + 1}
                        </button>
                      )}
                    </div>
                  ))}
                  <div style={SECTION_BUTTONS_STYLE}>
                  <button type="button" className="btn btn-small btn-secondary" onClick={() => save([...sections, { windowType: '' }])}>
                    Add glazing section
                  </button>
                  </div>
                </div>
                </>
              );
            })()}
            {!isConservatoryGlazing(selectedElement, ctx.elementsById) && (
              <>
                <div className="element-label">Trickle vent</div>
                <div className="element-input">
                  <YesNoControl
                    ariaLabel="Trickle vent"
                    value={selectedElement.extra_json?.has_trickle_vent === true}
                    onChange={(fitted) => {
                      const rest = { ...selectedElement.extra_json };
                      delete rest.has_trickle_vent;
                      commitExistingElementDraft({ extra_json: fitted ? { ...rest, has_trickle_vent: true } : rest });
                    }}
                  />
                </div>
              </>
            )}
          </>
        ) : null}
        {selectedElement?.type === 'BuildingElementTransparent' && !conservatoryRoofGlazing && (
          <SecurityRiskField
            element={selectedElement}
            fieldRef={registerBaseFieldRef('security_risk')}
            commit={(securityRisk) => commitExistingElementDraft({ extra_json: { ...readExtraJsonRecord(selectedElement.extra_json), security_risk: securityRisk } })}
          />
        )}
        {frameHasSource ? null : frameField}
        {!(lineWindow && selectedShape !== 'polygon') && <>
          {renderFieldLabel(`${resolveFieldLabelContent('base_height')} (m):`, elementType, 'base_height')}
          <div className="element-input" ref={registerBaseFieldRef('base_height')}>
            {baseHeightInput}
          </div>
        </>}
        {selectedElement?.name && !conservatoryRoofGlazing && state.windowInputs.some((input) => input !== 'opening_type') && (
          <CloseShadingFields windowName={selectedElement.name} kinds={state.windowInputs.filter((input): input is CloseShadingKind => input !== 'opening_type')} elementsById={ctx.elementsById} updateElement={ctx.updateElement} />
        )}
        {/* Overheating last: the window's own inputs above it are not overheating inputs. */}
        {openingFields}
      </>
    );
    // Derived values go under More (UI conventions §3): the mid height (not on an a7 window that states its
    // own part list, which gives each part's and replaces it), the open area, and a frame area fraction with a source.
    const statesLegacyParts = state.windowPartsLegacy && Array.isArray(readExtraJsonRecord(selectedElement?.extra_json).window_part_list)
      && (readExtraJsonRecord(selectedElement?.extra_json).window_part_list as unknown[]).length > 0;
    const hasIssue = (keys: readonly string[], value: unknown) => keys.some((key) => !!ctx.getFieldValidationState(key, value));
    const showMid = opensHere && !state.fixed && !hidden('mid_height')
      // A mid height with a message stays, so the message has its field.
      && !(statesLegacyParts && !hasIssue(['midHeight', 'mid_height'], state.midHeightInput.value));
    const showOpen = opensHere && !state.fixed && !hidden('max_window_open_area');
    const labels = [...(showMid ? ['mid height'] : []), ...(showOpen ? ['open area'] : []), ...(frameHasSource ? ['frame area fraction'] : [])];
    const more: ElementFormMore | null = labels.length ? {
      fields: (
        <>
          {showMid && <>
          {renderFieldLabel(
            'Mid height (m)',
            elementType,
            undefined,
            <DerivedSource
              derived={state.derivedWindowMidHeight > 0 ? state.derivedWindowMidHeight : null}
              current={state.midHeightInput.value}
              info={<SourceNote>from {state.midHeightSource}</SourceNote>}
              useLabel={`Use ${state.midHeightSource}`}
              unit="m"
              fieldLabel="Mid height"
              onUse={(value) => {
                state.midHeightInput.setValue(value);
                state.commitOpeningField('mid_height')(value);
              }}
            />,
          )}
          <div
            className="element-input"
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
            ref={registerBaseFieldRef('midHeight')}
          >
            <StandardInput
              {...numericInputProps(state.midHeightInput)}
              unit={fieldUnit('mid_height')}
              step="0.01"
              min="0"
              variant="ghost"
              size="md"
              className={state.derivedWindowMidHeight > 0 && !isOverridden(state.derivedWindowMidHeight, state.midHeightInput.value) ? 'flex-1 field-value--source' : 'flex-1'}
              placeholder={state.derivedWindowMidHeight > 0 ? String(state.derivedWindowMidHeight) : undefined}
            />
            <FieldValidationIndicator
              hasIssue={!!getFieldValidationIssue('midHeight', state.midHeightInput.value)}
              issue={getFieldValidationIssue('midHeight', state.midHeightInput.value) || undefined}
            />
          </div>
          </>}
          {showOpen && <>
          {renderFieldLabel(
            'Open area (m²)',
            elementType,
            undefined,
            state.freeAreaHeightInput.value !== '' || presetFree !== undefined ? (
              <DerivedSource
                derived={state.derivedWindowMaxOpenArea}
                current={state.maxWindowOpenAreaInput.value}
                info={<SourceNote>from width × free height</SourceNote>}
                useLabel="Use width × free height"
                unit="m²"
                fieldLabel="Open area"
                onUse={(value) => {
                  // Following the preset's free height, the run works the open area out: none is stored.
                  if (state.freeAreaHeightInput.value === '' && presetFree !== undefined) {
                    state.maxWindowOpenAreaInput.setValue('');
                    commitExistingElementDraft({ max_window_open_area: undefined } as Partial<Element>);
                    return;
                  }
                  state.maxWindowOpenAreaInput.setValue(value);
                  state.commitOpeningField('max_window_open_area')(value);
                }}
              />
            ) : undefined,
          )}
          <div
            className="element-input"
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
            ref={registerBaseFieldRef('maxWindowOpenArea')}
          >
            <StandardInput
              {...numericInputProps(state.maxWindowOpenAreaInput)}
              unit={fieldUnit('max_window_open_area')}
              step="0.01"
              min="0"
              variant="ghost"
              size="md"
              className={(state.freeAreaHeightInput.value !== '' || presetFree !== undefined) && !isOverridden(state.derivedWindowMaxOpenArea, state.maxWindowOpenAreaInput.value) ? 'flex-1 field-value--source' : 'flex-1'}
              placeholder={state.freeAreaHeightInput.value === '' && presetFree !== undefined ? String(state.derivedWindowMaxOpenArea) : undefined}
            />
            <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('maxWindowOpenArea', state.maxWindowOpenAreaInput.value)} issue={getFieldValidationIssue('maxWindowOpenArea', state.maxWindowOpenAreaInput.value) || undefined} />
          </div>
          </>}
          {frameHasSource ? frameField : null}
        </>
      ),
      labels,
      keys: ['midHeight', 'mid_height', 'maxWindowOpenArea', 'max_window_open_area', 'frame_area_fraction'],
      // Open while the window states one of them: a stated value is never folded away.
      stated: (showMid && state.midHeightInput.value !== '') || (showOpen && state.maxWindowOpenAreaInput.value !== '')
        || (frameHasSource && state.freeAreaFractionInput.value !== ''),
      // A field with a message opens it too: the message shows at its field.
      reveal: [
        ...(showMid && hasIssue(['midHeight', 'mid_height'], state.midHeightInput.value) ? ['mid_height'] : []),
        ...(showOpen && hasIssue(['maxWindowOpenArea', 'max_window_open_area'], state.maxWindowOpenAreaInput.value) ? ['max_window_open_area'] : []),
        ...(frameHasSource && hasIssue(['frame_area_fraction'], state.freeAreaFractionInput.value) ? ['frame_area_fraction'] : []),
      ].join(' ') || undefined,
    } : null;
    return { main, more };
}

export const buildingElementTransparentFormModule: ElementFormModule<BuildingElementTransparentFormState> = {
  type: 'BuildingElementTransparent',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'BuildingElementTransparent') return;
    // Shared Opaque/Transparent prefix, factored once — see wallShared.tsx's
    // hydrateWallSharedFields header for the full "risky seam" writeup.
    hydrateWallSharedFields(state, element, state.getCurrentOrientation);

    // Window-specific fields.
    const opening = displayedOpeningValues(element, state.windowPartsPhysical);

    state.freeAreaFractionInput.setValue(element.frame_area_fraction ?? '');
    state.freeAreaHeightInput.setValue(opening.free_area_height);
    state.midHeightInput.setValue(opening.mid_height);
    state.maxWindowOpenAreaInput.setValue(opening.max_window_open_area);

    // On a8/a9 the baseline must match the rounded inputs, or rounding reads as a geometry edit.
    const transparentDerived = state.getTransparentOpeningDerivedValues(state.windowPartsPhysical
      ? {
          ...element,
          width: typeof element.width === 'number' ? roundToTwoDecimals(element.width) : element.width,
          height: typeof element.height === 'number' ? roundToTwoDecimals(element.height) : element.height,
          base_height: typeof element.base_height === 'number' ? roundToTwoDecimals(element.base_height) : element.base_height,
          free_area_height: opening.free_area_height === '' ? undefined : opening.free_area_height,
        } as typeof element
      : element);
    state.prevDerivedWindowMidHeightRef.current = transparentDerived.midHeight;
    state.prevDerivedWindowMaxOpenAreaRef.current = transparentDerived.maxWindowOpenArea;
  },

  reset(state) {
    state.freeAreaFractionInput.setValue('');
    state.freeAreaHeightInput.setValue('');
    state.midHeightInput.setValue('');
    state.maxWindowOpenAreaInput.setValue('');
  },

  renderPanel(state, ctx) {
    return windowView(state, ctx).main;
  },

  renderMore(state, ctx) {
    return windowView(state, ctx).more;
  },
};
