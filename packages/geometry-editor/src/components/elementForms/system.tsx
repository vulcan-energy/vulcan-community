// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// System form family (HeatSourceWet/HotWaterSource/SpaceCoolSystem/
// SpaceHeatSystem), moved verbatim from ElementCreator's five inline
// structures (slice-5 brief: System + WetEmitter). System is the larger of
// the two families in this slice and the first whose store-sync effect and
// surrounding memo graph move into its own useFormState per slice-5 brief
// decision (f).2 ("GO" — a new-but-approved contract shape: a module's
// useFormState may declare its own useEffect/useMemo beyond a flat
// useState list, same as every other module already does for derived
// values, just applied here to the store-sync effect too).
//
// CONTRACT ADDITIONS (this stage): ElementFormStateCtx.elementType and
// ElementFormStateCtx.getZoneNameForElementZoneId — see
// elementForms/types.ts's doc comments on those fields. elementType is
// needed because several moved pieces (systemPresetDirectory's useKeyedState
// key, selectedSystemElement(+Full), systemSwitchNeedsWarning/
// requestSystemUiMode's isSystemElementType gate) must know whether System is
// currently the *displayed* family, which is orchestrator UI state
// (ElementTypePicker can retype an existing element without a selection
// change) and not otherwise derivable from ctx.selection.
//
// MEMO-PARTITION (the hard part of this stage — read before editing the
// heat-source/emitters block): the brief's per-family inventory lists
// heatSourceWetReferenceOptions and six selectedSpaceHeatSystem* memos as
// System's exclusive state. Tracing every consumer (grep-verified) found:
//   - selectedSpaceHeatSystemHeatSourceName, ...Type, ...IsWetDistribution,
//     ...UsesHeatSourceWet, ...HeatSourceElement, ...LinkedEmitterElements,
//     ...AvailableEmitterElements, heatSourceWetReferenceOptions (+derived
//     singleHeatSource), and handleSpaceHeatSystemHeatSourceChange
//     are ALL consumed only by (a) the orchestrator-retained cross-creation/
//     jump handlers (handleEditSelectedSpaceHeatSystemHeatSource,
//     handleSpaceHeatSystemEmitterToggle, handleCreateRadiatorForSelectedSpaceHeatSystem
//     — decision (f).1's CONSERVATIVE six) and (b) the single JSX fragment
//     that renders the heat-source dropdown + its "Edit" jump-link + the
//     linked-emitters manager. Decision (f).1's own text already maps THREE
//     handlers (not two) onto ctx.renderSpaceHeatSystemEmitterManager, so
//     stage 3 widens that callback's JSX boundary (it only covered the
//     emitter dropdown in stage 1, because System's panel was still inline
//     then) to cover the whole fragment — see ElementCreator.tsx's comment
//     above renderSpaceHeatSystemEmitterManager for the full writeup. Net
//     result: ALL of the above stay 100% orchestrator-owned; NONE of them
//     appear in this module. Only two pieces from that cluster survive here:
//   - selectedSystemElement / selectedSystemElementFull: genuinely forked.
//     selectedSystemElement moves cleanly (only consumers were
//     systemSourceFromStore and the store-sync effect, both moving).
//     selectedSystemElementFull is ALSO needed by this module's own
//     renderPanel (the PCDB-source branch's `element` prop) while its OTHER
//     consumers (the orchestrator-retained cluster above) need the
//     orchestrator's own copy — so it is duplicated-by-derivation here
//     (cheap, pure, from ctx.elementType/selection/selectedElementV/
//     getElementById) rather than threaded through a new ctx field, per the
//     brief's stated preference.
//   - singleHeatSource: applySystemPresetChange (moving) needs
//     it, and takes it from `onlyHeatSource(ctx.elementsById)`, the one
//     owner the orchestrator uses too.
// CREATE_SPACE_HEAT_SYSTEM_OPTION / DEFAULT_WET_DISTRIBUTION_PRESET_ID: per
// the same tracing, every remaining consumer of both constants is
// orchestrator-retained code (the WetEmitter bridge handlers and, after the
// widening above, selectedSpaceHeatSystemIsWetDistribution). Neither constant
// is referenced anywhere in this module, so — unlike the brief's assumption
// that one file would need to import them from the other — both simply stay
// defined in ElementCreator.tsx untouched, with zero import in either
// direction.
//
// DeleteConfirmModal (the pendingSystemAction confirm dialog): stays
// orchestrator-side (option (b) from the brief's item 8), NOT moved into this
// module's renderPanel. This module exposes pendingSystemAction/
// setPendingSystemAction/confirmSystemSourceSwitch on its returned state for
// the orchestrator's tail-rendered modal to read. That placement decision is
// unchanged by the simplify-commit fix below: renderPanel only mounts while
// `elementType === 'System' && (selection.type === 'element' || 'global')`,
// so moving the modal inside would still make it vanish (not close, just
// unmount mid-confirm with no onClose/onConfirm run) the instant selection
// changes away — the orchestrator-tail placement (mounted unconditionally in
// `body`, outside any selection/elementType gate) does not do that.
// formatSystemPresetName and PendingSystemAction are exported here (per the
// brief's move list) and imported back into ElementCreator.tsx for the
// modal's title/message text — the same "import a helper back from its
// module" pattern already used for e.g. getLightingFieldValue.
//
// INTENTIONAL BEHAVIOUR FIX (slice-5 brief decision (g), landed in the
// simplify commit): legacy resetFormFields never cleared pendingSystemAction,
// so a pending confirm could survive a selection change to ANY other
// element/zone/dormer. reset() below now calls setPendingSystemAction(null)
// — see its own comment for the mechanics. That closes the modal itself on
// selection change too (isOpen={!!systemFormState.pendingSystemAction} in
// ElementCreator.tsx reads this module's state live), which is a genuine
// behaviour change from the pre-fix leak, not a further argument for
// relocating the modal above.
//
// systemPresetOptions/preset-loading effect: uses ctx.workspaceResourcePort
// (stage-1 ctx addition) exactly as the brief anticipated. useKeyedState
// import source matches the already-extracted windowShading.tsx precedent:
// '../../hooks/useKeyedState'.
//
// traceSystemFlow: also forked. It moves into this module's useFormState
// (decision (f).2) for commitSystemSelectionUpdate/the store-sync effect/
// handlePcdbSystemApply, all of which move. But it is ALSO called by
// ElementCreator's handleAdvancedFieldsChange, which stays orchestrator per
// the brief's CRITICAL EXCLUSIONS. traceSystemFlow is dev-only console.debug
// instrumentation gated behind `window.__TRACE_SYSTEM_PCDB === true` (no test
// coverage anywhere in the repo — grep-verified), so ElementCreator.tsx keeps
// its own small copy for handleAdvancedFieldsChange's call sites, with the
// `localUiMode`/`localSubcategory`/`localSystemPreset` debug fields dropped
// (those now live exclusively in this module's state and are not reachable
// from the orchestrator) — the only non-verbatim deviation in this stage,
// and it affects nothing but an opt-in developer console payload.

