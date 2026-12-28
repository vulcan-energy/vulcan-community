// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import type { Element } from '../geometry/types';
import type { ChooserEntry } from '../components/PresetChooser';
import { defaultsFileLabel } from '../lib/defaultsFiles';
import { PRESET_FIELDS, presetKindOf, type PresetKind } from '../lib/elementPresetFields';
import { displayBuildErrorRows, presetBlockers, type PresetAsked, type PresetTarget } from '../lib/buildErrorDisplay';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { resolveIssueTarget } from '../lib/issueTarget';
import { presetFileName, presetNameProblem, TYPE_OF_ROW, writePresetFile } from '../lib/elementPresetFiles';
import {
  fabricPresetFamily,
  fabricPresetKeys,
  fabricPresetProblem,
  fabricRowKey,
  followedPreset,
  hasFabricPresetRules,
  ownValueBlocks,
  PRESET_ID_KEY,
  presetValueFor,
  type FabricPreset,
  type FabricRow,
} from '../lib/fabricPreset';
import { openFabricPresetRow } from '../lib/fieldSource';
import {
  choiceMessage,
  choosePresetPatch,
  clearOwnPatch,
  fieldWords,
  holdableValues,
  keysMovedToPreset,
  layersProblem,
  layersStayWords,
  ownFollowedValues,
  ownOverrides,
  presetGives,
  valuesForPreset,
  withOwnValues,
  presetFromElement,
  rowInfo,
  rowPresets,
  copiedWords,
  ONE_PRESET_ROWS,
  updateChangeWords,
  withPresetAdded,
  withPresetValues,
  type PresetBase,
  type PresetEntry,
} from '../lib/modelPresets';
import { baseForHeightOnWall, heightOnWall } from '../lib/parentOrientation';
import { askInToast, changeWithUndo, dismissUndoToast, showNotice } from '../lib/undoToast';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { useFabricPresetRulesVersion } from './useFabricPresetRulesVersion';
import { useTargetRules } from './useTargetRules';
import type { BuildErrorItem } from '../types/buildErrors';

/** How a key value reads in the chooser's menu: "U 0.22", "R 4.5". */
const KEY_PREFIX: Readonly<Record<string, string>> = { u_value: 'U ', u_value_whole_wall: 'U ', g_value: 'g ', thermal_resistance_floor_construction: 'R ' };
const format = (value: number) => String(Math.round(value * 1000) / 1000);

/** The kinds with a chooser: every kind a preset is for but internal walls (they follow one) and PV (it copies a file). */
const CHOOSER_KINDS: ReadonlySet<PresetKind> = new Set(['wall', 'roof', 'door', 'window', 'party_wall', 'adjacent_wall', 'ground_floor']);

/**
 * The dwelling's preset and what its first presets are named for, where elements take presets; null where they take
 * none: an existing building (the age band gives the fabric), or a model whose preset the target does not use or is
 * not valid.
 */
function useDwellingPresetModel(): { preset: FabricPreset | null; base: PresetBase } | null {
  const rules = useTargetRules();
  const rulesVersion = useFabricPresetRulesVersion();
  const { storedPreset, unusable, defaultsPath } = useGeometryStore(useShallow((state) => ({
    storedPreset: state.fabricPreset, unusable: state.fabricPresetUnusable, defaultsPath: state.defaultsPath,
  })));
  const family = hasFabricPresetRules() && !rules.constructionBands ? fabricPresetFamily(rules) : undefined;
  return useMemo(() => {
    void rulesVersion;
    if (!family || unusable || (storedPreset && (storedPreset.family !== family || fabricPresetProblem(storedPreset)))) return null;
    return { preset: storedPreset, base: { name: defaultsPath ? defaultsFileLabel(defaultsPath) : 'Defaults file', family } };
  }, [family, unusable, storedPreset, defaultsPath, rulesVersion]);
}

/**
 * The Fabric tab's preset row that gives `element` the value `field` (`PresetAsked`): the preset the element follows,
 * when the field is one it follows from a preset. Undefined for a field the element keeps as its own, an element no
 * preset covers, and one whose preset the model does not have.
 */
