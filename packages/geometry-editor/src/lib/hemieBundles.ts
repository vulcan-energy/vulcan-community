// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Bay window and conservatory bundles for existing-building EPC models. Like a dormer bundle,
// a bundle is a set of ordinary elements, so it draws, renders and exports like any other
// geometry. Each member carries `extra_json.hemie_bundle` (kind, bundle id, role, host wall);
// the front wall is the anchor: a child of the host wall that holds the parameters and nets
// the opening it covers from the host wall's area.

import { openNoticeLine } from './openNoticeLine';
import type { BuildingElementGround, BuildingElementOpaque, BuildingElementTransparent, Element, ElementDraft } from '../geometry/types';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../geometry/constants';
import { drawnLineBearing360 } from './openingSegmentOutward';
import { isPointInPolygon2D } from './pointInPolygon';
import { wallTopUnderRoof, type P3 } from './fitRoof';
import { readProfiledLineFace, sameProfiledLineFace } from './profileLineFace';
import { drawRoofPart, roofParameters, type RoofParameters } from './roofPart';
import { slopedPolygonPlaneBasis } from './slopePitchAxis';
import { openAreaOf } from './windowOpenings';
import { elementFabricR, elementFabricU } from './assemblyFabric';
import { convertUvalueToResistance } from './assemblyCalculator';
import { showNotice } from './undoToast';
import { resolveFieldLabelContent } from './schemaDescriptionOverrides';
import { PRESET_ID_KEY } from './fabricPreset';

export type HemieBundleKind = 'bay' | 'conservatory' | 'roof';
export type ConservatoryType = 'non-separated' | 'separated' | 'unheated';
/** HEMIE's unheated space types for a sheltered wall. */
export type AdjacentSpaceType = 'corridor' | 'garage' | 'roof void' | 'stairwell';

/**
 * A bay's inputs. Placement draws the opening and the projection; nothing else has a built-in
 * size. A value left out is either derived (shown as such) or required.
 */
export interface BayParameters {
  /** Distance along the host wall, from its first point to the middle of the opening (m). */
  centre: number;
  openingWidth: number;
  depth: number;
  /** Width of the front facet (m); absent, a box bay (the opening width). A bow ignores it. */
  frontWidth?: number;
  /** A bow bay: its walls are this many facets of an arc through the opening's ends and the projection. */
  facets?: number;
  /** Height of the bay walls (m); absent, the host wall's height. */
  wallHeight?: number;
  /** A bay saved with no roof. Its roof is a roof part over it (the Roof tool or Add roof). */
  roof?: 'none';
  /** A covered bay's roof as it was before a bay above covered it: drawn again when it is uncovered. */
  coveredRoof?: RoofParameters;
  /** Each facet's window; absent, none. A left or right window goes in every facet on that side of the front (a bow). */
  frontWindow?: BayWindow;
  leftWindow?: BayWindow;
  rightWindow?: BayWindow;
  /** Above the bay floor (m); absent, each window is centred on the bay height. */
  sillHeight?: number;
}

/** A bay facet's window: a size typed (or a window resized), else the default for its facet, which follows the facet. */
export interface BayWindow {
  width?: number;
  height?: number;
}

export type BayShape = 'box' | 'canted' | 'bow';
const BAY_WINDOWS = ['frontWindow', 'leftWindow', 'rightWindow'] as const;
type BayWindowKey = typeof BAY_WINDOWS[number];

/** A footprint corner in the host wall's frame: along the wall from its first point, and out from it (m). */
export interface FootprintPoint {
  along: number;
  out: number;
  /** A corner the Arc tool put on a curve: the walls either side are facets of one curved wall. */
  arc?: true;
}

/** A conservatory's inputs, in HEM:EPC's terms. Placement draws the footprint. */
export interface ConservatoryParameters {
  /**
   * The footprint drawn from the host wall: first and last corners on the wall (out 0), the
   * others outside it, in order of increasing `along` at the wall. Absent on one saved before
   * footprints were drawn: a rectangle from `centre`, `width` and `depth`.
   */
  footprint?: FootprintPoint[];
  centre?: number;
  width?: number;
  depth?: number;
  /** Floor to eaves (m). Blank, the host wall's height: the walls are drawn at it, and the converter reports it as a default. */
  wallHeight?: number;
  /**
   * The solid wall below the glazing, the same on every wall (m): required, from 0 to below the
   * eaves height. A wall glazing the user sized keeps its size (`sized` on its tag).
   */
  dwarfWallHeight?: number;
  /** The glazed share of each slope of its roof (a roof part over it): required, above 0 and up to 1. */
  roofGlazingFraction?: number;
  /** Placed heated and open to the dwelling (non-separated). Separated and unheated are read from saved files only. */
  conservatoryType?: ConservatoryType;
  /** Unheated only: the space the host wall, sheltered where it adjoins, borders. */
  adjacentSpaceType?: AdjacentSpaceType;
  /** false: the user deleted the internal wall it keeps in its span, so it is not drawn again. */
  keepWall?: false;
}

export type HemieBundleParameters = BayParameters | ConservatoryParameters | RoofParameters;

export interface HemieBundleTag {
  kind: HemieBundleKind;
  bundle_id: string;
  role: string;
  host_wall: string;
  conservatory_type?: ConservatoryType;
  adjacent_space_type?: AdjacentSpaceType;
  /** A footprint wall that is a facet of a curved (bow) front. */
  curved?: true;
  /** A conservatory wall glazing the user sized: a redraw keeps its size, and the dwarf wall does not apply to it. */
  sized?: true;
  /** A roof's members: its shape and pitch choice, which the converter reads, and the part it roofs. */
  shape?: string;
  pitch_choice?: string | number;
  part?: string;
  /**
   * A bay roof slope that runs on into the house roof (`roofPart.ts`): 'roof' over a warm house
   * slope, which it covers; 'loft' the piece behind the wall over a cold loft, which is loft. And
   * the ring's edges that are valleys on the house roof (edge i from point i to point i + 1).
   */
  run_on?: 'roof' | 'loft';
  valleys?: number[];
  /** On the anchor (front wall) only: the parameters, and the stem of the member names. */
  parameters?: HemieBundleParameters;
  bundle_name?: string;
}

export interface HemieBundleMemberDraft {
  role: string;
  type: 'BuildingElementOpaque' | 'BuildingElementTransparent' | 'BuildingElementGround' | 'BuildingElementPartyWall' | 'BuildingElementAdjacentUnconditionedSpace_Simple' | 'BuildingElementAdjacentConditionedSpace';
  name: string;
  parent_element: string | null;
  updates: Record<string, unknown> & { coordinates: Element['coordinates']; extra_json: Record<string, unknown> };
}

/** HEM:EPC's conservatory roof pitch when none is entered: a part's roof is drawn at it until a pitch is chosen; sent only when chosen. */
export const CONSERVATORY_DEFAULT_PITCH = 20;
/** HEM:EPC's bay roof pitch: a bay's roof is drawn at it until a pitch is chosen. HEMIE passes no pitch for a pitched bay roof, so it uses its Average, 45° (roof.py). */
export const BAY_DEFAULT_PITCH = 45;
const WINDOW_INSET = 0.1;
const MIN_FACET = 0.3;

export function getHemieBundle(element: Element | null | undefined): HemieBundleTag | null {
  const tag = element?.extra_json?.hemie_bundle as Partial<HemieBundleTag> | undefined;
  if (!tag || (tag.kind !== 'bay' && tag.kind !== 'conservatory' && tag.kind !== 'roof') || !tag.bundle_id || !tag.role) return null;
  return tag as HemieBundleTag;
}

/**
 * A roof part member's role is `<kind>:<rest>`, where rest is the footprint wall plus `:upper`,
 * `:set-in` or a `:<n>` count. `roofPart` writes it; every reader parses it here.
 */
export type RoofRoleKind = 'slope' | 'over' | 'void' | 'loft' | 'knee' | 'gable' | 'cheek' | 'glazing';
export const formatRoofRole = (kind: RoofRoleKind, rest: string): string => `${kind}:${rest}`;
const ROOF_ROLE_KINDS: readonly string[] = ['slope', 'over', 'void', 'loft', 'knee', 'gable', 'cheek', 'glazing'] satisfies RoofRoleKind[];
export function parseRoofRole(role: string): { kind: RoofRoleKind; rest: string } | null {
  const i = role.indexOf(':');
  const kind = role.slice(0, i);
  return i < 0 || !ROOF_ROLE_KINDS.includes(kind) ? null : { kind: kind as RoofRoleKind, rest: role.slice(i + 1) };
}

/** The member that opens a part and holds its parameters: a bay's or conservatory's front, a roof's first slope. */
export function isHemieBundleAnchor(tag: HemieBundleTag | null | undefined): boolean {
  return !!tag && (tag.role === 'front-wall' || (tag.kind === 'roof' && !!tag.parameters));
}

/**
 * Renaming the part `anchor` opens to `raw`: the members named after it ("Bay 1 front" → "Porch bay front"), or why
 * not. A part's name is its key: "Main" is the converter's main building part, and another part's name, or a member
 * name the rename gives that another element has, is taken. Null: nothing to change.
 */
export function planBundleRename(anchor: Element, raw: string, elements: Element[]):
  { stem: string; renamed: { id: string; name: string }[] } | { problem: string } | null {
  const tag = getHemieBundle(anchor)!;
  const name = tag.bundle_name ?? anchor.name;
  const stem = raw.trim();
  if (!stem || stem === name) return null;
  const members = getHemieBundleMembers(elements, tag.bundle_id);
  const renamed = members.flatMap((member) => (member.name.startsWith(`${name} `)
    ? [{ id: member.id, name: `${stem}${member.name.slice(name.length)}` }]
    : []));
  const parts = elements.flatMap((element) => {
    const other = getHemieBundle(element);
    return element.id !== anchor.id && isHemieBundleAnchor(other) ? [other!.bundle_name ?? element.name] : [];
  });
  const taken = new Set(elements.flatMap((element) => (members.includes(element) ? [] : [element.name])));
  const clash = stem === 'Main' || parts.includes(stem) ? stem : renamed.find((member) => taken.has(member.name))?.name;
  return clash ? { problem: `'${clash}' is already taken: choose another name.` } : { stem, renamed };
}

export function getHemieBundleMembers(elements: Iterable<Element>, bundleId: string): Element[] {
  return [...elements].filter((element) => getHemieBundle(element)?.bundle_id === bundleId);
}

/** The members of the roof part over a bay or conservatory (its slopes and their glazing); empty when it has none. */
export function partRoofMembers(elements: Iterable<Element>, partId: string): Element[] {
  const all = [...elements];
  const anchor = all.find((element) => {
    const tag = getHemieBundle(element);
    return tag?.kind === 'roof' && (tag.parameters as RoofParameters | undefined)?.part === partId;
  });
  return anchor ? getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id) : [];
}

/**
 * The bay or conservatory whose roof (or roof glazing) this is: the part a roof part roofs, or,
 * for a part's own roof saved before roofs were roof parts, the part itself. Undefined for anything else.
 */
export function partOfRoof(element: Element | null | undefined): string | undefined {
  const tag = getHemieBundle(element);
  if (tag?.kind === 'roof') return tag.part;
  return tag && tag.role.startsWith('roof') ? tag.bundle_id : undefined;
}

/** A straight wall a bundle can be placed on: a two-point vertical opaque wall that is not itself a member. */
export function isHemieBundleHost(element: Element | null | undefined): element is BuildingElementOpaque {
  return element?.type === 'BuildingElementOpaque'
    && element.coordinates.length === 2
    && !element.is_external_door
    && (element.pitch === undefined || isVerticalPitch(element.pitch))
    && !getHemieBundle(element)
    && getHostSplit(element)?.piece !== 'strip'
    && !element.extra_json?.dormer_bundle;
}

type V = [number, number];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1]];
const scale = (a: V, k: number): V => [a[0] * k, a[1] * k];
const round3 = (n: number) => Math.round(n * 1000) / 1000;

interface HostFrame {
  start: V;
  length: number;
  /** Along the host wall. */
  t: V;
  /** Outward: the side the wall faces (right of its direction). */
  n: V;
  level: number;
  base: number;
  height: number;
}

/**
 * A host wall split where a bay or conservatory adjoins it: each piece (the host itself keeps
 * its id and name) carries the bundle, the wall's whole line before the split, and which piece
 * it is. The span is gone from the model, so every reader (areas, thermal bridges, the FHS and
 * HEMIE conversions, the CSV) sees the same walls; deleting the bundle joins the pieces again.
 */
export interface HostSplitTag {
  bundle_id: string;
  line: Array<{ x: number; y: number; z: number }>;
  /** start: the wall before the span; end: after it; strip: over a bay lower than the wall. */
  piece: 'start' | 'end' | 'strip';
  /** The piece that is the host wall itself. */
  host?: true;
}

export const HOST_SPLIT_KEY = 'hemie_host_split';

export function getHostSplit(element: Element | null | undefined): HostSplitTag | null {
  const tag = element?.extra_json?.[HOST_SPLIT_KEY] as Partial<HostSplitTag> | undefined;
  return tag?.bundle_id && Array.isArray(tag.line) && tag.piece ? tag as HostSplitTag : null;
}

/**
 * What a part stores of its storey, moved `dz` storeys with the element (a floor move): a split
 * wall's whole line, and a roof's storey. Null when it stores none.
 */
export function partStoreyMovePatch(element: Element, dz: number): Pick<Element, 'extra_json'> | null {
  const split = getHostSplit(element);
  if (split) return { extra_json: { ...element.extra_json, [HOST_SPLIT_KEY]: { ...split, line: split.line.map((q) => ({ ...q, z: q.z + dz })) } } };
  const tag = getHemieBundle(element);
  const level = (tag?.parameters as { level?: unknown } | undefined)?.level;
  if (tag?.kind !== 'roof' || typeof level !== 'number') return null;
  return { extra_json: { ...element.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, level: level + dz } } } };
}

function hostFrame(host: BuildingElementOpaque): HostFrame {
  const [A, B] = host.coordinates;
  const length = Math.hypot(B.x - A.x, B.y - A.y);
  const t: V = [(B.x - A.x) / length, (B.y - A.y) / length];
  return {
    start: [A.x, A.y],
    length,
    t,
    n: [t[1], -t[0]],
    level: Math.floor(A.z),
    base: host.base_height ?? 0,
    height: host.height,
  };
}

/**
 * Where `p` falls against the host wall: its distance along the wall (kept on the wall), the
 * point there, and its distance outward from the wall (negative inside).
 */
export function onHost(host: BuildingElementOpaque, p: { x: number; y: number }): { along: number; out: number; point: { x: number; y: number } } {
  const f = hostFrame(host);
  const dx = p.x - f.start[0];
  const dy = p.y - f.start[1];
  const along = Math.min(Math.max(dx * f.t[0] + dy * f.t[1], 0), f.length);
  const point = add(f.start, scale(f.t, along));
  return { along, out: dx * f.n[0] + dy * f.n[1], point: { x: point[0], y: point[1] } };
}