import { useUnsupportedChoices } from '../../lib/useUnsupportedChoices';
import { showNotice } from '../../lib/undoToast';
import { unsupportedReason, withUnsupportedOptions } from '../../lib/unsupportedChoices';
import { valueLabel } from '../../lib/fieldPresentation';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Element } from '../../geometry/types';
import { listCategoryJsonOptions, type WorkspaceSnippetOption } from '../../geometry/parameterLibraryCatalog';
import { useKeyedState } from '../../hooks/useKeyedState';
import { systemPlantTypes, withSystemPlantType } from '../../lib/systemSchemaFlatten';
import { readRecord, shownErrorText } from '../../lib/jsonTypes';
import { PLANT_TYPE_FIELD } from '../../lib/issueTarget';
import { storageTank } from '../../lib/inputMethods';
import { CompactSegmentedControl } from '../WindowDetailControls';
import { StandardDropdown } from '../StandardDropdown';
import { SourceNote } from '../FieldSource';
import {
  buildSpaceHeatSystemSampleBaselineExtraJson,
  getSystemElementSourceFromState,
  readSelectedSystemElement,
  hotWaterPresetExtraJson,
  onlyHeatSource,
  SYSTEM_SOURCE_META_KEY,
  SYSTEM_SUBCATEGORY_LABELS,
  SYSTEM_SUBCATEGORY_TO_DIR,
  systemExtraJsonHasPcdb,
  systemExtraJsonHasSamplePlant,
  systemExtraJsonIsMeaningfulSampleSide,
  type SystemElementSource,
  uiModeForSystemSource,
  withoutPresetPrimaryPipework,
} from '../systemEditorUtils';
import type { ElementFormModule, ElementFormSelection, ElementFormStateCtx } from './types';
import { takesUnconditionedZones, ZONE_UNCONDITIONED } from '../../lib/unconditionedZones';
import { targetSchemaMode } from '../../../../geometry-editor-host/src/schemaPort';
import { UnconditionedZoneFields } from '../UnconditionedZoneFields';
import { HEATED_FLOOR_AREA, HeatedFloorArea } from '../HeatedFloorAreaField';

/** This module's exclusive share of ElementCreator's `PendingSystemAction`
 * local type — moved verbatim, exported for the orchestrator's DeleteConfirmModal
 * (see module header's "DeleteConfirmModal" note). */
type PendingSystemAction =
  | { kind: 'source'; target: 'presets' | 'pcdb' }
  | { kind: 'subcategory'; value: string }
  | { kind: 'type'; value: string; question: string }
  | { kind: 'preset'; value: string };


function formatSystemPresetName(preset: string): string {
  return preset.replace(/_/g, ' ');
}

/** A preset's name as the preset list shows it. */
export const systemPresetLabel = (options: readonly { id: string; label: string }[], preset: string): string =>
  options.find((option) => option.id === preset)?.label ?? formatSystemPresetName(preset);

export interface SystemFormState {
  systemSubcategory: string;
  setSystemSubcategory: (value: string) => void;
  systemPreset: string;
  setSystemPreset: (value: string) => void;
  systemUiMode: 'presets' | 'pcdb';
  /** Not read by renderPanel (systemUiMode above is the read side); exposed
   * only because ElementFormModule.reset(state) needs to restore it to
   * 'presets', matching the legacy resetFormFields' five System lines. */
  setSystemUiMode: (value: 'presets' | 'pcdb') => void;
  /** Internal to this module's own hydrate/store-sync effect — exposed only
   * because ElementFormModule.reset(state) can't otherwise reach it. */
  prevSystemSelectionIdRef: MutableRefObject<string | null>;
  /** Exposed for the orchestrator's tail-rendered DeleteConfirmModal — see
   * module header's "DeleteConfirmModal" note. */
  pendingSystemAction: PendingSystemAction | null;
  setPendingSystemAction: (value: PendingSystemAction | null) => void;
  confirmSystemSourceSwitch: () => void;
  systemPresetOptions: WorkspaceSnippetOption[];
  systemPresetDropdownOptions: Array<{ value: string; label: string; disabled?: boolean }>;
  systemSourceFromStore: SystemElementSource;
  /** Duplicated-by-derivation from ctx.elementsById — see module header. */
  selectedSystemElementFull: Extract<Element, { type: 'System' }> | null;
  selectedElementV: number;
  handleSystemSubcategoryChange: (value: string) => void;
  handleSystemPresetChange: (value: string) => void;
  requestSystemUiMode: (target: 'presets' | 'pcdb') => void;
  handlePcdbSystemApply: (payload: { subcategory: string; extraJson: Record<string, unknown> }) => void;
  /** The plant types the target schema gives this category, with the plant's current type. */
  systemTypeOptions: Array<{ value: string; label: string; disabled?: boolean; title?: string }>;
  systemPlantType: string;
  handleSystemTypeChange: (type: string) => void;
  /** The type is offered only for a row holding no plant or one. */
  systemPlantCount: number;
  /** The categories the target schema takes (a warm-air heater only where it has one). */
  systemCategoryOptions: Array<{ value: string; label: string; disabled?: boolean; title?: string }>;
  /** The target's root schema: the categories it takes. */
  rootSchema: unknown;
}