function presetAskedFor(element: Element | undefined, field: string | undefined, preset: FabricPreset | null, base: PresetBase): PresetAsked | undefined {
  if (!element || !field) return undefined;
  const row = fabricRowKey(element);
  if (!row || !PRESET_FIELDS[row as PresetKind]?.some((item) => item.follow && item.key === field)) return undefined;
  // A fault on a value the element states itself (both a U-value and a resistance, say) is the element's to fix.
  if (ownValueBlocks(element, field)) return undefined;
  const followed = followedPreset(element, preset);
  if (!followed || followed.missing) return undefined;
  const entry = rowPresets(preset, row, base).find((item) => item.id === followed.id);
  if (!entry) return undefined;
  const { one, plural, heading } = rowInfo(row);
  return { row, id: entry.id, name: entry.name, one, plural, heading };
}

/** `presetAskedFor` on the open model, for a run blocker's element and field; undefined everywhere where elements take no preset. */
export function usePresetAskedOf(): (target: PresetTarget) => PresetAsked | undefined {
  const dwelling = useDwellingPresetModel();
  const elementsById = useGeometryStore((state) => state.elementsById);
  return useCallback((target) => (dwelling ? presetAskedFor(target.elementId ? elementsById[target.elementId] : undefined, target.fieldKey, dwelling.preset, dwelling.base) : undefined),
    [dwelling, elementsById]);
}

/**
 * The run blockers that a preset row of the Fabric tab fixes (`presetBlockers`), from the Run blockers list's own
 * items (`useRunBlockerListItems`): the Fabric tab marks itself with them, as the list joins them.
 */
export function usePresetBlockers(items: readonly BuildErrorItem[]) {
  const presetOf = usePresetAskedOf();
  const { zones, elementIds, elementsById } = useGeometryStore(useShallow((state) => ({
    zones: state.zones, elementIds: state.elementIds, elementsById: state.elementsById,
  })));
  const epcForm = usesEpcGlobalValues(useTargetRules().requiredMetadataRows);
  return useMemo(() => {
    if (!items.length) return [];
    const model = { zones, elements: elementIds.map((id) => elementsById[id]) };
    const rows = displayBuildErrorRows(items, (path) => resolveIssueTarget(path, model), { epcForm }).filter((row) => row.item.severity !== 'warning' && row.derived.length === 0);
    return presetBlockers(rows, (row) => row.target, presetOf);
  }, [items, zones, elementIds, elementsById, epcForm, presetOf]);
}

/**
 * The element editor's preset chooser (`PresetChooser`): the dwelling's presets of the element's
 * kind, the one it follows, and what choosing, Save as preset… and ↻ Update do. Each change is one
 * undo step whose toast says what changed; a change that reaches a preset file writes it, and the
 * toast names it. `onApplied` runs after each change with the element's id, so the editor's fields show it again while it is open.
 * Null where the element takes no preset: a kind no preset is for, an existing building (the age
 * band gives the fabric), or a model whose preset the target does not use or is not valid.
 */
/**
 * The dwelling's presets of one construction type, as the chooser and the Draw toolbar list them:
 * each with its key value ("U 0.22"; a type's first preset shows the defaults file's where it states
 * none). Null where elements take no preset: no type, an existing building (the age band gives the
 * fabric), or a model whose preset the target does not use or is not valid.
 */
function useDwellingPresets(row: FabricRow | null) {
  const store = useGeometryStoreApi();
  const dwelling = useDwellingPresetModel();
  if (!row || !dwelling) return null;
  const { preset, base } = dwelling;
  const entries = rowPresets(preset, row, base);
  const type = TYPE_OF_ROW[row];
  const variant = type === 'BuildingElementOpaque' ? (row === 'door' ? 'external_door' : row) : undefined;
  // What the defaults file gives an element of the type for `key`.
  const fromFile = (key: string): unknown => store.getState().getDefaultsLookup().getDefaultValueForElementField(key, type as never, variant as never);
  const key = fabricPresetKeys(row)[0];
  const keyValue = (entry: PresetEntry): string | undefined => {
    if (!key) return undefined;
    const own = entry.values[key];
    const value = typeof own === 'number' ? own : entry.id === null ? fromFile(key) : undefined;
    // One more preset with no U-value says so: an element that takes it needs its own.
    return typeof value === 'number' ? `${KEY_PREFIX[key] ?? ''}${format(value)}` : key === 'u_value' && entry.id !== null && !entry.buildUp ? 'no U-value' : undefined;
  };
  return {
    preset, row, base, entries, fromFile,
    listed: entries.map((entry): ChooserEntry => ({ id: entry.id, name: entry.name, keyValue: keyValue(entry) })),
  };
}

