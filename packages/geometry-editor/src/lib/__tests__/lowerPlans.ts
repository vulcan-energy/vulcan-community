// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Houses with lower parts, and the store they are drawn in at any bearing.
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { createGeometryStore } from '../../stores/geometryStore';
import { __drawByRuleForTests, drawRoofPart, type RoofParameters } from '../roofPart';
import { asOlderWriter } from './olderWriter';

type XY = readonly [number, number];
export interface PlanElement { name: string; type: string; coordinates: Array<{ x: number; y: number; z: number }>; height?: number }
/** A plan's walls and floors, and a point in each part: the house first. */
export interface LowerPlan { els: PlanElement[]; at: XY[] }

/** A part: a wall on each edge that has a height, and its floor. Its walls are named `<name>0`, `<name>1` and so on. */
const part = (name: string, ring: XY[], heights: Array<number | null>): PlanElement[] => {
  const points = ring.map(([x, y]) => ({ x, y, z: 0 }));
  return [
    ...points.flatMap((a, i) => {
      const b = points[(i + 1) % points.length]!;
      const height = heights[i];
      return height == null ? [] : [{
        name: `${name}${i}`, type: 'BuildingElementOpaque', parent_element: null, coordinates: [a, b],
        width: Math.hypot(b.x - a.x, b.y - a.y), height, area: 1, pitch: 90, orientation360: 0, base_height: 0,
      }];
    }),
    { name: `${name}f`, type: 'BuildingElementGround', parent_element: null, pitch: 180, orientation360: 0, base_height: 0, area: 1, floor_type: 'Slab_no_edge_insulation', coordinates: points } as PlanElement,
  ];
};

export const LOWER_PLANS = {
  rearExt: { els: [...part('h', [[0, 0], [8.2, 0], [8.2, 5.3], [4.1, 5.3], [0, 5.3]], [2.4, 2.4, 2.4, 2.4, 2.4]), ...part('e', [[4.1, 5.3], [8.2, 5.3], [8.2, 8.1], [4.1, 8.1]], [null, 2.2, 2.2, 2.2])], at: [[2, 2], [6, 7]] },
  midExt: { els: [...part('h', [[0, 0], [9.1, 0], [9.1, 6.3], [6.2, 6.3], [2.5, 6.3], [0, 6.3]], [2.4, 2.4, 2.4, 2.4, 2.4, 2.4]), ...part('e', [[2.5, 6.3], [6.2, 6.3], [6.2, 9.2], [2.5, 9.2]], [null, 2.2, 2.2, 2.2])], at: [[2, 2], [4, 8]] },
  fullExt: { els: [...part('h', [[0, 0], [8.2, 0], [8.2, 5.3], [0, 5.3]], [2.4, 2.4, 2.4, 2.4]), ...part('e', [[0, 5.3], [8.2, 5.3], [8.2, 8.1], [0, 8.1]], [null, 2.2, 2.2, 2.2])], at: [[2, 2], [4, 7]] },
  twoExt: { els: [...part('h', [[0, 0], [10, 0], [10, 6], [7, 6], [4, 6], [0, 6]], [2.4, 2.4, 2.4, 2.4, 2.4, 2.4]), ...part('e', [[4, 6], [7, 6], [7, 8.5], [4, 8.5]], [null, 2.2, 2.2, 2.2]), ...part('g', [[10, 0], [12.5, 0], [12.5, 6], [10, 6]], [2.1, 2.1, 2.1, null])], at: [[2, 2], [5, 7], [11, 3]] },
  adjTwo: { els: [...part('h', [[0, 0], [8, 0], [8, 5], [4, 5], [0, 5]], [2.5, 2.5, 2.5, 2.5, 2.5]), ...part('e', [[4, 5], [8, 5], [8, 8], [4, 8]], [null, 2.2, 2.2, 2.2]), ...part('g', [[0, 5], [4, 5], [4, 7], [0, 7]], [null, null, 2.0, 2.0])], at: [[2, 2], [6, 7], [2, 6]] },
  wrap: { els: [...part('h', [[0, 0], [10, 0], [10, 6], [0, 6]], [2.5, 2.5, 2.5, 2.5]), ...part('w', [[10, 0], [13, 0], [13, 9], [0, 9], [0, 6], [10, 6]], [2.2, 2.2, 2.2, 2.2, null, null])], at: [[3, 3], [11.5, 4]] },
  Lext: { els: [...part('h', [[0, 0], [10, 0], [10, 6], [0, 6]], [2.5, 2.5, 2.5, 2.5]), ...part('w', [[2, 6], [8, 6], [8, 11], [5, 11], [5, 8], [2, 8]], [null, 2.2, 2.2, 2.2, 2.2, 2.2])], at: [[3, 3], [6.5, 9]] },
  porch: { els: [...part('h', [[0, 0], [8, 0], [8, 6], [0, 6]], [2.4, 2.4, 2.4, 2.4]), ...part('p', [[3, -1.5], [5, -1.5], [5, 0], [3, 0]], [2.1, 2.1, null, 2.1])], at: [[2, 2], [4, -0.8]] },
  // Its side wall stops 0.1 m short of the house's end wall: two corners a step apart.
  stepExt: { els: [...part('h', [[0, 0], [6.3, 0], [6.3, 6.3], [6.2, 6.3], [0.9, 6.3], [0, 6.3]], [2.4, 2.4, 2.4, 2.4, 2.4, 2.4]), ...part('e', [[0.9, 6.3], [6.2, 6.3], [6.2, 9.3], [0.9, 9.3]], [null, 2, 2, 2])], at: [[2, 2], [3.5, 8]] },
  // Three heights in a row: the second part's roof runs on into the house's, and the third's into the second's.
  tiers: { els: [...part('h', [[0, 0], [8, 0], [8, 5], [0, 5]], [2.6, 2.6, 2.6, 2.6]), ...part('e', [[0, 5], [8, 5], [8, 8], [0, 8]], [null, 2.4, 2.4, 2.4]), ...part('g', [[0, 8], [8, 8], [8, 10], [0, 10]], [null, 2.2, 2.2, 2.2])], at: [[2, 2], [4, 6.5], [4, 9]] },
  // In an inside corner of the house: an L, and a T, where the extension's far wall is in line with the wing's end.
  cornerL: { els: [...part('h', [[0, 0], [9, 0], [9, 5], [5, 5], [5, 8], [5, 9], [0, 9]], [2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5]), ...part('e', [[5, 5], [9, 5], [9, 8], [5, 8]], [null, 2.2, 2.2, null])], at: [[2, 2], [7, 6.5]] },
  cornerT: { els: [...part('h', [[0, 0], [10, 0], [10, 5], [7, 5], [7, 8], [3, 8], [3, 5], [0, 5]], [2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5]), ...part('e', [[7, 5], [10, 5], [10, 8], [7, 8]], [null, 2.2, 2.2, null])], at: [[2, 2], [8.5, 6.5]] },
  // And one that runs on past the end of the house.
  cornerPast: { els: [...part('h', [[0, 0], [10, 0], [10, 5], [7, 5], [7, 7], [7, 8], [3, 8], [3, 5], [0, 5]], [2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5]), ...part('e', [[7, 5], [10, 5], [11.5, 5], [11.5, 7], [7, 7]], [null, 2.2, 2.2, 2.2, null])], at: [[2, 2], [9, 6]] },
} satisfies Record<string, LowerPlan>;

