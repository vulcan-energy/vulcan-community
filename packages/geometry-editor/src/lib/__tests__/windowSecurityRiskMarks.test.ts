// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Only a security risk that the assessor picks in the field is marked as theirs: each writer of a window, and the open
// of a model an earlier editor marked.

import { describe, expect, it } from 'vitest';
import type { Element, ElementDraft } from '../../geometry/types';
import { CURRENT_VULCAN_WRITER, withWriterRow } from '../../geometry/io/openFixes';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { createGeometryStore } from '../../stores/geometryStore';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';
import { buildDormerBundleDraft, type DormerThermalOverrides } from '../dormerGeometry';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { setFabricPresetRules } from '../fabricPreset';
import { setGroundFloorRule } from '../groundFloorRule';
import { drawHemieBundle, hemieBundleHost } from '../hemieBundles';
import { moveOpeningToHost } from '../openingMove';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { openingCarry } from '../windowCarry';
import { expectModelRules } from '../windowOpenArea';
import { OLD_SECURITY_RISK_MARK } from '../windowSecurityRisk';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { registerFakeModelRules } from './fakeModelRules';

const line = (x0: number, x1: number, z: number) => [{ x: x0, y: 0, z }, { x: x1, y: 0, z }];

/** A wall on the ground floor and one over it. `draw` draws a window as the canvas does: a placeholder, then one update. */
function home() {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const state = () => store.getState();
  state().addZone({ name: 'Zone 1', floorArea: 48, height: 2.4, volume: 115 });
  const zoneId = state().zones[0]!.id;
  state().addElements(['Front', 'Upper'].map((name, z) => ({
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: line(0, 8, z), width: 8, height: 2.4, area: 19.2, base_height: 2.4 * z, pitch: 90,
  })) as unknown as ElementDraft[]);
  const named = (name: string) => Object.values(state().elementsById).find((e) => e.name === name)!;
  const draw = (name: string, wall: string, x = 1, patch: Partial<Element> = {}) => {
    const z = named(wall).coordinates[0]!.z;
    const id = state().createPlaceholderElement(zoneId, 'BuildingElementTransparent', wall);
    state().updateElement(id, { height: 1.1, base_height: 0.9 + 2.4 * z, frame_area_fraction: 0.25, ...patch, coordinates: line(x, x + 1, z), parent_element: wall } as Partial<Element>, true);
    state().updateElement(id, { name } as Partial<Element>);
    return state().elementsById[id]!;
  };
  const pick = (name: string, value: boolean) => state().updateElement(named(name).id, {
    extra_json: { ...named(name).extra_json, security_risk: value }, _windowSecurityRiskUserOverride: true } as Partial<Element>);
  /** Each window: its value, and whether it is the assessor's, as the save writes it. */
  const saved = (csv = state().generateCSV({ allowUnresolvedMigration: true })) => risks(csv);
  return { store, state, zoneId, named, draw, pick, saved };
}

const risks = (csv: string) => Object.fromEntries(parseCsvSections(csv).flatMap((section) => section.rows)
  .filter((row) => row.data.Type === 'BuildingElementTransparent')
  .map((row) => {
    const extra = JSON.parse(row.data.extra_json || '{}') as Record<string, unknown>;
    return [row.data.Name, !('security_risk' in extra) ? 'none' : `${extra.security_risk ? 'Yes' : 'No'}${extra._security_risk_chosen === true ? ', chosen' : ''}${extra[OLD_SECURITY_RISK_MARK] === true ? ', old mark' : ''}`];
  }));