function bearing(a: V, b: V, offset: number): number | undefined {
  return drawnLineBearing360({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, offset) ?? undefined;
}

/** `<prefix>-<n>` for the first n no bundle uses (a renamed part keeps its id, so names cannot tell). */
export function uniqueBundleId(prefix: string, existing: Iterable<string> = []): string {
  const taken = new Set(existing);
  for (let i = 1; ; i += 1) {
    if (!taken.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
  }
}

function uniqueStem(kind: string, existingNames: Iterable<string>): string {
  const names = [...existingNames];
  for (let i = 1; ; i += 1) {
    const stem = `${kind} ${i}`;
    if (!names.some((name) => name === stem || name.startsWith(`${stem} `))) return stem;
  }
}

function wall(f: HostFrame, a: V, b: V, height: number, offset: number, extra: Record<string, unknown>) {
  const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return {
    coordinates: [{ x: a[0], y: a[1], z: f.level }, { x: b[0], y: b[1], z: f.level }],
    width: round3(width),
    height,
    area: round3(width * height),
    pitch: 90,
    orientation360: bearing(a, b, offset),
    base_height: f.base,
    extra_json: extra,
  };
}

/** A window `width` wide, centred in wall a→b, from `sill` above the wall base. */
function windowIn(f: HostFrame, a: V, b: V, sill: number, width: number, height: number, offset: number, extra: Record<string, unknown>) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: V = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const p = add(a, scale(u, (length - width) / 2));
  const q = add(a, scale(u, (length + width) / 2));
  const base = round3(f.base + sill);
  return {
    coordinates: [{ x: p[0], y: p[1], z: f.level }, { x: q[0], y: q[1], z: f.level }],
    width: round3(width),
    height: round3(height),
    area: round3(width * height),
    pitch: 90,
    orientation360: bearing(a, b, offset),
    base_height: base,
    free_area_height: round3(height),
    mid_height: round3(base + height / 2),
    max_window_open_area: openAreaOf(width, round3(height)),
    extra_json: extra,
  };
}

function polygon(points: V[], z: number) {
  return points.map(([x, y]) => ({ x, y, z }));
}

/** A floor's construction cells. The converter's `with_floor_construction` (shared_walls.rs) fills the same cells: keep the two in step. */
const FLOOR_FIELDS = ['floor_type', 'depth_basement_floor', 'thickness_walls'] as const;

/** The floor fields a conservatory floor takes from the dwelling's ground floor. */
function floorFieldsFrom(ground: BuildingElementGround | null | undefined): Record<string, unknown> {
  if (!ground) return {};
  const { floor_type, depth_basement_floor, thickness_walls } = ground;
  const fabric = Object.fromEntries(Object.entries(ground.extra_json ?? {}).filter(([key]) => key !== 'hemie_bundle'));
  return { floor_type, depth_basement_floor, thickness_walls, extra_json: fabric };
}

/**
 * The construction a conservatory's internal wall takes from its host wall, in extra_json: the
 * host's construction resistance (its layers', its stored R, or R = 1/U − Rsi − Rse from its U, the
 * surface resistances an external wall's U includes), its areal heat capacity and mass
 * distribution, all for the whole wall (`construction_basis` full). Not its layers: they are an
 * external wall's, and layers on an internal wall read as half the wall.
 */
function hostConstruction(host: BuildingElementOpaque): Record<string, unknown> {
  const extra = host.extra_json ?? {};
  const record = host as unknown as Record<string, unknown>;
  const stored = (key: string) => [extra[key], record[key]].find((value) => value !== undefined && value !== null && value !== '');
  const u = elementFabricU(host);
  const r = elementFabricR(host) ?? (u !== undefined && u > 0 ? convertUvalueToResistance(u, 90) : undefined);
  return Object.fromEntries(Object.entries({
    thermal_resistance_construction: r === undefined ? undefined : Math.round(r * 1e4) / 1e4,
    areal_heat_capacity: stored('areal_heat_capacity'),
    mass_distribution_class: stored('mass_distribution_class'),
    construction_basis: 'full',
  }).filter(([, value]) => value !== undefined));
}

export interface BundleDraftInput<P> {
  host: BuildingElementOpaque;
  parameters: P;
  /** The ground floor under the host wall, whose floor type and fabric a new conservatory floor takes. */
  groundFloor?: BuildingElementGround | null;
  /** A bay above the ground floor only: it stands over outside air, so it has an exposed floor (`bayOverAir`). */
  overAir?: boolean;
  existingNames: Iterable<string>;
  /** Bundle ids already in the model: a new bundle's id differs from them all. */
  existingBundleIds?: Iterable<string>;
  globalOrientationOffset: number;
  /** The host wall is split where the bundle adjoins it: nothing is netted from it. */
  split?: boolean;
  /** Regenerating: the bundle keeps its id, name and member names. */
  bundleId?: string;
  bundleName?: string;
  names?: Record<string, string>;
  /**
   * A conservatory's wall glazing the user sized, by role (its width, height and sill above the
   * wall base), and how many walls it had: on the same walls (as many), each is drawn that size on
   * its wall again; otherwise a role names another wall, and its glazing follows the dwarf wall.
   */
  sized?: { walls: number; glazing: Record<string, { width: number; height: number; sill: number }> };
}

export interface HemieBundleDraft {
  bundleId: string;
  members: HemieBundleMemberDraft[];
}

const OLD_WINDOW_WIDTH = (facet: number) => round3(facet - 2 * WINDOW_INSET);

/** A bay as earlier builds saved it: a side angle, a roof chosen on the bay, one front and one side window size. */
interface SavedBay {
  sideAngle?: number;
  roof?: string;
  windowWidth?: number;
  windowHeight?: number;
  sideWindows?: boolean;
  sideWindowWidth?: number;
  sideWindowHeight?: number;
}

/**
 * A bay's saved parameters in today's terms; nothing drawn changes. A bay saved with a side angle
 * (degrees to the host wall) gets the front width that angle gives. A bay saved before its windows
 * were sized by hand reads the windows it had (the facet less 0.1 m at each end). Its front and
 * side window sizes become the front, left and right windows; a size equal to the default its
 * facet gives (as placement wrote it) follows the facet from now on. A roof chosen on the bay is
 * read on open as a roof part over it (`partRoofsOnOpen`); a 'none' roof stays none.
 */
export function bayParameters(saved: BayParameters & SavedBay, host?: BuildingElementOpaque | null): BayParameters {
  let p = saved;
  if (typeof p.frontWidth !== 'number' && typeof p.sideAngle === 'number') {
    const { sideAngle, ...rest } = p;
    const taper = sideAngle >= 90 ? 0 : p.depth / Math.tan((sideAngle * Math.PI) / 180);
    p = { ...rest, frontWidth: round3(p.openingWidth - 2 * taper) };
  }
  if (typeof p.windowHeight === 'number' && typeof p.windowWidth !== 'number') {
    p = {
      ...p,
      windowWidth: OLD_WINDOW_WIDTH(bayFront(p)),
      ...(p.sideWindows ? { sideWindowWidth: OLD_WINDOW_WIDTH(baySide(p)), sideWindowHeight: p.windowHeight } : {}),
    };
  }
  const { windowWidth, windowHeight, sideWindows, sideWindowWidth, sideWindowHeight, roof, ...rest } = p;
  const out: BayParameters = { ...rest, ...(roof === 'none' ? { roof } : {}) };
  // Drawn only with both sizes, as those builds drew it.
  const sized = (width?: number, height?: number): BayWindow | undefined => (given(width) && given(height) ? { width, height } : undefined);
  const front = sized(windowWidth, windowHeight);
  const side = sideWindows ? sized(sideWindowWidth, sideWindowHeight) : undefined;
  if (!front && !side) return out;
  const H = host ? bayWallHeight(host, out) : undefined;
  const followed = (w: BayWindow, facet: number): BayWindow => {
    const d = H === undefined ? null : defaultBayWindow(facet, H);
    return d && w.width === d.width && w.height === d.height ? {} : w;
  };
  return {
    ...out,
    ...(front ? { frontWindow: followed(front, bayFront(out)) } : {}),
    ...(side ? { leftWindow: followed(side, baySide(out)), rightWindow: followed(side, baySide(out)) } : {}),
  };
}

const bayWallHeight = (host: BuildingElementOpaque, p: BayParameters) => (typeof p.wallHeight === 'number' ? p.wallHeight : host.height);
const bayFront = (p: BayParameters) => p.frontWidth ?? p.openingWidth;
const baySide = (p: BayParameters) => Math.hypot(p.depth, (p.openingWidth - bayFront(p)) / 2);
/** A window's sill: typed, or centred on the bay height. */
const baySill = (p: BayParameters, H: number, height: number) => (typeof p.sillHeight === 'number' ? p.sillHeight : (H - height) / 2);
const given = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The bay's shape: a bow when it states facets, canted when its front is narrower than its opening, else a box. */
export function bayShape(p: BayParameters): BayShape {
  if (given(p.facets)) return 'bow';
  return given(p.frontWidth) && p.frontWidth < p.openingWidth - 1e-9 ? 'canted' : 'box';
}

/**
 * A facet's window when no size is typed: 0.15 m in from each end, 1.5 m high (less on a low
 * bay); no width on a facet too short for one. It follows the facet as the bay changes.
 */
function defaultBayWindow(facet: number, H: number): { width?: number; height: number } {
  const width = round3(facet - 2 * 0.15);
  return { ...(width >= MIN_FACET ? { width } : {}), height: round3(Math.min(H, 1.5, Math.max(0.5, H - 0.9))) };
}

/** The Bay tool's shape between clicks, changed by keys (`bayDrawKey`): box, canted (45° sides) or bow, and a bow's facets. */
export interface BayDraft {
  shape: BayShape;
  facets: number;
}

export const EMPTY_BAY_DRAFT: BayDraft = { shape: 'box', facets: 5 };
const BAY_SHAPES: BayShape[] = ['box', 'canted', 'bow'];
/** A bow's facet counts: odd, so its middle facet is the front (HEM:EPC enters that facet as the front). */
const BOW_FACETS = [3, 5, 7, 9];

/** The shape C changes the Bay tool to next. */
export const nextBayShape = (shape: BayShape): BayShape => BAY_SHAPES[(BAY_SHAPES.indexOf(shape) + 1) % BAY_SHAPES.length];

/**
 * A key pressed while placing a bay: C cycles box, canted and bow, and 3, 5, 7 or 9 set a bow's
 * facets (an odd count, so the middle facet is the front).
 * Null for any other key.
 */
export function bayDrawKey(
  draft: BayDraft,
  event: { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
): BayDraft | null {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key.toLowerCase() === 'c') return { ...draft, shape: nextBayShape(draft.shape) };
  return /^[3579]$/.test(event.key) && draft.shape === 'bow' ? { ...draft, facets: Number(event.key) } : null;
}

/** The shape parameters a bay is placed with: a canted bay's front is the opening less the projection at each end; a bow's facets. */
export function bayShapeParameters(draft: BayDraft, openingWidth: number, depth: number): Pick<BayParameters, 'frontWidth' | 'facets'> {
  if (draft.shape === 'canted') return { frontWidth: roundToTwoDecimals(openingWidth - 2 * depth) };
  return draft.shape === 'bow' ? { facets: draft.facets } : {};
}

/** What placement gives a bay of this shape: a front window, and side windows too when its sides are splayed. Each at its facet's default size. */
export function bayWindowsAtPlacement(shape: BayShape): Pick<BayParameters, BayWindowKey> {
  return shape === 'box' ? { frontWindow: {} } : { frontWindow: {}, leftWindow: {}, rightWindow: {} };
}

interface BayFacet {
  from: V;
  to: V;
  length: number;
  role: string;
  label: string;
  /** The window key that sizes this facet's window. */
  window: BayWindowKey;
}

/**
 * The bay's walls, from the opening's end `a` to its end `b`: two sides and a front (box or
 * canted), or the facets of an arc through both ends and the projection (bow), the middle facet the
 * front. Each with its role and the window that goes in it.
 */
function bayFacets(f: HostFrame, p: BayParameters): BayFacet[] {
  const c = add(f.start, scale(f.t, p.centre));
  const a = add(c, scale(f.t, -p.openingWidth / 2));
  const b = add(c, scale(f.t, p.openingWidth / 2));
  const taper = (p.openingWidth - bayFront(p)) / 2;
  const pt = (v: V) => ({ x: v[0], y: v[1] });
  const corners: V[] = given(p.facets)
    ? [a, ...arcFacetCorners(pt(a), pt(b), pt(add(c, scale(f.n, p.depth))), p.facets).map((q): V => [q.x, q.y]), b]
    : [a, add(add(a, scale(f.t, taper)), scale(f.n, p.depth)), add(add(b, scale(f.t, -taper)), scale(f.n, p.depth)), b];
  const n = corners.length - 1;
  const front = Math.floor(n / 2);
  return corners.slice(0, -1).map((from, i) => {
    const to = corners[i + 1];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (i === front) return { from, to, length, role: 'front-wall', label: 'front', window: 'frontWindow' };
    const window = i < front ? 'leftWindow' : 'rightWindow';
    if (i === 0) return { from, to, length, role: 'left-wall', label: 'left side', window };
    if (i === n - 1) return { from, to, length, role: 'right-wall', label: 'right side', window };
    return { from, to, length, role: `facet-${i}-wall`, label: `wall ${i + 1}`, window };
  });
}

/** The bay's corners in plan, from one end of its opening round to the other. */
export function bayPlanCorners(host: BuildingElementOpaque, p: BayParameters): Array<{ x: number; y: number }> {
  const facets = bayFacets(hostFrame(host), p);
  return [...facets.map((q) => q.from), facets[facets.length - 1].to].map(([x, y]) => ({ x, y }));
}

/** A facet's window as drawn: its typed size, else its facet's default; null when it has none. */
function bayWindowSize(p: BayParameters, facet: BayFacet, H: number): { width: number; height: number } | null {
  const w = p[facet.window];
  if (!w) return null;
  const d = defaultBayWindow(facet.length, H);
  const width = w.width ?? d.width;
  return given(width) ? { width, height: w.height ?? d.height } : null;
}

/** Each facet's window as drawn, for the panel's placeholders: its width and height, or null. */
export function bayWindowsDrawn(host: BuildingElementOpaque, p: BayParameters): Record<BayWindowKey, { width?: number; height: number } | null> {
  const H = bayWallHeight(host, p);
  const facets = bayFacets(hostFrame(host), p);
  return Object.fromEntries(BAY_WINDOWS.map((key) => {
    const facet = facets.find((q) => q.window === key)!;
    return [key, p[key] ? { ...defaultBayWindow(facet.length, H), ...p[key] } : null];
  })) as Record<BayWindowKey, { width?: number; height: number } | null>;
}

const WINDOW_WORDS: Record<BayWindowKey, [string, string]> = {
  frontWindow: ['front window', 'front facet'],
  leftWindow: ['left window', 'left facets'],
  rightWindow: ['right window', 'right facets'],
};

/** Why these parameters cannot be drawn on this host, or null. Missing inputs are not problems (`hemieBundleMissing`). */
export function bayParametersProblem(host: BuildingElementOpaque, p: BayParameters): string | null {
  const f = hostFrame(host);
  const H = bayWallHeight(host, p);
  if (!(p.depth > 0) || !(p.openingWidth > 0)) return 'Give the bay a projection and an opening width above 0.';
  if (given(p.facets)) {
    if (!BOW_FACETS.includes(p.facets)) return 'Give a bow bay 3, 5, 7 or 9 facets.';
    if (p.depth > p.openingWidth / 2 + 1e-6) return `Give a bow bay a projection of no more than half its opening (${roundToTwoDecimals(p.openingWidth / 2)} m).`;
  } else {
    const front = bayFront(p);
    if (!(front >= MIN_FACET && front <= p.openingWidth)) return `Give the front facet width from ${MIN_FACET} m to the opening width (${roundToTwoDecimals(p.openingWidth)} m).`;
  }
  if (!(H > 0 && H <= host.height)) return `Give the bay wall height above 0 m and no more than the wall height (${host.height} m), or leave it blank.`;
  if (p.centre - p.openingWidth / 2 < -1e-6 || p.centre + p.openingWidth / 2 > f.length + 1e-6) return `The opening runs past the ends of '${host.name}' (${roundToTwoDecimals(f.length)} m long).`;
  const facets = bayFacets(f, p);
  for (const key of BAY_WINDOWS) {
    const width = p[key]?.width;
    const facet = Math.min(...facets.flatMap((q) => (q.window === key ? [q.length] : [])));
    const [window, side] = WINDOW_WORDS[key];
    if (given(width) && !(width > 0 && width <= facet + 1e-6)) return `Give the ${window} a width above 0 m and no more than the ${side} (${roundToTwoDecimals(facet)} m).`;
  }
  if (given(p.sillHeight) && p.sillHeight < 0) return 'Give the sill a height of 0 m or more, or leave it blank to centre the windows.';
  const heights = facets.flatMap((q) => bayWindowSize(p, q, H)?.height ?? []);
  if (heights.some((h) => !(h > 0) || baySill(p, H, h) + h > H + 1e-6)) return `The windows reach above the bay walls (${roundToTwoDecimals(H)} m): lower the sill or the window height.`;
  return null;
}

/**
 * A bay's walls, windows and floor. Its roof is a roof part over its footprint (the roof owner
 * draws it); `roofFaces`, that roof's faces above the eaves, set the walls' tops.
 */
export function buildBayBundleDraft(input: BundleDraftInput<BayParameters> & { roofFaces?: Array<{ ring: P3[] }> }): HemieBundleDraft {
  const { host, parameters: p, globalOrientationOffset: offset } = input;
  const f = hostFrame(host);
  const stem = input.bundleName ?? uniqueStem('Bay', input.existingNames);
  const bundleId = input.bundleId ?? uniqueBundleId(`bay-${host.name}`, input.existingBundleIds);
  const name = (role: string, label: string) => input.names?.[role] ?? `${stem} ${label}`;
  const tag = (role: string, extra: Partial<HemieBundleTag> = {}) => ({
    hemie_bundle: { kind: 'bay', bundle_id: bundleId, role, host_wall: host.name, ...extra },
  });
  const H = bayWallHeight(host, p);
  const facets = bayFacets(f, p);
  // The walls' tops follow the roof over them: level at the eaves, or rising under a gable.
  const faces = input.roofFaces ?? [];
  const walls = facets.map((q) => {
    const { height, geometry_face } = wallTopUnderRoof(faces, { x: q.from[0], y: q.from[1] }, { x: q.to[0], y: q.to[1] }, H);
    const anchor = q.role === 'front-wall';
    return {
      ...q,
      name: name(q.role, q.label),
      updates: wall(f, q.from, q.to, height, offset, {
        // A bow is one curved wall: no corners between its facets (thermal bridges).
        ...tag(q.role, { ...(anchor ? { parameters: p, bundle_name: stem } : {}), ...(given(p.facets) ? { curved: true as const } : {}) }),
        ...(anchor && !input.split ? { parent_netting_area: round3(p.openingWidth * H) } : {}),
        ...(geometry_face ? { geometry_face } : {}),
      }),
    };
  });
  // The anchor first: it holds the parameters. Then the walls from one end of the opening to the other.
  const ordered = [...walls.filter((w) => w.role === 'front-wall'), ...walls.filter((w) => w.role !== 'front-wall')];
  const members: HemieBundleMemberDraft[] = ordered.map((w) => ({
    role: w.role,
    type: 'BuildingElementOpaque',
    name: w.name,
    parent_element: w.role === 'front-wall' ? host.name : null,
    updates: w.updates,
  }));
  // Each facet with a window: its size typed, else its facet's default, centred unless a sill is given.
  for (const w of ordered) {
    const size = bayWindowSize(p, w, H);
    if (!size) continue;
    const role = w.role.replace(/-wall$/, '-window');
    members.push({
      role,
      type: 'BuildingElementTransparent',
      name: name(role, `${w.label.replace(/ side$/, '')} window`),
      parent_element: w.name,
      updates: windowIn(f, w.from, w.to, baySill(p, H, size.height), Math.min(size.width, w.length), size.height, offset, tag(role)),
    });
  }
  const corners = [...facets.map((q) => q.from), facets[facets.length - 1].to];
  let twice = 0;
  for (let i = 0; i < corners.length; i += 1) {
    const [x0, y0] = corners[i];
    const [x1, y1] = corners[(i + 1) % corners.length];
    twice += x0 * y1 - x1 * y0;
  }
  const footprint = round3(Math.abs(twice) / 2);
  // HEMIE enters a bay floor only on the ground floor: there it adds to the floor's area and
  // exposed perimeter. Over a lower bay (or the dwelling) the floor is internal and not drawn.
  // Its construction is the ground floor's it extends, which the converter derives, so it stores
  // none: only what the user types on it (`with_floor_construction`).
  if (f.level === 0) {
    members.push({
      role: 'floor',
      type: 'BuildingElementGround',
      name: name('floor', 'floor'),
      parent_element: null,
      updates: {
        coordinates: polygon(corners, f.level),
        width: 0,
        height: 0,
        area: footprint,
        perimeter: round3(facets.reduce((sum, q) => sum + q.length, 0)),
        extra_json: tag('floor'),
      },
    });
  } else if (input.overAir) {
    // Over outside air (an oriel): its underside is an exposed floor, on the same footprint the
    // zone's floor area counts (zoneDerivation, undrawnBayFloors). Its fabric is the exposed
    // floor's, as for any drawn element.
    const front = facets.find((q) => q.role === 'front-wall')!;
    members.push({
      role: 'floor',
      type: 'BuildingElementOpaque',
      name: name('floor', 'floor'),
      parent_element: null,
      updates: {
        coordinates: polygon(corners, f.level),
        width: round3(footprint / p.depth),
        height: round3(p.depth),
        area: footprint,
        pitch: 180,
        orientation360: bearing(front.from, front.to, offset),
        base_height: round3(f.base),
        extra_json: tag('floor'),
      },
    });
  }
  return { bundleId, members };
}

/**
 * A bay's footprint in plan from its walls: their ends in order round the middle. A bay's footprint
 * is convex (box, canted or bow), so the order by angle is the order round it.
 */
function bayFootprint(walls: Element[]): Array<{ x: number; y: number }> {
  const ends = new Map<string, { x: number; y: number }>();
  for (const { x, y } of walls.flatMap((w) => w.coordinates.slice(0, 2))) ends.set(`${x.toFixed(4)},${y.toFixed(4)}`, { x, y });
  const pts = [...ends.values()];
  const cx = pts.reduce((sum, q) => sum + q.x, 0) / pts.length;
  const cy = pts.reduce((sum, q) => sum + q.y, 0) / pts.length;
  return pts.sort((q, r) => Math.atan2(q.y - cy, q.x - cx) - Math.atan2(r.y - cy, r.x - cx));
}

/** The middle of a bay's footprint, in plan. */
function bayMiddle(host: BuildingElementOpaque, p: BayParameters): { x: number; y: number } {
  const f = hostFrame(host);
  const middle = add(add(f.start, scale(f.t, p.centre)), scale(f.n, p.depth / 2));
  return { x: middle[0], y: middle[1] };
}

/** Whether a bay on the storey `offset` from this one stands over (or under) this bay's footprint. */
function bayStacked(host: BuildingElementOpaque, p: BayParameters, elements: Iterable<Element>, offset: 1 | -1): boolean {
  const f = hostFrame(host);
  const point = bayMiddle(host, p);
  // A placeholder not yet drawn (External shading, a vent, an appliance) has no coordinates: it is on no storey.
  const above = [...elements].filter((element) => Math.floor(element.coordinates?.[0]?.z ?? NaN) === f.level + offset);
  const bays = new Map<string, Element[]>();
  for (const element of above) {
    const tag = getHemieBundle(element);
    if (tag?.kind === 'bay') bays.set(tag.bundle_id, [...(bays.get(tag.bundle_id) ?? []), element]);
  }
  return [...bays.values()].some((members) => {
    const walls = members.filter((m) => getHemieBundle(m)!.role.endsWith('-wall') && m.coordinates.length >= 2);
    return walls.length >= 3 && isPointInPolygon2D(point, bayFootprint(walls));
  });
}

/**
 * Whether a bay above covers this one. A covered bay has no roof: HEM:EPC enters a roof only on
 * the top bay of a stack, as the converter does.
 */
export function bayCoveredAbove(host: BuildingElementOpaque, p: BayParameters, elements: Iterable<Element>): boolean {
  return bayStacked(host, p, elements, 1);
}

/**
 * Whether a bay above the ground floor stands over outside air (an oriel): no bay below it, and no
 * floor of the storey below under it. Its underside is then an exposed floor.
 */
export function bayOverAir(host: BuildingElementOpaque, p: BayParameters, elements: Iterable<Element>): boolean {
  const level = hostFrame(host).level;
  if (level === 0 || bayStacked(host, p, elements, -1)) return false;
  const point = bayMiddle(host, p);
  return ![...elements].some((element) => (element.coordinates?.length ?? 0) >= 3
    && Math.floor(element.coordinates[0].z) === level - 1
    && (element.type === 'BuildingElementGround' || (element as { pitch?: number }).pitch === 180)
    && isPointInPolygon2D(point, element.coordinates));
}

const BAY_NEEDS_BAY_BELOW = 'On an existing building, a bay above the ground floor needs a bay below it.';

/**
 * Why the elements `moving` cannot all go to storey `level`, or null. A floor move takes a part
 * whole (`moveSet`), so each bay and conservatory among them is checked on its wall at that storey,
 * as placing it there is; no part goes below the ground floor. `epc`: an existing building on HEM:EPC.
 */
export function partFloorMoveProblem(elementsById: Record<string, Element>, moving: Iterable<string>, level: number, epc: boolean): string | null {
  const ids = new Set(moving);
  const all = Object.values(elementsById);
  const staying = all.filter((element) => !ids.has(element.id));
  for (const id of ids) {
    const element = elementsById[id];
    const tag = getHemieBundle(element);
    if (level < 0 && (tag || getHostSplit(element) || element?.extra_json?.dormer_bundle)) {
      return 'A bay, conservatory, dormer or roof part cannot go below the ground floor.';
    }
    if (tag?.role !== 'front-wall' || tag.kind === 'roof') continue;
    const host = hemieBundleHost(element, all);
    const p = hemieBundleParameters(element, all);
    if (!host || !p) continue;
    const there = { ...host, coordinates: host.coordinates.map((q) => ({ ...q, z: level })) } as BuildingElementOpaque;
    const problem = tag.kind === 'bay'
      ? bayParametersProblem(there, p as BayParameters) ?? (epc && bayNeedsBayBelow(there, p as BayParameters, staying) ? BAY_NEEDS_BAY_BELOW : null)
      : conservatoryParametersProblem(there, p as ConservatoryParameters);
    if (problem) return problem;
  }
  return null;
}

/**
 * Whether HEMIE (an existing building on HEM:EPC) cannot take this bay: it stands above the
 * ground floor with no bay below it. HEMIE enters a bay floor only on the ground floor. FHS and a
 * HEM:EPC new build convert the drawn elements, so the bay takes an exposed floor over outside
 * air (`bayOverAir`).
 */
function bayNeedsBayBelow(host: BuildingElementOpaque, p: BayParameters, elements: Iterable<Element>): boolean {
  return hostFrame(host).level > 0 && !bayStacked(host, p, elements, -1);
}

/** Whether a bay has the floor what is under it gives: a ground-floor bay and a bay over outside air have one, a bay over a bay or the dwelling none. */
function bayFloorMatches(host: BuildingElementOpaque, p: BayParameters, members: Element[], elements: Element[]): boolean {
  const floor = members.find((member) => getHemieBundle(member)?.role === 'floor');
  // On the ground a ground floor; over outside air an exposed floor; over a bay or the dwelling none.
  const wanted = hostFrame(host).level === 0 ? 'BuildingElementGround' : bayOverAir(host, p, elements) ? 'BuildingElementOpaque' : undefined;
  return floor?.type === wanted;
}

/**
 * A conservatory's saved parameters in today's terms. One saved with a wall glazing fraction
 * reads it as the dwarf wall that draws the same glazing: `H − fraction × H`, the expression the
 * glazing was drawn with, so no value changes (H: its eaves height, else `hostHeight`). A roof it
 * states, and a roof glazing share saved before it was asked, are read on open
 * (`partRoofsOnOpen`).
 */
export function conservatoryParameters(
  saved: ConservatoryParameters & { wallGlazingFraction?: number },
  hostHeight?: number,
): ConservatoryParameters {
  const { wallGlazingFraction: fraction, ...rest } = saved;
  const H = given(rest.wallHeight) ? rest.wallHeight : hostHeight;
  return given(fraction) && H !== undefined && !given(rest.dwarfWallHeight) ? { ...rest, dwarfWallHeight: H - fraction * H } : rest;
}

const conservatoryWallHeight = (host: BuildingElementOpaque, p: ConservatoryParameters) => (given(p.wallHeight) ? p.wallHeight : host.height);
const fractionProblem = (value: number | undefined, label: string) => (given(value) && !(value > 0 && value <= 1)
  ? `Give the ${label} above 0 and up to 1.`
  : null);

/** The footprint a conservatory stands on: drawn, or a rectangle on one saved before footprints were drawn. */
export function conservatoryFootprint(p: ConservatoryParameters): FootprintPoint[] {
  if (p.footprint?.length) return p.footprint;
  const { centre = 0, width = 0, depth = 0 } = p;
  return [
    { along: centre - width / 2, out: 0 },
    { along: centre - width / 2, out: depth },
    { along: centre + width / 2, out: depth },
    { along: centre + width / 2, out: 0 },
  ];
}

const FOOTPRINT_TOL = 1e-6;

/** A rectangle square to the host wall: a saved lean-to or dual roof over one reads as a roof part (`partRoofsOnOpen`). */
export function isRectangularFootprint(fp: FootprintPoint[]): boolean {
  return fp.length === 4
    && Math.abs(fp[0].along - fp[1].along) < FOOTPRINT_TOL
    && Math.abs(fp[2].along - fp[3].along) < FOOTPRINT_TOL
    && Math.abs(fp[1].out - fp[2].out) < FOOTPRINT_TOL;
}

/** The plan area of a footprint (m²). */
export function footprintArea(fp: FootprintPoint[]): number {
  let twice = 0;
  for (let i = 0; i < fp.length; i += 1) {
    const p = fp[i];
    const q = fp[(i + 1) % fp.length];
    twice += p.along * q.out - q.along * p.out;
  }
  return Math.abs(twice) / 2;
}

/** The footprint's span along the host wall: what the conservatory adjoins. */
export const footprintSpan = (fp: FootprintPoint[]) => fp[fp.length - 1].along - fp[0].along;

function segmentsCross(p: FootprintPoint, q: FootprintPoint, r: FootprintPoint, s: FootprintPoint): boolean {
  const cross = (o: FootprintPoint, a: FootprintPoint, b: FootprintPoint) => (a.along - o.along) * (b.out - o.out) - (a.out - o.out) * (b.along - o.along);
  const d1 = cross(r, s, p);
  const d2 = cross(r, s, q);
  const d3 = cross(p, q, r);
  const d4 = cross(p, q, s);
  return ((d1 > FOOTPRINT_TOL && d2 < -FOOTPRINT_TOL) || (d1 < -FOOTPRINT_TOL && d2 > FOOTPRINT_TOL))
    && ((d3 > FOOTPRINT_TOL && d4 < -FOOTPRINT_TOL) || (d3 < -FOOTPRINT_TOL && d4 > FOOTPRINT_TOL));
}

/** Why a footprint cannot stand on this host, or null. */
export function footprintProblem(host: BuildingElementOpaque, fp: FootprintPoint[]): string | null {
  const f = hostFrame(host);
  if (fp.length < 4) return 'Draw the conservatory with at least three walls: click its corners out from the wall and back to it.';
  const [first, last] = [fp[0], fp[fp.length - 1]];
  if (Math.abs(first.out) > FOOTPRINT_TOL || Math.abs(last.out) > FOOTPRINT_TOL) return 'Start and finish the conservatory on its wall.';
  if (!(footprintSpan(fp) >= MIN_FACET)) return `Give the conservatory at least ${MIN_FACET} m along its wall.`;
  if (first.along < -1e-6 || last.along > f.length + 1e-6) return `The conservatory runs past the ends of '${host.name}' (${roundToTwoDecimals(f.length)} m long).`;
  if (fp.slice(1, -1).some((q) => !(q.out > 0.05))) return 'Draw the conservatory\'s corners out from the wall, on the outside.';
  if (!(Math.max(...fp.map((q) => q.out)) >= MIN_FACET)) return `Give the conservatory a projection of at least ${MIN_FACET} m.`;
  const n = fp.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(fp[i], fp[(i + 1) % n], fp[j], fp[(j + 1) % n])) return 'The conservatory\'s walls cross: draw its corners in order around it.';
    }
  }
  return null;
}