const isExistingElementSelection = (
  target: ElementFormSelection | null,
): target is ElementFormSelection & { type: 'element' | 'global' } =>
  !!target && (target.type === 'element' || target.type === 'global');

function useFormState(ctx: ElementFormStateCtx): SystemFormState {
  const { selection, getElementById, updateElement, getZoneNameForElementZoneId } = ctx;
  const isSystemElementType = ctx.elementType === 'System';

  const [systemSubcategory, setSystemSubcategory] = useState<string>('');
  const [systemPreset, setSystemPreset] = useState<string>('');
  const systemPresetDirectory = isSystemElementType
    ? SYSTEM_SUBCATEGORY_TO_DIR[systemSubcategory]
    : undefined;
  const emptySystemPresetOptions = useMemo<WorkspaceSnippetOption[]>(() => [], []);
  const [systemPresetOptions, setSystemPresetOptions] = useKeyedState(
    systemPresetDirectory ?? 'unsupported',
    emptySystemPresetOptions,
  );
  const [systemUiMode, setSystemUiMode] = useState<'presets' | 'pcdb'>('presets');
  const prevSystemSelectionIdRef = useRef<string | null>(null);
  const [pendingSystemAction, setPendingSystemAction] = useState<PendingSystemAction | null>(null);

  const traceSystemFlow = useCallback(
    (event: string, payload?: Record<string, unknown>) => {
      if (typeof window === 'undefined') return;
      if (((window as unknown) as Record<string, unknown>).__TRACE_SYSTEM_PCDB !== true) return;
      const currentSelection = selection;
      const selected = readSelectedSystemElement(
        currentSelection,
        (id) => getElementById(id) as {
          type?: unknown;
          extra_json?: unknown;
          system_preset?: unknown;
          subcategory?: unknown;
        } | undefined,
      );
      const selectedExtra =
        selected &&
        selected.extra_json &&
        typeof selected.extra_json === 'object' &&
        !Array.isArray(selected.extra_json)
          ? (selected.extra_json as Record<string, unknown>)
          : null;
      const hasStorePcdb =
        !!selectedExtra &&
        !!selectedExtra._pcdb &&
        typeof selectedExtra._pcdb === 'object' &&
        !Array.isArray(selectedExtra._pcdb);
      console.debug('[SystemTrace]', event, {
        at: new Date().toISOString(),
        selectionId: currentSelection?.id ?? null,
        selectionType: currentSelection?.type ?? null,
        selectionPlaceholder: !!currentSelection?.isPlaceholder,
        localUiMode: systemUiMode,
        localSubcategory: systemSubcategory,
        localSystemPreset: systemPreset || null,
        storeSystemPreset: selected ? (selected.system_preset ?? null) : null,
        storeHasPcdb: hasStorePcdb,
        ...payload,
      });
    },
    [selection, getElementById, systemUiMode, systemSubcategory, systemPreset],
  );

  const selectedSystemElement = useMemo(() => {
    void ctx.selectedElementV;
    if (!isSystemElementType) return null;
    return readSelectedSystemElement(
      selection,
      (id) => getElementById(id) as {
        type?: unknown;
        extra_json?: unknown;
        system_preset?: unknown;
        subcategory?: unknown;
      } | undefined,
    );
  }, [isSystemElementType, selection, ctx.selectedElementV, getElementById]);

  const selectedSystemElementFull = useMemo(() => {
    void ctx.selectedElementV;
    if (!isSystemElementType) return null;
    if (!selection?.id) return null;
    if (selection.type !== 'element' && selection.type !== 'global') return null;
    const element = getElementById(selection.id);
    return element?.type === 'System' ? element : null;
  }, [isSystemElementType, selection?.id, selection?.type, ctx.selectedElementV, getElementById]);

  // The model's only heat source, the one candidate a preset's link takes (`onlyHeatSource`, its one owner).
  const singleHeatSource = useMemo(() => onlyHeatSource(ctx.elementsById), [ctx.elementsById]);

  const systemSourceFromStore = useMemo<SystemElementSource>(() => {
    if (!selectedSystemElement) return 'presets';
    return getSystemElementSourceFromState(selectedSystemElement.system_preset, selectedSystemElement.extra_json);
  }, [selectedSystemElement]);
  const systemUiModeFromStore = useMemo(
    () => uiModeForSystemSource(systemSourceFromStore),
    [systemSourceFromStore],
  );

  const commitSystemSelectionUpdate = useCallback(
    (params: {
      source: SystemElementSource;
      subcategory: string;
      systemPreset?: string;
      extraJson?: Record<string, unknown> | null;
      reason: string;
    }) => {
      if (!isExistingElementSelection(selection)) return true;
      const id = selection.id;
      const nextSystemPreset = params.systemPreset && params.systemPreset.trim() ? params.systemPreset : undefined;
      const incomingExtra =
        params.extraJson && typeof params.extraJson === 'object' && !Array.isArray(params.extraJson)
          ? ({ ...params.extraJson } as Record<string, unknown>)
          : undefined;
      let nextExtraJson: Record<string, unknown> | undefined = incomingExtra;
      if (params.source === 'pcdb') {
        if (!nextExtraJson) nextExtraJson = {};
        nextExtraJson[SYSTEM_SOURCE_META_KEY] = 'pcdb';
      } else if (params.source === 'presets') {
        if (!nextExtraJson) nextExtraJson = {};
        nextExtraJson[SYSTEM_SOURCE_META_KEY] = 'presets';
      } else if (nextExtraJson) {
        nextExtraJson[SYSTEM_SOURCE_META_KEY] = 'custom';
      }
      traceSystemFlow('system-commit', {
        reason: params.reason,
        source: params.source,
        subcategory: params.subcategory,
        systemPreset: nextSystemPreset ?? null,
        hasPcdb:
          !!nextExtraJson?._pcdb &&
          typeof nextExtraJson._pcdb === 'object' &&
          !Array.isArray(nextExtraJson._pcdb),
        keys: nextExtraJson ? Object.keys(nextExtraJson) : [],
      });
      try {
        updateElement(id, {
          subcategory: params.subcategory || undefined,
          system_preset: nextSystemPreset,
          extra_json: nextExtraJson,
        } as Partial<Element>);
      } catch (error) {
        // The one place a refused system write is caught: every caller stops on false, and the form shows only what
        // the store took.
        showNotice(shownErrorText(error, 'Vulcan could not change this system. Report it to Vulcan support with this model.'), { error: true });
        return false;
      }
      setSystemSubcategory(params.subcategory);
      setSystemPreset(nextSystemPreset ?? '');
      setSystemUiMode(uiModeForSystemSource(params.source));
      return true;
    },
    [selection, updateElement, traceSystemFlow],
  );

  // System UI mode follows persisted source-of-truth in the selected element
  // — moved verbatim into this module's useFormState per decision (f).2.
  useEffect(() => {
    if (!isSystemElementType) {
      prevSystemSelectionIdRef.current = null;
      return;
    }
    if (!selection?.id) return;
    if (selection.type !== 'element' && selection.type !== 'global') return;
    if (!selectedSystemElement) return;
    const idChanged = prevSystemSelectionIdRef.current !== selection.id;
    prevSystemSelectionIdRef.current = selection.id;
    const nextMode = uiModeForSystemSource(systemSourceFromStore);
    if (systemUiMode !== nextMode || idChanged) {
      traceSystemFlow('system-ui-mode-from-store', {
        nextMode,
        idChanged,
        source: systemSourceFromStore,
      });
      setSystemUiMode(nextMode);
    }
  }, [
    isSystemElementType,
    selection?.id,
    selection?.type,
    selectedSystemElement,
    systemSourceFromStore,
    systemUiMode,
    traceSystemFlow,
  ]);

  const systemSwitchNeedsWarning = useCallback(
    (target: 'presets' | 'pcdb'): boolean => {
      if (!isSystemElementType) return false;
      if (!selection?.id) return false;
      if (selection.type !== 'element' && selection.type !== 'global') return false;
      const el = getElementById(selection.id) as {
        type?: string;
        extra_json?: unknown;
        system_preset?: string;
      } | undefined;
      if (!el || el.type !== 'System') return false;
      const ex = el.extra_json;
      if (target === 'pcdb') {
        const sp = el.system_preset;
        if (sp != null && String(sp).trim() !== '') return true;
        return systemExtraJsonHasSamplePlant(ex) || systemExtraJsonIsMeaningfulSampleSide(ex);
      }
      return systemExtraJsonHasPcdb(ex);
    },
    [getElementById, isSystemElementType, selection],
  );

  const applySystemSubcategoryChange = useCallback(
    (value: string) => {
      // A zone takes the Calculated method: the only one HEM:EPC accepts at present.
      const name = selection?.id ? getElementById(selection.id)?.name : undefined;
      // A pre-heated water source starts as one empty tank, so its form and heaters show; FHS keys it
      // itself (`preheated tank`), another schema by the row's name.
      const fixedTankKeys = Object.keys(readRecord(readRecord(readRecord(readRecord(
        ctx.schemaPort.availability === 'available' ? ctx.schemaPort.getRootSchema(ctx.schemaMode) : undefined).properties).PreHeatedWaterSource).properties));
      const extraJson = value === ZONE_UNCONDITIONED ? { [ZONE_UNCONDITIONED]: { [name || 'Unconditioned zone']: { method: 'Calculated' } } }
        : value === 'PreHeatedWaterSource' ? { PreHeatedWaterSource: { [fixedTankKeys.length === 1 ? fixedTankKeys[0]! : name || 'Pre-heated water']: {} } }
        : undefined;
      // The store may refuse it (a pre-heated water source or zone whose name another holds): the form then stays.
      if (!commitSystemSelectionUpdate({ source: 'custom', subcategory: value, extraJson, reason: 'subcategory-change' })) return;
      setSystemSubcategory(value);
      setSystemPreset('');
    },
    [selection, getElementById, ctx.schemaPort, ctx.schemaMode, commitSystemSelectionUpdate],
  );

  const handleSystemSubcategoryChange = useCallback(
    (value: string) => {
      if (value === systemSubcategory) return;
      if (systemSwitchNeedsWarning('pcdb')) {
        setPendingSystemAction({ kind: 'subcategory', value });
        return;
      }
      applySystemSubcategoryChange(value);
    },
    [applySystemSubcategoryChange, systemSubcategory, systemSwitchNeedsWarning],
  );

  const applySystemPresetChange = useCallback(
    async (value: string) => {
      const nextPreset = value.trim();
      if (!nextPreset) {
        setSystemPreset('');
        if (
          selection?.id
          && (selection.type === 'element' || selection.type === 'global')
        ) {
          commitSystemSelectionUpdate({
            source: 'presets', subcategory: systemSubcategory,
            reason: 'preset-cleared',
          });
        }
        return;
      }

      const dir = SYSTEM_SUBCATEGORY_TO_DIR[systemSubcategory];
      if (!dir) return;

      try {
        const raw = await ctx.workspaceResourcePort.readText(
          `input/batch_parameters/${dir}/${nextPreset}.json`,
        );
        const parsedRaw = withoutPresetPrimaryPipework(JSON.parse(raw) as Record<string, unknown>);
        const selectedElement =
          selection?.id && (selection.type === 'element' || selection.type === 'global')
            ? getElementById(selection.id)
            : null;
        const selectedZoneName =
          selectedElement?.zoneId
            ? getZoneNameForElementZoneId(selectedElement.zoneId)
            : null;
        const parsed =
          systemSubcategory === 'SpaceHeatSystem' && selectedElement?.type === 'System'
            ? buildSpaceHeatSystemSampleBaselineExtraJson(
                parsedRaw,
                selectedElement.extra_json,
                selectedElement.name || 'Space heating',
                selectedZoneName,
                singleHeatSource?.name ?? null,
              )
            : systemSubcategory === 'HotWaterSource' ? hotWaterPresetExtraJson(parsedRaw, singleHeatSource) : parsedRaw;
        if (
          selection?.id
          && (selection.type === 'element' || selection.type === 'global')
        ) {
          // A refused preset does not show as chosen.
          if (!commitSystemSelectionUpdate({
            source: 'presets',
            subcategory: systemSubcategory,
            systemPreset: nextPreset,
            extraJson: parsed,
            reason: 'preset-dropdown-change',
          })) return;
        }
        setSystemPreset(nextPreset);
      } catch (e) {
        console.warn(`[System] Failed to load preset ${dir}/${nextPreset}.json`, e);
        showNotice(`Vulcan could not open the system preset ${systemPresetLabel(systemPresetOptions, nextPreset)}.`, { error: true });
      }
    },
    [
      selection,
      systemSubcategory,
      ctx.workspaceResourcePort,
      getElementById,
      getZoneNameForElementZoneId,
      singleHeatSource,
      commitSystemSelectionUpdate,
      systemPresetOptions,
    ],
  );

  const handleSystemPresetChange = useCallback(
    (value: string) => {
      if (value.trim() === systemPreset) return;
      if (systemSwitchNeedsWarning('pcdb')) {
        setPendingSystemAction({ kind: 'preset', value });
        return;
      }
      void applySystemPresetChange(value);
    },
    [applySystemPresetChange, systemPreset, systemSwitchNeedsWarning],
  );

  const handlePcdbSystemApply = useCallback(
    (payload: { subcategory: string; extraJson: Record<string, unknown> }) => {
      if (!isExistingElementSelection(selection)) return;
      traceSystemFlow('pcdb-apply-start', {
        payloadSubcategory: payload.subcategory,
        payloadHasPcdb:
          !!payload.extraJson?._pcdb &&
          typeof payload.extraJson._pcdb === 'object' &&
          !Array.isArray(payload.extraJson._pcdb),
        payloadKeys: Object.keys(payload.extraJson ?? {}),
      });
      if (!commitSystemSelectionUpdate({
        source: 'pcdb',
        subcategory: payload.subcategory,
        systemPreset: '',
        extraJson: payload.extraJson,
        reason: 'pcdb-apply',
      })) return;
      traceSystemFlow('pcdb-apply-committed', {
        payloadSubcategory: payload.subcategory,
      });
    },
    [selection, traceSystemFlow, commitSystemSelectionUpdate],
  );

  const clearSystemToPcdbShell = useCallback(() => {
    if (!selection?.id) return;
    if (selection.type !== 'element' && selection.type !== 'global') return;
    commitSystemSelectionUpdate({
      source: 'pcdb',
      subcategory: systemSubcategory,
      systemPreset: '',
      extraJson: null,
      reason: 'switch-to-pcdb-shell',
    });
  }, [selection, systemSubcategory, commitSystemSelectionUpdate]);

  const applyFirstSamplePresetAfterPcdb = useCallback(async () => {
    if (!selection?.id) return;
    if (selection.type !== 'element' && selection.type !== 'global') return;
    const dir = SYSTEM_SUBCATEGORY_TO_DIR[systemSubcategory];
    const options = dir
      ? await listCategoryJsonOptions(ctx.workspaceResourcePort, dir)
      : [];
    const first = options[0]?.id || '';
    if (!dir || !first) {
      commitSystemSelectionUpdate({
        source: 'custom',
        subcategory: systemSubcategory,
        systemPreset: '',
        extraJson: null,
        reason: 'switch-to-presets-empty',
      });
      return;
    }
    try {
      const raw = await ctx.workspaceResourcePort.readText(
        `input/batch_parameters/${dir}/${first}.json`,
      );
      const nextExtraJson = withoutPresetPrimaryPipework(JSON.parse(raw) as Record<string, unknown>);
      // A refused preset says why (`commitSystemSelectionUpdate`); the row stays as it was.
      commitSystemSelectionUpdate({
        source: 'presets',
        subcategory: systemSubcategory,
        systemPreset: first,
        extraJson: nextExtraJson,
        reason: 'switch-to-presets-first',
      });
    } catch (e) {
      console.warn(`[System] Failed to load default preset ${dir}/${first}.json`, e);
      commitSystemSelectionUpdate({
        source: 'custom',
        subcategory: systemSubcategory,
        systemPreset: '',
        extraJson: null,
        reason: 'switch-to-presets-failed',
      });
    }
  }, [selection, systemSubcategory, commitSystemSelectionUpdate, ctx.workspaceResourcePort]);

  const requestSystemUiMode = useCallback(
    (target: 'presets' | 'pcdb') => {
      if (!isSystemElementType) return;
      if (target === systemUiModeFromStore) return;
      if (systemSwitchNeedsWarning(target)) {
        setPendingSystemAction({ kind: 'source', target });
        return;
      }
      if (target === 'pcdb') {
        clearSystemToPcdbShell();
      } else {
        void applyFirstSamplePresetAfterPcdb();
      }
    },
    [
      applyFirstSamplePresetAfterPcdb,
      clearSystemToPcdbShell,
      isSystemElementType,
      systemSwitchNeedsWarning,
      systemUiModeFromStore,
    ],
  );

  // A type the target cannot run is listed disabled, with the reason (`unsupportedChoices.ts`).
  const unsupportedChoices = useUnsupportedChoices();
  const systemTypeOptions = useMemo(() => {
    if (!isSystemElementType || !systemSubcategory || ctx.schemaPort.availability !== 'available') return [];
    return withUnsupportedOptions(systemPlantTypes(ctx.schemaPort.getRootSchema(ctx.schemaMode), systemSubcategory)
      .map((value) => ({ value, label: valueLabel(value) })), unsupportedChoices, systemSubcategory, 'type');
  }, [isSystemElementType, systemSubcategory, ctx.schemaPort, ctx.schemaMode, unsupportedChoices]);

  const systemCategoryOptions = useMemo(() => {
    const root = ctx.schemaPort.availability === 'available' ? ctx.schemaPort.getRootSchema(ctx.schemaMode) : undefined;
    const warmAir = !!root && systemPlantTypes(root, 'HeatSourceWarmAir').length > 0;
    // A pre-heated water source where the target schema takes one; a target that cannot run it lists it disabled.
    const preHeated = 'PreHeatedWaterSource' in readRecord(readRecord(root).properties);
    return ['HeatSourceWet', ...(warmAir ? ['HeatSourceWarmAir'] : []), 'HotWaterSource', ...(preHeated ? ['PreHeatedWaterSource'] : []), 'SpaceCoolSystem', 'SpaceHeatSystem']
      .map((value) => {
        const reason = unsupportedReason(unsupportedChoices, value);
        return { value, label: SYSTEM_SUBCATEGORY_LABELS[value]!, ...(reason ? { disabled: true, title: reason } : {}) };
      });
  }, [ctx.schemaPort, ctx.schemaMode, unsupportedChoices]);

  // The row holds one plant, named for the row. A row with several plants keeps them: no type is offered.
  const selectedPlants = readRecord(readRecord(selectedSystemElementFull?.extra_json)[systemSubcategory]);
  const plantCount = Object.keys(selectedPlants).length;
  const systemPlantType = plantCount === 1 ? String(readRecord(Object.values(selectedPlants)[0]).type ?? '') : '';

  const applySystemTypeChange = useCallback((type: string) => {
    const element = selectedSystemElementFull;
    if (!element) return;
    const extraJson = withSystemPlantType(element.extra_json, systemSubcategory, element.name, type);
    if (!extraJson) return;
    commitSystemSelectionUpdate({
      source: 'custom',
      subcategory: systemSubcategory,
      extraJson,
      reason: 'system-type-change',
    });
  }, [selectedSystemElementFull, systemSubcategory, commitSystemSelectionUpdate]);

  const handleSystemTypeChange = useCallback((type: string) => {
    if (!selectedSystemElementFull || !type || type === systemPlantType || plantCount > 1) return;
    const [, existing] = Object.entries(readRecord(readRecord(selectedSystemElementFull.extra_json)[systemSubcategory]))[0] ?? [];
    // Another type's inputs do not carry over: ask before clearing a plant that has any.
    if (existing && Object.keys(readRecord(existing)).some((key) => key !== 'type')) {
      setPendingSystemAction({ kind: 'type', value: type, question: `Change ${valueLabel(systemPlantType)} to ${valueLabel(type)}?` });
      return;
    }
    applySystemTypeChange(type);
  }, [selectedSystemElementFull, systemSubcategory, systemPlantType, plantCount, applySystemTypeChange]);

  const confirmSystemSourceSwitch = useCallback(() => {
    const action = pendingSystemAction;
    setPendingSystemAction(null);
    if (!action) return;
    if (action.kind === 'source') {
      if (action.target === 'pcdb') {
        clearSystemToPcdbShell();
      } else {
        void applyFirstSamplePresetAfterPcdb();
      }
      return;
    }
    if (action.kind === 'subcategory') {
      applySystemSubcategoryChange(action.value);
      return;
    }
    if (action.kind === 'type') {
      applySystemTypeChange(action.value);
      return;
    }
    void applySystemPresetChange(action.value);
  }, [
    pendingSystemAction,
    clearSystemToPcdbShell,
    applyFirstSamplePresetAfterPcdb,
    applySystemSubcategoryChange,
    applySystemPresetChange,
    applySystemTypeChange,
  ]);

  // Update preset options when subcategory changes. The workspace files are
  // authoritative; manifest membership only marks which rows are library-owned.
  useEffect(() => {
    if (!systemPresetDirectory) return;
    let cancelled = false;
    (async () => {
      const options = await listCategoryJsonOptions(ctx.workspaceResourcePort, systemPresetDirectory);
      if (!cancelled) {
        setSystemPresetOptions(options);
      }
    })();
    return () => { cancelled = true; };
  }, [setSystemPresetOptions, systemPresetDirectory, ctx.workspaceResourcePort]);

  const systemPresetDropdownOptions = useMemo(() => {
    const options = systemPresetOptions.map((option) => ({
      value: option.id,
      label: option.label,
    }));
    if (systemPreset && !options.some((option) => option.value === systemPreset)) {
      return [
        {
          value: systemPreset,
          label: `${systemPreset.replace(/_/g, ' ')} (missing)`,
          disabled: true,
        },
        ...options,
      ];
    }
    return options;
  }, [systemPresetOptions, systemPreset]);

  return {
    systemSubcategory,
    setSystemSubcategory,
    systemPreset,
    setSystemPreset,
    systemUiMode,
    setSystemUiMode,
    prevSystemSelectionIdRef,
    pendingSystemAction,
    setPendingSystemAction,
    confirmSystemSourceSwitch,
    systemPresetOptions,
    systemPresetDropdownOptions,
    systemSourceFromStore,
    selectedSystemElementFull: selectedSystemElementFull as Extract<Element, { type: 'System' }> | null,
    selectedElementV: ctx.selectedElementV,
    handleSystemSubcategoryChange,
    handleSystemPresetChange,
    requestSystemUiMode,
    handlePcdbSystemApply,
    systemTypeOptions,
    systemPlantType,
    handleSystemTypeChange,
    systemPlantCount: plantCount,
    systemCategoryOptions,
    rootSchema: ctx.schemaPort.availability === 'available' ? ctx.schemaPort.getRootSchema(targetSchemaMode(ctx.schemaPort)) : undefined,
  };
}

