// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Bay window and conservatory bundles for existing-building EPC models. Like a dormer bundle,
// a bundle is a set of ordinary elements, so it draws, renders and exports like any other
// geometry. Each member carries `extra_json.hemie_bundle` (kind, bundle id, role, host wall);
// the front wall is the anchor: a child of the host wall that holds the parameters and nets
// the opening it covers from the host wall's area.

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import { HEMIE_FRONT_DOOR } from './hemieFabric';
import { openNoticeAdded, openNoticeLine } from './openNoticeLine';
import { jsonValuesEqual, shownErrorText } from './jsonTypes';
import type { BuildingElementGround, BuildingElementOpaque, BuildingElementTransparent, Element, Floor, ElementDraft, ThermalBridgeLinear } from '../geometry/types';
import { roundToTwoDecimals, isVerticalPitch, nearer, pitchFacing } from '../geometry/constants';
import { drawnLineBearing360 } from './openingSegmentOutward';
import { isPointInPolygon2D } from './pointInPolygon';
import { findHostRoofId, panelPlacedAgain } from './pvHostDerivation';
import { onlyAddsCorners } from './polygonSync';
import { pointInsidePolygon } from './roofPartSpace';
import type { Polygon } from 'polygon-clipping';
import { clipOr, robustClipping, roofProfileAlong, toSegment, wallTopUnderRoof, type P3 } from './fitRoof';
import { FLOOR_ZONE_FACE, interpolateProfileHeight, isFloorZoneFace, lineFaceTopRange, normalizeProfilePoints, profiledFaceMeanHeight, profileInOrder, readProfiledLineFace, reverseProfiledLineFace, sameProfiledLineFace, wallFaceBreakpoints, type ProfileLineFace, type ProfilePoint } from './profileLineFace';
import { drawRoofPart, edgesAfterKindChange, partRoofEpcProblem, roofPartFit, roofParameters, roofPointNow, type RoofParameters } from './roofPart';
import { slopedPolygonPlaneBasis } from './slopePitchAxis';
import { elementFabricR, elementFabricU } from './assemblyFabric';
import { convertUvalueToResistance } from './assemblyCalculator';
import { amendUndoToast, changeWithUndo, currentUndoToast, showNotice } from './undoToast';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { placingRoof, roofPartDrawn } from '../stores/geometryStore/wallStackCascade';
import { resolveFieldLabelContent } from './schemaDescriptionOverrides';
import { PRESET_ID_KEY } from './fabricPreset';
import { floorZoneUnavailable } from './converterFloorZone';
import { floorZoneWallShape, isStoreyHeightWall, meetsStoreyAbove, storeyFloorZone, wallClearHeight } from './zoneDerivation';
import { pvShadingOffWithout, wallSplitUpdates } from './elementNameRemap';
import { isOverrideActive, PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR, ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { bridgesGoneLines, bridgesGoneWith } from './hostedDescendantCascade';
import { CUT_MARK, relayBridgeLines, type HeldLine } from './wallBridgeLines';
import { asPieceOfWall, asRoofWall, ownsConstruction, typedApart } from './roofWallConstruction';

export type HemieBundleKind = 'bay' | 'conservatory' | 'roof';
type ConservatoryType = 'non-separated' | 'separated' | 'unheated';
/** HEMIE's unheated space types for a sheltered wall. */
type AdjacentSpaceType = 'corridor' | 'garage' | 'roof void' | 'stairwell';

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
   * slope, which it covers; 'loft' the piece behind the wall over a cold loft, which is loft. Also 'loft', on the house's
   * own roof: another part's roof over a room's slope. The converter leaves a 'loft' piece out. And
   * the ring's edges that are valleys on the house roof (edge i from point i to point i + 1).
   */
  run_on?: 'roof' | 'loft';
  valleys?: number[];
  /** On the anchor (front wall) only: the parameters, and the stem of the member names. */
  parameters?: HemieBundleParameters;
  bundle_name?: string;
  /** On a roof's anchor with a room: the way the room slopes as the draw drew it (`RoofRoom.mono`), which the converter sends. */
  room_slopes?: 'mono' | 'dual';
}

export interface HemieBundleMemberDraft {
  role: string;
  type: 'BuildingElementOpaque' | 'BuildingElementTransparent' | 'BuildingElementGround' | 'BuildingElementPartyWall' | 'BuildingElementAdjacentUnconditionedSpace_Simple' | 'BuildingElementAdjacentConditionedSpace';
  name: string;
  parent_element: string | null;
  updates: Record<string, unknown> & { coordinates: Element['coordinates']; extra_json: Record<string, unknown> };
  /** What the storey wall under a roof's wall states (`constructionOf`): the wall holds it, unless it has its own (`ownsConstruction`). */
  storeyWall?: Record<string, unknown>;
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
 * `:set-in`, `:on:<floor>` (a loft piece cut where the floors under the roof meet: the floor it is
 * over) or a `:<n>` count. `roofPart` writes it; every reader parses it here.
 */
export type RoofRoleKind = 'slope' | 'over' | 'void' | 'loft' | 'knee' | 'gable' | 'cheek' | 'glazing';
export const formatRoofRole = (kind: RoofRoleKind, rest: string): string => `${kind}:${rest}`;
/** What comes before the floor's name in a role (`roofPart` `piecesAtFloors`). */
export const ROLE_FLOOR = ':on:';
const ROOF_ROLE_KINDS: readonly string[] = ['slope', 'over', 'void', 'loft', 'knee', 'gable', 'cheek', 'glazing'] satisfies RoofRoleKind[];
export function parseRoofRole(role: string): { kind: RoofRoleKind; rest: string } | null {
  const i = role.indexOf(':');
  const kind = role.slice(0, i);
  return i < 0 || !ROOF_ROLE_KINDS.includes(kind) ? null : { kind: kind as RoofRoleKind, rest: role.slice(i + 1) };
}

/**
 * A roof member's group: its kind, with walls to the loft apart from the gables (walls inside the
 * roof, not its outside walls). The roof's Parts rows (`hemieBundleParts`) and the fabric a redraw
 * gives new members (`roofPart.ts`, `memberKindFabric`) both group by it.
 */
export type RoofMemberGroup = RoofRoleKind | 'loft wall';
export const roofMemberGroup = (role: string): RoofMemberGroup | undefined => (role.startsWith('gable:loft') ? 'loft wall' : parseRoofRole(role)?.kind);

/** A roof part's knee wall: its height is the part's Knee wall height until the user types one on the wall (`roofPart.ts`, `kneeHeightTyped`). */
export const isRoofKneeWall = (m: Element | undefined): boolean => {
  const tag = m ? getHemieBundle(m) : null;
  return tag?.kind === 'roof' && parseRoofRole(tag.role)?.kind === 'knee';
};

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
  // The bundle's pieces stand on the wall's base: a wall that states none takes no bundle.
  return element?.type === 'BuildingElementOpaque'
    && element.coordinates.length === 2
    && typeof element.base_height === 'number' && Number.isFinite(element.base_height)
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
/** A computed plan number without float noise (1.2000000000000002 is 1.2), as a turn or mirror writes it. */
const cleanPlanNumber = (n: number) => Math.round(n * 1e10) / 1e10 || 0;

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
 * it is. The span is gone from the model up to the part's roof, so every reader (areas, thermal bridges, the FHS and
 * HEMIE conversions, the CSV) sees the same walls; deleting the bundle joins the pieces again.
 */