export function conservatoryParametersProblem(host: BuildingElementOpaque, p: ConservatoryParameters): string | null {
  const f = hostFrame(host);
  const fp = conservatoryFootprint(p);
  if (!p.footprint?.length && (!((p.width ?? 0) >= MIN_FACET) || !((p.depth ?? 0) >= MIN_FACET))) return `Give the conservatory a width and a projection of at least ${MIN_FACET} m.`;
  if (given(p.wallHeight) && !(p.wallHeight > 0)) return 'Give the eaves height above 0 m.';
  const H = conservatoryWallHeight(host, p);
  // Glazing above it on every wall: the converter enters each wall's glazed share (above 0).
  if (given(p.dwarfWallHeight) && !(p.dwarfWallHeight >= 0 && p.dwarfWallHeight < H)) return `Give the dwarf wall from 0 m to below the eaves height (${roundToTwoDecimals(H)} m).`;
  const fraction = fractionProblem(p.roofGlazingFraction, 'roof glazed share');
  if (fraction) return fraction;
  const footprint = footprintProblem(host, fp);
  if (footprint) return footprint;
  if (f.level !== 0) return 'A conservatory is a single storey on the ground: place it on a ground-floor wall.';
  return null;
}

/**
 * The corners between `a` and `b` of an arc through `through`, cut into `facets` equal facets:
 * a curved (bow) front drawn as straight walls. Empty when the three points are in line.
 */