/**
 * The Draw toolbar's preset list for the kind the tool draws (`drawnPresetKind`): the dwelling's
 * presets with their key values, the one chosen (`chosenId`; the first when none is chosen or it
 * has left the model). Null where drawn elements take no preset, and for internal walls, which
 * follow one.
 */
export function useDrawPresets(row: FabricRow | null, chosenId: string | null) {
  const dwelling = useDwellingPresets(row && !ONE_PRESET_ROWS.has(row) ? row : null);
  if (!dwelling) return null;
  const chosen = dwelling.entries.find((entry) => entry.id === chosenId) ?? dwelling.entries[0]!;
  return { entries: dwelling.listed, chosen };
}

export function useModelPresetChooser(
  element: Element | undefined,
  port: GeometryWorkspaceResourcePort,
  onApplied: (elementId: string) => void,
) {
  const store = useGeometryStoreApi();
  // The name box of Save as preset…, for the element it was opened on only.
  const [savingFor, setSavingFor] = useState<{ id: string; value: string } | null>(null);
  const saving = savingFor && element && savingFor.id === element.id ? savingFor.value : null;
  const setSaving = (value: string | null) => setSavingFor(value === null || !element ? null : { id: element.id, value });
  const kind = element ? presetKindOf(element as unknown as Record<string, unknown>) : null;
  const dwelling = useDwellingPresets(kind && CHOOSER_KINDS.has(kind) ? kind as FabricRow : null);
  if (!element || !kind || !dwelling) return null;
  const { preset, row, base, entries, fromFile } = dwelling;
  const followed = followedPreset(element, preset);
  // The preset it names: undefined when that preset is not known (the run stops, E073), so choosing any preset, the first too, fixes it.
  const stored = followed?.missing ? undefined : followed?.id ?? null;
  const current = entries.find((entry) => entry.id === stored) ?? entries[0]!;
  const latest = () => store.getState().elementsById[element.id] ?? element;
  // What a preset gives the element: a type's first preset leaves each value it does not state to the defaults file.
  const held = (entry: PresetEntry): Record<string, unknown> => presetGives(entry, latest(), kind, fromFile);
  /** What Update changes in the preset, from what the elements take now: the preset's value, else the defaults file's. */
  const changesFrom = (el: Element) => {
    const now = held(current);
    return Object.entries(holdableValues(row, valuesForPreset(el, kind))).flatMap(([valueKey, value]) => (JSON.stringify(now[valueKey]) === JSON.stringify(value)
      ? [] : [{ key: valueKey, from: now[valueKey], to: value }]));
  };
  const fileWrite = (entry: PresetEntry, toast: number | null, message: string, set: (undo: () => Promise<void>) => void) => {
    if (!entry.file || port.availability !== 'available') return;
    void writePresetFile(port, entry, { id: toast, message, at: 'canvas' }).then((done) => { if (done) set(done.undo); });
  };

  /** The element takes another preset: its own values stay, and the toast offers to clear them. A window takes the preset's size, sill and shading once. */
  const choose = (id: string | null) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry || entry.id === stored) return;
    const el = latest();
    const { patch, copied } = choosePresetPatch(el, entry, (sill) => baseForHeightOnWall(el, sill, store.getState()));
    const kept = ownOverrides(el, kind, held(entry));
    const clear = () => {
      const now = latest();
      const cleared = clearOwnPatch(now, kind, Object.keys(kept));
      changeWithUndo(store, `${now.name} now uses ${entry.name} for every value the preset holds.`, () => store.getState().updateElement(now.id, cleared));
      onApplied(now.id);
    };
    changeWithUndo(store, choiceMessage(el.name, entry.name, kept, copied), () => store.getState().updateElement(el.id, patch), {
      ...(Object.keys(kept).length ? { actions: [{ label: 'Clear own values', run: clear }] } : {}),
    });
    onApplied(el.id);
  };

  /**
   * ↻ Update <preset> from this element: its own values go into the preset, so they no longer
   * are its own (with layers it keeps them, and the preset takes what the layers give). Asked first in the toast area, as it changes elements not on screen; then Undo.
   */
  const update = () => {
    const el = latest();
    const problem = layersProblem(el, kind);
    if (problem) {
      showNotice(`${current.name} was not updated: ${problem}.`, { error: true });
      return;
    }
    const changes = changesFrom(el);
    // Read again when answered: a value typed meanwhile goes into the preset too, never lost.
    const run = () => {
      // Answered later: read the model as it is now. The element or the preset may have gone,
      // or the element may follow another preset.
      const element = store.getState().elementsById[el.id];
      const fresh = store.getState().fabricPreset;
      const entry = rowPresets(fresh, row, base).find((item) => item.id === current.id);
      const nowFollows = element ? followedPreset(element, fresh) : undefined;
      // Another type (a pitch change made a wall a roof) follows another preset even with the same id.
      const why = !element ? `${el.name} is no longer in the model`
        : !entry ? 'it is no longer in the model'
          : fabricRowKey(element) !== row || (nowFollows?.missing ? null : nowFollows?.id ?? null) !== current.id ? `${element.name} uses another preset now`
            : layersProblem(element, kind);
      if (why || !element || !entry) {
        showNotice(`${entry?.name ?? current.name} was not updated: ${why}.`, { error: true });
        return;
      }
      // Only the values a preset can hold: one it cannot (a defined cavity resistance) stays the element's own.
      const ownValues = valuesForPreset(latest(), kind);
      const latestValues = holdableValues(row, ownValues);
      const notHeld = Object.keys(ownValues).filter((key) => !(key in latestValues)).map((key) => fieldWords(key, kind));
      const next = withOwnValues(entry.values, latestValues);
      const changed = withPresetValues(fresh, base, row, current.id, next);
      const problem = fabricPresetProblem(changed);
      if (problem) {
        showNotice(`${entry.name} was not updated: ${problem.reason}.`, { error: true });
        return;
      }
      const now = latest();
      const moved = keysMovedToPreset(now, latestValues);
      const stays = Object.keys(ownFollowedValues(now, kind)).filter((key) => key in latestValues && !moved.includes(key)).map((key) => fieldWords(key, kind));
      const ownCleared = clearOwnPatch(now, kind, moved);
      // An element that names a preset the model does not have takes the one it updates.
      const extra = { ...((ownCleared.extra_json ?? now.extra_json) as Record<string, unknown>) };
      delete extra[PRESET_ID_KEY];
      const cleared = nowFollows?.missing ? { ...ownCleared, extra_json: extra } as Partial<Element> : ownCleared;
      const message = `Updated ${entry.name} from ${now.name}.${layersStayWords(now, kind)}${notHeld.length ? ` ${now.name} keeps its own ${notHeld.join(' and ')}: a preset cannot hold ${notHeld.length > 1 ? 'them' : 'it'}.` : ''}${stays.length ? ` ${now.name} keeps its own ${stays.join(' and ')}.` : ''}`;
      let fileUndo: (() => Promise<void>) | null = null;
      const toast = changeWithUndo(store, message, () => {
        store.getState().setFabricPreset(changed);
        store.getState().updateElement(now.id, cleared);
      }, { undone: () => { void fileUndo?.(); } });
      fileWrite({ ...entry, values: next }, toast, message, (undo) => { fileUndo = undo; });
      onApplied(now.id);
    };
    if (!changes.length) {
      run();
      return;
    }
    // The other elements that follow the preset and take a changed value: not those with their own value or layers for it.
    const others = Object.values(store.getState().elementsById).filter((other) => other.id !== el.id
      && fabricRowKey(other) === row && (followedPreset(other, preset)?.id ?? null) === current.id
      && changes.some((change) => !ownValueBlocks(other, change.key)));
    const info = rowInfo(row);
    const question = `Update ${current.name} from ${el.name}? ${updateChangeWords(changes)}`
      + (others.length ? ` It changes ${others.length} other ${others.length === 1 ? info.one : info.plural} too:` : '');
    askInToast(question, [{ label: 'Update', run }], {
      ...(others.length ? { link: { label: 'Show them', run: () => store.getState().setSelectedElementIds([el.id, ...others.map((other) => other.id)]) } } : {}),
    });
  };

  /** Save as preset…: the element's values (its own and those it follows) as a new preset, which it then follows. */
  const confirmSave = async () => {
    const name = (saving ?? '').trim();
    if (!name) {
      setSaving(null);
      return;
    }
    const problem = await presetNameProblem(port, name, row, preset, base);
    if (problem) {
      showNotice(problem, { error: true });
      return;
    }
    const el = latest();
    const unworked = layersProblem(el, kind);
    if (unworked) {
      showNotice(`${name} was not saved: ${unworked}.`, { error: true });
      return;
    }
    const sill = kind === 'window' ? heightOnWall(el, store.getState()) : undefined;
    const made = presetFromElement(el, kind, name, crypto.randomUUID(), presetValueFor(el, preset), sill);
    const entry = port.availability === 'available' ? { ...made, file: presetFileName(name) } : made;
    const invalid = fabricPresetProblem(withPresetAdded(preset, base, entry));
    if (invalid) {
      showNotice(`${name} was not saved: ${invalid.reason}.`, { error: true });
      return;
    }
    // The wall gives up only the values the preset holds: one it cannot hold stays the wall's own.
    const cleared = clearOwnPatch(el, kind, keysMovedToPreset(el, ownFollowedValues(el, kind)).filter((key) => key in made.values));
    const patch = { ...cleared, extra_json: { ...((cleared.extra_json ?? el.extra_json) as Record<string, unknown>), [PRESET_ID_KEY]: entry.id } } as Partial<Element>;
    const message = `${el.name} now uses the new preset ${name}.${layersStayWords(el, kind)}`;
    let fileUndo: (() => Promise<void>) | null = null;
    const toast = changeWithUndo(store, message, () => {
      store.getState().setFabricPreset(withPresetAdded(preset, base, entry));
      store.getState().updateElement(el.id, patch);
    }, { undone: () => { void fileUndo?.(); } });
    setSaving(null);
    fileWrite(entry, toast, message, (undo) => { fileUndo = undo; });
    onApplied(el.id);
  };

  return {
    entries: dwelling.listed,
    currentId: current.id,
    kindWord: rowInfo(row).one.replace(/^external /, ''),
    onChoose: choose,
    onEdit: () => openFabricPresetRow(row, current.id),
    // Naming starts afresh: an earlier toast's buttons would take the name box's room.
    onSaveAs: () => { dismissUndoToast(); setSaving(''); },
    // An own value the same as the preset's shows it too: Update then leaves it to the preset. Values from layers do not move.
    onUpdate: (keysMovedToPreset(element, ownFollowedValues(element, kind)).length || changesFrom(element).length) ? update : undefined,
    saving: saving === null ? undefined : {
      value: saving,
      onChange: setSaving,
      onConfirm: () => void confirmSave(),
      onCancel: () => setSaving(null),
    },
  };
}