export interface HostSplitTag {
  bundle_id: string;
  line: Array<{ x: number; y: number; z: number }>;
  /** start: the wall before the span; end: after it; strip: over a part lower than the wall (`wallAtPart`). */
  piece: 'start' | 'end' | 'strip';
  /** The piece that is the host wall itself. */
  host?: true;
  /** On the host: its thermal bridge lines where no wall stands now (`relayBridgeLines`). */
  held?: HeldLine[];
  /** On the host: the whole wall's shape, when it was drawn with one (a gable). Each piece has its stretch of it (`pieceOfWall`). */
  face?: WallFace;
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

/**
 * `extraJson` with every plan point a part stores moved by `move`: a split wall's whole line, a covered
 * bay's kept roof, a dormer's window centre and cutout. The one owner of these points for each edit that
 * moves the plan (move, nudge, turn, mirror, copy); a part read against a point left behind is drawn
 * off its walls. A roof part's own point is not here: whether it moves depends on its walls
 * (`transformSelectedPlanGeometry`, `partCopy`).
 */
export function moveStoredPlanPoints(extraJson: Element['extra_json'], move: (p: { x: number; y: number }) => { x: number; y: number }): Element['extra_json'] {
  if (!extraJson) return extraJson;
  const moved = <T extends { x: number; y: number }>(p: T): T => ({ ...p, ...move(p) });
  let out = extraJson;
  const split = getHostSplit({ extra_json: extraJson } as Element);
  if (split) out = { ...out, [HOST_SPLIT_KEY]: { ...split, line: split.line.map(moved) } };
  const tag = getHemieBundle({ extra_json: extraJson } as Element);
  const covered = tag?.kind === 'bay' ? (tag.parameters as BayParameters | undefined)?.coveredRoof : undefined;
  if (tag && covered) {
    const roof = { ...covered, at: moved(covered.at), ...(covered.outline ? { outline: covered.outline.map(moved) } : {}) };
    out = { ...out, hemie_bundle: { ...tag, parameters: { ...tag.parameters, coveredRoof: roof } } };
  }
  const face = extraJson.geometry_face as { kind?: unknown; points?: Array<{ x: number; y: number }> } | undefined;
  if (face?.kind === 'planar-face-3d' && Array.isArray(face.points)) out = { ...out, geometry_face: { ...face, points: face.points.map(moved) } };
  const dormer = extraJson.dormer_bundle as Record<string, unknown> | undefined;
  if (dormer && typeof dormer === 'object' && !Array.isArray(dormer)) {
    const parameters = dormer.parameters as Record<string, unknown> | undefined;
    const centre = parameters?.windowCenterPlanPoint as { x?: unknown; y?: unknown } | undefined;
    const isPoint = (p: unknown): p is { x: number; y: number } => !!p && typeof (p as { x?: unknown }).x === 'number' && typeof (p as { y?: unknown }).y === 'number';
    out = {
      ...out,
      dormer_bundle: {
        ...dormer,
        ...(parameters && isPoint(centre) ? { parameters: { ...parameters, windowCenterPlanPoint: moved(centre) } } : {}),
        ...(Array.isArray(dormer.cutout_polygon) ? { cutout_polygon: dormer.cutout_polygon.map((p: unknown) => (isPoint(p) ? moved(p) : p)) } : {}),
      },
    };
  }
  return out;
}

/**
 * What a mirror changes in a part's own frame, after its points are mirrored (`moveStoredPlanPoints`):
 * a mirrored wall runs the other way, so a split wall's line is reversed and its start and end pieces
 * swap, and a part measured from the wall's first point is measured from the other end (`hostLength`:
 * the whole host wall's length). Its left and right swap too.
 */
export function mirroredPartExtra(element: Element, hostLength: number | undefined): Element['extra_json'] {
  const split = getHostSplit(element);
  if (split) {
    const piece = split.piece === 'start' ? 'end' : split.piece === 'end' ? 'start' : split.piece;
    const [a, b] = split.line;
    const held = split.held?.map((line) => ({ ...line, coordinates: line.coordinates.map((p) => ({ ...p, x: cleanPlanNumber(Math.hypot(b!.x - a!.x, b!.y - a!.y) - p.x) })) }));
    return { ...element.extra_json, [HOST_SPLIT_KEY]: { ...split, line: [...split.line].reverse(), piece, ...(held ? { held } : {}), ...(split.face ? { face: reverseProfiledLineFace(split.face) } : {}) } };
  }
  const tag = getHemieBundle(element);
  if (!tag || tag.kind === 'roof' || tag.role !== 'front-wall' || !tag.parameters || hostLength === undefined) return element.extra_json;
  // Not rounded: a part's measures give its walls' and glazing's sizes, so a mirror keeps them exactly.
  const flip = (along: number) => cleanPlanNumber(hostLength - along);
  let parameters: HemieBundleParameters;
  if (tag.kind === 'bay') {
    const { leftWindow, rightWindow, ...p } = tag.parameters as BayParameters;
    parameters = { ...p, centre: flip(p.centre), ...(rightWindow ? { leftWindow: rightWindow } : {}), ...(leftWindow ? { rightWindow: leftWindow } : {}) };
  } else {
    const p = tag.parameters as ConservatoryParameters;
    parameters = {
      ...p,
      ...(p.footprint ? { footprint: [...p.footprint].reverse().map((q) => ({ ...q, along: flip(q.along) })) } : {}),
      ...(typeof p.centre === 'number' ? { centre: flip(p.centre) } : {}),
    };
  }
  return { ...element.extra_json, hemie_bundle: { ...tag, parameters } };
}

/**
 * The roles of a mirrored part's members (`mirroredPartExtra` runs first): a mirror puts the wall at
 * index i of n at index n - 1 - i, so each wall, window and glazing takes the role of the place it is
 * now, and keeps its own values there, as an ordinary wall does. The parameters go to the wall that is
 * now the front. Returns the members that change.
 */
export function mirroredPartRoles(members: readonly Element[]): Element[] {
  const kind = getHemieBundle(members[0])?.kind;
  if (kind !== 'bay' && kind !== 'conservatory') return [];
  const WALL = /^(left|right|front|facet-\d+)-wall$/;
  const n = members.filter((m) => WALL.test(getHemieBundle(m)!.role)).length;
  if (n < 2) return [];
  const front = kind === 'bay' ? Math.floor(n / 2) : 1;
  const index = (base: string) => (base === 'left' ? 0 : base === 'right' ? n - 1 : base === 'front' ? front : Number(base.slice('facet-'.length)));
  const baseAt = (i: number) => (i === front ? 'front' : i === 0 ? 'left' : i === n - 1 ? 'right' : `facet-${i}`);
  const changed = new Map<string, Element>();
  for (const m of members) {
    const tag = getHemieBundle(m)!;
    const match = /^(left|right|front|facet-\d+)-(wall|window|glazing)$/.exec(tag.role);
    if (!match) continue;
    const role = `${baseAt(n - 1 - index(match[1]!))}-${match[2]}`;
    if (role !== tag.role) changed.set(m.id, { ...m, extra_json: { ...m.extra_json, hemie_bundle: { ...tag, role } } } as Element);
  }
  const anchor = members.find((m) => getHemieBundle(m)!.role === 'front-wall');
  const next = [...changed.values()].find((m) => getHemieBundle(m)!.role === 'front-wall');
  if (anchor && next && next.id !== anchor.id) {
    // The front holds the part's parameters, name and link to its wall.
    const { parameters, bundle_name, ...was } = getHemieBundle(changed.get(anchor.id) ?? anchor)!;
    const old = changed.get(anchor.id) ?? anchor;
    changed.set(anchor.id, { ...old, parent_element: next.parent_element, extra_json: { ...old.extra_json, hemie_bundle: was } } as Element);
    changed.set(next.id, { ...next, parent_element: anchor.parent_element, extra_json: { ...next.extra_json, hemie_bundle: { ...getHemieBundle(next)!, parameters, bundle_name } } } as Element);
  }
  return [...changed.values()];
}

export function hostFrame(host: BuildingElementOpaque): HostFrame {
  const [A, B] = host.coordinates;
  const length = Math.hypot(B.x - A.x, B.y - A.y);
  const t: V = [(B.x - A.x) / length, (B.y - A.y) / length];
  return {
    start: [A.x, A.y],
    length,
    t,
    n: [t[1], -t[0]],
    level: Math.floor(A.z),
    // eslint-disable-next-line no-restricted-syntax -- 0 only for a wall with no base: a bundle's host states one (isHemieBundleHost), and a split piece takes the host's (splitHost).
    base: host.base_height ?? 0,
    height: host.height,
  };
}

/** The point `d` m along the host wall, to the millimetre. */
function alongHost(host: BuildingElementOpaque, d: number): { x: number; y: number; z: number } {
  const f = hostFrame(host);
  const [x, y] = add(f.start, scale(f.t, d));
  return { x: round3(x), y: round3(y), z: host.coordinates[0].z };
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
  const stored = (key: string) => (extra[key] === null || extra[key] === '' ? undefined : extra[key]);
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
  sized?: { walls: number; glazing: Record<string, { width: number; height: number; sill?: number }> };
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

/**
 * The bay checks an edit of its host can fail (the wall's height, its length), with the bay's field the assessor
 * changes: the part editor goes to it (`hemieBundleHostProblem`).
 */
function bayHostFit(host: BuildingElementOpaque, p: BayParameters): { message: string; field: 'wallHeight' | 'openingWidth' } | null {
  const H = bayWallHeight(host, p);
  if (!(H > 0 && H <= host.height)) return { message: `Give the bay height above 0 m and no more than the height of '${host.name}' (${host.height} m), or leave it blank.`, field: 'wallHeight' };
  const length = hostFrame(host).length;
  if (p.centre - p.openingWidth / 2 < -1e-6 || p.centre + p.openingWidth / 2 > length + 1e-6) {
    return { message: `The opening runs past the ends of '${host.name}' (${roundToTwoDecimals(length)} m long). Move the bay along the wall, make its opening narrower, or make the wall longer.`, field: 'openingWidth' };
  }
  return null;
}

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
  const fit = bayHostFit(host, p);
  if (fit) return fit.message;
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
/** A corner and its wall's ends are each saved to the millimetre: a corner at the wall's end may read this far off it (m). */
const PAST_END_M = 2e-3;

/** A rectangle square to the host wall: a saved lean-to or dual roof over one reads as a roof part (`partRoofsOnOpen`). */
export function isRectangularFootprint(fp: FootprintPoint[]): boolean {
  return fp.length === 4
    && Math.abs(fp[0].along - fp[1].along) < FOOTPRINT_TOL
    && Math.abs(fp[2].along - fp[3].along) < FOOTPRINT_TOL
    && Math.abs(fp[1].out - fp[2].out) < FOOTPRINT_TOL;
}

/** The plan area of a footprint (m²). */
function footprintArea(fp: FootprintPoint[]): number {
  let twice = 0;
  for (let i = 0; i < fp.length; i += 1) {
    const p = fp[i];
    const q = fp[(i + 1) % fp.length];
    twice += p.along * q.out - q.along * p.out;
  }
  return Math.abs(twice) / 2;
}

/** The footprint's span along the host wall: what the conservatory adjoins. */
const footprintSpan = (fp: FootprintPoint[]) => fp[fp.length - 1].along - fp[0].along;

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
function footprintProblem(host: BuildingElementOpaque, fp: FootprintPoint[]): string | null {
  const f = hostFrame(host);
  if (fp.length < 4) return 'Draw the conservatory with at least three walls: click its corners out from the wall and back to it.';
  const [first, last] = [fp[0], fp[fp.length - 1]];
  if (Math.abs(first.out) > FOOTPRINT_TOL || Math.abs(last.out) > FOOTPRINT_TOL) return 'Start and finish the conservatory on its wall.';
  if (!(footprintSpan(fp) >= MIN_FACET)) return `Give the conservatory at least ${MIN_FACET} m along its wall.`;
  if (first.along < -PAST_END_M || last.along > f.length + PAST_END_M) return `The conservatory runs past the ends of '${host.name}' (${roundToTwoDecimals(f.length)} m long). Move the conservatory along the wall, make it narrower, or make the wall longer.`;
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

/** The conservatory check an edit of its host can fail (its eaves follow the wall's height), with the field to change. */
function conservatoryHostFit(host: BuildingElementOpaque, p: ConservatoryParameters): { message: string; field: 'dwarfWallHeight' } | null {
  const H = conservatoryWallHeight(host, p);
  // Glazing above it on every wall: the converter enters each wall's glazed share (above 0).
  if (given(p.dwarfWallHeight) && !(p.dwarfWallHeight >= 0 && p.dwarfWallHeight < H)) {
    return { message: `Give the dwarf wall from 0 m to below the eaves height (${roundToTwoDecimals(H)} m).`, field: 'dwarfWallHeight' };
  }
  return null;
}

export function conservatoryParametersProblem(host: BuildingElementOpaque, p: ConservatoryParameters): string | null {
  const f = hostFrame(host);
  const fp = conservatoryFootprint(p);
  if (!p.footprint?.length && (!((p.width ?? 0) >= MIN_FACET) || !((p.depth ?? 0) >= MIN_FACET))) return `Give the conservatory a width and a projection of at least ${MIN_FACET} m.`;
  if (given(p.wallHeight) && !(p.wallHeight > 0)) return 'Give the eaves height above 0 m.';
  const fit = conservatoryHostFit(host, p);
  if (fit) return fit.message;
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
 * the corners and draft after it, or a tip saying why the click did nothing. A straight corner
 * gives `segmentEnd`, its index: the segment to it takes a typed length (the canvas's length box).
 */
export function conservatoryClick(
  host: BuildingElementOpaque,
  points: Array<{ x: number; y: number }>,
  draft: ConservatoryDraft,
  click: { x: number; y: number },
): { points: Array<{ x: number; y: number }>; draft: ConservatoryDraft; footprint?: FootprintPoint[]; segmentEnd?: number } | { tip: string } {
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
  return { points: [...points, click], draft, segmentEnd: points.length };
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
export function buildConservatoryBundleDraft(input: BundleDraftInput<ConservatoryParameters> & { roofFaces?: Array<{ ring: P3[] }>; /** `drawnOverArea`. */ drawnOver?: number; }): HemieBundleDraft {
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
  const inner = wallAtPart(host, fp[0].along, fp[fp.length - 1].along, H, faces).inner;
  const nets = p.conservatoryType === 'non-separated' && !input.split ? { parent_netting_area: round3(span * profiledFaceMeanHeight(inner) + (input.drawnOver ?? 0)) } : {};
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
      // Its glazing runs up to the eaves: the lowest point of its top (its height is the mean, as Save writes it).
      eaves: top.geometry_face ? Math.min(...top.geometry_face.top_profile.map((q) => q.h)) : top.height,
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
      const height = kept ? Math.min(kept.height, w.eaves) : round3(w.eaves - sill);
      members.push({
        role,
        type: 'BuildingElementTransparent',
        name: name(role, `${w.label === 'front' ? 'front' : w.label.replace(/ side$/, '')} glazing`),
        parent_element: wallNames[w.role],
        updates: kept
          // One saved with no base keeps its size at the dwarf wall's sill.
          ? windowIn(f, w.from, w.to, Math.min(kept.sill ?? sill, w.eaves - height), Math.min(kept.width, length), height, offset, tag(role, { sized: true }))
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
  // dwelling, up to the conservatory's roof, with the host wall's construction: each target takes it as it takes any
  // drawn internal wall, and it bounds the conservatory as a room.
  if (input.split && p.keepWall !== false) {
    // An internal wall has no facing.
    const line: Record<string, unknown> = wall(f, pts[0], pts[pts.length - 1], f.height, offset, { ...hostConstruction(host), ...tag('partition') });
    Object.assign(line, innerWall(inner, f.base, line));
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

/** How far (m) a member's corners may move and it is still in the same place (`planBundleUpdate`). */
const SAME_PLACE_M = 0.05;

/** A roof member's group (`roofMemberGroup`): a wall to the loft never takes a gable's place, or a gable its. */
const memberKind = (role: string) => roofMemberGroup(role) ?? role.split(':')[0];
/** How far each corner of `a` is from the nearest of `b`, summed; none where one is further than SAME_PLACE_M. */
const apart = (a: Element['coordinates'], b: Element['coordinates']) => {
  if (a.length !== b.length) return undefined;
  const gaps = a.map((p) => Math.min(...b.map((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z))));
  return gaps.every((gap) => gap <= SAME_PLACE_M) ? gaps.reduce((sum, gap) => sum + gap, 0) : undefined;
};

/** Whether a point inside plane `a` is over plane `b`: never for a wall, or a plane saved with no area. */
export const liesOver = (a: Element['coordinates'], b: Element['coordinates']): boolean => a.length >= 3 && b.length >= 3
  && Math.abs(a.reduce((sum, q, i) => sum + q.x * a[(i + 1) % a.length]!.y - a[(i + 1) % a.length]!.x * q.y, 0)) > 2e-6 && isPointInPolygon2D(pointInsidePolygon(a), b);

/** The area (m²) two planes share in plan; 0 for a wall, or a plane with no area. */
function sharedArea(a: Element['coordinates'], b: Element['coordinates']): number {
  const ring = (r: Element['coordinates']) => [r.map((q): [number, number] => [q.x, q.y])] as Polygon;
  const area = (r: Array<[number, number]>) => Math.abs(r.reduce((sum, q, i) => sum + q[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * q[1], 0)) / 2;
  if (a.length < 3 || b.length < 3) return 0;
  return clipOr(() => robustClipping('intersection', ring(a), ring(b))
    .reduce((sum, poly) => sum + poly.reduce((t, r, k) => t + (k ? -1 : 1) * area(r.slice(0, -1)), 0), 0), () => 0);
}

/**
 * How far (m) a wall may move in plan and be the same wall: a knee wall moves this far when the knee height changes by
 * 0.25 m at a pitch of 30°, and the walls of one kind in a roof (a room's two knee walls) are a room's width apart.
 */
const SAME_LINE_M = 0.5;

/** How far a wall's line is from another's, where the two run beside each other along at least half the shorter and within SAME_LINE_M (m); none for walls that do not. */
function lineGap(a: Element['coordinates'], b: Element['coordinates']): number | undefined {
  if (a.length !== 2 || b.length !== 2) return undefined;
  const [p, q] = [a[0]!, a[1]!];
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  const other = Math.hypot(b[1]!.x - b[0]!.x, b[1]!.y - b[0]!.y);
  if (len < 1e-9 || other < 1e-9) return undefined;
  const u = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  if (Math.abs(u.x * (b[1]!.x - b[0]!.x) + u.y * (b[1]!.y - b[0]!.y)) < 0.99 * other) return undefined;
  const along = b.map((r) => (r.x - p.x) * u.x + (r.y - p.y) * u.y);
  const shared = Math.min(len, Math.max(...along)) - Math.max(0, Math.min(...along));
  if (shared < Math.min(len, other) / 2) return undefined;
  const gap = Math.max(...b.map((r) => Math.abs((r.x - p.x) * u.y - (r.y - p.y) * u.x)));
  return gap <= SAME_LINE_M ? gap : undefined;
}

/** A plane facing `fe` (degrees) is turned from one facing `fm`: no nearer it than the way square to it (`placeMatches`). */
export const turnedFrom = (fe: number, fm: number): boolean => !nearer(Math.abs(((fe - fm + 540) % 360) - 180));

/**
 * Which draft member each element is, by place: a plane is the draft member of its kind and type (or of its kind, where
 * the user gave the plane its type: `typeIsTheUsers`), facing the same side
 * of the house (within 45°: the sides are 90° apart) unless both are flat, it shares the most area with in plan, a wall the nearest that
 * runs beside it, any other member the one with its corners within
 * SAME_PLACE_M. One with its own role in the draft takes it where the two are as near. Each element and each draft
 * member is used once; an element in no draft member's place has none.
 */
function placeMatches(elements: Element[], draft: HemieBundleMemberDraft[]): Map<Element, string> {
  const roleOf = (e: Element) => getHemieBundle(e)!.role;
  const pairs = draft.flatMap((m) => elements.flatMap((e) => {
    if ((m.type !== e.type && !typeIsTheUsers(roleOf(e), e)) || memberKind(m.role) !== memberKind(roleOf(e))) return [];
    const [a, b] = [e.coordinates ?? [], (m.updates.coordinates ?? []) as Element['coordinates']];
    // Planes by the area they share, the most first; walls and other members by how far apart they are, the nearest first.
    const facing = (x: unknown) => (x as { orientation360?: number }).orientation360;
    const [fe, fm] = [facing(e), facing(m.updates)];
    // Two flat planes face no side: each states its longest edge's bearing, which a redraw can take from the opposite edge.
    const flat = [e, m.updates].every((x) => (x as { pitch?: number }).pitch === 0);
    const turned = !flat && typeof fe === 'number' && typeof fm === 'number' && turnedFrom(fe, fm);
    const by = a.length >= 3 && b.length >= 3 ? (!turned && sharedArea(a, b) > 1e-4 ? -sharedArea(a, b) : undefined) : a.length === 2 && b.length === 2 ? lineGap(a, b) : apart(a, b);
    return by === undefined ? [] : [{ m, e, by }];
  })).sort((x, y) => x.by - y.by || Number(y.m.role === roleOf(y.e)) - Number(x.m.role === roleOf(x.e)));
  const matched = new Map<Element, string>();
  const taken = new Set<string>();
  for (const { m, e } of pairs) {
    if (matched.has(e) || taken.has(m.role)) continue;
    matched.set(e, m.role);
    taken.add(m.role);
  }
  return matched;
}

/**
 * `members` with the roles of the draft members in their places (`placeMatches`), so each keeps its name and what
 * the user set on it: the pieces of one slope are numbered in the order they are cut, which a redraw can change.
 * A member in no draft member's place keeps its own role where no other took it, else goes, under a role no member has.
 */
export function withRolesInPlace(members: Element[], draft: HemieBundleDraft): Element[] {
  const roleOf = (e: Element) => getHemieBundle(e)!.role;
  const given = placeMatches(members, draft.members);
  const taken = new Set(given.values());
  for (const e of members) {
    if (given.has(e)) continue;
    const own = roleOf(e);
    given.set(e, taken.has(own) ? `${own}:gone:${e.id}` : own);
    taken.add(own);
  }
  return members.map((e) => (given.get(e) === roleOf(e) ? e : { ...e, extra_json: { ...e.extra_json, hemie_bundle: { ...getHemieBundle(e)!, role: given.get(e)! } } } as Element));
}

/**
 * Whether a roof member's type is the user's: the user set it (`typeChangePatch` marks it), and the next draw keeps it.
 * A roof's glazing takes the draw's.
 */
export function typeIsTheUsers(role: string, element: Element): boolean {
  const group = roofMemberGroup(role);
  return !!group && group !== 'glazing' && isOverrideActive(element as unknown as Record<string, unknown>, PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR);
}

/**
 * How an editor before the mark read a roof member's type as the user's: not one the draw gives a member of its role. A plane is
 * drawn opaque, a wall to the loft or a set-in knee wall sheltered, a knee wall opaque. A closing wall
 * (`cheek`) is drawn sheltered where Vulcan named it the wall to the loft, else opaque. A gable is drawn a
 * party wall or opaque (the wall under it may have been either when drawn), so the guess marks neither:
 * one whose type is not its wall's is offered Refit (`drawnTypeOutOfDate`).
 */
function typeWasTheUsers(role: string, element: Element): boolean {
  const group = roofMemberGroup(role);
  if (!group || group === 'glazing') return false;
  const [opaque, party, sheltered] = ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'];
  const rest = parseRoofRole(role)!.rest.replace(/:\d+$/, '');
  const drawn = group === 'loft wall' ? [sheltered]
    : group === 'knee' ? [rest.endsWith(':set-in') ? sheltered : opaque]
      : group === 'cheek' ? [/ wall to the loft$/.test(element.name) ? sheltered : opaque]
        : group === 'gable' ? [opaque, party]
          : [opaque];
  return !drawn.includes(element.type);
}

/**
 * A file an older writer saved holds no mark of a type the user set: each roof member whose type that
 * editor read as the user's (`typeWasTheUsers`) takes the mark, so the next draw keeps it as before.
 * The mark changes no value the run reads. A gable whose type is not its wall's (`drawnTypeOutOfDate`)
 * gets a line that names Refit.
 */
export function typedPartMembersOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const changed = Object.fromEntries(elements.flatMap((e) => {
    const role = getHemieBundle(e)?.kind === 'roof' ? getHemieBundle(e)!.role : undefined;
    return role && !typeIsTheUsers(role, e) && typeWasTheUsers(role, e)
      ? [[e.id, { ...e, [PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR.flag]: PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR.positiveSense }]] : [];
  }));
  const now = elements.map((e) => changed[e.id] ?? e);
  const lines = now.filter((g) => drawnTypeOutOfDate(g, now)).map((g) => {
    const anchor = getHemieBundleMembers(now, getHemieBundle(g)!.bundle_id).find((m) => getHemieBundle(m)!.parameters)!;
    const roof = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    return g.type === 'BuildingElementPartyWall'
      ? `'${g.name}' is a party wall and the wall under it is not. Refit ${roof}.`
      : `'${g.name}' is not a party wall and the wall under it is. Refit ${roof}.`;
  });
  return { lines, changed };
}

const gableWall = (name: string, gable: Element, all: readonly Element[]) => all.find((e) => e.name === name && e.zoneId === gable.zoneId);

/**
 * A gable Vulcan drew whose party wall type is not its wall's now (opaque on a wall made a party wall, or a
 * party wall on one made an ordinary wall): the next draw gives it the wall's, so the roof editor offers
 * Refit (`roofRefitOffered`).
 */
export function drawnTypeOutOfDate(member: Element, all: readonly Element[]): boolean {
  const role = getHemieBundle(member)?.role ?? '';
  if (roofMemberGroup(role) !== 'gable' || typeIsTheUsers(role, member)) return false;
  const party = 'BuildingElementPartyWall';
  const wall = gableWall(parseRoofRole(role)!.rest.replace(/:\d+$/, ''), member, all);
  return !!wall && (wall.type === party) !== (member.type === party);
}

/** What `planBundleUpdate` writes, and the element each draft role became. */
export interface BundleUpdatePlan {
  update: Record<string, Record<string, unknown>>;
  add: HemieBundleMemberDraft[];
  remove: string[];
  /** The element id each draft role updates. */
  ids: Record<string, string>;
  /** A draft name to the name its element keeps (`keptName`): every reference to a member goes through it. */
  kept: Map<string, string>;
}

/** The name a draft member's element has after `plan`: a link to it (a parent, a host) names this. */
export const keptName = (plan: Pick<BundleUpdatePlan, 'kept'>, name: string): string => plan.kept.get(name) ?? name;

/**
 * How to bring a bundle's members to a new draft: update by role, add new roles, remove the rest. A
 * new role whose member is of the kind (the role before its first ':') of one going, in the same place
 * (`placeMatches`), and of its type or one the user gave it (`typeIsTheUsers`), updates it: a roof drawn again whose house
 * wall took another name keeps its slopes and knee walls, with their names and what the user set on them. Each link the
 * draft makes to a member's name is written to the name it keeps.
 */
export function planBundleUpdate(existing: Element[], draft: HemieBundleDraft): BundleUpdatePlan {
  const byRole = new Map(existing.map((element) => [getHemieBundle(element)!.role, element]));
  const update: Record<string, Record<string, unknown>> = {};
  const add: HemieBundleMemberDraft[] = [];
  const newRoles = new Set(draft.members.map((m) => m.role));
  // A new role takes the element of a role that goes, in its place (`placeMatches`).
  const placed = placeMatches(existing.filter((e) => !newRoles.has(getHemieBundle(e)!.role)), draft.members.filter((m) => !byRole.has(m.role)));
  const byPlace = new Map([...placed].map(([element, role]) => [role, { role: getHemieBundle(element)!.role, element }]));
  const ids: Record<string, string> = {};
  const kept = new Map<string, string>();
  for (const member of draft.members) {
    const moved = byRole.has(member.role) ? undefined : byPlace.get(member.role);
    const current = byRole.get(member.role) ?? moved?.element;
    // A bay's floor stores no type of its own: one whose storey changed (a ground floor moved up
    // over outside air, an exposed floor moved down to the ground) is drawn new, as that storey's.
    // A roof member whose type the draw gave, and gives another now (a gable on a wall made a party wall), is drawn new too.
    const retyped = !!current && current.type !== member.type && ((member.role === 'floor' && getHemieBundle(current)!.kind === 'bay')
      || (!moved && !!roofMemberGroup(member.role) && !typeIsTheUsers(member.role, current)));
    if (!current || retyped) {
      add.push(member);
      continue;
    }
    byRole.delete(moved ? moved.role : member.role);
    ids[member.role] = current.id;
    if (moved && member.name !== current.name) kept.set(member.name, current.name);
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
    // The store keeps a floor's exposed perimeter (`groundExposedPerimeter.ts`), or the user typed it.
    if (member.role === 'floor') delete updates.perimeter;
    // A shaped wall's face owns its height (the store refuses a height beside an unchanged face):
    // the height goes only with a new face.
    if (readProfiledLineFace(extra) && sameProfiledLineFace(extra, current.extra_json)) delete updates.height;
    update[current.id] = {
      ...updates,
      // The draft keeps each member's name (`names`), except one Vulcan gave for another shape (a roof drawn again flat).
      // A member found by its place keeps its own.
      ...(member.name !== current.name && !moved ? { name: member.name } : {}),
      parent_element: member.parent_element,
      extra_json: { ...extra, ...authored, hemie_bundle: extra.hemie_bundle },
    };
    // A roof's wall over a storey wall holds its own construction or the storey wall's, never some of each.
    if (member.storeyWall) {
      update[current.id] = asRoofWall(update[current.id]!, { storeyWall: member.storeyWall, ...(ownsConstruction(current) || typedApart(current, member.storeyWall) ? { own: current } : {}) });
      delete update[current.id]![ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag];
    }
  }
  // A member's parent is another member of the draft (a roof's glazing in its slope): it names the name that member keeps.
  const plan = { kept };
  for (const u of Object.values(update)) if (typeof u.parent_element === 'string') u.parent_element = keptName(plan, u.parent_element);
  return {
    update,
    add: add.map((m) => (m.parent_element && kept.has(m.parent_element) ? { ...m, parent_element: keptName(plan, m.parent_element) } : m)),
    remove: [...byRole.values()].map((element) => element.id),
    ids,
    kept,
  };
}

/**
 * The thermal bridges that go with the members `plan` removes (`bridgesGoneWith`). A member drawn again as another
 * type keeps its role, so it takes none.
 */
export function goneWithMembers(elementsById: Record<string, Element>, plan: Pick<BundleUpdatePlan, 'add' | 'remove'>): string[] {
  const again = new Set(plan.add.map((m) => m.role));
  return bridgesGoneWith(elementsById, plan.remove.filter((id) => !again.has(getHemieBundle(elementsById[id])?.role ?? '')));
}

/** Member names by role, so a regenerated bundle keeps them. */
export function bundleMemberNames(members: Element[]): Record<string, string> {
  return Object.fromEntries(members.map((element) => [getHemieBundle(element)!.role, element.name]));
}

/** The element `window` is drawn in: the element of its zone named by its parent. */
export function glazingHost(window: Element, all: readonly Element[]): Element | undefined {
  if (!window.parent_element) return undefined;
  return all.find((element) => element.name === window.parent_element && element.zoneId === window.zoneId);
}

/**
 * Whether `window` is in an external element, not a party wall or a wall to an unheated space (`hemie.rs`
 * `window_construction`): only there HEM:EPC takes its g-value and frame area fraction, and only elsewhere its heat capacity.
 */
export const inExternalElement = (window: Element, all: readonly Element[]): boolean =>
  !['BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'].includes(glazingHost(window, all)?.type ?? '');

/** The roof part (bundle id) whose slope or roof `window` is drawn in, by its host or its own tag. */
export function glazingRoofPart(window: Element, all: readonly Element[]): string | null {
  return partOfRoof(glazingHost(window, all)) ?? partOfRoof(window) ?? null;
}

/** A window in a conservatory's wall or roof: its opening type defaults to closed. Takes the elements as a list or by id. */
export function isConservatoryGlazing(window: Element, elements: readonly Element[] | Record<string, Element>): boolean {
  const all: readonly Element[] = Array.isArray(elements) ? elements : Object.values(elements);
  const host = glazingHost(window, all);
  // On its wall, or on its roof (the conservatory's own, or its roof part's slope).
  const part = partOfRoof(host);
  return (part ? getHemieBundle(all.find((element) => getHemieBundle(element)?.bundle_id === part)) : getHemieBundle(host))?.kind === 'conservatory';
}

/**
 * A conservatory roof's glazing, drawn by the part or by hand: HEM:EPC takes it with no close
 * shading or security risk (HEMIE enters it as no security risk).
 */
export function isConservatoryRoofGlazing(window: Element | null | undefined, elementsById: Record<string, Element>): boolean {
  if (window?.type !== 'BuildingElementTransparent') return false;
  const all = Object.values(elementsById);
  const roofOf = glazingRoofPart(window, all);
  return !!roofOf && getHemieBundle(all.find((element) => getHemieBundle(element)?.bundle_id === roofOf))?.kind === 'conservatory';
}

/**
 * HEMIE's opening types for a window (its schema `WindowType`) with the editor's names, as every list, summary and
 * converter message shows them (`model_file_words.json`). HEM:EPC gives no default.
 */
export const OPENING_TYPE_OPTIONS = modelFileWords.window_opening_types.map(([value, label]) => ({ value: value!, label: label! }));

/** An opening type by its name; an unknown value as it is. */
export const openingTypeLabel = (type: string): string => OPENING_TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type;

/** The ways a conservatory's glazing opens that HEM:EPC takes (`CONSERVATORY_WALL_WINDOW_TYPES`, hemie_bundles.rs). */
export const CONSERVATORY_OPENING_TYPE_OPTIONS = ['closed', 'half opening top', 'top third opening'].map((value) => ({ value, label: openingTypeLabel(value) }));

export function conservatoryGlazingOpeningType(window: Element): string | null {
  const sections = window.extra_json?.window_sections;
  const first = Array.isArray(sections) ? (sections[0] as { window_type?: unknown } | undefined) : undefined;
  return typeof first?.window_type === 'string' ? first.window_type : null;
}

/** How many opening parts each opening type has (a closed section has none), as HEMIE counts them. */
const OPENING_PART_COUNT: Readonly<Record<string, number>> = {
  closed: 0, 'top dual air flow path': 2, 'central dual air flow path': 2, 'multi air flow path': 3,
};

/** The opening parts of this opening type, top to bottom (HEMIE's `window_part_list` order). */
export function openingPartCount(windowType: string): number {
  return OPENING_PART_COUNT[windowType] ?? 1;
}

/** One opening angle for each opening part, top to bottom; a part with none takes the default, standard. */
export type WindowSectionInput = Readonly<{ windowType: string; widthFraction?: number; openingAngles?: readonly (string | undefined)[] }>;

/** A window's sections, left to right: opening type, width fraction and the opening angle of each part. */
export function windowSections(window: Element): WindowSectionInput[] {
  const sections = window.extra_json?.window_sections;
  if (!Array.isArray(sections)) return [];
  return sections.map((raw) => {
    const section = (raw ?? {}) as { window_type?: unknown; width_fraction?: unknown; window_part_list?: unknown };
    const parts = Array.isArray(section.window_part_list) ? section.window_part_list as ({ opening_angle_category?: unknown } | null)[] : [];
    const angles = parts.map((part) => (typeof part?.opening_angle_category === 'string' ? part.opening_angle_category : undefined));
    return {
      windowType: typeof section.window_type === 'string' ? section.window_type : '',
      ...(typeof section.width_fraction === 'number' && { widthFraction: section.width_fraction }),
      ...(angles.some((angle) => angle !== undefined) && { openingAngles: angles }),
    };
  });
}

/**
 * The width fraction HEM:EPC gives each section that states none: an equal share of what the others leave (`hemie.rs`
 * `section_errors`, `window.py`). Undefined when they leave nothing, which stops the run.
 */
export function blankSectionWidth(sections: readonly WindowSectionInput[]): number | undefined {
  const rest = 1 - sections.reduce((sum, section) => sum + (section.widthFraction ?? 0), 0);
  return rest > 1e-9 ? rest / sections.filter((section) => section.widthFraction === undefined).length : undefined;
}

/**
 * The windows one opening-type choice sets at once: each with one section at most. Conservatory glazing has its own
 * choice, and a window of several sections is set on its own (one message says how many were not changed).
 */
export function openingTypeBulkWindows(windows: readonly Element[], elementsById: Readonly<Record<string, Element>>): Element[] {
  return windows.filter((w) => windowSections(w).length <= 1 && !isConservatoryGlazing(w, elementsById as Record<string, Element>));
}

/** The windows whose sections one form sets at once: all of them when each has as many, else those with one at most. */
export function glazingSectionBulkWindows(windows: readonly Element[], elementsById: Readonly<Record<string, Element>>): Element[] {
  const own = windows.filter((w) => !isConservatoryGlazing(w, elementsById as Record<string, Element>));
  return new Set(own.map((w) => Math.max(1, windowSections(w).length))).size === 1 ? own : openingTypeBulkWindows(own, elementsById);
}

/** The window's extra_json with this opening type on its one section, which keeps its opening angles, top part first. */
export function withOpeningType(window: Element, windowType: string): Record<string, unknown> {
  return withWindowSections(window, [{ ...windowSections(window)[0], windowType }]);
}

/**
 * The window's extra_json with these sections. One section is the whole window, so it states no width. An opening angle other than standard is stated on its part.
 */
export function withWindowSections(window: Element, sections: readonly WindowSectionInput[]): Record<string, unknown> {
  const rest = { ...window.extra_json };
  delete rest.window_sections;
  if (!sections.length) return rest;
  return {
    ...rest,
    window_sections: sections.map((section) => {
      // HEMIE takes exactly one part for each part of the type, or none (all standard). The one angle of a one-part
      // section goes to every part of a type with more (an opening type change, one window or many, keeps it).
      const stated = section.openingAngles ?? [];
      const angles = Array.from({ length: openingPartCount(section.windowType) }, (_, index) => (stated.length === 1 ? stated[0] : stated[index]));
      return {
        window_type: section.windowType,
        ...(sections.length > 1 && section.widthFraction !== undefined && { width_fraction: section.widthFraction }),
        ...(angles.some((angle) => angle && angle !== 'standard')
          && { window_part_list: angles.map((angle) => (angle && angle !== 'standard' ? { opening_angle_category: angle } : {})) }),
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
function groundFloorUnderWall(host: BuildingElementOpaque, elements: Element[]): BuildingElementGround | null {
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

export const ON_HOST_TOL = 0.01;

type WallFace = Pick<ProfileLineFace, 'top_profile' | 'bottom_profile'>;
const mapFace = (face: WallFace, edge: (points: ProfilePoint[], key: keyof WallFace) => ProfilePoint[]): WallFace =>
  ({ top_profile: edge(face.top_profile, 'top_profile'), bottom_profile: edge(face.bottom_profile, 'bottom_profile') });

/** The fields of a wall from `a` to `b` with the drawn shape `face`; `extra`: its other data. */
function shapedWall([a, b]: HostSplitTag['line'], face: WallFace, extra: Element['extra_json']) {
  const mean = profiledFaceMeanHeight(face.top_profile, face.bottom_profile);
  return { ...lineUpdates(a!, b!, mean), height: roundToTwoDecimals(mean), extra_json: { ...extra, geometry_face: { ...(extra?.geometry_face as object | undefined), kind: 'profiled-line-face', ...face } } };
}

/** Where `line` starts and ends along the wall `whole`, 0 to 1. */
const placeOn = (whole: BuildingElementOpaque, line: Element['coordinates']) => line.map((p) => onHost(whole, p).along / hostFrame(whole).length) as [number, number];

/**
 * A wall split for a part, whole again: its own clear height along the line it was split on, with the floor zone where a
 * floor is over it (`floorZoneWallShape`, that rule's one owner), so it is the same whichever piece is the host. `floors`:
 * those with the floor zone the target takes; without them it is the converter's.
 */
function wholeWall(host: BuildingElementOpaque, elements: Element[], floors: readonly Floor[] = []): BuildingElementOpaque {
  const [a, b] = getHostSplit(host)!.line;
  const whole = { ...host, ...lineUpdates(a, b, host.height) };
  const { face } = getHostSplit(host)!;
  if (face) {
    const [t0, t1] = placeOn(whole, host.coordinates);
    const own: WallFace = readProfiledLineFace(host.extra_json) ?? { top_profile: level(host.height), bottom_profile: level(0) };
    // A piece whose shape the user changed puts it in the wall's.
    return { ...whole, ...shapedWall([a, b], mapFace(face, (edge, key) => (sameEdge(stretchBetween(edge, t0, t1), own[key]) ? edge : profileInOrder([
      ...edge.filter((q) => q.t < t0), ...own[key].map((q) => ({ t: t0 + (t1 - t0) * q.t, h: q.h })), ...edge.filter((q) => q.t > t1),
    ], 6))), host.extra_json) } as BuildingElementOpaque;
  }
  const zone = storeyFloorZone(Math.floor(a.z), floors);
  if (zone === undefined || !isStoreyHeightWall(host)) return whole;
  const clear = wallClearHeight(host, zone, elements);
  const holds = isFloorZoneFace(host) || clear < host.height || meetsStoreyAbove({ ...whole, height: clear }, elements, [0, zone], zone / 2);
  const shape = floorZoneWallShape(whole, clear, holds ? zone : 0, elements);
  return { ...whole, ...shape } as BuildingElementOpaque;
}

/**
 * The fields `piece` of the wall `whole` on its own line: its stretch of a drawn shape, and where Vulcan steps the wall's
 * top for the floor zone, the piece's own step.
 */
function pieceOfWall<P extends { coordinates: Element['coordinates']; extra_json?: Element['extra_json'] }>(whole: BuildingElementOpaque, piece: P, elements: Element[]): P {
  if (!isFloorZoneFace(whole)) {
    const face = readProfiledLineFace(whole.extra_json);
    const [t0, t1] = placeOn(whole, piece.coordinates);
    // A part that takes the whole wall leaves its host no length: it keeps the wall's shape.
    if (!face || t1 - t0 < 1e-6) return piece;
    const split = getHostSplit(piece as unknown as Element);
    const extra = split?.host ? { ...piece.extra_json, [HOST_SPLIT_KEY]: { ...split, face: mapFace(face, (edge) => edge) } } : piece.extra_json;
    return { ...piece, ...shapedWall(piece.coordinates, mapFace(face, (edge) => stretchBetween(edge, t0, t1)), extra) };
  }
  const { low, high } = lineFaceTopRange(whole, 0, 1);
  return { ...piece, ...floorZoneWallShape({ ...whole, ...piece } as Element, low, high - low, elements) };
}

/**
 * The anchor's host wall: by the bundle's `host_wall`, else by the anchor's parent (a rename
 * remaps the parent, so a bundle saved before `host_wall` was remapped still finds its wall).
 */
export function hemieBundleHost(anchor: Element, elements: Iterable<Element>, floors?: readonly Floor[]): BuildingElementOpaque | null {
  const tag = getHemieBundle(anchor);
  const all = [...elements];
  const named = (name: unknown) => all.find((element) => element.name === name && element.zoneId === anchor.zoneId && isHemieBundleHost(element));
  const host = (named(tag?.host_wall) ?? named(anchor.parent_element) ?? null) as BuildingElementOpaque | null;
  // Split for this bundle: read along the whole wall it was drawn on.
  const split = getHostSplit(host);
  if (host && tag && split?.bundle_id === tag.bundle_id) {
    return wholeWall(host, all, floors);
  }
  return host;
}

/**
 * Opening a model: an earlier editor turned, mirrored or moved a whole house (or a selection holding a
 * bay or conservatory and its wall) without the whole line a split wall stores (`HostSplitTag.line`), so
 * the storey outline, the roof fit and a redraw read the wall where it was. The sign: the part's floor
 * and the wall's pieces are where one turn, mirror or move of the stored line and the part's corners
 * puts them, and not where they are. The fix moves the stored points as the gesture moves them now
 * (`moveStoredPlanPoints`, then `mirroredPartExtra` for a mirror). A piece moved alone (a drag) leaves
 * the part's floor on the line, so it has no such sign and stays.
 */
export function partHostLinesOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= ON_HOST_TOL;
  const sameSet = (a: Array<{ x: number; y: number }>, b: Array<{ x: number; y: number }>) => a.length === b.length && a.every((p) => b.some((q) => near(p, q))) && b.every((p) => a.some((q) => near(p, q)));
  for (const anchor of elements) {
    const tag = getHemieBundle(anchor);
    if (!tag || tag.kind === 'roof' || tag.role !== 'front-wall' || !tag.parameters) continue;
    const pieces = hostSplitPieces(elements, tag.bundle_id);
    const host = hemieBundleHost(anchor, elements);
    const floor = getHemieBundleMembers(elements, tag.bundle_id).find((m) => getHemieBundle(m)!.role === 'floor');
    if (!pieces.length || !host || !floor || !getHostSplit(elements.find((e) => e.id === host.id))) continue;
    const f = hostFrame(host);
    const p = hemieBundleParameters(anchor, elements)!;
    const corners = tag.kind === 'bay'
      ? bayPlanCorners(host, p as BayParameters)
      : conservatoryFootprint(p as ConservatoryParameters).map(({ along, out }) => ({ x: f.start[0] + f.t[0] * along + f.n[0] * out, y: f.start[1] + f.t[1] * along + f.n[1] * out }));
    if (corners.length < 2 || sameSet(corners, floor.coordinates)) continue;
    const [a, b] = [corners[0]!, corners[corners.length - 1]!];
    const [L0, L1] = getHostSplit(elements.find((e) => e.id === host.id))!.line;
    // Each turn or mirror that takes the opening's ends (a, b) to two of the floor's corners.
    const found = floor.coordinates.flatMap((q0) => floor.coordinates.flatMap((q1) => [false, true].map((mirrored) => {
      const u = { x: b.x - a.x, y: b.y - a.y };
      const v = { x: q1.x - q0.x, y: q1.y - q0.y };
      const length = Math.hypot(u.x, u.y);
      if (q0 === q1 || Math.abs(length - Math.hypot(v.x, v.y)) > ON_HOST_TOL) return null;
      const s = mirrored ? -1 : 1;
      const angle = Math.atan2(v.y, v.x) - Math.atan2(s * u.y, u.x);
      const [c, sn] = [Math.cos(angle), Math.sin(angle)];
      const move = (pt: { x: number; y: number }) => {
        const dx = pt.x - a.x;
        const dy = s * (pt.y - a.y);
        return { x: q0.x + dx * c - dy * sn, y: q0.y + dx * sn + dy * c };
      };
      if (!sameSet(corners.map(move), floor.coordinates)) return null;
      // The pieces lie on the moved line, the start piece at the moved line's first point and the end piece at its last.
      const [M0, M1] = [move(L0), move(L1)];
      const line = { ...host, coordinates: [{ ...M0, z: 0 }, { ...M1, z: 0 }] } as BuildingElementOpaque;
      const onLine = pieces.every((piece) => piece.coordinates.every((pt) => Math.abs(onHost(line, pt).out) <= ON_HOST_TOL));
      const ends = pieces.every((piece) => {
        const role = getHostSplit(piece)!.piece;
        return role === 'strip' || piece.coordinates.some((pt) => near(pt, role === 'start' ? M0 : M1));
      });
      return onLine && ends ? { move, mirrored } : null;
    }))).filter((t) => t !== null);
    // A turn before a mirror: a part the same either way (a symmetric bay across the whole wall) is turned.
    const t = found.find((x) => !x.mirrored) ?? found[0];
    if (!t) continue;
    for (const element of [anchor, ...pieces]) {
      const moved = { ...element, extra_json: moveStoredPlanPoints(element.extra_json, (pt) => { const q = t.move(pt); return { x: cleanPlanNumber(q.x), y: cleanPlanNumber(q.y) }; }) } as Element;
      changed[element.id] = t.mirrored ? { ...moved, extra_json: mirroredPartExtra(moved, f.length) } as Element : moved;
    }
    // A mirror also gives each wall the role of its place, as a mirror now does.
    if (t.mirrored) {
      for (const m of mirroredPartRoles(getHemieBundleMembers(elements, tag.bundle_id).map((m) => changed[m.id] ?? m))) changed[m.id] = m;
    }
    lines.push(openNoticeLine({
      what: tag.bundle_name ?? anchor.name,
      after: `on its wall '${host.name}'`,
      why: "an earlier version kept the wall's old place after a turn, mirror or move",
    }));
  }
  return { lines, changed };
}

/**
 * Opening a model: an earlier editor drew a conservatory open to the home with the wall between them at the house
 * wall's full height, so the outside wall above the conservatory's roof was lost. The internal wall stops at the roof
 * (`wallAtPart`, on the roof as saved), and the strip of outside wall above it is added; an opening of the internal wall
 * that is wholly above the roof goes in the strip. A conservatory saved before its host was split nets less of the wall.
 */
export function openConservatoryWallsOnOpen(elements: readonly Element[], offset: number, newId: () => string): { lines: string[]; changed: Record<string, Element>; added: Element[] } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const added: Element[] = [];
  const taken = new Set(elements.map((e) => e.name));
  for (const anchor of elements) {
    const tag = getHemieBundle(anchor);
    if (tag?.kind !== 'conservatory' || tag.role !== 'front-wall' || !tag.parameters) continue;
    const host = hemieBundleHost(anchor, elements);
    const p = hemieBundleParameters(anchor, elements) as ConservatoryParameters;
    if (!host || conservatoryParametersProblem(host, p)) continue;
    const roof = partRoofMembers(elements, tag.bundle_id);
    const faces = storedRoofFaces(roof.length ? roof : getHemieBundleMembers(elements, tag.bundle_id).filter((m) => getHemieBundle(m)!.role.startsWith('roof')), host, p, offset);
    const span = bundleHostSpan('conservatory', host, p, elements, faces);
    const pieces = hostSplitPieces(elements, tag.bundle_id);
    // Whether the wall is higher than the roof, a wall drawn over the roof included.
    if (!span || !bundleHostSpan('conservatory', host, p, [], faces)!.strips.length || pieces.some((piece) => getHostSplit(piece)!.piece === 'strip')) continue;
    const stem = tag.bundle_name ?? anchor.name;
    const { inner } = wallAtPart(host, span.lo, span.hi, conservatoryWallHeight(host, p), faces);
    const why = `the outside wall above the roof of '${stem}' was left out`;
    if (!pieces.length) {
      const netted = anchor.extra_json?.parent_netting_area;
      const area = round3((span.hi - span.lo) * profiledFaceMeanHeight(inner) + drawnOverArea(host, p, elements, faces));
      if (typeof netted !== 'number' || Math.abs(netted - area) < 0.005) continue;
      changed[anchor.id] = { ...anchor, extra_json: { ...anchor.extra_json, parent_netting_area: area } };
      lines.push(openNoticeLine({ what: `The area '${stem}' takes from '${host.name}'`, before: `${roundToTwoDecimals(netted)} m²`, after: `${roundToTwoDecimals(area)} m²`, why }));
      continue;
    }
    const stored = elements.find((e) => e.id === host.id)!;
    const strips = stripDrafts({ ...host, extra_json: stored.extra_json } as BuildingElementOpaque, tag.bundle_id, span).map((draft) => {
      const name = freeName(`${host.name} over the conservatory`, taken);
      return { ...draft, id: newId(), name } as unknown as BuildingElementOpaque;
    });
    added.push(...strips);
    for (const strip of strips) lines.push(openNoticeAdded({ what: strip.name, value: `${roundToTwoDecimals(strip.area)} m²`, why }));
    const partition = getHemieBundleMembers(elements, tag.bundle_id).find((m) => getHemieBundle(m)!.role === 'partition') as (Element & { height: number; width: number }) | undefined;
    if (!partition) continue;
    const wallNow = { ...partition, ...innerWall(inner, hostFrame(host).base, partition) };
    // Under a wall drawn over the whole roof no strip says that this is done.
    if (Math.abs(wallNow.height - partition.height) >= 0.005) {
      changed[partition.id] = wallNow as Element;
      lines.push(openNoticeLine({ what: `${partition.name} height`, before: `${partition.height} m`, after: `${wallNow.height} m`, why: `it stops at the roof of '${stem}'` }));
    }
    const f = hostFrame(host);
    for (const { element, link } of hostedOnWall(elements, partition)) {
      if (link !== 'parent_element') continue;
      const ends = element.coordinates.map((q) => (q.x - f.start[0]) * f.t[0] + (q.y - f.start[1]) * f.t[1]).sort((x, y) => x - y);
      const foot = footOf(element);
      const strip = strips[stripUnder(span.strips, [ends[0]!, ends[ends.length - 1]!], foot === undefined ? undefined : foot - f.base)];
      if (!strip) continue;
      changed[element.id] = { ...element, parent_element: strip.name } as Element;
      lines.push(openNoticeLine({ what: `${element.name} wall`, before: `'${partition.name}'`, after: `'${strip.name}'`, why: `it is above the roof of '${stem}'` }));
    }
  }
  return { lines, changed, added };
}

/**
 * What is wrong with a part's host wall. `placeAgain`: its saved values draw there, so Place again puts it back (the
 * row's fix, `issueAction`, and the part editor's button). `field`: the part's field the message names, where they do
 * not draw (a change there redraws the part).
 */
export type HostProblem = Readonly<{ message: string; placeAgain?: true; field?: string }>;

/**
 * Why a bundle no longer fits its host wall, or null: the host is gone, or a side wall no longer
 * starts on it (the host moved after the bundle was placed). Shown on the anchor; regenerating
 * the bundle from its parameters places it on the host again.
 */
export function hemieBundleHostProblem(anchor: Element, elements: Iterable<Element>): HostProblem | null {
  const tag = getHemieBundle(anchor);
  if (!tag || tag.role !== 'front-wall') return null;
  const all = [...elements];
  const label = tag.kind === 'bay' ? 'bay' : 'conservatory';
  const host = hemieBundleHost(anchor, all);
  // A host wall with no base height gives the bundle nothing to stand on (isHemieBundleHost).
  const unbased = !host && all.some((element) => element.zoneId === anchor.zoneId && element.name === tag.host_wall
    && element.type === 'BuildingElementOpaque' && element.coordinates?.length === 2 && typeof element.base_height !== 'number');
  if (unbased) return { message: `Its host wall '${tag.host_wall}' has no base height. Enter the wall's base height.` };
  if (!host) return { message: `Its host wall '${tag.host_wall}' is gone. Delete the ${label} and place it again.` };
  const [A, B] = host.coordinates;
  // A piece of a split wall moved off the line the bundle was drawn on: the bundle no longer adjoins it.
  if (all.find((element) => element.id === host.id) !== host) {
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const off = (p: { x: number; y: number }) => Math.abs((p.x - A.x) * dy - (p.y - A.y) * dx) / Math.hypot(dx, dy);
    // Across the line, or along it: the pieces and the part's span cover the line end to end.
    const span = tag.parameters ? bundleHostSpan(tag.kind as HemieBundleKind, host, hemieBundleParameters(anchor, all)!, all) : null;
    const length = Math.hypot(dx, dy);
    const along = (p: { x: number; y: number }) => ((p.x - A.x) * dx + (p.y - A.y) * dy) / length;
    const covers = (piece: Element) => {
      if (!span) return true;
      const role = getHostSplit(piece)!.piece;
      const [from, to] = role === 'start' ? [0, span.lo] : role === 'end' ? [span.hi, length] : [span.lo, span.hi];
      const [a, b] = piece.coordinates.map(along).sort((x, y) => x - y);
      // A conservatory's roof can reach the wall's top over part of the span: its strips stand on the rest.
      if (role === 'strip' && tag.kind === 'conservatory') return a! >= from! - ON_HOST_TOL && b! <= to! + ON_HOST_TOL;
      return Math.abs(a! - from) <= ON_HOST_TOL && Math.abs(b! - to) <= ON_HOST_TOL;
    };
    const moved = hostSplitPieces(all, tag.bundle_id).find((piece) => piece.coordinates.some((p) => off(p) > ON_HOST_TOL) || !covers(piece));
    if (moved) return { message: `'${moved.name}' moved off the line the ${label} was drawn on. Delete the ${label} and place it again.` };
  }
  // Place again draws the part from its saved values on this host: where that draw is refused, the row names what to
  // change instead (`followHemieBundleHosts` already tried the draw at the host's edit).
  const params = hemieBundleParameters(anchor, all);
  const refused = params && (tag.kind === 'bay' ? bayParametersProblem(host, params as BayParameters) : conservatoryParametersProblem(host, params as ConservatoryParameters));
  if (refused) {
    const field = tag.kind === 'bay' ? bayHostFit(host, params as BayParameters)?.field : conservatoryHostFit(host, params as ConservatoryParameters)?.field;
    return { message: refused, ...(field ? { field } : {}) };
  }
  if (host.name !== tag.host_wall) return { message: `Its host wall '${tag.host_wall}' is now '${host.name}'. Choose Place again to attach the ${label} to it.`, placeAgain: true };
  const onHost = (p: { x: number; y: number }) => {
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const k = Math.min(Math.max(((p.x - A.x) * dx + (p.y - A.y) * dy) / (dx * dx + dy * dy), 0), 1);
    return Math.hypot(p.x - (A.x + k * dx), p.y - (A.y + k * dy)) <= ON_HOST_TOL;
  };
  const sides = getHemieBundleMembers(all, tag.bundle_id).filter((m) => ['left-wall', 'right-wall'].includes(getHemieBundle(m)!.role));
  const fits = sides.length === 2 && sides.every((side) => side.coordinates.filter(onHost).length === 1);
  return fits ? null : { message: `The ${label} no longer sits on its host wall '${tag.host_wall}'. Choose Place again to move it onto the wall.`, placeAgain: true };
}

/** A bundle's parameters, read in today's terms (`bayParameters`, `conservatoryParameters`). */
export function hemieBundleParameters(anchor: Element, elements: Iterable<Element>): HemieBundleParameters | null {
  const tag = getHemieBundle(anchor);
  if (!tag?.parameters) return null;
  return tag.kind === 'bay'
    ? bayParameters(tag.parameters as BayParameters, hemieBundleHost(anchor, elements))
    : conservatoryParameters(tag.parameters as ConservatoryParameters, hemieBundleHost(anchor, elements)?.height);
}

/**
 * The opening a bay takes out of its host wall, when it is netted from that wall (not split from
 * it): its name, its span along the wall from the wall's first point, and its height from the
 * wall's foot (m). Null for any other element.
 */
export function bayOpeningInHost(anchor: Element, elements: Iterable<Element>): { name: string; from: number; to: number; height: number } | null {
  const tag = getHemieBundle(anchor);
  if (tag?.kind !== 'bay' || tag.role !== 'front-wall' || anchor.extra_json?.parent_netting_area === undefined) return null;
  const all = [...elements];
  const host = hemieBundleHost(anchor, all);
  const p = hemieBundleParameters(anchor, all) as BayParameters | null;
  if (!host || !p) return null;
  return { name: tag.bundle_name ?? anchor.name, from: p.centre - p.openingWidth / 2, to: p.centre + p.openingWidth / 2, height: bayWallHeight(host, p) };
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
    // HEM:EPC's existing building: the converter owns every conservatory input check (its type,
    // the space an unheated one adjoins, the dwarf wall, the roof and its glazed share), as a CSV
    // run has no editor pass; the panel shows its errors on the front wall. Elsewhere a drawn
    // conservatory is open to the dwelling and the converter reads none of these, so the editor asks.
    if (epc) return null;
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

/** Two edges of a wall over one stretch of it, in metres above the wall's foot, over t 0..1 along the stretch. */
interface WallEdges {
  bottom: ProfilePoint[];
  top: ProfilePoint[];
}

/** A strip of a host wall left over a part lower than the wall: its stretch along the wall, and its edges. */
interface HostStrip extends WallEdges {
  lo: number;
  hi: number;
}

/** Where a bundle adjoins its host, along the wall: the span taken out, and the strips of wall left over the part. */
interface HostSpan {
  lo: number;
  hi: number;
  strips: HostStrip[];
}

const level = (h: number): ProfilePoint[] => [{ t: 0, h }, { t: 1, h }];
const isLevel = (edge: ProfilePoint[]) => edge.every((q) => q.h === edge[0]!.h);
/** A shaped wall is no thinner than this but at its ends (`wallFaceProblem`). */
const THIN_STRIP_M = 0.01;

/** The stretch from t0 to t1 of an edge, over t 0..1 of its own. */
const stretchOf = (edge: ProfilePoint[], ts: number[]): ProfilePoint[] => {
  const [t0, t1] = [ts[0]!, ts[ts.length - 1]!];
  return profileInOrder(ts.map((t) => ({ t: (t - t0) / (t1 - t0), h: round3(interpolateProfileHeight(edge, t)) })), 6);
};

/** As `stretchOf`, with the edge's own bends between. */
const stretchBetween = (points: ProfilePoint[], t0: number, t1: number): ProfilePoint[] => {
  const edge = normalizeProfilePoints(points) ?? points;
  return stretchOf(edge, [t0, ...edge.map((q) => q.t).filter((t) => t > t0 + 1e-9 && t < t1 - 1e-9), t1]);
};

/**
 * The host wall from `lo` to `hi`, where a part adjoins it: `inner`, the wall up to the part's roof, and `strips`, the
 * outside wall above it. The line between them is the bay's height, or where the conservatory's roof (`faces`, above its
 * eaves at `eaves`) meets the wall. The one owner of that line: a conservatory's internal wall, the strips over both kinds.
 * `ruled`: the wall's top there, where the floor zone rule gives it (`bundleHostSpan`).
 */
function wallAtPart(host: BuildingElementOpaque, lo: number, hi: number, eaves: number, faces: Array<{ ring: P3[] }> = [], ruled?: ProfilePoint[]): { inner: ProfilePoint[]; strips: HostStrip[] } {
  const f = hostFrame(host);
  const at = (d: number) => ({ x: f.start[0] + f.t[0] * d, y: f.start[1] + f.t[1] * d });
  const raw = faces.length ? roofProfileAlong(faces, at(lo), at(hi)).map((q) => ({ t: q.t, h: round3(eaves + q.h) })) : level(eaves);
  const line = isLevel(raw) ? level(raw[0]!.h) : raw;
  const shape = readProfiledLineFace(host.extra_json);
  const top = ruled ?? (shape ? stretchBetween(shape.top_profile, lo / f.length, hi / f.length) : level(host.height));
  if (isLevel(line) && isLevel(top)) {
    const [under, over] = [line[0]!.h, top[0]!.h];
    return { inner: level(Math.min(under, over)), strips: over - under > 1e-6 ? [{ lo, hi, bottom: line, top }] : [] };
  }
  return { inner: eitherEdge(top, line, Math.min), strips: stripsBetween(lo, hi, line, top) };
}

/** Every bend of two edges, and each place where they cross. */
function bendsAndCrossings(top: ProfilePoint[], line: ProfilePoint[]): number[] {
  const gap = (t: number) => interpolateProfileHeight(top, t) - interpolateProfileHeight(line, t);
  const bends = wallFaceBreakpoints(top, line);
  return bends.flatMap((t, i) => {
    const next = bends[i + 1];
    if (next === undefined || gap(t) * gap(next) >= 0) return [t];
    return [t, t + ((next - t) * gap(t)) / (gap(t) - gap(next))];
  });
}

/** The lower (`Math.min`) or the higher (`Math.max`) of two edges, all along. */
export const eitherEdge = (a: ProfilePoint[], b: ProfilePoint[], pick: (x: number, y: number) => number): ProfilePoint[] =>
  profileInOrder(bendsAndCrossings(a, b).map((t) => ({ t, h: round3(pick(interpolateProfileHeight(a, t), interpolateProfileHeight(b, t))) })), 6);

/** The strips of wall from the edge `line` up to the edge `top`, each a stretch of `lo` to `hi` where `top` is above. */
function stripsBetween(lo: number, hi: number, line: ProfilePoint[], top: ProfilePoint[]): HostStrip[] {
  const gap = (t: number) => interpolateProfileHeight(top, t) - interpolateProfileHeight(line, t);
  const strips: HostStrip[] = [];
  let run: number[] = [];
  const close = () => {
    const [from, to] = [run[0]!, run[run.length - 1]!];
    if (run.length > 1 && (to - from) * (hi - lo) > THIN_STRIP_M && run.some((t) => gap(t) >= THIN_STRIP_M)) {
      strips.push({ lo: lo + from * (hi - lo), hi: lo + to * (hi - lo), bottom: stretchOf(line, run), top: stretchOf(top, run) });
    }
  };
  for (const t of bendsAndCrossings(top, line)) {
    run.push(t);
    if (gap(t) >= THIN_STRIP_M) continue;
    close();
    run = [t];
  }
  close();
  return strips;
}

/** The outside walls of the model that stand on the host wall's line, apart from the host and what the parts drew: each as a strip of that line. */
function drawnOnHostLine(host: BuildingElementOpaque, elements: readonly Element[]): HostStrip[] {
  const f = hostFrame(host);
  return elements.flatMap((e) => {
    const { base_height, height } = e as BuildingElementOpaque;
    if ((e.type !== 'BuildingElementOpaque' && e.type !== 'BuildingElementPartyWall') || e.id === host.id || e.parent_element || e.coordinates?.length !== 2
      || getHemieBundle(e) || getHostSplit(e) || typeof base_height !== 'number') return [];
    const away = e.coordinates.map((q) => ({ x: q.x - f.start[0], y: q.y - f.start[1] }));
    if (away.some((q) => Math.abs(q.x * f.n[0] + q.y * f.n[1]) > ON_HOST_TOL)) return [];
    const [a, b] = away.map((q) => q.x * f.t[0] + q.y * f.t[1]) as [number, number];
    const face = readProfiledLineFace(e.extra_json);
    const edge = (points: ProfilePoint[]) => {
      const inOrder = (normalizeProfilePoints(points) ?? points).map((q) => ({ t: a < b ? q.t : 1 - q.t, h: round3(base_height - f.base + q.h) }));
      return a < b ? inOrder : inOrder.reverse();
    };
    return [{ lo: Math.min(a, b), hi: Math.max(a, b), bottom: edge(face?.bottom_profile ?? level(0)), top: edge(face?.top_profile ?? level(height)) }];
  });
}

/** What is left of `strip` where the wall `drawn` does not stand. */
function stripBeside(strip: HostStrip, drawn: HostStrip): HostStrip[] {
  const [from, to] = [Math.max(strip.lo, drawn.lo), Math.min(strip.hi, drawn.hi)];
  if (to - from <= ON_HOST_TOL) return [strip];
  const over = (wall: HostStrip, lo: number, hi: number): HostStrip => {
    const [t0, t1] = [lo, hi].map((d) => Math.min(1, Math.max(0, (d - wall.lo) / (wall.hi - wall.lo)))) as [number, number];
    const edge = (points: ProfilePoint[]) => stretchBetween(points, t0, t1);
    return { lo, hi, bottom: edge(wall.bottom), top: edge(wall.top) };
  };
  const [own, wall] = [over(strip, from, to), over(drawn, from, to)];
  // One that stands on its top (the storey above's) or ends at its foot takes none of it.
  const clears = (upper: ProfilePoint[], lower: ProfilePoint[]) => wallFaceBreakpoints(upper, lower).every((t) => interpolateProfileHeight(upper, t) > interpolateProfileHeight(lower, t) - THIN_STRIP_M);
  if (clears(wall.bottom, own.top) || clears(own.bottom, wall.top)) return [strip];
  return [
    ...(from - strip.lo > ON_HOST_TOL ? [over(strip, strip.lo, from)] : []),
    ...stripsBetween(from, to, own.bottom, eitherEdge(own.top, wall.bottom, Math.min)),
    ...stripsBetween(from, to, eitherEdge(own.bottom, wall.top, Math.max), own.top),
    ...(strip.hi - to > ON_HOST_TOL ? [over(strip, to, strip.hi)] : []),
  ];
}

const stripsInOrder = (strips: HostStrip[]) => strips.sort((a, b) => a.lo - b.lo || a.bottom[0]!.h - b.bottom[0]!.h);
const stripsArea = (strips: HostStrip[]) => strips.reduce((sum, s) => sum + (s.hi - s.lo) * profiledFaceMeanHeight(s.top, s.bottom), 0);

/** A wall's height, base above `foot` and shape for its two edges: level ones give a plain wall, others a face with its mean height (`profiledFaceMeanHeight`). */
function wallOfEdges({ bottom, top }: WallEdges, foot: number): { height: number; mean: number; base_height: number; geometry_face?: Record<string, unknown> } {
  const lowest = Math.min(...bottom.map((q) => q.h));
  const base_height = round3(foot + lowest);
  if (isLevel(bottom) && isLevel(top)) {
    const height = round3(top[0]!.h - lowest);
    return { height, mean: height, base_height };
  }
  const above = (edge: ProfilePoint[]) => (isLevel(edge) ? level(edge[0]!.h) : edge).map((q) => ({ t: q.t, h: round3(q.h - lowest) }));
  const face = { kind: 'profiled-line-face', top_profile: above(top), bottom_profile: above(bottom) };
  const mean = profiledFaceMeanHeight(face.top_profile, face.bottom_profile);
  return { height: roundToTwoDecimals(mean), mean, base_height, geometry_face: face };
}

/** A conservatory's internal wall `line` (its width and extra_json) up to the conservatory's roof (`wallAtPart`'s `inner`). */
function innerWall(inner: ProfilePoint[], foot: number, line: { width?: unknown; extra_json?: unknown }) {
  const { mean, geometry_face, ...shape } = wallOfEdges({ bottom: level(0), top: inner }, foot);
  const extra = { ...(line.extra_json as Record<string, unknown> | undefined) };
  delete extra.geometry_face;
  return { ...shape, area: round3(Number(line.width) * mean), extra_json: { ...extra, ...(geometry_face ? { geometry_face } : {}) } };
}

/**
 * The span a bundle takes out of its host wall, or null when it leaves the wall whole (separated or unheated). `faces`: a
 * conservatory's roof above its eaves. `elements`: the model, where a wall drawn over the conservatory takes the strip's place.
 */
function bundleHostSpan(kind: HemieBundleKind, host: BuildingElementOpaque, p: HemieBundleParameters, elements: readonly Element[], faces: Array<{ ring: P3[] }> = []): HostSpan | null {
  // Where Vulcan steps the wall's top for the floor zone, each stretch has the step of its own line, as a strip there has.
  const topOver = (lo: number, hi: number): ProfilePoint[] | undefined => {
    if (!isFloorZoneFace(host)) return undefined;
    const extra_json = { [HOST_SPLIT_KEY]: { bundle_id: '', line: host.coordinates, piece: 'strip' } };
    const { height, extra_json: shaped } = pieceOfWall(host, { coordinates: [alongHost(host, lo), alongHost(host, hi)], height: host.height, extra_json }, elements as Element[]);
    return readProfiledLineFace(shaped)?.top_profile ?? level(height);
  };
  const span = (lo: number, hi: number, eaves: number, roof?: Array<{ ring: P3[] }>): HostSpan => ({
    lo, hi, strips: wallAtPart(host, lo, hi, eaves, roof, topOver(lo, hi)).strips.map((strip) => ({ ...strip, top: topOver(strip.lo, strip.hi) ?? strip.top })),
  });
  // A corner at the wall's end is on it (`PAST_END_M`).
  const l = hostFrame(host).length;
  const onEnd = (d: number) => [0, l].find((end) => Math.abs(d - end) < PAST_END_M + FOOTPRINT_TOL) ?? d;
  if (kind === 'bay') {
    const bay = p as BayParameters;
    return span(onEnd(bay.centre - bay.openingWidth / 2), onEnd(bay.centre + bay.openingWidth / 2), bayWallHeight(host, bay));
  }
  if (kind !== 'conservatory') return null;
  const c = p as ConservatoryParameters;
  if (c.conservatoryType !== 'non-separated') return null;
  const fp = conservatoryFootprint(c);
  const whole = span(onEnd(fp[0].along), onEnd(fp[fp.length - 1].along), conservatoryWallHeight(host, c), faces);
  const drawn = whole.strips.length ? drawnOnHostLine(host, elements) : [];
  return { ...whole, strips: stripsInOrder(drawn.reduce((strips, wall) => strips.flatMap((strip) => stripBeside(strip, wall)), whole.strips)) };
}

/** The area above a conservatory's roof (m²) that walls drawn there take: its host wall has none of it. */
function drawnOverArea(host: BuildingElementOpaque, p: ConservatoryParameters, elements: readonly Element[], faces: Array<{ ring: P3[] }>): number {
  const [whole, left] = [[], elements].map((all) => stripsArea(bundleHostSpan('conservatory', host, p, all, faces)?.strips ?? [])) as [number, number];
  return whole - left;
}

/** Two spans at one place along the wall, to the millimetre a piece's ends are saved at: they differ in the strips over the part at most. */
const samePlace = (a: HostSpan, b: HostSpan) => Math.abs(a.lo - b.lo) < 1e-3 && Math.abs(a.hi - b.hi) < 1e-3;
/** Heights to the millimetre a strip is saved at. */
const sameEdge = (a: ProfilePoint[], b: ProfilePoint[]) => wallFaceBreakpoints(a, b).every((t) => Math.abs(interpolateProfileHeight(a, t) - interpolateProfileHeight(b, t)) < 2e-3);
const sameSpan = (a: HostSpan, b: HostSpan) => samePlace(a, b)
  && a.strips.length === b.strips.length && a.strips.every((s, i) => {
    const q = b.strips[i]!;
    return Math.abs(s.lo - q.lo) < 2e-3 && Math.abs(s.hi - q.hi) < 2e-3 && sameEdge(s.bottom, q.bottom) && sameEdge(s.top, q.top);
  });

/** The strips of outside wall over the conservatories open to the home. */
export function wallsOverConservatories(elements: readonly Element[]): Set<Element> {
  const ids = new Set(elements.flatMap((e) => (getHemieBundle(e)?.kind === 'conservatory' ? [getHemieBundle(e)!.bundle_id] : [])));
  return new Set(elements.filter((e) => getHostSplit(e)?.piece === 'strip' && ids.has(getHostSplit(e)!.bundle_id)));
}

/** The pieces of a host split for a bundle. */
export function hostSplitPieces(elements: Iterable<Element>, bundleId: string): Element[] {
  return [...elements].filter((element) => getHostSplit(element)?.bundle_id === bundleId);
}

/** The span a split host has now: from its pieces. */
function currentSpan(pieces: Element[]): HostSpan | null {
  const host = pieces.find((piece) => getHostSplit(piece)!.host) as BuildingElementOpaque | undefined;
  if (!host) return null;
  // Along the whole wall: the host may be any piece (a mirror makes it the end piece).
  const f = hostFrame({ ...host, coordinates: getHostSplit(host)!.line });
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const start = pieces.find((piece) => getHostSplit(piece)!.piece === 'start');
  const end = pieces.find((piece) => getHostSplit(piece)!.piece === 'end');
  const over = pieces.filter((piece) => getHostSplit(piece)!.piece === 'strip') as BuildingElementOpaque[];
  // Vulcan writes the strip's base when it splits the host (splitHost); a strip with none has no span.
  if (over.some((strip) => typeof strip.base_height !== 'number')) return null;
  const strips = over.map((strip): HostStrip => {
    const face = readProfiledLineFace(strip.extra_json);
    const from = strip.base_height! - f.base;
    const edge = (points: ProfilePoint[]) => points.map((q) => ({ t: q.t, h: round3(from + q.h) }));
    return { lo: along(strip.coordinates[0]), hi: along(strip.coordinates[1]), bottom: edge(face?.bottom_profile ?? level(0)), top: edge(face?.top_profile ?? level(strip.height)) };
  });
  return {
    lo: start ? along(start.coordinates[1]) : 0,
    hi: end ? along(end.coordinates[0]) : f.length,
    strips: stripsInOrder(strips),
  };
}

/** The pieces are `span` of the wall `whole` as it stands: with no strip to say so, its other piece has the wall's top. */
function splitAs(pieces: Element[], span: HostSpan, whole: BuildingElementOpaque, elements: Element[]): boolean {
  const was = currentSpan(pieces);
  const other = pieces.find((piece) => !getHostSplit(piece)!.host) as BuildingElementOpaque | undefined;
  if (!was || !sameSpan(was, span)) return false;
  if (span.strips.length || !other) return true;
  const now = pieceOfWall(whole, { coordinates: other.coordinates, height: whole.height, extra_json: whole.extra_json }, elements);
  return Math.abs(other.height - now.height) < 1e-6 && sameProfiledLineFace(other.extra_json, now.extra_json);
}

/** The store actions a host split uses. */
type SplitStore = Pick<HemieBundleStore, 'floorsForZones' | 'elementsById' | 'currentElements' | 'addElements' | 'updateElementsBulk' | 'removeElement'>;

const lineUpdates = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, height: number) => {
  const width = round3(Math.hypot(b.x - a.x, b.y - a.y));
  return { coordinates: [{ ...a }, { ...b }], width, area: round3(width * height) };
};

type HostedOnWall = { element: Element; link: 'parent_element' | 'host_element' };

const DWELLING_LINKED: ReadonlySet<string> = new Set(['Vents', 'MechanicalVentilation', 'MechanicalVentilationTerminal']);

/**
 * Every element that names `wall` as its host: an opening, vent, fan or thermal bridge (`parent_element`) and an MVHR
 * terminal (`host_element`). A name is unique only in its zone, so the zone must match too. A vent's, fan's or terminal's
 * link is the dwelling's (`createParentElementLookup`): it is on the only wall of that name, whatever its zone. Opened
 * from a file it has no zone (its row has no Zone column), so where two walls have the name it is on the one it stands on.
 */
function linkedToWall(all: Iterable<Element>, wall: Element): HostedOnWall[] {
  const elements = [...all];
  let alone: boolean | undefined;
  const only = () => (alone ??= !elements.some((other) => other.id !== wall.id && other.name === wall.name
    && (other.type === 'BuildingElementOpaque' || other.type === 'BuildingElementTransparent')));
  const standsOn = (element: Element) => {
    const point = element.coordinates?.[0];
    if (!point || wall.coordinates.length < 2 || (element.floorId && wall.floorId && element.floorId !== wall.floorId)) return false;
    const { point: nearest } = onHost(wall as BuildingElementOpaque, point);
    return Math.hypot(point.x - nearest.x, point.y - nearest.y) <= ON_HOST_TOL;
  };
  return elements.flatMap((element): HostedOnWall[] => {
    const link = element.type === 'MechanicalVentilationTerminal' ? 'host_element' : 'parent_element';
    if ((element as { host_element?: string | null; parent_element?: string | null })[link] !== wall.name) return [];
    return element.zoneId === wall.zoneId || (DWELLING_LINKED.has(element.type) && (only() || (!element.zoneId && standsOn(element)))) ? [{ element, link }] : [];
  });
}

/** What `wall` holds in plan (`linkedToWall`): not a part drawn on it, nor a row with no drawing, nor a thermal bridge line (`relayLines`). */
export const hostedOnWall = (all: Iterable<Element>, wall: Element): HostedOnWall[] =>
  linkedToWall(all, wall).filter(({ element }) => element.coordinates?.length && !getHemieBundle(element) && element.type !== 'ThermalBridgeLinear');

/**
 * The bulk update that gives `wall` a new line and keeps what it holds in its place in plan. As a
 * wall's line changes the store keeps each at the same fraction of its length (`updateElement`), so
 * the order matters: those `movesTo` names a new wall for leave first, and the rest are put back last.
 */
function recutWall(all: Iterable<Element>, wall: Element, line: Partial<Element>, movesTo: (element: Element) => string | null = () => null): Record<string, Partial<Element>> {
  const held = hostedOnWall(all, wall).map((on) => ({ ...on, to: movesTo(on.element) }));
  return {
    ...Object.fromEntries(held.flatMap(({ element, link, to }) => (to ? [[element.id, { [link]: to }]] : []))),
    [wall.id]: line,
    ...Object.fromEntries(held.flatMap(({ element, to }) => (to ? [] : [[element.id, { coordinates: element.coordinates.map((p) => ({ ...p })) }]]))),
  } as Record<string, Partial<Element>>;
}

/**
 * Puts the thermal bridge lines of a wall where the wall runs, once `was` (its pieces in `before`, where the lines were in their place)
 * is cut or joined into `now` (`relayBridgeLines`). The store moves a wall's lines with its ends, right only for a wall made longer or shorter.
 */
function relayLines(state: SplitStore, before: Record<string, Element>, was: readonly Element[], now: readonly Element[], why?: 'drawn'): void {
  const elements = state.currentElements();
  const { updates, removed, added, held } = relayBridgeLines(Object.values(before), was.map(({ id }) => before[id]!), now.map(({ id }) => elements[id]!), why);
  const host = now.map(({ id }) => elements[id]!).find((piece) => getHostSplit(piece)?.host);
  if (host) updates[host.id] = { extra_json: withHeldLines(host, held) };
  const changed = Object.entries(updates).filter(([id, update]) => elements[id] && !jsonValuesEqual({ ...elements[id], ...update }, elements[id]));
  if (changed.length) state.updateElementsBulk(Object.fromEntries(changed));
  for (const id of removed) state.removeElement(id);
  if (added.length) state.addElements(added);
}

/** The host wall's extra_json with these lines held. */
function withHeldLines(host: Element, held: HeldLine[]): Element['extra_json'] {
  const { held: _was, ...split } = getHostSplit(host)!;
  return { ...host.extra_json, [HOST_SPLIT_KEY]: { ...split, ...(held.length ? { held } : {}) } };
}

/**
 * A thermal bridge line that ran on through the opening of a bay or conservatory, as Vulcan left it, is cut there (`relayBridgeLines`).
 * A gap in a line stays: it can be one the assessor deleted.
 */
export function wallBridgeLinesOnOpen(elements: readonly Element[], newId: () => string): { lines: string[]; changed: Record<string, Element>; added: Element[]; addedTo: Record<string, string> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const added: Element[] = [];
  /** For each of `added`, the saved line it is a piece of. */
  const addedTo: Record<string, string> = {};
  // A wall that holds lines was cut by a Vulcan with this rule.
  for (const host of elements.filter((element) => getHostSplit(element)?.host && !getHostSplit(element)!.held)) {
    const tag = getHostSplit(host)!;
    const all = [...elements.map((element) => changed[element.id] ?? element), ...added];
    const pieces = hostSplitPieces(all, tag.bundle_id);
    const cut = relayBridgeLines(all, pieces, pieces, 'saved');
    if (!cut.held.length) continue;
    const bundle = getHemieBundleMembers(all, tag.bundle_id)[0];
    const part = bundle ? getHemieBundle(bundle)!.bundle_name ?? bundle.name : host.name;
    const fresh = cut.added.map((draft, i) => {
      const [line, of] = [{ ...draft, id: newId() } as unknown as Element, cut.addedTo[i]!];
      addedTo[line.id] = addedTo[of] ?? of;
      return { line, of };
    });
    for (const [id, update] of Object.entries(cut.updates)) {
      const line = all.find((element) => element.id === id)!;
      const next = { ...line, ...update } as Element;
      // A line along two walls, each with a part, is cut twice.
      const again = added.indexOf(line);
      if (again < 0) changed[id] = next; else added[again] = next;
      const now = [next, ...fresh.flatMap((piece) => (piece.of === id ? [piece.line] : []))].map((piece) => `${(piece as ThermalBridgeLinear).length} m`);
      lines.push(`${line.name} now stops at the opening of '${part}': ${listed(now)}, before ${(line as ThermalBridgeLinear).length} m`);
    }
    added.push(...fresh.map(({ line }) => line));
    changed[host.id] = { ...(changed[host.id] ?? host), extra_json: withHeldLines(host, cut.held) } as Element;
  }
  return { lines, changed, added, addedTo };
}

/** The middle of an element in plan: its own point, or half-way along its line. */
const planMiddle = ({ coordinates: c }: Element) => {
  const end = c[1] ?? c[0];
  return { x: (c[0].x + end.x) / 2, y: (c[0].y + end.y) / 2 };
};

/**
 * The spans taken out of walls for bays and conservatories, in plan, with the storey of the wall:
 * an opening into the part, with no wall in it. Over a part lower than its wall, a strip of wall
 * stays, so the span is not open to the roof above there.
 */
export function openHostSpans(elements: Iterable<Element>): Array<{ a: { x: number; y: number }; b: { x: number; y: number }; level: number }> {
  const byBundle = new Map<string, Element[]>();
  for (const element of elements) {
    const split = getHostSplit(element);
    if (split) byBundle.set(split.bundle_id, [...(byBundle.get(split.bundle_id) ?? []), element]);
  }
  return [...byBundle.values()].flatMap((pieces) => {
    const { line } = getHostSplit(pieces[0])!;
    const start = pieces.find((piece) => getHostSplit(piece)!.piece === 'start');
    const end = pieces.find((piece) => getHostSplit(piece)!.piece === 'end');
    const [a, b] = [start?.coordinates[1] ?? line[0], end?.coordinates[0] ?? line[1]];
    const from = (p: { x: number; y: number }) => Math.hypot(p.x - a.x, p.y - a.y);
    // The strips in order from a: open where no strip stands.
    const strips = pieces.filter((piece) => getHostSplit(piece)!.piece === 'strip').map((piece) => [...piece.coordinates].sort((p, q) => from(p) - from(q)))
      .sort((p, q) => from(p[0]!) - from(q[0]!));
    // One strip can stand over another: the two are one stretch.
    const ends = strips.reduce((all, [p, q]) => {
      const last = all[all.length - 1]!;
      return from(p!) < from(last) - ON_HOST_TOL ? [...all.slice(0, -1), from(q!) > from(last) ? q! : last] : [...all, p!, q!];
    }, [a]).concat(b);
    return Array.from({ length: ends.length / 2 }, (_, i) => ({ a: ends[2 * i]!, b: ends[2 * i + 1]!, level: Math.floor(line[0].z) }))
      .filter((open) => Math.hypot(open.b.x - open.a.x, open.b.y - open.a.y) > ON_HOST_TOL);
  });
}

/** Whether another bundle stands on one of these pieces (other than the host, which it may share). */
function piecesHostOthers(all: Element[], pieces: Element[]): boolean {
  const others = pieces.filter((piece) => !getHostSplit(piece)!.host);
  return all.some((element) => others.some((piece) => element.zoneId === piece.zoneId && getHemieBundle(element)?.host_wall === piece.name));
}

/**
 * Joins a host split for this bundle back into one wall: the pieces' openings return to it, and a
 * solar panel forgets a piece it has turned off, but for `resplit` (the pieces are drawn again).
 */
function restoreHost(state: SplitStore, bundleId: string, resplit = false): void {
  const before = state.elementsById;
  const pieces = hostSplitPieces(Object.values(state.elementsById), bundleId);
  const host = pieces.find((piece) => getHostSplit(piece)!.host);
  const untagged = Object.fromEntries(pieces.map((piece) => {
    const extra = { ...piece.extra_json };
    delete extra[HOST_SPLIT_KEY];
    return [piece.id, { extra_json: extra }];
  }));
  const untag = () => state.updateElementsBulk(untagged);
  // The host wall itself was deleted (or split again for another part): its pieces stay, as ordinary walls.
  if (!host) return untag();
  const others = pieces.filter((piece) => piece !== host);
  const gone = new Set(others.map((piece) => piece.id));
  // Another part placed on a piece keeps it: the wall stays split, its pieces ordinary walls.
  const all = Object.values(state.elementsById);
  if (piecesHostOthers(all, pieces)) return untag();
  const whole = wholeWall(host as BuildingElementOpaque, all, state.floorsForZones());
  const extra = { ...whole.extra_json };
  delete extra[HOST_SPLIT_KEY];
  const { coordinates, width, height, area } = whole;
  const updates: Record<string, Partial<Element>> = {
    ...recutWall(all, host, { coordinates, width, height, area, extra_json: extra } as Partial<Element>),
    ...Object.fromEntries(others.flatMap((piece) => linkedToWall(all, piece).map(({ element, link }) => [element.id, { [link]: host.name }]))),
    ...(resplit ? {} : pvShadingOffWithout(all, gone)),
  };
  state.updateElementsBulk(updates);
  // The host, whole again, closes the outline its pieces closed: the floor zone should not refuse this.
  for (const piece of others) state.removeElement(piece.id);
  // Split again at once, the lines go from the old opening to the new one (`drawHemieBundle`).
  if (!resplit) relayLines(state, before, pieces, [host]);
}

/** The lowest point of an opening, vent, fan or terminal, in metres above the ground. */
const footOf = (element: Element): number | undefined => {
  const e = element as { base_height?: unknown; mid_height_air_flow_path?: unknown };
  return [e.base_height, e.mid_height_air_flow_path].find((v): v is number => typeof v === 'number' && Number.isFinite(v));
};

/** Which of the strips over a part `element` stands wholly on (its foot is `foot` above the wall's), or -1. */
const stripUnder = (strips: HostStrip[], [a, b]: readonly [number, number], foot: number | undefined): number => strips.findIndex((strip) => {
  const t = (d: number) => (d - strip.lo) / (strip.hi - strip.lo);
  return foot !== undefined && a >= strip.lo - 1e-6 && b <= strip.hi + 1e-6
    && [t(a), ...strip.bottom.map((q) => q.t).filter((q) => q > t(a) && q < t(b)), t(b)].every((q) => foot >= interpolateProfileHeight(strip.bottom, q) - 1e-6);
});

/**
 * Why the span cannot come out of the host wall (an opening, vent, fan or terminal stands in it, or reaches into it), or
 * null. One wholly above the part's roof stays, in the strip of wall there. `pieces`: the walls the host is split in now, when the part moves. A thermal
 * bridge along the wall is not an opening: it runs where the wall does (`relayBridgeLines`).
 */
function splitProblem(all: Element[], host: BuildingElementOpaque, span: HostSpan, label: string, pieces: Element[] = []): string | null {
  const f = hostFrame(host);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const inside = [host, ...pieces.filter((piece) => piece.id !== host.id)].flatMap((wall) => hostedOnWall(all, wall)).find(({ element }) => {
    // Any part of it, not only its middle: the split gives it a piece that one end would be off.
    const [a, b] = [along(element.coordinates[0]), along(element.coordinates[1] ?? element.coordinates[0])].sort((x, y) => x - y) as [number, number];
    const foot = footOf(element);
    return b > span.lo + 1e-6 && a < span.hi - 1e-6 && stripUnder(span.strips, [a, b], foot === undefined ? undefined : foot - f.base) < 0;
  })?.element;
  if (!inside) return null;
  return inside.coordinates.length > 1
    ? `'${inside.name}' reaches into the part of '${host.name}' the ${label} adjoins: move it, make it narrower or delete it first.`
    : `'${inside.name}' is in the part of '${host.name}' the ${label} adjoins: move it or delete it first.`;
}

/** `stem`, or with the first number that makes it new to `taken`, which then holds it. */
export function freeName(stem: string, taken: Set<string>): string {
  let name = stem;
  for (let i = 2; taken.has(name); i += 1) name = `${stem} (${i})`;
  taken.add(name);
  return name;
}

/** The strips of `host` over a part, as walls with the host's construction and no name yet. */
function stripDrafts(host: BuildingElementOpaque, bundleId: string, span: HostSpan): Array<Omit<ElementDraft, 'name'>> {
  const f = hostFrame(host);
  const at = (d: number) => alongHost(host, d);
  const fields: Record<string, unknown> = { ...host };
  delete fields.id;
  delete fields.name;
  const extra: Record<string, unknown> = { ...host.extra_json };
  delete extra.geometry_face;
  const line = (getHostSplit(host)?.line ?? host.coordinates).map((q) => ({ ...q }));
  return span.strips.map((strip) => {
    const { mean, geometry_face, ...shape } = wallOfEdges(strip, f.base);
    return {
      ...fields,
      ...lineUpdates(at(strip.lo), at(strip.hi), mean),
      ...shape,
      extra_json: {
        ...extra,
        ...(geometry_face ? { geometry_face: { ...geometry_face, ...(isFloorZoneFace(host) && !isLevel(strip.top) ? { set_by: FLOOR_ZONE_FACE } : {}) } } : {}),
        [HOST_SPLIT_KEY]: { bundle_id: bundleId, line, piece: 'strip' },
      },
    } as unknown as Omit<ElementDraft, 'name'>;
  });
}

/**
 * Takes the span out of the host wall: the wall before it stays the host (or the wall after it,
 * when the span starts at the wall's first point), the wall after it is a new wall, and over a part
 * lower than the wall a strip of it stays. An opening in the span under the part's roof stops the split. `before`: the
 * pieces it was split in, drawn again here: each keeps its id (`ids`) and its own choice in a panel's Close shading, and a strip its name and construction.
 */
function splitHost(state: SplitStore, host: BuildingElementOpaque, bundleId: string, span: HostSpan, label: string, before: readonly Element[] = []): { problem: string } | { pieces: ElementDraft[]; ids: Array<string | undefined> } {
  const f = hostFrame(host);
  const all = Object.values(state.elementsById);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const problem = splitProblem(all, host, span, label);
  if (problem) return { problem };
  const at = (d: number) => alongHost(host, d);
  const line = [{ ...host.coordinates[0] }, { ...host.coordinates[1] }];
  const hasStart = span.lo > 1e-3;
  const hasEnd = f.length - span.hi > 1e-3;
  const tag = (piece: HostSplitTag['piece'], isHost: boolean) => ({ ...host.extra_json, [HOST_SPLIT_KEY]: { bundle_id: bundleId, line, piece, ...(isHost ? { host: true } : {}) } });
  const taken = new Set(all.map((element) => element.name));
  const fields: Record<string, unknown> = { ...host };
  delete fields.id;
  delete fields.name;
  const copy = (updates: Record<string, unknown>, name: string) => ({ ...fields, ...updates, name }) as unknown as ElementDraft;
  const endName = hasStart && hasEnd ? freeName(host.name, taken) : host.name;
  const drafts: ElementDraft[] = [];
  if (hasStart && hasEnd) drafts.push(copy(pieceOfWall(host, { ...lineUpdates(at(span.hi), line[1], host.height), extra_json: tag('end', false) }, all), endName));
  const kept = before.filter((piece) => getHostSplit(piece)!.piece === 'strip');
  const strips = stripDrafts(host, bundleId, span).map((strip, i) => {
    const was = kept[i];
    const name = was && !taken.has(was.name) ? was.name : freeName(`${host.name} over the ${label}`, taken);
    taken.add(name);
    // The host's construction, or its own.
    return { ...(was && ownsConstruction(was) ? asPieceOfWall(strip, was, 'own') : strip), name } as ElementDraft;
  });
  drafts.push(...strips);
  const onStrip = (held: Element) => {
    const ends = held.coordinates.map(along).sort((x, y) => x - y);
    const foot = footOf(held);
    return strips[stripUnder(span.strips, [ends[0]!, ends[ends.length - 1]!], foot === undefined ? undefined : foot - f.base)]?.name;
  };
  // In one write: what is above the part's roof moves to its strip, what is past the span to the piece after it, and the
  // host keeps the piece before the span (with none, the piece after it).
  state.updateElementsBulk({
    ...wallSplitUpdates(all, host.name, drafts.map((draft) => draft.name!).filter((name) => !before.some((piece) => piece.name === name))),
    ...recutWall(all, host, pieceOfWall(host, hasStart
      ? { ...lineUpdates(line[0], at(span.lo), host.height), extra_json: tag('start', true) }
      : { ...lineUpdates(at(span.hi), line[1], host.height), extra_json: tag('end', true) }, all) as Partial<Element>,
    (held) => onStrip(held) ?? (hasStart && hasEnd && along(planMiddle(held)) >= span.hi - 1e-6 ? endName : null)),
  });
  // The new pieces are the caller's to add, last: adding records the undo step.
  const level = before.find((piece) => !getHostSplit(piece)!.host && !kept.includes(piece));
  return { pieces: drafts, ids: [...(hasStart && hasEnd ? [level?.id] : []), ...strips.map((_, i) => kept[i]?.id)] };
}

/** How near a click a junction on the wall must be for Split wall to split there (or `snapM`, when larger). */
const SPLIT_SNAP_M = 0.3;

/**
 * Where along `wall` the nearest end of another straight wall of its storey meets it (a corner of
 * an extension drawn against it, which the outline message asks to split at), within
 * `snapM` of `along` and clear of the wall's own ends. Null when there is none.
 */
function junctionNear(wall: BuildingElementOpaque, all: readonly Element[], along: number, snapM: number): number | null {
  const f = hostFrame(wall);
  const z = wall.coordinates[0].z;
  let best: number | null = null;
  for (const element of all) {
    // Only another wall: a pipe or a shading line that ends on the wall is no junction.
    const { pitch } = element as { pitch?: number };
    const isWall = element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementPartyWall' || element.type.startsWith('BuildingElementAdjacent');
    if (element.id === wall.id || !isWall || element.parent_element || element.coordinates?.length !== 2 || element.coordinates[0].z !== z
      || (pitch !== undefined && !isVerticalPitch(pitch))) continue;
    for (const p of element.coordinates) {
      const at = onHost(wall, p);
      const t = (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
      if (Math.abs(at.out) > ON_HOST_TOL || t < 0.1 || t > f.length - 0.1 || Math.abs(t - along) > snapM) continue;
      if (best === null || Math.abs(t - along) < Math.abs(best - along)) best = t;
    }
  }
  return best;
}

/**
 * The wall a bay, conservatory or Split wall click at `point` is on: the nearest within
 * `tolerance`, and where two meet, the one the point is part-way along (at an extension's corner,
 * the wall that goes on past it; of two on one line, the one whose nearer end is further away). With no wall there that takes a part, why the nearest wall takes
 * none; null with no wall there.
 */
export function hemieBundleHostAt(elements: readonly Element[], point: { x: number; y: number }, tolerance: number): { host: BuildingElementOpaque } | { problem: string } | null {
  const along = (A: { x: number; y: number }, B: { x: number; y: number }) => {
    const vx = B.x - A.x; const vy = B.y - A.y;
    const length = Math.hypot(vx, vy) || 1;
    const t = Math.max(0, Math.min(length, ((point.x - A.x) * vx + (point.y - A.y) * vy) / length));
    return { t, length, d: Math.hypot(point.x - (A.x + (t / length) * vx), point.y - (A.y + (t / length) * vy)) };
  };
  const near = elements.flatMap((element) => {
    if (element.coordinates?.length !== 2 || element.parent_element) return [];
    const { t, length, d } = along(element.coordinates[0], element.coordinates[1]);
    return d <= tolerance ? [{ element, d, atEnd: t < 0.1 || length - t < 0.1, fromEnd: Math.min(t, length - t) }] : [];
    // Of two walls on one line (an extension's wall over the house's), the one that goes on further past the point.
  }).sort((a, b) => Number(a.atEnd) - Number(b.atEnd) || (Math.abs(a.d - b.d) < 1e-6 ? 0 : a.d - b.d) || b.fromEnd - a.fromEnd);
  const host = near.find(({ element }) => isHemieBundleHost(element))?.element as BuildingElementOpaque | undefined;
  if (host) return { host };
  // In the span a bay or conservatory took out of its wall: that wall already holds it.
  const split = elements.find((element) => {
    const line = getHostSplit(element)?.host ? getHostSplit(element)!.line : null;
    return line && line.length >= 2 && along(line[0], line[line.length - 1]).d <= tolerance;
  });
  const held = split && hostHoldsPart(split as BuildingElementOpaque, elements);
  if (held) return { problem: held };
  const other = near.find(({ element }) => element.type === 'BuildingElementPartyWall' || element.type.startsWith('BuildingElementAdjacent'));
  return other ? { problem: `'${other.element.name}' is not an external wall: click an external wall.` } : null;
}

/**
 * Why `host` takes no new bay or conservatory: it already holds one (a wall split for one part
 * takes no other, as its pieces' record of the whole wall is that part's). Null when it is free.
 */
export function hostHoldsPart(host: BuildingElementOpaque, all: readonly Element[]): string | null {
  return getHostSplit(host) || all.some((element) => element.zoneId === host.zoneId && getHemieBundle(element)?.host_wall === host.name)
    ? `'${host.name}' already holds a bay or conservatory: place it on another wall, or delete that part first.`
    : null;
}

/**
 * The corner that a cut at `at` in `wall` puts in each plain floor and ceiling of its storey along the wall, so a corner
 * dragged from the cut takes them with it. The corner is on their edge, so nothing else changes (`onlyAddsCorners`).
 */
function cutInFloors(all: readonly Element[], wall: BuildingElementOpaque, at: { x: number; y: number; z: number }): Record<string, Partial<Element>> {
  const storey = Math.floor(at.z);
  return Object.fromEntries(all.flatMap((floor): Array<[string, Partial<Element>]> => {
    const { pitch } = floor as { pitch?: number };
    const ring = floor.coordinates ?? [];
    if (!/^BuildingElement/.test(floor.type) || floor.isPlaceholder || ring.length < 3 || Math.floor(ring[0]!.z) !== storey
      || (pitch !== undefined && pitch !== 0 && pitch !== 180) || getHemieBundle(floor) || floor.extra_json?.dormer_bundle) return [];
    // A corner that is there already takes no second one.
    if (ring.some((p) => Math.hypot(p.x - at.x, p.y - at.y) <= ON_HOST_TOL)) return [];
    for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length]!;
      // The edge lies along the wall, not across it at the cut.
      if (![a, b].every((p) => Math.abs(onHost(wall, p).out) <= ON_HOST_TOL)) continue;
      const coordinates = [...ring.slice(0, i + 1), { ...at, z: a.z }, ...ring.slice(i + 1)];
      if (onlyAddsCorners(ring, coordinates)) return [[floor.id, { coordinates }]];
    }
    return [];
  }));
}

/**
 * Splits a straight wall in two where `point` falls on it (the "Split wall" tool): the wall keeps
 * the part before the point, and the part after it is a new wall with the same fields. What the
 * wall holds (openings, vents, fans, terminals, thermal bridges) stays in its place in plan, on the part it is on. The floors and ceilings
 * along it take the cut as a corner (`cutInFloors`). Returns the new wall's id, or why it cannot split there. A junction within
 * `snapM` (the canvas passes 12 screen px at its zoom; never under 0.3 m) takes the split.
 */
export function splitWallAt(state: SplitStore & Pick<HemieBundleStore, 'writeAs'>, wall: BuildingElementOpaque, point: { x: number; y: number }, snapM = SPLIT_SNAP_M): { id: string } | { problem: string } {
  const f = hostFrame(wall);
  const before = state.elementsById;
  const all = Object.values(before);
  const along = (p: { x: number; y: number }) => (p.x - f.start[0]) * f.t[0] + (p.y - f.start[1]) * f.t[1];
  const children = hostedOnWall(all, wall).flatMap(({ element }) => (element.coordinates.length >= 2 ? [element] : []));
  const acrossAt = (t: number) => children.find((child) => {
    const [a, b] = [along(child.coordinates[0]), along(child.coordinates[1])];
    return Math.min(a, b) < t - 1e-6 && Math.max(a, b) > t + 1e-6;
  });
  // The cut is saved to the millimetre, and on a turned plan few such points are on the wall's line: a click takes one within 5 cm that is.
  const savedAt = (t: number) => {
    const [x, y] = add(f.start, scale(f.t, t));
    return { x: round3(x), y: round3(y), z: wall.coordinates[0].z };
  };
  const clicked = round3(onHost(wall, point).along);
  const beside = Array.from({ length: 101 }, (_, i) => clicked + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.001);
  const d = round3(junctionNear(wall, all, clicked, Math.max(SPLIT_SNAP_M, snapM))
    ?? beside.find((t) => !acrossAt(t) && Math.abs(onHost(wall, savedAt(t)).out) < 2e-5) ?? clicked);
  if (d < 0.1 || f.length - d < 0.1) return { problem: 'Click further from the wall\'s ends to split it.' };
  const across = acrossAt(d);
  if (across) return { problem: `'${across.name}' is where the wall would split: split it beside the opening.` };
  if (getHemieBundle(wall) || getHostSplit(wall) || all.some((element) => element.zoneId === wall.zoneId && getHemieBundle(element)?.host_wall === wall.name)) {
    return { problem: `'${wall.name}' has a bay or conservatory on it: split another wall.` };
  }
  const at = savedAt(d);
  const taken = new Set(all.map((element) => element.name));
  let name = '';
  for (let i = 2; !name; i += 1) if (!taken.has(`${wall.name} (${i})`)) name = `${wall.name} (${i})`;
  const fields: Record<string, unknown> = { ...wall };
  delete fields.id;
  delete fields.name;
  // The new wall comes last, as adding records the undo step.
  state.updateElementsBulk({
    ...wallSplitUpdates(all, wall.name, [name]),
    ...cutInFloors(all, wall, at),
    ...recutWall(all, wall, lineUpdates(wall.coordinates[0], at, wall.height) as Partial<Element>, (held) => (along(planMiddle(held)) > d ? name : null)),
  });
  const [id] = state.addElements([{ ...fields, ...lineUpdates(at, wall.coordinates[1], wall.height), name } as unknown as ElementDraft]);
  if (!id) return { problem: floorZoneUnavailable() };
  // It follows the add, so it joins that undo step.
  state.writeAs('derived', () => relayLines(state, before, [wall], [wall, state.currentElements()[id]!]));
  return { id };
}

/** Bundles part-way through `drawHemieBundle`. */
const drawing = new Set<string>();

/** The store actions a bundle edit uses. */
export interface HemieBundleStore {
  elementsById: Record<string, Element>;
  /** The elements as they stand now: `elementsById` is a snapshot, stale once the store writes. */
  currentElements: () => Record<string, Element>;
  floors: Floor[];
  /** The floors with the floor zone the target takes (`GeometryState.floorsForZones`). */
  floorsForZones: () => Floor[];
  globalOrientationOffset: number;
  /** The Fabric tab's rows for an existing building: a blank roof insulation location takes its row's (`slopesForUse`). */
  complianceSettings: { hemieSettings?: Record<string, string> };
  /** True when the target takes an existing building's constructions (`TargetRules.constructionBands`). */
  existingBuilding: () => boolean;
  /** `ids`: the id each takes, where it is an element drawn again. */
  addElements: (elements: ElementDraft[], ids?: ReadonlyArray<string | undefined>) => string[];
  updateElementsBulk: (perIdUpdates: Record<string, Partial<Element>>) => void;
  /** False when the store refused the removal. */
  removeElement: (id: string) => boolean | void;
  /** Runs writes that follow from the edit in progress (`HistorySlice.writeAs`): they join its undo step. */
  writeAs: <T>(intent: 'derived', write: () => T) => T;
  /** Runs a draw: one that throws, or gives a `problem`, writes nothing (`HistorySlice.allOrNothing`). */
  allOrNothing: <T>(write: () => T) => T;
  /** Notes the selection, for the function it returns to select again (`HistorySlice.noteSelection`). */
  noteSelection: () => () => void;
}

/**
 * The store with its elements as they stand at each read, so a draw that follows another in one edit
 * reads what the first left: its own writes, and what the store changed with them (the walls under a
 * room in the roof take the floor zone, `applyWallStackCascade`).
 */
export function written(state: HemieBundleStore): HemieBundleStore {
  return { ...state, get elementsById() { return state.currentElements(); } };
}

/**
 * Draws a bundle on `host`: places a new one, or brings `anchor`'s members to these parameters
 * (what the user set on a member stays). Returns the anchor's id, or why it cannot be drawn.
 * `epc`: the model is an existing building on HEM:EPC (`TargetRules.constructionBands`).
 */
export function drawHemieBundle(
  state: HemieBundleStore,
  kind: HemieBundleKind,
  onWall: BuildingElementOpaque,
  parameters: HemieBundleParameters,
  anchor?: Element,
  epc = true,
  /** The part's roof faces above the eaves, from the roof owner's fit (`drawRoofPart`). */
  roofFaces?: Array<{ ring: P3[] }>,
): { anchorId: string; notes?: string[] } | { problem: string } {
  const all = Object.values(state.elementsById);
  // The wall it is on already, as the storeys stand now.
  const on = anchor && hemieBundleHost(anchor, all, state.floorsForZones());
  const host = on?.id === onWall.id ? on : onWall;
  const problem = kind === 'bay'
    ? bayParametersProblem(host, parameters as BayParameters)
    : conservatoryParametersProblem(host, parameters as ConservatoryParameters);
  if (problem) return { problem };
  const holds = anchor ? null : hostHoldsPart(host, all);
  if (holds) return { problem: holds };
  // Elsewhere a new bay with nothing below (an oriel) takes an exposed floor (`bayOverAir`).
  if (!anchor && kind === 'bay' && epc && bayNeedsBayBelow(host, parameters as BayParameters, all)) {
    return { problem: `${BAY_NEEDS_BAY_BELOW} Place that bay first.` };
  }
  const tag = anchor ? getHemieBundle(anchor) : null;
  const members = tag ? getHemieBundleMembers(all, tag.bundle_id) : [];
  // A new bundle takes its span out of the host wall; one saved before that keeps netting it.
  const pieces = tag ? hostSplitPieces(all, tag.bundle_id) : [];
  const faces = roofFaces ?? (kind === 'conservatory' ? drawnRoofFaces(all, tag, host, parameters as ConservatoryParameters, state.globalOrientationOffset) : []);
  const span = !tag || pieces.length ? bundleHostSpan(kind, host, parameters, all, faces) : null;
  const was = pieces.length ? currentSpan(pieces) : null;
  // A fitted roof is fitted again below and draws the part once more with its faces: that draw sets the strips.
  const fittedAgain = kind === 'conservatory' && !roofFaces && !!tag && partRoofMembers(all, tag.bundle_id).some((m) => roofParameters(m) && !roofParameters(m)!.drawn);
  const resplit = !!span && !(fittedAgain ? was && samePlace(was, span) : splitAs(pieces, span, host, all));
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
      // A glazing that states no base keeps its size; the redraw gives it the dwarf wall's sill.
      return getHemieBundle(m)!.sized
        ? [[getHemieBundle(m)!.role, { width: w.width, height: w.height, ...(typeof w.base_height === 'number' ? { sill: w.base_height - hostFrame(host).base } : {}) }]] : [];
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
      roofFaces: faces,
      ...(span ? {} : { drawnOver: drawnOverArea(host, parameters as ConservatoryParameters, all, faces) }),
    });
  const plan = planBundleUpdate(members, draft);
  if (covered && tag) plan.remove.push(...partRoofMembers(all, tag.bundle_id).map((m) => m.id));
  let result: { anchorId: string } | { problem: string };
  const notes: string[] = [];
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
    // A removal the store refused (the floor zone it needs cannot be read) draws no part.
    const bridges = goneWithMembers(view.elementsById, plan);
    notes.push(...bridgesGoneLines(tag?.bundle_name ?? anchor?.name ?? draft.bundleId, bridges.map((id) => view.elementsById[id]!.name)));
    if (![...bridges, ...plan.remove].every((id) => view.removeElement(id) !== false)) return { problem: floorZoneUnavailable() };
    let newPieces: ElementDraft[] = [];
    let pieceIds: Array<string | undefined> = [];
    const select = view.noteSelection();
    // The members as drawn now, on the wall as it was.
    const before = view.elementsById;
    if (resplit) {
      // Split again from the wall as the restore leaves it.
      if (pieces.length) restoreHost(view, draft.bundleId, true);
      const split = splitHost(view, view.elementsById[host.id] as BuildingElementOpaque, draft.bundleId, span!, label, pieces);
      if ('pieces' in split) ({ pieces: newPieces, ids: pieceIds } = split);
    } else if (pieces.length && !span) restoreHost(view, draft.bundleId); // Open to the home no more: the wall is whole.
    // Added last, in one call: adding records the undo step, so the part and its split are one.
    const memberDrafts = plan.add.map((member) => ({
      ...member.updates,
      name: member.name,
      type: member.type,
      zoneId: host.zoneId,
      parent_element: member.parent_element,
    }) as ElementDraft);
    const added = memberDrafts.length || newPieces.length ? view.addElements([...memberDrafts, ...newPieces], [...memberDrafts.map(() => undefined), ...pieceIds]) : [];
    select();
    // A refused add (the floor zone it needs cannot be read) draws no part.
    result = (memberDrafts.length || newPieces.length) && !added.length
      ? { problem: floorZoneUnavailable() }
      : { anchorId: anchor?.id ?? added[plan.add.findIndex((member) => member.role === 'front-wall')] };
    if (resplit && !('problem' in result)) view.writeAs('derived', () => relayLines(view, before, pieces.length ? pieces : [host], hostSplitPieces(Object.values(view.elementsById), draft.bundleId)));
  } finally {
    drawing.delete(draft.bundleId);
  }
  // A fitted roof over the part is fitted again to its walls as drawn now; the roof owner then
  // draws the walls' tops under it (with `roofFaces`, so this does not repeat). A roof saved as
  // drawn stays as it is until the user refits it.
  // These writes follow the add, which recorded the undo step: they join that step.
  // Under a roof's own draw (`roofFaces`), that draw says the notes; else they go before what the roof fitted here says.
  const shown = currentUndoToast();
  const say = () => {
    const roofSaid = currentUndoToast();
    if (notes.length && !roofFaces) showNotice([...notes, ...(roofSaid && roofSaid !== shown ? [roofSaid.message] : [])].join(' '));
  };
  if (kind === 'bay' && restored && !('problem' in result)) {
    const roof = view.writeAs('derived', () => drawRoofPart(view, restored));
    if ('problem' in roof) return roof;
    say();
    return result;
  }
  const roofAnchor = !roofFaces && !('problem' in result) ? partRoofMembers(Object.values(view.elementsById), draft.bundleId).find((m) => roofParameters(m)) : undefined;
  const roofP = roofAnchor ? roofParameters(roofAnchor)! : null;
  if (roofAnchor && roofP && !roofP.drawn) {
    const refit = view.writeAs('derived', () => drawRoofPart(view, roofP, roofAnchor));
    if ('problem' in refit) return refit;
  }
  if ('problem' in result) return result;
  say();
  return { ...result, ...(notes.length ? { notes } : {}) };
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
function storedRoofFaces(roof: Element[], host: BuildingElementOpaque, p: ConservatoryParameters, offset: number): Array<{ ring: P3[] }> {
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

/**
 * The flags the converter reads as off when blank (`El::flag`, `json_truthy_external_door`): unset (null) and false
 * mean the same for these, and a saved file holds either. Not `is_unheated_pitched_roof`, whose blank is asked.
 */
export const OFF_WHEN_BLANK: ReadonlySet<string> = new Set(['is_external_door', HEMIE_FRONT_DOOR]);

/** Two members agree when this does: a flag off when blank (`OFF_WHEN_BLANK`) reads the same unset and false. */
export const authoredKey = (element: Element): string => JSON.stringify(authoredFields(element), (key, value: unknown) => (OFF_WHEN_BLANK.has(key) && (value === null || value === false) ? undefined : value));

export interface HemieBundlePart {
  label: string;
  ids: string[];
  /** How many ways the members of the row differ in what the user set on them; 0 when they are alike. */
  mixed: number;
}

const differing = (keys: readonly string[]): number => {
  const count = new Set(keys).size;
  return count > 1 ? count : 0;
};

const ROOM_ROWS: Array<[RoofMemberGroup, string, string]> = [
  ['slope', 'Room slope', 'room slopes'],
  ['void', 'Void slope', 'void slopes'],
  ['over', 'Ceiling', 'ceiling slopes'],
  ['loft', 'Slope over the loft', 'slopes over the loft'],
  ['knee', 'Knee wall', 'knee walls'],
  ['gable', 'Gable', 'gables'],
  ['loft wall', 'Wall to the loft', 'walls to the loft'],
  // A wall that closes the roof: above a lower slope (`withSteps`), or where a lower part's roof runs on into the house roof.
  ['cheek', 'Wall', 'walls'],
];

export function hemieBundleParts(members: Element[]): HemieBundlePart[] {
  const kind = getHemieBundle(members[0])?.kind;
  // A roof's slopes, each its own part, named as its member is (without the roof's name).
  if (kind === 'roof') {
    const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
    // A room in the roof: its members in rows, as HEM:EPC names them.
    if (members.some((m) => role(m) === 'knee' || role(m) === 'gable' || role(m) === 'void' || role(m) === 'over')) {
      return ROOM_ROWS.flatMap(([r, one, many]) => {
        const row = members.filter((m) => roofMemberGroup(getHemieBundle(m)!.role) === r);
        // A gable's or knee wall's type comes from its edge (party, external), not from the user.
        const set = (m: Element) => JSON.stringify({ ...authoredFields(m), type: undefined });
        return row.length ? [{ label: row.length === 1 ? one : `${row.length} ${many}`, ids: row.map((m) => m.id), mixed: differing(row.map(set)) }] : [];
      });
    }
    const stem = getHemieBundle(members.find((m) => getHemieBundle(m)?.bundle_name) ?? members[0])?.bundle_name ?? '';
    const slopes: Element[] = [];
    const glazing: Element[] = [];
    for (const m of members) (role(m) === 'glazing' ? glazing : slopes).push(m);
    return [
      ...slopes.map((m) => ({ label: m.name.startsWith(`${stem} `) ? m.name.slice(stem.length + 1) : m.name, ids: [m.id], mixed: 0 })),
      ...(glazing.length ? [{ label: `Roof glazing (${glazing.length})`, ids: glazing.map((m) => m.id), mixed: differing(glazing.map(authoredKey)) }] : []),
    ];
  }
  return PART_ROWS.flatMap(({ label, takes }) => {
    const row = members.filter((member) => takes(getHemieBundle(member)!.role));
    if (!row.length) return [];
    const name = label !== 'windows' ? label
      : kind === 'conservatory' ? `Wall glazing (${row.length})`
        : `Windows (${row.length})`;
    return [{ label: name, ids: row.map((member) => member.id), mixed: differing(row.map(authoredKey)) }];
  });
}

/**
 * A bay or conservatory whole: its members, its roof's, and the wall it is on (each piece where it
 * split the wall). A floor or zone move takes all of it (`moveSet`); a copy needs all of it (`partCopy`).
 */
export function partWithHost(elements: Element[], partId: string): Element[] {
  const members = getHemieBundleMembers(elements, partId);
  const anchor = members.find((member) => getHemieBundle(member)!.role === 'front-wall');
  const hostId = anchor ? hemieBundleHost(anchor, elements)?.id : undefined;
  const host = elements.filter((element) => element.id === hostId);
  return [...new Set([...hostSplitPieces(elements, partId), ...host, ...members, ...partRoofMembers(elements, partId)])];
}

/** The bay or conservatory an element of it belongs to (a member, or its roof's), by bundle id; undefined for anything else. */
export function partOfMember(element: Element | null | undefined): string | undefined {
  const tag = getHemieBundle(element);
  if (!tag) return undefined;
  return tag.kind === 'roof' ? tag.part : tag.bundle_id;
}

/**
 * What a Duplicate of `ids` copies, or null when it cannot: each bay or conservatory with a member
 * and its wall (any piece) among them goes whole (`partWithHost`: its members, its roof and the
 * wall's pieces), as one click on the part and its wall selects it. A part member without its
 * wall is null: the copy would have no wall to stand on.
 */
export function partCopySelection(ids: readonly string[], elements: Element[]): string[] | null {
  const chosen = new Set(ids);
  const out = new Set(ids);
  const parts = new Set(elements.flatMap((element) => (chosen.has(element.id) ? partOfMember(element) ?? [] : [])));
  for (const part of parts) {
    const whole = partWithHost(elements, part);
    const anchor = whole.find((element) => getHemieBundle(element)?.bundle_id === part && getHemieBundle(element)!.role === 'front-wall');
    const host = anchor ? hemieBundleHost(anchor, elements) : null;
    const walls = new Set([...hostSplitPieces(elements, part).map((piece) => piece.id), ...(host ? [host.id] : [])]);
    if (![...walls].some((id) => chosen.has(id))) return null;
    for (const element of whole) out.add(element.id);
  }
  return [...out];
}

/**
 * A copy of `sources` (`duplicateElements`), moved by `dx`, `dy`: each bay and conservatory they
 * hold whole (`partCopySelection`) is a new part, with its own bundle id and name ("Bay 1" copies
 * as "Bay 2"), on the copy of its wall. Its members and its roof's are named after the new part,
 * and their tags name the copies: the part, its roof and the copied wall. A wall split for a part
 * that is not copied: with all its pieces copied (a storey copy), the copies take a bundle id no
 * part has, so they are one wall again (`followHemieBundleHosts` joins them); a piece copied
 * alone is an ordinary wall as drawn. `rename`: the new name of a member named after its part, or undefined. `extra`: the
 * copy's extra_json with its new ids, points and part name; the walls it names follow with the copies' other
 * links, as a rename's do (`applyElementRenamePlanToElementsById`).
 */
export function partCopy(sources: Element[], elements: Element[], dx: number, dy: number): {
  rename: (source: Element) => string | undefined;
  extra: (source: Element) => Element['extra_json'];
} {
  const taken = new Set(elements.flatMap((element) => getHemieBundle(element)?.bundle_id ?? getHostSplit(element)?.bundle_id ?? []));
  const ids = new Map<string, string>();
  const fresh = (id: string, prefix: string) => {
    const next = uniqueBundleId(prefix, taken);
    taken.add(next);
    ids.set(id, next);
  };
  const names = elements.map((element) => element.name);
  const stems = new Map<string, string>();
  for (const anchor of sources) {
    const tag = getHemieBundle(anchor);
    if (!tag || tag.kind === 'roof' || tag.role !== 'front-wall') continue;
    fresh(tag.bundle_id, tag.kind);
    const roof = getHemieBundle(partRoofMembers(elements, tag.bundle_id)[0]);
    if (roof) fresh(roof.bundle_id, 'roof');
    const stem = tag.bundle_name ?? anchor.name;
    const next = uniqueStem(stem.replace(/ \d+$/, ''), names);
    names.push(next);
    stems.set(stem, next);
  }
  const copied = new Set(sources.map((source) => source.id));
  for (const source of sources) {
    const split = getHostSplit(source);
    if (split && !ids.has(split.bundle_id) && hostSplitPieces(elements, split.bundle_id).every((piece) => copied.has(piece.id))) fresh(split.bundle_id, 'split');
  }
  // "Bay 1 front" is "Bay 2 front", "Bay 1 roof" is "Bay 2 roof".
  const restem = (name: string) => {
    for (const [stem, next] of stems) if (name === stem || name.startsWith(`${stem} `)) return `${next}${name.slice(stem.length)}`;
    return name;
  };
  const rename = (source: Element) => {
    const part = partOfMember(source);
    const next = part && ids.has(part) ? restem(source.name) : source.name;
    return next !== source.name ? next : undefined;
  };
  const extra = (source: Element) => {
    const id = (value: unknown) => (typeof value === 'string' ? ids.get(value) ?? value : value);
    const point = (p: { x: number; y: number }) => ({ ...p, x: p.x + dx, y: p.y + dy });
    const withPart = (p: RoofParameters): RoofParameters => (p.part ? { ...p, part: id(p.part) as string } : p);
    const out: Record<string, unknown> = { ...source.extra_json };
    const tag = getHemieBundle(source);
    const split = getHostSplit(source);
    // The points a copied part stores move with it (`moveStoredPlanPoints`); a roof part's own point moves here, as its walls are copied.
    const movedExtra = { extra_json: moveStoredPlanPoints(source.extra_json, point) } as Element;
    if (tag && ids.has(partOfMember(source)!)) {
      const p = getHemieBundle(movedExtra)!.parameters as (RoofParameters & BayParameters) | undefined;
      out.hemie_bundle = {
        ...tag,
        bundle_id: id(tag.bundle_id),
        ...(tag.part ? { part: id(tag.part) } : {}),
        ...(tag.bundle_name ? { bundle_name: restem(tag.bundle_name) } : {}),
        ...(p ? {
          parameters: tag.kind === 'roof'
            ? withPart({ ...p, ...(p.at ? { at: point(p.at) } : {}), ...(p.outline ? { outline: p.outline.map(point) } : {}) })
            : p.coveredRoof ? { ...p, coveredRoof: withPart(p.coveredRoof) } : p,
        } : {}),
      };
    }
    if (split) {
      const { held, ...copy } = getHostSplit(movedExtra)!;
      // The lines held with the wall go with its other lines.
      if (ids.has(split.bundle_id)) out[HOST_SPLIT_KEY] = { ...copy, bundle_id: ids.get(split.bundle_id), ...(held && sources.some(({ type }) => type === 'ThermalBridgeLinear') ? { held } : {}) };
      else delete out[HOST_SPLIT_KEY];
    }
    // A line's mark is that of the part that cut it.
    const marks = Object.entries({ ...out[CUT_MARK] as Record<string, number> | undefined }).flatMap(([part, mark]) => (ids.has(part) ? [[ids.get(part)!, mark]] : []));
    delete out[CUT_MARK];
    if (marks.length) out[CUT_MARK] = Object.fromEntries(marks);
    return out;
  };
  return { rename, extra };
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

/** The key of a slope's Use (Room in roof or Vaulted ceiling) where no roof part holds it: `hemie_roof_use.rs` `ROOF_USE`. */
export const ROOF_USE_KEY = 'roof_use';
const isHeatedSlope = (element: Element) => {
  const { pitch = 0, is_unheated_pitched_roof: unheated } = element as { pitch?: number; is_unheated_pitched_roof?: boolean };
  return element.type === 'BuildingElementOpaque' && element.coordinates.length >= 3 && pitch > 0 && unheated !== true;
};

/**
 * Makes a bundle's members ordinary elements: they keep their geometry and fabric, not the bundle. A heated slope of a
 * house roof keeps its Use (`ROOF_USE_KEY`). A roof's piece over
 * another roof's room or loft (`run_on` 'loft') goes: HEM never gets it, and only the bundle says so. A solar panel on it
 * takes the roof plane under it. Returns the names of the pieces that go, each panel with its new plane, and the names of
 * what else was on them, now on no roof.
 */
export function detachHemieBundle(state: Pick<HemieBundleStore, 'elementsById' | 'currentElements' | 'updateElementsBulk' | 'removeElement'>, bundleId: string): { gone: string[]; moved: Array<{ panel: string; to: string }>; left: string[] } {
  // One change to the walls and storeys (`placingRoof`): a roof with some of its tags or its pieces gone is no roof to read.
  return placingRoof((place, settle) => {
    place(bundleId);
    const all = Object.values(state.elementsById);
    // The pieces of the wall it split, then its members and its roof's, become ordinary elements as
    // they stand (in that order: a bundle gone with its wall still split would join the wall again).
    const members = [...getHemieBundleMembers(all, bundleId), ...partRoofMembers(all, bundleId)];
    // The one fact of the building that the shapes left do not tell: a vaulted ceiling or a room (`hemie_roof_use.rs`).
    const use = members.map(roofParameters).find((parameters) => parameters)?.use;
    for (const [elements, key] of [[hostSplitPieces(all, bundleId), HOST_SPLIT_KEY], [members, 'hemie_bundle']] as const) {
      state.updateElementsBulk(Object.fromEntries(elements.map((element) => {
        const extra = { ...element.extra_json };
        delete extra[key];
        if (key === 'hemie_bundle' && !getHemieBundle(element)!.part && isHeatedSlope(element) && (use === 'room' || use === 'vaulted')) extra[ROOF_USE_KEY] = use;
        return [element.id, { extra_json: extra }];
      })));
    }
    const covering = members.filter((element) => getHemieBundle(element)!.run_on === 'loft');
    const [ids, names] = [covering.map(({ id }) => id), covering.map(({ name }) => name)];
    const on = all.filter((e) => {
      const { _pvHostRoofId: plane = '', parent_element: parent, host_element: host } = e as { _pvHostRoofId?: string; parent_element?: string | null; host_element?: string | null };
      return ids.includes(plane) || names.includes(parent ?? '') || names.includes(host ?? '');
    });
    for (const id of ids) state.removeElement(id);
    const now = state.currentElements();
    const planeUnder = new Map(on.flatMap((e) => {
      const plane = e.type === 'OnSiteGeneration' ? now[findHostRoofId(e, now) ?? ''] : undefined;
      return plane ? [[e, plane.name] as const] : [];
    }));
    state.updateElementsBulk(Object.fromEntries([...planeUnder].map(([panel, name]) => [panel.id, { ...panelPlacedAgain(panel), ...(panel.parent_element ? { parent_element: name } : {}) } as Partial<Element>])));
    const kept = members.find(({ id }) => !ids.includes(id))!;
    settle(() => state.updateElementsBulk({ [kept.id]: { extra_json: { ...now[kept.id]!.extra_json } } as Partial<Element> }));
    return { gone: names, moved: [...planeUnder].map(([panel, to]) => ({ panel: panel.name, to })), left: on.filter((e) => !planeUnder.has(e)).map((e) => e.name) };
  });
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
 * its dwarf wall), a door in a bay wall, and a second window in a bay side wall (`hemie_bundles.rs`).
 * It takes a bay front's windows as one, but the editor sets a bay's windows on the bay, so a
 * second window in any bay facet is refused here. The internal wall a conservatory leaves of its host is the dwelling's, and takes either. Every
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

/** The label of a Delete fix for the openings it removes: "Delete window", "Delete windows" or "Delete door". */
export function deleteFixLabel(going: readonly Element[]): string {
  return going.length > 1 ? 'Delete windows' : going[0]!.type === 'BuildingElementTransparent' ? 'Delete window' : 'Delete door';
}

/**
 * Draws a bay or conservatory again from its saved values on its host wall, as one undo step (the part editor's Place
 * again). Returns the drawing's problem, or null.
 */
export function placePartAgain(store: GeometryStoreApi, anchor: Element, wall: BuildingElementOpaque, epc: boolean): string | null {
  const tag = getHemieBundle(anchor)!;
  let problem: string | null = null;
  changeWithUndo(store, `Placed '${tag.bundle_name ?? anchor.name}' again on '${wall.name}'.`, () => {
    const drawn = drawHemieBundle(store.getState(), tag.kind, wall, hemieBundleParameters(anchor, Object.values(store.getState().elementsById))!, anchor, epc);
    problem = 'problem' in drawn ? drawn.problem : null;
  });
  return problem;
}

/**
 * Draws a roof part with `parameters`, as the roof editor commits a change: HEM:EPC (`epc`) refuses a part roof both
 * flat and pitched before the draw (`partRoofEpcProblem`). Returns the draw, or the problem that stopped it.
 */
export function drawRoofChecked(state: HemieBundleStore, anchor: Element, parameters: RoofParameters, epc: boolean): ReturnType<typeof drawRoofPart> {
  const view = epc ? roofPartFit(Object.values(state.elementsById), parameters, state, { anchor }) : null;
  const refused = view && 'fit' in view ? partRoofEpcProblem(view.outline, parameters, view.fit) : null;
  return refused ? { problem: refused } : drawRoofPart(state, parameters, anchor);
}

/**
 * Refit, as the roof editor's button and the fix of a roof off its walls (`roofOffItsWalls`) give it: the roof fitted
 * again to its walls now, with the values typed in the editor (`edits`), as one undo step. An edge its edge types
 * name that is a party wall now keeps the shape (`edgesAfterKindChange`). Its toast offers Undo and keeps the draw's
 * own notes (a window it could not place, what new members take). Returns the draw, or the problem that stopped it.
 */
export function refitRoof(store: GeometryStoreApi, anchorId: string, epc: boolean, edits: Partial<RoofParameters> = {}): ReturnType<typeof drawRoofPart> {
  const anchor = store.getState().elementsById[anchorId]!;
  const typed = Object.fromEntries(Object.entries({ ...roofParameters(anchor), ...edits }).filter(([, value]) => value !== undefined)) as unknown as RoofParameters;
  let drawn: ReturnType<typeof drawRoofPart> = { problem: '' };
  let notes: string | undefined;
  let redrawn: string | undefined;
  const message = `Fitted '${getHemieBundle(anchor)?.bundle_name ?? anchor.name}' to its walls again.`;
  const toast = changeWithUndo(store, message, () => {
    const shown = currentUndoToast();
    drawn = store.getState().allOrNothing(() => {
      // A bay's or conservatory's roof: its part's measurements draw its walls, and a roof draw draws the part again
      // under it (`drawOneRoofPart`). The part goes first, so the roof is fitted to the walls the part keeps.
      const all = Object.values(store.getState().elementsById);
      const part = typed.part ? all.find((e) => getHemieBundle(e)?.bundle_id === typed.part && getHemieBundle(e)?.kind !== 'roof' && getHemieBundle(e)?.parameters) : undefined;
      const host = part ? hemieBundleHost(part, all) : null;
      if (part && host) {
        const tag = getHemieBundle(part)!;
        const shape = () => JSON.stringify(getHemieBundleMembers(Object.values(store.getState().elementsById), tag.bundle_id).map((m) => [m.name, m.coordinates]));
        const before = shape();
        const placed = drawHemieBundle(store.getState(), tag.kind, host, hemieBundleParameters(part, all)!, part, epc);
        if ('problem' in placed) return placed;
        if (shape() !== before) redrawn = `Vulcan drew '${tag.bundle_name ?? part.name}' again from its measurements.`;
      }
      const state = store.getState();
      const now = Object.values(state.elementsById);
      // At a point the storey above and the flat roofs leave of it (`roofPointNow`).
      const at = roofPointNow(now, typed);
      const placed = 'problem' in at ? typed : { ...typed, at };
      const view = roofPartFit(now, placed, state, { name: getHemieBundle(anchor)?.bundle_name ?? anchor.name, anchor });
      const edges = view.outline ? edgesAfterKindChange(view.outline, placed, 'fit' in view ? view.fit : null) : null;
      const { outline: _fittedTo, ...parameters } = { ...placed, ...(edges ? { edges } : {}) };
      return drawRoofChecked(state, state.elementsById[anchorId] ?? anchor, parameters as RoofParameters, epc);
    });
    // The draw's notice: the toast that offers Undo takes its place, so it carries the notice's lines.
    notes = currentUndoToast() !== shown ? currentUndoToast()?.message : undefined;
  });
  const lines = [redrawn, notes].filter(Boolean);
  if (toast !== null && lines.length) amendUndoToast(toast, { message: [message, ...lines].join(' ') });
  return drawn;
}

/** Detach: the part's members become ordinary elements at once, as one undo step whose Undo puts the part back. */
export function detachPart(store: GeometryStoreApi, anchor: Element): void {
  const tag = getHemieBundle(anchor)!;
  const name = tag.bundle_name ?? anchor.name;
  let done: ReturnType<typeof detachHemieBundle> = { gone: [], moved: [], left: [] };
  const members = getHemieBundleMembers(Object.values(store.getState().elementsById), tag.bundle_id);
  const toast = changeWithUndo(store, `Detached '${name}'.`, () => { done = detachHemieBundle(store.getState(), tag.bundle_id); });
  const { gone, moved, left } = done;
  const count = members.filter((member) => !gone.includes(member.name)).length;
  const list = (names: string[]) => names.map((each) => `'${each}'`).join(' and ');
  const message = [
    `Detached '${name}'. It is now ${count} separate elements${tag.kind === 'conservatory' ? ' and is not entered as a conservatory' : ''}.`,
    ...(gone.length ? [`Vulcan deleted ${list(gone)}: HEM takes ${tag.kind === 'roof' && !(tag.parameters as RoofParameters | undefined)?.part ? "the room's slope" : 'the loft ceiling'} below.`] : []),
    ...moved.map(({ panel, to }) => `'${panel}' is now on '${to}'.`),
    ...(left.length ? [`${list(left)} ${left.length > 1 ? 'are' : 'is'} on no roof now. Place ${left.length > 1 ? 'them' : 'it'} again.`] : []),
  ];
  if (toast !== null) amendUndoToast(toast, { message: message.join(' ') });
}

/** The elements whose errors a part's panel lists: its members and the windows and doors drawn by hand in its walls. */
export function partIssueElements(members: Element[], elements: Iterable<Element>): Element[] {
  const all = [...elements];
  const byHand = all.filter((element) => !getHemieBundle(element) && isOpening(element)
    && members.some((wall) => element.parent_element === wall.name && element.zoneId === wall.zoneId && isPartDrawnWall(wall)));
  return [...members, ...byHand];
}

/**
 * A bundle is stale when its host wall moved, was renamed or changed height, a bay above covers a bay with a roof,
 * or a conservatory's roof was deleted (its walls and the house wall over it end at its eaves again).
 */
function bundleStale(anchor: Element, all: Element[], previous: Record<string, Element>): boolean {
  const tag = getHemieBundle(anchor);
  if (tag?.role !== 'front-wall' || !tag.parameters || drawing.has(tag.bundle_id)) return false;
  const host = hemieBundleHost(anchor, all);
  if (!host) return false;
  // The wall as stored, before and now (a split host is read along its whole line, which the
  // stored piece is not): like with like.
  const now = all.find((element) => element.id === host.id) as BuildingElementOpaque;
  const [a, b] = host.coordinates;
  if (getHostSplit(now) && now.coordinates.some((p) => toSegment(p, a, b) > ON_HOST_TOL)) return false;
  const before = previous[host.id] as BuildingElementOpaque | undefined;
  // The whole wall's top: a storey that comes over the part only moves no host piece.
  const topOf = (wall: Element | null) => JSON.stringify([(wall as BuildingElementOpaque | null)?.height, wall?.extra_json?.geometry_face]);
  // A split host does not carry its part when it is dragged (`hemieBundleHostProblem` says so), and a height it takes
  // off its line does not draw the part, which would put it back on the line; its
  // whole line moves only with a floor move, which takes the part.
  const moved = !before || before.height !== now.height || before.base_height !== now.base_height
    || (!getHostSplit(now) && JSON.stringify(before.coordinates) !== JSON.stringify(now.coordinates))
    || JSON.stringify(getHostSplit(before)?.line) !== JSON.stringify(getHostSplit(now)?.line)
    || (!!getHostSplit(now) && !!previous[anchor.id] && topOf(host) !== topOf(hemieBundleHost(previous[anchor.id]!, Object.values(previous))));
  // Its parameters changed outside a draw (a mirror measures it from the wall's other end).
  const remeasured = !!previous[anchor.id] && JSON.stringify(getHemieBundle(previous[anchor.id])?.parameters) !== JSON.stringify(tag.parameters);
  if (now.name !== tag.host_wall || moved || remeasured) return true;
  if (tag.kind === 'conservatory') return !partRoofMembers(all, tag.bundle_id).length && partRoofMembers(Object.values(previous), tag.bundle_id).length > 0;
  const p = hemieBundleParameters(anchor, all) as BayParameters;
  // A bay a new bay above covers loses its roof; one no longer covered gets back the roof it had.
  const covered = bayCoveredAbove(host, p, all);
  return (covered && partRoofMembers(all, tag.bundle_id).length > 0) || (!covered && !!p.coveredRoof) || !bayFloorMatches(host, p, getHemieBundleMembers(all, tag.bundle_id), all);
}

/**
 * A draw an open makes: an error in it is a problem the open lists with what it could not draw,
 * which stays as saved. One thing that cannot be drawn never stops a model from opening.
 */
export function drawOnOpen<T>(draw: () => T): T | { problem: string } {
  try {
    return draw();
  } catch (error) {
    console.error('[Open] A draw failed:', error);
    return { problem: shownErrorText(error, 'An error in Vulcan stopped the draw. Select the part, then change one of its measurements to draw it again.') };
  }
}

/**
 * Opening a model: each bay whose floor does not match what is under it is drawn again (an upper
 * bay over outside air saved before it took an exposed floor). `lines`: one open-notice line per
 * bay. `problems`: why a bay could not be drawn again, one line each; `keep` (as
 * `roofPartsFromParametersOnOpen` takes it) puts the model back, so it stays as saved.
 */
export function redrawBayFloorsOnOpen(getState: () => HemieBundleStore, keep: () => () => void): { lines: string[]; problems: string[] } {
  const problems: string[] = [];
  const anchors = Object.values(getState().elementsById).filter((element) => {
    const tag = getHemieBundle(element);
    return tag?.kind === 'bay' && tag.role === 'front-wall' && !!tag.parameters;
  });
  const lines = anchors.flatMap((anchor) => {
    const all = Object.values(getState().elementsById);
    const tag = getHemieBundle(anchor)!;
    const host = hemieBundleHost(anchor, all);
    const p = hemieBundleParameters(anchor, all) as BayParameters;
    const floorOf = () => getHemieBundleMembers(Object.values(getState().elementsById), tag.bundle_id)
      .find((member) => getHemieBundle(member)!.role === 'floor');
    if (!host || bayFloorMatches(host, p, getHemieBundleMembers(all, tag.bundle_id), all)) return [];
    const before = floorOf();
    const back = keep();
    const drawn = drawOnOpen(() => drawHemieBundle(getState(), 'bay', host, p, anchor));
    if ('problem' in drawn) {
      back();
      problems.push(`Vulcan could not draw ${tag.bundle_name ?? anchor.name} floor again. ${drawn.problem} It stays as saved.`);
      return [];
    }
    const after = floorOf();
    const words = (floor: Element | undefined) => (floor ? `${floor.type === 'BuildingElementGround' ? 'ground' : 'exposed'} floor ${(floor as { area?: number }).area} m²` : 'none');
    return [openNoticeLine({ what: `${tag.bundle_name ?? anchor.name} floor`, before: words(before), after: words(after), why: "the floor did not match the bay's drawing" })];
  });
  return { lines, problems };
}

/**
 * Opening a model, after `splitWallTopsOnOpen`, or once the open draws a room in the roof over the wall
 * (`roofPartsFromParametersOnOpen`): adds the outside wall over a part (`bundles`) that its wall, at its right top, needs
 * and the file has not (an earlier editor gave it no floor zone, so it ended at the part's roof). `bundles` are the parts
 * whose wall that open made higher: over any other part, the assessor deleted the wall. The part is not drawn
 * again: every element in the file stays as it is. `inside`: with a conservatory's internal wall too, where it has none and
 * the user deleted none (an estimate). `lines`: one for each wall added.
 */
export function wallsOverPartsOnOpen(state: HemieBundleStore, bundles: readonly string[], why: string, inside = false): string[] {
  const view = written(state);
  return bundles.flatMap((id) => {
    const all = Object.values(view.elementsById);
    const members = getHemieBundleMembers(all, id);
    const anchor = members.find((member) => getHemieBundle(member)!.role === 'front-wall' && getHemieBundle(member)!.parameters);
    const host = anchor && hemieBundleHost(anchor, all, view.floorsForZones());
    const was = currentSpan(hostSplitPieces(all, id));
    if (!anchor || !host || !was) return [];
    const { kind, bundle_name: bundleName } = getHemieBundle(anchor)!;
    const p = hemieBundleParameters(anchor, all)!;
    const faces = kind === 'conservatory' ? storedRoofFaces(partRoofMembers(all, id), host, p as ConservatoryParameters, view.globalOrientationOffset) : [];
    const span = bundleHostSpan(kind as HemieBundleKind, host, p, all, faces);
    const strips = was.strips.reduce((left, wall) => left.flatMap((strip) => stripBeside(strip, wall)), span?.strips ?? []);
    if (!span || stripsArea(strips) < 0.05) return [];
    const names = all.map((element) => element.name);
    const taken = new Set(names);
    const drafts = stripDrafts(host, id, { ...span, strips }).map((strip) => ({ ...strip, name: freeName(`${host.name} over the ${kind}`, taken) }) as ElementDraft);
    if (inside && kind === 'conservatory' && !members.some((member) => getHemieBundle(member)!.role === 'partition')) {
      const wall = buildConservatoryBundleDraft({ host, parameters: p as ConservatoryParameters, split: true, existingNames: names, globalOrientationOffset: view.globalOrientationOffset, bundleId: id, bundleName, names: bundleMemberNames(members), roofFaces: faces })
        .members.find((member) => member.role === 'partition');
      if (wall) drafts.push({ ...wall.updates, name: wall.name, type: wall.type, zoneId: host.zoneId, parent_element: null } as ElementDraft);
    }
    if (!view.addElements(drafts).length) return [];
    return drafts.map((wall) => openNoticeAdded({ what: wall.name!, value: `${roundToTwoDecimals((wall as { area: number }).area)} m²`, why }));
  });
}

/** The most open area a window holds: its width (to 0.01 m) × its free area height within its height, rounded down to 0.001 m². */
function windowOpenCap(width: number, height: number, free: number): number {
  return Math.floor(roundToTwoDecimals(width) * Math.min(free, height) * 1000 + 1e-6) / 1000;
}

/**
 * Opening a model: windows that earlier builds saved wrongly are put right, one open-notice line
 * each. A value the user typed stays.
 * - A window whose open area is the one an earlier build derived from its size, or the old Standard
 *   Window preset's 3 m², and more than the window as saved (width × height), which HEM refuses: it is trimmed to the
 *   most the window holds (`windowOpenCap`), so the run still goes, as for any saved old-rule value (owner, 4 Dec).
 *   It is not a new value: it stays the old rule's, so the open notice asks for How it opens (`openAreasToCheck`),
 *   and choosing it takes the Approved Document O value. With no How it opens there is no table value to cap at.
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
        const fixed = windowOpenCap(width, height, part || !given(free) ? height : free);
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
  // The model before a roof that is part drawn: its writes count as one change.
  let beforeRoof: S | undefined;
  store.subscribe((state, last) => {
    if (state.history !== last.history) told.clear();
    if (syncing || state.writeIntent() !== 'user' || state.elementsById === last.elementsById) return;
    if (roofPartDrawn()) {
      beforeRoof ??= last;
      return;
    }
    const previous = beforeRoof ?? last;
    beforeRoof = undefined;
    const all = Object.values(state.elementsById);
    const stale = all.flatMap((element) => (bundleStale(element, all, previous.elementsById) ? [element.id] : []));
    // A conservatory floor whose corners were dragged: the footprint follows it. One that moved with
    // its host wall (the whole part moved, turned or mirrored) keeps the footprint its part stores.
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
      if (anchorId && !stale.includes(anchorId)) reshaped.set(anchorId, floor);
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
    // A thermal bridge line drawn on a wall with a bay or conservatory: it is cut as one drawn before the part.
    const cut = all.some((element) => element.type === 'ThermalBridgeLinear' && !previous.elementsById[element.id])
      ? all.flatMap((element) => (getHostSplit(element)?.host && live.has(getHostSplit(element)!.bundle_id) && !drawing.has(getHostSplit(element)!.bundle_id) ? [getHostSplit(element)!.bundle_id] : [])) : [];
    if (!stale.length && !orphaned.length && !sized.length && !typed.size && !refused.length && !cut.length) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => {
        if (refused.length) {
          store.getState().updateElementsBulk(Object.fromEntries(refused.map(({ window }) => [window.id, window])));
          showNotice(refused[0].problem, { error: true });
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
        for (const bundleId of cut) {
          const now = store.getState();
          const pieces = hostSplitPieces(Object.values(now.elementsById), bundleId);
          relayLines(now, now.elementsById, pieces, pieces, 'drawn');
        }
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
            if (!told.has(id)) showNotice(drawn.problem, { error: true });
            told.add(id);
          } else if (drawn) told.delete(id);
        }
      });
    } finally {
      syncing = false;
    }
  });
}
