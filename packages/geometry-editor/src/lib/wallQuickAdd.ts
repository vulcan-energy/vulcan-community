// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// "+ Window" and "+ Door" on a selected wall's label: an opening of the carried size placed along
// the wall at the cursor, snapped to the wall centre, to equal gaps between its neighbours, or to
// a clear gap the wall already keeps. It is refused when it cannot fit, never shrunk.

import type { Element } from '../geometry/types';
import type { GeometryState } from '../stores/geometryStore';
import { DEFAULT_DOOR_HEIGHT, isVerticalPitch } from '../geometry/constants';
import { computeLineHostedOpeningClearance, isLineHostedOpeningElement } from './lineHostedOpeningPlacement';
import { lineFaceEdgesAt, lineFaceRunsAtHeight, readProfiledLineFace } from './profileLineFace';
import { SMART_LABEL_METRICS } from './labelUtils';
import { openingHostTypes } from './snapUtils';
import { partOpeningRefusal } from './hemieBundles';
import { carryFor } from './windowCarry';
import { storeyWallFoot } from './zoneDerivation';

export type QuickAddKind = 'window' | 'door';
type Coord = { x: number; y: number; z: number };

/** The size an opening takes with no earlier one to carry from. */
const QUICK_ADD_DEFAULT_SIZE: Readonly<Record<QuickAddKind, { width: number; height: number; sill: number }>> = {
  window: { width: 1.2, height: 1.2, sill: 0.9 },
  door: { width: 0.9, height: DEFAULT_DOOR_HEIGHT, sill: 0 },
};