export function arcFacetCorners(
  a: { x: number; y: number },
  b: { x: number; y: number },
  through: { x: number; y: number },
  facets: number,
): Array<{ x: number; y: number }> {
  const d = 2 * (a.x * (b.y - through.y) + b.x * (through.y - a.y) + through.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9 || facets < 2) return [];
  const sq = (p: { x: number; y: number }) => p.x * p.x + p.y * p.y;
  const cx = (sq(a) * (b.y - through.y) + sq(b) * (through.y - a.y) + sq(through) * (a.y - b.y)) / d;
  const cy = (sq(a) * (through.x - b.x) + sq(b) * (a.x - through.x) + sq(through) * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  const angle = (p: { x: number; y: number }) => Math.atan2(p.y - cy, p.x - cx);
  const turn = (from: number, to: number) => {
    let t = to - from;
    while (t <= -Math.PI) t += 2 * Math.PI;
    while (t > Math.PI) t -= 2 * Math.PI;
    return t;
  };
  const start = angle(a);
  // The sweep from a to b that passes through `through`.
  let sweep = turn(start, angle(b));
  const toThrough = turn(start, angle(through));
  const passes = sweep > 0 ? toThrough > 0 && toThrough < sweep : toThrough < 0 && toThrough > sweep;
  if (!passes) sweep = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
  return Array.from({ length: facets - 1 }, (_, i) => {
    const t = start + (sweep * (i + 1)) / facets;
    return { x: round3(cx + r * Math.cos(t)), y: round3(cy + r * Math.sin(t)) };
  });
}

/**
 * A footprint from corners clicked in plan, the first and last on the host wall: in the host
 * wall's frame, ends on the wall, in order of increasing distance along it.
 */
export function footprintFromCorners(host: BuildingElementOpaque, corners: Array<{ x: number; y: number }>, arcCorners: Iterable<number> = []): FootprintPoint[] {
  const arcs = new Set(arcCorners);
  const fp = corners.map((p, i): FootprintPoint => {
    const at = onHost(host, p);
    const f = hostFrame(host);
    const along = (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
    return { along: round3(along), out: round3(at.out), ...(arcs.has(i) ? { arc: true as const } : {}) };
  });
  fp[0] = { ...fp[0], out: 0 };
  fp[fp.length - 1] = { ...fp[fp.length - 1], out: 0 };
  return fp[0].along <= fp[fp.length - 1].along ? fp : [...fp].reverse();
}

/** The Conservatory tool's draft between clicks. */
export interface ConservatoryDraft {
  /** The next segment is an arc: its end is clicked, then a point it passes through. */
  arc: boolean;
  facets: number;
  arcEnd: { x: number; y: number } | null;
  /** Indices of the clicked corners an arc put on a curve. */
  arcCorners: number[];
}

export const EMPTY_CONSERVATORY_DRAFT: ConservatoryDraft = { arc: false, facets: 5, arcEnd: null, arcCorners: [] };

/**
 * A key pressed while drawing a conservatory: C switches the next segment between straight and a
 * curve, and 2–9 set a curve's facets. Null for any other key.
 */
export function conservatoryDrawKey(
  draft: ConservatoryDraft,
  event: { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
): ConservatoryDraft | null {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key.toLowerCase() === 'c') return { ...draft, arc: !draft.arc, arcEnd: null };
  return /^[2-9]$/.test(event.key) && draft.arc ? { ...draft, facets: Number(event.key) } : null;
}

/**
 * One click of the Conservatory tool after its first (on the wall): a corner, an arc's end or
 * the point it passes through, or the click back on the wall that closes the footprint. Returns
 * the corners and draft after it, or a tip saying why the click did nothing.
 */
export function conservatoryClick(
  host: BuildingElementOpaque,
  points: Array<{ x: number; y: number }>,
  draft: ConservatoryDraft,
  click: { x: number; y: number },
): { points: Array<{ x: number; y: number }>; draft: ConservatoryDraft; footprint?: FootprintPoint[] } | { tip: string } {
  const last = points[points.length - 1];
  if (draft.arc) {
    if (!draft.arcEnd) return { points, draft: { ...draft, arcEnd: click } };
    const corners = arcFacetCorners(last, draft.arcEnd, click, draft.facets);
    if (!corners.length) return { tip: 'Click off the straight line, where the curve passes.' };
    const first = points.length;
    return {
      points: [...points, ...corners, draft.arcEnd],
      draft: { ...draft, arc: false, arcEnd: null, arcCorners: [...draft.arcCorners, ...corners.map((_, i) => first + i)] },
    };
  }
  const at = onHost(host, click);
  const onWall = Math.abs(at.out) < 0.15 && Math.hypot(at.point.x - click.x, at.point.y - click.y) < 0.15 + Math.abs(at.out);
  if (onWall && points.length >= 3) {
    const corners = [...points, at.point];
    const footprint = footprintFromCorners(host, corners, draft.arcCorners);
    const problem = footprintProblem(host, footprint);
    if (problem) return { tip: problem };
    // Closed on the wall: the conservatory is placed on it.
    return { points: corners, draft, footprint };
  }
  if (!(at.out > 0.05)) return { tip: points.length >= 3 ? 'Click back on the wall to close it.' : 'Click the corners outside the wall.' };
  return { points: [...points, click], draft };
}

/** The roles and labels of a footprint's walls, by edge: left side, front, then each further wall, right side. */
function footprintWallRole(i: number, edges: number): { role: string; label: string } {
  if (i === 0) return { role: 'left-wall', label: 'left side' };
  if (i === edges - 1) return { role: 'right-wall', label: 'right side' };
  if (i === 1) return { role: 'front-wall', label: 'front' };
  return { role: `facet-${i}-wall`, label: `wall ${i + 1}` };
}

/** The glazing role that goes with a wall role. */
const glazingRole = (wallRole: string) => wallRole.replace(/-wall$/, '-glazing');

/**
 * A conservatory's walls, wall glazing and floor. Its roof is a roof part over its footprint (the
 * roof owner draws it); `roofFaces`, that roof's faces above the eaves, set the walls' tops.
 */
export function buildConservatoryBundleDraft(input: BundleDraftInput<ConservatoryParameters> & { roofFaces?: Array<{ ring: P3[] }> }): HemieBundleDraft {
  const { host, parameters: p, globalOrientationOffset: offset } = input;
  const f = hostFrame(host);
  const stem = input.bundleName ?? uniqueStem('Conservatory', input.existingNames);
  const bundleId = input.bundleId ?? uniqueBundleId(`conservatory-${host.name}`, input.existingBundleIds);
  const name = (role: string, label: string) => input.names?.[role] ?? `${stem} ${label}`;
  const tag = (role: string, extra: Partial<HemieBundleTag> = {}) => ({
    hemie_bundle: {
      kind: 'conservatory',
      bundle_id: bundleId,
      role,
      host_wall: host.name,
      ...(p.conservatoryType ? { conservatory_type: p.conservatoryType } : {}),
      ...(p.conservatoryType === 'unheated' && p.adjacentSpaceType ? { adjacent_space_type: p.adjacentSpaceType } : {}),
      ...extra,
    },
  });
  const fp = conservatoryFootprint(p);
  const at = (q: FootprintPoint): V => add(add(f.start, scale(f.t, q.along)), scale(f.n, q.out));
  const pts = fp.map(at);
  const edges = fp.length - 1;
  const span = footprintSpan(fp);
  const H = conservatoryWallHeight(host, p);
  // The walls' tops follow the roof over them: level at the eaves, or rising under a gable.
  const faces = input.roofFaces ?? [];
  // Non-separated, the conservatory is part of the dwelling and the wall it adjoins is internal.
  const nets = p.conservatoryType === 'non-separated' && !input.split ? { parent_netting_area: round3(span * f.height) } : {};
  const walls = Array.from({ length: edges }, (_, i) => {
    const { role, label } = footprintWallRole(i, edges);
    const anchor = role === 'front-wall';
    const curved = !!(fp[i].arc || fp[i + 1].arc);
    const top = wallTopUnderRoof(faces, { x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] }, H);
    return {
      role,
      label,
      from: pts[i],
      to: pts[i + 1],
      height: top.height,
      extra: {
        ...tag(role, { ...(anchor ? { parameters: p, bundle_name: stem } : {}), ...(curved ? { curved: true } : {}) }),
        ...(anchor ? nets : {}),
        ...(top.geometry_face ? { geometry_face: top.geometry_face } : {}),
      },
    };
  });
  const wallNames = Object.fromEntries(walls.map((w) => [w.role, name(w.role, w.label)]));
  // The anchor first: it holds the parameters.
  const ordered = [...walls.filter((w) => w.role === 'front-wall'), ...walls.filter((w) => w.role !== 'front-wall')];
  const members: HemieBundleMemberDraft[] = ordered.map((w) => ({
    role: w.role,
    type: 'BuildingElementOpaque',
    name: wallNames[w.role],
    parent_element: w.role === 'front-wall' ? host.name : null,
    updates: wall(f, w.from, w.to, w.height, offset, w.extra),
  }));
  // Each wall is glazed across its width, from the top of the dwarf wall to the eaves, once the
  // dwarf wall is given.
  if (given(p.dwarfWallHeight)) {
    // The dwarf wall is the same height all round; a wall set back under a lean-to stands taller
    // than the eaves, and its glazing runs on up to its own top.
    const sill = p.dwarfWallHeight;
    const sized = input.sized?.walls === edges ? input.sized.glazing : {};
    for (const w of ordered) {
      const role = glazingRole(w.role);
      const length = Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1]);
      // A glazing the user sized keeps its size, centred on its wall and within its length and top.
      const kept = sized[role];
      const height = kept ? Math.min(kept.height, w.height) : round3(w.height - sill);
      members.push({
        role,
        type: 'BuildingElementTransparent',
        name: name(role, `${w.label === 'front' ? 'front' : w.label.replace(/ side$/, '')} glazing`),
        parent_element: wallNames[w.role],
        updates: kept
          ? windowIn(f, w.from, w.to, Math.min(kept.sill, w.height - height), Math.min(kept.width, length), height, offset, tag(role, { sized: true }))
          : windowIn(f, w.from, w.to, sill, length, height, offset, tag(role)),
      });
    }
  }
  const area = footprintArea(fp);
  const fields = floorFieldsFrom(input.groundFloor);
  members.push({
    role: 'floor',
    type: 'BuildingElementGround',
    name: name('floor', 'floor'),
    parent_element: null,
    updates: {
      ...fields,
      coordinates: polygon(pts, f.level),
      width: 0,
      height: 0,
      area: round3(area),
      perimeter: round3(walls.reduce((sum, w) => sum + Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1]), 0)),
      extra_json: { ...(fields.extra_json as Record<string, unknown> | undefined), ...tag('floor') },
    },
  });
  // The span taken out of the host wall stays as an internal wall between the conservatory and the
  // dwelling, with the host wall's height and construction: each target takes it as it takes any
  // drawn internal wall, and it bounds the conservatory as a room.
  if (input.split && p.keepWall !== false) {
    // An internal wall has no facing.
    const line: Record<string, unknown> = wall(f, pts[0], pts[pts.length - 1], f.height, offset, { ...hostConstruction(host), ...tag('partition') });
    delete line.orientation360;
    members.push({
      role: 'partition',
      type: 'BuildingElementAdjacentConditionedSpace',
      name: name('partition', 'internal wall'),
      parent_element: null,
      updates: line as HemieBundleMemberDraft['updates'],
    });
  }
  return { bundleId, members };
}

/** How to bring a bundle's members to a new draft: update by role, add new roles, remove the rest. */
export function planBundleUpdate(existing: Element[], draft: HemieBundleDraft): {
  update: Record<string, Record<string, unknown>>;
  add: HemieBundleMemberDraft[];
  remove: string[];
} {
  const byRole = new Map(existing.map((element) => [getHemieBundle(element)!.role, element]));
  const update: Record<string, Record<string, unknown>> = {};
  const add: HemieBundleMemberDraft[] = [];
  for (const member of draft.members) {
    const current = byRole.get(member.role);
    // A bay's floor stores no type of its own: one whose storey changed (a ground floor moved up
    // over outside air, an exposed floor moved down to the ground) is drawn new, as that storey's.
    const retyped = !!current && member.role === 'floor' && getHemieBundle(current)!.kind === 'bay' && current.type !== member.type;
    if (!current || retyped) {
      add.push(member);
      continue;
    }
    byRole.delete(member.role);
    // Keep what the user set on the element (its fabric, opening type, a floor's type); the
    // bundle owns the geometry, its tag, the wall profile and the netted opening. A new conservatory
    // floor takes its type and fabric from the ground floor (a bay floor stores none: the converter
    // gives it the ground floor's), and a new internal wall its construction from the host wall; an
    // existing one keeps its own.
    const authored = { ...current.extra_json };
    delete authored.geometry_face;
    delete authored.parent_netting_area;
    delete authored.hemie_bundle;
    const { extra_json: extra, ...rest } = member.updates;
    const updates: Record<string, unknown> = rest;
    for (const key of FLOOR_FIELDS) {
      if (key in current) delete updates[key];
    }
    // A shaped wall's face owns its height (the store refuses a height beside an unchanged face):
    // the height goes only with a new face.
    if (readProfiledLineFace(extra) && sameProfiledLineFace(extra, current.extra_json)) delete updates.height;
    update[current.id] = {
      ...updates,
      parent_element: member.parent_element,
      extra_json: { ...extra, ...authored, hemie_bundle: extra.hemie_bundle },
    };
  }
  return { update, add, remove: [...byRole.values()].map((element) => element.id) };
}

/** Member names by role, so a regenerated bundle keeps them. */
export function bundleMemberNames(members: Element[]): Record<string, string> {
  return Object.fromEntries(members.map((element) => [getHemieBundle(element)!.role, element.name]));
}

/** A window in a conservatory's wall or roof: its opening type defaults to closed. */
export function isConservatoryGlazing(window: Element, elementsById: Record<string, Element>): boolean {
  const all = Object.values(elementsById);
  const host = all.find((element) => element.name === window.parent_element);
  // On its wall, or on its roof (the conservatory's own, or its roof part's slope).
  const part = partOfRoof(host);
  return (part ? getHemieBundle(all.find((element) => getHemieBundle(element)?.bundle_id === part)) : getHemieBundle(host))?.kind === 'conservatory';
}

/** HEMIE's opening types for a window (its schema `WindowType`). The DESNZ guidance gives no default. */
export const WINDOW_OPENING_TYPES = [
  'closed', 'full opening', 'half opening top', 'half opening vertical bottom', 'half opening vertical top',
  'top third opening', 'sliding window', 'sliding glass door', 'hinged glass door',
  'central dual air flow path', 'top dual air flow path', 'multi air flow path',
] as const;

export function conservatoryGlazingOpeningType(window: Element): string | null {
  const sections = window.extra_json?.window_sections;
  const first = Array.isArray(sections) ? (sections[0] as { window_type?: unknown } | undefined) : undefined;
  return typeof first?.window_type === 'string' ? first.window_type : null;
}

/** How many opening parts each opening type has (a closed section has none), as HEMIE counts them. */
const OPENING_PART_COUNT: Readonly<Record<string, number>> = {
  closed: 0, 'top dual air flow path': 2, 'central dual air flow path': 2, 'multi air flow path': 3,
};

export type WindowSectionInput = Readonly<{ windowType: string; widthFraction?: number; openingAngle?: string }>;

/** A window's sections, left to right: opening type, width fraction and opening angle (standard when not stated). */
export function windowSections(window: Element): WindowSectionInput[] {
  const sections = window.extra_json?.window_sections;
  if (!Array.isArray(sections)) return [];
  return sections.map((raw) => {
    const section = (raw ?? {}) as { window_type?: unknown; width_fraction?: unknown; window_part_list?: unknown };
    const parts = Array.isArray(section.window_part_list) ? section.window_part_list as { opening_angle_category?: unknown }[] : [];
    const angle = parts[0]?.opening_angle_category;
    return {
      windowType: typeof section.window_type === 'string' ? section.window_type : '',
      ...(typeof section.width_fraction === 'number' && { widthFraction: section.width_fraction }),
      ...(typeof angle === 'string' && { openingAngle: angle }),
    };
  });
}

/**
 * The windows one opening-type choice sets at once: each with one section at most. Conservatory glazing has its own
 * choice, and a window of several sections is set on its own (one message says how many were not changed).
 */
export function openingTypeBulkWindows(windows: readonly Element[], elementsById: Readonly<Record<string, Element>>): Element[] {
  return windows.filter((w) => windowSections(w).length <= 1 && !isConservatoryGlazing(w, elementsById as Record<string, Element>));
}

/** The window's extra_json with this opening type on its one section, which keeps its opening angle. */
export function withOpeningType(window: Element, windowType: string): Record<string, unknown> {
  return withWindowSections(window, [{ ...windowSections(window)[0], windowType }]);
}

/** The window's extra_json with these sections; an opening angle other than standard is stated on each of the section's parts. */
export function withWindowSections(window: Element, sections: readonly WindowSectionInput[]): Record<string, unknown> {
  const rest = { ...window.extra_json };
  delete rest.window_sections;
  if (!sections.length) return rest;
  return {
    ...rest,
    window_sections: sections.map((section) => {
      const parts = OPENING_PART_COUNT[section.windowType] ?? 1;
      return {
        window_type: section.windowType,
        ...(section.widthFraction !== undefined && { width_fraction: section.widthFraction }),
        ...(section.openingAngle && section.openingAngle !== 'standard' && parts > 0
          && { window_part_list: Array.from({ length: parts }, () => ({ opening_angle_category: section.openingAngle })) }),
      };
    }),
  };
}

