// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';

vi.mock('../undoToast', () => ({ showNotice: vi.fn() }));
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawHemieBundle, getHemieBundle, getHemieBundleMembers, type BayParameters, type ConservatoryParameters } from '../hemieBundles';
import { getSelectedVertexGuidance, getVertexGuidanceChips } from '../drawModeTooltipPill';
import { getSmartLabelPillTexts } from '../labelUtils';
import { buildSemiDetachedWithDormer } from '../../geometry/__fixtures__/semiDetachedWithDormer';
import { glazingBand, isGlassOfSelectedPart, isWholePartSelected, partLabelElement, partLabelOwner, partsOnPlan, wholeSelectedPartKeys } from '../partCanvas';

/** A store holding one south wall, west to east. */
const wallStore = () => {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  s.getState().addElements([{
    id: 'h', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: s.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  return { s, wall: Object.values(s.getState().elementsById)[0] as BuildingElementOpaque };
};

const BOX: BayParameters = { centre: 3, openingWidth: 2, depth: 0.6, frontWindow: {} };
const CANTED: BayParameters = { ...BOX, frontWidth: 0.8, leftWindow: {}, rightWindow: {} };
const CONSERVATORY: ConservatoryParameters = {
  centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
};

const placed = (kind: 'bay' | 'conservatory', parameters: BayParameters | ConservatoryParameters) => {
  const { s, wall } = wallStore();
  const drawn = drawHemieBundle(s.getState(), kind, wall, parameters);
  if ('problem' in drawn) throw new Error(drawn.problem);
  const elementsById = s.getState().elementsById;
  const members = getHemieBundleMembers(Object.values(elementsById), getHemieBundle(elementsById[drawn.anchorId])!.bundle_id);
  return { elementsById, members, anchorId: drawn.anchorId };
};

const PARTS = [['box bay', 'bay', BOX], ['canted bay', 'bay', CANTED], ['conservatory', 'conservatory', CONSERVATORY]] as const;

describe('a part on the plan', () => {
  it.each(PARTS)('%s: its members meet their wall by construction, so none shows an unsnapped vertex', (_name, kind, parameters) => {
    const { elementsById, members } = placed(kind, parameters);
    for (const member of members) {
      const chips = getVertexGuidanceChips(member, getSelectedVertexGuidance(member, elementsById, []), (p) => p, null);
      expect([member.name, chips.map((chip) => chip.text)]).toEqual([member.name, []]);
    }
  });

  it.each(PARTS)('%s: one label, on its front, named for the part, while the part is shown or selected whole', (_name, kind, parameters) => {
    const { elementsById, members, anchorId } = placed(kind, parameters);
    const parts = partsOnPlan(Object.values(elementsById));
    for (const selected of [[], members.map((m) => m.id)]) {
      expect(members.filter((m) => partLabelOwner(m, parts, null, selected) !== 'none').map((m) => m.id)).toEqual([anchorId]);
      expect(partLabelOwner(elementsById[anchorId]!, parts, null, selected)).toBe('part');
    }
    const [part] = [...parts.values()];
    expect(partLabelElement(part!).name).toBe(kind === 'bay' ? 'Bay 1' : 'Conservatory 1');
  });

  it('a member opened on its own keeps its own label; the rest of the part keeps one label', () => {
    const { elementsById, members, anchorId } = placed('bay', CANTED);
    const parts = partsOnPlan(Object.values(elementsById));
    const side = members.find((m) => getHemieBundle(m)!.role === 'left-wall')!;
    expect(partLabelOwner(side, parts, null, [side.id])).toBe('own');
    expect(members.filter((m) => m.id !== side.id && partLabelOwner(m, parts, null, [side.id]) !== 'none').map((m) => m.id)).toEqual([anchorId]);
    // The front opened on its own is that wall, not the part.
    expect(partLabelOwner(elementsById[anchorId]!, parts, null, [anchorId])).toBe('own');
  });

  it('an element outside any part keeps its own label', () => {
    const { elementsById } = placed('bay', BOX);
    const wall = Object.values(elementsById).find((e) => !getHemieBundle(e)) as Element;
    expect(partLabelOwner(wall, partsOnPlan(Object.values(elementsById)), null, [])).toBe('own');
  });
});

describe('glazing on the plan', () => {
  it('draws a pale band under glazing only, wider than its line', () => {
    expect(glazingBand({ type: 'BuildingElementTransparent' } as Element)).toEqual({ width: 12, opacity: 0.35 });
    expect(glazingBand({ type: 'BuildingElementOpaque' } as Element)).toBeNull();
  });
});

/** A dormer by hand: a front wall, its window and a cheek, each tagged with the dormer's bundle. */
const dormerElements = (): Element[] => {
  const tag = (role: string) => ({ dormer_bundle: { kind: 'dormer', bundle_id: 'd1', host_element_name: 'Roof', role, bundle_name: 'Dormer 1' } });
  const at = (id: string, type: string, role: string) => ({
    id, name: id, type, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], pitch: 90, extra_json: tag(role),
  }) as unknown as Element;
  return [
    at('d-front', 'BuildingElementOpaque', 'front-wall-anchor'),
    at('d-window', 'BuildingElementTransparent', 'window'),
    at('d-cheek', 'BuildingElementOpaque', 'left-cheek-wall'),
  ];
};

describe('a part selected whole', () => {
  it('is every member selected, or the dormer as the selection; the front alone or with a stranger is not', () => {
    const { elementsById, members, anchorId } = placed('bay', CANTED);
    const [part] = [...partsOnPlan(Object.values(elementsById)).values()];
    expect(isWholePartSelected(part!, null, members.map((m) => m.id))).toBe(true);
    expect(isWholePartSelected(part!, null, [anchorId])).toBe(false);
    expect(isWholePartSelected(part!, null, [anchorId, 'stranger'])).toBe(false);

    const dormer = [...partsOnPlan(dormerElements()).values()][0]!;
    expect(isWholePartSelected(dormer, { type: 'dormer', id: 'd1' }, [])).toBe(true);
    expect(isWholePartSelected(dormer, { type: 'dormer', id: 'other' }, [])).toBe(false);
  });

  it('keeps the glass colour for the glazing of a whole selected bay, conservatory or dormer only', () => {
    for (const [kind, parameters] of [['bay', CANTED], ['conservatory', CONSERVATORY]] as const) {
      const { elementsById, members } = placed(kind, parameters);
      const parts = partsOnPlan(Object.values(elementsById));
      const whole = wholeSelectedPartKeys(parts, null, members.map((m) => m.id));
      const none = wholeSelectedPartKeys(parts, null, [members[0]!.id]);
      for (const member of members) {
        expect([member.name, isGlassOfSelectedPart(member, whole, undefined)]).toEqual([member.name, member.type === 'BuildingElementTransparent']);
        expect(isGlassOfSelectedPart(member, none, undefined)).toBe(false);
      }
    }
    const dormer = dormerElements();
    const keys = wholeSelectedPartKeys(partsOnPlan(dormer), { type: 'dormer', id: 'd1' }, []);
    expect(dormer.map((e) => isGlassOfSelectedPart(e, keys, undefined))).toEqual([false, true, false]);
    // A window opened on its own is selected, not glass.
    expect(isGlassOfSelectedPart(dormer[1]!, keys, 'd-window')).toBe(false);
  });
});

describe('a part label on the storey shown', () => {
  it('sits on the first member of that storey when the front is on another', () => {
    const { elementsById, members, anchorId } = placed('bay', CANTED);
    const parts = partsOnPlan(Object.values(elementsById));
    const upstairs = (e: Element) => e.id !== anchorId;
    const carriers = members.filter((m) => partLabelOwner(m, parts, null, [], upstairs) === 'part');
    expect(carriers.map((m) => m.id)).toEqual([members.find(upstairs)!.id]);
  });
});

describe('a part label with no floor', () => {
  it('reads the part name only: no pills, no NaN, no wall details', () => {
    const { elementsById } = placed('bay', BOX);
    const floorless = Object.values(elementsById).filter((e) => getHemieBundle(e)?.role !== 'floor');
    const [bay] = [...partsOnPlan(floorless).values()];
    const dormer = [...partsOnPlan(dormerElements()).values()][0]!;
    for (const part of [bay!, dormer]) {
      const label = partLabelElement(part);
      expect(label.coordinates).toEqual([]);
      expect(getSmartLabelPillTexts(label, { showLineDimensions: true })).toEqual([]);
    }
  });
});

describe('unsnapped vertices on parts', () => {
  it('a bay side moved off its wall shows the chip again', () => {
    const { elementsById, members } = placed('bay', BOX);
    const side = members.find((m) => getHemieBundle(m)!.role === 'left-wall')!;
    const moved = { ...side, coordinates: [{ x: 1.2, y: 0.4, z: 0 }, side.coordinates![1]!] } as Element;
    const chips = getVertexGuidanceChips(moved, getSelectedVertexGuidance(moved, elementsById, []), (p) => p, null);
    expect(chips.length).toBeGreaterThan(0);
  });

  it.each(['flat', 'mono-pitch', 'gable-front', 'hip'] as const)('a %s dormer as built meets itself at every vertex; a vertex moved off does not', (dormerType) => {
    const { elements } = buildSemiDetachedWithDormer(dormerType);
    const byId = Object.fromEntries(elements.map((e) => [e.id, e]));
    const members = elements.filter((e) => e.id.startsWith('dormer-'));
    for (const member of members) {
      const all = (member.coordinates ?? []).map((_, i) => i);
      expect([...getSelectedVertexGuidance(member, byId, []).snapped].sort(), member.name).toEqual(all);
    }
    const roof = members.find((e) => (e.coordinates?.length ?? 0) >= 3)!;
    const moved = { ...roof, coordinates: roof.coordinates!.map((p, i) => (i === 0 ? { ...p, x: p.x + 0.5, y: p.y + 0.5 } : p)) } as Element;
    expect(getSelectedVertexGuidance(moved, { ...byId, [moved.id]: moved }, []).snapped.has(0)).toBe(false);
  });

  it('a dormer member shows no chip: it stands on the roof, not on a wall in the plan', () => {
    const dormer = dormerElements();
    const byId = Object.fromEntries(dormer.map((e) => [e.id, e]));
    for (const member of dormer) {
      expect(getVertexGuidanceChips(member, getSelectedVertexGuidance(member, byId, []), (p) => p, null)).toEqual([]);
    }
  });
});