/** The plan turned `bearing` degrees about a point off its corners, each corner stored to `digits` decimals of a metre; `at` turns a point of it the same way. */
export function turnedPlan(plan: LowerPlan, bearing: number, digits: number) {
  const r = (bearing * Math.PI) / 180;
  const stored = (v: number) => Math.round(v * 10 ** digits) / 10 ** digits;
  const turn = (x: number, y: number) => ({ x: stored(1.234 + x * Math.cos(r) - y * Math.sin(r)), y: stored(-2.345 + x * Math.sin(r) + y * Math.cos(r)) });
  return { els: plan.els.map((e) => ({ ...e, coordinates: e.coordinates.map((q) => ({ ...turn(q.x, q.y), z: q.z })) })), at: ([x, y]: XY) => turn(x, y) };
}

/** A store with one zone that holds these elements: a new building, or an existing one on HEM:EPC. */
export function planStore(els: readonly PlanElement[], existing = false) {
  const s = createGeometryStore(existing ? { schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true, requiredMetadataRows: [], modelProfile: 'epc' as const }) } } : {});
  s.getState().addZone({ name: 'Zone 1', floorArea: 52, height: 2.5, volume: 130 });
  const zoneId = s.getState().zones[0]!.id;
  s.getState().addElements(els.map((e) => ({ ...e, zoneId })) as never);
  return s;
}

/**
 * A plan as an earlier version saved it: one roof fitted over the whole storey while every wall stood at the house's
 * height, then the lower parts' walls lowered. Its text, and the plan's points.
 */
export function savedWithOneRoof(name: keyof typeof LOWER_PLANS, bearing: number, digits: number, parameters: Partial<RoofParameters> = {}) {
  const plan = LOWER_PLANS[name];
  const { els, at } = turnedPlan(plan, bearing, digits);
  const top = els.find((e) => e.name === 'h0')!.height!;
  const s = planStore(els.map((e) => (e.height === undefined ? e : { ...e, height: top })));
  // As the version that fitted one roof over walls of two heights drew it: a step under 0.3 m onto the longer wall's line.
  const drawn = __drawByRuleForTests({ jog: true, corner: true }, () => drawRoofPart(s.getState(), { level: 0, at: at(plan.at[0]!), ...parameters }));
  if ('problem' in drawn) throw new Error(drawn.problem);
  const heights = new Map(els.map((e) => [e.name, e.height]));
  s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => {
    const height = heights.get(e.name);
    // A wall at the house's height stays: a room in the roof has raised it by the floor zone.
    return [id, height === undefined || height === top ? e : { ...e, height } as typeof e];
  })) }));
  return { csv: asOlderWriter(s.getState().generateCSV({ allowUnresolvedMigration: true })), points: plan.at.map(at) };
}