/** The window's extra_json with one section of this opening type, or none (the default). */
export function withConservatoryGlazingOpeningType(window: Element, windowType: string | null): Record<string, unknown> {
  const rest = { ...window.extra_json };
  delete rest.window_sections;
  return windowType ? { ...rest, window_sections: [{ window_type: windowType }] } : rest;
}

/** The ground floor the wall stands on: the floor-0 ground element just inside it. */
export function groundFloorUnderWall(host: BuildingElementOpaque, elements: Element[]): BuildingElementGround | null {
  const f = hostFrame(host);
  const inside = add(add(f.start, scale(f.t, f.length / 2)), scale(f.n, -0.1));
  return (elements.find((element) => element.type === 'BuildingElementGround'
    && !getHemieBundle(element)
    && isPointInPolygon2D({ x: inside[0], y: inside[1] }, element.coordinates)) as BuildingElementGround | undefined) ?? null;
}

type P2 = [number, number];
/** Plan distance within which two edges lie on one line, the shortest shared length, and the side probe, in metres. */
const BAY_ON_LINE_M = 0.05;
const BAY_MIN_LENGTH_M = 0.05;
const BAY_SIDE_PROBE_M = 0.1;
const ringEdges = (ring: P2[]) => ring.map((a, i): [P2, P2] => [a, ring[(i + 1) % ring.length]!]);
const ringInside = (p: P2, ring: P2[]) => ringEdges(ring).reduce((odd, [a, b]) =>
  ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) ? !odd : odd), false);

/** The length of edge along which `a` and `b` meet, one on each side (`shared_edges` in the converter's shared_walls.rs). */
function sharedEdgeLength(ringA: P2[], ringB: P2[]): number {
  let total = 0;
  for (const [a, b] of ringEdges(ringA)) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < BAY_MIN_LENGTH_M) continue;
    const u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    const off = (p: P2) => Math.abs(u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0]));
    const at = (t: number): P2 => [a[0] + u[0] * t, a[1] + u[1] * t];
    for (const [c, d] of ringEdges(ringB)) {
      if (off(c) > BAY_ON_LINE_M || off(d) > BAY_ON_LINE_M) continue;
      const [sc, sd] = [u[0] * (c[0] - a[0]) + u[1] * (c[1] - a[1]), u[0] * (d[0] - a[0]) + u[1] * (d[1] - a[1])];
      const [s, e] = [Math.max(Math.min(sc, sd), 0), Math.min(Math.max(sc, sd), l)];
      if (e - s <= BAY_MIN_LENGTH_M) continue;
      const m = at((s + e) / 2);
      const n: P2 = [-u[1] * BAY_SIDE_PROBE_M, u[0] * BAY_SIDE_PROBE_M];
      const [left, right]: P2[] = [[m[0] + n[0], m[1] + n[1]], [m[0] - n[0], m[1] - n[1]]];
      const aLeft = ringInside(left, ringA);
      if (aLeft !== ringInside(right, ringA) && ringInside(left, ringB) !== ringInside(right, ringB) && aLeft !== ringInside(left, ringB)) {
        total += Math.hypot(at(e)[0] - at(s)[0], at(e)[1] - at(s)[1]);
      }
    }
  }
  return total;
}

/** A floor's plan ring and storey (the lowest z, rounded down), as the converter reads its `coords`. */
function floorPlan(element: Element): { ring: P2[]; level: number } | null {
  const points = element.coordinates;
  if (points.length < 3) return null;
  return { ring: points.map((p): P2 => [p.x, p.y]), level: Math.floor(Math.min(...points.map((p) => p.z))) };
}

/**
 * The ground floor a bay's floor extends, by the converter's rule (`join_bay_floors` in shared_walls.rs): the ground
 * floor of its zone and storey, not a part's, that shares the longest edge with the bay floor; on a tie, the later
 * one. None when no such floor shares an edge with it. The converter gives the bay floor this floor's construction
 * (`with_floor_construction`); the editor shows it. The two stay in step through
 * `crates/vulcan-model-transform/tests/fixtures/bay_floor_ground.json`, which a Rust and a TS test both read.
 */
export function bayFloorGround(floor: Element, elements: Element[]): BuildingElementGround | null {
  const tag = getHemieBundle(floor);
  if (tag?.kind !== 'bay' || tag.role !== 'floor') return null;
  const bay = floorPlan(floor);
  if (!bay) return null;
  let best: BuildingElementGround | null = null;
  let longest = 0;
  for (const element of elements) {
    if (element.type !== 'BuildingElementGround' || getHemieBundle(element) || element.zoneId !== floor.zoneId) continue;
    const plan = floorPlan(element);
    if (!plan || plan.level !== bay.level) continue;
    const shared = sharedEdgeLength(plan.ring, bay.ring);
    if (shared > 0 && shared >= longest) [best, longest] = [element as BuildingElementGround, shared];
  }
  return best;
}

const blankValue = (value: unknown) => value === undefined || value === null || value === '';
/**
 * A floor's own extra_json keys, not its construction: its bundle tag, its total area, the preset it
 * follows (`PRESET_ID_KEY`) and the editor's marks. As the converter's `with_floor_construction`.
 */
const ownFloorKey = (key: string) => key === 'hemie_bundle' || key === 'total_area' || key === PRESET_ID_KEY || key.startsWith('_');

/**
 * The bay floor's construction inputs that are the ground floor's (`bayFloorGround`): each floor field and
 * extra_json input the ground floor states, with the bay floor's own value if it has one.
 */
function bayFloorInputs(floor: Element, ground: BuildingElementGround): Array<{ key: string; extra: boolean; own: unknown; ground: unknown }> {
  const fields = floor as unknown as Record<string, unknown>;
  const from = ground as unknown as Record<string, unknown>;
  const inputs: Array<{ key: string; extra: boolean; own: unknown; ground: unknown }> = [];
  for (const key of FLOOR_FIELDS) inputs.push({ key, extra: false, own: fields[key], ground: from[key] });
  for (const [key, value] of Object.entries(ground.extra_json ?? {})) {
    if (!ownFloorKey(key)) inputs.push({ key, extra: true, own: floor.extra_json?.[key], ground: value });
  }
  return inputs.filter((input) => !blankValue(input.ground));
}

/**
 * A floor with the construction it takes: a bay floor's blank floor fields and extra_json inputs are the ground
 * floor's under its host wall, as the converter fills them (`with_floor_construction`); what the user typed on it
 * stays. Any other floor, or a bay floor with no ground floor under its host wall, is itself.
 */
export function bayFloorConstruction<E extends Element>(floor: E, elements: Element[]): E {
  const ground = bayFloorGround(floor, elements);
  if (!ground) return floor;
  const blanks = bayFloorInputs(floor, ground).filter((input) => blankValue(input.own));
  if (!blanks.length) return floor;
  const take = (extra: boolean) => Object.fromEntries(blanks.flatMap((input) => (input.extra === extra ? [[input.key, input.ground]] : [])));
  return { ...floor, ...take(false), extra_json: { ...floor.extra_json, ...take(true) } };
}

/**
 * Opening a model: a bay floor saved with a copy of its ground floor's construction (drawn before it took the ground
 * floor's) drops each value equal to the ground floor's, so a later ground floor edit reaches it. A value that differs
 * is the user's and stays. One open-notice line per value. With no ground floor chosen it drops nothing.
 */
export function bayFloorConstructionOnOpen(state: Pick<HemieBundleStore, 'elementsById'>): { lines: string[]; changed: Record<string, Element> } {
  const all = Object.values(state.elementsById);
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const floor of all) {
    const ground = bayFloorGround(floor, all);
    if (!ground) continue;
    const copies = bayFloorInputs(floor, ground).filter((input) => JSON.stringify(input.own) === JSON.stringify(input.ground));
    if (!copies.length) continue;
    const extra = { ...floor.extra_json };
    const fields: Record<string, undefined> = {};
    for (const { key, extra: inExtra } of copies) {
      if (inExtra) delete extra[key];
      else fields[key] = undefined;
    }
    changed[floor.id] = { ...floor, ...fields, extra_json: extra } as Element;
    for (const { key } of copies) {
      // Lower case as the other open lines, but a label that starts with a symbol (U-value).
      const label = resolveFieldLabelContent(key, undefined, ground.type).replace(/^[A-Z](?=[a-z ])/, (c) => c.toLowerCase());
      lines.push(openNoticeLine({ what: `${floor.name} ${label}`, after: `taken from ground floor '${ground.name}'`, why: "it was a copy of the ground floor's value" }));
    }
  }
  return { lines, changed };
}

const ON_HOST_TOL = 0.01;

/**
 * The anchor's host wall: by the bundle's `host_wall`, else by the anchor's parent (a rename
 * remaps the parent, so a bundle saved before `host_wall` was remapped still finds its wall).
 */
export function hemieBundleHost(anchor: Element, elements: Iterable<Element>): BuildingElementOpaque | null {
  const tag = getHemieBundle(anchor);
  const all = [...elements];
  const named = (name: unknown) => all.find((element) => element.name === name && element.zoneId === anchor.zoneId && isHemieBundleHost(element));
  const host = (named(tag?.host_wall) ?? named(anchor.parent_element) ?? null) as BuildingElementOpaque | null;
  // Split for this bundle: read along the whole wall it was drawn on.
  const split = getHostSplit(host);
  if (host && tag && split?.bundle_id === tag.bundle_id) {
    const [a, b] = split.line;
    return { ...host, ...lineUpdates(a, b, host.height) };
  }
  return host;
}

/**
 * Why a bundle no longer fits its host wall, or null: the host is gone, or a side wall no longer
 * starts on it (the host moved after the bundle was placed). Shown on the anchor; regenerating
 * the bundle from its parameters places it on the host again.
 */
export function hemieBundleHostProblem(anchor: Element, elements: Iterable<Element>): string | null {
  const tag = getHemieBundle(anchor);
  if (!tag || tag.role !== 'front-wall') return null;
  const all = [...elements];
  const label = tag.kind === 'bay' ? 'bay' : 'conservatory';
  const host = hemieBundleHost(anchor, all);
  if (!host) return `Its host wall '${tag.host_wall}' is gone. Delete the ${label} and place it again.`;
  if (host.name !== tag.host_wall) return `Its host wall '${tag.host_wall}' is now '${host.name}'. Choose Place again to attach the ${label} to it.`;
  const [A, B] = host.coordinates;
  // A split wall moved off the line the bundle was drawn on: the bundle no longer adjoins it.
  const piece = all.find((element) => element.id === host.id)!;
  if (piece !== host) {
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const off = (p: { x: number; y: number }) => Math.abs((p.x - A.x) * dy - (p.y - A.y) * dx) / Math.hypot(dx, dy);
    if (piece.coordinates.some((p) => off(p) > ON_HOST_TOL)) return `'${host.name}' moved off the line the ${label} was drawn on. Delete the ${label} and place it again.`;
  }
  const onHost = (p: { x: number; y: number }) => {
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const k = Math.min(Math.max(((p.x - A.x) * dx + (p.y - A.y) * dy) / (dx * dx + dy * dy), 0), 1);
    return Math.hypot(p.x - (A.x + k * dx), p.y - (A.y + k * dy)) <= ON_HOST_TOL;
  };
  const sides = getHemieBundleMembers(all, tag.bundle_id).filter((m) => ['left-wall', 'right-wall'].includes(getHemieBundle(m)!.role));
  const fits = sides.length === 2 && sides.every((side) => side.coordinates.filter(onHost).length === 1);
  return fits ? null : `The ${label} no longer sits on its host wall '${tag.host_wall}'. Choose Place again to move it onto the wall.`;
}

/** A bundle's parameters, read in today's terms (`bayParameters`, `conservatoryParameters`). */
export function hemieBundleParameters(anchor: Element, elements: Iterable<Element>): HemieBundleParameters | null {
  const tag = getHemieBundle(anchor);
  if (!tag?.parameters) return null;
  return tag.kind === 'bay'
    ? bayParameters(tag.parameters as BayParameters, hemieBundleHost(anchor, elements))
    : conservatoryParameters(tag.parameters as ConservatoryParameters, hemieBundleHost(anchor, elements)?.height);
}

const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/**
 * The required inputs a bundle still lacks, as one sentence naming it, or null. Shown on its
 * anchor as a blocking issue: nothing is drawn or entered for a missing input.
 */
export function hemieBundleMissing(anchor: Element, elements: Iterable<Element>, epc = true): string | null {
  const tag = getHemieBundle(anchor);
  if (tag?.role !== 'front-wall') return null;
  const all = [...elements];
  const p = hemieBundleParameters(anchor, all);
  if (!p) return null;
  const name = tag.bundle_name ?? anchor.name;
  const missing: string[] = [];
  if (tag.kind === 'bay') {
    const bay = p as BayParameters;
    const host = hemieBundleHost(anchor, all);
    // Its bay below was deleted or detached.
    if (epc && host && bayNeedsBayBelow(host, bay, all)) {
      return `'${name}' stands above the ground floor with no bay below it: place a bay below, or delete this one.`;
    }
    // HEM:EPC requires the front window; elsewhere a bay may have none.
    if (epc && host && !bayWindowsDrawn(host, bay).frontWindow?.width) missing.push('a front window');
    // Its roof is a roof part over it, drawn by the Roof tool or the panel's Add roof; a bay above covers it, so it has none.
    if (!bay.roof && !partRoofMembers(all, tag.bundle_id).length && !(host && bayCoveredAbove(host, bay, all))) {
      return [missing.length ? `Give '${name}' ${listed(missing)}.` : '', `'${name}' has no roof. Add its roof.`].filter(Boolean).join(' ');
    }
  } else {
    const conservatory = p as ConservatoryParameters;
    // method-note: fhs-conservatory-drawn
    // Only HEM:EPC's existing building reads the type; elsewhere a drawn conservatory is open to
    // the dwelling.
    if (epc && !conservatory.conservatoryType) return `Choose Separated or Unheated for '${name}'.`;
    if (epc && conservatory.conservatoryType === 'unheated' && !conservatory.adjacentSpaceType) return `Choose the unheated space '${name}' adjoins.`;
    if (epc && conservatory.conservatoryType !== 'non-separated') return null;
    // A blank eaves height is the host wall's (the converter reports it as a default).
    if (!given(conservatory.dwarfWallHeight)) missing.push('a dwarf wall height');
    // Its roof is a roof part over it, drawn by the Roof tool or the panel's Add roof; its glazed
    // share is asked once it has one.
    if (!partRoofMembers(all, tag.bundle_id).length) {
      return [missing.length ? `Give '${name}' ${listed(missing)}.` : '', `'${name}' has no roof. Add its roof.`].filter(Boolean).join(' ');
    }
    if (!given(conservatory.roofGlazingFraction)) missing.push('a roof glazed share');
  }
  return missing.length ? `Give '${name}' ${listed(missing)}.` : null;
}

/** A reshaped footprint keeps which corners are on a curve, corner for corner. */
function keepArcs(fp: FootprintPoint[], before: FootprintPoint[] | undefined): FootprintPoint[] {
  if (!before || before.length !== fp.length) return fp;
  return fp.map((q, i) => (before[i].arc ? { ...q, arc: true as const } : q));
}

/** Where a bundle adjoins its host, along the wall: the span taken out, and a strip of wall left over a bay lower than the wall. */
export interface HostSpan {
  lo: number;
  hi: number;
  /** The wall's height: a change splits it again (the pieces and any strip follow it). */
  height?: number;
  /** The bay's height: the wall above it stays, as a strip over the span. */
  stripFrom?: number;
}

/** The span a bundle takes out of its host wall, or null when it leaves the wall whole (separated or unheated). */
export function bundleHostSpan(kind: HemieBundleKind, host: BuildingElementOpaque, p: HemieBundleParameters): HostSpan | null {
  if (kind === 'bay') {
    const bay = p as BayParameters;
    const H = bayWallHeight(host, bay);
    return { lo: bay.centre - bay.openingWidth / 2, hi: bay.centre + bay.openingWidth / 2, height: host.height, ...(host.height - H > 1e-6 ? { stripFrom: H } : {}) };
  }
  if (kind !== 'conservatory') return null;
  const c = p as ConservatoryParameters;
  if (c.conservatoryType !== 'non-separated') return null;
  const fp = conservatoryFootprint(c);
  return { lo: fp[0].along, hi: fp[fp.length - 1].along, height: host.height };
}

const sameSpan = (a: HostSpan, b: HostSpan) => Math.abs(a.lo - b.lo) < 1e-6 && Math.abs(a.hi - b.hi) < 1e-6
  && Math.abs((a.stripFrom ?? -1) - (b.stripFrom ?? -1)) < 1e-6 && Math.abs((a.height ?? -1) - (b.height ?? -1)) < 1e-6;