/** What a quick-added opening takes: its width, height and sill above the wall's foot, and the carried values. */
export interface QuickAddSize {
  width: number;
  height: number;
  sill: number;
  carry: Partial<Element> | null;
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
type Model = Pick<GeometryState, 'elementsById' | 'floors'>;
/**
 * A wall's foot: `base_height`, or on a party or unheated wall, whose base is the editor's own `_base_height` (zoneDerivation), that,
 * else its storey's base, as the wall's own panel and the 3D view give it. An outside wall states its base: the run takes it.
 */
const footOf = (element: Element | undefined, { floors, elementsById }: Model): number | undefined => {
  if (!element) return undefined;
  const record = element as { base_height?: unknown; _base_height?: unknown };
  const base = [record.base_height, record._base_height].find((value) => typeof value === 'number' && Number.isFinite(value));
  return (base as number | undefined) ?? (element.type === 'BuildingElementOpaque' ? undefined : storeyWallFoot(floors, Object.values(elementsById))(element));
};
const lineLength = (element: Element) => {
  const [a, b] = element.coordinates ?? [];
  return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
};

/**
 * The size of the next opening of `kind`: the last one drawn (`source`), its width included,
 * since nothing is drawn; otherwise the defaults. The sill is read above the source's own wall,
 * so a ground-floor window's sill carries upstairs as a sill, not as a height above the ground.
 */
export function quickAddSize(
  kind: QuickAddKind,
  source: Element | undefined,
  model: Model,
  hostKeys: readonly string[] = [],
): QuickAddSize {
  const { elementsById } = model;
  const fallback = QUICK_ADD_DEFAULT_SIZE[kind];
  const carry = carryFor(kind, source, hostKeys);
  if (!source || !carry) return { ...fallback, carry: null };
  const sourceWidth = positive((source as { width?: unknown }).width) ? (source as { width: number }).width : lineLength(source);
  const height = (carry as { height?: unknown }).height;
  const base = (carry as { base_height?: unknown }).base_height;
  const host = Object.values(elementsById).find((element) => element.name === source.parent_element && element.zoneId === source.zoneId);
  const hostFoot = footOf(host, model);
  return {
    width: positive(sourceWidth) ? sourceWidth : fallback.width,
    height: positive(height) ? height : fallback.height,
    sill: kind === 'door' ? 0 : typeof base === 'number' && Number.isFinite(base) && hostFoot !== undefined ? Math.max(0, base - hostFoot) : fallback.sill,
    carry,
  };
}

/**
 * The openings a wall can take from its label: a window or a door where it goes (`openingHostTypes`), less those a part wall refuses on an existing building (`partOpeningRefusal`).
 */
export function quickAddKinds(wall: Element | undefined, elements: readonly Element[], epc: boolean): QuickAddKind[] {
  if (!wall || wall.coordinates?.length !== 2 || lineLength(wall) <= 0) return [];
  if (wall.type === 'BuildingElementOpaque' && (wall.is_external_door === true || wall.is_unheated_pitched_roof === true)) return [];
  const pitch = (wall as { pitch?: unknown }).pitch;
  if (typeof pitch === 'number' && !isVerticalPitch(pitch)) return [];
  return [
    ...(openingHostTypes('window', epc).has(wall.type) ? ['window' as const] : []),
    ...(openingHostTypes('door', epc).has(wall.type) ? ['door' as const] : []),
  ].filter((kind) => !partOpeningRefusal(wall, kind, elements, epc));
}

/** Why the wall's openings are off now, or null: a wall with no base gives an opening no foot to stand on. */
export function quickAddRefusal(wall: Element | undefined, model: Model): string | null {
  return wall && footOf(wall, model) === undefined ? "Enter the wall's base height." : null;
}

/** Where the wall's openings sit: [start, end] in metres along it from its first point, in order. */
export function wallOpeningSpans(wall: Element, elements: readonly Element[]): Array<[number, number]> {
  return elements
    .flatMap((element) => {
      const hosted = element.id !== wall.id && element.parent_element === wall.name && element.zoneId === wall.zoneId && isLineHostedOpeningElement(element);
      const clearance = hosted ? computeLineHostedOpeningClearance(element as never, wall as never) : null;
      return clearance ? [[clearance.startDistanceM, clearance.startDistanceM + clearance.openingLengthM] as [number, number]] : [];
    })
    .sort((a, b) => a[0] - b[0]);
}

export type QuickAddSnap = 'centre' | 'equal' | 'clear';

export type QuickAddPlacement =
  | {
      ok: true;
      startM: number;
      endM: number;
      snap: QuickAddSnap | null;
      /** The clear gap the snap keeps, for 'clear'. */
      clearM?: number;
      /** The free stretch of wall the opening sits in. */
      gap: [number, number];
    }
  | { ok: false; reason: string };

export interface QuickAddPlacementInput {
  /** The wall: its line, and its height or profiled face. */
  wall: Pick<Element, 'coordinates'> & { height?: unknown; extra_json?: unknown };
  spans: ReadonlyArray<[number, number]>;
  width: number;
  height: number;
  sill: number;
  /** The cursor, in metres along the wall. */
  cursorM: number;
  snapTolM: number;
}

const EPS = 1e-6;
const metres = (value: number) => `${value.toFixed(2)} m`;
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Free stretches of a wall `lengthM` long between `spans`. */
function freeGaps(lengthM: number, spans: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let at = 0;
  for (const [start, end] of spans) {
    if (start > at + EPS) gaps.push([at, Math.min(start, lengthM)]);
    at = Math.max(at, end);
  }
  if (lengthM > at + EPS) gaps.push([at, lengthM]);
  return gaps;
}

/**
 * Places an opening `width` wide along the wall at the cursor. It snaps, within `snapTolM`, to the
 * wall centre, then the middle of its free gap (equal gaps either side), then a clear gap to a
 * neighbour or a wall end that the wall already keeps elsewhere. Refused when it is wider than the
 * free gap at the cursor, or reaches above the wall there.
 */
export function placeQuickAddOpening(input: QuickAddPlacementInput): QuickAddPlacement {
  const [a, b] = input.wall.coordinates ?? [];
  const lengthM = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  if (lengthM <= EPS) return { ok: false, reason: 'This wall has no length' };
  const { width, spans } = input;
  const cursor = Math.min(lengthM, Math.max(0, input.cursorM));
  const gaps = freeGaps(lengthM, spans);
  const distance = (gap: [number, number]) => (cursor < gap[0] ? gap[0] - cursor : cursor > gap[1] ? cursor - gap[1] : 0);
  const gap = gaps.reduce<[number, number] | null>((best, next) => (!best || distance(next) < distance(best) ? next : best), null);
  if (!gap) return { ok: false, reason: 'No free wall left: move an opening first' };
  const gapLength = gap[1] - gap[0];
  if (width > gapLength + EPS) {
    return { ok: false, reason: gaps.length === 1 && spans.length === 0
      ? `Too wide: ${metres(width)} on a ${metres(lengthM)} wall`
      : `Too wide: ${metres(width)} in a ${metres(gapLength)} gap` };
  }
  const lo = gap[0] + width / 2;
  const hi = gap[1] - width / 2;
  const fits = (centre: number) => centre >= lo - EPS && centre <= hi + EPS;

  // The clear gaps the wall keeps now: between its openings, and from each end.
  const kept: number[] = [];
  for (const [start, end] of spans.length ? gaps : []) {
    const clear = end - start;
    if (clear > EPS && !kept.some((other) => Math.abs(other - clear) < 1e-3)) kept.push(clear);
  }
  const candidates: Array<{ centre: number; snap: QuickAddSnap; clearM?: number }> = [
    { centre: lengthM / 2, snap: 'centre' as const },
    ...(spans.length ? [{ centre: (gap[0] + gap[1]) / 2, snap: 'equal' as const }] : []),
    ...kept.flatMap((clear) => [
      { centre: gap[0] + clear + width / 2, snap: 'clear' as const, clearM: clear },
      { centre: gap[1] - clear - width / 2, snap: 'clear' as const, clearM: clear },
    ]),
  ].filter((candidate) => fits(candidate.centre) && Math.abs(candidate.centre - cursor) <= input.snapTolM);
  // Nearest wins; the order above breaks a tie.
  const snapped = candidates.reduce<(typeof candidates)[number] | null>((best, next) =>
    (!best || Math.abs(next.centre - cursor) < Math.abs(best.centre - cursor) - EPS ? next : best), null);
  const centre = snapped ? snapped.centre : Math.min(hi, Math.max(lo, Math.round(cursor * 100) / 100));
  const startM = round(centre - width / 2);
  const endM = round(centre + width / 2);

  const top = input.sill + input.height;
  if (readProfiledLineFace(input.wall.extra_json)) {
    // A profiled face (a gable, a raised foot): the face must reach the sill and the head along
    // the whole opening, so a dip in the top or a rise in the bottom anywhere along it refuses it.
    const covers = (h: number) => lineFaceRunsAtHeight(input.wall, lengthM, startM, endM, h, EPS)
      .some(([lo, hi]) => lo <= startM + EPS && hi >= endM - EPS);
    if (!covers(input.sill)) return { ok: false, reason: `Below the wall: it starts above the ${metres(input.sill)} sill here` };
    if (!covers(top)) return { ok: false, reason: `Too tall: the wall is lower than ${metres(top)} here` };
  } else {
    const wallTop = lineFaceEdgesAt(input.wall, 0).top;
    if (wallTop > 0 && top > wallTop + EPS) {
      return { ok: false, reason: input.sill > 0
        ? `Too tall: sill and height reach ${metres(top)}, the wall is ${metres(wallTop)} here`
        : `Too tall: ${metres(top)}, the wall is ${metres(wallTop)} here` };
    }
  }
  return {
    ok: true, startM, endM, snap: snapped?.snap ?? null, gap,
    ...(snapped?.clearM !== undefined ? { clearM: round(snapped.clearM) } : {}),
  };
}

/** The opening's two points on the wall's line, `startM`..`endM` along it. */
export function quickAddCoordinates(wall: Pick<Element, 'coordinates'>, startM: number, endM: number): Coord[] {
  const [a, b] = wall.coordinates as Coord[];
  const lengthM = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  const at = (m: number) => ({ x: a!.x + ((b!.x - a!.x) * m) / lengthM, y: a!.y + ((b!.y - a!.y) * m) / lengthM, z: a!.z });
  return [at(startM), at(endM)];
}

type QuickAddStore = { getState: () => Model & Pick<GeometryState, 'createPlaceholderElement' | 'updateElement' | 'saveToHistory'> };

/**
 * Adds the opening the way a drawn one is added (placeholder, then its line, host and values in
 * one write), as one undo step. Returns its id.
 */
export function quickAddOpening(
  store: QuickAddStore,
  wall: Element,
  kind: QuickAddKind,
  size: QuickAddSize,
  placement: { startM: number; endM: number },
): string {
  const foot = footOf(wall, store.getState());
  // The chips and keys are off on a wall with no base (quickAddRefusal).
  if (foot === undefined) throw new Error(`Wall '${wall.name}' has no base height. Enter its base height.`);
  const state = store.getState();
  const type = kind === 'window' ? 'BuildingElementTransparent' : 'BuildingElementOpaque';
  const id = state.createPlaceholderElement(wall.zoneId ?? '', type);
  state.updateElement(id, {
    // A drawn line opening stands upright too (`getDefaultLinePitchPatch`).
    pitch: 90,
    ...(size.carry ?? {}),
    coordinates: quickAddCoordinates(wall, placement.startM, placement.endM),
    parent_element: wall.name,
    height: size.height,
    base_height: round(foot + size.sill),
    ...(kind === 'door' ? { is_external_door: true } : {}),
  } as Partial<Element>, true);
  store.getState().saveToHistory(kind === 'window' ? 'quick-add window' : 'quick-add door');
  return id;
}

/** One "+ Window" or "+ Door" chip on a wall's label; `offset` is from where its metric pills end. */
export interface QuickAddChip {
  kind: QuickAddKind;
  text: string;
  title: string;
  compact: boolean;
  offset: number;
  width: number;
  /** Why the chip is off (`quickAddRefusal`), or null. */
  refusal: string | null;
}

const CHIP_TEXT: Record<QuickAddKind, { text: string; title: string }> = {
  window: { text: '+ Window', title: 'Add a window (W)' },
  door: { text: '+ Door', title: 'Add a door (D)' },
};
/** A compact chip: "+" and an icon, the height of a metric pill. */
const QUICK_ADD_COMPACT_CHIP_WIDTH = 22;

/**
 * The chips a selected wall's label gains, sized as its metric pills are. They read in full when
 * the label with them is no longer than the wall on screen (`labelWidthPx`: the label without
 * them); on a shorter wall they turn compact (an icon, titled).
 */
export function quickAddChips(
  kinds: readonly QuickAddKind[],
  labelWidthPx: number,
  wallLengthPx: number,
  refusal: string | null,
): QuickAddChip[] {
  const { spacing, pillCharWidth, pillPadding } = SMART_LABEL_METRICS;
  const fullWidth = (kind: QuickAddKind) => CHIP_TEXT[kind].text.length * pillCharWidth + pillPadding * 2;
  const total = kinds.reduce((sum, kind) => sum + spacing + fullWidth(kind), 0);
  const compact = labelWidthPx + total > wallLengthPx;
  let offset = 0;
  return kinds.map((kind) => {
    const width = compact ? QUICK_ADD_COMPACT_CHIP_WIDTH : fullWidth(kind);
    const chip = { kind, ...CHIP_TEXT[kind], compact, offset: offset + spacing, width, refusal };
    offset += spacing + width;
    return chip;
  });
}
