// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../../geometry/types';
import type { RoofEdgeType } from '../../../lib/fitRoof';
import { drawRoofPart, fitRoofPart, roofFaultIssue, roofPartPreview, roofParameters, roofRoom, roomSection, type RoofParameters } from '../../../lib/roofPart';
import { storeyOutline } from '../../../lib/__tests__/drawnOutline';
import { createGeometryStore } from '../../../stores/geometryStore';
import { CHIP_MAX_WIDTH, chipBox, placeChip, RoofPartChips } from '../RoofPartChips';
import { currentChoicePreview, setChoicePreview } from '../../../lib/choicePreview';
import { registerFakeFabricPresets } from '../../../lib/__tests__/fakeFabricPresets';
import { asOlderWriter } from '../../../lib/__tests__/olderWriter';
import { ChoicePreviewNotice } from '../ChoicePreviewGhost';
import { choicePreviewPrimitives } from '../choicePreviewPalette';
import { useChoiceSlot } from '../../../lib/useChoicePreview';

// The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
registerFakeFabricPresets();

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number]) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;

describe('roof part chips', () => {
  it('the ridge chip reads the ridge the section shows, with a room in the roof lowered under the eaves', () => {
    // 8 × 7, gable ended; set in 4.0 / 2.4 / 1.0 / 1.0: the room's slope sits 0.4 m below the fitted roof.
    const walls = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 7]), wall('Rear', [8, 7], [0, 7]), wall('West', [0, 7], [0, 0])];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const at = { x: 4, y: 3.5 };
    const p = { level: 0, at, use: 'room', edges: { East: 'gable', West: 'gable' }, roomWalls: 'set-in', roomWidth: 4, maxCeilingHeight: 2.4, ceilingWidth: 1, kneeWallHeight: 1 } as RoofParameters;
    const placed = drawRoofPart(store.getState(), p);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    const anchor = elementsById[placed.anchorId];
    render(<RoofPartChips anchor={anchor} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={() => true} preview={() => null} />);
    const outline = storeyOutline(Object.values(elementsById), 0, at)!;
    const fit = fitRoofPart(outline, roofParameters(anchor)!);
    if ('problem' in fit) throw new Error(fit.problem);
    const room = roofRoom(outline, roofParameters(anchor)!, fit);
    if (!room || 'problem' in room) throw new Error('no room');
    expect(room.shift).toBeLessThan(-0.1);
    const section = outline.eaves + Math.max(...roomSection(room, fit.section.points).map((q) => q.z));
    expect(screen.getByText(/^ridge /).textContent).toBe(`ridge at ${section.toFixed(2)} m`);
    expect(section.toFixed(2)).not.toBe((outline.eaves + fit.ridge.height).toFixed(2));
  });

  describe('walls in line', () => {
    const party = { ...wall('Party', [0, 6], [0, 0]), type: 'BuildingElementPartyWall' } as Element;
    /** The roof's chips over `walls`, and a click on one, drawn as the canvas draws it. */
    const shown = (walls: Element[], edges: RoofParameters['edges'], rest: Partial<RoofParameters> = {}) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 5, y: 3 }, edges, ...rest } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      let id = placed.anchorId;
      const view = () => {
        const elementsById = store.getState().elementsById;
        return <RoofPartChips anchor={elementsById[id]} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} preview={() => ({ elements: [], replaces: [], base: elementsById })}
          commit={(next) => {
            const anchor = store.getState().elementsById[id];
            const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...next }, anchor);
            if ('problem' in drawn) throw new Error(drawn.problem);
            id = drawn.anchorId;
            return true;
          }} />;
      };
      const { rerender, container } = render(view());
      return {
        stored: () => roofParameters(store.getState().elementsById[id])!.edges,
        chips: () => [...container.querySelectorAll('.roof-chip')].map((c) => c.textContent!.replace(' (hip)', '')).filter((t) => / · /.test(t)).sort(),
        click: (text: string) => { fireEvent.click([...container.querySelectorAll('button.roof-chip')].find((c) => c.textContent === text)!); rerender(view()); },
      };
    };

    it('an extension\'s side in line with a party wall has its own chip, and its clicks reach eaves', () => {
      const { chips, click } = shown([wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Rear', [10, 6], [4, 6]), wall('Ext East', [4, 6], [4, 9]), wall('Ext Rear', [4, 9], [0, 9]), wall('Ext West', [0, 9], [0, 6]), party],
        { East: 'gable', 'Ext Rear': 'gable' });
      const others = ['East · gable', 'Ext East · eaves', 'Ext Rear · gable', 'Front · eaves', 'Party · gable', 'Rear · eaves'];
      expect(chips()).toEqual([...others, 'Ext West · gable'].sort());
      for (const now of ['gable', 'half-hip', 'abuts']) click(`Ext West · ${now}`);
      expect(chips()).toEqual([...others, 'Ext West · eaves'].sort());
    });

    it('two walls in line under one wing have one chip, and a click sets both', () => {
      const { chips, click, stored } = shown([wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Ext East', [10, 6], [10, 9]), wall('Rear', [10, 9], [0, 9]), wall('West', [0, 9], [0, 0])], { East: 'gable', 'Ext East': 'gable' });
      expect(chips()).toEqual(['East, Ext East · gable', 'Front · eaves', 'Rear · eaves', 'West · eaves']);
      act(() => fireEvent.focus(screen.getByText(/^East, Ext East ·/).closest('button')!));
      expect(currentChoicePreview()?.label).toBe('East, Ext East to half-hip. The roof becomes Half-hip');
      click('East, Ext East · gable');
      expect(chips()).toEqual(['East, Ext East · half-hip', 'Front · eaves', 'Rear · eaves', 'West · eaves']);
      expect(stored()).toMatchObject({ East: 'half-hip', 'Ext East': 'half-hip' });
    });

    it('a chip that names long walls is no wider than the limit, with every name in its title and accessible name', () => {
      const [a, b, c] = ['Main house east wall', 'Rear extension east wall', 'Utility room east wall'];
      shown([wall('Front', [0, 0], [10, 0]), wall(a, [10, 0], [10, 5]), wall(b, [10, 5], [10, 7.5]), wall(c, [10, 7.5], [10, 9]), wall('Rear', [10, 9], [0, 9]), wall('West', [0, 9], [0, 0])], { [a]: 'gable', [b]: 'gable', [c]: 'gable' });
      const full = `${a}, ${b}, ${c} · gable`;
      const chip = screen.getByRole('button', { name: full });
      expect(chip.title).toBe(full);
      expect(chip.style.maxWidth).toBe(`${CHIP_MAX_WIDTH}px`);
      expect(chipBox(full).width).toBe(CHIP_MAX_WIDTH);
      // A short name needs no title.
      expect(screen.getByRole('button', { name: /^Front/ }).title).toBe('');
    });

    it('a line with a party wall under one wing has one chip, the party gable, and no click', () => {
      const across = [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 9]), wall('Rear', [10, 9], [0, 9]), wall('Ext West', [0, 9], [0, 6]), party];
      const { chips } = shown(across, { East: 'gable', 'Ext West': 'eaves' });
      expect(chips()).toEqual(['East · gable', 'Front · eaves', 'Party · gable', 'Rear · eaves']);
      expect(screen.getByText(/^Party ·/).closest('button')).toBeNull();
    });
  });

  it('a mono roof over a stepped plan has no Junction chip: it is one wing', () => {
    const walls = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 4]), wall('Rear a', [8, 4], [5, 4]), wall('Step', [5, 4], [5, 4.5]), wall('Rear b', [5, 4.5], [0, 4.5]), wall('West', [0, 4.5], [0, 0])];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2 }, edges: { East: 'gable', 'Rear a': 'gable', Step: 'gable', 'Rear b': 'gable', West: 'gable' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={() => true} preview={() => null} />);
    expect(screen.queryByText(/^Junction:/)).toBeNull();
    expect(screen.getByText(/^Front ·/)).toBeTruthy();
  });

  it('a hipped bay the fit draws the same roof for on every cut the check passes: no Junction chip', () => {
    // A hipped 8 × 6.6 house with a bay turned 45° on its east end: of its four cuts, three give roofs the check passes, and
    // those are within 0.3 m of each other everywhere; the fourth drops eaves inside the house. The chip would offer the same
    // roof or a faulty one. (The chip's text on a cut that is not the first: the gabled bay below.)
    const plan: Array<[number, number]> = [[0, 0], [8, 0], [8, 3.6], [9.97, 3.95], [9.45, 6.9], [7.74, 6.6], [0, 6.6]];
    const walls = plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!));
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, pitchChoice: 45 } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={() => true} preview={() => null} />);
    expect(screen.queryByText(/^Junction:/)).toBeNull();
    expect(screen.getByText(/^W0 ·/)).toBeTruthy();
  });

  it('a bay at 45° on a gabled house: each junction that keeps the main part whole says the main part runs through', () => {
    // Junction 1 is the house's parts, cut on the bay's wall line; junction 0 cuts across the bay. Neither cuts the main part.
    const plan: Array<[number, number]> = [[0, 0], [10, 0], [12.12, 2.12], [10, 4.24], [10, 6.6], [0, 6.6]];
    for (const junction of [0, 1]) {
      const walls = plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!));
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 5, y: 3 }, pitchChoice: 45, junction, edges: { W2: 'gable', W3: 'gable', W5: 'gable' } } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const elementsById = store.getState().elementsById;
      const { unmount } = render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={() => true} preview={() => null} />);
      expect(screen.getByText(/^Junction:/).parentElement!.textContent).toBe('Junction: main runs through');
      unmount();
    }
  });

  describe('the Junction chip shows only where two valid roofs differ by more than a step', () => {
    /** A store with one zone and walls W0, W1, ... round `plan`, and a roof part over them. */
    const roofed = (plan: Array<[number, number]>, rest: Partial<RoofParameters>) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements(plan.map((q, i) => ({ ...wall(`W${i}`, q, plan[(i + 1) % plan.length]!), id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, pitchChoice: 45, ...rest } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      return store;
    };
    const anchorOf = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
    /** The Junction chip's text on the roof's chips, or null with none. */
    const junctionChip = (store: ReturnType<typeof createGeometryStore>) => {
      const elementsById = store.getState().elementsById;
      const { unmount } = render(<RoofPartChips anchor={anchorOf(store)} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={() => true} preview={() => null} />);
      const text = screen.queryByText(/^Junction:/)?.parentElement?.textContent ?? null;
      unmount();
      return text;
    };
    /** The roof's planes, each its corners to the centimetre, in order. */
    const planes = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementOpaque' && (e as { pitch?: number }).pitch !== 90)
      .map((e) => e.coordinates.map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)}`).join(' ')).sort();
    // An 10 × 6.6 m house with gable ends and a 2 × 3 m gabled wing off its east end: one cut keeps the main roof whole
    // and gives the wing its own ridge; the other runs the wing's slope into the main roof and drops its eaves inside the
    // house, which the check faults. One valid roof: the chip offers nothing.
    const stepped: Array<[number, number]> = [[0, 0], [10, 0], [10, 3], [8, 3], [8, 6.6], [0, 6.6]];
    const steppedEdges = { W1: 'gable', W3: 'gable', W5: 'gable' } as RoofParameters['edges'];
    // A gabled house with a bay turned 45° on its east end: the cut across the bay and the cut on its wall line both
    // give valid roofs, more than 0.3 m apart over the bay. Two roofs: the chip is the choice.
    const bay: Array<[number, number]> = [[0, 0], [10, 0], [12.12, 2.12], [10, 4.24], [10, 6.6], [0, 6.6]];
    const bayEdges = { W2: 'gable', W3: 'gable', W5: 'gable' } as RoofParameters['edges'];

    it('one valid roof: no chip', () => {
      expect(junctionChip(roofed(stepped, { edges: steppedEdges }))).toBeNull();
    });

    it('two valid roofs that differ: the chip, and its click draws the other', () => {
      const store = roofed(bay, { edges: bayEdges });
      expect(junctionChip(store)).toMatch(/^Junction: /);
      const before = planes(store);
      const fit = roofParameters(anchorOf(store))!;
      const drawn = drawRoofPart(store.getState(), { ...fit, junction: 0 }, anchorOf(store));
      if ('problem' in drawn) throw new Error(drawn.problem);
      expect(planes(store)).not.toEqual(before);
      expect(junctionChip(store)).toMatch(/^Junction: /);
    });

    it('a saved Junction that draws the valid roof keeps its roof on open, with no chip', () => {
      // The cut that gives the wing its own ridge, saved by number: no chip, and on open the same roof and number.
      const store = roofed(stepped, { edges: steppedEdges, junction: 0 });
      expect(junctionChip(store)).toBeNull();
      const opened = createGeometryStore();
      opened.getState().loadFromCSV(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
      expect(roofParameters(anchorOf(opened))!.junction).toBe(0);
      expect(planes(opened)).toEqual(planes(store));
      expect(junctionChip(opened)).toBeNull();
    });

    it('a saved Junction that draws a roof the check faults keeps its roof on open, and shows the chip, which reaches the valid roof', () => {
      const store = roofed(stepped, { edges: steppedEdges, junction: 1 });
      const faulty = planes(store);
      const opened = createGeometryStore();
      opened.getState().loadFromCSV(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
      expect(roofParameters(anchorOf(opened))!.junction).toBe(1);
      expect(planes(opened)).toEqual(faulty);
      expect(junctionChip(opened)).toMatch(/^Junction: /);
      // Its click draws junction 0: the valid roof, the one the fit draws with no Junction saved.
      const drawn = drawRoofPart(opened.getState(), { ...roofParameters(anchorOf(opened))!, junction: 0 }, anchorOf(opened));
      if ('problem' in drawn) throw new Error(drawn.problem);
      expect(planes(opened)).toEqual(planes(roofed(stepped, { edges: steppedEdges })));
    });
  });

  it('a chip previews what its click draws, and the preview goes when the pointer leaves', () => {
    const walls = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('Rear', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0])];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, edges: { East: 'gable', West: 'gable' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    const anchor = elementsById[placed.anchorId];
    const committed: Array<Partial<RoofParameters>> = [];
    const previewed: Array<Partial<RoofParameters>> = [];
    const clickedAt: Array<{ x: number; y: number; width: number; height: number }> = [];
    render(<RoofPartChips anchor={anchor} elementsById={elementsById} basis={store.getState()} toScreen={(q) => q} commit={(next, at) => { committed.push(next); clickedAt.push(at); return true; }}
      preview={(next) => { previewed.push(next); return roofPartPreview(store.getState(), { ...roofParameters(anchor)!, ...next }, anchor); }} />);
    const front = screen.getByText(/^Front ·/).closest('button')!;
    render(<ChoicePreviewNotice elementsById={elementsById} />);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.pointerEnter(front);
    const shown = currentChoicePreview();
    expect(shown?.elements.length).toBeGreaterThan(0);
    expect(shown?.base).toBe(store.getState().elementsById);
    // The views say it is a preview, and of what.
    // Three gable ends make a mono roof: the note names the shape, as the Shape field does.
    expect(screen.getByRole('status').textContent).toBe('Preview: Front to gable. The roof becomes Mono. Click to apply.');
    // The 3D ghost draws the roof planes the click redraws, not only the walls.
    const ghost = choicePreviewPrimitives(shown!, elementsById, { floors: [] });
    expect(ghost.filter((g) => 'isRoofPlane' in g && g.isRoofPlane).length).toBeGreaterThan(0);
    fireEvent.pointerLeave(front);
    expect(currentChoicePreview()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(front);
    expect(committed).toEqual([previewed[0]]);
    // A refusal shows beside the chip clicked, not at a fixed corner under the page header.
    // The chip's box on screen, centred on its point: the refusal shows beside it.
    expect(clickedAt.map((b) => [b.x + b.width / 2, b.y + b.height / 2, b.height])).toEqual([[parseFloat(front.style.left), parseFloat(front.style.top), 20]]);
    expect(currentChoicePreview()).toBeNull();
  });

  // The East wall's chip lands under the Elements panel, and the Front chip under the page header:
  // each moves to where it can be clicked, beside the panel and inside the canvas.
  it('places each chip clear of the panels over the canvas, inside the canvas below the page header', () => {
    const walls = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('Rear', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0])];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, edges: { East: 'gable', West: 'gable' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    // 100 px a metre, the plan's y up; the Front wall at y = 600 px, East at x = 900 px.
    const toScreen = (q: { x: number; y: number }) => ({ x: 100 + 100 * q.x, y: 600 - 100 * q.y });
    const panel = { x: 880, y: 0, width: 400, height: 800 };
    render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={toScreen}
      panels={[panel]} visible={{ top: 120, width: 1280, height: 800 }} commit={() => true} preview={() => null} />);
    // `left` and `top` are the chip's centre (`.roof-chip` is translated -50%): its box is around them.
    const box = (text: RegExp) => {
      const chip = screen.getByText(text).closest('.roof-chip') as HTMLElement;
      const { width, height } = chipBox(chip.textContent!);
      return { left: parseFloat(chip.style.left) - width / 2, right: parseFloat(chip.style.left) + width / 2, top: parseFloat(chip.style.top) - height / 2 };
    };
    // East's chip (outside the East wall, at 916 px) moves left of the panel, all of it.
    expect(box(/^East ·/).right).toBeLessThanOrEqual(panel.x);
    // Rear (y = 6 m, 0 px) sits below the page header, all of it.
    expect(box(/^Rear ·/).top).toBeGreaterThanOrEqual(120);
  });

  // A wall shorter than a chip puts its chip on its neighbour's: each chip moves clear of the chips before it. Here each
  // corner of a 3 × 2 plan is cut 0.21 m each way (a wall 0.297 m long, which the outline keeps: the corner of its
  // neighbours is off the walls), at 40 px a metre.
  it('no chip lies over another, so each can be clicked', () => {
    const c = 0.21;
    const corners: Array<[number, number]> = [[c, 0], [3 - c, 0], [3, c], [3, 2 - c], [3 - c, 2], [c, 2], [0, 2 - c], [0, c]];
    const at = [1.5, 1];
    const walls = corners.map((a, i) => wall(`W${i + 1}`, a, corners[(i + 1) % corners.length]!));
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: at[0], y: at[1] } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    // As drawn at 40 px/m; zoomed out to 12 px/m, where each chip is longer than its wall; and panned half off the canvas
    // with a panel over its top left, where a chip whose point is off the canvas is not drawn.
    for (const { scale, left, panels, shown } of [
      { scale: 40, left: 300, panels: [], shown: corners.length },
      { scale: 12, left: 300, panels: [], shown: corners.length },
      { scale: 40, left: -60, panels: [{ x: 0, y: 380, width: 60, height: 60 }], shown: 4 },
    ]) {
      const toScreen = (q: { x: number; y: number }) => ({ x: left + scale * q.x, y: 500 - scale * q.y });
      const { container, unmount } = render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={toScreen}
        panels={panels} visible={{ top: 0, width: 1280, height: 900 }} commit={() => true} preview={() => null} />);
      const boxes = [...container.querySelectorAll<HTMLElement>('.roof-chip')].map((chip) => {
        const { width, height } = chipBox(chip.textContent!);
        return { text: chip.textContent!, x: parseFloat(chip.style.left) - width / 2, y: parseFloat(chip.style.top) - height / 2, width, height };
      });
      const what = `${scale} px/m from ${left} px`;
      // Every wall keeps its own edge, and so its chip, where its point is on the canvas: by hand, panned to -60 px,
      // W2, W3, W4 and W5 (a point is 0.3 along its edge; on the canvas from x 1.5 m: W1's at 0.98 m, W5's at 2.02 m).
      expect(boxes.filter((b) => b.text.startsWith('W')), what).toHaveLength(shown);
      for (const [i, a] of boxes.entries()) {
        for (const b of [...boxes.slice(i + 1), ...panels.map((q) => ({ ...q, text: 'panel' }))]) {
          const over = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
          expect(over, `${what}: ${a.text} over ${b.text}`).toBe(false);
        }
      }
      unmount();
    }
  });

  // A front stepped back 0.5 m every metre, four times, zoomed far out: the front chips' points are within a few px and
  // push the same way, past the places 5 chips out. Each finds a free place, and a chip moved off its point has a line
  // from its point to its middle.
  it('far out, chips that push the same way each find a free place, and a chip moved off its point has a line to it', () => {
    const plan: Array<[number, number]> = [[0, 0], [1, 0]];
    for (let k = 1; k < 4; k += 1) plan.push([k, 0.5 * k], [k + 1, 0.5 * k]);
    plan.push([4, 5], [0, 5]);
    const walls = plan.map((a, i) => wall(`W${i + 1}`, a, plan[(i + 1) % plan.length]!));
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 1, y: 4 } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const elementsById = store.getState().elementsById;
    for (const scale of [0.5, 2]) {
      const toScreen = (q: { x: number; y: number }) => ({ x: 600 + scale * q.x, y: 450 - scale * q.y });
      const { container, unmount } = render(<RoofPartChips anchor={elementsById[placed.anchorId]} elementsById={elementsById} basis={store.getState()} toScreen={toScreen}
        visible={{ top: 0, width: 1280, height: 900 }} commit={() => true} preview={() => null} />);
      const boxes = [...container.querySelectorAll<HTMLElement>('.roof-chip')].map((chip) => {
        const { width, height } = chipBox(chip.textContent!);
        return { text: chip.textContent!, cx: parseFloat(chip.style.left), cy: parseFloat(chip.style.top), x: parseFloat(chip.style.left) - width / 2, y: parseFloat(chip.style.top) - height / 2, width, height };
      });
      expect(boxes.filter((b) => b.text.startsWith('W')).length, `${scale} px/m`).toBe(plan.length);
      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) expect(a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y, `${scale} px/m: ${a.text} over ${b.text}`).toBe(false);
      }
      // A line ends at the middle of each chip more than 16 px off its point, and at no other.
      const lines = [...container.querySelectorAll('.roof-chips__leaders line')].map((l) => ({ x1: Number(l.getAttribute('x1')), y1: Number(l.getAttribute('y1')), x2: Number(l.getAttribute('x2')), y2: Number(l.getAttribute('y2')) }));
      expect(lines.length, `${scale} px/m`).toBeGreaterThan(3);
      for (const l of lines) {
        expect(boxes.some((b) => Math.abs(l.x2 - b.cx) < 0.5 && Math.abs(l.y2 - b.cy) < 0.5), `${scale} px/m: a line to no chip`).toBe(true);
        // From a point on the plan: inside the plan's box on screen.
        expect(l.x1).toBeGreaterThanOrEqual(600 - 0.5);
        expect(l.x1).toBeLessThanOrEqual(600 + 4 * scale + 0.5);
      }
      unmount();
    }
  });

  it('a chip whose first places out are all taken goes further out, to the canvas edge, then back past its point', () => {
    // A chip 100 × 20 px going down from (500, 300): rows across the canvas take the place one chip back and every place to
    // 8 chips out, and so the places beside each (5 chips out was the most it looked).
    const size = { width: 100, height: 20 };
    const column = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => ({ x: 0, y: 300 + (from + k) * 24 - 10, width: 1280, height: 24 }));
    const free = (t: { x: number; y: number }, taken: Array<{ x: number; y: number; width: number; height: number }>) => !taken.some((o) => t.x < o.x + o.width && t.x + size.width > o.x && t.y < o.y + o.height && t.y + size.height > o.y);
    const out = column(-1, 9);
    const placed = placeChip({ x: 500, y: 300 }, { x: 0, y: 1 }, 0, size, out, { top: 0, width: 1280, height: 900 });
    expect(free(placed, out)).toBe(true);
    // The canvas ends below the taken places: the chip goes back up, past its point.
    const shut = placeChip({ x: 500, y: 300 }, { x: 0, y: 1 }, 0, size, out, { top: 0, width: 1280, height: 500 });
    expect(free(shut, out)).toBe(true);
    expect(shut.y).toBeLessThan(300);
  });

  it('on the plan a chip previews the new roof as a roof plan draws it: ridge, hips and valleys', () => {
    const walls = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('Rear', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0])];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, pitchChoice: 45, edges: { East: 'gable', West: 'gable' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const anchor = store.getState().elementsById[placed.anchorId];
    const lines = (edges: RoofParameters['edges']) => roofPartPreview(store.getState(), { ...roofParameters(anchor)!, edges }, anchor)!.lines!
      .map((l) => l.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).sort().join(' ')).sort();
    // Hipped at 45°: the ridge 2 m to 6 m and a hip to each corner; no eaves, gables or walls.
    expect(lines({})).toEqual(['0.0,0.0 3.0,3.0', '0.0,6.0 3.0,3.0', '3.0,3.0 5.0,3.0', '5.0,3.0 8.0,0.0', '5.0,3.0 8.0,6.0'].sort());
    // Gable ends: the ridge only.
    expect(lines({ East: 'gable', West: 'gable' })).toEqual(['0.0,3.0 8.0,3.0']);
  });

  // Abuts on a free edge under a room or vaulted ceiling is never valid (`freeAbutsProblem`): the cycle
  // leaves it out, so it cannot trap the chip. Every other value stays reachable from each start.
  describe('each value an edge can take stays reachable by clicks on its chip', () => {
    const plan = (party: boolean) => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('Rear', [8, 6], [0, 6]),
      party ? { ...wall('West', [0, 6], [0, 0]), type: 'BuildingElementPartyWall' } as Element : wall('West', [0, 6], [0, 0])];
    const room = { maxCeilingHeight: 2.3, kneeWallHeight: 1.1 };
    const cases = [
      { use: undefined, party: false, takes: ['abuts', 'eaves', 'gable', 'half-hip'] },
      { use: undefined, party: true, takes: ['abuts', 'eaves', 'gable', 'half-hip'] },
      { use: 'room', party: false, takes: ['eaves', 'gable', 'half-hip'] },
      { use: 'vaulted', party: false, takes: ['eaves', 'gable', 'half-hip'] },
      { use: 'room', party: true, takes: ['eaves', 'gable', 'half-hip'] },
      { use: 'vaulted', party: true, takes: ['eaves', 'gable', 'half-hip'] },
    ] as const;
    const draw = (use: RoofParameters['use'], party: boolean, start: RoofEdgeType, extra: Partial<RoofParameters> = {}) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addElements(plan(party).map((e) => ({ ...e, id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 }, halfHipHeight: 0.8, ...(use ? { use, ...room } : {}), ...extra, edges: { East: start, West: 'gable' } } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      let id = placed.anchorId;
      const refused: string[] = [];
      const ui = () => {
        const anchor = store.getState().elementsById[id];
        return (
          <RoofPartChips anchor={anchor} elementsById={store.getState().elementsById} basis={store.getState()} toScreen={(q) => q}
            commit={(next) => {
              const drawn = drawRoofPart(store.getState(), { ...roofParameters(store.getState().elementsById[id])!, ...next }, store.getState().elementsById[id]);
              if ('problem' in drawn) refused.push(drawn.problem);
              else id = drawn.anchorId;
              return !('problem' in drawn);
            }}
            preview={() => null} />
        );
      };
      return { ui, refused };
    };
    for (const { use, party, takes } of cases) {
      for (const start of (use ? ['eaves', 'gable', 'half-hip'] : ['eaves', 'gable', 'half-hip', 'abuts']) as RoofEdgeType[]) {
        it(`${use ?? 'loft'}${party ? ', a party wall at West' : ''}: East from ${start}`, () => {
          const { ui, refused } = draw(use, party, start);
          const { rerender } = render(ui());
          // The party wall's chip is fixed: no click.
          if (party) expect(screen.getByText(/^Party ·/).closest('button')).toBeNull();
          const seen = new Set<string>();
          for (let k = 0; k < 8; k += 1) {
            const chip = screen.getByText(/^East ·/).closest('button')!;
            seen.add(chip.textContent!.replace(/^East · /, '').replace(' (hip)', ''));
            fireEvent.click(chip);
            rerender(ui());
          }
          expect(refused).toEqual([]);
          expect([...seen].sort()).toEqual([...takes]);
        });
      }
    }

    it('a click the draw refuses says which type it tried and why, names no fix that undoes the click, and the next click moves on', () => {
      // A house with a part turned 45° on its west side (roofFaults.test BARE_REFUSED), sound with E eaves: E set to
      // anything else leaves no slope over the part beside D, and set back to eaves is the change the click undid.
      const corners: Array<[string, [number, number]]> = [['A', [4.3, -0.9]], ['B', [6.28, 8.39]], ['C', [-1.35, 10.01]], ['D', [-1.94, 7.28]], ['E', [-5.46, 4.99]], ['F', [-3.33, 1.72]], ['G', [-3.08, 1.88]], ['H', [-3.33, 0.72]]];
      const types = ['gable', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'gable', 'eaves'];
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addElements(corners.map(([name, a], i) => ({ ...wall(name, a, corners[(i + 1) % corners.length]![1]), id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: -0.99, y: 4.26 }, pitchChoice: 45, edges: Object.fromEntries(corners.map(([name], i) => [name, types[i]])) } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      let id = placed.anchorId;
      // What the canvas shows beside the chip after each click: the refusal, or nothing once the roof is drawn.
      const said: Array<string | null> = [];
      const ui = () => (
        <RoofPartChips anchor={store.getState().elementsById[id]} elementsById={store.getState().elementsById} basis={store.getState()} toScreen={(q) => q} preview={() => null}
          commit={(next, _at, label) => {
            const anchor = store.getState().elementsById[id];
            const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...next }, anchor);
            said.push('problem' in drawn ? `${label}: ${drawn.problem}` : null);
            if ('problem' in drawn) return false;
            id = drawn.anchorId;
            return true;
          }} />
      );
      const { rerender } = render(ui());
      const chip = (wall: string) => screen.getByText(new RegExp(`^${wall} ·`)).closest('button')!;
      const click = (wall: string) => {
        fireEvent.click(chip(wall));
        rerender(ui());
      };
      for (let k = 0; k < 4; k += 1) {
        expect(chip('E').textContent).toBe('E · eaves');
        click('E');
      }
      const why = 'No slope covers the part of the roof beside D. Set F to eaves, or draw the roof planes.';
      expect(said).toEqual([`E to gable: ${why}`, `E to half-hip: ${why}`, `E to abuts: ${why}`, null]);
      expect(roofParameters(store.getState().elementsById[id])!.edges!.E).toBe('eaves');
      // The fix it names, as the assessor does it: F's chip clicked to eaves, then E's to gable. The roof is drawn with no fault.
      for (let k = 0; k < 4 && chip('F').textContent !== 'F · eaves'; k += 1) click('F');
      expect(chip('F').textContent).toBe('F · eaves');
      for (let k = 0; k < 4 && chip('E').textContent !== 'E · gable'; k += 1) click('E');
      expect(chip('E').textContent).toBe('E · gable');
      const all = store.getState().elementsById;
      expect(roofFaultIssue(all[id]!, Object.values(all), store.getState())).toBeNull();
    });

    it('a click on a value the assessor can fix shows the refusal with its fix: eaves on a room with no knee walls', () => {
      const { ui, refused } = draw('room', false, 'half-hip', { kneeWallHeight: 0 });
      render(ui());
      const chip = screen.getByText(/^East ·/).closest('button')!;
      expect(chip.textContent).toBe('East · half-hip');
      fireEvent.click(chip);
      expect(refused).toEqual(['A room under a hipped roof needs knee walls: give a knee wall height above 0.']);
    });
  });

  it('a 3D element under a preview: hidden when replaced, untinted when selected, as before once cleared; a hidden scene does not follow', () => {
    const live = {} as Record<string, Element>;
    const ghost = wall('Ghost', [0, 0], [1, 0]);
    const { result } = renderHook(() => [useChoiceSlot('a', live, false), useChoiceSlot('b', live, true), useChoiceSlot('c', live, false), useChoiceSlot('a', null, true)]);
    expect(result.current).toEqual(['none', 'none', 'none', 'none']);
    act(() => setChoicePreview({ elements: [ghost], replaces: ['a'], base: live, label: 'Ghost' }));
    expect(result.current).toEqual(['replaced', 'tint-off', 'none', 'none']);
    act(() => setChoicePreview(null));
    expect(result.current).toEqual(['none', 'none', 'none', 'none']);
  });
});