/** The pieces of a host split for a bundle. */
export function hostSplitPieces(elements: Iterable<Element>, bundleId: string): Element[] {
  return [...elements].filter((element) => getHostSplit(element)?.bundle_id === bundleId);
}

/** The span a split host has now: from its pieces. */
function currentSpan(pieces: Element[]): HostSpan | null {
  const host = pieces.find((piece) => getHostSplit(piece)!.host) as BuildingElementOpaque | undefined;
  if (!host) return null;
  const f = hostFrame(host);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const start = pieces.find((piece) => getHostSplit(piece)!.piece === 'start');
  const end = pieces.find((piece) => getHostSplit(piece)!.piece === 'end');
  const strip = pieces.find((piece) => getHostSplit(piece)!.piece === 'strip');
  // The wall's height as it was split: the strip's top, else the piece that is not the host.
  const other = [strip, end, start].find((piece) => piece && piece !== host) as BuildingElementOpaque | undefined;
  const height = strip
    ? ((strip as BuildingElementOpaque).base_height ?? 0) - f.base + (strip as BuildingElementOpaque).height
    : other?.height ?? (host as BuildingElementOpaque).height;
  return {
    lo: start ? along(start.coordinates[1]) : 0,
    hi: end ? along(end.coordinates[0]) : f.length,
    height: round3(height),
    ...(strip ? { stripFrom: ((strip as BuildingElementOpaque).base_height ?? 0) - f.base } : {}),
  };
}

/** The store actions a host split uses. */
type SplitStore = Pick<HemieBundleStore, 'elementsById' | 'addElements' | 'updateElementsBulk' | 'removeElement'>;

const lineUpdates = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, height: number) => {
  const width = round3(Math.hypot(b.x - a.x, b.y - a.y));
  return { coordinates: [{ ...a }, { ...b }], width, area: round3(width * height) };
};

/**
 * The spans taken out of walls for bays and conservatories, in plan, with the storey of the wall:
 * an opening into the part, with no wall in it. Over a bay lower than its wall, a strip of wall
 * stays, so that span is not open to the roof above.
 */
export function openHostSpans(elements: Iterable<Element>): Array<{ a: { x: number; y: number }; b: { x: number; y: number }; level: number }> {
  const byBundle = new Map<string, Element[]>();
  for (const element of elements) {
    const split = getHostSplit(element);
    if (split) byBundle.set(split.bundle_id, [...(byBundle.get(split.bundle_id) ?? []), element]);
  }
  return [...byBundle.values()].flatMap((pieces) => {
    if (pieces.some((piece) => getHostSplit(piece)!.piece === 'strip')) return [];
    const { line } = getHostSplit(pieces[0])!;
    const start = pieces.find((piece) => getHostSplit(piece)!.piece === 'start');
    const end = pieces.find((piece) => getHostSplit(piece)!.piece === 'end');
    return [{ a: start?.coordinates[1] ?? line[0], b: end?.coordinates[0] ?? line[1], level: Math.floor(line[0].z) }];
  });
}

/** Whether another bundle stands on one of these pieces (other than the host, which it may share). */
function piecesHostOthers(all: Element[], pieces: Element[]): boolean {
  const names = new Set(pieces.flatMap((piece) => (getHostSplit(piece)!.host ? [] : [piece.name])));
  return all.some((element) => names.has(getHemieBundle(element)?.host_wall ?? ''));
}

/**
 * Joins a host split for this bundle back into one wall: the pieces' openings return to it.
 * Returns the elements as they stand after it (the caller's snapshot is stale once it writes).
 */
export function restoreHost(state: SplitStore, bundleId: string): Record<string, Element> {
  const pieces = hostSplitPieces(Object.values(state.elementsById), bundleId);
  const host = pieces.find((piece) => getHostSplit(piece)!.host);
  const untagged = Object.fromEntries(pieces.map((piece) => {
    const extra = { ...piece.extra_json };
    delete extra[HOST_SPLIT_KEY];
    return [piece.id, { extra_json: extra }];
  }));
  const untag = () => {
    state.updateElementsBulk(untagged);
    return Object.fromEntries(Object.entries(state.elementsById).map(([id, e]) => [id, untagged[id] ? { ...e, ...untagged[id] } as Element : e]));
  };
  // The host wall itself was deleted (or split again for another part): its pieces stay, as ordinary walls.
  if (!host) return untag();
  const tag = getHostSplit(host)!;
  const others = pieces.filter((piece) => piece !== host);
  const names = new Set(others.map((piece) => piece.name));
  // Another part placed on a piece keeps it: the wall stays split, its pieces ordinary walls.
  if (piecesHostOthers(Object.values(state.elementsById), pieces)) return untag();
  const extra = { ...host.extra_json };
  delete extra[HOST_SPLIT_KEY];
  const updates: Record<string, Partial<Element>> = {
    [host.id]: { ...lineUpdates(tag.line[0], tag.line[1], (host as BuildingElementOpaque).height), extra_json: extra } as Partial<Element>,
    ...Object.fromEntries(Object.values(state.elementsById).flatMap((element) => (element.parent_element && names.has(element.parent_element)
      ? [[element.id, { parent_element: host.name }]]
      : []))),
  };
  state.updateElementsBulk(updates);
  for (const piece of others) state.removeElement(piece.id);
  const gone = new Set(others.map((piece) => piece.id));
  return Object.fromEntries(Object.entries(state.elementsById).flatMap(([id, e]) => (gone.has(id) ? [] : [[id, updates[id] ? { ...e, ...updates[id] } as Element : e]])));
}

/**
 * Why the span cannot come out of the host wall (an opening stands in it), or null. A thermal
 * bridge along the wall is not an opening: it stays with the wall, as one that crosses the span
 * always has (an existing building's are hidden, so the user could not move one).
 */
function splitProblem(all: Element[], host: BuildingElementOpaque, span: HostSpan, label: string, pieces: Element[] = []): string | null {
  const f = hostFrame(host);
  const parents = new Set([host.name, ...pieces.map((piece) => piece.name)]);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const inside = all.find((child) => {
    if (!parents.has(child.parent_element ?? '') || (child.coordinates?.length ?? 0) < 2 || getHemieBundle(child)
      || child.type === 'ThermalBridgeLinear') return false;
    const m = along({ x: (child.coordinates[0].x + child.coordinates[1].x) / 2, y: (child.coordinates[0].y + child.coordinates[1].y) / 2 });
    return m > span.lo + 1e-6 && m < span.hi - 1e-6;
  });
  return inside ? `'${inside.name}' is in the part of '${host.name}' the ${label} adjoins: move or delete it first.` : null;
}

/**
 * Takes the span out of the host wall: the wall before it stays the host (or the wall after it,
 * when the span starts at the wall's first point), the wall after it is a new wall, and over a bay
 * lower than the wall a strip of it stays. An opening in the span stops the split.
 */