describe('a window\'s security risk is the assessor\'s only when they pick it', () => {
  it('a drawn window has none, on every kind of move: the converter gives it', () => {
    const { state, named, draw, saved, store } = home();
    draw('W0', 'Front');
    draw('W1', 'Upper');
    // A preset or a tool that states a value picks nothing.
    draw('Stated', 'Front', 3, { extra_json: { security_risk: false } } as Partial<Element>);
    const none = { W0: 'none', W1: 'none', Stated: 'none' };
    expect(saved()).toEqual(none);
    moveOpeningToHost(store, named('W0').id, named('Upper'));
    expect(saved()).toEqual(none);
    state().updateElement(named('W0').id, { parent_element: 'Front', coordinates: line(1, 2, 0), base_height: 0.9 } as Partial<Element>);
    expect(saved()).toEqual(none);
    state().updateElementsFloor([named('Front').id], 1);
    expect(saved()).toEqual(none);
  });

  it('a pick stays through the same moves, and goes with a reset', () => {
    const { state, named, draw, pick, saved, store } = home();
    draw('W0', 'Front');
    pick('W0', true);
    moveOpeningToHost(store, named('W0').id, named('Upper'));
    expect(saved()).toEqual({ W0: 'Yes, chosen' });
    state().updateElement(named('W0').id, { _windowSecurityRiskUserOverride: false } as Partial<Element>);
    expect(saved()).toEqual({ W0: 'none' });
    // A window added from what is left of it is not chosen.
    const { id: _id, ...copy } = named('W0');
    state().addElement({ ...copy, name: 'Copy', coordinates: line(4, 5, 1), _windowSecurityRiskUserOverride: undefined } as ElementDraft);
    expect(saved()).toEqual({ W0: 'none', Copy: 'none' });
  });

  it('a new window, a copy, a copied storey and the next window drawn hold a mark only from a picked one', () => {
    const { state, named, draw, pick, saved } = home();
    draw('Plain', 'Front', 1);
    draw('Picked', 'Front', 5);
    pick('Picked', true);
    const { id: _id, ...plain } = named('Plain');
    state().addElement({ ...plain, name: 'Added', coordinates: line(3, 4, 0) } as ElementDraft);
    state().duplicateElement(named('Plain').id);
    state().duplicateElements([named('Plain').id, named('Picked').id]);
    const [marked, unmarked] = [true, false].map((mark) => Object.values(saved()).filter((risk) => risk === (mark ? 'Yes, chosen' : 'none')).length);
    expect([marked, unmarked]).toEqual([2, 4]);
    expect(openingCarry(named('Plain'))?.extra_json ?? {}).not.toHaveProperty('security_risk');
    draw('Next', 'Upper', 1, openingCarry(named('Plain'))!);
    draw('Next picked', 'Upper', 3, openingCarry(named('Picked'))!);
    expect(saved()).toMatchObject({ Next: 'none', 'Next picked': 'Yes, chosen' });
    const other = home();
    other.draw('Plain', 'Front', 1);
    other.draw('Picked', 'Front', 5);
    other.pick('Picked', true);
    const before = Object.keys(other.saved());
    other.state().removeElement(other.named('Upper').id);
    other.state().copyStorey(0, 1);
    expect(Object.entries(other.saved()).filter(([name]) => !before.includes(name)).map(([, risk]) => risk).sort()).toEqual(['Yes, chosen', 'none']);
  });

  it.each(['bay', 'conservatory'] as const)('a %s draws its windows with none, also when it is drawn again', (kind) => {
    const { state, named, saved } = home();
    const at = kind === 'bay' ? { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, frontWindow: { width: 1, height: 1.2 } }
      : { centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.2, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 };
    const placed = drawHemieBundle(state(), kind, named('Front') as never, at as never);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(new Set(Object.values(saved()))).toEqual(new Set(['none']));
    const anchor = state().elementsById[placed.anchorId]!;
    const again = drawHemieBundle(state(), kind, hemieBundleHost(anchor, Object.values(state().elementsById)) as never, { ...at, centre: 4 } as never, anchor);
    if ('problem' in again) throw new Error(again.problem);
    expect(new Set(Object.values(saved()))).toEqual(new Set(['none']));
  });

  it('a dormer\'s windows hold a mark only when the assessor picks one for the dormer, not from its other values', () => {
    const { state, zoneId, named } = home();
    state().addElement({ name: 'Slope', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 40, base_height: 2.4, coordinates: [[0, 0], [8, 0], [8, 5], [0, 5]].map(([x, y]) => ({ x, y, z: 1 })) } as never);
    const draft = (window: DormerThermalOverrides['window']) => buildDormerBundleDraft({
      host: named('Slope') as never, dormerType: 'Flat', windowCenterPlanPoint: { x: 4, y: 1 }, globalOrientationOffset: state().globalOrientationOffset,
      floors: state().floors, elements: Object.values(state().elementsById), thermalOverrides: { window },
    } as never)!;
    const add = (window: DormerThermalOverrides['window'], name: string) => {
      const member = draft(window).members.find((m) => m.role === 'window')!;
      const [id] = state().addElement({ name, type: member.type, zoneId, parent_element: null, ...member.updates } as ElementDraft);
      return state().elementsById[id!]!;
    };
    expect(add({ u_value: 1.4, security_risk: true }, 'A').extra_json).not.toHaveProperty('security_risk');
    expect(add({ u_value: 1.4, security_risk: true }, 'B')._windowSecurityRiskUserOverride).toBeUndefined();
    expect(add({ security_risk: true, _security_risk_chosen: true }, 'C')).toMatchObject({ _windowSecurityRiskUserOverride: true, extra_json: { security_risk: true } });
    // An earlier editor's mark shows no pick, in a new window as in a saved one.
    expect(add({ u_value: 1.4, security_risk: true, [OLD_SECURITY_RISK_MARK]: true }, 'D').extra_json).not.toHaveProperty('security_risk');
  });

});