export const systemFormModule: ElementFormModule<SystemFormState> = {
  type: 'System',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'System') return;
    state.setSystemSubcategory(element.subcategory || '');
    state.setSystemPreset(element.system_preset || '');
  },

  reset(state) {
    // System's five legacy resetFormFields lines, verbatim.
    state.setSystemSubcategory('');
    state.setSystemPreset('');
    state.setSystemUiMode('presets');
    state.prevSystemSelectionIdRef.current = null;

    // INTENTIONAL BEHAVIOUR FIX (slice-5 brief decision (g)): legacy
    // resetFormFields never cleared pendingSystemAction, so a pending
    // source-switch confirm (the DeleteConfirmModal orchestrator-tail-
    // renders whenever `!!systemFormState.pendingSystemAction`) could
    // survive a selection change to ANY other element/zone/dormer — the
    // modal would stay open, or a stale confirm could later fire, against
    // whatever got selected next. resetFormFields runs on every selection
    // change (see ElementCreator.tsx's selection effect, before hydrate),
    // and the modal reads this module's pendingSystemAction directly (a
    // live reference, not a copy), so clearing it here closes the leak.
    state.setPendingSystemAction(null);
  },

  renderPanel(state, ctx) {
    const {
      systemSubcategory,
      systemPreset,
      systemUiMode,
      systemPresetOptions,
      systemPresetDropdownOptions,
      systemSourceFromStore,
      selectedSystemElementFull,
      selectedElementV,
      handleSystemSubcategoryChange,
      handleSystemPresetChange,
      requestSystemUiMode,
      handlePcdbSystemApply,
      systemTypeOptions,
      systemPlantType,
      handleSystemTypeChange,
      systemPlantCount,
      systemCategoryOptions,
    } = state;
    const { elementType, fieldId, renderFieldLabel, elementsById, productCatalogue, hemDatabaseProducts, systemHasProductSlot, renderSpaceHeatSystemEmitterManager } = ctx;
    const zoneRow = systemSubcategory === ZONE_UNCONDITIONED;
    const categoryOptions = [...systemCategoryOptions,
      ...(takesUnconditionedZones(state.rootSchema, ctx.existingBuilding) || zoneRow
        ? [{ value: ZONE_UNCONDITIONED, label: SYSTEM_SUBCATEGORY_LABELS[ZONE_UNCONDITIONED] }] : [])];
    const categoryField = (
      <>
        {renderFieldLabel(fieldId('system_category'), 'Category:', elementType, 'system_category')}
        <div className="element-input">
          <StandardDropdown
            id={fieldId('system_category')}
            value={systemSubcategory}
            onChange={handleSystemSubcategoryChange}
            options={categoryOptions}
            variant="ghost"
            size="md"
          />
        </div>
      </>
    );
    // An unconditioned zone has no product, preset or source: its method, envelope and coefficients.
    if (zoneRow && selectedSystemElementFull) {
      return (
        <>
          {categoryField}
          <UnconditionedZoneFields
            row={selectedSystemElementFull}
            commit={(extraJson) => {
              ctx.updateElement(selectedSystemElementFull.id, { extra_json: extraJson } as Partial<Element>);
            }}
          />
        </>
      );
    }

    // Products take no sample preset, so the type is chosen here.
    const showType = !!(hemDatabaseProducts && systemPlantCount <= 1 && systemSubcategory && selectedSystemElementFull && systemTypeOptions.length);
    const typeField = showType ? (
      <>
        <div className="element-label">Type</div>
        <div className="element-input" ref={ctx.registerBaseFieldRef(PLANT_TYPE_FIELD)}>
          <StandardDropdown value={systemPlantType} onChange={handleSystemTypeChange} options={systemTypeOptions} placeholder="Choose" variant="ghost" size="md" />
        </div>
      </>
    ) : null;
    // A products target's cylinder states where it is beside its type; the conversion has no default.
    const tank = hemDatabaseProducts && systemSubcategory === 'HotWaterSource' ? storageTank(selectedSystemElementFull?.extra_json) : undefined;
    const tankLocation = tank && selectedSystemElementFull ? (
      <div data-tank-location ref={ctx.registerBaseFieldRef('location')}>
        <div className="element-label">{systemPlantCount > 1 ? `${tank[0]} · Location` : 'Location'}</div>
        <div className="element-input">
          <CompactSegmentedControl
            ariaLabel="Location"
            value={typeof tank[1].location === 'string' ? tank[1].location : ''}
            options={[{ value: 'internal', label: 'Inside' }, { value: 'external', label: 'Outside' }]}
            onChange={(location) => {
              const extra = readRecord(selectedSystemElementFull.extra_json);
              ctx.updateElement(selectedSystemElementFull.id, { extra_json: { ...extra, HotWaterSource: { ...readRecord(extra.HotWaterSource), [tank[0]]: { ...tank[1], location } } } } as Partial<Element>);
            }}
          />
        </div>
        {/* Once the live check has run, its own message is the one shown here. */}
        {typeof tank[1].location === 'string' || ctx.targetBlocked instanceof Set ? null : <div className="field-source-note">Required, no default</div>}
      </div>
    ) : null;
    const typeRow = tankLocation
      ? <div data-message-row style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 8, alignItems: 'start' }}>{typeField ? <div>{typeField}</div> : null}{tankLocation}</div>
      : typeField;
    // With more than one heating system, an existing building on HEM:EPC states the floor each one heats.
    const heatedFloorArea = systemSubcategory === 'SpaceHeatSystem' && selectedSystemElementFull ? (
      <HeatedFloorArea
        row={selectedSystemElementFull}
        hidden={ctx.hidden(HEATED_FLOOR_AREA)}
        derived={ctx.derivedDefaults}
        fieldId={fieldId(HEATED_FLOOR_AREA)}
        fieldRef={ctx.registerBaseFieldRef(HEATED_FLOOR_AREA)}
        renderLabel={(id, label, source) => renderFieldLabel(id, label, elementType, HEATED_FLOOR_AREA, source)}
        commit={(area) => {
          const extra = { ...readRecord(selectedSystemElementFull.extra_json) };
          if (area === undefined) delete extra[HEATED_FLOOR_AREA];
          else extra[HEATED_FLOOR_AREA] = area;
          ctx.updateElement(selectedSystemElementFull.id, { extra_json: extra } as Partial<Element>);
        }}
      />
    ) : null;
    return (
      <>
        {productCatalogue ? (
          <div className="element-editor-segment">
            <div className="element-editor-segment__label">Source</div>
            {/* The PCDB list starts loading as the pointer or focus reaches the control. */}
            <div role="presentation" onPointerEnter={productCatalogue.prefetchSystemSource} onFocus={productCatalogue.prefetchSystemSource}>
              <CompactSegmentedControl
                ariaLabel="Source"
                value={systemUiMode}
                onChange={requestSystemUiMode}
                options={[{ value: 'presets', label: 'Sample' }, { value: 'pcdb', label: 'PCDB' }]}
              />
            </div>
          </div>
        ) : null}

        {systemHasProductSlot ? (
          <>
            {typeRow}
            {ctx.productSlots}
            {systemSubcategory === 'SpaceHeatSystem' ? renderSpaceHeatSystemEmitterManager() : null}
            {heatedFloorArea}
          </>
        ) : !productCatalogue || systemUiMode === 'presets' ? (
          <>
            {categoryField}
            {typeRow}
            {/* The sample presets are FHS inputs; a HEM Database products target takes none. */}
            {hemDatabaseProducts ? null : (
              <>
                {/* A system changed after its preset was applied says so once, in the label row; its list then shows the preset it started from. */}
                {renderFieldLabel(fieldId('system_preset'), 'Preset:', elementType, 'system_preset', systemPreset && systemSourceFromStore === 'custom'
                  ? <SourceNote title="Changed from this preset. The changes are saved in this model only.">edited</SourceNote> : undefined)}
                <div className="element-input" ref={ctx.registerBaseFieldRefs(['system_preset', PLANT_TYPE_FIELD])}>
                  <StandardDropdown
                    id={fieldId('system_preset')}
                    value={systemPreset}
                    onChange={handleSystemPresetChange}
                    options={systemPresetDropdownOptions}
                    placeholder={systemPresetOptions.length === 0 ? '—' : systemSourceFromStore === 'custom' ? 'Custom' : 'Choose'}
                    variant="ghost"
                    size="md"
                  />
                </div>
              </>
            )}
            {systemSubcategory === 'SpaceHeatSystem' ? renderSpaceHeatSystemEmitterManager() : null}
            {heatedFloorArea}
          </>
        ) : productCatalogue.renderSystemSource({
          active: true,
          element: selectedSystemElementFull,
          elementsById,
          elementVersion: selectedElementV,
          onApply: handlePcdbSystemApply,
        })}
      </>
    );
  },

  subtype(state) {
    return state.systemSubcategory || undefined;
  },
};