export function splitHost(state: SplitStore, host: BuildingElementOpaque, bundleId: string, span: HostSpan, label: string): { problem: string } | { pieces: ElementDraft[] } {
  const f = hostFrame(host);
  const all = Object.values(state.elementsById);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const children = all.filter((element) => element.parent_element === host.name && (element.coordinates?.length ?? 0) >= 2);
  const mid = (element: Element) => along({
    x: (element.coordinates[0].x + element.coordinates[1].x) / 2,
    y: (element.coordinates[0].y + element.coordinates[1].y) / 2,
  });
  const problem = splitProblem(all, host, span, label);
  if (problem) return { problem };
  const z = host.coordinates[0].z;
  const at = (d: number) => {
    const p = add(f.start, scale(f.t, d));
    return { x: round3(p[0]), y: round3(p[1]), z };
  };
  const line = [{ ...host.coordinates[0] }, { ...host.coordinates[1] }];
  const hasStart = span.lo > 1e-3;
  const hasEnd = f.length - span.hi > 1e-3;
  const tag = (piece: HostSplitTag['piece'], isHost: boolean) => ({ ...host.extra_json, [HOST_SPLIT_KEY]: { bundle_id: bundleId, line, piece, ...(isHost ? { host: true } : {}) } });
  const taken = new Set(all.map((element) => element.name));
  const named = (stem: string) => {
    for (let i = 2; ; i += 1) {
      const candidate = `${stem} (${i})`;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
  };
  const fields: Record<string, unknown> = { ...host };
  delete fields.id;
  delete fields.name;
  const copy = (updates: Record<string, unknown>, name: string) => ({ ...fields, ...updates, name }) as unknown as ElementDraft;
  const endName = hasStart && hasEnd ? named(host.name) : host.name;
  const drafts: ElementDraft[] = [];
  if (hasStart && hasEnd) drafts.push(copy({ ...lineUpdates(at(span.hi), line[1], host.height), extra_json: tag('end', false) }, endName));
  if (span.stripFrom !== undefined) {
    const height = round3(host.height - span.stripFrom);
    drafts.push(copy({
      ...lineUpdates(at(span.lo), at(span.hi), height),
      height,
      base_height: round3(f.base + span.stripFrom),
      extra_json: tag('strip', false),
    }, named(`${host.name} over the ${label}`)));
  }
  // In one write: openings past the span move to the piece after it, before the
  // host is cut back (a host keeps its openings on it as it changes), and the host keeps the
  // piece before the span (with none, the piece after it).
  state.updateElementsBulk({
    ...(hasStart && hasEnd
      ? Object.fromEntries(children.flatMap((child) => (!getHemieBundle(child) && mid(child) >= span.hi - 1e-6
        ? [[child.id, { parent_element: endName }]]
        : [])))
      : {}),
    [host.id]: (hasStart
      ? { ...lineUpdates(line[0], at(span.lo), host.height), extra_json: tag('start', true) }
      : { ...lineUpdates(at(span.hi), line[1], host.height), extra_json: tag('end', true) }) as Partial<Element>,
  });
  // The new pieces are the caller's to add, last: adding records the undo step.
  return { pieces: drafts };
}

/**
 * Splits a straight wall in two where `point` falls on it (the "Split wall" tool): the wall keeps
 * the part before the point, and the part after it is a new wall with the same fields, its
 * openings with it. Returns the new wall's id, or why it cannot split there.
 */
export function splitWallAt(state: SplitStore, wall: BuildingElementOpaque, point: { x: number; y: number }): { id: string } | { problem: string } {
  const f = hostFrame(wall);
  const d = round3(onHost(wall, point).along);
  if (d < 0.1 || f.length - d < 0.1) return { problem: 'Click further from the wall\'s ends to split it.' };
  const all = Object.values(state.elementsById);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const children = all.filter((element) => element.parent_element === wall.name && (element.coordinates?.length ?? 0) >= 2);
  const across = children.find((child) => {
    const [a, b] = [along(child.coordinates[0]), along(child.coordinates[1])];
    return Math.min(a, b) < d - 1e-6 && Math.max(a, b) > d + 1e-6;
  });
  if (across) return { problem: `'${across.name}' is where the wall would split: split it beside the opening.` };
  if (getHemieBundle(wall) || getHostSplit(wall) || all.some((element) => element.zoneId === wall.zoneId && getHemieBundle(element)?.host_wall === wall.name)) {
    return { problem: `'${wall.name}' has a bay or conservatory on it: split another wall.` };
  }
  const p = add(f.start, scale(f.t, d));
  const at = { x: round3(p[0]), y: round3(p[1]), z: wall.coordinates[0].z };
  const taken = new Set(all.map((element) => element.name));
  let name = '';
  for (let i = 2; !name; i += 1) if (!taken.has(`${wall.name} (${i})`)) name = `${wall.name} (${i})`;
  const fields: Record<string, unknown> = { ...wall };
  delete fields.id;
  delete fields.name;
  // Its openings past the point move to the new wall before the wall is cut back (a wall keeps
  // its openings on it as it changes); the new wall comes last, as adding records the undo step.
  const mid = (e: Element) => along({ x: (e.coordinates[0].x + e.coordinates[1].x) / 2, y: (e.coordinates[0].y + e.coordinates[1].y) / 2 });
  state.updateElementsBulk({
    ...Object.fromEntries(children.flatMap((child) => (mid(child) > d ? [[child.id, { parent_element: name }]] : []))),
    [wall.id]: lineUpdates(wall.coordinates[0], at, wall.height) as Partial<Element>,
  });
  const [id] = state.addElements([{ ...fields, ...lineUpdates(at, wall.coordinates[1], wall.height), name } as unknown as ElementDraft]);
  return { id };
}

/** Bundles part-way through `drawHemieBundle`. */
const drawing = new Set<string>();

/** The store actions a bundle edit uses. */
export interface HemieBundleStore {
  elementsById: Record<string, Element>;
  globalOrientationOffset: number;
  addElements: (elements: ElementDraft[]) => string[];
  updateElementsBulk: (perIdUpdates: Record<string, Partial<Element>>) => void;
  removeElement: (id: string) => void;
  /** Runs writes that follow from the edit in progress (`HistorySlice.writeAs`): they join its undo step. */
  writeAs: <T>(intent: 'derived', write: () => T) => T;
}

/**
 * The store as the calls leave it: each write goes to the store and to this view's elements, so
 * a draw that follows another in one edit reads what the first wrote. The one view of a draw's
 * writes (the store's snapshot is stale once it writes).
 */
export function written(state: HemieBundleStore): HemieBundleStore {
  const elementsById = { ...state.elementsById };
  return {
    ...state,
    elementsById,
    addElements: (drafts) => {
      const ids = state.addElements(drafts);
      ids.forEach((id, i) => { elementsById[id] = { ...drafts[i], id } as Element; });
      return ids;
    },
    updateElementsBulk: (updates) => {
      state.updateElementsBulk(updates);
      for (const [id, u] of Object.entries(updates)) if (elementsById[id]) elementsById[id] = { ...elementsById[id], ...u } as Element;
    },
    removeElement: (id) => {
      state.removeElement(id);
      delete elementsById[id];
    },
  };
}

/**
 * Draws a bundle on `host`: places a new one, or brings `anchor`'s members to these parameters
 * (what the user set on a member stays). Returns the anchor's id, or why it cannot be drawn.
 * `epc`: the model is an existing building on HEM:EPC (`TargetRules.constructionBands`).
 */
export function drawHemieBundle(
  state: HemieBundleStore,
  kind: HemieBundleKind,
  host: BuildingElementOpaque,
  parameters: HemieBundleParameters,
  anchor?: Element,
  epc = true,
  /** The part's roof faces above the eaves, from the roof owner's fit (`drawRoofPart`). */
  roofFaces?: Array<{ ring: P3[] }>,
): { anchorId: string } | { problem: string } {
  const problem = kind === 'bay'
    ? bayParametersProblem(host, parameters as BayParameters)
    : conservatoryParametersProblem(host, parameters as ConservatoryParameters);
  if (problem) return { problem };
  const all = Object.values(state.elementsById);
  // A wall split for one part takes no other: its pieces' record of the whole wall is that part's.
  if (!anchor && (getHostSplit(host) || all.some((element) => element.zoneId === host.zoneId && getHemieBundle(element)?.host_wall === host.name))) {
    return { problem: 'This wall already holds a bay or conservatory: place it on another wall, or delete that part first.' };
  }
  // Elsewhere a new bay with nothing below (an oriel) takes an exposed floor (`bayOverAir`).
  if (!anchor && kind === 'bay' && epc && bayNeedsBayBelow(host, parameters as BayParameters, all)) {
    return { problem: `${BAY_NEEDS_BAY_BELOW} Place that bay first.` };
  }
  const tag = anchor ? getHemieBundle(anchor) : null;
  const members = tag ? getHemieBundleMembers(all, tag.bundle_id) : [];
  // A new bundle takes its span out of the host wall; one saved before that keeps netting it.
  const pieces = tag ? hostSplitPieces(all, tag.bundle_id) : [];
  const span = !tag || pieces.length ? bundleHostSpan(kind, host, parameters) : null;
  const was = pieces.length ? currentSpan(pieces) : null;
  const resplit = !!span && !(was && sameSpan(was, span));
  if (resplit && piecesHostOthers(all, pieces)) {
    return { problem: `Another part is placed on a piece of '${host.name}': delete it before changing where this one meets the wall.` };
  }
  const input = {
    host,
    split: !!span,
    groundFloor: groundFloorUnderWall(host, all),
    existingNames: all.map((element) => element.name),
    existingBundleIds: all.flatMap((element) => getHemieBundle(element)?.bundle_id ?? []),
    globalOrientationOffset: state.globalOrientationOffset,
    ...(tag ? { bundleId: tag.bundle_id, bundleName: tag.bundle_name, names: bundleMemberNames(members) } : {}),
  };
  // The wall glazing the user sized, each with its sill above the wall base.
  const sized = {
    walls: members.filter((m) => getHemieBundle(m)!.role.endsWith('-wall')).length,
    glazing: Object.fromEntries(members.flatMap((m) => {
      const w = m as BuildingElementTransparent;
      return getHemieBundle(m)!.sized ? [[getHemieBundle(m)!.role, { width: w.width, height: w.height, sill: (w.base_height ?? 0) - (host.base_height ?? 0) }]] : [];
    })),
  };
  // A bay a bay above covers has no roof: its roof part goes with this draw, and the bay keeps the
  // roof's parameters to draw it again when it is uncovered. It keeps them until that roof is
  // drawn: the roof owner's draw of the bay under it (`roofFaces`) writes the bay without them.
  const covered = kind === 'bay' && bayCoveredAbove(host, parameters as BayParameters, all);
  const { coveredRoof = (tag?.parameters as BayParameters | undefined)?.coveredRoof, ...uncovered } = parameters as BayParameters;
  const keptRoof = covered && tag ? partRoofMembers(all, tag.bundle_id).map(roofParameters).find(Boolean) ?? coveredRoof : undefined;
  const restored = covered || roofFaces || (tag && partRoofMembers(all, tag.bundle_id).length) ? undefined : coveredRoof;
  const held = keptRoof ?? restored;
  const bay: BayParameters = held ? { ...uncovered, coveredRoof: held } : uncovered;
  const draft = kind === 'bay'
    ? buildBayBundleDraft({
      ...input,
      parameters: bay,
      overAir: bayOverAir(host, parameters as BayParameters, all),
      roofFaces: covered ? [] : roofFaces,
    })
    : buildConservatoryBundleDraft({
      ...input,
      sized,
      parameters: parameters as ConservatoryParameters,
      roofFaces: roofFaces ?? drawnRoofFaces(all, tag, host, parameters as ConservatoryParameters, state.globalOrientationOffset),
    });
  const plan = planBundleUpdate(members, draft);
  if (covered && tag) plan.remove.push(...partRoofMembers(all, tag.bundle_id).map((m) => m.id));
  let result: { anchorId: string } | { problem: string };
  // Every write goes through this view: the roof is refitted to the members, and the wall pieces, as written.
  const view = written(state);
  // Its writes land one by one: the follower leaves this bundle alone until they all have.
  drawing.add(draft.bundleId);
  try {
    const label = kind === 'bay' ? 'bay' : 'conservatory';
    // Checked on the whole wall before anything is written. The wall is split after the members
    // are written, so the bundle stands while its pieces appear.
    if (resplit) {
      const problem = splitProblem(all, host, span!, label, pieces);
      if (problem) return { problem };
    }
    view.updateElementsBulk(plan.update as Record<string, Partial<Element>>);
    for (const id of plan.remove) view.removeElement(id);
    let newPieces: ElementDraft[] = [];
    if (resplit) {
      // Split again from the wall as the restore leaves it.
      if (pieces.length) restoreHost(view, draft.bundleId);
      const split = splitHost(view, view.elementsById[host.id] as BuildingElementOpaque, draft.bundleId, span!, label);
      if ('pieces' in split) newPieces = split.pieces;
    }
    // Added last, in one call: adding records the undo step, so the part and its split are one.
    const memberDrafts = plan.add.map((member) => ({
      ...member.updates,
      name: member.name,
      type: member.type,
      zoneId: host.zoneId,
      parent_element: member.parent_element,
    }) as ElementDraft);
    const added = memberDrafts.length || newPieces.length ? view.addElements([...memberDrafts, ...newPieces]) : [];
    result = { anchorId: anchor?.id ?? added[plan.add.findIndex((member) => member.role === 'front-wall')] };
  } finally {
    drawing.delete(draft.bundleId);
  }
  // A fitted roof over the part is fitted again to its walls as drawn now; the roof owner then
  // draws the walls' tops under it (with `roofFaces`, so this does not repeat). A roof saved as
  // drawn stays as it is until the user refits it.
  // These writes follow the add, which recorded the undo step: they join that step.
  if (kind === 'bay' && restored && !('problem' in result)) {
    const roof = view.writeAs('derived', () => drawRoofPart(view, restored));
    return 'problem' in roof ? roof : result;
  }
  const roofAnchor = !roofFaces && !('problem' in result) ? partRoofMembers(Object.values(view.elementsById), draft.bundleId).find((m) => roofParameters(m)) : undefined;
  const roofP = roofAnchor ? roofParameters(roofAnchor)! : null;
  if (roofAnchor && roofP && !roofP.drawn) {
    const refit = view.writeAs('derived', () => drawRoofPart(view, roofP, roofAnchor));
    if ('problem' in refit) return refit;
  }
  return result;
}

/**
 * The walls' tops under a conservatory's roof saved as drawn (`drawn`), from its stored planes. A
 * fitted roof is fitted again after the walls are drawn and sets their tops then; no roof, none.
 */
function drawnRoofFaces(all: Element[], tag: HemieBundleTag | null, host: BuildingElementOpaque, p: ConservatoryParameters, offset: number): Array<{ ring: P3[] }> {
  const roof = tag ? partRoofMembers(all, tag.bundle_id) : [];
  const anchor = roof.find((m) => roofParameters(m));
  return anchor && roofParameters(anchor)!.drawn ? storedRoofFaces(roof, host, p, offset) : [];
}

/**
 * The faces above the eaves of the roof planes stored over a conservatory, in plan: each plane's
 * height at its corners from its pitch, bearing and base height. A wall's top follows them.
 */
export function storedRoofFaces(roof: Element[], host: BuildingElementOpaque, p: ConservatoryParameters, offset: number): Array<{ ring: P3[] }> {
  const eaves = hostFrame(host).base + conservatoryWallHeight(host, p);
  return roof.flatMap((plane) => {
    const { pitch = 0, base_height: base = eaves, orientation360 = 0 } = plane as { pitch?: number; base_height?: number; orientation360?: number };
    if (plane.type !== 'BuildingElementOpaque' || (plane.coordinates?.length ?? 0) < 3 || pitchFacing(pitch) !== 'up') return [];
    const points = plane.coordinates.map((q): [number, number] => [q.x, q.y]);
    const basis = pitch > 0 ? slopedPolygonPlaneBasis(points, plane.extra_json?._slope_pitch_axis === 'orientation' ? 'orientation' : 'bottom-edge', orientation360, offset) : null;
    const tan = Math.tan((pitch * Math.PI) / 180);
    const rise = ([x, y]: [number, number]) => (basis ? ((x - basis.anchorXY[0]) * basis.upslope2D[0] + (y - basis.anchorXY[1]) * basis.upslope2D[1]) * tan : 0);
    return [{ ring: points.map((q) => ({ x: q[0], y: q[1], z: base - eaves + rise(q) })) }];
  });
}

/** Member rows of a part editor: one per wall, the roof and the floor, and the windows together. */
const PART_ROWS: Array<{ label: string; takes: (role: string) => boolean }> = [
  { label: 'Front', takes: (role) => role === 'front-wall' },
  { label: 'Left side', takes: (role) => role === 'left-wall' },
  { label: 'Right side', takes: (role) => role === 'right-wall' },
  // A footprint's further walls (a canted or curved front, an L), together.
  { label: 'Other walls', takes: (role) => role.startsWith('facet-') && role.endsWith('-wall') },
  // A part's own roof (saved before roofs were roof parts), or the slopes of the roof part over it.
  { label: 'Roof', takes: (role) => (role.startsWith('roof') && !role.includes('glazing')) || role.startsWith('slope:') },
  { label: 'Floor', takes: (role) => role === 'floor' },
  { label: 'Internal wall', takes: (role) => role === 'partition' },
  { label: 'windows', takes: (role) => role.endsWith('-window') || role.endsWith('-glazing') && !role.startsWith('roof') },
  // A rooflight takes other inputs than wall glazing (no close shading): its own row.
  { label: 'Roof glazing', takes: (role) => role.startsWith('roof-glazing') || role.startsWith('glazing:') },
];

/** Element fields a bundle sets itself: geometry, identity and its own tags. */
const BUNDLE_OWNED = new Set([
  'id', 'name', 'zoneId', 'parent_element', 'coordinates', 'width', 'height', 'area', 'perimeter', 'orientation360', 'pitch',
  'base_height', 'mid_height', 'free_area_height', 'max_window_open_area', 'isPlaceholder', 'extra_json', 'floorId',
]);
// A host split piece's tag is the bundle's bookkeeping, not the wall's fabric.
const BUNDLE_OWNED_EXTRA = new Set(['hemie_bundle', HOST_SPLIT_KEY, 'geometry_face', 'parent_netting_area', '_name_auto_sync']);

/** What the user set on an element (its fabric, a window's opening type), as element fields and its extra_json. */
export function authoredFields(element: Element): Record<string, unknown> {
  const record = element as unknown as Record<string, unknown>;
  // Keys starting `_` are the editor's own bookkeeping, not what the user set.
  const own = Object.keys(record).filter((key) => !BUNDLE_OWNED.has(key) && !key.startsWith('_')).sort().map((key) => [key, record[key]]);
  const extra = element.extra_json ?? {};
  const set = Object.keys(extra).filter((key) => !BUNDLE_OWNED_EXTRA.has(key) && !key.startsWith('_') && key !== 'dormer_bundle').sort().map((key) => [key, extra[key]]);
  return { ...Object.fromEntries(own), extra_json: Object.fromEntries(set) };
}

/** Two members agree when this does. */
const authored = (element: Element) => JSON.stringify(authoredFields(element));

export interface HemieBundlePart {
  label: string;
  ids: string[];
  /** The members of the row differ in what the user set on them. */
  mixed: boolean;
}

const ROOM_ROWS: Array<[string, string, string]> = [
  ['slope', 'Room slope', 'room slopes'],
  ['void', 'Void slope', 'void slopes'],
  ['over', 'Ceiling', 'ceiling slopes'],
  ['knee', 'Knee wall', 'knee walls'],
  ['gable', 'Gable', 'gables'],
];

export function hemieBundleParts(members: Element[]): HemieBundlePart[] {
  const kind = getHemieBundle(members[0])?.kind;
  // A roof's slopes, each its own part, named as its member is (without the roof's name).
  if (kind === 'roof') {
    const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
    // A room in the roof: its members in rows, as HEM:EPC names them.
    if (members.some((m) => role(m) === 'knee' || role(m) === 'gable' || role(m) === 'void' || role(m) === 'over')) {
      return ROOM_ROWS.flatMap(([r, one, many]) => {
        const row = members.filter((m) => role(m) === r);
        // A gable's or knee wall's type comes from its edge (party, external), not from the user.
        const set = (m: Element) => JSON.stringify({ ...authoredFields(m), type: undefined });
        return row.length ? [{ label: row.length === 1 ? one : `${row.length} ${many}`, ids: row.map((m) => m.id), mixed: new Set(row.map(set)).size > 1 }] : [];
      });
    }
    const stem = getHemieBundle(members.find((m) => getHemieBundle(m)?.bundle_name) ?? members[0])?.bundle_name ?? '';
    const slopes: Element[] = [];
    const glazing: Element[] = [];
    for (const m of members) (role(m) === 'glazing' ? glazing : slopes).push(m);
    return [
      ...slopes.map((m) => ({ label: m.name.startsWith(`${stem} `) ? m.name.slice(stem.length + 1) : m.name, ids: [m.id], mixed: false })),
      ...(glazing.length ? [{ label: `Roof glazing (${glazing.length})`, ids: glazing.map((m) => m.id), mixed: new Set(glazing.map(authored)).size > 1 }] : []),
    ];
  }
  return PART_ROWS.flatMap(({ label, takes }) => {
    const row = members.filter((member) => takes(getHemieBundle(member)!.role));
    if (!row.length) return [];
    const name = label !== 'windows' ? label
      : kind === 'conservatory' ? `Wall glazing (${row.length})`
        : `Windows (${row.length})`;
    return [{ label: name, ids: row.map((member) => member.id), mixed: new Set(row.map(authored)).size > 1 }];
  });
}

/**
 * The bay and conservatory step of `deletionSet`: a bundle goes whole, with any member and with its
 * host wall (a bundle has no meaning without it), but for a conservatory's kept internal wall, which
 * goes alone. Returns every id, the bundles' names and the anchor updates that go with the removal.
 */
export function expandHemieBundles(elementsById: Record<string, Element>, ids: string[]): {
  ids: string[];
  names: string[];
  /** The anchors to update with the removal: a conservatory whose kept wall alone goes records no wall. */
  updates: Record<string, Partial<Element>>;
} {
  const all = Object.values(elementsById);
  const out = new Set(ids);
  const names: string[] = [];
  const updates: Record<string, Partial<Element>> = {};
  // Each bundle by its anchor: deleted with any member, or with its host wall. A conservatory's
  // kept internal wall goes on its own: the conservatory stays and draws no wall again.
  for (const anchor of all) {
    const tag = getHemieBundle(anchor);
    if (!tag || !isHemieBundleAnchor(tag)) continue;
    const members = getHemieBundleMembers(all, tag.bundle_id);
    const hostGone = tag.kind !== 'roof' && out.has(hemieBundleHost(anchor, all)?.id ?? '');
    const going = members.filter((member) => out.has(member.id));
    if (!hostGone && !going.length) continue;
    if (!hostGone && going.every((member) => getHemieBundle(member)!.role === 'partition')) {
      updates[anchor.id] = { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, keepWall: false } } } };
      continue;
    }
    for (const member of members) out.add(member.id);
    // A part's roof goes with it.
    if (tag.kind !== 'roof') for (const member of partRoofMembers(all, tag.bundle_id)) out.add(member.id);
    names.push(tag.bundle_name ?? anchor.name);
  }
  return { ids: [...out], names, updates };
}

/** Makes a bundle's members ordinary elements: they keep their geometry and fabric, not the bundle. */
export function detachHemieBundle(state: Pick<HemieBundleStore, 'elementsById' | 'updateElementsBulk'>, bundleId: string): void {
  const all = Object.values(state.elementsById);
  // The pieces of the wall it split, then its members and its roof's, become ordinary elements as
  // they stand (in that order: a bundle gone with its wall still split would join the wall again).
  const members = [...getHemieBundleMembers(all, bundleId), ...partRoofMembers(all, bundleId)];
  for (const [elements, key] of [[hostSplitPieces(all, bundleId), HOST_SPLIT_KEY], [members, 'hemie_bundle']] as const) {
    state.updateElementsBulk(Object.fromEntries(elements.map((element) => {
      const extra = { ...element.extra_json };
      delete extra[key];
      return [element.id, { extra_json: extra }];
    })));
  }
}

/**
 * A bay's or conservatory's wall: its part draws its shape (`drawHemieBundle`), on every target. Its
 * points, base and height are read-only on the wall and changed on the part.
 */
export function isPartDrawnWall(element: Element | null | undefined): boolean {
  const tag = getHemieBundle(element);
  return !!tag && tag.kind !== 'roof' && (tag.role.endsWith('-wall') || tag.role === 'partition');
}

/** The source tag of a part wall's shape fields (`isPartDrawnWall`). */
export const PART_DRAWN_SOURCE = 'drawn by its part';

export const CONSERVATORY_WALL_WINDOW = 'On an existing building, a conservatory wall is glass above its dwarf wall. Set the dwarf wall on the conservatory.';
export const CONSERVATORY_WALL_DOOR = 'On an existing building, a conservatory wall takes no door. It is glass above its dwarf wall: set the dwarf wall on the conservatory.';
export const BAY_WALL_DOOR = 'A bay wall holds windows only.';
export const BAY_WALL_SECOND_WINDOW = "A bay's windows are set on the bay. Change their Window width and Height on the bay.";

const isOpening = (element: Element) => element.type === 'BuildingElementTransparent'
  || (element.type === 'BuildingElementOpaque' && element.is_external_door === true);

/** The windows and doors in `wall`. */
const openingsIn = (wall: Element, elements: Iterable<Element>) => [...elements].filter((element) =>
  element.id !== wall.id && element.parent_element === wall.name && element.zoneId === wall.zoneId && isOpening(element));

/**
 * Why an opening cannot go in `host` on an existing building, or null. The existing-building
 * conversion refuses a window or a door in a conservatory wall (a conservatory wall is glass above
 * its dwarf wall), a door in a bay wall, and a second window in a bay facet (`hemie_bundles.rs`).
 * The internal wall a conservatory leaves of its host is the dwelling's, and takes either. Every
 * writer of an opening's host checks it (`partOpeningWriters.test.ts`).
 */
export function partOpeningRefusal(host: Element | null | undefined, kind: 'window' | 'door', elements: Iterable<Element>, epc: boolean): string | null {
  if (!epc || !host || !isPartDrawnWall(host)) return null;
  const tag = getHemieBundle(host)!;
  if (tag.role === 'partition') return null;
  if (tag.kind === 'conservatory') return kind === 'window' ? CONSERVATORY_WALL_WINDOW : CONSERVATORY_WALL_DOOR;
  if (kind === 'door') return BAY_WALL_DOOR;
  return openingsIn(host, elements).some((element) => element.type === 'BuildingElementTransparent') ? BAY_WALL_SECOND_WINDOW : null;
}