describe('opening a model whose windows an earlier editor filled in or marked (each case and target: windowSecurityRiskOnOpen.test.ts in apps/cli)', () => {
  const rules = () => ({ storeyBuildTypes: ['flat'], arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, partyWallUByCavity: false,
    constructionBands: false, requiredMetadataRows: [], modelProfile: 'fhs' }) as const;
  const MARK = `,""${OLD_SECURITY_RISK_MARK}"":true`;
  const released = (csv: string) => withWriterRow(csv, 29).replaceAll('_security_risk_chosen', OLD_SECURITY_RISK_MARK);
  /** The file as the last release (writer 29) saved it: each window holds its storey's fill, or for `Secure` the other value, all with the release's mark; `settings` are its Metadata rows. */
  const model = (names: readonly string[], settings = '') => {
    const { state, draw, pick } = home();
    names.forEach((name, i) => {
      draw(name, /^Up/.test(name) ? 'Upper' : 'Front', 0.2 + 1.2 * i);
      pick(name, !/^(Up|Secure)/.test(name));
    });
    return released(state().generateCSV({ allowUnresolvedMigration: true })).replace(/^(Metadata[^\n]*\n)/, `$1${settings}`);
  };
  const FLAT = 'General_build_type,flat\nGeneral_storey_of_dwelling,3\n';
  const app = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...canonicalGeometrySchemaPort, targetRules: rules } });
    const { notices, upgraded } = store.getState().loadFromCSV(csv);
    return { store, upgraded, said: notices.join('\n').match(/Security risk of [^\n]*/g) ?? [], csv: store.getState().generateCSV({ allowUnresolvedMigration: true }) };
  };
  const run = (csv: string) => {
    const opened = savedCsvOnOpen(csv, rules);
    return { csv: opened.csv, said: opened.lines.filter((text) => text.startsWith('Security risk')) };
  };
  const WHY = 'The overheating result can change. If you chose it yourself, choose it again on the';

  it('names every window of a change in one line', () => {
    for (const open of [app, run]) {
      expect(open(model(['A'], FLAT)).said).toEqual([expect.stringContaining(`Security risk of A changed from Yes to No, because the window is above the ground floor of the building. ${WHY} window`)]);
      expect(open(model(['A', 'B', 'Up'], FLAT)).said).toEqual([expect.stringContaining(`Security risk of A and B changed from Yes to No, because the windows are above the ground floor of the building. ${WHY} windows`)]);
      expect(open(model(['A', 'B', 'C', 'D', 'Up'], FLAT)).said).toEqual([expect.stringContaining('Security risk of A, B, C and D changed from Yes to No,')]);
    }
  });

  it('corrects a model opened before the converter\'s rules load when they arrive, and lists it then', () => {
    const csv = model(['A', 'Up'], FLAT);
    expectModelRules();
    setGroundFloorRule(null);
    let opened: ReturnType<typeof app>;
    try {
      opened = app(csv);
      expect(opened.said).toEqual([]);
    } finally {
      registerFakeModelRules();
      setFabricPresetRules(fakeFabricPresetRules);
      expectModelRules(false);
      setFabricPresetRules(null);
    }
    const state = opened.store.getState();
    expect(state.lateLoadNotice).toContain('Security risk of A changed from Yes to No,');
    expect(risks(state.generateCSV({ allowUnresolvedMigration: true }))).toEqual({ A: 'none', Up: 'none' });
  });

  it('opens a file whose values the converter gives too with no line, and as saved', () => {
    const csv = model(['A', 'Up']).replace(/^A,.*$/m, (row) => row.replace(MARK, ''));
    expect(risks(csv)).toEqual({ A: 'Yes', Up: 'No, old mark' });
    const opened = app(withWriterRow(csv, CURRENT_VULCAN_WRITER));
    expect(risks(opened.csv)).toEqual({ A: 'none', Up: 'none' });
    expect([opened.said, opened.upgraded, opened.store.getState().lastSavedCsv === opened.csv]).toEqual([[], false, true]);
  });

  it('a value in its own column goes too', () => {
    const csv = model(['A'], FLAT).replace(/^(Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall.*),extra_json/m, '$1,security_risk,extra_json')
      .replace(/^(A,.*),"\{""security_risk"":true,""_window_security_risk_user_override"":true/m, '$1,TRUE,"{""note"":1')
      .replace(/^(A,.*),"\{(.*?)""security_risk"":true/m, '$1,TRUE,"{$2""note"":1').replaceAll(MARK, '');
    expect(csv).toMatch(/^A,.*,TRUE,/m);
    const opened = run(csv);
    expect(opened.said).toHaveLength(1);
    expect(opened.csv).not.toMatch(/^A,.*,TRUE,/m);
    expect(run(opened.csv)).toEqual({ csv: opened.csv, said: [] });
  });

  it('a home or a wall moved to another storey after the open lists nothing at the next open', () => {
    const { store } = app(model(['A', 'Up'], FLAT.replace('3', '1')));
    store.getState().updateElementsFloor([Object.values(store.getState().elementsById).find((e) => e.name === 'Front')!.id], 2);
    store.getState().setComplianceSettings({ storey_of_dwelling: 3 });
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(saved).toContain('General_storey_of_dwelling,3');
    for (const open of [app, run]) expect(open(saved).said).toEqual([]);
  });

  it('a pick made after the open stays through save, open, a run, copy, duplicate, mirror and a switch of target and back, and no other window takes a mark', () => {
    let rulesNow: unknown = rules();
    // A pick saved with the old mark is asked for again.
    const { store, said } = app(model(['A', 'B', 'Up'], FLAT));
    expect(said).toEqual([expect.stringContaining(WHY)]);
    const state = () => store.getState();
    const id = (name: string) => Object.values(state().elementsById).find((e) => e.name === name)!.id;
    expect(risks(state().generateCSV({ allowUnresolvedMigration: true }))).toEqual({ A: 'none', B: 'none', Up: 'none' });
    // Yes on F1 is also the value that an earlier editor filled in: a pick all the same.
    state().updateElement(id('A'), { extra_json: { ...state().elementsById[id('A')]!.extra_json, security_risk: true }, _windowSecurityRiskUserOverride: true } as Partial<Element>);
    const picks = { A: 'Yes, chosen', B: 'none', Up: 'none' };
    // The save stamps this writer once the converter's rules are here, which this test does not load.
    const saved = withWriterRow(state().generateCSV({ allowUnresolvedMigration: true }), CURRENT_VULCAN_WRITER);
    for (const open of [app, run]) {
      const again = open(saved);
      expect(again.said).toEqual([]);
      expect(risks(again.csv)).toEqual(picks);
    }
    expect(run(saved).csv).toBe(saved);
    // Another target, saved and opened there, and back.
    const switched = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => rulesNow } as never });
    let csv = saved;
    for (const other of [{ ...rules(), modelProfile: 'epc', constructionBands: true, requiredMetadataRows: ['IsExistingBuilding'] }, { ...rules(), modelProfile: 'core' }, rules()]) {
      rulesNow = other;
      expect(switched.getState().loadFromCSV(csv).notices.join()).not.toContain('Security risk of');
      csv = switched.getState().generateCSV({ allowUnresolvedMigration: true });
      expect(risks(csv)).toEqual(picks);
    }
    state().mirrorSelectedElements(state().elementIds, 'left-right');
    expect(risks(state().generateCSV({ allowUnresolvedMigration: true }))).toEqual(picks);
    state().duplicateElements([id('A'), id('B')]);
    expect(Object.values(risks(state().generateCSV({ allowUnresolvedMigration: true }))).sort()).toEqual(['Yes, chosen', 'Yes, chosen', 'none', 'none', 'none']);
  });

  it('an existing building\'s window in a roof takes No on any storey, and the line says so', () => {
    const csv = model(['A']);
    const existing = () => ({ ...rules(), modelProfile: 'epc', constructionBands: true, requiredMetadataRows: ['IsExistingBuilding'] }) as never;
    expect(savedCsvOnOpen(csv, existing).lines).toEqual([]);
    const inRoof = csv.replace(/^(A,Zone 1,BuildingElementTransparent,[^,]*),[^,]*,/m, '$1,40,');
    expect(inRoof).not.toBe(csv);
    expect(savedCsvOnOpen(inRoof, existing).lines).toEqual([expect.stringContaining('Security risk of A changed from Yes to No, because the window is in a roof.')]);
  });

  it.each([false, true])('a dormer\'s other window keeps its own pick, and the dormer its value only if it is a pick (%s), so drawing it again brings back no default', (dormerPick) => {
    const { state, draw, pick, named } = home();
    const window = { u_value: 1.4, security_risk: false, [dormerPick ? '_security_risk_chosen' : OLD_SECURITY_RISK_MARK]: true };
    ['Default', 'Picked'].forEach((name, i) => {
      draw(name, 'Upper', 0.2 + 1.2 * i);
      pick(name, i === 1);
      state().updateElement(named(name).id, { extra_json: { ...named(name).extra_json, dormer_bundle: { kind: 'dormer', role: 'window', bundle_id: 'd1', thermal_overrides: { window } } } } as Partial<Element>);
    });
    const csv = withWriterRow(state().generateCSV({ allowUnresolvedMigration: true }), 29).replace(/^Default,.*$/m, (row) => row.replace('""_security_risk_chosen"":true,""dormer', `""${OLD_SECURITY_RISK_MARK}"":true,""dormer`).replace(/(""dormer_bundle.*),""_security_risk_chosen"":true\}"$/, `$1${MARK}}"`));
    expect(risks(csv)).toEqual({ Default: 'No, old mark', Picked: 'Yes, chosen' });
    const kept = dormerPick ? window : { u_value: 1.4 };
    const opened = app(csv);
    expect(risks(opened.csv)).toEqual({ Default: 'none', Picked: 'Yes, chosen' });
    expect(parseCsvSections(opened.csv).flatMap((section) => section.rows).filter((row) => row.data.Type === 'BuildingElementTransparent')
      .map((row) => JSON.parse(row.data.extra_json!).dormer_bundle.thermal_overrides.window)).toEqual([kept, kept]);
    // The window takes the No it had: nothing to list, and a run leaves the file as it is.
    expect(opened.said).toEqual([]);
    expect(run(csv)).toEqual({ csv, said: [] });
  });
});
