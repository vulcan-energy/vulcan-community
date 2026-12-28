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
// possibly-different-cased key, `fieldRowIn` (ElementCreator.tsx, the go-to
// that scrolls/focuses a field from a validation or evidence link), only falls back to `toCamelCase(fieldKey)`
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
// - derivedWindowMidHeight (the useMemo calculation) and the auto-sync
//   useEffect that writes it into midHeightInput while preserving manual
//   overrides (the open area is never written: a blank one is the table value)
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
import { useEffect, useEffectEvent, useMemo, useRef, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import { useNumericDraftInput } from '../numericDraftInput';
import { roundToTwoDecimals } from '../../geometry/constants';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from '../../lib/overrideProvenance';
import { windowSourceValue } from '../../lib/windowSecurityRisk';
import { backWords, lowerFirst } from '../../lib/bulkValues';
import { calculateDerivedWindowMidHeight } from '../../lib/zoneDerivation';
import { areaRepeatsSize, lineFaceEnvelope } from '../../lib/profileLineFace';
import {
  buildSlopedPolygonRectangleDimensionPatch,
  slopedPolygonNeedsRectangleRebuild,
} from '../../lib/slopedElementDimensions';
import { DefaultNote, DerivedSource, FieldLabelRow, PresetSourceTag, Readout, SourceNote } from '../FieldSource';
import { fabricPresetForTarget, followedElement } from '../../lib/fabricPreset';
import { clearOwnPatch } from '../../lib/modelPresets';
import { fabricPresetSourceFor, presetGlazingLines, type FabricPresetSource } from '../../lib/fieldDefault';
import { useFabricPresetRulesVersion } from '../../hooks/useFabricPresetRulesVersion';
import { isOverridden } from '../../lib/fieldSource';
import { readFiniteNumber } from '../../lib/jsonTypes';
import { StandardInput } from '../StandardInput';
import { ResetFieldButton } from '../ResetFieldButton';
import { FieldHelpWords } from '../ResolvedFieldLabel';
import { resolveFieldPresentation } from '../../lib/fieldPresentation';
import { StandardDropdown } from '../StandardDropdown';
import { partGlazingNote } from '../../lib/partGlazingGroups';
import { CONSERVATORY_OPENING_TYPE_OPTIONS, conservatoryGlazingOpeningType, isConservatoryGlazing, isConservatoryRoofGlazing, withConservatoryGlazingOpeningType } from '../../lib/hemieBundles';
import { GlazingSectionsField } from './GlazingSectionsField';
import { CompactSegmentedControl } from '../WindowDetailControls';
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
import { WindowAirVents } from '../WindowAirVents';
import { opensToOutsideAir } from '../../lib/snapUtils';
import { CloseShadingFields } from './CloseShadingFields';
import { SecurityRiskField, WindowOpeningParts } from './WindowOpeningParts';
import { windowTargetInputs, type CloseShadingKind, type WindowTargetInput } from '../../lib/windowOpenings';
import { useTargetRules } from '../../hooks/useTargetRules';
import {
  buildWindowOpeningFieldPatch,
  classifyWindowOpenings,
  buildOpeningChoicePatch,
  openingChoiceOf,
  openingTableArea,
  openingWidth,
  statedOpeningValues,
  OPENING_CHOICE_KEYS,
  type OpeningChoice,
  syncWindowPartListToMidHeight,
  windowHasSingleOpening,
  windowOpeningPart,
  withWindowOpeningPart,
  type WindowOpeningPart,
  windowOpeningRepairMessages,
  windowOpeningsUseTable,
  WINDOW_OPENING_CHOICES,
  WINDOW_OPENING_PART_KEY,
  WINDOW_OPENING_PART_OPTIONS,
  windowPartsArePhysical,
  type WindowOpeningField,
  type WindowOpeningRow,
  type WindowOpeningSource,
} from '../../lib/windowOpenings';
import { MODEL_RULES_PENDING_TEXT, ModelRulesPending, OPENING_STYLE_KEY, OPENING_ANGLE_KEY, WIDTH_FRACTION_KEY, subscribeWindowRules, windowRulesVersion, type NoTableOpenArea, type OpeningStyle, type TableOpenArea } from '../../lib/windowOpenArea';
import { OpeningStyleRow, WidthShareField, type OpeningPreset } from './WindowOpeningChoiceFields';
import { openAreaSource, openingFieldLabel } from './windowOpeningSource';
import type {
  ElementFormModule,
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
  /** True while the converter's mid height rule is still loading: the field shows `—`, and says why on hover. */
  midHeightPending: boolean;
  /** What the mid height follows ("the drawing"), for its `from …` tag and "Use" chip. */
  midHeightSource: string;
  /** The one opening's choice as the window states it, and as the run takes it (its own, else its preset's). */
  ownChoice: OpeningChoice;
  shownChoice: OpeningChoice;
  /** The window's preset, when it holds opening values or a parts list. */
  openingPreset: OpeningPreset | undefined;
  /** The one opening's width (its share of the window width) and the Approved Document O value for it. */
  openingWidthM: number | undefined;
  openingFreeHeight: number | undefined;
  tableArea: TableOpenArea | NoTableOpenArea | null;
  chooseStyle: (style: OpeningStyle | undefined) => void;
  chooseAngle: (angle: number | undefined) => void;
  commitShare: (share: number | undefined) => void;
  /** A part's mid height from the drawing, for its part that opens and free area height. */
  midHeightOf: (part: WindowOpeningPart, freeHeight: number | undefined) => number;
  /** The preset's parts list the window follows, if any. */
  presetParts: readonly unknown[] | null;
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
}

/**
 * One opening on a8/a9 shows what the window states where the converter reads it (one part's values, else the
 * columns); a blank open area stays blank, with the table value as its placeholder. Otherwise the stored columns.
 */
function displayedOpeningValues(
  element: Extract<Element, { type: 'BuildingElementTransparent' }>,
  windowPartsPhysical: boolean,
): Record<WindowOpeningField, number | ''> {
  const opening: WindowOpeningRow | undefined = windowPartsPhysical ? statedOpeningValues(element as unknown as WindowOpeningSource) : undefined;
  const display = (key: WindowOpeningField): number | '' => (opening ? opening[key] ?? '' : element[key] ?? '');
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
  const syncStoredOpening = useEffectEvent(() => {
    if (!storedOpening) return;
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncFreeAreaHeight(storedOpening.free_area_height);
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncMidHeight(storedOpening.mid_height);
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncMaxOpenArea(storedOpening.max_window_open_area);
  });
  useEffect(() => {
    syncStoredOpening();
  }, [storedOpening?.free_area_height, storedOpening?.mid_height, storedOpening?.max_window_open_area]);

  const midHeightInputSetValueRef = useRef(midHeightInput.syncValue);
  const maxWindowOpenAreaInputSetValueRef = useRef(maxWindowOpenAreaInput.syncValue);
  useEffect(() => {
    midHeightInputSetValueRef.current = midHeightInput.syncValue;
    maxWindowOpenAreaInputSetValueRef.current = maxWindowOpenAreaInput.syncValue;
  }, [maxWindowOpenAreaInput.syncValue, midHeightInput.syncValue]);

  const windowSource = selectedWindow?.type === 'BuildingElementTransparent' ? selectedWindow as unknown as WindowOpeningSource : null;
  // The values the window's preset gives it: shown as "from <preset>", and its free height as the run takes it.
  const storedPreset = useGeometryStore((s) => s.fabricPreset);
  const presetRulesVersion = useFabricPresetRulesVersion();
  const presetSource = useMemo(() => {
    void presetRulesVersion;
    return selectedWindow?.type === 'BuildingElementTransparent' ? fabricPresetSourceFor(selectedWindow, fabricPresetForTarget(storedPreset, targetRules)) : undefined;
  }, [presetRulesVersion, selectedWindow, storedPreset, targetRules]);
  const presetFreeHeight = typeof presetSource?.values.free_area_height === 'number' ? presetSource.values.free_area_height : undefined;
  // The one opening's choice: the window's own keys over its preset's (a blank one follows the preset).
  const ownChoice = openingChoiceOf(windowSource?.extra_json);
  const presetChoiceValues = Object.fromEntries(OPENING_CHOICE_KEYS.flatMap((key) => (presetSource && key in presetSource.values ? [[key, presetSource.values[key]]] : [])));
  const shownChoice = openingChoiceOf({ ...presetChoiceValues, ...readExtraJsonRecord(windowSource?.extra_json) });
  const openingPreset: OpeningPreset | undefined = presetSource && (Object.keys(presetChoiceValues).length || presetSource.values.window_part_list !== undefined)
    ? { ref: presetSource, values: presetSource.values } : undefined;
  const openingPart = windowSource && isExistingElementSelection() && windowHasSingleOpening(windowSource)
    ? (windowOpeningPart(windowSource) === 'whole' ? shownChoice.part : windowOpeningPart(windowSource))
    : null;
  // The mid height rule comes with the converter's WASM: until it arrives the mid height is pending (`—`, why on hover).
  useSyncExternalStore(subscribeWindowRules, windowRulesVersion);
  /**
   * Opening mid-height in Vulcan's ground-relative editor coordinates: the centre of the part that opens. NaN while the
   * converter's rule is still loading: the field shows it as pending.
   */
  const midHeightFor = (part: WindowOpeningPart, free?: number): number => {
    try {
      return placedMidHeight(part, free);
    } catch (error) {
      if (error instanceof ModelRulesPending) return Number.NaN;
      throw error;
    }
  };
  const placedMidHeight = (part: WindowOpeningPart, free?: number): number => {
    const h = Number(ctx.shared.heightInput.value) || 0;
    const baseM =
      typeof ctx.shared.baseHeightInput.value === 'number' &&
      ctx.shared.baseHeightInput.value > 0
        ? ctx.shared.baseHeightInput.value
        : ctx.derivedBaseHeight;
    const freeH = free ?? (typeof freeAreaHeightInput.value === 'number' ? freeAreaHeightInput.value : undefined);
    return calculateDerivedWindowMidHeight(baseM + (selectedWindow ? lineFaceEnvelope(selectedWindow).bottom : 0), h, part, freeH,
      selectedWindow?.type === 'BuildingElementTransparent' ? selectedWindow.pitch : undefined);
  };
  const derivedWindowMidHeight = midHeightFor(openingPart ?? 'whole');
  const midHeightPending = Number.isNaN(derivedWindowMidHeight);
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
    const extra = withWindowOpeningPart({ ...windowSource, extra_json: midPatch.extra_json ?? windowSource.extra_json }, part);
    // Whole over a preset's Top or Bottom is stated, so the preset's part does not show again.
    if (part === 'whole' && presetChoiceValues[WINDOW_OPENING_PART_KEY] !== undefined) extra[WINDOW_OPENING_PART_KEY] = 'whole';
    ctx.commitExistingElementDraft({ ...midPatch, extra_json: extra } as Partial<Element>);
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

  // The one opening's Approved Document O value: its width (its share of the window width) and its free area height,
  // the window's own or its preset's.
  const windowWidth = typeof ctx.shared.widthInput.value === 'number' ? ctx.shared.widthInput.value : undefined;
  const openingFreeHeight = typeof freeAreaHeightInput.value === 'number' ? freeAreaHeightInput.value : presetFreeHeight;
  const openingWidthM = openingWidth(shownChoice, windowWidth);
  const tableArea = openingTableArea(shownChoice, { windowWidth, freeHeight: openingFreeHeight });

  /** Writes one key of the opening's choice: How it opens also clears an open area the old rule wrote (`buildOpeningChoicePatch`). */
  const chooseKey = (key: string) => (value: unknown) => {
    if (!windowSource) return;
    const patch = buildOpeningChoicePatch(windowSource, key, value);
    ctx.commitExistingElementDraft(patch as Partial<Element>);
    if (patch.max_window_open_area === '') maxWindowOpenAreaInput.setValue('');
  };
  const chooseStyle = chooseKey(OPENING_STYLE_KEY);
  const chooseAngle = chooseKey(OPENING_ANGLE_KEY);
  const commitShare = chooseKey(WIDTH_FRACTION_KEY);

  // A parts list the window takes from its preset (the converter's `follow`), while it states none of its own.
  const presetParts = useMemo(() => {
    void presetRulesVersion;
    if (!presetSource || selectedWindow?.type !== 'BuildingElementTransparent') return null;
    const followed = readExtraJsonRecord(followedElement(selectedWindow, fabricPresetForTarget(storedPreset, targetRules)).extra_json).window_part_list;
    return Array.isArray(followed) && followed !== readExtraJsonRecord(selectedWindow.extra_json).window_part_list ? followed : null;
  }, [presetRulesVersion, presetSource, selectedWindow, storedPreset, targetRules]);

  const prevDerivedWindowMidHeightRef = useRef<number | null>(null);

  // Keep derived window fields in sync while preserving manual overrides:
  // auto-update only when the current value still matches the previous
  // derived value (or is empty), so user-entered custom values are not
  // clobbered.
  const syncDerivedMidHeight = useEffectEvent(() => {
    if (ctx.elementType !== 'BuildingElementTransparent') {
      prevDerivedWindowMidHeightRef.current = derivedWindowMidHeight;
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
    prevDerivedWindowMidHeightRef.current = Number.isNaN(nextMid) ? null : nextMid;
  });
  // Runs when the derived mid height or the field changes, not on every store edit.
  useEffect(() => {
    syncDerivedMidHeight();
  }, [
    ctx.elementType,
    derivedWindowMidHeight,
    midHeightInput.value,
    midHeightInput.isEditing,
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
    midHeightPending,
    midHeightSource,
    midHeightOf: midHeightFor,
    presetParts,
    ownChoice,
    shownChoice,
    openingPreset,
    openingWidthM,
    openingFreeHeight,
    tableArea,
    chooseStyle,
    chooseAngle,
    commitShare,
    presetSource,
    openingPart,
    chooseOpeningPart,
    fixed,
    chooseOpening,
    prevDerivedWindowMidHeightRef,
  };
}



/** The window's form (UI conventions §3): a box asks, a line shows a value that its preset, the drawing or a table gives. */
function windowView(state: BuildingElementTransparentFormState, ctx: ElementFormRenderCtx): ReactNode {
    const {
      elementType,
      selection,
      getElementById,
      commitExistingElementDraft,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRef,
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
    // A blank frame area fraction, as the converter gives it: HEM:FHS's default, or HEM:EPC's from the frame material.
    const frameDefault = selectedElement ? windowSourceValue(derivedDefaults, selectedElement, 'frame_area_fraction') : undefined;
    const frameAreaFractionDefault = frameDefault?.value;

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
    const openingsInTable = state.windowPartsPhysical && !!windowSource && (windowOpeningsUseTable(windowSource) || (state.presetParts?.length ?? 0) >= 2);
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
    const conservatoryRoofGlazing = isConservatoryRoofGlazing(selectedElement, ctx.elementsById);
    // A bay's or conservatory's glazing whose opening type, security risk and close shading are one for its group.
    const groupNote = selectedElement && state.windowInputs.includes('opening_type') ? partGlazingNote(selectedElement, Object.values(ctx.elementsById)) : null;
    const baseHeightInput = (
      <StandardInput
        id={fieldId('base_height')}
        {...numericInputProps(state.sillInput)}
        unit={fieldUnit('base_height')}
        variant="ghost"
        size="md"
        className={lineWindow ? 'flex-1' : undefined}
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
          {renderFieldLabel({ group: fieldId('pitch_axis') }, 'Pitch axis:')}
          <div className="element-input">
            <CompactSegmentedControl
              value={orientationPitchAxis ? 'orientation' : 'bottom-edge'}
              options={[
                { value: 'bottom-edge', label: 'Bottom edge' },
                { value: 'orientation', label: 'Orientation' },
              ]}
              onChange={(axis) => state.setSlopePitchAxis(selectedElement.id, axis)}
              labelledBy={fieldId('pitch_axis')}
            />
          </div>
        </>
      ) : null}
      {renderFieldLabel(fieldId('orientation360'), 'Orientation (degrees):', elementType, 'orientation360', undefined, { put: ({ orientation360 }) => {
        state.setOrientation360(orientation360);
        state.applyOrientationToGeometry(orientation360);
      } })}
      <div className="element-input" ref={registerBaseFieldRef('orientation360')}>
        <StandardInput
          id={fieldId('orientation360')}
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
          variant="ghost"
          size="md"
        />
      </div>
      </>
    );
    // The frame area fraction: its preset's, or the default while blank, tagged in its label row.
    const clearFrame = () => { state.freeAreaFractionInput.setValue(''); commitExistingElementDraft({ frame_area_fraction: undefined } as Partial<Element>); };
    const frameTag = presetFrame !== undefined ? (
      <PresetSourceTag preset={state.presetSource!} value={presetFrame} own={state.freeAreaFractionInput.value} fieldLabel="Frame area fraction"
        onUse={clearFrame} />
    ) : frameAreaFractionDefault !== undefined && state.freeAreaFractionInput.value === '' ? <SourceNote>{frameDefault?.from ? `from ${frameDefault.from}` : 'default'}</SourceNote> : undefined;
    // With a preset or a default the run has a value, so it is a line; a new build with neither asks for it. An existing
    // home's follows the frame material.
    const frameHasSource = state.constructionBands || presetFrame !== undefined || frameAreaFractionDefault !== undefined;
    // A new build's preset that gives the U- and g-value is named once, above them. The preset alone decides the group:
    // the values decide only the heading's words, so a value that is typed or cleared never moves its field.
    const glazingPreset = !state.constructionBands && presetGlazingLines(state.presetSource).length === 2 ? state.presetSource : undefined;
    // As each value's tag (`PresetSourceTag`): one that is blank or equal to the preset's is from the preset.
    const ownGlazing = readExtraJsonRecord(selectedElement?.extra_json);
    const glazingFollows = !!glazingPreset && ([[glazingPreset.values.u_value, readFiniteNumber(ownGlazing.u_value)], [glazingPreset.values.g_value, readFiniteNumber(ownGlazing.g_value)],
      [presetFrame, state.freeAreaFractionInput.value]] as const).some(([value, own]) => typeof value === 'number' && (typeof own !== 'number' || !isOverridden(value, own, 1e-9)));
    const glazingGroupId = fieldId('glazing_preset');
    const useFrame = frameDefault && backWords([{ value: String(frameDefault.value), from: frameDefault.from }], 1, 'window');
    const frameField = frameHasSource ? (
      <div ref={registerBaseFieldRef('frame_area_fraction')}>
        <StandardInput
          id={fieldId('frame_area_fraction')}
          line
          variant="ghost"
          size="md"
          label={<FieldHelpWords presentation={resolveFieldPresentation({ mode: 'core', propertyKey: 'frame_area_fraction', elementType, label: 'Frame area fraction' })} words="Frame area fraction" />}
          labelExtra={state.freeAreaFractionInput.value === '' ? (glazingPreset && presetFrame !== undefined ? undefined : frameTag)
            : presetFrame !== undefined ? frameTag : useFrame && <ResetFieldButton align="note" label={useFrame} hint={useFrame} ariaLabel={`Frame area fraction: ${lowerFirst(useFrame)}`} onClick={clearFrame} />}
          {...numericInputProps(state.freeAreaFractionInput)}
          placeholder={String(presetFrame ?? frameAreaFractionDefault ?? 'Not stated')}
        />
      </div>
    ) : (
      <>
        {renderFieldLabel(fieldId('frame_area_fraction'), 'Frame area fraction', elementType, 'frame_area_fraction')}
        <div className="element-input" ref={registerBaseFieldRef('frame_area_fraction')}>
          <StandardInput
            id={fieldId('frame_area_fraction')}
            {...numericInputProps(state.freeAreaFractionInput)}
            unit={fieldUnit('frame_area_fraction')}
            variant="ghost"
            size="md"
          />
        </div>
      </>
    );
    const sizeFields = (
      <>
        {ctx.windowHost}
        {ownFacing}
        {selectedShape !== 'polygon' && (
          renderLinearDimensionsFields(registerBaseFieldRef, {
            includeWallShape: true,
            sill: lineWindow ? {
              label: renderFieldLabel(fieldId('base_height'), 'Sill (m):', elementType, 'base_height', undefined, { inRow: true }),
              field: baseHeightInput,
              put: (value) => state.sillInput.commitRawValue(String(value)),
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
          {renderFieldLabelWithComparisonIndicator(fieldId('area'), 'Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
          <div className="element-input" ref={registerBaseFieldRef('area')}>
            <Readout
              value={formatToTwoDecimals(selectedShape === 'polygon' ? derivedPolygonArea : liveRectArea)}
              unit={fieldUnit('area')}
              id={fieldId('area')}
            />
          </div>
        </>}
      </>
    );
    // An a7 window that states its own part list gives each part's mid height there, which replaces the window's.
    const statesLegacyParts = state.windowPartsLegacy && Array.isArray(readExtraJsonRecord(selectedElement?.extra_json).window_part_list)
      && (readExtraJsonRecord(selectedElement?.extra_json).window_part_list as unknown[]).length > 0;
    const showMid = opensHere && !state.fixed && !hidden('mid_height')
      // A mid height with a message stays, so the message has its field.
      && !(statesLegacyParts && !['midHeight', 'mid_height'].some((key) => !!ctx.getFieldValidationState(key, state.midHeightInput.value)));
    const showOpen = opensHere && !state.fixed && !hidden('max_window_open_area');
    const showWidth = showOpen && state.windowInputs.includes('opening');
    // The open area: the Approved Document O value as its placeholder and tag, or the typed one with `↺ Use Table D3`.
    const openArea = openAreaSource({
      table: state.tableArea,
      typed: state.maxWindowOpenAreaInput.value,
      choice: state.shownChoice,
      widthM: state.openingWidthM,
      heightM: state.openingFreeHeight,
      onUseTable: () => {
        state.maxWindowOpenAreaInput.setValue('');
        state.commitOpeningField('max_window_open_area')('');
      },
    });
    const useDrawnMid = (value: number) => {
      state.midHeightInput.setValue(value);
      state.commitOpeningField('mid_height')(value);
    };
    // What the opening's fields give: the drawing its mid height, the table its open area. A table with no value asks for one.
    const openingResults = (
      <>
        {showMid && (
          <div ref={registerBaseFieldRef('midHeight')}>
            <StandardInput
              id={fieldId('mid_height')}
              line
              variant="ghost"
              size="md"
              label={openingFieldLabel('mid_height')}
              labelExtra={<DerivedSource derived={state.derivedWindowMidHeight > 0 ? state.derivedWindowMidHeight : null} current={state.midHeightInput.value}
                info={<SourceNote>from {state.midHeightSource}</SourceNote>} useLabel={`Use ${state.midHeightSource}`} unit="m" fieldLabel="Mid height" onUse={useDrawnMid} />}
              {...numericInputProps(state.midHeightInput)}
              unit={fieldUnit('mid_height')}
              className={state.derivedWindowMidHeight > 0 && !isOverridden(state.derivedWindowMidHeight, state.midHeightInput.value) ? 'field-value--source' : ''}
              placeholder={state.midHeightPending ? '—' : state.derivedWindowMidHeight > 0 ? String(state.derivedWindowMidHeight) : undefined}
              hint={state.midHeightPending ? MODEL_RULES_PENDING_TEXT : undefined}
            />
          </div>
        )}
        {showOpen && (
          <div ref={registerBaseFieldRef('maxWindowOpenArea')}>
            <StandardInput
              id={fieldId('max_window_open_area')}
              line={!openArea.asks}
              variant="ghost"
              size="md"
              label={openingFieldLabel('max_window_open_area')}
              labelExtra={openArea.tag}
              {...numericInputProps(state.maxWindowOpenAreaInput)}
              unit={fieldUnit('max_window_open_area')}
              placeholder={openArea.placeholder}
            />
          </div>
        )}
      </>
    );
    const presetShare = state.openingPreset?.values[WIDTH_FRACTION_KEY];
    // Two boxes share a row, as on a window with several parts; a value the preset gives is a line, which takes its own.
    const opensInRow = showWidth && presetFree === undefined && typeof presetShare !== 'number';
    const openingFieldRows = (
      <>
        {opensHere && <>
        {state.openingPart || state.fixed ? <>
          {renderFieldLabel({ group: fieldId(WINDOW_OPENING_PART_KEY) }, 'Part that opens', elementType, WINDOW_OPENING_PART_KEY)}
          <div className="element-input" ref={registerBaseFieldRef('openingPart')}>
            <CompactSegmentedControl<WindowOpeningPart | 'fixed'>
              value={state.fixed ? 'fixed' : state.openingPart!}
              options={state.windowPartsPhysical ? WINDOW_OPENING_CHOICES : WINDOW_OPENING_PART_OPTIONS}
              onChange={state.chooseOpening}
              labelledBy={fieldId(WINDOW_OPENING_PART_KEY)}
            />
          </div>
        </> : null}
        {!state.fixed && <>
        <div data-message-row style={{ display: 'grid', gridTemplateColumns: opensInRow ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)', gap: 8 }}>
          <div className="element-input" ref={registerBaseFieldRef('freeAreaHeight')}>
            <StandardInput
              id={fieldId('free_area_height')}
              line={presetFree !== undefined}
              variant="ghost"
              size="md"
              label={openingFieldLabel('free_area_height')}
              labelExtra={presetFree === undefined ? undefined : (
                <PresetSourceTag preset={state.presetSource!} value={presetFree} own={state.freeAreaHeightInput.value} unit="m" fieldLabel="Free area height"
                  onUse={() => {
                    // The open area worked out from its own free height goes with it (`clearOwnPatch`).
                    if (!selectedElement) return;
                    const patch = clearOwnPatch(selectedElement, 'window', ['free_area_height']);
                    state.freeAreaHeightInput.setValue('');
                    if ('max_window_open_area' in patch) state.maxWindowOpenAreaInput.setValue('');
                    commitExistingElementDraft(patch);
                  }} />
              )}
              {...numericInputProps(state.freeAreaHeightInput)}
              placeholder={presetFree === undefined ? undefined : String(presetFree)}
              unit={fieldUnit('free_area_height')}
            />
          </div>
          {showWidth && (
            <WidthShareField own={state.ownChoice.share} preset={state.openingPreset} parts={1}
              windowWidth={typeof state.widthInput.value === 'number' ? state.widthInput.value : undefined}
              idSuffix="window" fieldKey={(key) => key} onCommit={state.commitShare} />
          )}
        </div>
        {state.windowInputs.includes('opening') && (
          <OpeningStyleRow own={state.ownChoice} shown={state.shownChoice} preset={state.openingPreset} idSuffix="window"
            fieldKey={(key) => key} onStyle={state.chooseStyle} onAngle={state.chooseAngle} />
        )}
        {openingResults}
        </>}
        </>}
        {openingNote ? <div className="field-source-note">{openingNote}</div> : null}
        {windowSource && state.windowPartsPhysical && !hidden('window_part_list') && (
          <WindowOpeningParts source={windowSource} commit={(patch) => commitExistingElementDraft(patch as Partial<Element>)}
            renderPartFields={renderOpeningPartFields} openingKeys={openingPartKeys}
            windowWidth={typeof state.widthInput.value === 'number' ? state.widthInput.value : undefined}
            midHeightOf={state.midHeightOf} preset={state.openingPreset} presetParts={state.presetParts} />
        )}
        {selectedElement?.type === 'BuildingElementTransparent' && (state.windowInputs.includes('opening_type') || isConservatoryGlazing(selectedElement, ctx.elementsById)) ? (
          <>
            {groupNote ? <div className="field-source-note">{groupNote}</div> : null}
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
                    ...CONSERVATORY_OPENING_TYPE_OPTIONS.map((option) => (option.value === 'closed' ? { ...option, value: '' } : option)),
                  ]}
                  aria-label="Opening type"
                  variant="ghost"
                  size="md"
                />
              </div>
              </>;
            })() : (
              <div className="element-input" style={{ display: 'block' }}>
                <GlazingSectionsField windows={[selectedElement]} onSave={(extraJsonOf) => commitExistingElementDraft({ extra_json: extraJsonOf(selectedElement) })} />
              </div>
            )}
          </>
        ) : null}
        {selectedElement?.type === 'BuildingElementTransparent' && !conservatoryRoofGlazing && (
          <SecurityRiskField
            element={selectedElement}
            fieldRef={registerBaseFieldRef('security_risk')}
            source={windowSourceValue(derivedDefaults, selectedElement, 'security_risk')}
            onReset={() => commitExistingElementDraft({ [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag]: false })}
            tagged={state.constructionBands}
            commit={(securityRisk) => commitExistingElementDraft({
              extra_json: { ...readExtraJsonRecord(selectedElement.extra_json), security_risk: securityRisk },
              [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag]: WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.positiveSense,
            })}
          />
        )}
      </>
    );
    const baseHeightField = (
      <>
        {!(lineWindow && selectedShape !== 'polygon') && <>
          {renderFieldLabel(fieldId('base_height'), `${resolveFieldLabelContent('base_height')} (m):`, elementType, 'base_height')}
          <div className="element-input" ref={registerBaseFieldRef('base_height')}>
            {baseHeightInput}
          </div>
        </>}
      </>
    );
    const sunFields = (
      <>
        {selectedElement?.name && !conservatoryRoofGlazing && state.windowInputs.some((input) => input !== 'opening_type' && input !== 'opening') && (
          <CloseShadingFields windowName={selectedElement.name} kinds={state.windowInputs.filter((input): input is CloseShadingKind => input !== 'opening_type' && input !== 'opening')} elementsById={ctx.elementsById} updateElement={ctx.updateElement} />
        )}
      </>
    );
    const ventFields = (
      <>
        {/* A trickle vent is a vent drawn in the window, with its area: the row adds one there and opens its form. */}
        {selectedElement?.type === 'BuildingElementTransparent' && selectedElement.name && opensToOutsideAir(selectedElement, Object.values(ctx.elementsById)) && (
          <WindowAirVents window={selectedElement} />
        )}
      </>
    );
    // An existing home's window reads in the order of the visit (UI conventions §3): its size, how it opens, what the
    // assessor sees and the values those give, then the sun. A new build's reads as its window schedule: size, glass, opening.
    const glazing = glazingPreset ? (
      <div role="group" aria-labelledby={glazingGroupId}>
        <div className="field-lines-heading" id={glazingGroupId}><DefaultNote heading={glazingFollows ? 'From' : 'In place of'} preset={glazingPreset} /></div>
        <div>{ctx.thermalValues}</div>
        {presetFrame !== undefined ? frameField : null}
      </div>
    ) : ctx.thermalValues;
    const size = <div className="field-group">{sizeFields}{baseHeightField}</div>;
    const opening = <div className="field-group">{openingFieldRows}{ventFields}</div>;
    const glass = <div className="field-group">{glazing}{glazingPreset && presetFrame !== undefined ? null : frameField}</div>;
    return (
      <div className="element-form-grid" style={{ gap: 12, marginBottom: 0 }}>
        {size}
        {state.constructionBands ? <>{opening}{glass}</> : <>{glass}{opening}</>}
        <div className="field-group">{sunFields}</div>
        {/* Overheating last: the window's own inputs above it are not overheating inputs. */}
        <div className="field-group">{openingFields}</div>
      </div>
    );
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
  },

  reset(state) {
    state.freeAreaFractionInput.setValue('');
    state.freeAreaHeightInput.setValue('');
    state.midHeightInput.setValue('');
    state.maxWindowOpenAreaInput.setValue('');
  },

  renderPanel(state, ctx) {
    return windowView(state, ctx);
  },
};