/**
 * The multi-select panel's chooser: the dwelling's presets of one kind, for several elements of
 * that kind. It reads Mixed while they follow different presets; one choice sets them all in one
 * step, with Undo, and keeps each one's own values (the toast offers to clear them).
 */
export function useMultiPresetChooser(elements: readonly Element[]) {
  const store = useGeometryStoreApi();
  const rules = useTargetRules();
  useFabricPresetRulesVersion();
  const { storedPreset, unusable, defaultsPath } = useGeometryStore(useShallow((state) => ({
    storedPreset: state.fabricPreset, unusable: state.fabricPresetUnusable, defaultsPath: state.defaultsPath,
  })));
  const kinds = new Set(elements.map((element) => presetKindOf(element as unknown as Record<string, unknown>)));
  const [kind] = [...kinds];
  if (elements.length < 2 || kinds.size !== 1 || !kind || !CHOOSER_KINDS.has(kind) || !hasFabricPresetRules() || rules.constructionBands) return null;
  const family = fabricPresetFamily(rules);
  if (!family || unusable || (storedPreset && (storedPreset.family !== family || fabricPresetProblem(storedPreset)))) return null;
  const preset = storedPreset;
  const row = kind as FabricRow;
  const base: PresetBase = { name: defaultsPath ? defaultsFileLabel(defaultsPath) : 'Defaults file', family };
  const entries = rowPresets(preset, row, base);
  const ids = new Set(elements.map((element) => {
    const followed = followedPreset(element, preset);
    return followed?.missing ? null : followed?.id ?? null;
  }));
  const [only] = [...ids];
  const info = rowInfo(row);
  const choose = (id: string | null) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;
    const state = store.getState();
    // Those that follow it already stay as they are: no size or sill is copied to them again.
    const now = elements.map((element) => state.elementsById[element.id] ?? element)
      .filter((element) => { const followed = followedPreset(element, preset); return followed?.missing || (followed?.id ?? null) !== entry.id; });
    if (!now.length) return;
    // A type's first preset leaves a value it does not state to the defaults file: an own value overrides that too.
    const gives = (element: Element) => presetGives(entry, element, kind,
      (key) => store.getState().getDefaultsLookup().getDefaultValueForElementField(key, element.type, (element.type === 'BuildingElementOpaque' ? (row === 'door' ? 'external_door' : row) : undefined) as never));
    const kept = now.filter((element) => Object.keys(ownOverrides(element, kind, gives(element))).length);
    const clear = () => {
      const latest = kept.map((element) => store.getState().elementsById[element.id] ?? element);
      changeWithUndo(store, `${latest.length === 1 ? `${latest[0]!.name} now uses` : `${latest.length} ${info.plural} now use`} ${entry.name} for every value the preset holds.`, () => latest.forEach((element) => {
        store.getState().updateElement(element.id, clearOwnPatch(element, kind, Object.keys(ownOverrides(element, kind, gives(element)))), true);
      }));
    };
    const keeps = kept.length ? ` ${kept.length === 1 ? (now.length === 1 ? 'It keeps its own values' : `${kept[0]!.name} keeps its own values`) : `${kept.length} of them keep their own values`}.` : '';
    const patches = now.map((element) => ({ element, ...choosePresetPatch(element, entry, (sill) => baseForHeightOnWall(element, sill, store.getState())) }));
    // What a window or door took once, said as on one element: "1.2 × 1.5 m, sill 0.9 m".
    const one = copiedWords(patches.find((item) => Object.keys(item.copied).length)?.copied ?? {});
    // Several elements: each took it.
    const took = one && now.length > 1 ? one.replace(/^Its /, 'Each one\'s ').replace(/ its /g, ' each one\'s ').replace(/^It has /, 'Each has ').replace(/ it has /g, ' each has ') : one;
    const who = now.length === 1 ? `${now[0]!.name} now uses` : `${now.length} ${info.plural} now use`;
    changeWithUndo(store, `${who} ${entry.name}.${took ? ` ${took}` : ''}${keeps}`, () => patches.forEach(({ element, patch }) => {
      store.getState().updateElement(element.id, patch, true);
    }), kept.length ? { actions: [{ label: 'Clear own values', run: clear }] } : undefined);
  };
  return {
    entries: entries.map((entry): ChooserEntry => ({ id: entry.id, name: entry.name })),
    currentId: ids.size === 1 ? only ?? null : null,
    mixed: ids.size > 1 ? ids.size : undefined,
    kindWord: info.one,
    onChoose: choose,
    onEdit: () => openFabricPresetRow(row, ids.size === 1 ? only ?? null : null),
  };
}