/**
 * The host test for an opening of `kind` moved onto a wall (`resolveOpeningSegmentParentFromCache`'s
 * `accepts`): a wall that `partOpeningRefusal` refuses is passed over. The model is read only for a part wall.
 */
export function acceptsOpening(kind: 'window' | 'door' | null, elementsById: Record<string, Element>, epc: boolean): ((host: Element) => boolean) | undefined {
  if (!kind || !epc) return undefined;
  return (host) => !isPartDrawnWall(host) || !partOpeningRefusal(host, kind, Object.values(elementsById), epc);
}

/** The kind of opening `element` is, or null. */
export function wallOpeningKind(element: Element | null | undefined): 'window' | 'door' | null {
  if (!element || !isOpening(element)) return null;
  return element.type === 'BuildingElementTransparent' ? 'window' : 'door';
}

/**
 * What a part's Delete fix removes for an error on `element` (`IssueFix` `delete`): the window or door
 * itself, or the windows drawn by hand in the wall. A wall keeps its own window, or with none its first.
 */
export function partFixDeletes(element: Element, elements: Iterable<Element>): Element[] {
  if (isOpening(element)) return [element];
  // The converter names a wall for its windows only: a door is named on itself.
  const openings = openingsIn(element, elements).filter((opening) => opening.type === 'BuildingElementTransparent');
  const byHand = openings.filter((opening) => !getHemieBundle(opening));
  return byHand.slice(byHand.length === openings.length ? 1 : 0);
}

/** The elements whose errors a part's panel lists: its members and the windows and doors drawn by hand in its walls. */
export function partIssueElements(members: Element[], elements: Iterable<Element>): Element[] {
  const all = [...elements];
  const byHand = all.filter((element) => !getHemieBundle(element) && isOpening(element)
    && members.some((wall) => element.parent_element === wall.name && element.zoneId === wall.zoneId && isPartDrawnWall(wall)));
  return [...members, ...byHand];
}

/** A bundle is stale when its host wall moved, was renamed or changed height, or a bay above covers a bay with a roof. */
function bundleStale(anchor: Element, all: Element[], previous: Record<string, Element>): boolean {
  const tag = getHemieBundle(anchor);
  if (tag?.role !== 'front-wall' || !tag.parameters || drawing.has(tag.bundle_id)) return false;
  const host = hemieBundleHost(anchor, all);
  if (!host) return false;
  // The wall as stored, before and now (a split host is read along its whole line, which the
  // stored piece is not): like with like.
  const now = all.find((element) => element.id === host.id) as BuildingElementOpaque;
  const before = previous[host.id] as BuildingElementOpaque | undefined;
  // A split host does not carry its part when it is dragged (`hemieBundleHostProblem` says so); its
  // whole line moves only with a floor move, which takes the part.
  const moved = !before || before.height !== now.height || before.base_height !== now.base_height
    || (!getHostSplit(now) && JSON.stringify(before.coordinates) !== JSON.stringify(now.coordinates))
    || JSON.stringify(getHostSplit(before)?.line) !== JSON.stringify(getHostSplit(now)?.line);
  if (now.name !== tag.host_wall || moved) return true;
  if (tag.kind !== 'bay') return false;
  const p = hemieBundleParameters(anchor, all) as BayParameters;
  // A bay a new bay above covers loses its roof; one no longer covered gets back the roof it had.
  const covered = bayCoveredAbove(host, p, all);
  return (covered && partRoofMembers(all, tag.bundle_id).length > 0) || (!covered && !!p.coveredRoof) || !bayFloorMatches(host, p, getHemieBundleMembers(all, tag.bundle_id), all);
}

/**
 * Opening a model: each bay whose floor does not match what is under it is drawn again (an upper
 * bay over outside air saved before it took an exposed floor). One open-notice line per bay.
 */
export function redrawBayFloorsOnOpen(getState: () => HemieBundleStore): string[] {
  const anchors = Object.values(getState().elementsById).filter((element) => {
    const tag = getHemieBundle(element);
    return tag?.kind === 'bay' && tag.role === 'front-wall' && !!tag.parameters;
  });
  return anchors.flatMap((anchor) => {
    const all = Object.values(getState().elementsById);
    const tag = getHemieBundle(anchor)!;
    const host = hemieBundleHost(anchor, all);
    const p = hemieBundleParameters(anchor, all) as BayParameters;
    const floorOf = () => getHemieBundleMembers(Object.values(getState().elementsById), tag.bundle_id)
      .find((member) => getHemieBundle(member)!.role === 'floor');
    if (!host || bayFloorMatches(host, p, getHemieBundleMembers(all, tag.bundle_id), all)) return [];
    const before = floorOf();
    if ('problem' in drawHemieBundle(getState(), 'bay', host, p, anchor)) return [];
    const after = floorOf();
    const words = (floor: Element | undefined) => (floor ? `${floor.type === 'BuildingElementGround' ? 'ground' : 'exposed'} floor ${(floor as { area?: number }).area} m²` : 'none');
    return [openNoticeLine({ what: `${tag.bundle_name ?? anchor.name} floor`, before: words(before), after: words(after), why: "the floor did not match the bay's drawing" })];
  });
}

/**
 * Opening a model: windows that earlier builds saved wrongly are put right, one open-notice line
 * each. A value the user typed stays.
 * - A window whose open area is the one an earlier build derived from its size, or the old Standard
 *   Window preset's 3 m², and more than the window as saved (width × height): it takes `openAreaOf`.
 *   That preset's 1.6 m free height, above the window's height, takes the window's height. A bay,
 *   conservatory or dormer window, or a part's roof glazing, derived it from its drawn line
 *   (length × height, to 3 decimals); any other window from width × free-area height to 2
 *   decimals, which could round up.
 * - A part's roof glazing that an edit moved off its slope's storey (the parent-controlled floor
 *   rule took the slope's shown storey): it goes back on its slope's storey.
 */
export function windowsOnOpen(state: Pick<HemieBundleStore, 'elementsById'>): { lines: string[]; changed: Record<string, Element> } {
  const all = Object.values(state.elementsById);
  const byName = new Map(all.map((element) => [element.name, element]));
  const updates: Record<string, Partial<BuildingElementTransparent>> = {};
  const lines: string[] = [];
  for (const w of all) {
    if (w.type !== 'BuildingElementTransparent' || !w.coordinates?.length) continue;
    const { width, height, max_window_open_area: open } = w;
    let free = w.free_area_height;
    // The old Standard Window preset wrote the template's window values: a 1.6 m free height and a
    // 3 m² open area, whatever the window's size.
    const fromPreset = w.extra_json?._element_preset === 'standard_window';
    if (fromPreset && given(height) && free === 1.6 && free > height) {
      updates[w.id] = { free_area_height: height };
      lines.push(openNoticeLine({ what: `${w.name} free area height`, before: `${free} m`, after: `${height} m`, why: "the old Standard Window preset wrote 1.6 m, more than the window's height" }));
      free = height;
    }
    if (given(width) && given(height) && given(open) && open > roundToTwoDecimals(width) * height + 1e-9) {
      const part = getHemieBundle(w) || (w.extra_json?.dormer_bundle as { role?: unknown } | undefined)?.role === 'window';
      const [a, b] = w.coordinates;
      const drawn = part && b ? Math.hypot(b.x - a.x, b.y - a.y) : undefined;
      const derived = part
        ? drawn !== undefined && (open === round3(drawn * height) || open === round3(round3(drawn) * height))
        : (fromPreset && (open === 3 || free !== w.free_area_height))
          || (given(free) && [width, roundToTwoDecimals(width)].some((x) => open === roundToTwoDecimals(Math.min(x * free!, x * height))));
      if (derived) {
        const fixed = openAreaOf(width, height, part || !given(free) ? height : free);
        updates[w.id] = { ...updates[w.id], max_window_open_area: fixed };
        lines.push(openNoticeLine({ what: `${w.name} open area`, before: `${open} m²`, after: `${fixed} m²`, why: 'an earlier version worked it out from the window size and it was more than the window' }));
      }
    }
    const slope = partOfRoof(w) ? byName.get(w.parent_element ?? '') : undefined;
    const z = slope?.coordinates?.[0]?.z;
    const from = w.coordinates[0].z;
    if (slope && z !== undefined && from !== z && w.coordinates.length === 2) {
      // Its heights are its slope's already (a roof's base height is from the ground): only the
      // storey index moved, so they are written as they are, not moved with it.
      const { base_height, mid_height } = w;
      updates[w.id] = { ...updates[w.id], coordinates: w.coordinates.map((q) => ({ ...q, z })), floorId: slope.floorId, base_height, mid_height };
      lines.push(openNoticeLine({ what: `${w.name} storey`, before: from, after: z, why: 'it sits on a roof slope on that storey' }));
    }
  }
  // Only these fields are written, merged as they are: an update would also take the window's
  // facing from its host and store it, and a hosted window stores none.
  const changed = Object.fromEntries(Object.entries(updates).map(([id, patch]) => [id, { ...state.elementsById[id], ...patch } as Element]));
  return { lines, changed };
}

/** The fields a resize of a wall glazing changes (a move along its wall changes only its corners). */
const GLAZING_SIZE = ['width', 'height', 'base_height'] as const;

/**
 * Keeps bundles on their host walls through the user's edits: a moved, renamed or resized host
 * redraws its bundles, and a bay under a new bay (or no longer under one) loses (or gets back) its
 * roof. The redraw rides in the user's undo step. A bundle that no longer fits keeps its place and
 * says so (`hemieBundleHostProblem`).
 */
export function followHemieBundleHosts<S extends HemieBundleStore & {
  history: readonly unknown[];
  writeIntent: () => string;
  asEditFollowUp: <T>(write: () => T) => T;
}>(store: { subscribe: (listener: (state: S, previous: S) => void) => () => void; getState: () => S }): void {
  let syncing = false;
  // The bundles told they cannot be drawn: a gesture (a drag) tells each once. A saved undo step
  // ends the gesture, and a bundle drawn again is told afresh.
  const told = new Set<string>();
  store.subscribe((state, previous) => {
    if (state.history !== previous.history) told.clear();
    if (syncing || state.writeIntent() !== 'user' || state.elementsById === previous.elementsById) return;
    const all = Object.values(state.elementsById);
    const stale = all.flatMap((element) => (bundleStale(element, all, previous.elementsById) ? [element.id] : []));
    // A conservatory floor whose corners were dragged: the footprint follows it.
    const reshaped = new Map<string, Element>();
    const anchors = new Map(all.flatMap((m) => {
      const tag = getHemieBundle(m);
      return tag?.kind === 'conservatory' && tag.role === 'front-wall' ? [[tag.bundle_id, m.id] as const] : [];
    }));
    for (const floor of all) {
      const tag = getHemieBundle(floor);
      const before = previous.elementsById[floor.id];
      if (tag?.kind !== 'conservatory' || tag.role !== 'floor' || drawing.has(tag.bundle_id) || !before
        || JSON.stringify(before.coordinates) === JSON.stringify(floor.coordinates)) continue;
      const anchorId = anchors.get(tag.bundle_id);
      if (anchorId) reshaped.set(anchorId, floor);
    }
    const already = new Set(stale);
    stale.push(...[...reshaped.keys()].filter((id) => !already.has(id)));
    // A conservatory wall glazing the user resized: it keeps its size from now on (`planBundleUpdate`).
    const sized = all.filter((w) => {
      const tag = getHemieBundle(w);
      const before = previous.elementsById[w.id] as unknown as Record<string, unknown> | undefined;
      return tag?.kind === 'conservatory' && tag.role.endsWith('-glazing') && !tag.role.startsWith('roof') && !tag.sized && !drawing.has(tag.bundle_id) && !!before
        && GLAZING_SIZE.some((key) => before[key] !== (w as unknown as Record<string, unknown>)[key]);
    });
    // A bay window the user resized: that size is its facet's typed size from now on, and the bay is
    // drawn again with the window centred on its facet.
    const resized = all.filter((w) => {
      const tag = getHemieBundle(w);
      const before = previous.elementsById[w.id] as unknown as Record<string, unknown> | undefined;
      return tag?.kind === 'bay' && tag.role.endsWith('-window') && !drawing.has(tag.bundle_id) && !!before
        && (['width', 'height'] as const).some((key) => before[key] !== (w as unknown as Record<string, unknown>)[key]);
    });
    const typed = new Map<string, Record<string, BayWindow>>();
    // A resize the bay cannot draw (a window wider than its facet): the window goes back, and the
    // editor says why.
    const refused: Array<{ window: Element; problem: string }> = [];
    const queued = new Set(stale);
    for (const w of resized) {
      const tag = getHemieBundle(w)!;
      let anchor: Element | undefined;
      let walls = 0;
      for (const m of getHemieBundleMembers(all, tag.bundle_id)) {
        const role = getHemieBundle(m)!.role;
        if (role === 'front-wall') anchor = m;
        if (role.endsWith('-wall')) walls += 1;
      }
      if (!anchor) continue;
      // The facet's index from the left end, against the front's (the middle facet).
      const role = tag.role.replace(/-window$/, '');
      const index = role === 'left' ? 0 : role === 'right' ? walls - 1 : role === 'front' ? Math.floor(walls / 2) : Number(role.split('-')[1]);
      const key: BayWindowKey = index === Math.floor(walls / 2) ? 'frontWindow' : index < Math.floor(walls / 2) ? 'leftWindow' : 'rightWindow';
      // Only the size the user changed becomes typed; the other still follows the facet.
      const before = previous.elementsById[w.id] as BuildingElementTransparent;
      const { width, height } = w as BuildingElementTransparent;
      const host = hemieBundleHost(anchor, all);
      const parameters = { ...(hemieBundleParameters(anchor, all) as BayParameters), ...typed.get(anchor.id) };
      const next: BayWindow = { ...parameters[key], ...(width !== before.width ? { width } : {}), ...(height !== before.height ? { height } : {}) };
      const problem = host && bayParametersProblem(host, { ...parameters, [key]: next });
      if (problem) {
        refused.push({ window: before, problem });
        continue;
      }
      typed.set(anchor.id, { ...typed.get(anchor.id), [key]: next });
      if (!queued.has(anchor.id)) stale.push(anchor.id);
      queued.add(anchor.id);
    }
    // A bundle deleted (or detached): the wall it split is one wall again.
    const live = new Set(all.flatMap((element) => {
      const tag = getHemieBundle(element);
      return tag && tag.role === 'front-wall' ? [tag.bundle_id] : [];
    }));
    const orphaned = [...new Set(all.flatMap((element) => {
      const split = getHostSplit(element);
      return split && !live.has(split.bundle_id) && !drawing.has(split.bundle_id) ? [split.bundle_id] : [];
    }))];
    if (!stale.length && !orphaned.length && !sized.length && !typed.size && !refused.length) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => {
        if (refused.length) {
          store.getState().updateElementsBulk(Object.fromEntries(refused.map(({ window }) => [window.id, window])));
          showNotice(refused[0].problem);
        }
        if (sized.length) {
          store.getState().updateElementsBulk(Object.fromEntries(sized.map((w) => [w.id, {
            extra_json: { ...w.extra_json, hemie_bundle: { ...getHemieBundle(w)!, sized: true } },
          }])));
        }
        for (const [id, windows] of typed) {
          const anchor = store.getState().elementsById[id];
          const parameters = { ...hemieBundleParameters(anchor, Object.values(store.getState().elementsById)), ...windows };
          store.getState().updateElementsBulk({ [id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters } } } });
        }
        for (const bundleId of orphaned) restoreHost(store.getState(), bundleId);
        for (const id of stale) {
          const now = store.getState();
          const anchor = now.elementsById[id];
          const tag = getHemieBundle(anchor);
          const elements = Object.values(now.elementsById);
          const host = anchor && hemieBundleHost(anchor, elements);
          const read = anchor && hemieBundleParameters(anchor, elements);
          const floor = reshaped.get(id);
          const parameters = read && host && floor
            ? { ...read, footprint: keepArcs(footprintFromCorners(host, floor.coordinates), (read as ConservatoryParameters).footprint) }
            : read;
          // A part that cannot be drawn on its wall now keeps its place, and the editor says why, once.
          const drawn = tag && host && parameters ? drawHemieBundle(now, tag.kind, host, parameters, anchor) : null;
          if (drawn && 'problem' in drawn) {
            if (!told.has(id)) showNotice(drawn.problem);
            told.add(id);
          } else if (drawn) told.delete(id);
        }
      });
    } finally {
      syncing = false;
    }
  });
}
