// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof part: the roof fitted over one storey outline (`fitRoof`), drawn as ordinary sloped
// planes tagged `hemie_bundle` kind 'roof'. The edges come from the walls: a party wall is a
// gable and an edge under a wall of the storey above abuts it; every other edge is eaves until
// the user changes it. The anchor (the first slope) holds the parameters; every member carries
// the shape and the pitch choice, which the converter passes to HEM:EPC.

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import { isColdRoofPlane, isRoofLikeOpaqueElement, isRoofPlane, outsidePlanes, roofPieceHeated } from './roofElement';
import { listed, openNoticeLeftOut, openNoticeLine, openNoticeToCheck } from './openNoticeLine';
import { roofRoleFloor, roofRoleWall, roofRoleWithoutFloor } from './elementNameRemap';
import { formatOrientationLabel } from '../stores/namingStore';
import type { MultiPolygon, Polygon } from 'polygon-clipping';
import type { BuildingElementOpaque, Element, ElementDraft } from '../geometry/types';
import { CURRENT_VULCAN_WRITER } from '../geometry/io/openFixes';
import { ANGLE_LIMITS, FLOOR_REACH_M, limitCos, nearerLine, pitchFacing, PLAN_MM, roundToTwoDecimals, turnedWithin, wayGap, withinLimit } from '../geometry/constants';
import { elementFabricU } from './assemblyFabric';
import { isPlainMessageError, plainMessageError, shownErrorText } from './jsonTypes';
import { areaOf, clean, clean2, cleanRings, clip, clipOr, coverFaults, facePlane, fitOrRefuse, robustClipping, SAME_LENGTH_M, SHARED_CORNER_FIX, fitRoof, fromMulti, roofFaults, roofHeightAt, roofPlaneOf, roofProfileAlong, roofSteps, roofWindowInPlane, toSegment, type FitRefusal, type FitRoofInput, type P3, type RoofPlane, type RoofEdgeType, type RoofFault, type RoofFit, type RoofFitFace } from './fitRoof';
import { roofsDiffer } from './roofValid';
import { COVER_M } from './roofLines';
import { isInferenceWallElement } from './spaceInference/types';
import { normalizeStoreyIndex } from './elementCanvasFloor';
import { fhsFloorCodeForCanvasFloor } from './storeySemantics';
import { orientation360SlopedFromFirstEdge, shortestSignedCompassDeltaDeg } from './openingSegmentOutward';
import { deriveSlopedElementDimensions } from './slopedElementDimensions';
import { isOrientationPitchAxis, SLOPE_PITCH_AXIS_EXTRA_JSON_KEY, slopedPolygonPlaneBasis } from './slopePitchAxis';
import { elevationAtSlopedVertexM } from './geometry3dSloped';
import { isPointInPolygon2D } from './pointInPolygon';
import { pointInsidePolygon, polygonAreaCentroid, roofPartSpaces } from './roofPartSpace';
import { onlyAddsCorners, unionPolygons } from './polygonSync';
import { dormerNotPlacedLine, dormerOnHost, getDormerBundleMetadata, isDormerAnchorElement } from './dormerGeometry';
import { extractInteriorFaces } from './spaceInference/polygonizeInteriorFaces';
import { courtyardRings, isInternalFloorElement, isVerticalLineWall, isWalkableFloorHorizontalPolygon, calculateDerivedWindowMidHeight, FLOOR_OVERLAP_M2, floorBesideRoom, floorsUnderOutline, mostCommonByLength, roomFloorSplitProblem, storeyFloorZone, wallOutlineRings, wallUnderFloorAbove, type FloorUnderOutline, type ZoneCuts } from './zoneDerivation';
import { windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningSource } from './windowOpenings';
import {
  partRoofMembers,
  authoredFields,
  authoredKey,
  bayCoveredAbove,
  bayParametersProblem,
  BAY_DEFAULT_PITCH,
  CONSERVATORY_DEFAULT_PITCH,
  conservatoryParametersProblem,
  drawHemieBundle,
  formatRoofRole,
  ROLE_FLOOR,
  drawOnOpen,
  getHostSplit,
  wallsOverPartsOnOpen,
  getHemieBundle,
  getHemieBundleMembers,
  hemieBundleHost,
  hemieBundleHostProblem,
  hemieBundleParameters,
  isRectangularFootprint,
  conservatoryFootprint,
  parseRoofRole,
  roofMemberGroup,
  type RoofMemberGroup,
  liesOver,
  goneWithMembers,
  planBundleUpdate,
  withRolesInPlace,
  drawnTypeOutOfDate,
  typeIsTheUsers,
  keptName,
  uniqueBundleId,
  type BayParameters,
  type BundleUpdatePlan,
  type ConservatoryParameters,
  type HemieBundleDraft,
  type HemieBundleKind,
  type HemieBundleMemberDraft,
  type HemieBundleStore,
  type RoofRoleKind,
  wallsOverConservatories,
  written,
} from './hemieBundles';
import { bridgesGoneLines } from './hostedDescendantCascade';
import { changeWithUndo, currentUndoToast, showNotice } from './undoToast';
import { fieldLabel } from './fieldPresentation';
import { hemieValueLabel } from './hemieFabric';
import { applyWallStackCascade, placingRoof } from '../stores/geometryStore/wallStackCascade';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { interpolateProfileHeight, isFloorZoneFace, lineFaceEnvelope, lineFaceTopRange, openingInWallFace, profiledFaceMeanHeight, profileInOrder } from './profileLineFace';
import { choicePreviewOf, type ChoiceDraw } from './choicePreview';
import { joinPieces, touchingPieces } from './joinPieces';
import { deriveRoofCutout, distToRing, distToSegment, effectiveFloorsOf, elementsOf, floorsOver, isLowRoof, partRoofValleyHouses } from './roofCutouts';
import { findHostRoofId, isOpeningWithinWallLine, isPanelFullyOnRoof, panelPlacedAgain } from './pvHostDerivation';
import { isOverrideActive, ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR, SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { asRoofWall, constructionOf, ownsConstruction, OVER_WALL_CONSTRUCTION_KEY, roofWallHolds, sameConstruction, storeyWallFinder, WALL_OWN } from './roofWallConstruction';
import { converterFloorZone, floorZoneUnavailable } from './converterFloorZone';
import { hasRoomsInRoofRule, roomsInRoof } from './roomsInRoof';
import { roomInRoofErrors } from './roomInRoofErrors';
import { overLoftMembers, slopesForUse } from './slopeInsulation';
import { resolveIssueTarget } from './issueTarget';

/** The pitch a pitched bay roof was drawn at, with no pitch entered, before 28 Nov 2026 (its saved planes keep it on opening). */
const LEGACY_BAY_ROOF_PITCH = 35;

type P = { x: number; y: number };
export type RoofPitchCategory = 'Steep' | 'Average' | 'Moderate';
export type RoofShape = 'hipped' | 'gable' | 'half-hip' | 'mono' | 'flat' | 'mansard' | 'gambrel' | 'custom';
type RoofUse = 'loft' | 'room' | 'vaulted';

/** HEM:EPC's indicative angle for each pitch category. */
export const PITCH_CATEGORY_DEGREES: Record<RoofPitchCategory, number> = { Steep: 55, Average: 45, Moderate: 35 };

export interface RoofParameters {
  /** The storey whose outline the roof covers (a part's storey, for a part's roof). */
  level: number;
  /** A point inside the outline: which outline, on a storey with several. */
  at: P;
  /** The bay or conservatory whose footprint the roof covers, by bundle id; absent, a storey outline. */
  part?: string;
  /** Edge types the user set, by wall name; the rest are derived. */
  edges?: Record<string, RoofEdgeType>;
  /** A category, or degrees typed; never both. Absent: Average (default). */
  pitchChoice?: RoofPitchCategory | number;
  /** Degrees typed for one slope, by wall name: that slope's pitch in place of the roof's. */
  edgePitch?: Record<string, number>;
  flat?: boolean;
  use?: RoofUse;
  /** A room in the roof: the walls at the foot of the slopes. Common: the storey's walls run on up (absent: common). */
  roomWalls?: 'common' | 'set-in';
  /** HEM:EPC's room-in-roof measurements (m): the width between set-in walls, the max ceiling
   * height, the flat ceiling width (blank: none) and the knee wall height (blank: 0). */
  roomWidth?: number;
  /** The room's length along the ridge (m), with loft beyond it; blank: the roof's full length. */
  roomLength?: number;
  /** A room shorter than the roof: the gable at an end of the ridge it stands against, by wall name; absent: the middle. */
  roomPosition?: string;
  /**
   * A roof with more than one wing (an L or T): the wing the room is under (`roofWings`), by the
   * wall at its closed end (`wingWall`), so it stays with the wing when the plan is copied,
   * mirrored or turned, or a wall is renamed; absent: the whole roof.
   */
  roomWing?: string;
  /** With `roomWing`: only the stretch of that wing up to the parts that join its sides (`roofArms`), by the wall that closes it. */
  roomArm?: true;
  /**
   * A roof an outside tool saved as its parameters (the address estimate): a point in plan under the
   * room, in place of `roomWing`. Which wings the roof has is the fit's to say, so the draw puts the
   * room over the wing at the point, or where no one wing is there picks one and the open says which
   * (`roomOverFromPoint`), and names it; no drawn roof holds it.
   */
  roomAt?: P;
  /**
   * With it, the floor area the EPC gives for the room (m²), in place of `roomLength`. The fit owns
   * the length: it takes it from the area and the width, at most its wing (`fitRoomToFloor`). An open
   * says when the room it draws has another floor area, and no drawn roof holds it.
   */
  roomFloor?: number;
  maxCeilingHeight?: number;
  ceilingWidth?: number;
  kneeWallHeight?: number;
  halfHipHeight?: number;
  /** A mansard or gambrel: the break above the eaves and the upper pitch. */
  breakHeight?: number;
  upperPitch?: number;
  /** Mansard picked: the break and upper pitch are asked for. */
  mansard?: boolean;
  junction?: number;
  /** The outline and eaves the roof was fitted to: a change shows "Refit the roof: it no longer fits". */
  outline?: P[];
  eaves?: number;
  /** Planes saved as drawn (a lean-to over a footprint other than a rectangle): kept until the user refits. */
  drawn?: true;
  /**
   * What an outside tool (the address estimate) states for the members of each kind, as their
   * extra_json fields: a room slope's insulation, the loft's beside the room. The draw gives each
   * to the members of its kind (`memberKindFabric`) and saves none: the members hold them from
   * then on, as they hold what the user sets on them. `byFloor`: what it states for the members
   * over one floor, by the floor's name, over the kind's: an extension's own loft under the house
   * roof. A member over a floor under the room takes the room's, as HEM:EPC takes one unheated
   * roof per room (`floorBesideRoom`). `byWall`: what it states for a wall over a storey wall, by that
   * wall's name, in place of what the storey wall states (a gable over a stretch built otherwise than the rest): the
   * construction is the wall's own from then on (`ownsConstruction`).
   */
  memberFabric?: KindFabric & { byFloor?: Record<string, KindFabric>; byWall?: Record<string, Record<string, unknown>> };
}

/** Fabric (as `authoredFields`) by roof member kind. */
type KindFabric = Partial<Record<RoofRoleKind, Record<string, unknown>>>;

/**
 * The members whose fabric is alike: a group (`roofMemberGroup`), its party walls apart. A party wall's values are read
 * another way (`typeChangeDroppedKeys`), so no other wall gives it any, nor takes any from it.
 */
type MemberKind = RoofMemberGroup | `party ${RoofMemberGroup}`;
const memberKindOf = (role: string, type: string): MemberKind | undefined => {
  const group = roofMemberGroup(role);
  return group && type === 'BuildingElementPartyWall' ? `party ${group}` : group;
};
const groupOfKind = (kind: MemberKind) => kind.replace(/^party /, '') as RoofMemberGroup;

/** The fabric of each kind of member, as `authoredFields` (`memberKindFabric`). */
type GroupFabric = Partial<Record<MemberKind, Record<string, unknown>>>;

/** What the user set on a roof's edges, and what says which wings the fit cuts (`inOwnWings`). */
type EdgeSettings = Partial<RoofParameters>;

interface OutlineEdge {
  a: P;
  b: P;
  /** The wall under the edge, by name ('' when none matches): of the walls along it, the longest. */
  wall: string;
  /** The other walls along it (a wall split where a lower part meets it, a short jog the outline drops). Room over and Room position take any of them for the edge (`outlineWallName`). */
  inLine?: string[];
  /** The edge of each wall along it, where more than one is `SHORT_EDGE_M` or more: each takes its own type (`splitInLine`). */
  pieces?: OutlineEdge[];
  /** The longest wall in line with it: its type and pitch are this edge's until the user picks its own (`roofEdgeTypes`). */
  follows?: string;
  /** Fixed by the drawing: a party wall (gable), or a wall of the storey above or of a taller part beside it (abuts). */
  fixed: 'party' | 'abuts' | null;
  /** The rest of an abutting wall's line, past the end of the taller part, for a slope up from it falls to the house wall; or the rest of a party wall's line, for the gable runs on: a gable until the user picks another type (`roofEdgeTypes`). */
  pastHouse?: boolean;
  /** Along a flat roof, with no wall under it: `wall` is the flat roof's name (`storeyOutline`). */
  over?: boolean;
}

export interface StoreyOutline {
  edges: OutlineEdge[];
  /** The edges with each line of walls whole, where `splitInLine` split one: a shape sets a type for the whole line (`shapeEdges`), and an edit moved no corner when they are where they were (`refitRoofsOnEdgeKinds`). */
  whole?: OutlineEdge[];
  eaves: number;
  /** The name of the roof over it, for a refusal to name (`intoHouseRoof`). */
  roofName?: string;
  /** The kind of part whose footprint it is, from the part's tag; absent, a storey's outline. */
  part?: HemieBundleKind;
  /**
   * A bay's outline: the slopes of the house roof over the storey the bay extends, each its plan,
   * its plane (`base` above the bay's eaves along its foot through `foot`, rising toward `up`) and
   * whether it is a cold loft's. A bay roof that rises over the house wall's head runs on into them.
   * Fitted house roof parts and hand-drawn roof planes alike.
   */
  houseRoof?: HouseSlope[];
  /** A bay's outline: the flat roofs over the storey it extends, each its plan and its deck above the bay's eaves. */
  houseFlat?: Array<{ ring: P[]; base: number }>;
  /** A part of the storey lower than the part beside it (`wallTopRegions`): its roof runs on into that part's roof, as a bay's does. */
  lower?: true;
  /**
   * Edges with no wall where the storey opens into a taller part (an extension open to the house):
   * the taller part's wall heads stand `rise` (m) over these eaves there, so the roof closes that
   * strip with an end wall (`fitRoofPart`).
   */
  openBeside?: Array<{ a: P; b: P; rise: number }>;
  /**
   * The storey's floor and walls (its own and the storey above's), where the outline merged a short wall or dropped a
   * corner: what `roofUncoveredWarning` reads the floor left under no roof from.
   */
  floor?: { ring: P[]; walls: Element[] };
}

/**
 * A strip of a storey's floor the roof outline leaves under no roof: its area (m²), the walls it lies along, and the wall
 * whose line the roof's edge is on ('' for none, or where no wall along it is 0.3 m or longer: no wall to move in line).
 */
interface UncoveredStrip { area: number; walls: string[]; line: string; steps: string[] }

interface HouseSlope { ring: P[]; foot: P; up: P; base: number; pitch: number; cold: boolean }

/**
 * A face of a part's roof, as `intoHouseRoof` leaves it. `runOn` 'roof': the slope runs on past the
 * wall line over a warm house slope, which it covers there; `valleys`: the ring's edges (edge i runs
 * from point i to point i + 1) that are valleys on the house roof. `runOn` 'loft': the piece behind
 * the wall line over a cold loft, or another part's roof over a room's own slope (`roofPieces`): loft, not sent to HEM.
 */
type PartRoofFace = RoofFitFace & { runOn?: 'roof' | 'loft'; valleys?: number[] };

/**
 * A wall that closes a bay roof where it rises over the house wall's head (`intoHouseRoof`): from
 * the house roof (`bottom`) up to the bay roof (`top`), heights above the bay's eaves, t from a to b.
 * 'loft': at the wall line, to a cold loft behind; 'end': at the wall line, over a flat house roof;
 * 'side': square to the wall from a gable end, over the warm house slope the run-on covers.
 * 'step': under a heated roof, where a slope's high side stands above a lower slope of the same roof
 * (`roofSteps`): from the lower slope up to the higher one, as a gable closes a heated roof's end.
 */
interface PartRoofClosure {
  kind: 'loft' | 'end' | 'side' | 'step';
  /** The wall it stands on or continues: the house wall, or the bay's side wall; a 'step', the storey wall in line with it at an end ('' with none: it is named by the way it faces). */
  wall: string;
  /** A 'step': the wall the higher slope rises from (its role names it, so the wall keeps what is set on it through a redraw). */
  from?: string;
  a: P;
  b: P;
  top: Array<{ t: number; h: number }>;
  bottom: Array<{ t: number; h: number }>;
}
export type PartRoofFit = RoofFit & {
  closures?: PartRoofClosure[];
  /** The roof as `fitRoof` fitted it, and what to: what `roofFaults` reads, as a bay's roof is cut to the house roof after. */
  fitted?: { input: FitRoofInput; fit: RoofFit };
  /** The pitch (degrees) a lower part's roof with no pitch chosen takes, where the usual default is too steep (`fitRoofPart`). */
  defaultPitch?: number;
};
/**
 * Why a roof cannot be fitted. `higher`: it would pass over the roof behind it, so a lower pitch can fit. `said`: the fit's
 * refusal (`named`) without its fix, and `bare` the walls (outline edges) that could be eaves to fix it, nearest first:
 * `roofPartFit` names the first that draws a roof the check passes (`soundFix`).
 */
type FitProblem = { problem: string; higher?: true; said?: string; bare?: number[] };
/** A profile's mean height across t 0 to 1. */
const profileMean = (pr: Array<{ t: number; h: number }>) => pr.reduce((s, q, i) => (i ? s + ((q.t - pr[i - 1].t) * (q.h + pr[i - 1].h)) / 2 : s), 0);

/**
 * A wall shorter than this (m) the outline draws across, where the corner it takes stays this near the wall's ends; also
 * how far the outline stays off the walls there, which the converter reads (`geometry_tolerances.json`).
 */
const { roof_short_wall_m: SHORT_EDGE_M } = geometryTolerances;
/** How far (m) a roof may reach past its walls: the check's own bound (`roofExtendsPastWalls`), `geometry_tolerances.json`. */
const { host_wall_tol_m: PAST_WALLS_M } = geometryTolerances;
/** How far (m) a wall's ends may sit off another wall's line and still be in line with it: `geometry_tolerances.json`, which the address estimate reads too. */
const { roof_line_tol_m: LINE_TOL_M } = geometryTolerances;
/** How far (m) a wall must run along an outline edge to be on it (`wallsAlong`); the address estimate joins walls in line to one edge across a gap no wider: `geometry_tolerances.json`. */
const { roof_edge_join_m: EDGE_JOIN_M } = geometryTolerances;
const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const dist = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
const level = (e: Element) => normalizeStoreyIndex(e.coordinates?.[0]?.z);
// A part's walls (a conservatory, bay, dormer, or a room in the roof) are not storey walls: a house
// roof is fitted over the storey's own walls. A door is not a wall (`isVerticalLineWall`).
/** The walls of the heated envelope: external, party and to unheated space (no internal wall). */
const ENVELOPE_WALL_TYPES = new Set<Element['type']>(['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple']);
const isWall = (e: Element) => isInferenceWallElement(e) && isVerticalLineWall(e)
  && !getHemieBundle(e) && !e.extra_json?.dormer_bundle;

/** The outline rings of a storey: its walls' rooms, joined. A wall split for a part counts as its whole line. */
function storeyRings(elements: Element[], z: number, cuts?: ZoneCuts): P[][] {
  const walls = elements.filter((e) => isWall(e) && level(e) === z && normalizeStoreyIndex(e.coordinates[1].z) === z);
  return wallOutlineRings(walls, z, cuts).map((ring) => ring.map(([x, y]) => ({ x, y })));
}

/** The point on the line through p and q nearest r. */
const onLine = (p: P, q: P, r: P) => {
  const k = ((r.x - p.x) * (q.x - p.x) + (r.y - p.y) * (q.y - p.y)) / dist(p, q) ** 2;
  return { x: p.x + k * (q.x - p.x), y: p.y + k * (q.y - p.y) };
};

/** How far (m) a corner may be off the line of its neighbours and still be on it: the outline drops it (`simplify`). */
const STRAIGHT_M = 0.02;

/**
 * Short jogs merged into the edge beside them; points within `STRAIGHT_M` of a straight line dropped. A jog
 * between parallel edges goes onto the longer edge's line, so the shorter wall moves the least. Of two
 * as long (`SAME_LENGTH_M`): onto the roof's own (inner) line where either is a wall of the house above
 * or a party wall (`fixed`), so the roof stays off it; else onto the outer line. Either way not onto a
 * line that takes the roof more than `PAST_WALLS_M` past the walls (`roofExtendsPastWalls`): onto the
 * other line then, so the roof stops short of the outer wall by the jog; with neither, the jog stays as
 * drawn. `anyJog`: the rule before writer 31, the first line wherever it lands, and a wall 0.3 m long
 * merged where floating point puts its corners just under 0.3 m apart (`jogPastWallsRoofsOnOpen`). An edge
 * is short by its walls' corners (`wall`), not where a jog moved a corner to: a step of
 * 0.3 m or more beside a merged jog stays, and each jog of a stair merges. With no `fixed`, the rule
 * before writer 10: onto the line of the edge before the jog (`straightenedJogRoofsOnOpen`). A short wall between edges
 * that meet goes into their corner only where that corner is within `SHORT_EDGE_M` of both its ends and inside the walls
 * or within `PAST_WALLS_M` of them, so the roof never reaches past the walls by more than the check on it allows
 * (`roofExtendsPastWalls`); else it stays as drawn. `anyCorner`: the rule before writer 27, their corner wherever it
 * lands (`shortWallCornerRoofsOnOpen`).
 */
function simplify(ring: P[], fixed?: (a: P, b: P) => boolean, anyCorner = false, anyJog = false, walls: P[][] = [ring]): P[] {
  let pts: Array<P & { wall?: P; kept?: true }> = [...ring];
  // A point inside the ring or within PAST_WALLS_M of it; inside the storey's walls (`walls`, the ring before the storey
  // above is cut out of it) or within PAST_WALLS_M of them, as the check reads them; and points 1 cm apart from p to q.
  const onWalls = (p: P) => isPointInPolygon2D(p, ring) || distToRing(p, ring) <= PAST_WALLS_M;
  const inWalls = (p: P) => walls.some((r) => isPointInPolygon2D(p, r) || distToRing(p, r) <= PAST_WALLS_M);
  // ponytail: points 1 cm apart along each stretch (each under SHORT_EDGE_M); a gap narrower than that between two
  // points could pass, and is inside PAST_WALLS_M of a wall anyway.
  const along = (p: P, q: P) => {
    const steps = Math.max(1, Math.ceil(dist(p, q) / 0.01));
    return Array.from({ length: steps + 1 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / steps, y: p.y + ((q.y - p.y) * k) / steps }));
  };
  // 0.3 m as floating point gives it from corners such as 6.6 and 6.3: a wall that long is not short.
  const short = SHORT_EDGE_M - (anyJog ? 0 : 1e-9);
  for (let guard = 0; guard < 200 && pts.length > 3; guard += 1) {
    const n = pts.length;
    const at = (k: number) => pts[((k % n) + n) % n]!;
    const wallAt = (k: number) => (fixed && at(k).wall) || at(k);
    let straight = -1;
    let i = -1;
    for (let k = 0; k < n; k += 1) {
      if (straight < 0 && Math.abs(cross(at(k - 1), at(k), at(k + 1))) / dist(at(k - 1), at(k + 1)) < STRAIGHT_M) straight = k;
      if (i < 0 && !at(k).kept && dist(wallAt(k), wallAt(k + 1)) < short) i = k;
    }
    if (straight >= 0) {
      pts = pts.filter((_, k) => k !== straight);
      continue;
    }
    if (i < 0) break;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    const keep = (j: number) => j !== i && j !== (i + 1) % n;
    if (Math.abs(den) > 0.1 * dist(a, b) * dist(c, d)) {
      // The edges either side meet: their corner replaces the short edge.
      const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
      const corner = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      // The corner and the new stretches of edge to it (b→corner, corner→c) stay inside the walls or within PAST_WALLS_M
      // of them: a corner on the walls whose new edge crosses a notch in them is off the walls.
      const offWalls = Math.max(dist(corner, b), dist(corner, c)) > SHORT_EDGE_M
        || ![...along(b, corner), ...along(corner, c)].every(onWalls);
      if (!anyCorner && offWalls) {
        pts = pts.map((p, j) => (j === i ? { ...p, kept: true } : p));
        continue;
      }
      pts = pts.flatMap((p, j) => (j === i ? [corner] : keep(j) ? [p] : []));
    } else if (!fixed) {
      // The rule before writer 10: the next corner moves onto the line before it.
      const u = { x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) };
      const k = (d.x - a.x) * u.x + (d.y - a.y) * u.y;
      const moved = { x: a.x + k * u.x, y: a.y + k * u.y };
      pts = pts.flatMap((p, j) => (!keep(j) ? [] : j === (i + 2) % n ? [moved] : [p]));
    } else {
      // A jog between parallel edges: the far corner of one edge moves onto the other's line. `on`: the new edges from the
      // corner before it to the corner after it (a→d' or z→a'→d) keep to the walls.
      const moved = (from: number, to: P, before: P, after: P) => ({
        pts: pts.flatMap((p, j) => (!keep(j) ? [] : j === from ? [{ ...to, wall: p.wall ?? { x: p.x, y: p.y } }] : [p])),
        on: [...along(before, to), ...along(to, after)].every(inWalls),
      });
      const [ontoBefore, ontoAfter] = [moved((i + 2) % n, onLine(a, b, d), a, at(i + 3)), moved((i - 1 + n) % n, onLine(c, d, a), at(i - 2), d)];
      const longer = dist(a, b) - dist(c, d);
      const inner = fixed(a, b) || fixed(c, d);
      const [first, other] = (Math.abs(longer) <= SAME_LENGTH_M ? planAreaOf(ontoBefore.pts) >= planAreaOf(ontoAfter.pts) !== inner : longer > 0) ? [ontoBefore, ontoAfter] : [ontoAfter, ontoBefore];
      const onto = anyJog || first.on ? first : other.on ? other : null;
      pts = onto ? onto.pts : pts.map((p, j) => (j === i ? { ...p, kept: true } : p));
    }
  }
  return pts.map(({ x, y }) => ({ x, y }));
}

/** The joints along a→b where one wall ends and the next in line starts, each piece `SHORT_EDGE_M` or more. */
function inLineJoints(a: P, b: P, walls: Element[]): P[] {
  const len = dist(a, b);
  const s = (r: P) => ((r.x - a.x) * (b.x - a.x) + (r.y - a.y) * (b.y - a.y)) / len;
  const along = wallsAlong(a, b, walls).map((w) => w.coordinates.map(s).sort((x, y) => x - y)).sort((x, y) => x[0]! - y[0]!);
  const joints: number[] = [];
  along.slice(1).forEach((next, k) => {
    const last = along[k]!;
    const t = (last[1]! + next[0]!) / 2;
    if (Math.abs(next[0]! - last[1]!) <= OPEN_CORNER_M && t - (joints[joints.length - 1] ?? 0) >= SHORT_EDGE_M && len - t >= SHORT_EDGE_M) joints.push(t);
  });
  return joints.map((t) => ({ x: a.x + (t * (b.x - a.x)) / len, y: a.y + (t * (b.y - a.y)) / len }));
}

/**
 * An edge over walls in line (an extension's side in line with a party wall), as an edge for each run
 * of them with one type and pitch: one edge while all agree, so a wall drawn in pieces stays one. A
 * wall with no type of its own takes the longest one's (`follows`), and a party wall is a gable. `pieces`
 * holds each wall's own edge, for the roof editor to set (`RoofPartChips`). `edgeOf`: a→b's edge.
 */
function splitInLine(e: OutlineEdge, walls: Element[], set: EdgeSettings, edgeOf: (a: P, b: P) => OutlineEdge): OutlineEdge[] {
  const stops = e.fixed === 'abuts' ? [] : inLineJoints(e.a, e.b, walls);
  if (!stops.length) return [e];
  const rest = (f: OutlineEdge): OutlineEdge => (f.fixed || f.wall === e.wall ? { ...f, ...(!f.fixed && e.pastHouse ? { pastHouse: true } : {}) }
    : { ...f, ...(e.fixed === 'party' || e.pastHouse ? { pastHouse: true } : {}), ...(e.fixed === 'party' ? {} : { follows: e.wall }) });
  const pieces = [e.a, ...stops].map((a, i) => rest(edgeOf(a, stops[i] ?? e.b)));
  const types = roofEdgeTypes({ edges: pieces }, set);
  const same = (i: number, j: number) => types[i] === types[j] && (types[i] !== 'eaves' || edgePitchOf(pieces[i]!, set) === edgePitchOf(pieces[j]!, set));
  const runs: OutlineEdge[][] = [];
  pieces.forEach((f, i) => (i && same(i - 1, i) ? runs[runs.length - 1]!.push(f) : runs.push([f])));
  if (runs.length === 1) return [{ ...e, pieces }];
  return runs.map((run) => (run.length === 1 ? run[0]! : { ...rest(edgeOf(run[0]!.a, run[run.length - 1]!.b)), pieces: run }));
}

/** How far in from an edge's end, and from the edge itself, its wing is read (m, `inOwnWings`). */
const WING_READ_M = 0.1;

/**
 * Each edge of the outline, split where walls in line have types of their own (`splitInLine`) and the
 * fit puts each in a wing of its own: an extension that is an arm of an L. Over one wing a slope up
 * from one wall runs on along the whole line and leaves no gable over the other, so that line stays
 * one edge with its longest wall's type. One list of edges for each of `edges`.
 */
function inOwnWings(edges: OutlineEdge[], walls: Element[], p: EdgeSettings, edgeOf: (a: P, b: P) => OutlineEdge): OutlineEdge[][] {
  // A room in the roof sets one pitch for every slope (`fitAtPitch`).
  const set = roomGiven(p) ? { ...p, edgePitch: undefined } : p;
  let lines = edges.map((e) => splitInLine(e, walls, set, edgeOf));
  while (lines.some((line) => line.length > 1)) {
    const now = lines.flat();
    const fit = set.flat ? null : fitOrRefuse(() => fitOnce({
      ring: now.map((e) => e.a), edges: roofEdgeTypes({ edges: now }, set), pitch: roofPitchDegrees(set, undefined),
      edgePitch: now.map((e) => edgePitchOf(e, set)), ...(set.junction === undefined ? {} : { junction: set.junction }),
    }));
    const cut = fit && !('problem' in fit) ? fit.cut : [];
    // The one wing the edge bounds, read just inside it at each end (the outline runs counter-clockwise: inside is on its left).
    const wing = ({ a, b }: OutlineEdge) => {
      const len = dist(a, b);
      const at = (t: number) => ({ x: a.x + (t * (b.x - a.x) - WING_READ_M * (b.y - a.y)) / len, y: a.y + (t * (b.y - a.y) + WING_READ_M * (b.x - a.x)) / len });
      const [p, q] = [WING_READ_M, len - WING_READ_M].map((t) => cut.findIndex((w) => isPointInPolygon2D(at(t), w)));
      return p === q ? p! : -1;
    };
    const apart = lines.map((line) => line.length === 1 || line.every((e, i) => wing(e) >= 0 && (i === 0 || wing(e) !== wing(line[i - 1]!))));
    if (apart.every(Boolean)) break;
    lines = lines.map((line, i) => (apart[i] ? line : [{ ...edges[i]!, pieces: line.flatMap(wallEdges) }]));
  }
  return lines;
}

/** The edge of each wall along an outline edge (`OutlineEdge.pieces`). */
const wallEdges = (e: OutlineEdge): OutlineEdge[] => e.pieces ?? [e];
/** An outline's edges with each line of walls whole. */
const linesOf = (outline: StoreyOutline): OutlineEdge[] => outline.whole ?? outline.edges;

/** The walls lying along a→b, the one with the longest overlap first. */
function wallsAlong(a: P, b: P, walls: Element[]): Element[] {
  const len = dist(a, b);
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const s = (r: P) => (r.x - a.x) * u.x + (r.y - a.y) * u.y;
  return walls.flatMap((w) => {
    const [p, q] = w.coordinates;
    if (Math.abs(cross(a, b, p)) / len > LINE_TOL_M || Math.abs(cross(a, b, q)) / len > LINE_TOL_M) return [];
    const overlap = Math.min(len, Math.max(s(p), s(q))) - Math.max(0, Math.min(s(p), s(q)));
    return overlap > EDGE_JOIN_M ? [{ w, overlap }] : [];
  }).sort((x, y) => y.overlap - x.overlap).map(({ w }) => w);
}

/**
 * The walls a roof's eaves sit on: the part's own walls. A wall it abuts (the house wall a wing
 * meets) runs on up to the storey above. Where every edge abuts (a part walled in on all sides),
 * there are no walls of its own, so the abutting walls set them.
 */
export function eavesWalls(edges: OutlineEdge[]): Set<string> {
  const own = edges.filter((e) => e.fixed !== 'abuts');
  return new Set((own.length ? own : edges).map((e) => e.wall));
}

/** Why Vulcan has no outline for a roof: it cannot join the storey's walls, or cut the storey above out of them (`storeyOutline`). */
export const STOREY_OUTLINE_CUT_PROBLEM = `Vulcan cannot join the walls of this storey into an outline, so it cannot fit a roof to them. ${SHARED_CORNER_FIX}`;
/** A storey outline Vulcan cannot cut (`STOREY_OUTLINE_CUT_PROBLEM`). */
export type OutlineProblem = { problem: string };

/** A hand-drawn flat roof (pitch 0, no part's or dormer's) over storey `z`, on the level above it; over any storey when `z` is not given. */
const isFlatRoofOver = (e: Element, z?: number): boolean => e.type === 'BuildingElementOpaque'
  && (e.coordinates?.length ?? 0) >= 3 && (z === undefined || level(e) === z + 1) && !getHemieBundle(e) && !e.extra_json?.dormer_bundle
  && (e as { pitch?: number }).pitch === 0 && planAreaOf(e.coordinates) > 1e-4;

/**
 * The hand-drawn flat roofs over storey `z`: a fitted roof on it covers the storey less each of them
 * (`storeyOutline`). Only the Roof tool's click inside one leaves that one in, to offer to replace it.
 */
export const flatRoofsOver = (elements: Element[], z: number): Element[] => elements.filter((e) => isFlatRoofOver(e, z));

/** The storeys whose flat roofs an edit added, moved, reshaped or deleted (`refitRoofsBesideFlatRoofs`). */
export function flatRoofStoreysChanged(before: Record<string, Element>, after: Record<string, Element>): Set<number> {
  const storeys = new Set<number>();
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[id] === after[id]) continue;
    for (const e of [before[id], after[id]]) if (e && isFlatRoofOver(e)) storeys.add(level(e)! - 1);
  }
  return storeys;
}

const asPolygon = (ring: Array<{ x: number; y: number }>) => [ring.map((q) => [q.x, q.y])] as Polygon;
const ringsOf = (cut: MultiPolygon): P[][] => cut.map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y })));

/** The other roofs placed over storey `z`'s outline `ring`: a fit there would cover it twice. */
const otherRoofsOver = (elements: Element[], anchor: Element, z: number, ring: P[]): Element[] => elements.filter((e) => {
  const q = e.id !== anchor.id ? roofParameters(e) : null;
  return !!q && !q.part && q.level === z && isPointInPolygon2D(q.at, ring);
});

/**
 * Why a roof is not fitted again: its outline moved (the walls of a lower part raised to the
 * house's) onto one that another roof covers too. Null when it can be.
 */
function coveredTwice(elements: Element[], anchor: Element, p: RoofParameters): string | null {
  if (p.part) return null;
  const now = roofOutline(elements, p);
  if (!now || 'problem' in now || !outlineMoved(now, roofParameters(anchor)!)) return null;
  const others = otherRoofsOver(elements, anchor, p.level, now.edges.map((e) => e.a)).map((e) => getHemieBundle(e)!.bundle_name ?? e.name);
  if (!others.length) return null;
  const names = others.join(' and ');
  return `${names} ${others.length > 1 ? 'cover' : 'covers'} the same part of the storey now. Delete ${names}. Refit ${getHemieBundle(anchor)!.bundle_name ?? anchor.name}.`;
}

/**
 * The roof's own point, or, when one of `covers` now holds it, a point inside the largest piece of its saved
 * outline they leave; null when they cover all of it.
 */
function pointLeft(p: Pick<RoofParameters, 'at' | 'outline'>, covers: P[][]): P | null {
  if (!covers.some((r) => isPointInPolygon2D(p.at, r))) return p.at;
  const left = ringsOf(clipOr(() => robustClipping('difference', asPolygon(p.outline ?? []), ...covers.map(asPolygon)), () => []))
    .filter((r) => planAreaOf(r) > 1e-3);
  return left.length ? pointInsidePolygon(left.reduce((a, b) => (planAreaOf(b) > planAreaOf(a) ? b : a))) : null;
}

/**
 * Where a storey roof is fitted now (`roofPartFit`, Refit): its own point, or, when the storey above or a flat
 * roof over its storey (`storeyOutline` cuts both away) now covers it, a point in what they leave of its saved
 * outline (`pointLeft`). When they cover all of it, the problem, with its fix. A part's roof keeps its point.
 */
export function roofPointNow(elements: Element[], p: RoofParameters, name?: string): P | { problem: string } {
  if (p.part || !p.outline) return p.at;
  const above = storeyRings(elements, p.level + 1);
  const at = pointLeft(p, [...above, ...flatRoofsOver(elements, p.level).map((f) => f.coordinates)]);
  if (at) return at;
  const roof = name ? `'${name}'` : 'this roof';
  return { problem: above.some((r) => isPointInPolygon2D(p.at, r))
    ? `The storey above now covers all of ${roof}. Delete the roof.`
    : `The flat roofs now cover all of ${roof}. Delete the roof or the flat roof over it.` };
}

/**
 * A fitted roof's parameters to fit it again around the flat roofs over its storey now: at its own
 * point, or, when a flat roof now covers that point, at a point inside the largest piece of its saved
 * outline the flat roofs leave. A reason instead when Vulcan does not fit it: the flat roofs cover all
 * of it, or the outline there holds another roof's point (the two would cover one outline).
 */
function aroundFlatRoofs(elements: Element[], anchor: Element): RoofParameters | { blocked: string; others: string[] } {
  const p = roofParameters(anchor)!;
  const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
  const at = pointLeft(p, flatRoofsOver(elements, p.level).map((f) => f.coordinates));
  if (!at) return { blocked: `The flat roofs now cover all of ${name}, so Vulcan did not fit it again. Delete ${name} or the flat roof over it.`, others: [] };
  const outline = storeyOutline(elements, p.level, at);
  const ring = outline && !('problem' in outline) ? outline.edges.map((e) => e.a) : null;
  const others = ring ? otherRoofsOver(elements, anchor, p.level, ring) : [];
  if (others.length) {
    const names = [name, ...others.map((e) => getHemieBundle(e)?.bundle_name ?? e.name)];
    return { blocked: `${names.join(' and ')} now cover the same part of the storey, so Vulcan did not fit them again. Delete all but one. Refit the roof you keep.`, others: others.map((e) => e.id) };
  }
  return { ...p, at, outline: undefined };
}

/** What a Roof tool click at `at` fits: the outline, its storey, the flat roofs under the click (which the fit replaces), and whether a roof is there already. */
export interface RoofToolTarget { level: number; outline: StoreyOutline; under: Element[]; taken: boolean }

/**
 * What a Roof tool click at `at` on storey `storey` fits (on the floor the roofs sit on, the storey
 * below): its outline less every flat roof but one under the click, which the fit offers to replace.
 * Null outside any outline; the problem when Vulcan cannot cut it.
 */
export function roofToolTarget(elements: Element[], storey: number, at: P): RoofToolTarget | OutlineProblem | null {
  const outlineAt = (z: number) => {
    const under = flatRoofsOver(elements, z).filter((f) => isPointInPolygon2D(at, f.coordinates));
    const outline = storeyOutline(elements.filter((e) => !under.includes(e)), z, at);
    return outline && !('problem' in outline) ? { level: z, outline, under } : outline;
  };
  const found = outlineAt(storey) ?? (storey > 0 ? outlineAt(storey - 1) : null);
  if (!found || 'problem' in found) return found;
  const ring = found.outline.edges.map((e) => e.a);
  const taken = elements.some((e) => {
    const p = roofParameters(e);
    return !!p && p.level === found.level && isPointInPolygon2D(p.at, ring);
  });
  return { ...found, taken };
}

/** Where on storey `z` a Roof tool click fits a roof: a point in each part that no roof covers (`unroofedPieces`). */
function rooflessPoints(elements: Element[], z: number): P[] {
  return clipOr(() => {
    const above = storeyRings(elements, z + 1);
    return storeyRings(elements, z).flatMap((ring) => unroofedPieces(elements, z, above, ring)).map((piece) => pointInsidePolygon(piece.ring));
  }, () => []).filter((q) => {
    const target = roofToolTarget(elements, z, q);
    return !!target && !('problem' in target) && target.level === z && !target.taken;
  });
}

const wallStoreys = (elements: Element[]) => [...new Set(elements.flatMap((e) => (isWall(e) ? [level(e)] : [])))]
  .filter((z): z is number => z !== undefined).sort((a, b) => b - a);

/**
 * The storey the Roof tool opens on from `storey`: the highest with a part (or a conservatory) that no roof covers, or
 * `storey` itself while a click on it works: such a part is on it, or on the storey below when it is the floor the roofs
 * sit on. With no roof drawn, the top storey's roof is first. `storey` when every part has a roof.
 */
export function roofToolStorey(elements: Element[], storey: number): number {
  const levels = wallStoreys(elements);
  const conservatories = elements.filter((e) => getHemieBundle(e)?.kind === 'conservatory' && !partRoofMembers(elements, getHemieBundle(e)!.bundle_id).length);
  const roofless = levels.filter((z) => conservatories.some((e) => level(e) === z) || rooflessPoints(elements, z).length > 0);
  const roofDrawn = elements.some((e) => isRoofPlane(e) && (e.coordinates?.length ?? 0) >= 3);
  const works = (z: number) => storey === z || (storey === z + 1 && !levels.includes(storey));
  return (roofDrawn ? roofless : roofless.slice(0, 1)).some(works) ? storey : roofless[0] ?? storey;
}

/** What a Roof tool click at `at` on storey `storey` says when it is in no outline the tool can roof (`roofToolTarget`): the storey the roof there goes on, that it has one, or that nothing is there. */
export function roofToolMiss(elements: Element[], storey: number, at: P): string {
  const over = wallStoreys(elements).find((z) => z !== storey && storeyRings(elements, z).some((r) => isPointInPolygon2D(at, r)));
  if (over === undefined) return 'Click inside a storey outline: the roof is fitted to its walls.';
  const floor = fhsFloorCodeForCanvasFloor(over);
  const open = clipOr(() => storeyRings(elements, over).some((ring) => unroofedPieces(elements, over, [], ring).some((piece) => isPointInPolygon2D(at, piece.ring))), () => true);
  return open ? `The roof here goes on ${floor}. Set the floor to ${floor}, then click here.` : `${floor} already has a roof here.`;
}

/**
 * The Roof tool's hint beside the cursor: the flat roof a click replaces, else the flat roofs on the
 * storey the fit goes around (one with a corner on the outline); none without a flat roof.
 */
export function roofToolBadge(elements: Element[], target: RoofToolTarget): string | null {
  if (target.under.length) return `Replaces ${target.under.map((e) => e.name).join(' and ')}`;
  const ring = target.outline.edges.map((e) => e.a);
  const beside = flatRoofsOver(elements, target.level).filter((f) => ring.some((q) => distToRing(q, f.coordinates) < 0.05));
  return beside.length ? `Fits around ${beside.map((e) => e.name).join(' and ')}` : null;
}

/**
 * The Roof tool's hover for one model and storey: the outline a click fits and its hint. A point in
 * an outline already found, with the same flat roof under it, takes that one without a new cut.
 * ponytail: a point outside every outline is cut again each move; cache misses if that shows in a profile.
 */
export function roofToolHover(elements: Element[], storey: number): (at: P) => { ring: P[]; badge: string | null } | null {
  // An outline that already has a roof is kept too, with no hover (a click there says it has a roof).
  const found: Array<{ ring: P[]; under: string; hover: { ring: P[]; badge: string | null } | null }> = [];
  return (at) => {
    const under = [storey, storey - 1].flatMap((z) => flatRoofsOver(elements, z).filter((f) => isPointInPolygon2D(at, f.coordinates)).map((f) => f.id)).join(' ');
    const hit = found.find((f) => f.under === under && isPointInPolygon2D(at, f.ring));
    if (hit) return hit.hover;
    const target = roofToolTarget(elements, storey, at);
    if (!target || 'problem' in target) return null;
    const ring = target.outline.edges.map((e) => e.a);
    const hover = target.taken ? null : { ring, badge: roofToolBadge(elements, target) };
    found.push({ ring, under, hover });
    return hover;
  };
}

/**
 * A user edit that adds, moves, reshapes or deletes a flat roof over a storey (`storeys`) fits each
 * fitted roof on that storey again (not a part's, not one kept as drawn) that matched its outline
 * before the edit and does not now (`aroundFlatRoofs`), as Refit does, with a notice. A fit that is
 * refused writes nothing: the roof editor then offers Refit (`roofRefitOffered`). The store runs it
 * inside the user's edit, so undo takes both back in one step (`followFittedRoofsOnEdits`).
 */
export function refitRoofsBesideFlatRoofs(get: () => HemieBundleStore, before: Record<string, Element>, storeys: Set<number>): void {
  const was = Object.values(before);
  const lines: string[] = [];
  const reported = new Set<string>();
  for (const { id } of fittedRoofAnchors(Object.values(get().elementsById))) {
    const now = Object.values(get().elementsById);
    const anchor = get().elementsById[id]!;
    const p = roofParameters(anchor)!;
    const old = before[id];
    if (!old || reported.has(id) || !storeys.has(p.level) || roofOutlineChanged(old, was) || !roofOutlineChanged(anchor, now)) continue;
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    const fitted = aroundFlatRoofs(now, anchor);
    if ('blocked' in fitted) {
      lines.push(fitted.blocked);
      fitted.others.forEach((other) => reported.add(other));
      continue;
    }
    const shown = currentUndoToast();
    const drawn = drawRoofPart(get(), fitted, anchor);
    // The draw's own notice (windows it could not place, what new members take) goes after this line.
    const notes = currentUndoToast() !== shown ? currentUndoToast()?.message : undefined;
    lines.push('problem' in drawn
      ? `A flat roof beside ${name} changed, and Vulcan could not fit ${name} again. ${drawn.problem}`
      : `A flat roof beside ${name} changed, so Vulcan fitted ${name} again.`, ...(notes ? [notes] : []));
  }
  if (lines.length) showNotice(lines.join(' '));
}

/**
 * Whether an edit added, moved, reshaped or deleted a floor a roof can stand over (a ground floor, or
 * a floor facing down), or changed one to or from one (`floorsUnderOutline` reads them; a corner on a straight edge reshapes nothing):
 * `refitRoofsOnFloorCuts`. A new name or value does not: a rename renames the roles that name it.
 */
export function floorsChanged(before: Record<string, Element>, after: Record<string, Element>): boolean {
  const floor = (e: Element | undefined) => !!e && (e.coordinates?.length ?? 0) >= 3 && (e.type === 'BuildingElementGround' || isWalkableFloorHorizontalPolygon(e));
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, now] = [before[id], after[id]];
    if (was === now || (!floor(was) && !floor(now))) continue;
    if (!was || !now || floor(was) !== floor(now) || was.type !== now.type) return true;
    if (JSON.stringify(was.coordinates) !== JSON.stringify(now.coordinates) && !onlyAddsCorners(was.coordinates, now.coordinates)) return true;
  }
  return false;
}

/**
 * A user edit that adds, moves, reshapes or deletes a floor (`floorsChanged`): each fitted house roof
 * (not one kept as drawn) whose floors under it now meet elsewhere (`floorsUnderOutline`) is drawn
 * again, so its slopes over the loft are cut where they meet now (`piecesAtFloors`), with a notice.
 * Each new slope takes what the user set on the other slopes over its floor where they all agree,
 * else what it held on the slope it was part of (`acrossFloorCut`). A draw that
 * is refused writes nothing, and the notice says why. The store runs it inside the user's edit, so
 * undo takes both back in one step (`followFittedRoofsOnEdits`).
 */
export function refitRoofsOnFloorCuts(get: () => HemieBundleStore, before: Record<string, Element>): void {
  const lines: string[] = [];
  const was = Object.values(before);
  const floorsOf = (elements: Element[], p: RoofParameters) => {
    const outline = roofOutline(elements, p);
    const floors = outline && !('problem' in outline) ? roofFloors(elements, outline, p) : [];
    return { key: JSON.stringify('problem' in floors ? floors : floors.map((f) => [f.name, f.plan])), count: 'problem' in floors ? 0 : floors.length };
  };
  for (const { id } of fittedRoofAnchors(Object.values(get().elementsById))) {
    const all = Object.values(get().elementsById);
    const anchor = get().elementsById[id]!;
    const p = roofParameters(anchor)!;
    const old = before[id] && roofParameters(before[id]);
    // A house moved, turned or mirrored moves its roof's outline with its floors in the same edit
    // (`transformSelectedPlanGeometry`): the floors under the roof are where they were on it.
    if (!old || JSON.stringify(old.outline) !== JSON.stringify(p.outline)) continue;
    // The cut is this follower's to redo: Refit offered for it alone does not stop it. A roof that
    // did not fit its walls before the edit (a copy of the house over it) was not cut at the floors
    // then either: the edit changes no cut it made.
    const [then, now] = [floorsOf(was, old), floorsOf(all, p)];
    if (roofRefitOffered(anchor, all, false) || roofRefitOffered(before[id]!, was, false) || then.key === now.key) continue;
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    const shown = currentUndoToast();
    const drawn = drawRoofPart(get(), p, anchor);
    // The draw's own notice (windows it could not place, what new members take) goes after this line.
    const notes = currentUndoToast() !== shown ? currentUndoToast()?.message : undefined;
    lines.push('problem' in drawn
      ? `A floor under ${name} changed, and Vulcan could not draw ${name} again. ${drawn.problem}`
      : now.count < then.count
        ? `A floor under ${name} changed, so Vulcan joined the slopes over its loft that no floor edge divides now. Each joined slope keeps the values of the slopes it joins.`
        : `A floor under ${name} changed, so Vulcan cut each slope over its loft again where the floors meet. Each new slope takes the values of the other slopes over its floor where they all agree. Otherwise it keeps the values of the slope it was part of.`, ...(notes ? [notes] : []));
  }
  if (lines.length) showNotice(lines.join(' '));
}

/**
 * The storeys whose roofs an edit to a wall can change the edge kinds of: the wall's storey, and the
 * one below it (`refitRoofsOnEdgeKinds`). Only a wall added, deleted, moved, tilted or made a party wall or
 * not changes an edge's kind: a new name or value does not.
 */
export function wallStoreysChanged(before: Record<string, Element>, after: Record<string, Element>): Set<number> {
  const storeys = new Set<number>();
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, now] = [before[id], after[id]];
    if (was === now || (was && now && was.type === now.type && isWall(was) === isWall(now) && JSON.stringify(was.coordinates) === JSON.stringify(now.coordinates))) continue;
    for (const e of [was, now]) {
      const z = e && isWall(e) ? level(e) : undefined;
      if (z !== undefined) storeys.add(z).add(z - 1);
    }
  }
  return storeys;
}

/**
 * A user edit that makes a wall under a fitted roof on `storeys` (not a part's, not one kept as
 * drawn) a party wall or not, or puts a wall above an edge or takes it away, with the outline's
 * lines where they were: the edge types its shape wrote no longer give that shape
 * (`roofEdgeTypes` makes a party edge a gable). The shape is written again for the outline now
 * (`edgesAfterKindChange`) and the roof drawn again, with a notice. A fit that is refused writes
 * nothing: the roof editor then offers Refit (`roofRefitOffered`). The store runs it inside the
 * user's edit, so undo takes both back in one step (`followFittedRoofsOnEdits`).
 */
export function refitRoofsOnEdgeKinds(get: () => HemieBundleStore, beforeEdit: Record<string, Element>, storeys: Set<number>): void {
  const was = Object.values(beforeEdit);
  const lines: string[] = [];
  for (const { id } of fittedRoofAnchors(Object.values(get().elementsById))) {
    const anchor = get().elementsById[id]!;
    const p = roofParameters(anchor)!;
    const old = beforeEdit[id] && roofParameters(beforeEdit[id]);
    if (!old || !storeys.has(p.level)) continue;
    const all = Object.values(get().elementsById);
    const [then, now] = [roofOutline(was, old), roofOutline(all, p)];
    // A refit beside a flat roof in the same edit moved the outline: that fit wrote the edges for it.
    if (outlineMoved(then, old) || outlineMoved(then, p) || linesMoved(then as StoreyOutline, now)) continue;
    // Wall by wall: a wall in line with another can be split from it, or joined to it, by its new kind (`splitInLine`).
    // A wall the edit renamed (a type change renames a wall that follows its type: Wall (E) to Party Wall) is read by its name now.
    const nameNow = new Map(was.flatMap((w) => (get().elementsById[w.id] && get().elementsById[w.id]!.name !== w.name ? [[w.name, get().elementsById[w.id]!.name]] : [])));
    const before = linesOf(then as StoreyOutline).map((line) => wallEdges(line).map((f) => ({ ...f, wall: nameNow.get(f.wall) ?? f.wall })));
    const kinds = linesOf(now as StoreyOutline).flatMap((line, i) => wallEdges(line).flatMap((e) => {
      const at = before[i]!.find((f) => f.wall === e.wall)?.fixed;
      if (at === undefined || e.fixed === at) return [];
      return [e.fixed === 'party' ? `${e.wall} is now a party wall` : at === 'party' ? `${e.wall} is not a party wall now`
        : e.fixed === 'abuts' ? `${e.wall} now meets the storey above` : `${e.wall} does not meet the storey above now`];
    }));
    if (!kinds.length) continue;
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    const view = roofPartFit(all, p, get(), { anchor });
    if ('problem' in view) {
      lines.push(`${kinds.join(' and ')}, and Vulcan could not fit ${name} again. ${view.problem}`);
      continue;
    }
    const shaped = edgesAfterKindChange(view.outline, p, view.fit, then as StoreyOutline);
    if (!shaped) continue;
    // A wall in line that took its type from the one that changed keeps that type where the roof can draw it.
    const drawnThen = Object.fromEntries(linesOf(then as StoreyOutline).flatMap((line) => wallEdges(line).map((e) => [nameNow.get(e.wall) ?? e.wall, roofEdgeTypes({ edges: [e] }, old)[0]!])));
    const took = linesOf(now as StoreyOutline).flatMap((line) => wallEdges(line).filter((e) => line.pieces && !e.fixed && shaped[e.wall] === undefined));
    const kept = { ...p, edges: { ...shaped, ...Object.fromEntries(took.flatMap((e) => (drawnThen[e.wall] ? [[e.wall, drawnThen[e.wall]!]] : []))) } };
    const drawnKept = took.length ? roofOutline(all, kept) : null;
    const edges = drawnKept && !('problem' in drawnKept) && !undrawnTypes(drawnKept, kept).length ? kept.edges : shaped;
    const shown = currentUndoToast();
    const drawn = drawRoofPart(get(), { ...p, edges, outline: undefined }, anchor);
    // The draw's own notice (windows it could not place, what new members take) goes after this line.
    const notes = currentUndoToast() !== shown ? currentUndoToast()?.message : undefined;
    const shape = roofShapeLabel(view.outline, roofShape(view.outline, { ...p, edges }, true));
    lines.push('problem' in drawn
      ? `${kinds.join(' and ')}, and Vulcan could not fit ${name} again. ${drawn.problem}`
      : `${kinds.join(' and ')}, so Vulcan fitted ${name} again: ${shape}.`, ...(notes ? [notes] : []));
  }
  if (lines.length) showNotice(lines.join(' '));
}

/**
 * The outline of storey `z` around `at`, less what the storey above covers (a one-storey wing's
 * roof stops at the main wall, which it abuts) and less the flat roofs drawn over it (`flatRoofsOver`:
 * an extension's own flat roof), with each edge's wall. Null when `at` is outside;
 * `STOREY_OUTLINE_CUT_PROBLEM` when the walls cannot be joined or cut (`robustClipping`).
 * A flat roof inside the storey that meets no edge of it would leave a hole: the fit takes one ring
 * with no holes (`fitRoof`), so the outline keeps that area, as it keeps a hole the storey above leaves.
 * `earlier`: an earlier version's rule for short walls (`simplify`; `OutlineRule`), for the open fixes that find the
 * roofs it drew. `set`: what the user set on the edges, for walls in line whose types
 * differ (`splitInLine`); 'joined' is the rule before writer 20, one edge over them whatever their types,
 * for the open fix that finds the roofs it drew (`inLineWallRoofsOnOpen`).
 */
export function storeyOutline(elements: Element[], z: number, at: P, earlier: Pick<OutlineRule, 'step' | 'corner' | 'jog'> = {}, set: EdgeSettings | 'joined' = earlier.step ? 'joined' : {}): StoreyOutline | null | OutlineProblem {
  // The storeys' rings (`wallOutlineRings`) and the cut between them.
  const cuts: ZoneCuts = { failed: false };
  // Where the storey's walls stand at more than one height, the part of it around `at` (`wallTopRegions`).
  let regions: WallTopRegion[] | null = null;
  let mine: WallTopRegion | undefined;
  // The storey's walls' rings, before the storey above is cut out: what the roof may not reach past (`simplify`).
  let below: P[][] = [];
  const open = clipOr(() => {
    below = storeyRings(elements, z, cuts);
    const storeyAbove = storeyRings(elements, z + 1, cuts);
    regions = wallTopRegions(elements, z, storeyAbove);
    mine = regions?.find((r) => isPointInPolygon2D(at, r.ring));
    const own = mine ? [mine.ring] : below;
    const above = [...storeyAbove, ...flatRoofsOver(elements, z).map((e) => e.coordinates)];
    return above.length
      ? robustClipping('difference', own.map((r) => [r.map((p) => [p.x, p.y])] as Polygon) as unknown as Polygon, ...above.map((r) => [r.map((p) => [p.x, p.y])] as Polygon))
        .map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))
      : own;
  }, (failure) => {
    console.warn('[Roof] The storey outline cut failed:', failure);
    return null;
  });
  if (cuts.failed || !open) return { problem: STOREY_OUTLINE_CUT_PROBLEM };
  const ring = open.find((r) => isPointInPolygon2D(at, r));
  if (!ring) return null;
  // The wall over a conservatory names an edge only where it is the one wall there: the house wall it is a piece of
  // names the edge, as a roof saved before that wall was drawn names it.
  const overConservatory = wallsOverConservatories(elements);
  const walls = elements.filter((e) => isWall(e) && level(e) === z && !overConservatory.has(e));
  const upper = elements.filter((e) => isWall(e) && level(e) === z + 1);
  // A wall of the storey above or a party wall along a→b: the roof keeps off it (`simplify`).
  const fixed = (a: P, b: P) => wallsAlong(a, b, upper).length > 0 || wallsAlong(a, b, walls)[0]?.type === 'BuildingElementPartyWall';
  let pts = simplify(ring, earlier.step ? undefined : fixed, earlier.corner, earlier.jog, below);
  if (pts.length < 3) return null;
  // A corner dropped or a short wall merged: the outline may leave some of the floor under no roof (`roofUncoveredWarning`).
  const floor = pts.length < ring.length ? { floor: { ring, walls: [...walls, ...upper] } } : {};
  // Counter-clockwise, as the fit draws it.
  if (pts.reduce((s, p, i) => s + cross({ x: 0, y: 0 }, p, pts[(i + 1) % pts.length]), 0) < 0) pts = pts.reverse();
  // An edge along a flat roof with no wall under it (an extension open to the house) takes the flat
  // roof's name, so its type can be set as a wall's is; two such edges of one flat roof, "side 1" and
  // "side 2" after it, so each takes its own type.
  const flatSides = flatRoofsOver(elements, z).flatMap((f) => f.coordinates.map((q, i) => ({
    name: f.name, coordinates: [q, f.coordinates[(i + 1) % f.coordinates.length]],
  }) as unknown as Element));
  // The taller part of the storey just outside an edge (the outline runs counter-clockwise, so outside is on its right).
  const tallerBeside = (a: P, b: P) => {
    if (!mine) return undefined;
    const len = dist(a, b);
    const out = { x: (a.x + b.x) / 2 + ((b.y - a.y) / len) * 0.05, y: (a.y + b.y) / 2 - ((b.x - a.x) / len) * 0.05 };
    return (regions as WallTopRegion[] | null)?.find((r) => r !== mine && r.top > mine!.top + REGION_TOP_TOL_M && isPointInPolygon2D(out, r.ring));
  };
  // An edge that runs on past the end of the taller part is two: the stretch beside it, and the rest.
  pts = pts.flatMap((a, i) => {
    const b = pts[(i + 1) % pts.length];
    const along = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b);
    const ends = (mine ? regions! : []).flatMap((r) => (r.top > mine!.top + REGION_TOP_TOL_M ? r.ring : []))
      .filter((q) => Math.abs(cross(a, b, q)) / dist(a, b) <= ROUNDING_M && along(q) > SHORT_EDGE_M && along(q) < dist(a, b) - SHORT_EDGE_M)
      .sort((p, q) => along(p) - along(q));
    const stops = [a, ...ends, b];
    return [a, ...ends.filter((q, k) => !!tallerBeside(stops[k]!, q) !== !!tallerBeside(q, stops[k + 2]!))];
  });
  const edgeOf = (a: P, b: P): OutlineEdge => {
    const own = wallsAlong(a, b, walls);
    const under = own.length ? own : wallsAlong(a, b, [...overConservatory].filter((e) => level(e) === z));
    const [wall, ...inLine] = under.length ? under : wallsAlong(a, b, flatSides).slice(0, 1);
    // A wall of the storey above, or a wall of the taller part beside that stands above this part's
    // walls (its roof runs on into that part's).
    const standsAbove = (top: number) => under.some((w) => {
      const { base_height: base, height } = w as { base_height?: unknown; height?: unknown };
      return typeof base === 'number' && typeof height === 'number' && base + height > top + REGION_TOP_TOL_M;
    });
    const fixed: OutlineEdge['fixed'] = wallsAlong(a, b, upper).length || (tallerBeside(a, b) && standsAbove((mine as unknown as WallTopRegion).top)) ? 'abuts' : wall?.type === 'BuildingElementPartyWall' ? 'party' : null;
    return { a, b, wall: wall?.name ?? '', fixed, ...(inLine.length ? { inLine: inLine.map((w) => w.name) } : {}), ...(!under.length && wall ? { over: true } : {}) };
  };
  const edges = pts.map((a, i) => edgeOf(a, pts[(i + 1) % pts.length]!));
  edges.forEach((e, i) => {
    const inLine = (f: OutlineEdge) => f.fixed === 'abuts' && [f.a, f.b].every((q) => Math.abs(cross(e.a, e.b, q)) / dist(e.a, e.b) <= ON_LINE_M);
    if (mine && !e.fixed && (inLine(edges[(i + 1) % edges.length]!) || inLine(edges[(i + edges.length - 1) % edges.length]!))) e.pastHouse = true;
  });
  const overNames = edges.filter((e) => e.over).map((e) => e.wall);
  const sides = new Map<string, number>();
  for (const e of edges) {
    if (!e.over || overNames.filter((w) => w === e.wall).length < 2) continue;
    const k = (sides.get(e.wall) ?? 0) + 1;
    sides.set(e.wall, k);
    e.wall = `${e.wall} side ${k}`;
  }
  const eaves = eavesOf(eavesWallTops(walls, edges));
  const openBeside = edges.flatMap((e) => {
    const region = !e.fixed && !wallsAlong(e.a, e.b, walls).length ? tallerBeside(e.a, e.b) : undefined;
    return region && region.top - eaves > REGION_TOP_TOL_M ? [{ a: e.a, b: e.b, rise: region.top - eaves }] : [];
  });
  const openEnds = openBeside.length ? { openBeside } : {};
  const taller = edges.flatMap((e) => (e.fixed === 'abuts' ? [tallerBeside(e.a, e.b)] : [])).filter((r): r is WallTopRegion => !!r);
  const lines = set === 'joined' ? edges.map((e) => [e]) : inOwnWings(edges, walls, set, edgeOf);
  const own = lines.flat();
  const whole = own.length > edges.length ? { whole: lines.map((line, i) => (line.length > 1 ? { ...edges[i]!, pieces: line.flatMap(wallEdges) } : line[0]!)) } : {};
  if (!taller.length) return { edges: own, eaves, ...whole, ...openEnds, ...floor };
  // The roofs over the taller parts beside it, not its own (a roof part placed in this part) or a run-on of a part no
  // taller: two lower parts side by side would each follow the other.
  const placedIn = (parts: P[][]) => elements.flatMap((e) => {
    const p = roofParameters(e);
    return p && !p.part && p.level === z && parts.some((ring) => isPointInPolygon2D(p.at, ring)) ? [getHemieBundle(e)!] : [];
  });
  const noTaller = new Set(placedIn([pts, ...regions!.filter((r) => r.top <= mine!.top + REGION_TOP_TOL_M).map((r) => r.ring)]).map((tag) => tag.bundle_id));
  const over = (e: Element) => taller.some((r) => isPointInPolygon2D(polygonAreaCentroid(e.coordinates), r.ring)) && !noTaller.has(getHemieBundle(e)?.bundle_id ?? '');
  const roofName = placedIn([pts])[0]?.bundle_name ?? uniqueStem(elements.map((e) => e.name));
  return { edges: own, eaves, ...whole, lower: true, roofName, ...openEnds, ...floor, ...houseRoofOver(elements, z, eaves, over) };
}

/**
 * The storey's floor (`ring`: its walls less the storey above and the flat roofs over it) that the roof's saved outline
 * leaves under no roof: where `simplify` put a step under `SHORT_EDGE_M`, or a short wall, on the roof's own line. A
 * strip counts where it is wider on average (twice its area over its perimeter) than `STRAIGHT_M` (a narrower one is
 * where a corner is on its neighbours' line, which the outline drops) and is `UNCOVERED_MIN_M2` or more. Each strip
 * names the walls (of the storey and the storey above) off the outline along `SHORT_EDGE_M` or more of it, else the one
 * most along it, and the wall on the outline in the line of the roof's edge across it. Null when Vulcan cannot cut it
 * (`robustClipping`).
 */
function uncoveredFloor(ring: P[], outline: P[], walls: Element[]): UncoveredStrip[] | null {
  const edges = outline.map((a, i) => ({ a, b: outline[(i + 1) % outline.length]! }));
  const pieces = clipOr(() => ringsOf(robustClipping('difference', asPolygon(ring), asPolygon(outline))), () => null);
  if (!pieces) return null;
  // How much of a→b lies on the piece's boundary (m), read every centimetre; `off`, only where it is off every wall.
  const offWalls = (q: P) => walls.every((w) => distToRing(q, [w.coordinates[0]!, w.coordinates[1]!]) > OUTLINE_ON_M);
  const alongOf = (a: P, b: P, piece: P[], off = false) => {
    const n = Math.max(1, Math.ceil(dist(a, b) / OUTLINE_ON_M));
    return (dist(a, b) * Array.from({ length: n }, (_, k) => ({ x: a.x + ((b.x - a.x) * (k + 0.5)) / n, y: a.y + ((b.y - a.y) * (k + 0.5)) / n }))
      .filter((q) => distToRing(q, piece) <= OUTLINE_ON_M && (!off || offWalls(q))).length) / n;
  };
  const middleOff = (a: P, b: P) => distToRing({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, outline) > OUTLINE_ON_M;
  return pieces.flatMap((piece) => {
    const area = planAreaOf(piece);
    const perimeter = piece.reduce((sum, q, i) => sum + dist(q, piece[(i + 1) % piece.length]!), 0);
    // Wider than a corner the outline drops as on a straight line, and over the 0.01 m² the message shows.
    if ((2 * area) / perimeter <= STRAIGHT_M || area < UNCOVERED_MIN_M2) return [];
    // The walls along it off the outline (their middle off it): the strip's; those 0.3 m or longer, the ones to move.
    const own = walls.flatMap((w) => {
      const [a, b] = [w.coordinates[0]!, w.coordinates[1]!];
      const on = alongOf(a, b, piece);
      return on > 0 && middleOff(a, b) ? [{ name: w.name, on, length: dist(a, b) }] : [];
    }).sort((x, y) => y.on - x.on);
    // The roof's edge across it: the outline edge most along it off the walls, and the wall on the outline in its line.
    const across = edges.map((e) => ({ e, on: alongOf(e.a, e.b, piece, true) })).filter((x) => x.on > 0).sort((x, y) => y.on - x.on)[0]?.e;
    const inLine = (q: P) => !!across && Math.abs(cross(across.a, across.b, q)) / dist(across.a, across.b) <= OUTLINE_ON_M;
    const line = walls.find((w) => {
      const [a, b] = [w.coordinates[0]!, w.coordinates[1]!];
      return inLine(a) && inLine(b) && !middleOff(a, b);
    });
    const long = own.filter((w) => w.on >= SHORT_EDGE_M).map((w) => w.name);
    // The steps: the walls under `SHORT_EDGE_M` wholly along it, which the walls put in line leave with no length.
    const steps = own.filter((w) => w.on < SHORT_EDGE_M && w.on >= w.length - OUTLINE_ON_M).map((w) => w.name);
    return [{ area, walls: long.length ? long : own.slice(0, 1).map((w) => w.name), line: long.length ? line?.name ?? '' : '', steps: long.length ? steps : [] }];
  });
}
/** How near (m) a wall or roof edge is to a strip's boundary to lie along it: a turned plan's corners rounded to 1 cm. */
const OUTLINE_ON_M = 0.01;
/** The least strip (m²) the warning names: under it the area shows as 0.00. */
const UNCOVERED_MIN_M2 = 0.005;

/** The widest gap (m) at an open corner that the storey's outline closes: the grid of `extractInteriorFaces`. */
const OPEN_CORNER_M = 0.1;

/** Wall tops closer than this (m) are one height (`wallTopRegions`). */
const REGION_TOP_TOL_M = 0.05;

interface WallTopRegion { ring: P[]; top: number }

/**
 * Storey `z`'s plan split where its walls stand at different heights (a lower extension beside the
 * house): the cells its walls and ground floors make (`extractInteriorFaces`), each at the top most of its wall
 * length reaches (`mostCommonByLength`), cells at one top that meet joined. A wall under the storey
 * above is not read: a cell with no other wall takes the top of a cell beside it. Vulcan raises a wall
 * under a room in the roof by the floor zone, so it is compared without that. Null when the storey is
 * at one height.
 */
function wallTopRegions(elements: Element[], z: number, storeyAbove: P[][]): WallTopRegion[] | null {
  // Envelope walls only: an internal wall's top is no roof's eaves (a hall with lower internal walls is one region).
  const walls = elements.filter((e) => isWall(e) && ENVELOPE_WALL_TYPES.has(e.type) && !(e as { is_external_door?: boolean }).is_external_door
    && level(e) === z && normalizeStoreyIndex(e.coordinates[1].z) === z);
  // The cells the walls and the ground floors' outlines make (an extension open to the house has its own floor).
  // A bay's or conservatory's floor is its part's, as its walls are (`isWall`): its own roof covers it.
  const lines = [
    ...walls.map((w) => [w.coordinates[0], w.coordinates[1]] as const),
    ...elements.filter((e) => e.type === 'BuildingElementGround' && (e.coordinates?.length ?? 0) >= 3 && level(e) === z && !getHemieBundle(e))
      .flatMap((f) => f.coordinates.map((q, i) => [q, f.coordinates[(i + 1) % f.coordinates.length]] as const)),
  ];
  // Corners within the rounding are one, by their distance, and a line runs through each corner on it: the grid below
  // is too fine to join them, for a wider one also joins the two ends of a 0.1 m step.
  const corners: P[] = [];
  const corner = (q: P) => corners.find((c) => dist(c, q) <= ROUNDING_M) ?? corners[corners.push({ x: q.x, y: q.y }) - 1]!;
  const joined = lines.map(([a, b]) => [corner(a), corner(b)] as const).filter(([a, b]) => a !== b);
  // An end that meets no other wall goes to the nearest corner, or else to the nearest wall, as far off as the storey's
  // own outline closes a gap (`wallOutlineRings`): the parts and the outline close at the same gaps.
  const open = new Map<P, P>();
  for (const q of [...corners]) {
    const [own, another] = joined.filter((line) => line.includes(q));
    const others = joined.filter((line) => line !== own);
    if (!own || another || [...open.values()].includes(q) || others.some((line) => distToRing(q, line) <= ROUNDING_M)) continue;
    const near = <T>(list: T[], off: (item: T) => number) => list.filter((item) => off(item) <= OPEN_CORNER_M).sort((x, y) => off(x) - off(y))[0];
    const to = near(corners.filter((c) => !own.includes(c)), (c) => dist(c, q)) ?? (() => {
      const line = near(others, (l) => distToRing(q, l));
      if (!line) return undefined;
      const [a, b] = line;
      const t = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2;
      const on = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      corners.push(on);
      return on;
    })();
    if (to) open.set(q, to);
  }
  const ends = joined.map(([a, b]) => [open.get(a) ?? a, open.get(b) ?? b] as const).filter(([a, b]) => a !== b);
  const pieces = ends.flatMap(([a, b]) => {
    const along = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b);
    const on = corners.filter((q) => q !== a && q !== b && along(q) > 0 && along(q) < dist(a, b) && Math.abs(cross(a, b, q)) / dist(a, b) <= ROUNDING_M);
    const through = [a, ...on.sort((p, q) => along(p) - along(q)), b];
    return through.slice(1).map((q, i) => ({ a: through[i]!, b: q, wallZIndex: z }));
  });
  const faces = extractInteriorFaces(pieces, 0.5, { keepWallCoordinates: true, nodingEpsilonM: 1e-3 })
    .map((f) => f.exteriorRing.map((q) => ({ x: q.x, y: q.y })));
  if (faces.length < 2) return null;
  const rooms = elements.flatMap((e) => {
    const p = roofParameters(e);
    return p && !p.part && p.level === z && p.use === 'room' && p.outline ? [p.outline] : [];
  });
  const under = (w: Element, rings: P[][]) => {
    const m = { x: (w.coordinates[0].x + w.coordinates[1].x) / 2, y: (w.coordinates[0].y + w.coordinates[1].y) / 2 };
    return rings.some((r) => isPointInPolygon2D(m, r) || distToRing(m, r) < 0.05);
  };
  const zone = converterFloorZone();
  // A wall that states no base or no height gives no top (open gives a drawn wall its storey's base).
  const read = walls.filter((w) => typeof (w as { height?: unknown }).height === 'number' && typeof (w as { base_height?: unknown }).base_height === 'number' && !isFloorZoneFace(w)
    && !under(w, storeyAbove) && (zone !== undefined || !under(w, rooms)));
  const raised = new Set(read.filter((w) => under(w, rooms) && wallUnderFloorAbove(w, elements)));
  const edgesOf = (r: P[]) => r.map((a, i) => [a, r[(i + 1) % r.length]] as const);
  const onFace = (a: P, b: P, j: number) => distToRing({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, faces[j]) < 0.05;
  // A wall between two cells is as high as the taller one: a cell's top is its own walls', and that
  // of the walls it shares only when it has no other (an infill in the corner of an L meets two house walls).
  const tops: Array<number | undefined> = faces.map((r, i) => {
    const along = edgesOf(r).flatMap(([a, b]) => wallsAlong(a, b, read).slice(0, 1).map((w) => ({
      value: (w as { base_height: number }).base_height + (w as { height: number }).height - (raised.has(w) ? zone! : 0),
      length: dist(a, b),
      shared: faces.some((_, j) => j !== i && onFace(a, b, j)),
    })));
    const own = along.filter((w) => !w.shared);
    return along.length ? mostCommonByLength(own.length ? own : along) : undefined;
  });
  const meets = (i: number, j: number) => edgesOf(faces[i]).some(([a, b]) => onFace(a, b, j));
  // A cell with no wall read takes a neighbour's top.
  for (let pass = 0; pass < faces.length && tops.some((t) => t === undefined); pass += 1) {
    faces.forEach((_, i) => {
      if (tops[i] !== undefined) return;
      const j = faces.findIndex((__, k) => tops[k] !== undefined && meets(i, k));
      if (j >= 0) tops[i] = tops[j];
    });
  }
  if (tops.some((t) => t === undefined)) return null;
  const group = faces.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  faces.forEach((_, i) => faces.forEach((__, j) => {
    if (j > i && Math.abs(tops[i]! - tops[j]!) <= REGION_TOP_TOL_M && meets(i, j)) group[root(j)] = root(i);
  }));
  const roots = [...new Set(faces.map((_, i) => root(i)))];
  if (roots.length < 2) return null;
  return roots.flatMap((g) => {
    const members = faces.filter((_, i) => root(i) === g).map(asPolygon);
    // The height the walls stand at now, with the floor zone under a room.
    return ringsOf(robustClipping('union', members[0], ...members.slice(1)))
      .map((ring) => ({ ring, top: tops[g]! + (rooms.some((r) => isPointInPolygon2D(pointInsidePolygon(ring), r)) ? zone ?? 0 : 0) }));
  });
}

/** A part of a storey open to the sky smaller than this (m²), once `ROUNDING_M` is taken off each side, is a sliver the cuts leave along a wall, not a part. */
const ROOFLESS_PART_MIN_M2 = 1;

const facesUp = (e: Element) => (e.coordinates?.length ?? 0) >= 3 && typeof (e as { pitch?: unknown }).pitch === 'number'
  && pitchFacing((e as { pitch: number }).pitch) === 'up';

/** Whether an element belongs to a bay, a conservatory (their roofs too) or a dormer: it covers that part, not the storey. */
export function coversOwnPartOnly(e: Element): boolean {
  const tag = getHemieBundle(e);
  return (!!tag && (tag.kind !== 'roof' || !!tag.part)) || !!e.extra_json?.dormer_bundle;
}

/** Whether an element is a roof, flat roof or ceiling over storey `z`: on a level above it, or on it but not its internal floor. */
export const topOver = (elements: Element[], z: number) => (e: Element): boolean => facesUp(e)
  && (level(e) ?? -Infinity) >= (isInternalFloorElement(e, elements) ? z + 1 : z);

/**
 * The one rule for what no roof covers: the pieces of `ring` on storey `z` left once the storey above (`above`) and the
 * plan of every roof, flat roof and ceiling over the storey (on a level above it, as the Roof tool draws them, or a roof
 * drawn by hand on the storey itself, but not its internal floor) are cut from it, and its courtyards, the largest first.
 * A courtyard has no floor (`courtyardRings`): a room with a floor and no roof is left. A cut that fails throws (`clipOr`).
 */
function unroofedPieces(elements: Element[], z: number, above: P[][], ring: P[]): Array<{ ring: P[]; area: number }> {
  const covers = [...[...above, ...elements.filter(topOver(elements, z)).map((e) => e.coordinates)].map(asPolygon),
  ...courtyardRings(elements, z).map((yard): Polygon => [yard])];
  return (covers.length ? robustClipping('difference', asPolygon(ring), ...covers) : robustClipping('union', asPolygon(ring))).flatMap((poly) => {
    // Its outline, then its holes: a roof inside the outline leaves the strip round it.
    const [outer, ...holes] = ringsOf(poly.map((r) => [r]));
    const area = planAreaOf(outer!) - holes.reduce((sum, hole) => sum + planAreaOf(hole), 0);
    const around = [outer!, ...holes].reduce((sum, r) => sum + r.reduce((m, a, i) => m + dist(a, r[(i + 1) % r.length]!), 0), 0);
    // ponytail: area less rounding × perimeter stands for an inward buffer; exact for a strip, close for any other piece.
    // A strip on average (twice its area over its perimeter) no wider than a wall is a roof drawn to the wall's other face.
    return area - ROUNDING_M * around >= ROOFLESS_PART_MIN_M2 && (2 * area) / around > FLOOR_REACH_M ? [{ ring: outer!, area }] : [];
  }).sort((x, y) => y.area - x.area);
}

/**
 * The parts of storey `z` at their own wall height (`wallTopRegions`; each outline of a storey at one height) that nothing
 * covers, or covers in part (`unroofedPieces`). Each as its own envelope walls (both ends and the middle on its outline, on
 * no other part's), a point in its largest open piece, and `open`, the open area (m²) where the rest of it is covered. A
 * roof fitted over one part covers only that part (`storeyOutline`), so the run would send the others with no top. A
 * model with no roof at all is left to the converter's one notice (builder.rs `note_house_without_roof`).
 */
export function rooflessParts(elements: Element[], z: number): Array<{ walls: Element[]; at: P; open?: number }> {
  if (!elements.some(facesUp)) return [];
  const cuts: ZoneCuts = { failed: false };
  return clipOr(() => {
    const above = storeyRings(elements, z + 1, cuts);
    const rings = storeyRings(elements, z, cuts);
    // A storey above that is over none of this one: the floors are drawn side by side, so the plan does not say what is over it.
    if (above.length && !ringsOf(robustClipping('intersection', rings.map(asPolygon), above.map(asPolygon))).some((r) => planAreaOf(r) > FLOOR_OVERLAP_M2)) return [];
    const regions = wallTopRegions(elements, z, above) ?? rings.map((ring) => ({ ring }));
    const walls = elements.filter((e) => isWall(e) && ENVELOPE_WALL_TYPES.has(e.type) && level(e) === z);
    const on = (q: P, ring: P[]) => distToRing(q, ring) < 0.05;
    const mid = (w: Element) => ({ x: (w.coordinates[0]!.x + w.coordinates[1]!.x) / 2, y: (w.coordinates[0]!.y + w.coordinates[1]!.y) / 2 });
    return regions.flatMap(({ ring }) => {
      const open = unroofedPieces(elements, z, above, ring);
      const own = walls.filter((w) => [w.coordinates[0]!, w.coordinates[1]!, mid(w)].every((q) => on(q, ring))
        && !regions.some((o) => o.ring !== ring && on(mid(w), o.ring)));
      const area = open.reduce((sum, piece) => sum + piece.area, 0);
      return open.length && own.length
        ? [{ walls: own, at: pointInsidePolygon(open[0]!.ring), ...(planAreaOf(ring) - area >= ROOFLESS_PART_MIN_M2 ? { open: area } : {}) }] : [];
    });
  }, (failure) => {
    // The part is not read; the Roof tool names the cut it cannot make there (`STOREY_OUTLINE_CUT_PROBLEM`).
    console.warn('[Roof] The roofless-part cut failed:', failure);
    return [];
  });
}

/** A sloped plane's height over a plan point. */
const planeHeight = ({ foot, up, base, pitch }: Pick<HouseSlope, 'foot' | 'up' | 'base' | 'pitch'>, q: P) =>
  base + ((q.x - foot.x) * up.x + (q.y - foot.y) * up.y) * Math.tan((pitch * Math.PI) / 180);

/**
 * The roofs over the storey `z` part extends, as its roof runs on into them (`intoHouseRoof`): the
 * slopes of a fitted house roof part or hand-drawn planes (not a part's roof) and the flat roofs, on
 * the storey above, that `over` keeps; heights above `eaves`.
 */
function houseRoofOver(elements: Element[], z: number, eaves: number, over: (e: Element) => boolean): Pick<StoreyOutline, 'houseRoof' | 'houseFlat'> {
  const at = (q: P) => ({ x: q.x, y: q.y });
  const planes = elements.filter((e) => {
    const pitch = (e as { pitch?: number }).pitch ?? 0;
    return !coversOwnPartOnly(e) && isRoofPlane(e)
      && (e.coordinates?.length ?? 0) >= 3 && level(e) === z + 1 && pitch >= 0 && pitchFacing(pitch) === 'up'
      // A roof that states no base gives no plane to meet.
      && typeof (e as { base_height?: unknown }).base_height === 'number' && over(e);
  });
  const baseOf = (e: Element) => (e as { base_height: number }).base_height;
  const footless = (e: Element) => e.extra_json?.[SLOPE_PITCH_AXIS_EXTRA_JSON_KEY] === 'orientation';
  const planeOf = (e: Element) => roofPlaneOf({ coordinates: e.coordinates, pitch: (e as { pitch: number }).pitch, base_height: baseOf(e) });
  // A run-on of a fitted roof has no level edge to rise from (`footless`): it lies in the plane of its roof's slope that
  // faces the same way and passes through its lowest corner.
  const slopePlane = (e: Element) => {
    const own = e as { pitch: number; orientation360?: number };
    const like = footless(e) ? elements.flatMap((m) => {
      const it = m as { pitch?: number; orientation360?: number };
      if (m.id === e.id || footless(m) || getHemieBundle(m)?.bundle_id !== getHemieBundle(e)?.bundle_id || !getHemieBundle(e) || (m.coordinates?.length ?? 0) < 3
        || it.pitch !== own.pitch || it.orientation360 !== own.orientation360) return [];
      const plane = planeOf(m);
      const low = Math.min(...e.coordinates.map((q) => planeHeight(plane, q)));
      return Math.abs(low - baseOf(e)) <= 0.03 ? [plane] : [];
    })[0] : undefined;
    return like ?? planeOf(e);
  };
  const houseRoof = planes.flatMap((e): HouseSlope[] => {
    const pitch = (e as { pitch?: number }).pitch ?? 0;
    if (!(pitch > 0)) return [];
    const plane = slopePlane(e);
    const cold = isColdRoofPlane(e, elements);
    return [{ ring: e.coordinates.map(at), foot: plane.foot, up: plane.up, base: plane.base - eaves, pitch, cold }];
  });
  const houseFlat = planes.flatMap((e) => ((e as { pitch?: number }).pitch === 0 ? [{ ring: e.coordinates.map(at), base: baseOf(e) - eaves }] : []));
  return { ...(houseRoof.length ? { houseRoof } : {}), ...(houseFlat.length ? { houseFlat } : {}) };
}

/** How far from an edge's ends a stepped wall's top is read for the eaves (m, `eavesWallTops`). */
const STEP_CLEAR_M = 0.05;

/**
 * The tops of the walls a roof's eaves sit on (`eavesWalls`), one for each of the roof's edges along
 * a wall, with the edge's length along it. A wall Vulcan stepped for the floor zone gives the top
 * along the edge, short of its ends by `STEP_CLEAR_M` (the middle of an edge shorter than twice
 * that), so a step where a storey above starts beside the edge does not count. A wall whose step the
 * roof's edges along it cross together (a room in this roof over part of it) is `stepped`. A wall that
 * states no base or no height gives no eaves (open gives a drawn wall its storey's base).
 */
function eavesWallTops(walls: Element[], edges: OutlineEdge[]): Array<{ value: number; length: number; stepped: boolean }> {
  const named = eavesWalls(edges);
  const own = edges.filter((e) => e.fixed !== 'abuts');
  const sitOn = own.length ? own : edges;
  return walls.flatMap((w) => {
    const { base_height: base, height } = w as { base_height?: unknown; height?: unknown };
    const face = isFloorZoneFace(w);
    if (!named.has(w.name) || typeof base !== 'number' || (!face && typeof height !== 'number')) return [];
    const [p, q] = w.coordinates;
    const length = dist(p!, q!);
    if (!(length > 0)) return [];
    const at = (c: P) => Math.min(1, Math.max(0, ((c.x - p!.x) * (q!.x - p!.x) + (c.y - p!.y) * (q!.y - p!.y)) / (length * length)));
    const spans = sitOn.filter((e) => e.wall === w.name || e.inLine?.includes(w.name ?? ''))
      .map((e) => [Math.min(at(e.a), at(e.b)), Math.max(at(e.a), at(e.b))] as const).filter(([u0, u1]) => u1 > u0);
    if (!face) return spans.map(([u0, u1]) => ({ value: base + (height as number), length: (u1 - u0) * length, stepped: false }));
    const clear = STEP_CLEAR_M / length;
    const range = (u0: number, u1: number) => lineFaceTopRange(w, ...(u1 - u0 > 2 * clear ? [u0 + clear, u1 - clear] as const : [(u0 + u1) / 2, (u0 + u1) / 2] as const));
    // The roof's edges along the wall together cross its step: a room in this roof is over part of it.
    const all = range(Math.min(...spans.map(([u0]) => u0)), Math.max(...spans.map(([, u1]) => u1)));
    const stepped = all.high - all.low > 1e-6;
    return spans.map(([u0, u1]) => ({ value: base + range(u0, u1).high, length: (u1 - u0) * length, stepped }));
  });
}

/**
 * A roof's eaves: the top most of the length of its walls reaches (`mostCommonByLength`), so a wall
 * drawn taller or lower than the rest does not lift the roof off them. Where Vulcan stepped a wall
 * up under part of a room in this roof, the eaves are at the step, over the walls under the loft.
 */
function eavesOf(tops: ReadonlyArray<{ value: number; length: number; stepped: boolean }>): number {
  return tops.some((t) => t.stepped) ? roundToTwoDecimals(Math.max(0, ...tops.map((t) => t.value))) : mostCommonByLength(tops);
}

/** The eaves the rule before 15 December 2026 gave: the tallest of the walls' tops. */
const tallestEaves = (tops: ReadonlyArray<{ value: number }>): number => roundToTwoDecimals(Math.max(0, ...tops.map((t) => t.value)));

/** A part's footprint in plan: its walls end to end from the host wall back to it, and its storey. */
function partRing(elements: Element[], bundleId: string): { outline: StoreyOutline; level: number } | null {
  const members = getHemieBundleMembers(elements, bundleId);
  const anchor = members.find((m) => getHemieBundle(m)?.parameters);
  const tag = getHemieBundle(anchor);
  if (!anchor || !tag || tag.kind === 'roof') return null;
  const host = hemieBundleHost(anchor, elements);
  const p = hemieBundleParameters(anchor, elements) as { wallHeight?: number } | null;
  const walls = members.filter((m) => /-wall$/.test(getHemieBundle(m)!.role) && m.coordinates?.length === 2);
  if (!host || !p || walls.length < 2) return null;
  // The first wall starts where no other ends (on the host wall); each next starts where it ends.
  const key = (q: P) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`;
  const byStart = new Map(walls.map((w) => [key(w.coordinates[0]), w]));
  const ends = new Set(walls.map((w) => key(w.coordinates[1])));
  const chain = walls.filter((w) => !ends.has(key(w.coordinates[0]))).slice(0, 1);
  while (chain.length && chain.length < walls.length) {
    const next = byStart.get(key(chain[chain.length - 1].coordinates[1]));
    if (!next) return null;
    chain.push(next);
  }
  if (chain.length !== walls.length) return null;
  const at = (q: P) => ({ x: q.x, y: q.y });
  const edges: OutlineEdge[] = [
    ...chain.map((w) => ({ a: at(w.coordinates[0]), b: at(w.coordinates[1]), wall: w.name, fixed: null })),
    // Closed along the house wall: the roof meets it there, with no eaves.
    { a: at(chain[chain.length - 1].coordinates[1]), b: at(chain[0].coordinates[0]), wall: host.name, fixed: 'abuts' as const },
  ];
  // Counter-clockwise, as the fit draws it.
  const ccw = edges.reduce((sum, e) => sum + cross({ x: 0, y: 0 }, e.a, e.b), 0) > 0;
  const ordered = ccw ? edges : edges.reverse().map((e) => ({ ...e, a: e.b, b: e.a }));
  const height = typeof p.wallHeight === 'number' ? p.wallHeight : host.height;
  // eslint-disable-next-line no-restricted-syntax -- never 0: a bundle's host states its base (isHemieBundleHost).
  const eaves = roundToTwoDecimals((host.base_height ?? 0) + height);
  const z = level(anchor) ?? 0;
  // A bay's roof runs on into the house roof over its storey (on the storey above): a fitted house
  // roof part's slopes or hand-drawn planes, not another part's; a conservatory's roof stops at the
  // house wall.
  const house = tag.kind === 'bay' ? houseRoofOver(elements, z, eaves, () => true) : {};
  return { outline: { edges: ordered, eaves, part: tag.kind, roofName: `${tag.bundle_name ?? anchor.name} roof`, ...house }, level: z };
}

/**
 * The bay or conservatory whose footprint holds `at`, as the Roof tool's click finds it: of a stack of bays, the one on
 * `storey` or the one below (the roof storey), else the top one. Undefined when `at` is in none.
 */
export function partAt(elements: Element[], at: P, storey: number): { id: string; kind: string; level: number } | undefined {
  return elements.flatMap((e) => {
    const tag = getHemieBundle(e);
    const ring = tag && tag.kind !== 'roof' && tag.role === 'front-wall' ? partOutline(elements, tag.bundle_id)?.edges.map((q) => q.a) : undefined;
    return ring && isPointInPolygon2D(at, ring) ? [{ id: tag!.bundle_id, kind: tag!.kind, level: Math.floor(e.coordinates[0]?.z ?? 0) }] : [];
  }).sort((a, b) => Number(b.level === storey || b.level === storey - 1) - Number(a.level === storey || a.level === storey - 1) || b.level - a.level)[0];
}

/** A bay's or conservatory's footprint as a roof outline: its walls, and the house wall it abuts. Null when it is not a part. */
export function partOutline(elements: Element[], bundleId: string): StoreyOutline | null {
  return partRing(elements, bundleId)?.outline ?? null;
}

/** The outline a roof covers: its part's footprint, or its storey's outline around `at` with the edge types set on it (or why Vulcan cannot cut it). */
export function roofOutline(elements: Element[], p: Pick<RoofParameters, 'part' | 'level' | 'at'> & EdgeSettings): StoreyOutline | null | OutlineProblem {
  return p.part ? partOutline(elements, p.part) : outlineBy(outlineRule, elements, p);
}

/**
 * How an earlier version outlined the roof of a storey; today's rule is none of these. `jog`: a step under 0.3 m onto
 * the longer wall's line wherever it lands (before writer 31; every other rule too). `corner`: across a wall under
 * 0.3 m wherever the corner of the edges beside it lands (before writer 27; every rule but `jog` too). `step`: the line
 * before a step under 0.3 m (before writer 10). `joined`: one edge over walls in line whatever their types (before
 * writer 20; `step` too). `flats`: over the flat roofs beside it (before writer 5).
 */
interface OutlineRule { jog?: true; corner?: true; step?: true; joined?: true; flats?: true }
const OUTLINE_RULES: readonly OutlineRule[] = [{}, { jog: true }, ...([{}, { joined: true }, { step: true }, { flats: true }, { flats: true, joined: true }, { flats: true, step: true }] as OutlineRule[]).map((r) => ({ ...r, jog: true as const, corner: true as const }))];

/** The rule `roofOutline` reads: today's, but for a draw as an earlier version made it (`byRule`). */
let outlineRule: OutlineRule = {};

const outlineBy = (rule: OutlineRule, elements: Element[], p: Pick<RoofParameters, 'level' | 'at'> & EdgeSettings): StoreyOutline | null | OutlineProblem => storeyOutline(
  rule.flats ? elements.filter((e) => !isFlatRoofOver(e, p.level)) : elements, p.level, p.at, rule, rule.step || rule.joined ? 'joined' : p);

/** `read` with each roof outlined by `rule`. */
function byRule<T>(rule: OutlineRule, read: () => T): T {
  const was = outlineRule;
  outlineRule = rule;
  try {
    return read();
  } finally {
    outlineRule = was;
  }
}

/** Tests only: `draw` as a version with that outline rule made it, to build a model an earlier version saved. */
export const __drawByRuleForTests = <T>(rule: OutlineRule, draw: () => T): T => byRule(rule, draw);

/** The rule whose outline has the corners a saved roof was fitted to, today's first; null when they moved, or for a part's roof. Its eaves are not read: an open fix may be due for them. */
const savedRule = (elements: Element[], p: RoofParameters): OutlineRule | null => (p.part ? null
  : OUTLINE_RULES.find((rule) => !outlineMoved(outlineBy(rule, elements, p), { ...p, eaves: undefined })) ?? null);

/** The outline a saved roof was fitted to, by the rule it was drawn by; today's outline when its corners moved. The open fixes compare a saved roof with this one. */
export const outlineAsFitted = (elements: Element[], p: RoofParameters): StoreyOutline | null | OutlineProblem => byRule(savedRule(elements, p) ?? {}, () => roofOutline(elements, p));

/**
 * Roof parts an earlier version left off their storey: their walls and planes moved, turned or
 * mirrored, the point they were placed at not (`roofOnPlanAt` moves it now). Each goes to a point
 * inside its largest plane, only when that point and the middle of every plane lie over the storey
 * there, so an overhang is fine but a roof half over the house, or over no walls, stays as it is.
 * A plane of no area is not read. `names` lists them for the open notice.
 */
export function strandedRoofsOnOpen(elements: Element[]): { names: string[]; changed: Record<string, Element> } {
  const names: string[] = [];
  const changed: Record<string, Element> = {};
  for (const anchor of elements) {
    const tag = getHemieBundle(anchor);
    const p = tag?.kind === 'roof' ? roofParameters(anchor) : null;
    if (!tag || !p?.outline || p.part || roofOutline(elements, p)) continue;
    const planes = getHemieBundleMembers(elements, tag.bundle_id).filter((m) => (m.coordinates?.length ?? 0) >= 3 && planAreaOf(m.coordinates) > 1e-4);
    if (!planes.length) continue;
    const largest = planes.reduce((a, b) => (planAreaOf(b.coordinates) > planAreaOf(a.coordinates) ? b : a));
    const inside = pointInsidePolygon(largest.coordinates);
    const at = { x: roundToTwoDecimals(inside.x), y: roundToTwoDecimals(inside.y) };
    const outline = storeyOutline(elements, p.level, at);
    // An outline Vulcan cannot cut leaves the roof where it is: the roof editor names the problem (`roofPartFit`).
    const ring = outline && !('problem' in outline) ? outline.edges.map((e) => e.a) : undefined;
    if (!ring || !isPointInPolygon2D(at, ring) || !planes.every((m) => isPointInPolygon2D(polygonAreaCentroid(m.coordinates), ring))) continue;
    changed[anchor.id] = roofOnPlanAt(anchor, elements, at);
    names.push(tag.bundle_name ?? anchor.name);
  }
  return { names, changed };
}

/**
 * A roof part's anchor placed at `at` (where the point it was placed at went when its walls moved,
 * turned or were mirrored), with the outline of its storey there now, so it is still fitted to it.
 * Its outline stays as it was when no storey is there; its eaves stay (the walls moved in plan only).
 */
export function roofOnPlanAt(anchor: Element, elements: Element[], at: P): Element {
  const tag = getHemieBundle(anchor);
  const p = roofParameters(anchor);
  if (!tag || !p) return anchor;
  const outline = p.outline ? roofOutline(elements, { ...p, at }) : null;
  // An outline Vulcan cannot cut keeps the saved one, as no storey there does: the roof editor names the problem (`roofPartFit`).
  const parameters = { ...p, at, ...(outline && !('problem' in outline) ? { outline: outline.edges.map((e) => e.a) } : {}) };
  return { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters } } } as Element;
}

/**
 * A new roof over a part: a conservatory gets a lean-to with gable ends (its two sides, at the
 * house wall, are gables), a bay a hipped roof. Null when it is not a part.
 */
export function partRoofParameters(elements: Element[], bundleId: string): RoofParameters | null {
  const found = partRing(elements, bundleId);
  if (!found) return null;
  const { outline, level: z } = found;
  const n = outline.edges.length;
  const host = outline.edges.findIndex((e) => e.fixed === 'abuts');
  const sides = new Set([outline.edges[(host + 1) % n].wall, outline.edges[(host + n - 1) % n].wall]);
  const free = outline.edges.filter((e) => !e.fixed);
  const kind = getHemieBundleMembers(elements, bundleId).map((m) => getHemieBundle(m)!.kind)[0];
  // Two walls only: both are sides, and a roof needs eaves somewhere, so it is hipped.
  const leanTo = kind === 'conservatory' && free.some((e) => !sides.has(e.wall));
  return {
    level: z,
    at: pointInsidePolygon(outline.edges.map((e) => e.a)),
    part: bundleId,
    ...(leanTo ? { edges: Object.fromEntries(free.map((e) => [e.wall, sides.has(e.wall) ? 'gable' as const : 'eaves' as const])) } : {}),
  };
}

/**
 * Where an element the editor adds goes (plant, outlets, appliances): on storey `storey` when it has
 * an outline, else on the lowest storey with walls at or above ground; at `near` when that is inside
 * the storey's outline, else at a point inside it. Null before any walls are drawn.
 */
export function lowestStoreyPoint(elements: Element[], near: P, storey?: number): (P & { z: number }) | null {
  const levels = [...new Set(elements.flatMap((e) => (isWall(e) ? [level(e)] : [])))]
    .filter((z): z is number => z !== undefined)
    // The ground storey and up first: plant goes in a basement only when there is nothing above it.
    .sort((a, b) => Number(b === storey) - Number(a === storey) || Number(a < 0) - Number(b < 0) || a - b);
  // Where the walls cannot be joined each room is its own ring, and a point inside one is still inside the storey.
  const lowest = levels.map((z) => ({ z, rings: storeyRings(elements, z) })).find((candidate) => candidate.rings.length > 0);
  if (!lowest) return null;
  const { z, rings } = lowest;
  if (rings.some((r) => isPointInPolygon2D(near, r))) return { ...near, z };
  const largest = rings.reduce((best, r) => (planAreaOf(r) > planAreaOf(best) ? r : best));
  return { ...pointInsidePolygon(largest), z };
}

/** Plan distance (m) a new point element keeps from another. */
const NEW_POINT_CLEARANCE_M = 0.5;

type Point3 = { x: number; y: number; z: number };

/**
 * Where a point element the editor adds goes, moved aside when another point element (a heat pump, a
 * tank) already stands there, so the two icons do not sit on one point. `storey`: inside the dwelling
 * (`lowestStoreyPoint`) on that storey, or its lowest when undefined. `null`: at `near` and beside it,
 * as for a heat source added beside its system (`besideOnStorey`).
 */
export function clearOfPoints(elements: Element[], addedId: string, near: Point3, storey: number | null | undefined): Point3 {
  const at = (p: { x: number; y: number }, z: number | undefined): Point3 | null =>
    storey === null ? { x: p.x, y: p.y, z: near.z } : lowestStoreyPoint(elements, { x: p.x, y: p.y }, z);
  const first = at(near, storey ?? undefined) ?? near;
  const points = elements.filter((e) => e.id !== addedId && e.coordinates?.length === 1);
  const taken = (p: { x: number; y: number; z: number }) => points.some((e) => {
    const [spot] = e.coordinates;
    return (spot.z ?? 0) === p.z && Math.hypot(spot.x - p.x, spot.y - p.y) < NEW_POINT_CLEARANCE_M;
  });
  if (!taken(first)) return first;
  const step = NEW_POINT_CLEARANCE_M * 1.2;
  const rings = storey === null ? storeyRings(elements, near.z).filter((r) => isPointInPolygon2D(near, r)) : [];
  for (const ring of [1, 2]) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const candidate = at({ x: first.x + dx * step * ring, y: first.y + dy * step * ring }, first.z);
      if (candidate && !taken(candidate) && (!rings.length || rings.some((r) => isPointInPolygon2D(candidate, r)))) return candidate;
    }
  }
  return first;
}

/**
 * The shape `offsets` draw beside `anchor` (a system's heat source, its radiator), on the side that keeps it on the
 * floor the anchor stands on: as asked, else turned to another side, else about a point inside that floor, made smaller
 * until it fits (its size is the editor's, not the user's). As asked when the anchor is outside every floor.
 */
export function besideOnStorey(elements: Element[], anchor: Point3, offsets: ReadonlyArray<P>): Point3[] {
  const turned = ([sx, sy, swap]: readonly [number, number, boolean]): Point3[] =>
    offsets.map(({ x, y }) => ({ x: anchor.x + sx * (swap ? y : x), y: anchor.y + sy * (swap ? x : y), z: anchor.z }));
  const sides = ([[1, 1, false], [-1, 1, false], [1, -1, false], [-1, -1, false], [1, 1, true], [1, -1, true], [-1, 1, true], [-1, -1, true]] as const).map(turned);
  const ring = storeyRings(elements, anchor.z).find((r) => isPointInPolygon2D(anchor, r));
  if (!ring) return sides[0]!;
  const edges = (shape: P[]) => shape.map((p, i) => [p, shape[(i + 1) % shape.length]!] as const);
  // Inside means each corner is and no side crosses the outline: a long side can cross an L's notch.
  const fits = (shape: Point3[]) => shape.every((p) => isPointInPolygon2D(p, ring)) && !edges(shape).some(([a, b]) =>
    edges(ring).some(([c, d]) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0));
  const beside = sides.find(fits);
  if (beside) return beside;
  const inside = pointInsidePolygon(ring);
  const middle = { x: offsets.reduce((sum, p) => sum + p.x, 0) / offsets.length, y: offsets.reduce((sum, p) => sum + p.y, 0) / offsets.length };
  const within = (scale: number) => offsets.map(({ x, y }) => ({ x: inside.x + (x - middle.x) * scale, y: inside.y + (y - middle.y) * scale, z: anchor.z }));
  return within([1, 0.5, 0.25, 0.125].find((scale) => fits(within(scale))) ?? 0.05);
}

/** Each edge's type: the user's, or the one set on the longer wall in line with it; else derived (party, or in line with one or with a wall it abuts: gable; under a wall above: abuts; else eaves). */
export function roofEdgeTypes(outline: Pick<StoreyOutline, 'edges'>, p: Pick<RoofParameters, 'edges'>): RoofEdgeType[] {
  return outline.edges.map((e) => (e.fixed === 'party' ? 'gable' : e.fixed === 'abuts' ? 'abuts' : p.edges?.[e.wall] ?? (e.follows === undefined ? undefined : p.edges?.[e.follows]) ?? (e.pastHouse ? 'gable' : 'eaves')));
}

/** The walls with a type of their own, or party walls (gables), that the roof does not draw: each is in line with another under one wing (`inOwnWings`), and the line has one type. */
const undrawnTypes = (outline: StoreyOutline, p: Pick<RoofParameters, 'edges'>): Array<{ walls: string[]; line: OutlineEdge; type: RoofEdgeType }> => {
  const types = roofEdgeTypes(outline, p);
  return outline.edges.flatMap((line, i) => {
    const walls = (line.pieces ?? []).filter((e) => (e.fixed === 'party' ? 'gable' : p.edges?.[e.wall] ?? types[i]) !== types[i]).map((e) => e.wall);
    return walls.length ? [{ walls, line, type: types[i]! }] : [];
  });
};

/** The roof editor's line for the types of walls in line that the roof does not draw (`undrawnTypes`). Null when each is drawn, or the roof's planes were drawn by hand. */
export function inLineTypesNote(outline: StoreyOutline, p: RoofParameters): string | null {
  const lines = p.flat || p.drawn ? [] : undrawnTypes(outline, p);
  return lines.length ? lines.map(({ walls, line, type }) => `${walls.join(' and ')} ${walls.length > 1 ? 'are' : 'is'} in line with ${line.wall}, so this roof draws them as one edge: ${type}.`).join(' ') : null;
}

/** An edge the roof editor offers a type for (`edgeChoices`): the outline edge it is on, the walls a pick sets, its type now, and the edge types a pick writes. */
interface EdgeChoice { edge: OutlineEdge; walls: string[]; index: number; type: RoofEdgeType; edges: Record<string, RoofEdgeType> }

/**
 * The edges the roof editor offers a type for, with what a pick of `next` writes: each wall in line by
 * itself where the fit can draw it so (`inOwnWings`), and a wall that took its type from the picked one
 * (`OutlineEdge.follows`) keeps the type it has; else the line as one edge, its walls one type (none to pick
 * where its longest wall is a party wall). `only`: the edges of this wall alone, as each line of walls costs an outline per wall.
 */
export function edgeChoices(elements: Element[], outline: StoreyOutline, p: RoofParameters, next: (type: RoofEdgeType, edge: OutlineEdge) => RoofEdgeType, only?: string): EdgeChoice[] {
  const walls = outline.edges.flatMap(wallEdges);
  const wallTypes = roofEdgeTypes({ edges: walls }, p);
  const types = roofEdgeTypes(outline, p);
  return outline.edges.flatMap((edge, index): EdgeChoice[] => {
    if (only !== undefined && !wallEdges(edge).some((e) => e.wall === only)) return [];
    const type = types[index]!;
    const keeping = (e: OutlineEdge) => Object.fromEntries(walls.flatMap((w, i) => (w.follows === e.wall && p.edges?.[w.wall] === undefined ? [[w.wall, wallTypes[i]!]] : [])));
    const alone = wallEdges(edge).map((e) => ({ edge: e, walls: [e.wall], index, type, edges: { ...p.edges, ...keeping(e), [e.wall]: next(type, e) } }));
    const line = (edge.pieces ?? []).filter((e) => !e.fixed);
    const apart = !edge.pieces || alone.every((c) => {
      if (c.edge.fixed) return true;
      const picked = { ...p, edges: c.edges };
      const now = roofOutline(elements, picked);
      if (!now || 'problem' in now) return false;
      return !undrawnTypes(now, picked).some((u) => u.line.pieces!.some((e) => line.some((f) => f.wall === e.wall)));
    });
    if (apart) return alone;
    if (edge.fixed) return [{ edge, walls: [], index, type, edges: { ...p.edges } }];
    return [{ edge, walls: line.map((e) => e.wall), index, type, edges: { ...p.edges, ...Object.fromEntries(line.map((e) => [e.wall, next(type, edge)])) } }];
  });
}

/** The pitch typed for an edge's slope, or for the longer wall in line with it. */
const edgePitchOf = (e: OutlineEdge, p: EdgeSettings) => p.edgePitch?.[e.wall] ?? (e.follows === undefined ? undefined : p.edgePitch?.[e.follows]);

/**
 * The pitch drawn: the one chosen; else Average, or a part's roof at its kind's default (a bay's
 * at HEM:EPC's bay pitch, a conservatory's at its roof pitch). `part`: the outline's part kind.
 */
export const roofPitchDegrees = (p: Pick<RoofParameters, 'pitchChoice'>, part: HemieBundleKind | undefined): number => (typeof p.pitchChoice === 'number'
  ? p.pitchChoice
  : p.pitchChoice === undefined && part ? (part === 'bay' ? BAY_DEFAULT_PITCH : CONSERVATORY_DEFAULT_PITCH)
    : PITCH_CATEGORY_DEGREES[p.pitchChoice ?? 'Average']);

const given = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const mansardDrawn = (p: RoofParameters): p is RoofParameters & { breakHeight: number; upperPitch: number } => !!p.mansard && given(p.breakHeight) && given(p.upperPitch);

// Common walls need their knee height: on a hipped roof the knee walls are the room's only walls.
const roomGiven = (p: Partial<RoofParameters>) => p.use === 'room' && !p.flat && given(p.maxCeilingHeight) && (p.roomWalls === 'set-in' ? given(p.roomWidth) : given(p.kneeWallHeight));

export interface RoofRoom {
  /** Where it runs: the whole roof, or one wing (`roomSpan`). */
  span: RoofSpan;
  /** Full width across the ridge and length along it (m), from the fit. */
  w: number;
  length: number;
  /** The room's own length along the ridge (m): Length, else the full length. */
  l: number;
  /** Loft beyond it (shorter than the roof, or under one wing): a wall to the loft at each end not at a gable (Room position), or open to the rest of the roof. */
  shorter: boolean;
  /** Where the room starts along the ridge, from the wing's end (m): its Room position. */
  from: number;
  /** HEM:EPC's measurements: width, max ceiling height, flat ceiling width, knee wall height. */
  wi: number;
  hv: number;
  wc: number;
  hw: number;
  /**
   * The room's pitch from them, and how far its slope sits above (below, when negative) one at
   * that pitch from the eaves. Above: the eaves rise. Below: the eaves stay on the storey's walls
   * and the void behind each knee wall runs straight from the eaves to its top, more gently.
   */
  pitch: number;
  shift: number;
  mono: boolean;
  /** Set-in walls, drawn: Set in with a width more than `ROOM_ROUNDING_M` narrower than the full width (`setInAsWide`). */
  setIn: boolean;
}

/**
 * Ours: rounding in a drawing of a room in the roof against its storey (m), a few centimetres. A
 * set-in room this much narrower than its full width or less is drawn with common walls, as wide as
 * the storey: a thinner strip of roof beside it is a width measured on other wall lines than the
 * plan, not a loft. The converter takes the same rule (`ROOM_ROUNDING`, `hemie.rs`).
 */
export const ROOM_ROUNDING_M = 0.05;

/** The line under Width when `setInAsWide`. */
export const ROOM_AS_WIDE_NOTE = 'This width is within 5 cm of the full width, so Vulcan draws the room as wide as the storey, with common walls.';

/** A set-in room whose Width is within `ROOM_ROUNDING_M` of the full width `w`: drawn as wide as the storey, with common walls. */
export const setInAsWide = (p: RoofParameters, w: number) =>
  p.roomWalls === 'set-in' && given(p.roomWidth) && p.roomWidth >= w - ROOM_ROUNDING_M && p.roomWidth <= w + 0.005;

/**
 * Where a room in the roof can run: its full width across the ridge, its length along it from
 * `lo`, and `ax`, the unit plan axis along the ridge. A wing's (`roofWings`) also has its range
 * across the ridge (on the axis a quarter turn left of `ax`) and the ends open to the rest of the
 * roof, where the room ends in a wall to the loft.
 */
export interface RoofSpan {
  w: number;
  length: number;
  ax: P;
  lo: number;
  across?: [number, number];
  open?: [boolean, boolean];
  /**
   * At each end open to wings across the ridge, the junctions: each stretch of this wing's plan on
   * another's. A junction at a slant (walls not quite square) is not square to the ridge, and a
   * room that runs to that end ends on it, not on the square line through the wing's furthest corner.
   */
  junctions?: [Array<[P, P]>, Array<[P, P]>];
  /** A wing's plan, with the slivers beside it. */
  plan?: P[][];
  /** The wing's own roof (`RoofFit.parts`): the room is under it, and another part's roof that stands over it is loft. */
  own?: RoofFitFace[];
  /** Each stretch of a wing along its ridge that another part joins the side of. */
  beside?: Array<[number, number]>;
}

/**
 * The main wing's full width across the ridge (the section, through the ridge's middle) and its
 * length along it. A wing's width in `roofWings` is its full extent across its ridge: on a
 * rectangular wing the two are one width; on a wing not quite square (a plan rounded to the
 * centimetre) they differ by a centimetre or two.
 */
export function roofSpan(fit: RoofFit): RoofSpan {
  const w = dist(fit.section.a, fit.section.b);
  const ax = { x: (fit.section.b.y - fit.section.a.y) / (w || 1), y: (fit.section.a.x - fit.section.b.x) / (w || 1) };
  const proj = fit.wings[0].map((q) => q.x * ax.x + q.y * ax.y);
  const [lo, hi] = [Math.min(...proj), Math.max(...proj)];
  return { w, length: hi - lo, ax, lo };
}

/** An outline edge runs along the ridge (a knee wall's or a mono roof's high wall), not across it (a gable's): `ANGLE_LIMITS` `along_ridge_deg`. */
export const runsAlongRidge = (span: { ax: P }, e: { a: P; b: P }) =>
  turnedWithin({ x: e.b.x - e.a.x, y: e.b.y - e.a.y }, span.ax, ANGLE_LIMITS.along_ridge_deg);

/**
 * How far two wings' junction edges may lie apart (m). The fit cuts a plan in its own frame, so on
 * a plan drawn at a bearing with walls not quite square the wings' edges at a junction differ by
 * a few millimetres.
 */
const JUNCTION_TOL_M = 0.05;

/** The stretches of `w`'s boundary that lie on `other`'s (two wings' junctions), the longest first. */
function sharedEdges(w: P[], other: P[]): Array<[P, P]> {
  return w.flatMap((a, i) => {
    const b = w[(i + 1) % w.length]!;
    const len = dist(a, b);
    const s = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len;
    const at = (t: number) => ({ x: a.x + (t / len) * (b.x - a.x), y: a.y + (t / len) * (b.y - a.y) });
    return other.flatMap((c, j): Array<[P, P]> => {
      const d = other[(j + 1) % other.length]!;
      if (Math.abs(cross(a, b, c)) / len > JUNCTION_TOL_M || Math.abs(cross(a, b, d)) / len > JUNCTION_TOL_M) return [];
      const [lo, hi] = [Math.max(0, Math.min(s(c), s(d))), Math.min(len, Math.max(s(c), s(d)))];
      return hi - lo > 0.05 ? [[at(lo), at(hi)]] : [];
    });
  }).sort((x, y) => dist(...y) - dist(...x));
}

/** The plan axis across a span's ridge, a quarter turn left of `ax`. */
const acrossAxis = (ax: P): P => ({ x: -ax.y, y: ax.x });
/** The plan point `s` along a span's ridge axis and `c` across it. */
export const spanPoint = (span: Pick<RoofSpan, 'ax'>, s: number, c: number): P => {
  const n = acrossAxis(span.ax);
  return { x: span.ax.x * s + n.x * c, y: span.ax.y * s + n.y * c };
};

/**
 * The wings of an L or T roof a room in the roof can sit under, one ridge each: each part of the house (`RoofFit.parts`)
 * along its own ridge, for all its length. A room is as long as its own part, whatever part joins its side: that part's
 * roof over it is loft (`roofPieces`). A part whose roof tops out at a point runs square to its junction with the part it
 * was reached from. Empty for a roof with one part. A sliver the fit cut beside a junction (a plan at a bearing, walls
 * not quite square) is no wing: it is the eaves of the part it joins.
 */
export function roofWings(fit: RoofFit): RoofSpan[] {
  const { parts } = fit;
  if (parts.length < 2) return [];
  // Every stretch two parts share, the longest first. A junction one part has the other has too: `JUNCTION_TOL_M` is read
  // off one part's edge, which can be off the shorter one's.
  const shared = parts.map(({ ring }, k) => parts.map((o, j): Array<[P, P]> => {
    if (j === k) return [];
    const edges = sharedEdges(ring, o.ring);
    return edges.length ? edges : sharedEdges(o.ring, ring);
  }));
  /** Part j stands more than the least loft off the junction line `s`: not a sliver. */
  const deep = (j: number, [a, b]: [P, P]) => Math.max(...parts[j]!.ring.map((q) => Math.abs(cross(a, b, q)) / dist(a, b))) > MIN_END_LOFT;
  // Each part's ridge: the main part's, then each other part's own; a part whose roof tops out at a point (hipped square)
  // runs square to its junction with the part it is reached from, outward by junction, whatever the order of the cut.
  const own = (j: number): P | undefined => {
    const ridge = parts[j]!.ridge;
    return ridge ? { x: (ridge.b.x - ridge.a.x) / dist(ridge.a, ridge.b), y: (ridge.b.y - ridge.a.y) / dist(ridge.a, ridge.b) } : undefined;
  };
  const [main, mine] = [roofSpan(fit).ax, own(0)];
  const axes: Array<P | undefined> = parts.map((_, j) => (j === 0 && (!mine || nearerLine(mine, main)) ? main : own(j)));
  for (const queue = parts.map((_, j) => j).filter((j) => axes[j]); queue.length;) {
    const r = queue.shift()!;
    shared[r]!.forEach((s, j) => {
      if (!s.length || axes[j]) return;
      const [a, b] = shared[j]![r]![0]!;
      axes[j] = { x: -(b.y - a.y) / dist(a, b), y: (b.x - a.x) / dist(a, b) };
      queue.push(j);
    });
  }
  // The part each sliver joins on its longest side, through other slivers (a front wall in three pieces).
  const sides = shared.map((row) => row.flatMap((s, m) => (s.length ? [{ s: s[0]!, m }] : [])).sort((x, y) => dist(...y.s) - dist(...x.s)));
  const joins = sides.map((row, j) => {
    const seen = [j];
    let at = j;
    while (sides[at]![0] && !deep(at, sides[at]![0]!.s)) {
      const next = sides[at]!.find(({ m }) => !seen.includes(m));
      if (!next) return j;
      seen.push(at = next.m);
    }
    return at;
  });
  return parts.flatMap(({ ring, faces }, k): RoofSpan[] => {
    const ax = axes[k];
    if (!ax || joins[k] !== k) return [];
    const n = acrossAxis(ax);
    const along = (q: P) => q.x * ax.x + q.y * ax.y;
    const wide = ring.map((q) => q.x * n.x + q.y * n.y);
    const [lo, hi] = [Math.min(...ring.map(along)), Math.max(...ring.map(along))];
    if (hi - lo <= MIN_END_LOFT) return [];
    // A junction across the ridge opens the end it is at: a wall at a slant puts its corners apart along the ridge, so by
    // its middle.
    const across = (j: number) => shared[k]![j]!.filter(([a, b]) => !runsAlongRidge({ ax }, { a, b }));
    const ends = parts.flatMap((_, j) => across(j));
    const junctions = ([0, 1] as const).map((end) => ends.filter(([a, b]) => ((along(a) + along(b)) / 2 < (lo + hi) / 2) === (end === 0)));
    // A sliver beside it is the part's own eaves: the room runs on to them.
    const plan = [ring, ...parts.flatMap((o, j) => (j !== k && joins[j] === k && !across(j).length ? [o.ring] : []))];
    const acr = plan.flat().map((q) => q.x * n.x + q.y * n.y);
    return [{
      w: Math.max(...wide) - Math.min(...wide), length: hi - lo, ax, lo, across: [Math.min(...acr), Math.max(...acr)], open: [junctions[0]!.length > 0, junctions[1]!.length > 0],
      ...(ends.length ? { junctions: [junctions[0]!, junctions[1]!] as [Array<[P, P]>, Array<[P, P]>] } : {}),
      plan, own: faces,
      beside: parts.flatMap((o, j) => {
        const side = shared[k]![j]![0];
        // Of two parts, the later in the cut joins the earlier's side: the main part comes first.
        const joinsSide = j > k && side && deep(j, side) && !across(j).length;
        return joinsSide ? [[Math.min(...o.ring.map(along)), Math.max(...o.ring.map(along))] as [number, number]] : [];
      }),
    }];
  });
}

/**
 * The stretches of a wing (`roofWings`) beside the parts that join its sides, each a choice of its own in Room over: a
 * room built over one arm of a T only. An earlier editor offered these stretches as wings, so a saved room can be on each
 * (`roomArmsOnOpen`). Empty where no part joins its side. The room there ends in a wall to the loft at
 * the part, and its length follows the drawing.
 */
export function roofArms(wing: RoofSpan): RoofSpan[] {
  const [lo, hi] = [wing.lo, wing.lo + wing.length];
  let free: Array<[number, number]> = [[lo, hi]];
  for (const [a, b] of wing.beside ?? []) free = free.flatMap(([x, y]) => [[x, Math.min(y, a)] as [number, number], [Math.max(x, b), y] as [number, number]].filter(([p, q]) => q > p));
  return free.filter(([x, y]) => y - x > MIN_END_LOFT && y - x < wing.length - MIN_END_LOFT).map(([x, y]) => ({
    ...wing, lo: x, length: y - x, open: [x > lo || wing.open![0], y < hi || wing.open![1]],
    ...(wing.junctions ? { junctions: [x > lo ? [] : wing.junctions[0], y < hi ? [] : wing.junctions[1]] } : {}),
  }));
}

/** The outline edges across a wing's ridge at its closed ends, and those along its sides. */
function wingEdges(outline: StoreyOutline, span: RoofSpan): { ends: OutlineEdge[]; sides: OutlineEdge[] } {
  const [c0, c1] = span.across!;
  const along = (q: P) => q.x * span.ax.x + q.y * span.ax.y;
  const acr = (q: P) => q.x * -span.ax.y + q.y * span.ax.x;
  const mid = (e: OutlineEdge) => ({ x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 });
  const named = outline.edges.filter((e) => e.wall);
  const ends = named.filter((e) => {
    if (runsAlongRidge(span, e)) return false;
    const [s, c] = [along(mid(e)) - span.lo, acr(mid(e))];
    const end = ([0, 1] as const).find((k) => Math.abs(s - k * span.length) < LINE_TOL_M);
    return end !== undefined && !span.open![end] && c > c0 - LINE_TOL_M && c < c1 + LINE_TOL_M;
  });
  const sides = named.filter((e) => {
    if (!runsAlongRidge(span, e)) return false;
    const c = acr(mid(e));
    const [a, b] = [along(e.a), along(e.b)].sort((x, y) => x - y);
    return (Math.abs(c - c0) < LINE_TOL_M || Math.abs(c - c1) < LINE_TOL_M) && Math.min(b, span.lo + span.length) - Math.max(a, span.lo) > LINE_TOL_M;
  });
  return { ends, sides };
}

/** Whether an outline edge's midpoint lies in a wing's plan (its free span along the ridge, its width across). */
function inWing(span: RoofSpan, e: Pick<OutlineEdge, 'a' | 'b'>): boolean {
  const m = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
  const s = m.x * span.ax.x + m.y * span.ax.y - span.lo;
  const c = m.x * -span.ax.y + m.y * span.ax.x;
  return s > -LINE_TOL_M && s < span.length + LINE_TOL_M && c > span.across![0] - LINE_TOL_M && c < span.across![1] + LINE_TOL_M;
}

/** The wings `name` picks: those with it at a closed end; else along a side; else any of its walls (its midpoint in the wing). */
const wingsNamed = (outline: StoreyOutline, wings: RoofSpan[], name: string) => {
  const ends = wings.filter((w) => wingEdges(outline, w).ends.some((e) => e.wall === name));
  if (ends.length) return ends;
  const sides = wings.filter((w) => wingEdges(outline, w).sides.some((e) => e.wall === name));
  if (sides.length) return sides;
  return wings.filter((w) => outline.edges.some((e) => e.wall === name && inWing(w, e)));
};

/**
 * The outline edge's wall a wall name stands for: the name itself, or, for a wall along an edge
 * named by a longer wall (`OutlineEdge.inLine`), that edge's wall. Room over and Room position
 * then name the edge by any wall along it.
 */
export function outlineWallName(outline: StoreyOutline, name: string): string {
  if (outline.edges.some((e) => e.wall === name)) return name;
  return outline.edges.find((e) => e.inLine?.includes(name))?.wall ?? name;
}

/** The wall that names a wing (`roomWing`): one at a closed end, else one along a side that names no other wing; null when none does. */
export function wingWall(outline: StoreyOutline, wings: RoofSpan[], span: RoofSpan): string | null {
  const { ends, sides } = wingEdges(outline, span);
  return [...ends, ...sides].map((e) => e.wall).find((name) => wingsNamed(outline, wings, name).length === 1 && wingsNamed(outline, wings, name)[0] === span) ?? null;
}

/** The one wing at a plan point, with the wall that names it; null when no one wing is there or no wall names it. */
function wingAt(outline: StoreyOutline, wings: RoofSpan[], at: P): { span: RoofSpan; wall: string } | null {
  const there = wings.filter((w) => inWing(w, { a: at, b: at }));
  const wall = there.length === 1 ? wingWall(outline, wings, there[0]!) : null;
  return wall ? { span: there[0]!, wall } : null;
}

/** The plan area a wing (`roofWings`) and a convex ring share: its plan (`RoofSpan.plan`) over its free span. */
function wingShare(span: RoofSpan, ring: P[]): number {
  const along = (q: P) => q.x * span.ax.x + q.y * span.ax.y;
  const edges = ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);
  // Inside a counter-clockwise ring is left of each edge; `clip` keeps where its function is at most 0.
  const turn = Math.sign(ring.reduce((s, q, j) => s + cross({ x: 0, y: 0 }, q, ring[(j + 1) % ring.length]!), 0)) || 1;
  return span.plan!.reduce((sum, piece) => {
    let cut = clip(clip(piece, (q) => span.lo - along(q)), (q) => along(q) - span.lo - span.length);
    for (const [a, b] of edges) if (cut.length >= 3) cut = clip(cut, (q) => -turn * cross(a, b, q));
    return sum + (cut.length >= 3 ? planAreaOf(cut) : 0);
  }, 0);
}

/**
 * How Vulcan picked the wing of a room an outside tool saved at a point (`roomAt`, `roomOverFromPoint`): `point`, the one wing there; `most`, the wing
 * that holds most of the room, or `largest`; `skipped`, a wing ranked before it where the room does not fit; `cutWidth`,
 * the set-in width it cut to the wing's. `label`: the wing's Room over label (`roofWingLabels`).
 */
export type RoomWingPick = Readonly<{ chose: 'point' | 'most' | 'largest'; skipped: boolean; label: string; cutWidth?: number }>;

/** A room with these parameters draws, at the length its floor area gives (`fitRoomToFloor`): the fit and the room take them, and the room has a floor under a slope (`emptyRoomProblem`). */
function roomDraws(outline: StoreyOutline, parameters: RoofParameters): boolean {
  const q = fitRoomToFloor(outline, parameters);
  const fit = fitRoofPart(outline, q);
  if ('problem' in fit) return false;
  const room = roofRoom(outline, q, fit);
  return !!room && !('problem' in room) && roofPieces(fit, room).some((piece) => piece.kind === 'slope');
}

/**
 * A room an outside tool saved at a point (`roomAt`, the address estimate's), as Room over names it from here on: the
 * one wing at the point. Else (no one wing is there) Vulcan picks among the wings a wall names (`wingWall`) where the
 * room draws (`roomDraws`): the wing that holds the largest part of the room the file means, a rectangle along the main
 * ridge centred on the point, its width (a set-in width, else the main wing's) by the length that holds its floor area
 * (`most`); else the largest wing by plan area (`largest`). With none where it draws, the first of them, whose draw
 * says why. A set-in width more than the wing's is cut to it. `pick`: Vulcan picked or cut, so the open shows it (`RoomCheck`
 * `wing`); `offset` names the wing as Room over does. Parameters with no point come back as they are, and with no wing a
 * wall names, with the point.
 */
export function roomOverFromPoint(outline: StoreyOutline, parameters: RoofParameters, offset: number): { p: RoofParameters; pick?: RoomWingPick } {
  const { roomAt, ...p } = parameters;
  if (!roomAt) return { p: parameters };
  if (p.use !== 'room' || p.roomWing !== undefined) return { p };
  const fit = fitRoofPart(outline, { ...p, use: 'loft' });
  if ('problem' in fit) return { p: parameters };
  const wings = roofWings(fit);
  if (!wings.length) return { p };
  // The room over a wing: one set in wider than it is cut to it, and its flat ceiling is as much narrower (at the least, none).
  const onWing = (span: RoofSpan, roomWing: string): { q: RoofParameters; cutWidth?: number } => {
    const q = { ...p, roomWing };
    if (p.roomWalls !== 'set-in' || !given(p.roomWidth) || p.roomWidth <= span.w + 0.005) return { q };
    const cutWidth = Math.floor(span.w * 100) / 100;
    return { q: { ...q, roomWidth: cutWidth, ...(given(p.ceilingWidth) ? { ceilingWidth: Math.max(0, roundToTwoDecimals(p.ceilingWidth - p.roomWidth + cutWidth)) } : {}) }, cutWidth };
  };
  const labels = roofWingLabels(wings, offset);
  const one = wingAt(outline, wings, roomAt);
  if (one) {
    const { q, cutWidth } = onWing(one.span, one.wall);
    return { p: q, ...(cutWidth === undefined ? {} : { pick: { chose: 'point', skipped: false, label: labels[wings.indexOf(one.span)]!, cutWidth } }) };
  }
  const main = roofSpan(fit);
  const w = p.roomWalls === 'set-in' && given(p.roomWidth) && p.roomWidth > 0 ? p.roomWidth : main.w;
  const l = given(p.roomFloor) && p.roomFloor > 0 ? p.roomFloor / w : given(p.roomLength) ? p.roomLength : main.length;
  const n = acrossAxis(main.ax);
  const [s, c] = [roomAt.x * main.ax.x + roomAt.y * main.ax.y, roomAt.x * n.x + roomAt.y * n.y];
  const meant = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => spanPoint(main, s + (i! * l) / 2, c + (j! * w) / 2));
  const ranked = wings.flatMap((span, i) => {
    const wall = wingWall(outline, wings, span);
    if (!wall) return [];
    return [{ ...onWing(span, wall), label: labels[i]!, share: wingShare(span, meant), size: span.length * span.w }];
  }).sort((x, y) => y.share - x.share || y.size - x.size);
  const best = ranked.find((wing) => roomDraws(outline, wing.q)) ?? ranked[0];
  if (!best) return { p: parameters };
  const pick = { chose: best.share > 0.01 ? 'most' as const : 'largest' as const, skipped: best !== ranked[0], label: best.label };
  return { p: best.q, pick: best.cutWidth === undefined ? pick : { ...pick, cutWidth: best.cutWidth } };
}

/**
 * Where the room runs: under the whole roof, or under the wing `roomWing` names or, with none named,
 * the one its point puts it under (`roomOverFromPoint`). A problem when no one wing has that wall now (the outline, the
 * junction or the wall changed), or no wall names a wing at all: never another wing, nor the whole roof.
 */
export function roomSpan(outline: StoreyOutline, fit: RoofFit, p: Pick<RoofParameters, 'roomWing' | 'roomArm'> | RoofParameters): RoofSpan | { problem: string } {
  const atPoint = p.roomWing === undefined && 'roomAt' in p && p.roomAt && roofWings(fit).length > 0;
  // Only a roof whose draw failed keeps its point (`roofPartRoomFit` names the wing), so only its editor pays this on each render.
  const roomWing = atPoint ? roomOverFromPoint(outline, p, 0).p.roomWing : p.roomWing;
  if (roomWing === undefined) return atPoint ? { problem: `The room is not under one wing of this roof. Set ${ROOM_FIELD_LABELS.roomWing}.` } : roofSpan(fit);
  const wings = roofWings(fit);
  const named = wingsNamed(outline, p.roomArm ? wings.flatMap(roofArms) : wings, outlineWallName(outline, roomWing));
  return named.length === 1 ? named[0] : { problem: `Room over names ${roomWing}, which does not close one wing of this roof now. Set Room over again.` };
}

/** The way a wing runs from the rest of the roof (degrees from north); null for one open at both ends. */
export function wingFaces(span: RoofSpan, offset: number): number | null {
  const [o0, o1] = span.open ?? [false, false];
  if (o0 === o1) return null;
  // Away from the open end.
  return wayFaces(o0 ? span.ax : { x: -span.ax.x, y: -span.ax.y }, offset);
}
/** A plan direction as degrees from north: the way the right side of an edge square to it faces. */
const wayFaces = (v: P, offset: number): number => orientation360SlopedFromFirstEdge(0, 0, -v.y, v.x, offset) ?? 0;

/** The roof across a wing at its middle, as `RoofFit.section.points`: s across from its first side. */
export function wingSection(fit: RoofFit, span: RoofSpan): Array<{ s: number; z: number }> {
  const [c0, c1] = span.across!;
  const mid = span.lo + span.length / 2;
  return roofProfileAlong(fit.faces, spanPoint(span, mid, c0), spanPoint(span, mid, c1)).map((q) => ({ s: q.t * span.w, z: q.h }));
}

/**
 * The roof over a room slopes one way (`RoofRoom.mono`): no slope over the room faces away from its
 * ridge slope, the largest of the way that, with the way opposite, has the most area. Away is more
 * than `ANGLE_LIMITS` `slope_away_deg`: 135° and the drawing's rounding, so a part
 * turned 45° slopes the room's way at every bearing. A lean-to's hip ends face sideways and its
 * stepped eaves face the same way, so it slopes one way; a roof with slopes on two sides of a ridge
 * does not. A room over a wing is under the wing's own roof (`RoofSpan.own`: another part's over it is loft), and its
 * ridge slope is the largest that falls across the wing, however large a hip at its end is. `region` is the room's plan
 * (`roomRegion`). The draw writes the answer on the roof's
 * anchor (`room_slopes`), and the converter sends a roof part's room as it says (`hemie.rs`
 * `room_in_roof`); it tests a room drawn by hand the same way.
 */
export function slopesOneWay(fit: RoofFit, region: P[], wing?: RoofSpan): boolean {
  // A part with no eaves has no roof of its own: the room is under the whole one.
  const own = wing?.own?.length ? wing.own : undefined;
  const planes = (own ?? fit.faces).flatMap((f) => {
    if (!(f.pitch > 0)) return [];
    const plan = ringsOf(robustClipping('intersection', asPolygon(f.ring), asPolygon(region))).reduce((sum, ring) => sum + planAreaOf(ring), 0);
    // Down the slope: against the face's own rise (a gabled part's side slope has no eaves wall of its own).
    const z = facePlane(f.ring);
    const up = { x: z({ x: 1, y: 0 }) - z({ x: 0, y: 0 }), y: z({ x: 0, y: 1 }) - z({ x: 0, y: 0 }) };
    const len = Math.hypot(up.x, up.y);
    return plan > 1e-4 && len > 0 ? [{ way: { x: -up.x / len, y: -up.y / len }, area: plan / Math.cos((f.pitch * Math.PI) / 180) }] : [];
  });
  return slopesOneWayOf(planes, own && acrossAxis(wing!.ax));
}

/**
 * `slopesOneWay` for the planes over the room: each one's way down the slope and its area. The converter's
 * `slopes_two_ways` gives the opposite for a room drawn by hand (`angle_limits.json` holds cases both read). `across`: the
 * way across the room's wing, which a room drawn by hand does not have. The ridge slope is then the one with the most area
 * that falls across it.
 */
export function slopesOneWayOf(planes: Array<{ way: P; area: number }>, across?: P): boolean {
  if (!planes.length) return false;
  const dot = (a: P, b: P) => a.x * b.x + a.y * b.y;
  const away = (ridge: { way: P }) => planes.some((m) => dot(m.way, ridge.way) < AWAY_COS);
  if (across) {
    const falls = (m: { way: P; area: number }) => m.area * Math.abs(dot(m.way, across));
    return !away(planes.reduce((best, m) => (falls(m) > falls(best) ? m : best)));
  }
  // The area of the planes nearer plane k's way or the way opposite than 45° (`nearerLine`), and how many.
  const pair = planes.map((k) => planes.filter((m) => nearerLine(m.way, k.way)).reduce(([area, n], m) => [area + m.area, n + 1], [0, 0]));
  // The ways within their planes' rounding (each area is saved to 0.01 m²) of the most: the larger plane of them, the last of equal ones.
  const top = pair.reduce((t, q) => (q[0] > t[0] ? q : t));
  const near = planes.map((_, k) => k).filter((k) => top[0] - pair[k]![0] <= 0.005 * (top[1] + pair[k]![1]));
  const ridge = planes[near.reduce((best, k) => (planes[k]!.area >= planes[best]!.area ? k : best))]!;
  return !away(ridge);
}

/** A slope faces away from the ridge slope past this cosine of the angle between their ways (`slopesOneWay`). */
const AWAY_COS = limitCos(ANGLE_LIMITS.slope_away_deg);

/**
 * The room's plan in a span, from its eaves to its eaves across and `l` from `from` along, less
 * `ROOM_ROUNDING_M` at each side: what `slopesOneWay` reads. A slope is over the room where it reaches
 * further into that plan than the drawing's rounding: the sliver of a neighbouring slope that the
 * centimetre plan leaves along an edge is not (a part turned 45° to 75° on a lean-to's high wall, at a bearing).
 */
function roomRegion(fit: RoofFit, span: RoofSpan, from: number, l: number): P[] {
  const n = { x: -span.ax.y, y: span.ax.x };
  const across = fit.wings[0]!.map((q) => q.x * n.x + q.y * n.y);
  const [a0, a1] = span.across ?? [Math.min(...across), Math.max(...across)];
  const [c0, c1] = [a0 + ROOM_ROUNDING_M, a1 - ROOM_ROUNDING_M];
  const [s0, s1] = [span.lo + from + ROOM_ROUNDING_M, span.lo + from + l - ROOM_ROUNDING_M];
  return [spanPoint(span, s0, c0), spanPoint(span, s1, c0), spanPoint(span, s1, c1), spanPoint(span, s0, c1)];
}

/** A room of `roomLength` is shorter than a roof `length` long: loft beyond it. The one test (`RoofRoom.shorter`). */
export const roomIsShorter = (roomLength: number | undefined, length: number) => given(roomLength) && roomLength < length - 0.005;

/** A gable at an end of the ridge: a room shorter than the roof can stand against it. */
export interface RoomEndGable {
  wall: string;
  party: boolean;
  /** The end it is at: 0 where the wing starts along the ridge, 1 where it ends. */
  end: 0 | 1;
  /** The way it faces (degrees from north). */
  faces: number;
}

/**
 * The gables (and half-hips) across the ridge at its ends, on a roof with one ridge or under one
 * wing (`span`, from `roomSpan`): a wing's at its ends that are not open to the rest of the roof.
 */
export function roomEndGables(outline: StoreyOutline, p: Pick<RoofParameters, 'edges'>, fit: RoofFit, offset = 0, span: RoofSpan = roofSpan(fit)): RoomEndGable[] {
  if (fit.wings.length !== 1 && !span.across) return [];
  const types = roofEdgeTypes(outline, p);
  return outline.edges.flatMap((e, i) => {
    if ((types[i] !== 'gable' && types[i] !== 'half-hip') || !e.wall || runsAlongRidge(span, e)) return [];
    const m = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
    const along = (q: P) => q.x * span.ax.x + q.y * span.ax.y - span.lo;
    const s = along(m);
    const end = s < span.length / 2 ? 0 : 1;
    if (span.across) {
      // A wing's: at a closed end, within its width. A gable not square to the ridge (a plan with a slanted end) is at
      // the end where its corner nearest that end is: its middle is up to half its run along the ridge in from it.
      const c = m.x * -span.ax.y + m.y * span.ax.x;
      const near = end === 0 ? Math.min(along(e.a), along(e.b)) : Math.max(along(e.a), along(e.b));
      if (span.open![end] || Math.abs(near - end * span.length) > LINE_TOL_M || c < span.across[0] - LINE_TOL_M || c > span.across[1] + LINE_TOL_M) return [];
    }
    // Faces away from the room: the outward side of a→b (its right) is along the ridge, out at this end.
    const [a, b] = ((e.b.y - e.a.y) * span.ax.x - (e.b.x - e.a.x) * span.ax.y < 0) !== (end === 0) ? [e.b, e.a] : [e.a, e.b];
    return [{ wall: e.wall, party: e.fixed === 'party', end, faces: orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, offset) ?? 0 }];
  });
}

/** Room position for a room just made shorter than its roof: against the party gable when there is exactly one, else the middle. */
export function defaultRoomPosition(ends: RoomEndGable[]): string | undefined {
  const party = ends.filter((g) => g.party);
  return party.length === 1 ? party[0].wall : undefined;
}

/**
 * The least loft (m) at each end of a room shorter than its roof: about a solid wall's thickness.
 * A smaller gap comes from a length measured on other wall lines than the plan, not from a loft.
 */
const MIN_END_LOFT = 0.3;

/**
 * The least eaves (m) beside a set-in knee wall that Vulcan takes without a warning, the same as
 * MIN_END_LOFT at a room's ends: a thinner strip is usually a width measured on other wall lines
 * than the plan (about a solid wall's thickness). Any eaves above 0 draws and converts.
 */
const MIN_EAVES = 0.3;

/** The floor of a room in the roof as drawn: the plan area of its slopes and the slopes over its flat ceiling. */
const roomPiecesFloor = (fit: RoofFit, room: RoofRoom) => roofPieces(fit, room).filter((piece) => piece.kind === 'slope' || piece.kind === 'over').reduce((s, piece) => s + planAreaOf(piece.ring), 0);

/**
 * A room stated by its floor area (`roomFloor`) and no length: its length draws that floor
 * (`roomPiecesFloor`), against the one party gable or in the middle. It starts at the area over its
 * width; on a plan that is not a rectangle the pieces are not the width by the length, so the length
 * is fitted to the pieces. Where the length that holds the floor leaves too little loft at an end, the
 * room is the last length it drew, the longest that leaves that loft, or the run to the ends, whichever
 * floor is nearer the stated one. One whose wall to the loft would cross an end wall at a slant runs
 * to the ends (no length).
 */
function fitRoomToFloor(outline: StoreyOutline, stated: RoofParameters): RoofParameters {
  const { roomFloor, ...p } = stated;
  if (roomFloor === undefined || p.use !== 'room' || given(p.roomLength)) return p;
  // The roof's wings, before the room. What stops the fit or the span is the draw's to say.
  const fit = fitRoofPart(outline, { ...p, use: 'loft' });
  if ('problem' in fit) return p;
  const span = roomSpan(outline, fit, p);
  if ('problem' in span) return p;
  const width = p.roomWalls === 'set-in' ? p.roomWidth : span.w;
  if (!given(width) || width <= 0) return p;
  const roomPosition = p.roomPosition ?? defaultRoomPosition(roomEndGables(outline, p, fit, 0, span));
  const at = (roomLength: number): RoofParameters => ({ ...p, roomLength, ...(roomPosition === undefined ? {} : { roomPosition }) });
  // The floor the room of `q` draws, as the draw fits the roof with the room in it; null where it
  // draws none, or a room shorter than the roof is wanted and it is not.
  const drawnFloor = (q: RoofParameters, shorter: boolean) => {
    const f = fitRoofPart(outline, q);
    if ('problem' in f) return null;
    const r = roofRoom(outline, q, f);
    return r && !('problem' in r) && (r.shorter || !shorter) ? roomPiecesFloor(f, r) : null;
  };
  const floorAt = (q: RoofParameters) => drawnFloor(q, true);
  // A set-in room on a roof that rises to a party wall draws wider than its width (`roofRoom`), so
  // the floor over its width can be past the roof's length: start half way, and the steps find it.
  const first = roomFloor / width;
  let sized = at(roundToTwoDecimals(first < span.length ? first : span.length / 2));
  // The secant on the floor each length draws: it grows with the length, so a few steps reach the
  // stated floor to the centimetre the length is stored to.
  let [l0, a0] = [0, 0];
  for (let step = 0; step < 6; step++) {
    const a = floorAt(sized);
    // A length the draw refuses (too little loft at an end): the room is the last length it drew,
    // the longest that leaves MIN_END_LOFT at its loft ends, or the run to the ends, whichever
    // floor is nearer the stated one.
    if (a === null) {
      const longest = at(Math.floor((span.length - (roomPosition === undefined ? 2 : 1) * MIN_END_LOFT) * 100) / 100);
      // The longest length holds more than the stated floor: the length is between the last that drew and it.
      const most = floorAt(longest);
      if (most !== null && most > roomFloor) {
        const next = roundToTwoDecimals(l0 + ((roomFloor - a0) * (longest.roomLength! - l0)) / (most - a0));
        if (next > l0 && next < longest.roomLength!) {
          sized = at(next);
          continue;
        }
      }
      const endsFloor = drawnFloor(p, false);
      const tries: Array<[RoofParameters, number | null]> = [
        ...(step > 0 ? [[at(l0), a0] as [RoofParameters, number]] : []),
        [longest, most],
        [p, endsFloor],
      ];
      const best = tries.filter((t): t is [RoofParameters, number] => t[1] !== null).sort((x, y) => Math.abs(x[1] - roomFloor) - Math.abs(y[1] - roomFloor))[0];
      if (!best || best[0] === p) return p;
      sized = best[0];
      break;
    }
    if (Math.abs(a - roomFloor) < 0.01) break;
    const l = sized.roomLength!;
    const next = roundToTwoDecimals(a === a0 ? l * (roomFloor / a) : l + ((roomFloor - a) * (l - l0)) / (a - a0));
    // A length past the roof's: no shorter room holds the floor, so the room runs to the ends.
    if (next >= span.length) return p;
    if (!(next > 0) || next === l) break;
    [l0, a0] = [l, a];
    sized = at(next);
  }
  const room = roofRoom(outline, sized, fit);
  if (!room || 'problem' in room || !room.shorter) return p;
  // A wall to the loft stands square to the ridge at each end of the room short of the span's.
  const [s0, s1] = [span.lo + room.from, span.lo + room.from + room.l];
  const lofts = [...(room.from > 0.005 ? [s0] : []), ...(room.from + room.l < span.length - 0.005 ? [s1] : [])];
  const crosses = outline.edges.some((e) => {
    if (runsAlongRidge(span, e)) return false;
    const along = (q: P) => q.x * span.ax.x + q.y * span.ax.y;
    const [a, b] = [along(e.a), along(e.b)];
    return lofts.some((s) => {
      if (s < Math.min(a, b) + 0.02 || s > Math.max(a, b) - 0.02) return false;
      const t = (s - a) / (b - a);
      const c = (e.a.x + (e.b.x - e.a.x) * t) * -span.ax.y + (e.a.y + (e.b.y - e.a.y) * t) * span.ax.x;
      return !span.across || (c > span.across[0] && c < span.across[1]);
    });
  });
  return crosses ? p : sized;
}

/**
 * The room in the roof as measured: the physical pitch of the slope from the knee wall top to the
 * flat ceiling's edge, tan θ = 2(h_v − h_w)/(wᵢ − w_c), or (h_v − h_w)/(wᵢ − w_c) where the roof
 * over the room slopes one way (`slopesOneWay`: one slope runs the whole width), and how far
 * the eaves sit above the room's floor so the slope passes over the knee wall tops. This is not
 * HEM:EPC's pitch: the measurements are sent, and HEM:EPC works out its own. Null until the
 * measurements are given.
 */
export function roofRoom(outline: StoreyOutline, p: RoofParameters, fit: RoofFit): RoofRoom | { problem: string } | null {
  if (!roomGiven(p)) return null;
  const span = roomSpan(outline, fit, p);
  if ('problem' in span) return span;
  const { w, length } = span;
  // A draw before writer 15 drew every set-in room set in (`uncutDraw`).
  const setIn = p.roomWalls === 'set-in' && !(cutAtFloors && setInAsWide(p, w));
  const wi = setIn ? p.roomWidth! : w;
  const [hv, wc, hw] = [p.maxCeilingHeight!, p.ceilingWidth ?? 0, p.kneeWallHeight ?? 0];
  if (hv <= hw) return { problem: 'Make the max ceiling height more than the knee wall height.' };
  const shorter = roomIsShorter(p.roomLength, length);
  const l = shorter ? p.roomLength! : length;
  // A hip end's wall is the knee wall under it: with no knee walls a room needs a gable (or a wall
  // to the loft) at each end, or HEM:EPC has no wall there.
  const hipEnd = span.across
    ? ([0, 1] as const).some((end) => !span.open![end] && !roomEndGables(outline, p, fit, 0, span).some((g) => g.end === end))
    : roofEdgeTypes(outline, p).filter((t) => t === 'gable' || t === 'half-hip').length < 2;
  if (hw <= 0 && !shorter && hipEnd) return { problem: 'A room under a hipped roof needs knee walls: give a knee wall height above 0.' };
  if (wi <= wc) return { problem: wc > 0 ? `Make the width more than the flat ceiling width (${roundToTwoDecimals(wc)} m).` : 'Make the width more than 0.' };
  if (wi > w + 0.005) return { problem: `Make the width at most the full width (${roundToTwoDecimals(w)} m).` };
  if (given(p.roomLength) && (p.roomLength <= 0 || p.roomLength > length + 0.005)) return { problem: `Make the length more than 0 and at most the roof length (${roundToTwoDecimals(length)} m).` };
  const blank = 'Leave Length blank: the room runs to the gables.';
  if (shorter && fit.wings.length !== 1 && !span.across) return { problem: `Vulcan can give a length only to a room under one ridge. ${blank} Or set Room over to one wing.` };
  const ends = shorter ? roomEndGables(outline, p, fit, 0, span) : [];
  const against = p.roomPosition !== undefined ? ends.find((g) => g.wall === outlineWallName(outline, p.roomPosition!)) : undefined;
  if (shorter && p.roomPosition !== undefined && !against) return { problem: 'Room position names a wall that is no longer a gable at an end of the ridge. Set Room position to Middle or to a gable.' };
  const lofts = against ? 1 : 2;
  // In the middle, a room that fits against a gable says so.
  const orGable = !against && ends.length && length - l >= MIN_END_LOFT - 1e-9 ? ' Or set Room position to a gable.' : '';
  if (shorter && length - l < lofts * MIN_END_LOFT - 1e-9) return { problem: `A length over ${roundToTwoDecimals(length - lofts * MIN_END_LOFT)} m leaves less than ${MIN_END_LOFT} m of loft at ${against ? 'the other end' : 'each end'}. ${blank}${orGable}` };
  const from = !against ? (length - l) / 2 : against.end === 0 ? 0 : length - l;
  // The planes over the room decide, not the edge types: a lean-to with hip ends or stepped eaves slopes one way too.
  const mono = slopesOneWay(fit, roomRegion(fit, span, from, l), span);
  const sides = mono ? 1 : 2;
  const tan = (sides * (hv - hw)) / (wi - wc);
  const shift = hw - ((w - wi) / sides) * tan;
  // The void then runs from the eaves to the knee wall tops. With no knee wall it is flat, and the
  // conversion refuses a flat roof that is not the room's ceiling (hemie.rs, room_in_roof: a roof
  // with a flat section elsewhere is not covered). Any knee wall above 0 slopes it, and HEMIE takes
  // any knee wall height.
  if (shift < -0.005 && hw <= 0) return { problem: 'The slope from these measurements meets the floor between the room and the storey walls. Give a knee wall height above 0, or check the width.' };
  return { span, w, length, l, shorter: shorter || !!span.across, from, wi, hv, wc, hw, pitch: (Math.atan(tan) * 180) / Math.PI, shift: shift < -0.005 ? shift : Math.max(0, shift), mono, setIn };
}

/**
 * A height over the storey's walls on the fitted roof, drawn for the room: the room's slope `shift`
 * up (or down); below the knee wall tops, when it is down, the void from the eaves to them.
 */
export function roomHeight(room: RoofRoom, z: number): number {
  return room.shift >= 0 || z + room.shift >= room.hw ? z + room.shift : (z * room.hw) / (room.hw - room.shift);
}

/** The section through the room: the roof's points, with the kink at the knee wall tops. */
export function roomSection(room: RoofRoom, points: Array<{ s: number; z: number }>): Array<{ s: number; z: number }> {
  const kink = room.hw - room.shift;
  return points.flatMap((q, i) => {
    const r = points[i + 1];
    const at = r && room.shift < 0 && (q.z - kink) * (r.z - kink) < 0 ? [{ s: q.s + ((kink - q.z) / (r.z - q.z)) * (r.s - q.s), z: room.hw }] : [];
    return [{ s: q.s, z: roomHeight(room, q.z) }, ...at];
  });
}

/** A wall line a part's roof meets the house at: an abutting edge, its direction, and `back`, square to it, away from the part. */
interface HouseLine { edge: number; a: P; b: P; len: number; u: P; back: P }
/** An end of the part's roof at the house that is not eaves: the square line from `at` along the wall line's `back`, and the side of it the run-on keeps. */
interface RunOnEnd { at: P; inward: P; back: P; wall: string }
/** A house slope behind the wall line: its plane as heights above the part's eaves, the distance (m) up it on plan from its foot, and its highest point. */
interface HousePlane { ring: P[]; cold: boolean; z: (q: P) => number; run: (q: P) => number; ridge: number }

/** The outline's abutting edges. The outline runs counter-clockwise, so the part is on an edge's left and the house on its right. */
function houseLines(outline: StoreyOutline): HouseLine[] {
  return outline.edges.flatMap(({ a, b, fixed }, edge) => {
    if (fixed !== 'abuts') return [];
    const len = dist(a, b);
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    return [{ edge, a, b, len, u, back: { x: u.y, y: -u.x } }];
  });
}

/** A house slope's corner or edge this close (m) to a wall line is on it: the two roofs read one wall's corners up to 3 cm apart (`wallTopRegions`), each rounded to the centimetre or finer. */
const ON_LINE_M = 0.05;

/**
 * A house slope's ring with each wall line in it as the part's outline has it, so the two share one line: a corner on
 * the line goes to it (to its end, when it is at one), and an edge that runs past an end takes that end as a corner.
 * The slope beside it, with the same corners and edges, changes the same way. Heights come from the plane, not the ring.
 */
function onHouseLines(ring: P[], lines: Array<Pick<HouseLine, 'a' | 'b' | 'u' | 'len'>>): P[] {
  return lines.reduce((pts, { a, b, u, len }) => {
    const along = (q: P) => (q.x - a.x) * u.x + (q.y - a.y) * u.y;
    const onLine = (q: P): P => {
      const end = [a, b].find((e) => dist(e, q) <= ON_LINE_M);
      if (end) return end;
      const t = along(q);
      return t > 0 && t < len && Math.abs(cross(a, b, q)) / len <= ON_LINE_M ? { x: a.x + t * u.x, y: a.y + t * u.y } : q;
    };
    const moved = pts.map(onLine);
    return moved.flatMap((c, i) => {
      const d = moved[(i + 1) % moved.length]!;
      const edge = dist(c, d);
      const passed = [a, b].flatMap((e) => {
        if (e === c || e === d || edge < 1e-6) return [];
        const t = ((e.x - c.x) * (d.x - c.x) + (e.y - c.y) * (d.y - c.y)) / edge ** 2;
        return t > 0 && t < 1 && Math.abs(cross(c, d, e)) / edge <= ON_LINE_M ? [{ t, e }] : [];
      });
      return [c, ...passed.sort((x, y) => x.t - y.t).map(({ e }) => e)];
    });
  }, ring);
}

/** A ring's edges as lines (`onHouseLines`). */
const edgeLines = (ring: P[]) => ring.flatMap((a, i) => {
  const b = ring[(i + 1) % ring.length]!;
  const len = dist(a, b);
  return len > ON_LINE_M ? [{ a, b, len, u: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } }] : [];
});

/** The house slopes as they show from above: where another part's roof runs on over a slope, the higher of the two. */
function showing(house: HousePlane[]): HousePlane[] {
  const large = (rings: P[][]) => rings.filter((ring) => planAreaOf(ring) > 0.01);
  return house.flatMap((h) => {
    let rings = [h.ring];
    for (const other of house) {
      if (other === h) continue;
      rings = rings.flatMap((ring) => {
        // The two share the eaves and the valleys between them, each as its own roof stores it: one line here.
        const over = onHouseLines(other.ring, edgeLines(ring));
        const under = onHouseLines(ring, edgeLines(over));
        const both = large(ringsOf(robustClipping('intersection', asPolygon(under), asPolygon(over))));
        const above = both.flatMap((r) => r.map((q) => other.z(q) - h.z(q)));
        if (!above.some((d) => d > ON_LINE_M)) return [ring];
        // A run-on is over its slope everywhere, to the rounding of its valleys.
        const higher = above.every((d) => d > -ON_LINE_M) ? over : clip(over, (q) => h.z(q) - other.z(q));
        return higher.length >= 3 ? large(ringsOf(robustClipping('difference', asPolygon(under), asPolygon(higher)))) : [ring];
      });
    }
    return rings.map((ring) => ({ ...h, ring }));
  });
}

/** The house slopes with those in one plane that share an edge as one: over two walls in line the rounding turns a slope's plane at each, and the fit draws it in two. */
const wholeSlopes = (house: HousePlane[]): HousePlane[] => house.reduce<HousePlane[]>((out, h) => {
  for (const k of out) {
    const ring = k.cold === h.cold && onePlane(h.ring, h.z, k.z) && onePlane(k.ring, k.z, h.z) ? joinPieces([k.ring, h.ring]) : null;
    if (ring) return [...out.filter((o) => o !== k), { ...(planAreaOf(h.ring) > planAreaOf(k.ring) ? h : k), ring }];
  }
  return [...out, h];
}, []);

/** The house roof's height along a wall line, just behind it: its stretches from `t0` to `t1`, with none where a wall of the storey above stands (no roof is there). */
function houseProfile(line: HouseLine, outline: StoreyOutline, house: HousePlane[]): Array<{ t0: number; t1: number; h0: number; h1: number }> {
  const { a, b, back } = line;
  const roofs = [...house, ...(outline.houseFlat ?? []).map((f) => ({ ring: onHouseLines(f.ring, [line]), z: () => f.base }))];
  const at = (t: number) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
  const behind = (t: number) => ({ x: at(t).x + back.x * 0.01, y: at(t).y + back.y * 0.01 });
  const [p, q] = [behind(0), behind(1)];
  const ts = roofs.flatMap(({ ring }) => ring.flatMap((c, i) => {
    const d = ring[(i + 1) % ring.length]!;
    const [dc, dd] = [cross(p, q, c), cross(p, q, d)];
    if (dc * dd >= 0) return [];
    const x = { x: c.x + (dc / (dc - dd)) * (d.x - c.x), y: c.y + (dc / (dc - dd)) * (d.y - c.y) };
    const t = ((x.x - p.x) * (q.x - p.x) + (x.y - p.y) * (q.y - p.y)) / line.len ** 2;
    return t > 1e-4 && t < 1 - 1e-4 ? [t] : [];
  }));
  const stops = [0, ...ts.sort((x, y) => x - y), 1];
  return stops.slice(1).flatMap((t1, i) => {
    const t0 = stops[i]!;
    const roof = t1 - t0 > 1e-4 ? roofs.find((r) => isPointInPolygon2D(behind((t0 + t1) / 2), r.ring)) : undefined;
    return roof ? [{ t0, t1, h0: roof.z(at(t0)), h1: roof.z(at(t1)) }] : [];
  });
}

/**
 * The height along a wall line of a roof of one convex wing: the lowest of its slopes' planes. Read from the planes, as
 * the faces are cut at the line to a millimetre or so, and a point on it can miss them.
 */
function lowestAlong({ a, b }: HouseLine, planes: Array<(q: P) => number>): Array<{ t: number; h: number }> {
  const ends = planes.map((z) => [z(a), z(b)] as const);
  const ts = ends.flatMap(([a0, a1], i) => ends.slice(i + 1).flatMap(([b0, b1]) => {
    const [d0, d1] = [a0 - b0, a1 - b1];
    const t = d0 / (d0 - d1);
    return d0 * d1 < 0 && t > 1e-4 && t < 1 - 1e-4 ? [t] : [];
  }));
  return [...new Set([0, ...ts, 1])].sort((x, y) => x - y).map((t) => ({ t, h: Math.min(...ends.map(([h0, h1]) => h0 + t * (h1 - h0))) }));
}

/** Where `top`, a roof's profile along a wall line, stands over the house roof behind the line: each run of it, its t and both heights. */
function overHouse(top: Array<{ t: number; h: number }>, profile: ReturnType<typeof houseProfile>): Array<Array<{ t: number; top: number; under: number }>> {
  const heightAt = (pr: Array<{ t: number; h: number }>, t: number) => {
    const i = Math.max(1, pr.findIndex((q, k) => k > 0 && q.t >= t - 1e-9));
    const [p, q] = [pr[i - 1]!, pr[i]!];
    return q.t - p.t < 1e-9 ? q.h : p.h + ((t - p.t) / (q.t - p.t)) * (q.h - p.h);
  };
  const runs: ReturnType<typeof overHouse> = [];
  for (const { t0, t1, h0, h1 } of profile) {
    const under = (t: number) => h0 + ((t - t0) / (t1 - t0)) * (h1 - h0);
    const stops = [t0, ...top.flatMap(({ t }) => (t > t0 + 1e-6 && t < t1 - 1e-6 ? [t] : [])), t1].map((t) => ({ t, top: heightAt(top, t), under: under(t) }));
    const points = stops.flatMap((p, i) => {
      const q = stops[i + 1];
      const [d, e] = [p.top - p.under, q ? q.top - q.under : 0];
      if (!q || d * e >= 0) return [p];
      const t = p.t + (d / (d - e)) * (q.t - p.t);
      return [p, { t, top: under(t), under: under(t) }];
    });
    points.slice(1).forEach((q, i) => {
      const p = points[i]!;
      if ((p.top + q.top - p.under - q.under) / 2 <= 1e-3) return;
      const last = runs[runs.length - 1];
      if (last && Math.abs(last[last.length - 1]!.t - p.t) < 1e-6) last.push(q);
      else runs.push([p, q]);
    });
  }
  return runs;
}

/**
 * A bay's roof, or a lower part's, that rises over the house wall's head runs on into the house roof
 * behind it, as a dormer's roof runs into its slope: each slope carries on past the wall line where
 * it is still the roof's lowest and above the house roof, so it stops at a valley on the house
 * slope. An end at the wall that is not eaves (a gable end, a mono's side) bounds the run-on by the
 * line through it square to the wall, and a wall there closes it, from the house slope up to the
 * roof (a 'side' closure), as a dormer's cheek does. Heights are above the part's eaves.
 *
 * Over a cold loft, or when this roof is a loft's itself (`heated` false), the run-on encloses loft,
 * not heated space: it is its own piece behind the wall line (`runOn` 'loft'), and the slope stops
 * at the wall line, as it does under a wall; a wall to the loft closes a heated roof there (a 'loft'
 * closure). Over a flat house roof the slopes cannot run on: a wall closes them at the wall line (an
 * 'end' closure). Refused, with the roof's name: a run-on that would cross the house ridge, a roof
 * with more than one wing that rises over the house wall's head, and pieces that do not join.
 */
function intoHouseRoof(fit: RoofFit, outline: StoreyOutline, types: RoofEdgeType[], heated: boolean): PartRoofFit | FitProblem {
  const n = outline.edges.length;
  const lines = houseLines(outline);
  if (!lines.length) return fit;
  const name = outline.roofName ?? 'The roof';
  // The ends at the house that are not eaves, each with the side of its square line the run-on keeps.
  const ends = lines.flatMap(({ edge, a, b, u, back }): RunOnEnd[] => {
    const [before, after] = [(edge + n - 1) % n, (edge + 1) % n];
    const ended = (k: number) => types[k] !== 'eaves' && outline.edges[k].fixed !== 'abuts';
    return [
      ...(ended(before) ? [{ at: a, inward: u, back, wall: outline.edges[before].wall }] : []),
      ...(ended(after) ? [{ at: b, inward: { x: -u.x, y: -u.y }, back, wall: outline.edges[after].wall }] : []),
    ];
  });
  // The house slopes share the wall lines and the ends' square lines with the part: one level with the end of the house ends there too.
  const onLines = [...lines, ...ends.map(({ at, back }) => ({ a: at, b: { x: at.x + SQUARE_LINE_M * back.x, y: at.y + SQUARE_LINE_M * back.y }, u: back, len: SQUARE_LINE_M }))];
  const house = wholeSlopes(showing((outline.houseRoof ?? []).map((h): HousePlane => {
    const z = (q: P) => planeHeight(h, q);
    return { ring: onHouseLines(h.ring, onLines), cold: h.cold, z, run: (q: P) => (q.x - h.foot.x) * h.up.x + (q.y - h.foot.y) * h.up.y, ridge: Math.max(...h.ring.map(z)) };
  })));
  // One convex wing: its slopes' lowest is the roof, behind the wall line too.
  if (fit.wings.length !== 1) {
    // Read 1 cm inside the roof, clear of its edge.
    const inside = (q: P, { back }: HouseLine) => ({ x: q.x - back.x * 0.01, y: q.y - back.y * 0.01 });
    const over = lines.some((line) => overHouse(roofProfileAlong(fit.faces, inside(line.a, line), inside(line.b, line)), houseProfile(line, outline, house)).length);
    return over ? { problem: `${name} is higher than the roof behind it, and Vulcan cannot join a roof with more than one wing to the roof behind it. Give ${name} a lower pitch, or set its Shape to Flat.`, higher: true } : fit;
  }
  const outside = (end: RunOnEnd, q: P) => -((q.x - end.at.x) * end.inward.x + (q.y - end.at.y) * end.inward.y);
  // A run-on between gable ends stays on the one house slope behind each wall line, as a dormer's
  // roof stays on its slope; hips carry a hipped run-on across slopes.
  const behindMid = ({ a, b, back }: HouseLine) => ({ x: (a.x + b.x) / 2 + back.x * 0.01, y: (a.y + b.y) / 2 + back.y * 0.01 });
  const reached = ends.length ? house.filter((h) => lines.some((line) => isPointInPolygon2D(behindMid(line), h.ring))) : house;
  const planes = new Map(fit.faces.some((f) => f.pitch > 0) ? fit.faces.map((f) => [f, facePlane(f.ring)]) : []);
  // What each slope is compared with the house roof by: a slope in one plane with a house slope is that house slope, and
  // one that rises from the same eaves line rises from the house's, not from its own short, rounded edge.
  const compared = new Map([...planes].map(([f, z]) => {
    const same = house.find((h) => onePlane(f.ring, z, h.z));
    if (same) return [f, same.z];
    const eaves = f.ring.filter((q) => Math.abs(z(q)) < 1e-3);
    const line = eaves.length < 2 ? undefined : house.find(({ run }) => eaves.every((q) => Math.abs(run(q)) <= ON_LINE_M)
      && f.ring.some((q) => run(q) > ON_LINE_M) && f.ring.every((q) => run(q) > -ON_LINE_M));
    return [f, line ? (q: P) => line.run(q) * Math.tan((f.pitch * Math.PI) / 180) : z];
  }));
  // An edge of a gable run-on that closes it: on a wall line, on a gable end's square line, or
  // where it meets the house slope. Any other (a hip, a ridge, the slope's far edge) leaves it open. Corners rounded to
  // the centimetre move a run-on that stops at a hip over it or under it; one over the ridge is closed at the wall line.
  const closes = (q: P, h: HousePlane, z: (q: P) => number) => lines.some(({ a, b, len }) => Math.abs(cross(a, b, q)) / len < CLOSES_M)
    || ends.some((end) => Math.abs(outside(end, q)) < CLOSES_M)
    || Math.abs(h.z(q) - z(q)) < (h.z(q) < h.ridge - ROUNDING_M ? ROUNDING_M : CLOSES_M);
  // Where two slopes meet on a wall line, from their planes: each slope and its run-on take the point from here.
  const meets = lines.flatMap((line) => lowestAlong(line, [...planes.values()]).map(({ t }) => ({ line, q: { x: line.a.x + t * (line.b.x - line.a.x), y: line.a.y + t * (line.b.y - line.a.y) } })));
  const shared = (ring: P[]) => ring.map((q) => {
    // Where two wall lines meet, the slopes' hip and the house's valley both come to that corner, to the rounding.
    const end = lines.flatMap(({ a, b }) => [a, b]).find((e) => dist(e, q) <= ROUNDING_M);
    if (end) return end;
    const line = lines.find((l) => isOnLine(q, l));
    if (!line) return q;
    const at = meets.find((m) => m.line === line && dist(m.q, q) <= 4 * CLOSES_M)?.q;
    const t = (q.x - line.a.x) * line.u.x + (q.y - line.a.y) * line.u.y;
    return at ?? { x: line.a.x + t * line.u.x, y: line.a.y + t * line.u.y };
  });
  const ringOf = (ring: P[], z: (q: P) => number) => footFirst(clean(ring).map((q) => ({ ...q, z: z(q) })));
  const faces: PartRoofFace[] = [];
  // The pieces the slopes run on over, and the others each slope passes over.
  const [runOns, apart]: [P[][], P[][]] = [[], []];
  for (const face of fit.faces) {
    const z = planes.get(face);
    if (!z) {
      faces.push(face);
      continue;
    }
    const own = compared.get(face)!;
    // Behind each wall line in turn, less what is behind one before it.
    const pieces = lines.flatMap((line, i) => reached.flatMap((h) => {
      if (h.z === own) return [];
      // All of these are half-planes: what they leave of a slope with a notch (another roof over it) can be two pieces.
      const halves = [
        (q: P) => cross(line.a, line.b, q),
        ...lines.slice(0, i).map(({ a, b }) => (q: P) => -cross(a, b, q)),
        ...ends.map((end) => (q: P) => outside(end, q)),
        (q: P) => h.z(q) - own(q),
        ...[...compared].flatMap(([other, zo]) => (other === face ? [] : [(q: P) => own(q) - zo(q)])),
      ];
      return clipHalves(h.ring, halves).map(shared).filter((ring) => planAreaOf(ring) > CLOSES_M * longestOf(ring) && ring.some((q) => z(q) - h.z(q) > ROUNDING_M)).map((ring) => ({ h, ring, loft: h.cold || !heated }));
    }));
    // The slope with what joins it: a piece that only touches the house roof further on (a plane
    // crossing a lower house slope behind a low bay, a roof elsewhere on the storey) is not the slope's.
    const inFront = shared(face.ring);
    const joins = touchingPieces([inFront, ...pieces.map((p) => p.ring)])[0]!;
    const joined = joins.slice(1).map((k) => pieces[k - 1]!);
    const edgeMids = (ring: P[]) => ring.map((q, i) => ({ x: (q.x + ring[(i + 1) % ring.length].x) / 2, y: (q.y + ring[(i + 1) % ring.length].y) / 2 }));
    // Each edge of the piece, by its middle: a far corner on a square line can close no edge.
    const open = ends.length > 0 && joined.some(({ h, ring }) => !edgeMids(ring).every((q, i) => dist(ring[i]!, ring[(i + 1) % ring.length]!) < ON_LINE_M || closes(q, h, z)));
    // A gable run-on that does not meet the house slope (as steep as it, or past a hip or the
    // ridge) does not run on: it is closed at the wall line (an 'end' closure).
    if (!joined.length || open) {
      faces.push(face);
      continue;
    }
    if (joined.some(({ h, ring }) => ring.some((q) => h.z(q) >= h.ridge - ROUNDING_M))) {
      return { problem: `${name} is higher than the ridge of the house roof. Give it a lower pitch.`, higher: true };
    }
    runOns.push(...joined.map((p) => p.ring));
    apart.push(...pieces.filter((_, k) => !joins.includes(k + 1)).map((p) => p.ring));
    const warm = joined.filter((p) => !p.loft);
    const loft = joined.filter((p) => p.loft).map((p) => p.ring);
    const whole = joinPieces([inFront, ...warm.map((p) => p.ring)]);
    const behind = loft.length ? touchingPieces(loft).map((group) => joinPieces(group.map((k) => loft[k]!))) : [];
    if (!whole || behind.some((ring) => !ring)) return { problem: `Vulcan cannot join ${name} to the roof behind it. ${SHARED_CORNER_FIX}` };
    const ring = ringOf(whole, z);
    // Its valleys: edges behind the wall line that lie on a warm house slope.
    const onWarm = (q: P) => warm.some(({ h }) => (isPointInPolygon2D(q, h.ring) || distToRing(q, h.ring) < CLOSES_M) && Math.abs(h.z(q) - z(q)) < CLOSES_M);
    const valleys = ring.flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length];
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      return dist(p, q) > CLOSES_M && lines.some(({ a, b, len }) => cross(a, b, mid) / len < -CLOSES_M) && [p, mid, q].every(onWarm) ? [i] : [];
    });
    faces.push({ ...face, ring, ...(warm.length ? { runOn: 'roof' as const, valleys } : {}) });
    for (const piece of behind) faces.push({ ...face, ring: ringOf(piece!, z), runOn: 'loft' });
  }
  // One slope's run-on goes on over a hip of the house, and the slope beside it stops short: the roof would be torn there.
  if (apart.length && touchingPieces([...runOns, ...apart]).some((group) => group[0]! < runOns.length && group[group.length - 1]! >= runOns.length)) {
    return { problem: `Vulcan cannot join ${name} to the roof behind it. Give ${name} a lower pitch.`, higher: true };
  }
  return { ...fit, faces, closures: heated ? closures(faces, [...planes.values()], outline, lines, ends, house) : [] };
}

/** Corners rounded to the centimetre move a roof up or down by less than this (m): a piece no higher over the house is not over it, and a default pitch stays this far below the ridge behind. */
const ROUNDING_M = 0.03;

/** The length (m) of an end's square line, past any house. */
const SQUARE_LINE_M = 1000;

/** A point this close (m) to a line or a height is on it (`intoHouseRoof`), and a piece narrower than this is no roof. */
const CLOSES_M = 5e-3;

/**
 * A ring less what is outside half-planes (each positive outside): its pieces. `clip` joins the pieces of a ring with a
 * notch by lines of no width, so that ring is cut from what the half-planes leave of its box. polygon-clipping can lose a
 * piece with an edge along the ring's and say nothing: where its area is not that of `clip`'s ring, that ring is used.
 */
function clipHalves(ring: P[], halves: Array<(q: P) => number>): P[][] {
  const left = (from: P[]) => halves.reduce((piece, f) => (piece.length ? clip(piece, f) : piece), from);
  const cut = left(ring);
  if (cut.length < 3) return [];
  const way = Math.sign(ring.reduce((sum, q, i) => sum + cross(ring[0]!, q, ring[(i + 1) % ring.length]!), 0));
  // A corner outside an edge's line: the ring is not convex.
  const notched = ring.some((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return ring.some((c) => way * cross(p, q, c) < -CLOSES_M * dist(p, q));
  });
  if (!notched) return [cut];
  const [xs, ys] = [ring.map((q) => q.x), ring.map((q) => q.y)];
  const [x0, x1, y0, y1] = [Math.min(...xs) - 1, Math.max(...xs) + 1, Math.min(...ys) - 1, Math.max(...ys) + 1];
  const box = left([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
  const pieces = box.length >= 3 ? ringsOf(robustClipping('intersection', asPolygon(ring), asPolygon(box))) : [];
  return Math.abs(pieces.reduce((sum, piece) => sum + planAreaOf(piece), 0) - planAreaOf(cut)) < 0.01 ? pieces : [cut];
}

/** The distance (m) between the two corners of a ring furthest apart. */
const longestOf = (ring: P[]) => Math.max(...ring.flatMap((p, i) => ring.slice(i + 1).map((q) => dist(p, q))));

/** Whether `q` is on a wall line, between its ends. */
function isOnLine(q: P, { a, b, u, len }: HouseLine): boolean {
  const t = (q.x - a.x) * u.x + (q.y - a.y) * u.y;
  return Math.abs(cross(a, b, q)) / len <= CLOSES_M && t > -CLOSES_M && t < len + CLOSES_M;
}

/**
 * Whether two slopes are one plane over `ring`: a bay level with the end of the house, at its pitch. The house slope is
 * the roof there, at any bearing: corners rounded to the centimetre turn a 1 m eaves by up to a degree.
 */
function onePlane(ring: P[], z: (q: P) => number, house: (q: P) => number): boolean {
  const fall = (f: (q: P) => number, x: number, y: number) => f({ x, y }) - f({ x: 0, y: 0 });
  return ring.every((q) => Math.abs(z(q) - house(q)) <= ON_LINE_M)
    && Math.hypot(fall(z, 1, 0) - fall(house, 1, 0), fall(z, 0, 1) - fall(house, 0, 1)) <= 0.05;
}

/** The walls that close a heated part roof over the house wall's head (`PartRoofClosure`). */
function closures(faces: PartRoofFace[], planes: Array<(q: P) => number>, outline: StoreyOutline, lines: HouseLine[], ends: RunOnEnd[], house: HousePlane[]): PartRoofClosure[] {
  const runOn = faces.filter((f) => f.runOn === 'roof');
  // A flat roof on its eaves rises over nothing.
  const atLines = !planes.length ? [] : lines.flatMap((line) => {
    const { a, b, back } = line;
    // Whether one of the slopes goes on behind the line at t (their shared hip counts as both).
    const goesOn = (slopes: PartRoofFace[], t: number) => {
      const q = { x: a.x + t * (b.x - a.x) + back.x * 0.01, y: a.y + t * (b.y - a.y) + back.y * 0.01 };
      return slopes.some((f) => isPointInPolygon2D(q, f.ring) || distToRing(q, f.ring) < CLOSES_M);
    };
    return overHouse(lowestAlong(line, planes), houseProfile(line, outline, house)).flatMap((points): PartRoofClosure[] => {
      const [t0, t1] = [points[0]!.t, points[points.length - 1]!.t];
      if (Math.max(...points.map((p) => p.top - p.under)) <= 1e-2 || goesOn(runOn, (t0 + t1) / 2)) return [];
      const at = (t: number) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      const along = (h: 'top' | 'under') => profileInOrder(points.map((p) => ({ t: (p.t - t0) / (t1 - t0), h: p[h] })), 5);
      // Over a cold loft the run-on is loft: a wall to the loft. With no run-on (a flat roof behind,
      // or a gable run-on that does not meet the house slope) the slopes stand in the open over the
      // wall head: an end wall.
      const loft = goesOn(faces.filter((f) => f.runOn === 'loft'), (t0 + t1) / 2);
      return [{ kind: loft ? 'loft' : 'end', wall: outline.edges[line.edge]!.wall, a: at(t0), b: at(t1), top: along('top'), bottom: along('under') }];
    });
  });
  // Square to the wall from an end that is not eaves, beside the warm run-on.
  return [...atLines, ...ends.flatMap((end) => sideClosure(end, runOn, house))];
}

/** The house roof's height at q, on the slope holding `probe` (0, the wall head, on none). */
function houseHeight(house: Array<{ ring: P[]; z: (q: P) => number }>, probe: P, q: P): number {
  const h = house.find((s) => isPointInPolygon2D(probe, s.ring));
  return h ? h.z(q) : 0;
}

/** A 'side' closure: square to the wall from a gable end, back to where the run-on meets the house slope. */
function sideClosure(
  end: RunOnEnd,
  runOn: PartRoofFace[],
  house: Array<{ ring: P[]; z: (q: P) => number }>,
): PartRoofClosure[] {
  const { at, inward, back, wall } = end;
  const along = (q: P) => (q.x - at.x) * inward.x + (q.y - at.y) * inward.y;
  const behind = (q: P) => (q.x - at.x) * back.x + (q.y - at.y) * back.y;
  const depth = Math.max(0, ...runOn.flatMap((f) => f.ring.flatMap((q) => (Math.abs(along(q)) < CLOSES_M ? [behind(q)] : []))));
  if (depth < 1e-3) return [];
  const far = { x: at.x + back.x * depth, y: at.y + back.y * depth };
  const top = roofProfileAlong(runOn, at, far);
  // Each point's house height, probed just inside the strip (and behind the wall line at its
  // start), so a point on a slope's edge finds it.
  const bottom = top.map(({ t, h }) => {
    const q = { x: at.x + t * (far.x - at.x), y: at.y + t * (far.y - at.y) };
    const nudge = t === 0 ? 0.01 : 0;
    const probe = { x: q.x + inward.x * 0.01 + back.x * nudge, y: q.y + inward.y * 0.01 + back.y * nudge };
    return { t, h: Math.min(h, houseHeight(house, probe, q)) };
  });
  // A wall faces to the right of its first point to its second: away from the run-on.
  if (back.y * inward.x - back.x * inward.y < 0) return [{ kind: 'side', wall, a: at, b: far, top, bottom }];
  const flip = (pr: Array<{ t: number; h: number }>) => pr.map((q) => ({ t: Math.round((1 - q.t) * 1000) / 1000, h: q.h })).reverse();
  return [{ kind: 'side', wall, a: far, b: at, top: flip(top), bottom: flip(bottom) }];
}

/**
 * On an existing building on HEM:EPC, a bay or conservatory roof is all flat or all pitched (the
 * converter refuses a mix, `attach_bays` and `conservatory_roof`): the refusal for a part roof
 * whose fit has both, or null. Only a mansard with an upper pitch of 0° draws both.
 */
export function partRoofEpcProblem(outline: StoreyOutline, p: RoofParameters, fit: RoofFit): string | null {
  if (!outline.part) return null;
  const flat = fit.faces.filter((face) => face.pitch === 0).length;
  if (flat === 0 || flat === fit.faces.length) return null;
  return `HEM:EPC takes a ${outline.part} roof that is all flat or all pitched. ${p.mansard ? 'Make the upper pitch more than 0°, or choose Flat.' : 'Choose Flat, or give each slope a pitch.'}`;
}

/**
 * A room in the roof or a vaulted ceiling has a wall on each edge: an edge set to abuts with no
 * storey wall above it (a free edge) draws none, so the heat loss of that side is lost. The fix is
 * the edge's chip: eaves, gable or half-hip (`nextEdgeType` leaves abuts out there). A loft keeps
 * abuts on a free edge. An `abuts` name on an edge a wall above has since made fixed is not free
 * (`namedFixed`): the fit takes it as abuts, with its wall.
 */
export function freeAbutsProblem(outline: StoreyOutline, p: RoofParameters): string | null {
  const types = roofEdgeTypes(outline, p);
  const edge = outline.edges.find((e, i) => types[i] === 'abuts' && abutsNeverValid(p, e));
  return edge ? `Nothing stands above ${edge.wall}, so the ${p.use === 'room' ? 'room' : 'roof'} has no wall on that side. Set ${edge.wall} to eaves, gable or half-hip.` : null;
}

/** Abuts is never valid on this edge: a free edge (no wall above) under a room or vaulted ceiling (`freeAbutsProblem`). The edge chip leaves it out of its cycle. */
export const abutsNeverValid = (p: Pick<RoofParameters, 'use' | 'flat'>, edge: Pick<StoreyOutline['edges'][number], 'fixed'>): boolean =>
  (p.use === 'room' || p.use === 'vaulted') && !p.flat && !edge.fixed;

/** A roof part whose room or vaulted ceiling has abuts on a free edge (`freeAbutsProblem`), as the Elements list shows it: an error at the roof, so the run stops, for a file of any writer. None for a roof drawn as its own shapes: it keeps its walls as drawn. */
export function roofAbutsNothingError(anchor: Element, elements: Element[]): string | null {
  const p = getHemieBundle(anchor)?.kind === 'roof' ? roofParameters(anchor) : undefined;
  if (!p || p.drawn) return null;
  const outline = roofOutline(elements, p);
  // An outline Vulcan cannot cut: the roof editor names it (`roofPartFit`).
  return outline && !('problem' in outline) ? freeAbutsProblem(outline, p) : null;
}

/**
 * Fits the roof to the outline with these parameters; a room in the roof sets its pitch. A room
 * the roof over it gives no heated slope is refused (`emptyRoomProblem`), not drawn as a loft with
 * no room. `alternatives`: the refusal names the Room over choices that draw a room (not when it is
 * itself trying one).
 * A lower part's roof with no pitch chosen takes the usual default or, where that passes over the roof
 * behind it, the steepest whole degree that stays below it (`defaultPitch`): nothing stores it, so it
 * follows the roof behind.
 */
export function fitRoofPart(outline: StoreyOutline, p: RoofParameters): PartRoofFit | FitProblem {
  const bare = freeAbutsProblem(outline, p);
  if (bare) return { problem: bare };
  if (p.pitchChoice !== undefined || !outline.lower || p.flat || p.use === 'room') {
    const fit = fitAtPitch(outline, p, roofPitchDegrees(p, outline.part));
    return fit;
  }
  const usual = roofPitchDegrees(p, outline.part);
  const at = (pitch: number) => fitAtPitch(outline, p, pitch);
  const first = at(usual);
  if (!('problem' in first)) return first;
  if (!first.higher) return first;
  let best: PartRoofFit | FitProblem = first;
  // The higher the pitch, the higher the roof: halve the degrees under the default.
  for (let [low, high] = [1, Math.ceil(usual) - 1]; low <= high;) {
    const pitch = Math.floor((low + high) / 2);
    const fit = at(pitch);
    if ('problem' in fit && fit.higher) high = pitch - 1;
    else {
      best = 'problem' in fit ? fit : { ...fit, defaultPitch: pitch };
      low = pitch + 1;
    }
  }
  return best;
}

/**
 * The last fits made, by their input: a room sized to its floor asks for one roof up to 14 times (`fitRoomToFloor`), and
 * a search over wall types (`soundFix`) asks for the roof the outline read its wings from (`inOwnWings`). A fit reads only
 * its input, and no reader changes it. The oldest goes first, so an open editor holds no more than these.
 */
const lastFits = new Map<string, ReturnType<typeof fitRoof>>();
const LAST_FITS = 64;
function fitOnce(input: FitRoofInput): ReturnType<typeof fitRoof> {
  const { flat, edgePitch, ...rest } = input;
  const key = JSON.stringify([rest, !!flat, edgePitch?.some((pitch) => pitch !== undefined) ? edgePitch : null]);
  const known = lastFits.get(key);
  if (known) return known;
  const fit = fitRoof(input);
  lastFits.set(key, fit);
  if (lastFits.size > LAST_FITS) lastFits.delete(lastFits.keys().next().value!);
  return fit;
}

/** The fit at one main pitch. */
function fitAtPitch(outline: StoreyOutline, p: RoofParameters, main: number): PartRoofFit | FitProblem {
  const room = roomGiven(p);
  const mansard = mansardDrawn(p) && !room ? { breakHeight: p.breakHeight, upperPitch: p.upperPitch } : undefined;
  const at = (pitch: number): PartRoofFit | FitProblem => {
    const input: FitRoofInput = {
      ring: outline.edges.map((e) => e.a),
      edges: roofEdgeTypes(outline, p),
      pitch,
      // A room in the roof sets one pitch from its measurements.
      ...(p.edgePitch && !room ? { edgePitch: outline.edges.map((e) => edgePitchOf(e, p)) } : {}),
      flat: p.flat,
      ...(given(p.halfHipHeight) ? { halfHipHeight: p.halfHipHeight } : {}),
      ...(mansard ? { mansard } : {}),
      junction: p.junction,
    };
    const fit = named(outline, fitOnce(input));
    return 'problem' in fit ? fit : { ...fit, fitted: { input, fit } };
  };
  const fit = at(main);
  if ('problem' in fit) return fit;
  if (!room) {
    // A bay's or conservatory's roof is over heated space, as the part is (`roofPieceHeated`), as is a vaulted ceiling.
    const heated = !!outline.part || p.use === 'vaulted';
    const fitted = outline.houseRoof || outline.houseFlat ? fitOrRefuse(() => intoHouseRoof(fit, outline, roofEdgeTypes(outline, p), heated)) : fit;
    return 'problem' in fitted ? fitted : withSteps(withOpenEnds(fitted, outline), outline, heated && !p.flat);
  }
  // Fit at the room's pitch (the width across the ridge does not depend on it).
  const measured = roofRoom(outline, p, fit)!;
  if ('problem' in measured) return measured;
  const atRoom = at(measured.pitch);
  return 'problem' in atRoom ? atRoom : withSteps(atRoom, outline, true);
}

/**
 * The walls where a heated roof's slope stands above a lower slope beside it (`roofSteps`): a
 * vaulted ceiling's, a room in the roof's, or a bay's or conservatory's (`heated`; the room's are cut to the room as it
 * is drawn, `stepsInRoom`). Over a loft the step is in the loft: no wall. A slope that runs on into the house roof is
 * closed by its own wall (`intoHouseRoof`).
 */
function withSteps(fit: PartRoofFit, outline: StoreyOutline, heated: boolean): PartRoofFit {
  if (!heated) return fit;
  const own = (fit.faces as PartRoofFace[]).filter((f) => !f.runOn);
  const steps = roofSteps(own).map((s): PartRoofClosure => {
    const edge = own[s.high]!.edge;
    return { kind: 'step', wall: wallContinued(outline, s.a, s.b), from: outline.edges[edge]?.wall || `edge ${edge + 1}`, a: s.a, b: s.b, top: profileInOrder(s.top, 5), bottom: profileInOrder(s.bottom, 5) };
  });
  return steps.length ? { ...fit, closures: [...(fit.closures ?? []), ...steps] } : fit;
}

/**
 * The storey wall a step's wall a→b continues: the longest outline edge in line with it (to the rounding of the plan,
 * `ROUNDING_M`) that meets one of its ends; '' with none. Of two as long, the first in the outline: both their middles
 * are as far from the step's, so no nearer one exists.
 */
export function wallContinued(outline: StoreyOutline, a: P, b: P): string {
  const len = dist(a, b);
  const inLine = (q: P) => Math.abs(cross(a, b, q)) / len <= ROUNDING_M;
  const meets = (e: OutlineEdge) => [e.a, e.b].some((q) => dist(q, a) <= ROUNDING_M || dist(q, b) <= ROUNDING_M);
  const edges = outline.edges.filter((e) => e.wall && inLine(e.a) && inLine(e.b) && meets(e));
  return edges.reduce<OutlineEdge | undefined>((best, e) => (!best || dist(e.a, e.b) > dist(best.a, best.b) ? e : best), undefined)?.wall ?? '';
}

/**
 * The fit's refusal of a part with no slope (`BARE_FIT`), or of a slope that rises past the ridge (`PAST_FIT`), with the
 * slope named by its wall, and the part with no slope by the first of the fit's walls (`bare`). Its fix is to draw the roof
 * planes; `roofPartFit`, which reads the model, names a wall to set where one draws a roof the check passes (`soundFix`).
 */
function named(outline: StoreyOutline, fit: RoofFit | FitRefusal): RoofFit | FitProblem {
  if (!('problem' in fit) || !fit.bare) return fit;
  const bare = fit.bare.filter((k) => !outline.edges[k]!.fixed && outline.edges[k]!.wall);
  const from = fit.slope === undefined ? undefined : outline.edges[fit.slope]!.wall;
  const beside = bare[0] === undefined ? undefined : outline.edges[bare[0]]!.wall;
  const said = fit.slope !== undefined ? `${from ? `The slope from ${from}` : 'A slope'} rises past the ridge.`
    : beside ? `No slope covers the part of the roof beside ${beside}.` : undefined;
  return said ? { problem: `${said} Draw the roof planes.`, said, bare } : { problem: fit.problem };
}

/** The end walls over the edges where the storey opens into a taller part (`StoreyOutline.openBeside`): from these eaves to that part's wall heads. */
function withOpenEnds(fit: PartRoofFit, outline: StoreyOutline): PartRoofFit {
  if (!outline.openBeside) return fit;
  const ends: PartRoofClosure[] = outline.openBeside.map(({ a, b, rise }) => ({
    kind: 'end', wall: outline.edges.find((e) => e.a === a)?.wall ?? '', a, b,
    top: [{ t: 0, h: rise }, { t: 1, h: rise }], bottom: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
  }));
  return { ...fit, closures: [...(fit.closures ?? []), ...ends] };
}

/**
 * A room in the roof with no floor: the roof over the room stays below the knee wall height, so
 * the draw has no heated slope (a room over a strip of roof behind a wing). The draw refuses it.
 * The fixes are the whole roof and the whole wings of Room over that draw a floor, by their labels,
 * and drawing the roof planes. Null for any other roof. With the floor area a file states (`roomFloor`), a room over
 * more than one ridge that takes under half of it is refused the same way: what is left is a piece
 * of one slope, which HEM:EPC refuses for its gables.
 */
export function emptyRoomProblem(outline: StoreyOutline, p: RoofParameters, fit: PartRoofFit, offset: number, stated?: number): string | null {
  const span = roomSpan(outline, fit, p);
  const least = stated !== undefined && fit.wings.length > 1 && !('problem' in span) && !span.across ? stated / 2 : 0;
  const floored = (q: RoofParameters, f: PartRoofFit | { problem: string }) => {
    if ('problem' in f) return false;
    const room = roofRoom(outline, q, f);
    return !room || 'problem' in room || (roofPieces(f, room).some((piece) => piece.kind === 'slope') && roomPiecesFloor(f, room) >= least);
  };
  if (p.use !== 'room' || floored(p, fit)) return null;
  // As choosing Room over sets it: the room starts again at the wing's full length.
  const draws = (choice: RoomOverChoice) => {
    const q = { ...p, ...choice.set };
    const f = fitRoofPart(outline, q);
    return !('problem' in f) && roofRoom(outline, q, f) !== null && floored(q, f);
  };
  const now = p.roomWing === undefined ? undefined : outlineWallName(outline, p.roomWing);
  const choices = roomOverChoices(outline, fit, offset).filter((c) => !c.set.roomArm && (c.set.roomWing !== now || p.roomArm) && draws(c));
  const where = p.roomWing === undefined ? 'The roof' : 'The roof over this wing';
  const set = choices.length ? `Set ${ROOM_FIELD_LABELS.roomWing} to ${choices.map((c) => c.label).join(' or ')}, or draw the roof planes.` : 'Draw the roof planes.';
  const room = roofRoom(outline, p, fit);
  const floor = room && !('problem' in room) ? roundToTwoDecimals(roomPiecesFloor(fit, room)) : 0;
  const has = floor > 0 ? `the room has a floor area of ${floor} m², and the saved model gives ${roundToTwoDecimals(stated!)} m²` : 'the room has no floor';
  return `${where} is too low for the room: ${has}. ${set}`;
}

/** The Room over choice for a room under the whole roof. */
export const WHOLE_ROOF_LABEL = 'Whole roof';

/**
 * Each wing's Room over label: the way it runs from the rest of the roof. Of the wings closed at both ends the largest is
 * the main wing, and another is named by its side of it. Two with one name are numbered.
 */
export function roofWingLabels(wings: RoofSpan[], offset: number): string[] {
  const closed = wings.filter((w) => !w.open?.some(Boolean));
  const main = closed.reduce<RoofSpan | undefined>((best, w) => (!best || w.w * w.length > best.w * best.length ? w : best), undefined);
  const middle = (w: RoofSpan) => spanPoint(w, w.lo + w.length / 2, (w.across![0] + w.across![1]) / 2);
  return wings.map((w) => {
    const faces = wingFaces(w, offset);
    if (faces !== null) return `${formatOrientationLabel(faces, 'long')} wing`;
    if (w === main) return 'Main wing';
    if (w.open?.[0]) return 'Middle wing';
    const n = acrossAxis(main!.ax);
    const [from, to] = [middle(main!), middle(w)];
    const side = Math.sign((to.x - from.x) * n.x + (to.y - from.y) * n.y) || 1;
    return `${formatOrientationLabel(wayFaces({ x: n.x * side, y: n.y * side }, offset), 'long')} wing`;
  }).map((name, i, all) => (all.filter((m) => m === name).length > 1 ? `${name} ${all.slice(0, i + 1).filter((m) => m === name).length}` : name));
}

/** A choice of Room over: its label, the wing or part of one the room is under (none: the whole roof), and what choosing it sets. */
export interface RoomOverChoice {
  /** Its key in the field: unlike any other's. */
  value: string;
  label: string;
  /** The room starts again at the full length there. */
  set: Pick<RoofParameters, 'roomWing' | 'roomArm' | 'roomAt' | 'roomLength' | 'roomPosition'>;
}

/**
 * Room over's choices: the whole roof, each wing (`roofWings`), and each end of a wing beside the parts that join its
 * sides (`roofArms`), each by the wall that names it. One no wall names alone cannot be picked.
 */
export function roomOverChoices(outline: StoreyOutline, fit: RoofFit | null, offset: number): RoomOverChoice[] {
  const wings = fit ? roofWings(fit) : [];
  const labels = roofWingLabels(wings, offset);
  const arms = wings.map(roofArms);
  const choice = (label: string, wall?: string | null, roomArm?: true): RoomOverChoice[] => (wall === null ? [] : [{
    value: `${roomArm ? 'arm' : wall ? 'wing' : 'roof'}:${wall ?? ''}`, label, set: { roomWing: wall, roomArm, roomAt: undefined, roomLength: undefined, roomPosition: undefined },
  }]);
  return [
    ...choice(WHOLE_ROOF_LABEL),
    ...wings.flatMap((wing, i) => choice(labels[i]!, wingWall(outline, wings, wing))),
    ...arms.flatMap((of, i) => of.flatMap((arm) => {
      const [end] = [0, 1].filter((k) => !arm.open![k]);
      const way = wings[i]!.ax;
      // Each end is named by the way it is from the middle of its wing; a stretch between two parts is its middle.
      const place = end === undefined ? 'middle' : `${formatOrientationLabel(wayFaces(end ? way : { x: -way.x, y: -way.y }, offset), 'long').toLowerCase()} end`;
      return choice(`${labels[i]}, ${place}`, wingWall(outline, arms.flat(), arm), true);
    })),
  ];
}

/** The choice of Room over that puts the room over `span` (`roomSpan`); undefined for none. */
export function roomOverChoice(outline: StoreyOutline, choices: RoomOverChoice[], fit: RoofFit, span: RoofSpan | null): RoomOverChoice | undefined {
  const at = (of: RoofSpan) => JSON.stringify([!!of.across, of.lo, of.length, of.ax]);
  return choices.find(({ set }) => {
    const its = roomSpan(outline, fit, set);
    return span && !('problem' in its) && at(its) === at(span);
  });
}

/**
 * One eaves edge and other free edges: the roof an earlier editor read as mono. The open fixes that correct what it drew
 * read this, not `roofShape`, which now also reads eaves that step as one: a model saved with those was drawn otherwise.
 */
const oneEavesEdge = (outline: StoreyOutline, p: RoofParameters): boolean => {
  if (p.flat || mansardDrawn(p)) return false;
  const free = roofEdgeTypes(outline, p).filter((_, i) => !outline.edges[i].fixed);
  return free.filter((t) => t === 'eaves').length === 1 && free.length > 1 && !free.includes('half-hip');
};

/** Eaves within 5° of one direction face one way (`roofShape`). */
const EAVES_ONE_WAY_COS = Math.cos((5 * Math.PI) / 180);

/**
 * The shape the edges make, as drawn: a mansard or gambrel only once its break height and upper
 * pitch are given. `picked` is the Shape field's view: mansard as soon as it is picked.
 */
export function roofShape(outline: StoreyOutline, p: RoofParameters, picked = false): RoofShape {
  if (p.flat) return 'flat';
  const types = roofEdgeTypes(outline, p);
  const free = types.filter((_, i) => !outline.edges[i].fixed);
  const has = (t: RoofEdgeType) => free.includes(t);
  if (picked ? p.mansard : mansardDrawn(p)) return has('gable') ? 'gambrel' : 'mansard';
  // Eaves that face one way are one eaves (a lean-to whose eaves step): within EAVES_ONE_WAY_COS, for a plan drawn from a map.
  const eaves = outline.edges.filter((e, i) => !e.fixed && types[i] === 'eaves').map((e) => ({ x: (e.b.x - e.a.x) / dist(e.a, e.b), y: (e.b.y - e.a.y) / dist(e.a, e.b) }));
  const oneWay = eaves.length > 0 && eaves.every((u) => u.x * eaves[0]!.x + u.y * eaves[0]!.y >= EAVES_ONE_WAY_COS);
  if (oneWay && free.length > eaves.length && !has('half-hip')) return 'mono';
  // A mid-terrace: its party walls are the gable ends, so slopes on every free edge are gable ends.
  if (free.every((t) => t === 'eaves')) return midTerrace(outline) ? 'gable' : 'hipped';
  if (free.every((t) => t === 'eaves' || t === 'gable')) return 'gable';
  if (free.every((t) => t === 'eaves' || t === 'half-hip')) return 'half-hip';
  return 'custom';
}

/** What the roof still needs, all of it at once, and the first field to fill: a mansard's break height and upper pitch, a half-hip's height, a room's measurements. */
export function roofBlankNotice(name: string, outline: StoreyOutline, p: RoofParameters): { message: string; field: keyof RoofParameters } | null {
  if (p.flat) return null;
  const blank: Array<[keyof RoofParameters, string]> = [];
  if (p.mansard) {
    if (!given(p.breakHeight)) blank.push(['breakHeight', 'a break height']);
    if (!given(p.upperPitch)) blank.push(['upperPitch', 'an upper pitch']);
  }
  if (roofEdgeTypes(outline, p).includes('half-hip') && !given(p.halfHipHeight)) blank.push(['halfHipHeight', 'a half-hip height']);
  if (p.use === 'room') {
    const setIn = p.roomWalls === 'set-in';
    if (setIn && !given(p.roomWidth)) blank.push(['roomWidth', 'a width']);
    if (!setIn && !given(p.kneeWallHeight)) blank.push(['kneeWallHeight', 'a knee wall height']);
    if (!given(p.maxCeilingHeight)) blank.push(['maxCeilingHeight', 'a max ceiling height']);
  }
  if (blank.length === 0) return null;
  return { message: `Give ${name} ${fieldList(blank.map(([, words]) => words))}.`, field: blank[0]![0] };
}

/** The edge types a shape writes: gables or half-hips on each wing's ends; mono, low along the longest free edge. Walls in line take one type (`StoreyOutline.whole`). */
export function shapeEdges(split: StoreyOutline, fit: RoofFit | null, shape: Exclude<RoofShape, 'custom' | 'flat'>): Record<string, RoofEdgeType> {
  const outline = { ...split, edges: linesOf(split) };
  const out: Record<string, RoofEdgeType> = {};
  const free = outline.edges.filter((e) => !e.fixed && e.wall);
  if (shape === 'mono') {
    // Low along the longest wall with all of the outline on its inner side, so its one slope covers the plan; else the longest.
    const ring = outline.edges.map((e) => e.a);
    const turn = Math.sign(ring.reduce((sum, p, i) => sum + p.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * p.y, 0)) || 1;
    // Within ON_LINE_M: a plan drawn from a map is out by a few centimetres.
    const outer = free.filter((e) => ring.every((r) => turn * cross(e.a, e.b, r) > -ON_LINE_M * dist(e.a, e.b)));
    const longest = (edges: OutlineEdge[]) => edges.reduce<OutlineEdge | null>((best, e) => (!best || dist(e.a, e.b) > dist(best.a, best.b) ? e : best), null);
    const low = longest(outer) ?? longest(free);
    for (const e of free) out[e.wall] = e === low ? 'eaves' : 'gable';
    return out;
  }
  const end: RoofEdgeType = shape === 'half-hip' ? 'half-hip' : 'gable';
  const partyEnd = partyEnds(outline);
  const ends = new Set(free.filter((e) => (partyEnd ? partyEnd(e) : isWingEnd(e, fit))));
  // A wing whose free walls are all ends (a short link in an H) has no slope: its walls stay eaves.
  if (!partyEnd && fit) {
    for (let w = 0; w < fit.cut.length; w += 1) {
      const own = free.filter((e) => wingOf(e, fit) === w);
      if (own.length > 0 && own.every((e) => ends.has(e))) for (const e of own) ends.delete(e);
    }
  }
  for (const e of free) out[e.wall] = shape === 'gable' || shape === 'gambrel' || shape === 'half-hip' ? (ends.has(e) ? end : 'eaves') : 'eaves';
  return out;
}

/**
 * The edges of a fitted roof on its outline now when an edge's kind (a party wall, a wall above)
 * changed since its edges were written, so the shape picked stays. Each free edge keeps the type it
 * has when they still give that shape: a lean-to keeps its eaves, so its high side and pitch, and a
 * stepped eaves line stays one slope. Else the shape writes them again (`shapeEdges`). The shape is
 * read on `then`, the outline they were written for: by default the outline now with each fixed
 * edge they name read as free (`shapeEdges` names free edges only). Null when no kind changed, or
 * the shape was custom or flat.
 */
export function edgesAfterKindChange(now: StoreyOutline, p: RoofParameters, fit: RoofFit | null, then: StoreyOutline = namedFixedAsFree(now, p)): Record<string, RoofEdgeType> | null {
  if (now.edges.length === then.edges.length && now.edges.every((e, i) => e.fixed === then.edges[i]!.fixed)) return null;
  const shape = roofShape(then, p);
  if (shape === 'custom' || shape === 'flat') return null;
  const shaped = withInLineTypes(now, p, shapeEdges(now, fit, shape === 'mansard' ? 'hipped' : shape === 'gambrel' ? 'gable' : shape));
  if (now.edges.length === then.edges.length) {
    const was = roofEdgeTypes(then, p);
    // A wall that was a party wall takes the type the edges still give it (a fit refused), else the
    // gable it read as only where the shape gives it a gable too: a long wall freed again is eaves.
    const freed = (wall: string) => p.edges?.[wall] ?? (shaped[wall] === 'gable' ? 'gable' : undefined);
    const kept = Object.fromEntries(now.edges.flatMap((e, i) => (!e.fixed && e.wall ? [[e.wall, then.edges[i]!.fixed ? freed(e.wall) : was[i]!]] : [])));
    const types = Object.values(kept);
    // The shape read on `then` is no guide when it had no free eaves (an eaves wall was made a party wall, and the fit refused).
    const thenEaves = was.some((t, i) => t === 'eaves' && !then.edges[i]!.fixed);
    if (types.includes('eaves') && !types.includes(undefined) && !types.includes('abuts') && (!thenEaves || roofShape(now, { ...p, edges: kept as Record<string, RoofEdgeType> }) === shape)) {
      return withInLineTypes(now, p, kept as Record<string, RoofEdgeType>);
    }
  }
  return shaped;
}

/** A wall in line the edges name no type for keeps its own. */
const withInLineTypes = (now: StoreyOutline, p: RoofParameters, edges: Record<string, RoofEdgeType>): Record<string, RoofEdgeType> => ({
  ...Object.fromEntries(linesOf(now).flatMap((line) => line.pieces ?? []).flatMap((e) => (!e.fixed && p.edges?.[e.wall] !== undefined ? [[e.wall, p.edges[e.wall]!]] : []))),
  ...edges,
});

/**
 * The fixed edges whose wall the roof's edge types name, and no free edge has. A draw writes no
 * name for a fixed edge (`buildRoofDraft`), so each was free when the roof was last drawn.
 */
const namedFixed = (outline: StoreyOutline, p: Pick<RoofParameters, 'edges'>) => outline.edges.filter((e) => e.fixed && e.wall && p.edges?.[e.wall] !== undefined
  && !outline.edges.some((f) => !f.fixed && f.wall === e.wall));
const namedFixedAsFree = (outline: StoreyOutline, p: RoofParameters): StoreyOutline => {
  const named = namedFixed(outline, p);
  return { ...outline, edges: outline.edges.map((e) => (named.includes(e) ? { ...e, fixed: null } : e)) };
};
/**
 * The fixed edges the edge types name when, read as free, they give another shape: an earlier
 * editor kept the edge types it wrote while they were free, so the Shape field reads another shape
 * (Gable ends read as Mono). None when the shape is the same. A party edge reads as a gable
 * whatever its name says (`roofEdgeTypes`): the address estimate names its party walls too.
 */
const staleNamedFixed = (outline: StoreyOutline, p: RoofParameters): OutlineEdge[] => {
  const named = namedFixed(outline, p);
  return named.length && roofShape(outline, p, true) !== roofShape(namedFixedAsFree(outline, p), p, true) ? named : [];
};
/** The edge types less the names of fixed edges (`namedFixed`). */
const withoutNamedFixed = (outline: StoreyOutline, p: RoofParameters): RoofParameters['edges'] => {
  const named = new Set(namedFixed(outline, p).map((e) => e.wall));
  return Object.fromEntries(Object.entries(p.edges ?? {}).filter(([wall]) => !named.has(wall))) as RoofParameters['edges'];
};

/** A shape's name as the Shape field shows it: with its party gables named on an outline with a party wall. */
export function roofShapeLabel(outline: StoreyOutline, shape: RoofShape): string {
  const party = outline.edges.filter((e) => e.fixed === 'party').length;
  return party && shape !== 'flat' && shape !== 'custom' ? `${ROOF_SHAPE_LABELS[shape]}, ${party > 1 ? 'party gables' : 'party gable'}` : ROOF_SHAPE_LABELS[shape];
}

/** Two party walls end the ridge: no free edge can be a hip or gable end. */
export function midTerrace(outline: StoreyOutline): boolean {
  const ends = partyEnds(outline);
  return !!ends && outline.edges.filter((e) => e.fixed === 'party').length > 1 && !outline.edges.some((e) => !e.fixed && ends(e));
}

/**
 * On a four-edge outline with a party wall, the ridge runs off the party wall: the other end is the
 * free edge parallel to it (a semi or end terrace). A mid-terrace's two party walls are both ends,
 * so its gable roof has no free end. Null on any other outline, or party walls at a corner, where
 * the wings decide.
 */
function partyEnds(outline: StoreyOutline): ((e: OutlineEdge) => boolean) | null {
  if (outline.edges.length !== 4) return null;
  const party = outline.edges.filter((e) => e.fixed === 'party');
  if (!party.length) return null;
  const parallel = (e: OutlineEdge, f: OutlineEdge) => Math.abs(cross({ x: 0, y: 0 }, { x: e.b.x - e.a.x, y: e.b.y - e.a.y }, { x: f.b.x - f.a.x, y: f.b.y - f.a.y })) < 0.2 * dist(e.a, e.b) * dist(f.a, f.b);
  // A corner house's party walls meet at a corner: they do not fix the ridge, the wings do.
  if (!party.every((f) => parallel(f, party[0]))) return null;
  return (e) => party.some((f) => parallel(e, f));
}

/** The wing of the cut (`RoofFit.cut`) the edge lies on a side of; -1 for none. A mono roof over an L is one wing, but a shape picked for it ends each arm. */
function wingOf(e: OutlineEdge, fit: RoofFit | null): number {
  return fit?.cut.findIndex((w) => w.some((p, i) => {
    const q = w[(i + 1) % w.length];
    const tol = 1e-3 * dist(p, q);
    const along = (r: P) => ((r.x - p.x) * (q.x - p.x) + (r.y - p.y) * (q.y - p.y)) / dist(p, q);
    const within = (r: P) => Math.abs(cross(p, q, r)) < tol && along(r) > -LINE_TOL_M && along(r) < dist(p, q) + LINE_TOL_M;
    return within(e.a) && within(e.b);
  })) ?? -1;
}

/**
 * An edge across the short side of the wing it bounds; of a square wing (its long side is then the plan's rounding),
 * across its own ridge. The edge lies on that side, not only on its line: an L's front wall runs along two wings,
 * and is the end of neither.
 */
function isWingEnd(e: OutlineEdge, fit: RoofFit | null): boolean {
  const at = wingOf(e, fit);
  if (!fit || at < 0) return false;
  const wing = fit.cut[at]!;
  const sides = wing.map((p, i) => ({ p, q: wing[(i + 1) % wing.length] }));
  const longest = sides.reduce((best, s) => (dist(s.p, s.q) > dist(best.p, best.q) ? s : best));
  const square = sides.every((s) => dist(s.p, s.q) > 0.98 * dist(longest.p, longest.q));
  const ridge = square ? fit.wingRidges[at] : null;
  const [from, to] = ridge ? [ridge.a, ridge.b] : [longest.p, longest.q];
  const u = { x: (to.x - from.x) / dist(from, to), y: (to.y - from.y) / dist(from, to) };
  const v = { x: (e.b.x - e.a.x) / dist(e.a, e.b), y: (e.b.y - e.a.y) / dist(e.a, e.b) };
  return Math.abs(u.x * v.x + u.y * v.y) < 0.2;
}

/**
 * Turn: gable ends move one edge round; a mono roof's low side moves to the next free edge. Only on
 * a single four-edge wing; null there when the roof is fixed, and on any other outline.
 */
export function turnedEdges(outline: StoreyOutline, p: RoofParameters): Record<string, RoofEdgeType> | null {
  if (outline.edges.length !== 4) return null;
  const shape = roofShape(outline, p);
  const types = roofEdgeTypes(outline, p);
  const n = outline.edges.length;
  if (shape === 'mono') {
    const low = types.findIndex((t, i) => t === 'eaves' && !outline.edges[i].fixed);
    for (let k = 1; k < n; k += 1) {
      const next = (low + k) % n;
      if (outline.edges[next].fixed || !outline.edges[next].wall) continue;
      return { ...p.edges, [outline.edges[low].wall]: 'gable', [outline.edges[next].wall]: 'eaves' };
    }
    return null;
  }
  if (outline.edges.some((e) => e.fixed || !e.wall) || !types.some((t) => t === 'gable' || t === 'half-hip')) return null;
  return Object.fromEntries(outline.edges.map((e, i) => [e.wall, types[(i + n - 1) % n]]));
}

/** A shape's name, as the roof editor's Shape field shows it. */
export const ROOF_SHAPE_LABELS: Record<RoofShape, string> = {
  hipped: 'Hipped', gable: 'Gable ends', 'half-hip': 'Half-hip', mono: 'Mono', flat: 'Flat', mansard: 'Mansard', gambrel: 'Gambrel', custom: 'Custom',
};

/** A room in the roof's fields as the part editor labels them (`RoomFields`), by tooltip key (`Roof:<key>`). */
export const ROOM_FIELD_LABELS = {
  roomWalls: 'Walls at the foot of the slopes',
  roomWidth: 'Width',
  kneeWallHeight: 'Knee wall height',
  maxCeilingHeight: 'Max ceiling height',
  ceilingWidth: 'Flat ceiling width',
  fullWidth: 'Full width',
  length: 'Length',
  roomPosition: 'Room position',
  roomWing: 'Room over',
  roomPitch: 'Room pitch',
  gables: 'Gables',
} as const;

/**
 * The roof part editor's fields a row goes to (RoofPartFields `data-field-key`): the part's own parameters. A row on a
 * roof part's member that names one of them opens the part; any other field is the member's own (`checkTargetSelection`).
 */
export const ROOF_PART_FIELD_KEYS: ReadonlySet<string> = new Set<keyof RoofParameters>(['use', 'roomWing', 'roomLength', 'roomWidth', 'kneeWallHeight', 'maxCeilingHeight', 'ceilingWidth', 'breakHeight', 'upperPitch', 'halfHipHeight']);

/** Room over shows while the roof has wings or the room names one (the roof editor, the open's floor line). */
export const roomOverShown = (p: Pick<RoofParameters, 'roomWing'>, wings: RoofSpan[]) => wings.length > 0 || p.roomWing !== undefined;

/** The room's fields that set its floor, as the roof editor shows them: Room over, Width (set-in walls only) and Length. */
export function roomFloorFields(p: Pick<RoofParameters, 'roomWing' | 'roomWalls'>, wings: RoofSpan[]): string {
  return fieldList(roomFloorFieldNames(p, wings));
}

/** {@link roomFloorFields} as the fields' names. */
export function roomFloorFieldNames(p: Pick<RoofParameters, 'roomWing' | 'roomWalls'>, wings: RoofSpan[]): string[] {
  return [...(roomOverShown(p, wings) ? [ROOM_FIELD_LABELS.roomWing] : []), ...(p.roomWalls === 'set-in' ? [ROOM_FIELD_LABELS.roomWidth] : []), ROOM_FIELD_LABELS.length];
}

/** "a", "a and b", "a, b and c". */
const fieldList = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The fix for a room's floor area that is not the EPC's: check the fields that set it, at least one. */
export const roomSurveyLine = (names: readonly string[]): string => `Check the room's ${fieldList(names)} against the survey.`;

/** The choices of Walls at the foot of the slopes. Common is stored as no value. */
export const ROOM_WALLS_OPTIONS = [{ value: 'common', label: 'Common' }, { value: 'set-in', label: 'Set in' }] as const;

const pitchChoiceTag = (p: Pick<RoofParameters, 'pitchChoice'>) => (p.pitchChoice === undefined ? {} : { pitch_choice: p.pitchChoice });

interface RoofDraftInput {
  outline: StoreyOutline;
  fit: PartRoofFit;
  parameters: RoofParameters;
  existingNames: Iterable<string>;
  existingBundleIds?: Iterable<string>;
  globalOrientationOffset: number;
  bundleId?: string;
  bundleName?: string;
  names?: Record<string, string>;
  /** What the user set on the hand-drawn planes the fit replaces, when they agree. */
  fabric?: Record<string, unknown>;
  /** What the user set on each storey wall, by name: a gable or knee wall continuing it takes it. */
  wallFabric?: Record<string, Record<string, unknown>>;
  /** What an outside tool states for the walls over a storey wall, by its name, as extra_json fields, in place of `wallFabric` (`RoofParameters.memberFabric`). */
  overWallFabric?: Record<string, Record<string, unknown>>;
  /** The fabric of the members of each kind (as `authoredFields`), over `fabric` (`memberKindFabric`). */
  kindFabric?: GroupFabric;
  /** The kinds whose fabric is that of the roof's drawn members: a wall over a storey wall takes it whole (`roofWallHolds`). */
  copiedKinds?: ReadonlySet<MemberKind>;
  /** The floors under the roof (`roofFloors`): its unheated slopes are cut where they meet. */
  floors?: FloorUnderOutline[];
  /** What an outside tool states for the members over each floor, as extra_json fields, over `kindFabric` (`RoofParameters.memberFabric`). */
  floorFabric?: Record<string, KindFabric>;
  /** A part's roof: the part's name (its walls' names start with it), and the glazed share of each slope. */
  partName?: string;
  glazing?: number;
}

function uniqueStem(existingNames: Iterable<string>): string {
  const names = [...existingNames];
  for (let i = 1; ; i += 1) {
    const stem = `Roof ${i}`;
    if (!names.some((name) => name === stem || name.startsWith(`${stem} `))) return stem;
  }
}

/** The part of a face where f ≤ 0 (f linear over the face). */
function cut(poly: P3[], f: (q: P3) => number): P3[] {
  return poly.flatMap((q, i) => {
    const r = poly[(i + 1) % poly.length];
    const [fq, fr] = [f(q), f(r)];
    const out = fq <= 0 ? [q] : [];
    if ((fq < 0 && fr > 0) || (fq > 0 && fr < 0)) {
      const t = fq / (fq - fr);
      out.push({ x: q.x + t * (r.x - q.x), y: q.y + t * (r.y - q.y), z: q.z + t * (r.z - q.z) });
    }
    return out;
  });
}

/** The part of a face where z lies in [lo, hi] (z linear over the face). */
const clipZ = (ring: P3[], lo: number, hi: number): P3[] => cut(cut(ring, (q) => lo - q.z), (q) => q.z - hi);

/** Half the centimetre a height is saved to (m): two corners this near in height are level as saved. */
const LEVEL_AS_SAVED_M = 0.005;
/**
 * The ring from its foot: the longest edge with both corners level with its lowest (`LEVEL_AS_SAVED_M`), not a stub a
 * corner the plan's rounding left beside another. Where no edge is, as it is.
 */
function footFirst(ring: P3[]): P3[] {
  if (!ring.length) return ring;
  const low = Math.min(...ring.map((q) => q.z));
  const next = (k: number) => ring[(k + 1) % ring.length]!;
  const i = ring.reduce((best, q, k) => (Math.abs(q.z - low) <= LEVEL_AS_SAVED_M && Math.abs(next(k).z - low) <= LEVEL_AS_SAVED_M
    && (best < 0 || dist(q, next(k)) > dist(ring[best]!, next(best))) ? k : best), -1);
  return i <= 0 ? ring : [...ring.slice(i), ...ring.slice(0, i)];
}

/**
 * The way a face faces as saved, and whether its first edge is not its foot. A sloped face faces down its plane (`ring`,
 * as fitted), whatever its edges. Its first edge (of `coordinates`, as saved) is its foot where it is level with the
 * lowest corner (`LEVEL_AS_SAVED_M`) and faces that way too (`FOOT_FACES_DEG`); else the face is sized by the way it
 * faces (the axis), not by that edge. A flat face faces as its first edge does.
 */
export function slopeFacing(ring: P3[], coordinates: P[], sloped: boolean, offset: number): { orientation360: number; footless: boolean } {
  const [a, b] = coordinates as [P, P];
  const first = orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, offset);
  if (!sloped) return { orientation360: Math.round((first ?? 0) * 100) / 100, footless: false };
  const orientation360 = planeOrientation(ring, offset);
  const low = Math.min(...ring.map((q) => q.z));
  return { orientation360, footless: ring[0]!.z - low > LEVEL_AS_SAVED_M || ring[1]!.z - low > LEVEL_AS_SAVED_M
    || first === null || Math.abs(shortestSignedCompassDeltaDeg(first, orientation360)) > FOOT_FACES_DEG };
}

/** How far (°) a first edge can face from its plane's way and be its foot: a short foot's millimetre turns it this much. */
const FOOT_FACES_DEG = 0.1;
/** The way a sloped face faces (°, as stored, after `offset`): down its plane, whatever its ring's edges. */
function planeOrientation(ring: P3[], offset: number): number {
  const z = facePlane(ring);
  const o = ring[0]!;
  const [gx, gy] = [z({ x: o.x + 1, y: o.y }) - z(o), z({ x: o.x, y: o.y + 1 }) - z(o)];
  const deg = (Math.atan2(-gx, -gy) * 180) / Math.PI - offset;
  return Math.round((((deg % 360) + 360) % 360) * 100) / 100 % 360;
}

const planAreaOf = (ring: P[]) => Math.abs(ring.reduce((s, q, j) => s + cross({ x: 0, y: 0 }, q, ring[(j + 1) % ring.length]), 0)) / 2;

/**
 * A room gable's top: the roof's height above the room's floor, capped at the max ceiling height,
 * along the part of the edge where it is at least the knee wall height (between set-in walls).
 */
export function roomGable(profile: Array<{ t: number; h: number }>, room: RoofRoom): { t0: number; t1: number; top: Array<{ t: number; h: number }> } | null {
  const raw = profile.map((q) => ({ t: q.t, h: q.h + room.shift }));
  const pts: Array<{ t: number; h: number }> = [];
  raw.forEach((q, i) => {
    pts.push(q);
    const r = raw[i + 1];
    if (!r) return;
    for (const level of [room.hw, room.hv]) {
      if ((q.h - level) * (r.h - level) < 0) pts.push({ t: q.t + ((level - q.h) / (r.h - q.h)) * (r.t - q.t), h: level });
    }
  });
  const all = pts.filter((q) => q.h >= room.hw - 1e-6).sort((x, y) => x.t - y.t).map((q) => ({ t: q.t, h: roundToTwoDecimals(Math.min(q.h, room.hv)), raw: q.h }));
  // From the last point at the knee height before the roof rises to the first after it, as drawn
  // (to the centimetre): where a line runs on past the roof's faces, the roof lies at the floor
  // (a knee height of 0) and there is no wall, so a flat run there would be a wall of no height.
  const low = (q: { h: number; raw: number }) => Math.min(q.h, q.raw) <= room.hw + 1e-6;
  let [i0, i1] = [0, all.length - 1];
  while (i0 < i1 && low(all[i0]) && low(all[i0 + 1])) i0 += 1;
  while (i1 > i0 && low(all[i1]) && low(all[i1 - 1])) i1 -= 1;
  const kept = all.slice(i0, i1 + 1);
  if (kept.length < 2) return null;
  const [t0, t1] = [kept[0].t, kept[kept.length - 1].t];
  if (t1 - t0 < 1e-6) return null;
  const top = profileInOrder(kept.map((q) => ({ t: (q.t - t0) / (t1 - t0), h: q.h })), 5);
  return { t0, t1, top };
}

/** A roof plane's width and height as the draw stores them: a slope's from its plane (its foot first), a flat one's from its first edge. */
function planeSize(coordinates: P3[], sloped: boolean, pitch: number, orientation360: number, extra: Record<string, unknown>, offset: number): { width: number; height: number } {
  const dims = sloped ? deriveSlopedElementDimensions({ coordinates, pitch, type: 'BuildingElementOpaque', orientation360, extra_json: extra } as never, offset) : null;
  const width = dist(coordinates[0], coordinates[1]);
  return { width: dims?.width ?? roundToTwoDecimals(width), height: dims?.height ?? roundToTwoDecimals(planAreaOf(coordinates) / width) };
}

/**
 * Roof planes an earlier version saved as rings that cross themselves: a corner drawn twice or a
 * spike, where a cut lay on a face's edge (`roofPieces` now takes each ring through `cleanRings`).
 * Each takes the ring the draw makes now, the same plane without the repeat, and the width and
 * height the draw gives it (`planeSize`). The open notice lists each. A ring that splits in two,
 * or has no area, is not one plane: the open draws that roof again (`roofPartsFromParametersOnOpen`).
 * A slope an earlier draw sized at its unrounded pitch (marked as typed, its height the plane's at a
 * pitch that rounds to the stored one) takes its plane's height, and the mark goes. Any other
 * height is one the user typed, and stays.
 */
/** Half the step of a stored pitch (2 dp, °): any pitch within this of it rounds to it. */
const PITCH_STORED_HALF_STEP = 0.005;

export function roofRingsOnOpen(elements: Element[], offset: number): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const key = (q: P) => `${Math.round(q.x * 1e3)},${Math.round(q.y * 1e3)}`;
  for (const e of elements) {
    if (getHemieBundle(e)?.kind !== 'roof' || (e.coordinates?.length ?? 0) < 3) continue;
    const rings = cleanRings(e.coordinates);
    if (rings.length !== 1) continue;
    if (rings[0] === e.coordinates) {
      const { height, pitch, _heightUserOverride: typed } = e as { height?: number; pitch?: number; _heightUserOverride?: boolean };
      if (!typed || height === undefined || pitch === undefined) continue;
      const at = (by: number) => deriveSlopedElementDimensions({ ...e, pitch: pitch + by } as Element, offset)?.height;
      const [plane, low, high] = [at(0), at(-PITCH_STORED_HALF_STEP), at(PITCH_STORED_HALF_STEP)];
      if (plane === undefined || low === undefined || high === undefined || height === plane) continue;
      // The height the plane has at a pitch that rounds to the stored one, and no other.
      if (height < Math.min(low, high) - 1e-9 || height > Math.max(low, high) + 1e-9) continue;
      changed[e.id] = { ...e, height: plane, _heightUserOverride: false } as Element;
      lines.push(openNoticeLine({ what: `${e.name} height`, before: `${height} m`, after: `${plane} m`, why: 'an earlier version used a pitch more exact than the one it saved' }));
      continue;
    }
    const coordinates = rings[0]!;
    const repeated = e.coordinates.some((q, i) => key(q) === key(e.coordinates[(i + 1) % e.coordinates.length]!));
    const why = `an earlier version drew ${repeated ? 'a corner twice' : 'an edge that turned back on itself'}, so the plane crossed itself`;
    const { pitch, orientation360, width, height } = e as unknown as { pitch?: number; orientation360?: number; width?: number; height?: number };
    const size = planeSize(coordinates, (pitch ?? 0) > 0, pitch ?? 0, orientation360 ?? 0, (e.extra_json ?? {}) as Record<string, unknown>, offset);
    changed[e.id] = { ...e, coordinates, ...size } as Element;
    lines.push(openNoticeLine({ what: `${e.name} corners`, before: e.coordinates.length, after: coordinates.length, why }));
    if (width !== size.width) lines.push(openNoticeLine({ what: `${e.name} width`, before: width === undefined ? undefined : `${width} m`, after: `${size.width} m`, why }));
    if (height !== size.height) lines.push(openNoticeLine({ what: `${e.name} height`, before: height === undefined ? undefined : `${height} m`, after: `${size.height} m`, why }));
  }
  return { lines, changed };
}

/** `floor`: the floor a piece cut where the floors meet is over (`piecesAtFloors`); `on`: the floor under most of any piece. */
type RoofPiece = { face: PartRoofFace; ring: P3[]; kind: 'slope' | 'void' | 'over' | 'loft'; pitch: number; floor?: string; on?: FloorUnderOutline };

/**
 * Why a roof cannot be drawn when its loft cannot be cut where the floors under it (`names`) meet.
 * Floor edges up to `FLOOR_SNAP_M` (0.3 m, `zoneDerivation.ts`) apart are taken as one line.
 */
export const loftFloorCutProblem = (names: string[]) =>
  `Vulcan cannot cut the loft of this roof where ${names.map((n) => `'${n}'`).join(' and ')} meet. Move the edges of these floors so that each edge is on the line of the floor beside it, or more than 0.3 m from it.`;

/** A piece of a cut ring smaller than this (m², in plan) is a sliver of the cut, not a plane. */
const CUT_SLIVER_M2 = 1e-3;

/**
 * The unheated pitched pieces (`cold`) cut where the floors under the roof meet (`floorsUnderOutline`),
 * so each piece is over one floor, and that floor's building part takes its own loft insulation.
 * A room's own pieces stay whole: HEM:EPC takes one unheated roof per room. Each piece cut keeps
 * its plane and the way round its ring runs. Each piece names the floor under most of it (`on`).
 */
function piecesAtFloors(pieces: RoofPiece[], cold: (piece: RoofPiece) => boolean, floors: FloorUnderOutline[]): RoofPiece[] {
  if (!floors.length) return pieces;
  const turn = (ring: P[]) => Math.sign(ring.reduce((s, q, j) => s + cross({ x: 0, y: 0 }, q, ring[(j + 1) % ring.length]), 0));
  // Every ring: a hole (a floor inside another) is not the floor's.
  const ringArea = (ring: Polygon[number]) => planAreaOf(ring.slice(0, -1).map(([x, y]) => ({ x, y })));
  // A cut polygon-clipping cannot make names the floors it was cutting at.
  const cutAt = <T>(names: string[], make: () => T): T => clipOr(make, () => {
    throw plainMessageError(loftFloorCutProblem(names));
  });
  return pieces.flatMap((piece): RoofPiece[] => {
    const plan = [piece.ring.map((q) => [q.x, q.y] as [number, number])] as Polygon;
    const shares = floors.map((f) => ({ f, cut: cutAt([f.name], () => robustClipping('intersection', plan, f.plan)) })).filter(({ cut }) => areaOf(cut) > CUT_SLIVER_M2);
    const on = shares.reduce<typeof shares[number] | undefined>((best, x) => (!best || areaOf(x.cut) > areaOf(best.cut) ? x : best), undefined)?.f;
    // A share of 0.5 m² or less (a floor drawn a little past another's edge) is no piece of its own: it
    // goes with a share it joins into one plane, as `hemie_parts.rs` joins a cell that small to its neighbour.
    const kept = shares.filter(({ cut }) => areaOf(cut) > FLOOR_OVERLAP_M2);
    if (kept.length < 2 || piece.face.pitch === 0 || !cold(piece)) return [{ ...piece, ...(on ? { on } : {}) }];
    for (const small of shares.filter((x) => !kept.includes(x))) {
      const joined = kept.map((x) => ({ x, cut: cutAt([x.f.name, small.f.name], () => robustClipping('union', x.cut, small.cut)) }))
        .sort((a, b) => a.cut.length - b.cut.length || areaOf(b.x.cut) - areaOf(a.x.cut))[0]!;
      joined.x.cut = joined.cut;
    }
    // A roof plane has no hole: a floor with another inside it under the roof is refused, with its fix.
    const holed = kept.find(({ cut }) => cut.some((poly) => poly.slice(1).some((ring) => ringArea(ring) > CUT_SLIVER_M2)));
    if (holed) throw plainMessageError(`'${holed.f.name}' has another floor inside it under the roof, and a slope over the loft cannot have a hole. Draw '${holed.f.name}' as floors beside the floor inside it. Refit the roof.`);
    const z = faceHeight(piece.ring);
    const way = turn(piece.ring);
    return kept.flatMap(({ f, cut }) => cut.flatMap((poly) => {
      const ring = poly[0].slice(0, -1).map(([x, y]) => ({ x, y, z: z({ x, y }) }));
      if (turn(ring) !== way) ring.reverse();
      return cleanRings(ring).filter((r) => planAreaOf(r) > CUT_SLIVER_M2).map((r) => ({ ...piece, ring: footFirst(r), floor: f.name, on: f }));
    }));
  });
}

/** How far a plan point is past a line of the room's end (m): 0 or less on the room's side. */
type PastLine = (q: P) => number;

/**
 * The height of a face at a plan point: on the corner or the edge it is on (to `COVER_M`), else on the
 * face's plane. A face over two eaves walls that bend a few degrees is not flat: its one plane is off its own eaves.
 * A point inside such a face (a corner of a wing's plan) takes the plane, off by as much as the face is bent: the
 * faces are not triangulated, and a cut corner is on a face's edge but where a wing's plan has a corner inside it.
 */
function faceHeight(ring: P3[]): (q: P) => number {
  const plane = facePlane(ring);
  return (q) => {
    let [near, z] = [COVER_M, NaN];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const l2 = dist(a, b) ** 2;
      const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / l2));
      const off = Math.hypot(q.x - a.x - t * (b.x - a.x), q.y - a.y - t * (b.y - a.y));
      if (off < near) [near, z] = [off, a.z + t * (b.z - a.z)];
    });
    return Number.isNaN(z) ? plane(q) : z;
  };
}

/**
 * A piece of a face cut at a wing's plan: the parts over it, and those past it, each corner at the
 * face's height there (`faceHeight`). The fit's faces miss the plan's edge by up to `COVER_M`: a part
 * past it that thin stays with the face.
 */
function cutAtPlan(piece: P3[], plan: P[][]): { over: P3[][]; past: P3[][] } {
  const z = faceHeight(piece);
  const at = (rings: P[][]) => rings.map((r) => r.map((q) => ({ ...q, z: z(q) })));
  const around = (r: P[]) => r.reduce((sum, q, i) => sum + dist(q, r[(i + 1) % r.length]!), 0);
  const past = at(ringsOf(robustClipping('difference', asPolygon(piece), plan.map(asPolygon))).filter((r) => planAreaOf(r) > (COVER_M * around(r)) / 2));
  return { over: past.length ? at(ringsOf(robustClipping('difference', asPolygon(piece), past.map(asPolygon)))) : [piece], past };
}

/** How near (m) the edge of a room's floor is to an outline edge it stands on. A wall this long or shorter is no wall. */
const ROOM_WALL_M = 0.01;
/** The step a plan stores its corners to (m). A cut on a line is on it to this. */
const PLAN_STEP_M = 1e-3;
/** A stretch of the edge of a room's floor, the room on its left: its ends at the slope's height, and the outline edge of that slope. */
export interface FloorEdge {
  a: P3;
  b: P3;
  edge: number;
}
/** A wall over stretches of a floor's edge that run on from each other, with the roof's heights along it. */
export interface WallRun {
  a: P;
  b: P;
  top: Array<{ t: number; h: number }>;
}

const between = (a: P3, b: P3, t: number): P3 => (t <= 0 ? a : t >= 1 ? b : { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) });

/** The part of the line a→b within `tol` of the segment c→d and along it (under 6° off it), as [t from a, t to], or null. */
function runBeside(a: P, b: P, [c, d]: [P, P], tol: number): [number, number] | null {
  const [len, l2] = [dist(a, b), dist(c, d)];
  if (len < 1e-9 || l2 < 1e-9) return null;
  const dot = (q: P, r: P) => ((r.x - q.x) * (d.x - c.x) + (r.y - q.y) * (d.y - c.y)) / l2;
  if (Math.abs(dot(a, b)) < 0.995 * len) return null;
  const limits: PastLine[] = [(q) => cross(c, d, q) / l2 - tol, (q) => -cross(c, d, q) / l2 - tol, (q) => -dot(c, q), (q) => dot(c, q) - l2];
  let [lo, hi] = [0, 1];
  for (const f of limits) {
    const [fa, fb] = [f(a), f(b)];
    if (fa > 0 && fb > 0) return null;
    if (fa > 0) lo = Math.max(lo, fa / (fa - fb));
    if (fb > 0) hi = Math.min(hi, fa / (fa - fb));
  }
  return hi - lo > 1e-9 ? [lo, hi] : null;
}

/**
 * A stretch cut where it runs along one of `lines`, each part with the line it is on (null: none). A part under the plan's step is the cut's rounding.
 * A stretch whose offset from a line changes by more than `tol` along it crosses the line's band at an angle: it is on no
 * part of that line, as the share within `tol` would move with each 0.5 mm the stretch does. But a long stretch runs past
 * a short wall, whose rounding turns its line: it is on that wall where all of it beside the wall is within `tol`.
 */
export function partsOn<S extends FloorEdge>(s: S, lines: Array<[P, P]>, tol: number): Array<S & { on: number | null }> {
  const atAngle = ({ a, b }: FloorEdge, [c, d]: [P, P], [t0, t1]: [number, number]) => {
    if (Math.abs(cross(c, d, b) - cross(c, d, a)) / dist(c, d) <= tol) return false;
    const [s0, s1] = runBeside(a, b, [c, d], Infinity)!;
    return dist(a, b) < dist(c, d) || t0 - s0 + (s1 - t1) > 1e-9;
  };
  return lines.reduce<Array<S & { on: number | null }>>((parts, line, k) => parts.flatMap((part) => {
    const t = part.on === null ? runBeside(part.a, part.b, line, tol) : null;
    if (!t || atAngle(part, line, t)) return [part];
    const cutAt = (t0: number, t1: number, on: number | null) => ((t1 - t0) * dist(part.a, part.b) >= PLAN_STEP_M ? [{ ...part, a: between(part.a, part.b, t0), b: between(part.a, part.b, t1), on }] : []);
    return [...cutAt(0, t[0], null), ...cutAt(t[0], t[1], k), ...cutAt(t[1], 1, null)];
  }), [{ ...s, on: null }]);
}

/**
 * The edge of the floor under `pieces`: each piece's edges but where the floor runs on past them.
 * Faces of a fit that meet miss each other's edge by up to the fit's `COVER_M`, so edges that near
 * are one line: each edge with the floor on its right takes out one with it on its left. Of two left
 * on one side (a strip with no width along a cut, under another wing's higher roof), the lower is the room's.
 */
function floorEdge(pieces: RoofPiece[]): FloorEdge[] {
  const all = pieces.flatMap((piece) => piece.ring.map((a, i): FloorEdge => ({ a, b: piece.ring[(i + 1) % piece.ring.length]!, edge: piece.face.edge })));
  return all.flatMap((s, i) => {
    const near = all.flatMap((o, j) => {
      const t = j === i ? null : runBeside(s.a, s.b, [o.a, o.b], COVER_M);
      return t ? [{ o, j, t, same: (s.b.x - s.a.x) * (o.b.x - o.a.x) + (s.b.y - s.a.y) * (o.b.y - o.a.y) > 0 }] : [];
    });
    const ts = [...new Set([0, 1, ...near.flatMap(({ t }) => t)])].sort((x, y) => x - y);
    return ts.slice(1).flatMap((t1, k) => {
      const [t0, m] = [ts[k]!, (ts[k]! + t1) / 2];
      // Shorter is the cut's rounding: the runs of `wallRuns` pass over it.
      if ((t1 - t0) * dist(s.a, s.b) < PLAN_STEP_M) return [];
      const q = between(s.a, s.b, m);
      const there = near.filter(({ t }) => t[0] < m && m < t[1]);
      const heightOn = ({ a, b }: FloorEdge) => between(a, b, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / dist(a, b) ** 2).z;
      const lower = there.filter(({ o, j, same }) => same && (heightOn(o) < q.z - 1e-9 || (Math.abs(heightOn(o) - q.z) <= 1e-9 && j < i))).length;
      const left = 1 + there.filter(({ same }) => same).length - there.filter(({ same }) => !same).length;
      return lower < left ? [{ a: between(s.a, s.b, t0), b: between(s.a, s.b, t1), edge: s.edge }] : [];
    });
  });
}

/**
 * `stretches` with each one under `JUNCTION_TOL_M` (a wing's corner that far off the storey's) taken
 * into the one it runs on from or to that is nearest to its own way: that one runs on along its line
 * beside it, so no wall is a few centimetres long.
 */
export function joinShort<S extends FloorEdge>(stretches: S[]): S[] {
  const joined = stretches.map((s) => ({ ...s }));
  const way = ({ a, b }: FloorEdge) => ({ x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) });
  for (const s of joined.filter((r) => dist(r.a, r.b) < JUNCTION_TOL_M).sort((r, q) => dist(r.a, r.b) - dist(q.a, q.b))) {
    const w = way(s);
    const beside = joined.filter((r) => r !== s && dist(r.a, r.b) >= JUNCTION_TOL_M && (dist(r.b, s.a) <= PLAN_STEP_M || dist(r.a, s.b) <= PLAN_STEP_M))
      .map((wall) => ({ wall, v: way(wall) })).map(({ wall, v }) => ({ wall, v, cos: v.x * w.x + v.y * w.y })).sort((x, y) => y.cos - x.cos)[0];
    if (!beside) continue;
    const { wall, v, cos } = beside;
    const on = dist(s.a, s.b) * Math.max(0, cos);
    if (dist(wall.b, s.a) <= PLAN_STEP_M) wall.b = { x: wall.b.x + on * v.x, y: wall.b.y + on * v.y, z: wall.b.z };
    else wall.a = { x: wall.a.x - on * v.x, y: wall.a.y - on * v.y, z: wall.a.z };
    joined.splice(joined.indexOf(s), 1);
  }
  return joined;
}

/**
 * The walls over `stretches`: one over each run of them on one line with no gap over `ROOM_WALL_M`,
 * on the line `on` or, with none, on their own: to `COVER_M`, and a stretch too short for a wall of
 * its own to `ROOM_WALL_M`. A run that ends that near the end of `on` ends there; one that runs on past
 * it (a stretch `joinShort` took in) ends where it does.
 */
export function wallRuns(stretches: FloorEdge[], on?: [P, P]): WallRun[] {
  const left = stretches.filter((s) => dist(s.a, s.b) > 0).sort((s, r) => dist(r.a, r.b) - dist(s.a, s.b));
  const runs: WallRun[] = [];
  while (left.length) {
    const [c, d]: [P, P] = on ?? [left[0]!.a, left[0]!.b];
    const len = dist(c, d);
    const at = (q: P) => ((q.x - c.x) * (d.x - c.x) + (q.y - c.y) * (d.y - c.y)) / len;
    const onLine = left.filter((s, i) => i === 0 || on || (at(s.b) - at(s.a) > 0.995 * dist(s.a, s.b) && [s.a, s.b].every((q) => Math.abs(cross(c, d, q)) / len <= (dist(s.a, s.b) > ROOM_WALL_M ? COVER_M : ROOM_WALL_M))));
    onLine.forEach((s) => left.splice(left.indexOf(s), 1));
    const groups: FloorEdge[][] = [];
    for (const s of onLine.sort((x, y) => at(x.a) - at(y.a))) {
      const last = groups[groups.length - 1];
      if (last && at(s.a) - Math.max(...last.map((q) => at(q.b))) <= ROOM_WALL_M) last.push(s);
      else groups.push([s]);
    }
    for (const group of groups) {
      const last = group.reduce((m, s) => (at(s.b) > at(m.b) ? s : m));
      const point = (q: P): P => {
        if (!on) return { x: q.x, y: q.y };
        const t = at(q);
        return Math.abs(t) <= ROOM_WALL_M ? c : Math.abs(t - len) <= ROOM_WALL_M ? d : { x: c.x + (t / len) * (d.x - c.x), y: c.y + (t / len) * (d.y - c.y) };
      };
      const [a, b] = [point(group[0]!.a), point(last.b)];
      const width = at(b) - at(a);
      if (width <= ROOM_WALL_M) continue;
      const top = group.flatMap((s) => [s.a, s.b]).map((q) => ({ t: Math.max(0, Math.min(1, (at(q) - at(a)) / width)), h: q.z })).sort((x, y) => x.t - y.t);
      top[0]!.t = 0;
      top[top.length - 1]!.t = 1;
      runs.push({ a, b, top: clean2(top) });
    }
  }
  return runs;
}

/**
 * A room's lines in plan, shorter than the roof or under one wing: from `room.from` along the span
 * (s0 to s1), with loft at its ends.
 * Each end is the square line across the ridge (`square`) and, at an end open to wings across the
 * ridge, each junction (`junctions`, `RoofSpan.junctions`). Under a wing the room is over the wing's
 * own plan only (`RoofSpan.plan`): a junction at a slant is not square to the ridge, so where the
 * square line is past it the room ends on the junction, never on the next wing.
 */
function roomLines(room: RoofRoom | null) {
  const span = room?.shorter ? room.span : null;
  const along = (q: P) => (span ? q.x * span.ax.x + q.y * span.ax.y : 0);
  const [s0, s1] = span ? [span.lo + room!.from, span.lo + room!.from + room!.l] : [0, 0];
  const ends = ([0, 1] as const).map((end) => {
    const square: PastLine = end === 0 ? (q) => s0 - along(q) : (q) => along(q) - s1;
    return { square, junctions: span?.junctions?.[end] ?? [] };
  });
  return { span, along, s0, s1, ends, squares: ends.map((e) => e.square) };
}

/** Two roofs this near in height (m) over the whole of a piece are one roof there: the plan's rounding. */
const SAME_ROOF_HEIGHT_M = 0.05;

/**
 * Where a face's piece (`ring`) stands on a wing's own roof (`own`, raised by `shift`) or over it: each part in plan at the
 * piece's height. `over`: the piece is another part's roof, above the wing's: `room` over its slopes from the height `knee`
 * up, `loft` over what is behind the knee walls.
 */
function ownUnder(ring: P3[], own: RoofFitFace[], shift: number, knee: number): Array<{ ring: P3[]; over: false | 'room' | 'loft' }> {
  const z = faceHeight(ring);
  const plane = facePlane(ring);
  return own.flatMap((face) => {
    const height = facePlane(face.ring);
    const low = (q: P) => height(q) + shift;
    const parts = (r: P[]) => (r.length < 3 ? [] : ringsOf(robustClipping('intersection', asPolygon(ring), asPolygon(r))).filter((part) => planAreaOf(part) > SMALL_PIECE_M2 / 100));
    const lifted = (r: P[], over: false | 'room' | 'loft') => ({ ring: r.map((q) => ({ ...q, z: z(q) })), over });
    const [same, apart] = [[] as P[][], [] as P[][]];
    for (const part of parts(face.ring)) (part.every((q) => Math.abs(plane(q) - low(q)) <= SAME_ROOF_HEIGHT_M) ? same : apart).push(part);
    // The wing's face where it is the lower: convex, cut to the piece, once however many places the piece meets it at.
    const lower = apart.length ? clip(face.ring, (q) => low(q) - plane(q)) : [];
    return [
      ...same.map((r) => lifted(r, false)),
      ...([['room', (q: P) => knee - low(q)], ['loft', (q: P) => low(q) - knee]] as const).flatMap(([over, past]) => parts(clip(lower, past))
        .filter((r) => r.some((q) => plane(q) - low(q) > SAME_ROOF_HEIGHT_M))
        .map((r) => lifted(r, over))),
    ];
  });
}

/**
 * The roof's planes as drawn: one per face; with a room in the roof, each face split into the void
 * behind its knee walls, the room's slope, the slope over its flat ceiling and the loft beside it.
 * Each ring as the plan stores it (`cleanRings`): a cut on a face's edge can leave a repeated
 * corner or a ring that touches itself, which the plan would store as a plane that crosses itself.
 */
function roofPieces(fit: RoofFit, room: RoofRoom | null): RoofPiece[] {
  const shift = room?.shift ?? 0;
  const { span, squares } = roomLines(room);
  const small = new Set<RoofPiece>();
  // The roof meets the flat ceiling's edge at the max ceiling height. Over the loft at the
  // room's ends the roof is the same: one piece, or two where the void kinks at the knee wall tops.
  // A room with no flat ceiling runs to the ridge: no slope is over a ceiling (the max ceiling
  // height, given to the centimetre, can sit a hair under the ridge and leave a sliver there).
  const top = room && room.wc > 0 ? room.hv : Infinity;
  const split = (face: PartRoofFace, r: P3[], loft: boolean): RoofPiece[] => (!room ? [] : loft
    ? (shift < 0 ? [['void', -Infinity, room.hw], ['slope', room.hw, Infinity]] as const : [['slope', -Infinity, Infinity]] as const)
    : [['void', -Infinity, room.hw], ['slope', room.hw, top], ['over', top, Infinity]] as const).flatMap(([kind, lo, hi]): RoofPiece[] => {
    let part = footFirst(clipZ(r, lo, hi));
    let pitch = face.pitch;
    // A void under a lowered room slope runs from the eaves to the knee wall top.
    if (room && kind === 'void' && shift < 0) {
      part = part.map((q) => ({ ...q, z: roomHeight(room, q.z - shift) }));
      pitch = (Math.atan((Math.tan((face.pitch * Math.PI) / 180) * room.hw) / (room.hw - shift)) * 180) / Math.PI;
    }
    if (part.length < 3) return [];
    const piece: RoofPiece = { face, ring: part, kind: loft ? 'loft' : kind, pitch };
    if (planAreaOf(part) <= SMALL_PIECE_M2) small.add(piece);
    return [piece];
  });
  /** The rings of a face's piece the room is under, none past its lines. */
  const roomRings = (wing: P3[][]) => wing.map((r) => squares.reduce((o, f) => cut(o, f), r)).filter((r) => r.length >= 3);
  const cutToWing = (ring: P3[]) => (span?.plan ? cutAtPlan(ring, span.plan) : { over: [ring], past: [] });
  const raised = (face: PartRoofFace): P3[] => face.ring.map((q) => ({ ...q, z: q.z + shift }));
  const slopes = (fit.faces as PartRoofFace[]).filter((face) => face.runOn !== 'loft' && face.pitch !== 0);
  // Where another part's roof stands over the wing's own, that roof is loft, and the room is under the wing's own slopes.
  const underOwn = new Map(room && span?.own ? slopes.map((face) => [face, roomRings(cutToWing(raised(face)).over).flatMap((r) => ownUnder(r, span.own!, shift, room.hw))] as const) : []);
  const covered = [...underOwn.values()].some((parts) => parts.some((o) => o.over));
  // Where the roof is lower than the wing's own, or past its plan (a sliver beside it), the room is under the roof.
  const lower: P3[][] = [];
  const all = (fit.faces as PartRoofFace[]).flatMap((face): RoofPiece[] => {
    const ring = raised(face);
    if (face.runOn === 'loft') return [{ face, ring, kind: 'loft' as const, pitch: face.pitch }];
    if (!room || face.pitch === 0) return [{ face, ring, kind: 'slope' as const, pitch: face.pitch }];
    if (!span) return split(face, ring, false);
    const z = faceHeight(ring);
    const at = (rings: P[][]) => rings.map((r) => r.map((q) => ({ ...q, z: z(q) })));
    // Past the ends: past the wing's plan, then past each square line, inside the ones before it, so no two pieces overlap.
    const { over: wing, past: pastPlan } = cutToWing(ring);
    const inRoom = roomRings(wing);
    const pastSquares = wing.flatMap((r) => squares.map((f, i) => cut(squares.slice(0, i).reduce((o, g) => cut(o, g), r), (q) => -f(q)))).filter((r) => r.length >= 3);
    const own = covered ? underOwn.get(face)! : [];
    const under = own.filter((o) => o.over);
    const overRoom: PartRoofFace = { ...face, runOn: 'loft' };
    const seen = (own.length ? inRoom.flatMap((r) => at(ringsOf(robustClipping('difference', asPolygon(r), ...own.map((o) => asPolygon(o.ring)))))) : inRoom).filter((r) => !covered || planAreaOf(r) > SMALL_PIECE_M2);
    if (covered) lower.push(...seen);
    // Beside a junction the square line is the end: the loft past the two is one piece of the face.
    const past = [...pastPlan, ...pastSquares, ...under.flatMap((o) => (o.over === 'loft' ? [o.ring] : []))];
    const beyond = past.length && (under.length || (pastPlan.length && pastSquares.length)) ? at(ringsOf(robustClipping('union', ...past.map(asPolygon) as [Polygon, ...Polygon[]]))) : past;
    return [
      ...seen.flatMap((r) => split(face, r, false)),
      ...own.filter((o) => !o.over).flatMap((o) => split(face, o.ring, false).filter((piece) => piece.kind === 'void')),
      ...beyond.flatMap((r) => split(face, r, true)),
      ...under.flatMap((o) => (o.over === 'room' ? split(overRoom, o.ring, true) : [])),
    ];
  });
  // Each of the wing's own slopes is one, under the sky and under another part's roof. Behind the knee walls, the loft is
  // one with the loft over it.
  if (covered) for (const face of span!.own!) {
    const [own] = roomRings([raised(face)]);
    if (!own) continue;
    const z = faceHeight(own);
    const whole = lower.length ? ringsOf(robustClipping('difference', asPolygon(own), ...lower.map(asPolygon))).filter((r) => planAreaOf(r) > SMALL_PIECE_M2).map((r) => r.map((q) => ({ ...q, z: z(q) }))) : [own];
    all.push(...whole.flatMap((r) => split(face, r, false)).filter((piece) => piece.kind !== 'void'));
  }
  // A piece of 0.01 m² or less is no member of its own. Between two pieces of its kind (a turned part's slope carried a
  // few centimetres into the main part) it joins one, of its own face where it can, on that piece's plane, so the roof
  // and the room's floor have no hole there; else it is left out, as at the edge of a room, where it would stand past
  // the room's wall.
  const pieces = all.filter((piece) => !small.has(piece));
  for (const piece of all.filter((one) => small.has(one))) {
    const own = clean(piece.ring);
    // An edge of the piece on an edge of `other`, read at its middle.
    const touches = (other: RoofPiece) => own.some((a, k) => {
      const b = own[(k + 1) % own.length]!;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return dist(a, b) > PLAN_STEP_M && other.ring.some((c, j) => {
        const d = other.ring[(j + 1) % other.ring.length]!;
        const l = dist(c, d);
        const t = l ? ((m.x - c.x) * (d.x - c.x) + (m.y - c.y) * (d.y - c.y)) / l ** 2 : -1;
        return t > 0 && t < 1 && Math.abs(cross(c, d, m)) / l < PLAN_STEP_M;
      });
    });
    const joins = pieces.flatMap((other, i) => (other.kind === piece.kind && touches(other) ? [i] : []));
    if (joins.length < 2) continue;
    // A piece of its own face first: then the join stays on the face's plane.
    const i = joins.find((j) => pieces[j]!.face === piece.face) ?? joins[0]!;
    // Cut apart, the two pieces' shared corners can differ in the sixth decimal: each corner within the plan's step of
    // one of the piece's is that corner, so the union is one ring and not two that touch at a point.
    const snapped = own.map((q) => pieces[i]!.ring.find((c) => dist(c, q) <= PLAN_STEP_M) ?? q);
    const joined = robustClipping('union', asPolygon(pieces[i]!.ring), asPolygon(snapped));
    if (joined.length !== 1) continue;
    const z = faceHeight(pieces[i]!.ring);
    pieces[i] = { ...pieces[i]!, ring: footFirst(clean(ringsOf(joined)[0]!).map((q) => ({ ...q, z: z(q) }))) };
  }
  // A piece split where it touched itself: each part from its foot.
  return pieces.flatMap((piece) => cleanRings(piece.ring).map((ring) => (ring === piece.ring ? piece : { ...piece, ring: footFirst(ring) })));
}

/** A piece of a face this small (m²) or smaller is no member of its own (`roofPieces`). */
const SMALL_PIECE_M2 = 0.01;

/**
 * The members of a fitted roof: one sloped plane per face, its eaves edge first. A room in the
 * roof splits each slope into the void behind its knee walls, the room and the loft over its flat
 * ceiling, and adds its knee walls and gables on the roof's floor.
 */
function buildRoofDraft(input: RoofDraftInput): { bundleId: string; members: HemieBundleMemberDraft[] } {
  const { outline, fit, parameters: p, globalOrientationOffset: offset } = input;
  const stem = input.bundleName ?? uniqueStem(input.existingNames);
  const bundleId = input.bundleId ?? uniqueBundleId(`roof-${p.level}`, input.existingBundleIds);
  const shape = roofShape(outline, p);
  const measured = p.use === 'room' ? roofRoom(outline, p, fit) : null;
  // A room with no measurements is no loft: the draw is refused with its fix.
  if (measured && 'problem' in measured) throw plainMessageError(measured.problem);
  const room = measured;
  const z = p.level + 1;
  // A name for each member: the one it has, else its label, with the first number that leaves it free (two walls to
  // the loft have one label). A name of a member that goes is free.
  const others = new Set(input.existingNames);
  Object.values(input.names ?? {}).forEach((name) => others.delete(name));
  const named = (members: HemieBundleMemberDraft[]): HemieBundleMemberDraft[] => {
    const taken = new Set([...others, ...members.flatMap((m) => (m.name === input.names?.[m.role] ? [m.name] : []))]);
    return members.map((m) => {
      if (m.name === input.names?.[m.role]) return m;
      let name = m.name;
      for (let k = 2; taken.has(name); k += 1) name = `${m.name} ${k}`;
      taken.add(name);
      return { ...m, name };
    });
  };
  const counts = new Map<string, number>();
  const unique = (base: string) => {
    const k = (counts.get(base) ?? 0) + 1;
    counts.set(base, k);
    return k > 1 ? `${base}:${k}` : base;
  };
  // No name for a fixed edge: it reads as a party gable or abuts whatever the name says, and a name
  // kept marks one made fixed since this draw (`namedFixed`).
  const parameters: RoofParameters = { ...p, ...(p.edges ? { edges: withoutNamedFixed(outline, p) } : {}), outline: outline.edges.map((e) => e.a), eaves: outline.eaves };
  const tag = (role: string, first: boolean, face?: PartRoofFace) => ({
    hemie_bundle: {
      kind: 'roof',
      bundle_id: bundleId,
      role,
      shape,
      ...pitchChoiceTag({ pitchChoice: p.pitchChoice ?? fit.defaultPitch }),
      ...(p.part ? { part: p.part } : {}),
      // What the roof owner made of a bay roof that runs on into the house roof: the cover and
      // valley rules read it, and do not find it again from where planes happen to meet.
      ...(face?.runOn ? { run_on: face.runOn } : {}),
      ...(face?.valleys?.length ? { valleys: face.valleys } : {}),
      ...(first ? { parameters, bundle_name: stem } : {}),
      // The way the room slopes, as drawn: the converter sends the room so (`hemie.rs` `room_in_roof`).
      ...(first && room ? { room_slopes: room.mono ? 'mono' : 'dual' } : {}),
    },
  });
  // An edge with no wall under it (open to a taller part) is named by its place in the outline, as its slope is.
  const edgeName = (i: number) => outline.edges[i]?.wall || `edge ${i + 1}`;
  const { ends } = roomLines(room);
  const onEdge = (e: { a: P; b: P }, t: number): P => (t === 0 ? e.a : t === 1 ? e.b : { x: e.a.x + t * (e.b.x - e.a.x), y: e.a.y + t * (e.b.y - e.a.y) });
  // The unheated slopes: the loft beside a room, and every slope of a loft roof.
  const cold = (piece: RoofPiece) => piece.kind === 'loft' || (!room && piece.kind === 'slope' && !p.part && p.use !== 'vaulted');
  const pieces = piecesAtFloors(roofPieces(fit, room), cold, input.floors ?? []);
  // The room's footprint (`roomFootprint`): a floor under it takes the room's unheated roof.
  const roomPlan = room ? pieces.flatMap((piece) => (piece.kind === 'loft' ? [] : piece.ring)) : [];
  const ownFloorFabric = (piece: RoofPiece): Record<string, unknown> | undefined => {
    const stated = piece.on && input.floorFabric?.[piece.on.name]?.[piece.kind];
    // As `memberKindFabric` reads `memberFabric`: extra_json fields.
    return stated && (!room || floorBesideRoom(piece.on!.floor, roomPlan)) ? { extra_json: stated } : undefined;
  };
  const slopes = pieces.map((piece, i): HemieBundleMemberDraft => {
    const { face, ring, kind, pitch: piecePitch, floor } = piece;
    const wall = edgeName(face.edge);
    const role = unique(formatRoofRole(kind, `${wall}${face.upper ? ':upper' : ''}${floor ? `${ROLE_FLOOR}${floor}` : ''}`));
    const labelAs = (flat: boolean) => roofPlaneLabel({ kind, wall, upper: face.upper, floor, flat }, input.partName);
    const label = labelAs(face.pitch === 0);
    // A member keeps its name through a redraw, unless it is the name Vulcan gave it for the other shape (a pitched
    // roof drawn again flat): then it takes this shape's.
    const kept = input.names?.[role];
    const named = kept && kept !== `${stem} ${labelAs(face.pitch !== 0)}` ? kept : undefined;
    const coordinates = ring.map((q) => ({ x: roundToTwoDecimals(q.x * 10) / 10, y: roundToTwoDecimals(q.y * 10) / 10, z }));
    // A slope's first edge is its foot. A piece over the loft has no level edge to start from (it
    // meets its slope's eaves at a point, or not at all), nor has one that meets the eaves at a
    // corner only (a hip's tip between two valleys, a piece split where its plane touched itself):
    // it faces as its slope does, from the slope's eaves edge, and rises from its lowest point.
    const loft = kind === 'loft';
    const low = Math.min(...ring.map((q) => q.z));
    const { orientation360, footless: noFoot } = slopeFacing(ring, coordinates, face.pitch > 0, offset);
    const footless = loft || noFoot;
    const axis = footless ? { [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: 'orientation' } : {};
    // Sized at the pitch it stores, as the store sizes it: at the unrounded pitch a height can round
    // 1 cm away, and the plane reads as one the user typed.
    const pitch = Math.round(piecePitch * 100) / 100;
    const size = planeSize(coordinates, face.pitch > 0, pitch, orientation360, axis, offset);
    // A part's roof is over heated space, as the part is; its piece over the loft is not.
    const heated = roofPieceHeated(kind, { part: p.part, use: p.use === 'room' && !room ? undefined : p.use });
    // A floor's own fabric is the whole statement for the members over it: no field of the kind's
    // (a thickness beside an unknown location) joins it.
    const own = ownFloorFabric(piece);
    const kindFabric = own ? undefined : input.kindFabric?.[kind];
    return {
      role,
      type: 'BuildingElementOpaque',
      name: named ?? `${stem} ${label}`,
      parent_element: null,
      updates: {
        ...input.fabric,
        ...kindFabric,
        ...own,
        coordinates,
        ...size,
        pitch,
        orientation360,
        base_height: roundToTwoDecimals(outline.eaves + (footless ? low : ring[0].z)),
        is_unheated_pitched_roof: face.pitch > 0 && !heated,
        extra_json: {
          ...(input.fabric?.extra_json as Record<string, unknown> | undefined),
          ...(kindFabric?.extra_json as Record<string, unknown> | undefined),
          ...(own?.extra_json as Record<string, unknown> | undefined),
          ...axis,
          ...tag(role, i === 0, face),
        },
      },
    };
  });
  // The room's walls stand on its floor, the storey's wall tops. Where they continue a storey wall
  // (a gable; a knee wall on common walls) they take its fabric.
  // `bottom`, where the wall stands on a roof: its foot above the eaves along it (the wall's base is
  // its lowest point, and its top and bottom are above that).
  const wall = (base: string, label: string, type: HemieBundleMemberDraft['type'], a: P, b: P, tall: number, raw?: Array<{ t: number; h: number }>, under?: string, rawBottom?: Array<{ t: number; h: number }>): HemieBundleMemberDraft => {
    const role = unique(base);
    const kind = memberKindOf(role, type)!;
    const kindFabric = input.kindFabric?.[kind];
    const storeyWall = under ? input.wallFabric?.[under] : undefined;
    const holds = storeyWall && roofWallHolds({
      storeyWall,
      // A party wall takes the party wall's under it: what the estimate states is an outside wall's.
      ...(type === 'BuildingElementOpaque' ? { over: input.overWallFabric?.[under!] } : {}),
      [input.copiedKinds?.has(kind) ? 'kind' : 'kindStates']: kindFabric,
    });
    const fabric: Record<string, unknown> = { ...(holds ? holds.construction : kindFabric) };
    const extra = fabric.extra_json as Record<string, unknown> | undefined;
    const width = roundToTwoDecimals(dist(a, b));
    const lift = rawBottom ? Math.min(...rawBottom.map((q) => q.h)) : 0;
    const shift = (pr: Array<{ t: number; h: number }>) => pr.map((q) => ({ t: q.t, h: roundToTwoDecimals(q.h - lift) }));
    const top = raw && shift(raw);
    const bottom = rawBottom ? shift(rawBottom) : [{ t: 0, h: 0 }, { t: 1, h: 0 }];
    const height = tall - lift;
    const mean = top ? profileMean(top) - profileMean(bottom) : height;
    const at = (q: P) => ({ x: roundToTwoDecimals(q.x * 10) / 10, y: roundToTwoDecimals(q.y * 10) / 10, z });
    return {
      role,
      type,
      name: input.names?.[role] ?? `${stem} ${label}`,
      parent_element: null,
      ...(storeyWall ? { storeyWall } : {}),
      updates: {
        ...fabric,
        ...(holds?.own ? { [ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag]: true } : {}),
        coordinates: [at(a), at(b)],
        width,
        // A shaped gable or closure holds its mean height, as Save writes it: its apex is in its face.
        height: roundToTwoDecimals(top ? profiledFaceMeanHeight(top, bottom) : height),
        area: roundToTwoDecimals(width * mean),
        pitch: 90,
        orientation360: Math.round((orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, offset) ?? 0) * 100) / 100,
        base_height: roundToTwoDecimals(outline.eaves + lift),
        extra_json: {
          ...extra,
          ...tag(role, false),
          ...(top ? { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom } } : {}),
        },
      },
    };
  };
  // A bay roof that rises over the house wall's head is closed there (`intoHouseRoof`): a wall to a
  // cold loft, a wall over a flat roof, or a wall beside the run-on at a gable end. A wall to the
  // loft has its own fabric (the house wall stops at its head), as a set-in knee wall's is; the
  // others continue the wall under them.
  const CLOSURE = {
    loft: { label: () => 'wall to the loft', type: 'BuildingElementAdjacentUnconditionedSpace_Simple' },
    end: { label: () => 'end wall', type: 'BuildingElementOpaque' },
    side: {
      label: (w: string) => {
        const shown = input.partName && w.startsWith(`${input.partName} `) ? w.slice(input.partName.length + 1) : w;
        return / wall$/i.test(shown) ? shown : `${shown} wall`;
      },
      type: 'BuildingElementOpaque',
    },
    // Named by the storey wall it continues, else by the way it faces.
    step: { label: (w: string) => `${w} wall`, type: 'BuildingElementOpaque' },
  } as const;
  const facing = (c: PartRoofClosure) => formatOrientationLabel(orientation360SlopedFromFirstEdge(c.a.x, c.a.y, c.b.x, c.b.y, offset) ?? 0, 'long').toLowerCase();
  // A room's steps are its walls only where the room is: cut to it (`stepsInRoom`).
  const closed = ((fit as PartRoofFit).closures ?? []).flatMap((c) => (c.kind === 'step' && room ? stepsInRoom(c, pieces, room) : [c]));
  const cheeks = closed.map((c) => wall(
    formatRoofRole('cheek', c.kind === 'step' ? `${c.from}:step` : c.wall),
    CLOSURE[c.kind].label(c.kind === 'step' && !c.wall ? facing(c) : c.wall),
    CLOSURE[c.kind].type,
    c.a,
    c.b,
    Math.max(...c.top.map((q) => q.h)),
    c.top,
    c.kind === 'loft' || !c.wall ? undefined : c.wall,
    c.bottom,
  ));
  if (!room && p.use !== 'vaulted') {
    // A conservatory's roof: each slope glazed over its share (`glazing`).
    const glazing = input.glazing;
    const drawn = named([...slopes, ...cheeks]);
    if (glazing === undefined) return { bundleId, members: drawn };
    // The glazing is named as the other members are: a pane that keeps its name by place can hold the name its slope gives.
    return {
      bundleId,
      members: named([...drawn, ...drawn.slice(0, slopes.length).map((slope) => {
        const role = formatRoofRole('glazing', parseRoofRole(slope.role)!.rest);
        return { role, type: 'BuildingElementTransparent' as const, name: input.names?.[role] ?? `${slope.name} glazing`, parent_element: slope.name, updates: slopeGlazing(slope.name, slope.updates as unknown as SlopeUpdates, glazing, z, tag(role, false)) };
      })]),
    };
  }

  if (!room) {
    // A vaulted ceiling: the gables under its slopes, from the storey's wall tops to the roof.
    const gables = fit.gables.flatMap((g) => {
      const e = outline.edges[g.edge];
      const cut = roomGable(g.profile, { shift: 0, hw: 0, hv: Infinity } as RoofRoom);
      if (!cut || Math.max(...cut.top.map((q) => q.h)) <= 0) return [];
      const along = (t: number) => ({ x: e.a.x + t * (e.b.x - e.a.x), y: e.a.y + t * (e.b.y - e.a.y) });
      const type = e.fixed === 'party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque';
      return [wall(formatRoofRole('gable', edgeName(g.edge)), e.over ? `wall over ${e.wall}` : `${edgeName(g.edge)} gable`, type, along(cut.t0), along(cut.t1), Math.max(...cut.top.map((q) => q.h)), cut.top, e.wall)];
    });
    return { bundleId, members: named([...slopes, ...cheeks, ...gables]) };
  }
  // The room's walls close the edge of its floor (its slopes and the slopes over its ceiling), each
  // stretch with one wall, by the floor's height there: on an outline edge the storey's wall run on up
  // (at the knee height a common knee wall, else a gable; the wall above closes an edge that abuts it);
  // else a knee wall to the void or the loft past it at the knee height, else a wall to the loft, its
  // top on the slope beside it. Loft walls come end by end: the square line's, then each junction's
  // (`roomLines`), then those along another wing's roof.
  const types = roofEdgeTypes(outline, p);
  const lines = ends.flatMap((e, end) => [{ at: end * 100, f: e.square, line: null }, ...e.junctions.map((line, i) => ({ at: end * 100 + 1 + i, f: e.square, line }))]);
  // A stretch of a few centimetres runs on the one beside it on its line (`joinShort`), whether that is on an outline
  // edge or not: one past the end of a storey wall, where a wing joins, is part of that wall's.
  const edgeOfFloor = joinShort(floorEdge(pieces.filter((piece) => (piece.kind === 'slope' || piece.kind === 'over') && piece.face.pitch > 0))
    .flatMap((s) => partsOn(s, outline.edges.map((e): [P, P] => [e.a, e.b]), ROOM_WALL_M)));
  const atKnee = (s: FloorEdge) => Math.max(s.a.z, s.b.z) <= room.hw + ROOM_WALL_M;
  const onEdgeOf = (i: number, of: (s: FloorEdge) => boolean) => wallRuns(edgeOfFloor.filter((s) => s.on === i && of(s)), [outline.edges[i]!.a, outline.edges[i]!.b]);
  const inside = edgeOfFloor.filter((s) => s.on === null);
  const wallType = (e: OutlineEdge) => (e.fixed === 'party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque');
  const commonKnees = room.hw <= 0 ? [] : outline.edges.flatMap((e, i) => (types[i] === 'abuts' ? [] : onEdgeOf(i, atKnee).map(({ a, b }) =>
    wall(formatRoofRole('knee', edgeName(i)), e.over ? `wall over ${e.wall}` : `${edgeName(i)} knee wall`, wallType(e), a, b, room.hw, undefined, e.wall))));
  const shaped = ({ a, b, top }: WallRun, draw: (a: P, b: P, tall: number, top: Array<{ t: number; h: number }>) => HemieBundleMemberDraft) => {
    const cut = roomGable(top.map((q) => ({ t: q.t, h: q.h - room.shift })), room);
    return cut ? [draw(onEdge({ a, b }, cut.t0), onEdge({ a, b }, cut.t1), Math.max(...cut.top.map((q) => q.h)), cut.top)] : [];
  };
  const gables = outline.edges.flatMap((e, i) => {
    if (types[i] === 'abuts') return [];
    const profile = fit.gables.find((g) => g.edge === i)?.profile;
    const len = dist(e.a, e.b);
    // A gable's top is the fit's own along the edge: a slope's corners, stored to the plan's step, move its apex.
    // Where another part's roof stands over the room's end, it is the room's own.
    const own = ({ a, b, top }: WallRun): WallRun => {
      const drawn = profile && profileBetween(profile, dist(e.a, a) / len, dist(e.a, b) / len).map((q) => ({ t: q.t, h: q.h + room.shift }));
      return { a, b, top: drawn && drawn.every((q) => q.h - interpolateProfileHeight(top, q.t) <= SAME_ROOF_HEIGHT_M) ? drawn : top };
    };
    return onEdgeOf(i, (s) => !atKnee(s)).flatMap((run) => shaped(own(run), (a, b, tall, top) => wall(formatRoofRole('gable', edgeName(i)), e.over ? `wall over ${e.wall}` : `${edgeName(i)} ${types[i] === 'gable' || types[i] === 'half-hip' ? 'gable' : 'wall to the roof'}`, wallType(e), a, b, tall, top, e.wall)));
  });
  const toLoft = inside.filter((s) => !atKnee(s)).flatMap((s) => lines.filter((l) => l.line).reduce<Array<FloorEdge & { at: number }>>((parts, l) => parts.flatMap((part) => (part.at < Infinity ? [part]
    : partsOn(part, [l.line!], PLAN_STEP_M).map((q) => ({ ...q, at: q.on === null ? Infinity : l.at })))), [{ ...s, at: Infinity }])
    .map((part) => (part.at < Infinity ? part : { ...part, at: lines.find((l) => !l.line && [part.a, part.b].every((q) => Math.abs(l.f(q)) <= COVER_M))?.at ?? Infinity })));
  // A knee wall's stretches are `at` -1.
  const walled = joinShort([...inside.filter(atKnee).map((s) => ({ ...s, at: -1 })), ...toLoft]);
  const atKnees = walled.filter((s) => s.at === -1);
  const knees = room.hw <= 0 ? [] : [...new Set(atKnees.map((s) => s.edge))].flatMap((edge) => wallRuns(atKnees.filter((s) => s.edge === edge)).map(({ a, b }) =>
    wall(formatRoofRole('knee', `${edgeName(edge)}:set-in`), `${edgeName(edge)} knee wall`, 'BuildingElementAdjacentUnconditionedSpace_Simple', a, b, room.hw)));
  const closures = [...new Set(walled.map((s) => s.at))].filter((at) => at >= 0).sort((x, y) => x - y).flatMap((at) => wallRuns(walled.filter((s) => s.at === at)).flatMap((run) =>
    shaped(run, (a, b, tall, top) => wall(formatRoofRole('gable', 'loft'), CLOSURE.loft.label(), CLOSURE.loft.type, a, b, tall, top))));
  return { bundleId, members: named([...slopes, ...cheeks, ...commonKnees, ...knees, ...gables, ...closures]) };
}

/**
 * A step's wall (`withSteps`) under a room in the roof: where the room is on both sides (a room slope below it, and a room
 * slope or the slope over the room's flat ceiling above it), from the lower slope up to the higher one or the flat ceiling,
 * whichever is lower. Heights above the room's floor. None where the lower slope is the loft's, a void's or over the ceiling,
 * or where another part's loft is over the room (`outsidePlanes`).
 */
function stepsInRoom(c: PartRoofClosure, pieces: RoofPiece[], room: RoofRoom): PartRoofClosure[] {
  const len = dist(c.a, c.b);
  if (len < 1e-6) return [];
  // The lower slope is on the wall's right.
  const right = { x: (c.b.y - c.a.y) / len, y: -(c.b.x - c.a.x) / len };
  const at = (t: number, side = 0): P => ({ x: c.a.x + t * (c.b.x - c.a.x) + side * right.x * 0.01, y: c.a.y + t * (c.b.y - c.a.y) + side * right.y * 0.01 });
  const top = (t: number) => Math.min(interpolateProfileHeight(c.top, t) + room.shift, room.hv);
  const bottom = (t: number) => interpolateProfileHeight(c.bottom, t) + room.shift;
  const ts = new Set<number>([0, 1, ...c.top.map((q) => q.t), ...c.bottom.map((q) => q.t)]);
  // Where a piece's edge crosses the line, and where the higher slope meets the flat ceiling.
  for (const { ring } of pieces) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      const den = cross({ x: 0, y: 0 }, { x: c.b.x - c.a.x, y: c.b.y - c.a.y }, { x: q.x - p.x, y: q.y - p.y });
      if (Math.abs(den) < 1e-12) return;
      const t = cross({ x: 0, y: 0 }, { x: p.x - c.a.x, y: p.y - c.a.y }, { x: q.x - p.x, y: q.y - p.y }) / den;
      const k = cross({ x: 0, y: 0 }, { x: p.x - c.a.x, y: p.y - c.a.y }, { x: c.b.x - c.a.x, y: c.b.y - c.a.y }) / den;
      if (t > 1e-6 && t < 1 - 1e-6 && k >= -1e-9 && k <= 1 + 1e-9) ts.add(t);
    });
  }
  c.top.forEach((q, i) => {
    const r = c.top[i + 1];
    const [hq, hr] = [q.h + room.shift - room.hv, r ? r.h + room.shift - room.hv : 0];
    if (r && hq * hr < 0) ts.add(q.t + ((r.t - q.t) * hq) / (hq - hr));
  });
  const sorted = [...ts].sort((x, y) => x - y);
  const holds = (q: P, kinds: RoofPiece['kind'][]) => outsidePlanes(pieces.filter((piece) => isPointInPolygon2D(q, piece.ring)), ({ kind }) => ({ role: kind }))
    .some((piece) => kinds.includes(piece.kind));
  const kept = sorted.slice(1).map((t1, i) => {
    const t0 = sorted[i]!;
    const m = (t0 + t1) / 2;
    return { t0, t1, keep: holds(at(m, 1), ['slope']) && holds(at(m, -1), ['slope', 'over']) && top(m) - bottom(m) > 0.01 };
  });
  const runs: Array<[number, number]> = [];
  for (const k of kept) {
    if (!k.keep) continue;
    const last = runs[runs.length - 1];
    if (last && Math.abs(last[1] - k.t0) < 1e-9) last[1] = k.t1;
    else runs.push([k.t0, k.t1]);
  }
  // As the room's other walls (`wallRuns`), none this short: a corner of the loft over it to the rounding of the plan.
  return runs.filter(([t0, t1]) => (t1 - t0) * len > ROOM_WALL_M).map(([t0, t1]) => {
    const inside = sorted.filter((t) => t >= t0 - 1e-9 && t <= t1 + 1e-9);
    const along = (h: (t: number) => number) => profileInOrder(clean2(inside.map((t) => ({ t: (t - t0) / (t1 - t0), h: Math.max(h(t), bottom(t)) }))), 5);
    return { ...c, a: at(t0), b: at(t1), top: along(top), bottom: along(bottom) };
  });
}

/** The part of a profile from t0 to t1, its ends at 0 and 1. */
function profileBetween(profile: Array<{ t: number; h: number }>, t0: number, t1: number): Array<{ t: number; h: number }> {
  const inner = profile.filter((q) => q.t > t0 + 1e-9 && q.t < t1 - 1e-9);
  return [{ t: t0, h: interpolateProfileHeight(profile, t0) }, ...inner, { t: t1, h: interpolateProfileHeight(profile, t1) }].map((q) => ({ t: (q.t - t0) / (t1 - t0), h: q.h }));
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const ringArea = (ring: P[]) => planAreaOf(ring);

/**
 * The glazed share of a plane, in plan: the ring scaled about its centroid by the factor that, cut
 * to the ring, gives `fraction` of its area. A glazed area that stays on the plane whatever its shape.
 */
export function glazedShare(ring: P[], fraction: number): P[] {
  if (fraction >= 1) return ring;
  const total = ringArea(ring);
  let cx = 0;
  let cy = 0;
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const c = p.x * q.y - q.x * p.y;
    twice += c;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  const centre = { x: cx / (3 * twice), y: cy / (3 * twice) };
  const outline: Polygon = [ring.map((q) => [q.x, q.y] as [number, number])];
  const cut = (k: number): P[] => {
    const scaled: Polygon = [ring.map((q) => [centre.x + (q.x - centre.x) * k, centre.y + (q.y - centre.y) * k] as [number, number])];
    const parts = robustClipping('intersection', scaled, outline);
    const rings = parts.map((part) => part[0].slice(0, -1).map(([x, y]) => ({ x, y })));
    return rings.reduce((best, r) => (ringArea(r) > ringArea(best) ? r : best), [] as P[]);
  };
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 40; i += 1) {
    const k = (lo + hi) / 2;
    if (ringArea(cut(k)) < fraction * total) lo = k;
    else hi = k;
  }
  return cut(hi).map((q) => ({ x: round3(q.x), y: round3(q.y) }));
}

/**
 * A slope's glazing over `fraction` of it, in its plane (`roofWindowInPlane`). On a rectangle (its
 * foot first) a strip along the foot, `fraction` of the way up; on any other shape the slope
 * scaled about its middle (`glazedShare`), drawn from its lowest edge along the foot.
 */
function slopeGlazing(name: string, slope: SlopeUpdates, fraction: number, level: number, extra: Record<string, unknown>) {
  const plane = roofPlaneOf(slope);
  const ring = slope.coordinates;
  const inward = (q: P) => (q.x - plane.foot.x) * plane.up.x + (q.y - plane.foot.y) * plane.up.y;
  const [a, b, c, d] = ring;
  const rectangle = ring.length === 4 && Math.abs(inward(b)) < 1e-6 && Math.abs(dist(a, b) - dist(c, d)) < 1e-3
    && Math.abs(inward(c) - inward(d)) < 1e-6 && Math.abs((c.x - b.x) * (b.x - a.x) + (c.y - b.y) * (b.y - a.y)) < 1e-3 * dist(a, b) * dist(b, c);
  let line: [P, P];
  let run: number;
  let outline: P[] | undefined;
  if (rectangle) {
    line = [a, b];
    run = fraction * inward(c);
  } else {
    // A share polygon-clipping cannot cut stops the roof with a plain message (`fitOneRoofPart`).
    outline = clipOr(() => glazedShare(ring, fraction), (failure): never => {
      console.warn('[Roof] polygon-clipping failed:', failure);
      throw plainMessageError(`Vulcan cannot cut the glazing on ${name} to its share of the slope. Change Roof glazed a little, or draw the roof planes.`);
    });
    const u = { x: (b.x - a.x) / dist(a, b), y: (b.y - a.y) / dist(a, b) };
    // Its edges along the foot.
    const edges = outline.flatMap((q, i): Array<[P, P]> => {
      const r = outline![(i + 1) % outline!.length];
      return dist(q, r) > 1e-3 && Math.abs((r.x - q.x) * u.y - (r.y - q.y) * u.x) < 1e-3 * dist(q, r) ? [[q, r]] : [];
    });
    const low = (e: [P, P]) => (inward(e[0]) + inward(e[1])) / 2;
    line = edges.reduce<[P, P] | null>((best, e) => (!best || low(e) < low(best) - 1e-6 || (Math.abs(low(e) - low(best)) <= 1e-6 && dist(...e) > dist(...best)) ? e : best), null)
      ?? [outline[0], outline[1]];
    run = ringArea(outline) / dist(...line);
  }
  const width = round3(dist(...line));
  const height = round3(run / Math.cos((plane.pitch * Math.PI) / 180));
  const placed = roofWindowInPlane(plane, line, height, outline);
  return {
    coordinates: line.map((q) => ({ x: q.x, y: q.y, z: level })),
    width,
    height,
    // Its face stores the area, as the save writes it (to 2 decimals).
    area: roundToTwoDecimals(width * height),
    pitch: plane.pitch,
    orientation360: slope.orientation360,
    base_height: round3(placed.foot),
    free_area_height: height,
    mid_height: calculateDerivedWindowMidHeight(placed.foot, height, 'whole', height, plane.pitch),
    extra_json: { ...extra, geometry_face: placed.face },
  };
}

/** The roof's anchor: the member holding its parameters. */
export function roofAnchor(members: Element[]): Element | undefined {
  return members.find((m) => getHemieBundle(m)?.parameters);
}

/** The anchor of the fitted roof `element` is a plane of (not saved as drawn): the roof Refit fits again (`refitRoof`). */
export function fittedRoofAnchorOf(element: Element, elements: Element[]): Element | undefined {
  const tag = getHemieBundle(element);
  const anchor = tag?.kind === 'roof' ? roofAnchor(getHemieBundleMembers(elements, tag.bundle_id)) : undefined;
  const p = anchor && roofParameters(anchor);
  return p && !p.drawn ? anchor : undefined;
}

export const roofParameters = (anchor: Element): RoofParameters | null => {
  const tag = getHemieBundle(anchor);
  return tag?.kind === 'roof' && tag.parameters ? (tag.parameters as unknown as RoofParameters) : null;
};

/**
 * Selects a roof part just placed, all its members, and keeps the storey the user is on. A roof
 * sits on the storey above the one it covers, so selecting it would make that roof storey active,
 * and what was added next (plant from To add, a window) landed there.
 */
export function selectPlacedRoof(
  store: {
    getState: () => Pick<HemieBundleStore, 'elementsById'> & {
      currentFloorZ: number;
      setSelectedElementIds: (ids: string[]) => void;
      setCurrentFloorZ: (z: number) => void;
    };
  },
  anchorId: string,
): void {
  const state = store.getState();
  const storey = state.currentFloorZ;
  const tag = getHemieBundle(state.elementsById[anchorId]);
  const ids = tag ? getHemieBundleMembers(Object.values(state.elementsById), tag.bundle_id).map((m) => m.id) : [];
  state.setSelectedElementIds([anchorId, ...ids.filter((id) => id !== anchorId)]);
  if (store.getState().currentFloorZ !== storey) store.getState().setCurrentFloorZ(storey);
}

/** Two eaves heights are the same (m): an outline's is rounded to 0.01, so one stated to 0.001 is up to half of that away, and a float past it. */
const sameEaves = (a: number, b: number): boolean => Math.abs(a - b) < 0.006;

/** The outline now is not the one the roof was fitted to: a corner or the eaves moved, or it cannot be cut (the roof editor names why, `roofPartFit`). */
function outlineMoved(now: StoreyOutline | null | OutlineProblem, p: RoofParameters): boolean {
  if (!now || 'problem' in now || !p.outline || now.edges.length !== p.outline.length || !sameEaves(now.eaves, p.eaves ?? now.eaves)) return true;
  return now.edges.some((e, i) => dist(e.a, p.outline![i]) > 0.005);
}

/**
 * Opening a model: an estimated conservatory's roof states as its eaves the height of its walls without their base. Its
 * planes were drawn at the top of the walls, so only the stated eaves change, and only on a roof that otherwise fits.
 */
export function conservatoryRoofEavesOnOpen(elements: Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const anchor of elements) {
    const p = roofParameters(anchor);
    const now = p?.part && !p.drawn && p.eaves !== undefined ? partOutline(elements, p.part) : null;
    if (!p || !now || now.part !== 'conservatory' || !outlineMoved(now, p) || outlineMoved(now, { ...p, eaves: now.eaves })) continue;
    if (!sameEaves((anchor as { base_height?: number }).base_height ?? NaN, now.eaves)) continue;
    changed[anchor.id] = { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...p, eaves: now.eaves } } } } as Element;
    lines.push(openNoticeLine({ what: `${getHemieBundle(anchor)!.bundle_name ?? anchor.name} eaves`, before: `${p.eaves} m`, after: `${now.eaves} m`, why: 'an earlier estimate left out the height of the base of its walls' }));
  }
  return { lines, changed };
}

/**
 * A roof Vulcan fitted that its walls have left, and what the assessor does (the issue that stops the run on it):
 * the walls under it no longer stand on the lines, or reach the eaves, it was fitted to (`outlineMoved`), and no fit
 * drew over the change. `refit`: Refit fits it to them (`refitRoof`). Walls still on the storey that close no outline
 * now say their ends do not meet; no walls left, or a fit Vulcan cannot make, give the roof editor's own problem
 * (`roofPartFit`), which names its fix. A roof saved as drawn (`drawn`:
 * the assessor edited its planes) keeps its planes. Null when the roof stands on its walls.
 */
export function roofOffItsWalls(anchor: Element, elements: Element[], basis: RoofBasis): { message: string; refit: boolean } | null {
  const p = roofParameters(anchor);
  if (!p?.outline || p.drawn || !outlineMoved(roofOutline(elements, p), p)) return null;
  const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
  // The storey above or a flat roof now over its point: Refit fits it at a point they leave (`roofPointNow`), or they cover all of it.
  const at = roofPointNow(elements, p, name);
  if ('problem' in at) return { message: at.problem, refit: false };
  const fit = roofPartFit(elements, { ...p, at }, basis, { name, anchor });
  // Walls still on the storey that close no outline: their ends no longer meet (`roofPartFit` says the outline is gone).
  if ('problem' in fit && !fit.outline && !p.part && roofOutline(elements, { ...p, at }) === null && elements.some((e) => isWall(e) && level(e) === p.level)) {
    return { message: `The walls under '${name}' do not meet now. Snap the wall ends to the walls they join, then refit the roof.`, refit: false };
  }
  if ('problem' in fit) return { message: fit.problem, refit: false };
  return { message: `'${name}' does not fit its walls now. Refit the roof to its walls.`, refit: true };
}

/**
 * A fitted roof part that is not sound (`roofFaults`, the exact check), and what the assessor does: the issue that stops the run on it. It
 * reads the fit of the roof's parameters, as a refit draws it: the open draws a roof an earlier fit saved another way
 * again (a house roof in `roofPartsFromParametersOnOpen`; a part with a fault its fit now has not in `faultyRoof`). The fix:
 * a wall that, set to eaves from gable or half-hip, else to gable from eaves, gives a roof with no fault, the nearest the
 * fault first; else to change the roof planes (they are then drawn). A roof saved as drawn
 * is read as drawn (`drawnRoofFaults`). Null too when its walls have left it,
 * which `roofOffItsWalls` says, or when the fit is refused, which the roof editor says (`roofPartFit`).
 */
export function roofFaultIssue(anchor: Element, elements: Element[], basis: RoofBasis): string | null {
  const view = faultyFit(anchor, elements, basis);
  if (!view) return null;
  const { outline, p, faults } = view;
  const tries = wallTypeTries(outline, p, view.fit);
  // A fix gives a sound roof: the check finds no fault (a step with no wall under it is one), and adds no room error the converter gives.
  const fix = soundFix(elements, outline, p, basis, tries, anchor);
  const said = faultSaid(faults[0]!, getHemieBundle(anchor)!.bundle_name ?? anchor.name, outline);
  return `${said} ${fix ? `Set ${fix.walls} to ${fix.type}, or change the roof planes.` : 'Change the roof planes.'}`;
}

/** The fit of a fitted roof part that is not sound, with its faults (`roofFaultIssue`); null for a sound one, and where the issue is null. */
export function faultyFit(anchor: Element, elements: Element[], basis: RoofBasis): { p: RoofParameters; outline: StoreyOutline; fit: PartRoofFit; faults: RoofFault[] } | null {
  const p = roofParameters(anchor);
  if (!p?.outline || p.drawn || roofOffItsWalls(anchor, elements, basis)) return null;
  const view = roofPartFit(elements, p, basis, { anchor });
  if ('problem' in view) return null;
  const faults = fitFaults(view.fit);
  return faults.length ? { p, ...view, faults } : null;
}

/**
 * Each wall the roof editor offers a type for, with the type to try on it to clear the first fault of `fit` (a refused fit's
 * is the first wall it names), in the order the check offers them (`roofFaultIssue`): a wall given a slope first (a gable, half-hip or abutting end set to eaves), then
 * one whose slope goes: a slope taken off the house's own walls can clear the fault with a roof far from the one the
 * assessor typed. In each, nearest the fault first: its own wall, then its neighbours, out round the outline.
 */
export function wallTypeTries(outline: StoreyOutline, p: RoofParameters, fit: PartRoofFit | FitProblem): Array<{ wall: string; type: RoofEdgeType }> {
  const at = ('problem' in fit ? fit.bare?.[0] : fitFaults(fit)[0]?.edge) ?? 0;
  const n = outline.edges.length;
  const near = (i: number) => Math.min((i - at + n) % n, (at - i + n) % n);
  const types = roofEdgeTypes(outline, p);
  return outline.edges.flatMap((e, i) => {
    const type: RoofEdgeType = types[i] === 'eaves' ? 'gable' : 'eaves';
    return e.wall && !e.fixed ? [{ wall: e.wall, type, i }] : [];
  }).sort((a, b) => Number(a.type !== 'eaves') - Number(b.type !== 'eaves') || near(a.i) - near(b.i));
}

/** How far a corner of a drawn plane may be from a wall, or from another plane, and still be on it (m), and its height off (m). */
const DRAWN_ON_M = 0.05;

/** A fault of drawn roof planes (`drawnRoofFaults`): its message, and Refit where the fix is a fitted roof's Refit. */
export type DrawnRoofFault = Readonly<{ message: string; fix?: 'refit' }>;

/**
 * Each fault of the roof planes the assessor drew, as drawn: loose planes, and a roof part saved as drawn. Nothing reads
 * them as a shortcut or fits them: a fault is what the planes are. `inside`: a point of a plane's eaves (its lowest
 * height) inside the zone's roof in plan, on no wall, in no part cut out of it and on no plane that carries it down (its eaves inside the house);
 * where walls stand in line on each side of it, the eaves are over an opening in that wall line. `past`: a point of a
 * plane's top on the edge of a plane that faces it, above it there, with no wall under it. `overlap`: two pitched planes
 * over the same area where neither is cut for the other (`deriveRoofCutout`) and no floor is between them, said once per pair. A drawn roof part's cover is read on its outline (`coverFaults`, as a fit's), so
 * its own planes are not compared in pairs. Eaves on a fitted part roof that does not close against the house roof now
 * (`closesOtherwiseNow`) are that roof's issue: its Refit. A fitted roof's planes are the fit's (`roofFaultIssue`), and a dormer's sit on
 * the roof: a fitted heated slope is read only as the other of an `overlap`, and the dormer tool's planes never. Per plane id (a part's anchor for its cover), each issue.
 */
export const drawnRoofFaults = (elementsById: Record<string, Element>, basis: RoofBasis): Map<string, DrawnRoofFault[]> =>
  perRoofBasis(drawnFaults, elementsById, basis, '', () => readDrawnFaults(elementsOf(elementsById), basis));
function readDrawnFaults(all: Element[], { floors, globalOrientationOffset: offset }: RoofBasis): Map<string, DrawnRoofFault[]> {
  const out = new Map<string, DrawnRoofFault[]>();
  const fitted = new Set(fittedRoofAnchors(all, true).map((a) => getHemieBundle(a)!.bundle_id));
  const drawnParts = new Set(all.filter((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e)?.drawn).map((e) => getHemieBundle(e)!.bundle_id));
  const say = (e: Element, message: string, fix?: 'refit') => {
    const said = out.get(e.id) ?? [];
    if (!said.some((f) => f.message === message)) out.set(e.id, [...said, { message, ...(fix ? { fix } : {}) }]);
  };
  const roofs = all.flatMap((e) => {
    const plane = e as BuildingElementOpaque & { pitch?: number; base_height?: number; orientation360?: number };
    // A roof in plan: a shape with an area (a vertical one has none).
    if (!isRoofLikeOpaqueElement(e) || (e.coordinates?.length ?? 0) < 3 || planAreaOf(e.coordinates) < DRAWN_ON_M ** 2 || typeof plane.pitch !== 'number' || typeof plane.base_height !== 'number') return [];
    const basis = slopedPolygonPlaneBasis(e.coordinates.map((q) => [q.x, q.y] as [number, number]), isOrientationPitchAxis(e) ? 'orientation' : 'bottom-edge', plane.orientation360 ?? 0, offset);
    const z = (q: P) => (basis ? elevationAtSlopedVertexM([q.x, q.y], basis.anchorXY, basis.upslope2D, plane.base_height!, plane.pitch!) : plane.base_height!);
    const bundle = getHemieBundle(e)?.bundle_id ?? '';
    return [{ e, z, up: basis?.upslope2D, pitched: !isLowRoof(plane), own: !fitted.has(bundle) && !e.extra_json?.dormer_bundle, part: drawnParts.has(bundle) ? bundle : undefined }];
  });
  const walls = all.filter(isVerticalLineWall);
  const onWall = (q: P) => walls.some((w) => distToRing(q, [w.coordinates[0]!, w.coordinates[1]!]) <= DRAWN_ON_M);
  // Walls in line on each side of a point: it is over an opening in that wall line.
  const inOpening = (q: P) => walls.some((w) => {
    const [a, b] = [w.coordinates[0]!, w.coordinates[1]!];
    const length = dist(a, b);
    if (length < DRAWN_ON_M) return false;
    const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    const off = (c: P) => Math.abs((c.x - a.x) * uy - (c.y - a.y) * ux);
    const along = (c: P) => (c.x - a.x) * ux + (c.y - a.y) * uy;
    if (off(q) > DRAWN_ON_M) return false;
    const inLine = walls.filter((o) => off(o.coordinates[0]!) <= DRAWN_ON_M && off(o.coordinates[1]!) <= DRAWN_ON_M);
    const t = along(q);
    return inLine.some((o) => Math.max(along(o.coordinates[0]!), along(o.coordinates[1]!)) <= t + DRAWN_ON_M)
      && inLine.some((o) => Math.min(along(o.coordinates[0]!), along(o.coordinates[1]!)) >= t - DRAWN_ON_M);
  });
  // The edge of each zone's roof in plan: a corner on it is at the roof's edge, not inside the house.
  const edges = new Map<string, P[][]>();
  const edgeOf = (zone: string) => edges.get(zone) ?? (() => {
    const rings = clipOr(() => ringsOf(robustClipping('union', ...(roofs.filter((o) => (o.e.zoneId ?? '') === zone).map((o) => asPolygon(o.e.coordinates)) as [Polygon]))), () => []);
    edges.set(zone, rings);
    return rings;
  })();
  // The points of a ring at its lowest (or highest) height: each such corner, and points along each edge between two.
  const along = (ring: P[], at: (q: P) => boolean) => ring.flatMap((q, i) => {
    const n = ring[(i + 1) % ring.length]!;
    return at(q) ? [q, ...(at(n) ? [0.25, 0.5, 0.75].map((t) => ({ x: q.x + (n.x - q.x) * t, y: q.y + (n.y - q.y) * t })) : [])] : [];
  });
  // A fitted part roof Refit is offered for because the house roof changed (`closesOtherwiseNow`), by its planes' bundle.
  const stales = new Map<string, Element | null>();
  const staleAnchor = (e: Element): Element | undefined => {
    const bundle = getHemieBundle(e)?.bundle_id;
    if (!bundle) return undefined;
    if (!stales.has(bundle)) {
      const anchor = getHemieBundleMembers(all, bundle).find((m) => roofParameters(m));
      stales.set(bundle, anchor && closingDraw(anchor, all) ? anchor : null);
    }
    return stales.get(bundle) ?? undefined;
  };
  // A piece over another roof's room or loft is none of the planes HEM takes, so none of these read it.
  const pitched = roofs.filter((r) => r.pitched && getHemieBundle(r.e)?.run_on !== 'loft');
  const drawn = pitched.filter((r) => r.own);
  const heightOf = new Map(roofs.map((r) => [r.e.id, r.z]));
  const riseOver = (q: P, loft: Element, e: Element) => (heightOf.get(loft.id)?.(q) ?? 0) - (heightOf.get(e.id)?.(q) ?? 0);
  const cutOf = (e: Element) => deriveRoofCutout(e, all, effectiveFloorsOf(floors, all), offset)?.polygons ?? [];
  const floorsOn = (e: Element) => floorsOver(e, all, effectiveFloorsOf(floors, all), offset);
  for (const r of drawn) {
    const ring = r.e.coordinates;
    const low = Math.min(...ring.map(r.z));
    const others = roofs.filter((o) => o.e.id !== r.e.id && o.e.zoneId === r.e.zoneId);
    const onOther = (q: P) => others.filter((o) => distToRing(q, o.e.coordinates) <= DRAWN_ON_M || isPointInPolygon2D(q, o.e.coordinates));
    const atEdge = (q: P) => edgeOf(r.e.zoneId ?? '').some((x) => distToRing(q, x) <= DRAWN_ON_M);
    const covered = (q: P) => outsidePlanes([r, ...onOther(q)].map((o) => o.e), getHemieBundle)[0] !== r.e
      || ringsOf(cutOf(r.e)).some((x) => distToRing(q, x) <= DRAWN_ON_M || isPointInPolygon2D(q, x));
    const eaves = along(ring, (q) => r.z(q) <= low + DRAWN_ON_M).filter((q) => !covered(q) && !onWall(q) && !atEdge(q) && !onOther(q).some((o) => o.z(q) <= r.z(q) + DRAWN_ON_M));
    // Eaves on a part roof that does not close against the house roof now: that roof's Refit is the fix.
    const stale = eaves.flatMap((q) => onOther(q).flatMap((o) => staleAnchor(o.e) ?? []).slice(0, 1));
    for (const anchor of new Set(stale)) say(anchor, `'${getHemieBundle(anchor)!.bundle_name ?? anchor.name}' does not close against the house roof. Refit the roof.`, 'refit');
    const inside = eaves.filter((q) => !onOther(q).some((o) => staleAnchor(o.e)));
    if (inside.length) {
      say(r.e, inside.every(inOpening)
        ? `'${r.e.name}' drops to its eaves over an opening in the walls. Draw a wall under its eaves, or change the roof planes.`
        : `'${r.e.name}' drops to its eaves inside the house. Change the roof planes.`);
    }
    // Its top on the edge of a plane that faces it and is lower there: it rises past that plane's ridge. A plane that does
    // not face it meets it at a step, as a fitted roof draws one.
    const top = Math.max(...ring.map(r.z));
    const ridge = along(ring, (q) => r.z(q) >= top - DRAWN_ON_M);
    const facing = (o: typeof r) => !!r.up && !!o.up && !withinLimit(wayGap({ x: r.up[0], y: r.up[1] }, { x: o.up[0], y: o.up[1] }), ANGLE_LIMITS.faces_deg);
    const under = drawn.find((o) => o.e.id !== r.e.id && o.e.zoneId === r.e.zoneId && facing(o)
      && ridge.some((q) => distToRing(q, o.e.coordinates) <= DRAWN_ON_M && r.z(q) > o.z(q) + DRAWN_ON_M && !onWall(q)));
    if (under) say(r.e, `'${r.e.name}' rises past '${under.e.name}' where they meet. Change the roof planes.`);
    // Each pair once, a fitted slope's on the drawn plane; a drawn part's own planes are read on its outline below.
    for (const o of pitched) {
      if (o.e.zoneId !== r.e.zoneId || (r.part && r.part === o.part)
        || (o.own ? o.e.id <= r.e.id : !!o.e.extra_json?.dormer_bundle || [r.e, o.e].some((e) => isColdRoofPlane(e, all)))) continue;
      const shared = clipOr(() => {
        // A floor over one of the two and not the other is between them: a storey that stands out over a lower roof.
        const both = robustClipping('intersection', asPolygon(ring), asPolygon(o.e.coordinates));
        return both.length ? areaOf(robustClipping('difference', both, cutOf(r.e), cutOf(o.e), robustClipping('xor', floorsOn(r.e), floorsOn(o.e)))) : 0;
      }, () => 0);
      // Past the rounding of the smaller plane, as `coverFaults` reads a roof's.
      const around = (x: P[]) => x.reduce((sum, q, i) => sum + dist(q, x[(i + 1) % x.length]!), 0);
      if (shared > COVER_M * Math.min(around(ring), around(o.e.coordinates))) {
        say(r.e, `'${r.e.name}' and '${o.e.name}' are over the same area. Draw each roof only up to the other, delete a roof drawn twice, or draw a dormer's walls with their bottom On roof.`);
      }
    }
  }
  // A drawn roof part: its planes' cover of its walls' outline, as a fit's is read.
  for (const anchor of all.filter((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e)?.drawn)) {
    const p = roofParameters(anchor)!;
    const outline = roofOutline(all, p);
    if (!outline || 'problem' in outline) continue;
    const planes = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id).filter((m) => isRoofPlane(m) && (m.coordinates?.length ?? 0) >= 3);
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    for (const kind of coverFaults(outline.edges.map((e) => e.a), planes.flatMap((m) => openToSky(planes, m, riseOver)), true)) say(anchor, `${faultSaid({ kind }, name, outline)} Change the roof planes.`);
  }
  return out;
}
const drawnFaults: RoofBasisMemo<Map<string, DrawnRoofFault[]>> = new WeakMap();

/**
 * A fitted storey roof whose outline leaves some of the storey's floor under no roof (`uncoveredFloor`): a step under
 * `SHORT_EDGE_M` put on the roof's own line. A warning a strip, each with its own fix: the run takes the roof as fitted,
 * and the assessor puts the walls in line or draws the planes. None for a roof saved as drawn, a part's roof, or one
 * whose outline changed (Refit is offered: the fit it would draw is a new outline).
 */
export function roofUncoveredWarnings(anchor: Element, elementsById: Record<string, Element>): string[] {
  const p = roofParameters(anchor);
  if (!p?.outline || p.drawn || p.part) return [];
  let byRoof = uncoveredWarnings.get(elementsById);
  if (!byRoof) uncoveredWarnings.set(elementsById, (byRoof = new Map()));
  if (!byRoof.has(anchor.id)) byRoof.set(anchor.id, uncoveredSaid(anchor, p, Object.values(elementsById)));
  return byRoof.get(anchor.id)!;
}
function uncoveredSaid(anchor: Element, p: RoofParameters, elements: Element[]): string[] {
  const outline = roofOutline(elements, p);
  if (!outline || 'problem' in outline || !outline.floor || roofOutlineChanged(anchor, elements)) return [];
  const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
  // A cut that fails here does not stop the fit: the warning says the check did not run, and the fix.
  const strips = uncoveredFloor(outline.floor.ring, p.outline!, outline.floor.walls);
  if (!strips) return [`Vulcan cannot check that '${name}' covers the floor. Draw the roof planes.`];
  const list = (names: string[]) => (names.length > 3 ? `${names[0]} and ${names.length - 1} other walls` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]!);
  return strips.map(({ area, walls, line, steps }) => {
    const beside = walls.length ? ` beside ${list(walls)}` : '';
    // Refit draws the roof on the walls as moved (`roofRefitOffered`).
    const fix = line ? `Put ${list(walls)} in line with ${line}${steps.length ? `, delete ${list(steps)}` : ''}, then refit the roof, or draw the roof planes.` : 'Draw the roof planes.';
    return `'${name}' does not cover ${area.toFixed(2)} m² of floor${beside}. ${fix}`;
  });
}
const uncoveredWarnings = new WeakMap<object, Map<string, string[]>>();

/** Each roof part's issue (`roofFaultIssue`), per model and roof (`perRoofBasis`). */
const roofFaultIssues: RoofBasisMemo<string | null> = new WeakMap();

/** A memo of what a roof's fit gives, per elements map, floors, then north, target form, Fabric tab rows and roof. */
export type RoofBasisMemo<T> = WeakMap<object, WeakMap<object, Map<string, T>>>;

/** `make()`, read once per elements map, everything in `basis` a roof's fit and its fixes read, and `id`. */
export function perRoofBasis<T>(memo: RoofBasisMemo<T>, elementsById: Record<string, Element>, basis: RoofBasis, id: string, make: () => T): T {
  let byFloors = memo.get(elementsById);
  if (!byFloors) memo.set(elementsById, (byFloors = new WeakMap()));
  let byRoof = byFloors.get(basis.floors);
  if (!byRoof) byFloors.set(basis.floors, (byRoof = new Map()));
  const key = `${basis.globalOrientationOffset}\n${basis.existingBuilding()}\n${JSON.stringify(basis.complianceSettings.hemieSettings ?? {})}\n${id}`;
  if (!byRoof.has(key)) byRoof.set(key, make());
  return byRoof.get(key)!;
}

/** `roofFaultIssue`, read once per model: the issue list and the roof editor read it on each render. */
export function roofFaultIssueOf(anchor: Element, elementsById: Record<string, Element>, basis: RoofBasis): string | null {
  if (!roofParameters(anchor)) return null;
  return perRoofBasis(roofFaultIssues, elementsById, basis, anchor.id, () => roofFaultIssue(anchor, Object.values(elementsById), basis));
}

/** The issue's first sentence: the fault, at the wall `roofFaults` names. */
function faultSaid(fault: RoofFault, name: string, outline: StoreyOutline): string {
  const wall = fault.edge === undefined ? '' : outline.edges[fault.edge]?.wall ?? '';
  const slope = wall ? `The slope from ${wall}` : `A slope of '${name}'`;
  switch (fault.kind) {
    case 'gap': return `Part of the area inside the walls of '${name}' has no roof plane over it.`;
    case 'overlap': return `Two planes of '${name}' are over the same area.`;
    case 'past': return `${slope} rises past the ridge.`;
    case 'raised': return wall ? `The roof over ${wall} is above its eaves.` : `The roof over an eaves wall of '${name}' is above its eaves.`;
    case 'inside': return `${slope} drops to its eaves inside the house.`;
    case 'gable': return `${slope} drops to its eaves on a gable wall.`;
    case 'step': return `${slope} steps up from the roof beside it with no wall under the step.`;
    case 'plane': return fault.bent ? `${slope} is not flat.` : `${slope} does not match the pitch of any wall.`;
    case 'unread': return `Vulcan cannot read the roof of '${name}'.`;
    // The fit draws a room's floor in one piece: only planes an earlier fit saved (`savedFaults`) have this fault.
    case 'floor': throw new Error('A fitted room floor is one piece');
  }
}

/** The faults of the roof a fit draws: its faces, as fitted (`PartRoofFit.fitted`). A fitted room's floor is one piece. */
function fitFaults(fit: PartRoofFit): RoofFault[] {
  return fit.fitted ? roofFaults(fit.fitted.input, fit.fitted.fit) : [];
}

/** The floor of the room a fit of `p` draws: its slope and over pieces in plan (`roofPieces`), to the millimetre the draw saves them at. None with no room. */
function fitFloor(outline: StoreyOutline, p: RoofParameters, fit: PartRoofFit): P[][] | undefined {
  const room = p.use === 'room' ? roofRoom(outline, p, fit) : null;
  return room && !('problem' in room) ? roofPieces(fit, room).filter((piece) => piece.kind === 'slope' || piece.kind === 'over')
    .map((piece) => piece.ring.map((q) => ({ x: roundToTwoDecimals(q.x * 10) / 10, y: roundToTwoDecimals(q.y * 10) / 10 }))) : undefined;
}

/**
 * The faults of a fitted roof part's planes as saved (`savedPlanes`), where they are not its fit now (`asFitted`): planes
 * an earlier fit drew. They are read as they are, against what the fit is fitted to, each eaves wall's pitch that of the
 * slope saved on it. None where the planes are the fit's.
 */
function savedFaults(elements: Element[], anchor: Element, outline: StoreyOutline, p: RoofParameters, fit: PartRoofFit, offset: number): RoofFault[] {
  if (!fit.fitted) return [];
  const members = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id);
  const room = p.use === 'room' ? roofRoom(outline, p, fit) : null;
  const { faces, floor: pieces } = savedPlanes(members, outline, room && !('problem' in room) ? room : null, offset);
  const floor = p.use === 'room' ? pieces : undefined;
  if (asFitted(faces, fit.faces) && asFitted(floor ?? [], fitFloor(outline, p, fit) ?? [])) return [];
  const base = fit.fitted.input;
  const pitchOn = (i: number) => faces.find((f) => f.edge === i && !f.upper && !f.void)?.pitch;
  const input: FitRoofInput = { ...base, edgePitch: outline.edges.map((_, i) => pitchOn(i) ?? base.edgePitch?.[i]) };
  return roofFaults(input, { faces }, { floor });
}

/**
 * Whether planes saved are a fit's: over each wall (each slope, or a room's floor, as one), they cover the plan the fit's
 * do, to the notice's rounding (`SAME_ROOF_M`).
 */
function asFitted(saved: Array<P[] | RoofFitFace>, fitted: Array<P[] | RoofFitFace>): boolean {
  const key = (f: P[] | RoofFitFace) => ('ring' in f ? `${f.edge}${f.upper ? ':upper' : ''}` : '');
  const over = (of: Array<P[] | RoofFitFace>, k: string) => of.filter((f) => key(f) === k).map((f) => asPolygon('ring' in f ? f.ring : f));
  const past = (x: Polygon[], y: Polygon[]) => !x.length || !y.length || ringsOf(robustClipping('difference', x, y))
    .some((r) => planAreaOf(r) > (SAME_ROOF_M * r.reduce((sum, q, i) => sum + dist(q, r[(i + 1) % r.length]!), 0)) / 2);
  return clipOr(() => [...new Set([...saved, ...fitted].map(key))].every((k) => !past(over(saved, k), over(fitted, k)) && !past(over(fitted, k), over(saved, k))), () => false);
}

/** The kinds of a roof part's members that are its roof: each a plane over the outline (`roofPieces`). */
const ROOF_PLANE_KINDS: ReadonlySet<string> = new Set(['slope', 'over', 'void', 'loft']);

/**
 * A roof part's planes as saved, as `roofFaults` reads them: each a face of the wall its role names, its corners at the
 * heights above the eaves the plane has there, as 3D draws it (`slopedPolygonPlaneBasis`). A room's are taken back through
 * its slope's shift (`roomHeight`) to the roof they were cut from. `void`: a void's own pitch is not its wall's. `floor`:
 * the room's slope and over pieces in plan.
 */
function savedPlanes(members: Element[], outline: StoreyOutline, room: RoofRoom | null, offset: number): { faces: Array<RoofFitFace & { void: boolean }>; floor: P[][] } {
  const edgeOf = (wall: string | undefined) => {
    const i = outline.edges.findIndex((e) => e.wall && e.wall === wall);
    return i >= 0 ? i : outline.edges.findIndex((_, k) => wall === `edge ${k + 1}`);
  };
  // Back through `roomHeight`: up by the shift above the knee wall tops, the void below them down to the eaves.
  const fitted = (z: number) => (!room || room.shift >= 0 || z >= room.hw ? z - (room?.shift ?? 0) : (z * (room.hw - room.shift)) / room.hw);
  const planes = members.flatMap((m) => {
    const role = getHemieBundle(m)!.role;
    const kind = parseRoofRole(role)?.kind;
    const plane = m as BuildingElementOpaque & { pitch?: number; base_height?: number; orientation360?: number };
    if (!kind || !ROOF_PLANE_KINDS.has(kind) || (m.coordinates?.length ?? 0) < 3 || typeof plane.pitch !== 'number' || typeof plane.base_height !== 'number') return [];
    return [{ m, kind, role, plane: plane as typeof plane & { pitch: number; base_height: number } }];
  });
  // A plane on no wall of the outline now (edge -1), or with no way up, still covers its plan: it is on no slope.
  const faces = planes.map(({ m, kind, role, plane }) => {
    const points = m.coordinates.map((q) => [q.x, q.y] as [number, number]);
    const basis = slopedPolygonPlaneBasis(points, isOrientationPitchAxis(m) ? 'orientation' : 'bottom-edge', plane.orientation360 ?? 0, offset);
    const height = (q: P) => (basis ? elevationAtSlopedVertexM([q.x, q.y], basis.anchorXY, basis.upslope2D, plane.base_height, plane.pitch) : plane.base_height);
    const ring = m.coordinates.map((q) => ({ x: q.x, y: q.y, z: fitted(height(q) - outline.eaves) }));
    return { edge: edgeOf(roofRoleWall(role)), upper: role.includes(':upper'), ring, pitch: plane.pitch, void: kind === 'void' };
  });
  const floor = planes.filter(({ kind }) => kind === 'slope' || kind === 'over').map(({ m }) => m.coordinates);
  const z = faces.map((f) => facePlane(f.ring));
  return { faces: faces.flatMap((f, i) => {
    const seen = openToSky(members, planes[i]!.m, (q, loft) => z[planes.findIndex(({ m }) => m.id === loft.id)]!(q) - z[i]!(q));
    return seen[0] === planes[i]!.m.coordinates ? [f] : seen.map((ring) => ({ ...f, ring: ring.map((q) => ({ ...q, z: z[i]!(q) })) }));
  }), floor };
}

/**
 * The parts in plan of a roof part's plane (`e`) with no loft of its part over them: a room runs on under the loft of the
 * part beside it (`roofPieces`), so its slope there is no surface of the roof. `rise`: how far (m) a loft is over it at a point.
 */
function openToSky(members: Element[], e: Element, rise: (q: P, loft: Element, e: Element) => number): P[][] {
  const kindOf = (m: Element) => parseRoofRole(getHemieBundle(m)!.role)?.kind;
  const kind = kindOf(e);
  if (kind !== 'slope' && kind !== 'over') return [e.coordinates];
  const under = members.filter((m) => kindOf(m) === 'loft' && (m.coordinates?.length ?? 0) >= 3)
    .flatMap((m) => clipOr(() => ringsOf(robustClipping('intersection', asPolygon(e.coordinates), asPolygon(m.coordinates))), () => [])
      .filter((ring) => planAreaOf(ring) > SMALL_PIECE_M2 && ring.some((q) => rise(q, m, e) > SAME_ROOF_HEIGHT_M)));
  // What each loft covers, one at a time: polygon-clipping can fail on several that share their edges.
  return under.reduce((open, ring) => open.flatMap((r) => clipOr(() => fromMulti(robustClipping('difference', asPolygon(r), asPolygon(ring))), () => [r])), [e.coordinates as P[]]);
}

/** An edit moved the lines the outline's walls stand on, or the eaves: each line whole, for a new kind can split one or join it (`splitInLine`). */
function linesMoved(then: StoreyOutline, now: StoreyOutline | null | OutlineProblem): boolean {
  return !now || 'problem' in now || outlineMoved({ ...now, edges: linesOf(now) }, { outline: linesOf(then).map((e) => e.a), eaves: then.eaves } as RoofParameters);
}

/**
 * The roof editor offers Refit: the roof no longer matches what it was fitted to
 * (`roofOutlineChanged`), or an edge its edge types name is a party wall or under a wall above now
 * (`edgesAfterKindChange`; Refit keeps its shape), or a gable it drew opaque is on a party wall now (`drawnTypeOutOfDate`).
 */
export function roofRefitOffered(anchor: Element, elements: Element[], cuts = true): boolean {
  return roofOutlineChanged(anchor, elements) || refitForKinds(anchor, elements, cuts);
}

/** `roofRefitOffered` for what is not the outline: a gable's type, an edge's kind, a loft cut. */
function refitForKinds(anchor: Element, elements: Element[], cuts = true): boolean {
  if (getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id).some((m) => drawnTypeOutOfDate(m, elements))) return true;
  const p = roofParameters(anchor);
  return !!p?.outline && (namedFixed(roofOutline(elements, p) as StoreyOutline, p).length > 0 || (cuts && loftCutStale(anchor, elements, p)));
}

/**
 * A fitted part roof (a bay's, a conservatory's) Refit is offered for only because the house roof it runs on into or
 * closes against is not what it was fitted to (`houseRoofChanged`): its outline is where it was, and a fit draws it now.
 * A valley the user tagged that no longer lies on a warm house slope is theirs to move: that roof keeps Refit.
 * The open draws it again (`faultyRoof`); in the editor, a house plane's eaves on it name its Refit (`drawnRoofFaults`).
 * Its parameters to draw it with (`closingDraw`), or null.
 */
function closesOtherwiseNow(anchor: Element, elements: Element[]): RoofParameters | null {
  const closing = closingDraw(anchor, elements);
  return closing?.asSaved ? closing.draw : null;
}

/** How near a saved slope's pitch is to the redraw's to count as the same (float noise only: a typed 30.3° is not 30°). */
const SAME_PITCH_DEG = 0.05;

/**
 * `closesOtherwiseNow`'s reading: the parameters to draw the part roof with, at the pitch its saved slopes have (the
 * one chosen, else the one pitch its slopes, run-ons left out, are at; a draw argument only, never stored: with none
 * chosen the pitch follows the roof behind), and whether every slope is at that pitch (`asSaved`, within `SAME_PITCH_DEG`), so a
 * redraw changes only what closes it. A slope whose pitch the user typed is not: that roof keeps its Refit.
 */
function closingDraw(anchor: Element, elements: Element[]): { draw: RoofParameters; asSaved: boolean } | null {
  const p = roofParameters(anchor);
  if (!p?.part || !p.outline || p.drawn) return null;
  const cut = roofOutline(elements, p);
  if (outlineMoved(cut, p)) return null;
  const pitches = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id)
    .flatMap((m) => (parseRoofRole(getHemieBundle(m)!.role)?.kind === 'slope' && !getHemieBundle(m)!.run_on ? [(m as { pitch?: number }).pitch ?? NaN] : []));
  const one = (x: number) => pitches.every((y) => Math.abs(y - x) < SAME_PITCH_DEG);
  // A chosen category draws at its degrees.
  const chosen = p.pitchChoice === undefined ? undefined : roofPitchDegrees(p, (cut as StoreyOutline).part);
  const pitch = chosen ?? (pitches.length && one(pitches[0]!) ? pitches[0]! : undefined);
  const draw = p.pitchChoice !== undefined || pitch === undefined || p.flat ? p : { ...p, pitchChoice: pitch };
  if ('problem' in fitRoofPart(cut as StoreyOutline, draw)) return null;
  const valleyMoved = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id).some((m) => isRoofPlane(m) && partRoofValleyHouses(m, elements).some((v) => !v.house));
  if (valleyMoved || !houseRoofChanged(anchor, elements, cut as StoreyOutline, draw) || refitForKinds(anchor, elements)) return null;
  return { draw, asSaved: !!p.flat || (pitch !== undefined && pitches.length > 0 && one(pitch)) };
}

/**
 * A slope over the loft is cut at a floor no longer under the roof (deleted, or moved off it): a
 * draw that would join slopes with other values was refused (`acrossFloorCut`), so Refit is offered.
 */
function loftCutStale(anchor: Element, elements: Element[], p: RoofParameters): boolean {
  const cut = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id).flatMap((m) => roofRoleFloor(getHemieBundle(m)!.role) ?? []);
  if (!cut.length) return false;
  const outline = roofOutline(elements, p);
  const floors = outline && !('problem' in outline) ? roofFloors(elements, outline, p) : [];
  if ('problem' in floors) return false;
  const names = new Set(floors.map((f) => f.name));
  return cut.some((name) => !names.has(name));
}

/**
 * A part roof's saved slopes and closing walls against `fit`: how many, and the fit's plan and wall area less theirs (m²).
 * A wall above a lower slope is not compared: it follows from the slopes, and an earlier draw left it out (`roofStepWallsOnOpen`).
 */
function partRoofAgainstFit(anchor: Element, elements: Element[], fit: PartRoofFit) {
  const members = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id);
  const slopes = members.filter((m) => isRoofPlane(m) && pitchFacing((m as { pitch?: number }).pitch ?? 0) === 'up');
  const walls = members.filter((m) => parseRoofRole(getHemieBundle(m)!.role)?.kind === 'cheek' && !isRoofStepRole(getHemieBundle(m)!.role));
  const closures = (fit.closures ?? []).filter((c) => c.kind !== 'step');
  const planArea = (rings: P[][]) => rings.reduce((s, ring) => s + planAreaOf(ring), 0);
  return {
    slopes,
    sameWalls: walls.length === closures.length,
    walls: closures.reduce((s, c) => s + dist(c.a, c.b) * (profileMean(c.top) - profileMean(c.bottom)), 0)
      - walls.reduce((s, m) => s + ((m as { area?: number }).area ?? 0), 0),
    plan: planArea(fit.faces.map((f) => f.ring)) - planArea(slopes.map((m) => m.coordinates)),
    /** The length of the slopes' edges (m). */
    edges: slopes.reduce((sum, m) => sum + m.coordinates.reduce((s, q, i) => s + dist(q, m.coordinates[(i + 1) % m.coordinates.length]!), 0), 0),
    runsOn: (fit.faces as PartRoofFace[]).some((f) => f.runOn) || slopes.some((m) => getHemieBundle(m)?.run_on),
  };
}

/**
 * True when the roof no longer matches what it was fitted to: its outline or eaves moved, or, for a
 * bay's roof that runs on into the house roof now or did when fitted, the house roof changed (its
 * slopes no longer cover what a fit covers now, or it cannot be fitted now), or a valley it tags no
 * longer lies on a warm house slope. A part roof that never ran on is not compared. An edge whose
 * kind changed under the same outline is `roofRefitOffered`'s.
 */
export function roofOutlineChanged(anchor: Element, elements: Element[]): boolean {
  const p = roofParameters(anchor);
  if (!p?.outline) return false;
  const cut = roofOutline(elements, p);
  if (outlineMoved(cut, p)) return true;
  return houseRoofChanged(anchor, elements, cut as StoreyOutline, p);
}

/** `roofOutlineChanged` with the outline where it was: the house roof a part's roof runs on into or closes against changed. */
function houseRoofChanged(anchor: Element, elements: Element[], now: StoreyOutline, p: RoofParameters): boolean {
  // A part's roof, or a lower part of the storey's (`wallTopRegions`): each runs on into the house roof.
  if (!(p.part || now.lower) || p.drawn) return false;
  const fit = fitRoofPart(now, p);
  // It fitted once: a fit that cannot be made now (a run-on over the house ridge) is a change.
  if ('problem' in fit) return true;
  const { slopes, sameWalls, walls, plan, edges, runsOn } = partRoofAgainstFit(anchor, elements, fit);
  // A default pitch follows the roof behind.
  if (now.lower && p.pitchChoice === undefined && !fit.faces.every((f) => slopes.some((m) => Math.abs((m as { pitch: number }).pitch - f.pitch) < 0.5))) return true;
  // The walls that close it over the wall head: a house roof drawn, changed or gone changes them.
  // Their tops are the house roof's at corners rounded to the centimetre: up to 2 cm over their length.
  const closing = (fit.closures ?? []).reduce((sum, c) => sum + dist(c.a, c.b), 0);
  if (!sameWalls || Math.abs(walls) > Math.max(0.02, closing * 0.02)) return true;
  if (!runsOn) return false;
  // Its corners are stored to the millimetre, its walls' to the centimetre.
  if (Math.abs(plan) > Math.max(0.01, edges * 1e-3)) return true;
  // A valley the roof owner tagged that no longer lies on a warm house slope: a hand edit that
  // kept the area moved it, and its R10 is not proposed.
  return slopes.some((m) => partRoofValleyHouses(m, elements).some((v) => !v.house));
}

/**
 * A copy of the store that the calls write to and the store does not: an edit tried before it is made. It moves the walls
 * and storeys with each write (`applyWallStackCascade`), as the store does. It starts from `start`, the store's elements
 * now unless given: a copy reads its own elements (`written`), never a caller's `elementsById`.
 */
function trial(state: RoofBasis & Partial<Pick<HemieBundleStore, 'currentElements'>>, start = state.currentElements!()): HemieBundleStore {
  let n = 0;
  let elements = start;
  const commit = (next: Record<string, Element>) => {
    // Quiet: the draw it tries gives the reason.
    const done = applyWallStackCascade(state.floors, elements, next, state.floorsForZones(), state.floors, true);
    if (done) elements = next;
    return done;
  };
  return written({
    ...state,
    elementsById: elements,
    currentElements: () => elements,
    addElements: (drafts) => {
      const added = drafts.map((draft) => ({ ...draft, id: `trial-${(n += 1)}` }) as Element);
      return commit({ ...elements, ...Object.fromEntries(added.map((e) => [e.id, e])) }) ? added.map((e) => e.id) : [];
    },
    updateElementsBulk: (updates) => {
      const known = Object.entries(updates).filter(([id]) => elements[id]);
      commit({ ...elements, ...Object.fromEntries(known.map(([id, u]) => [id, { ...elements[id], ...u } as Element])) });
    },
    removeElement: (id) => {
      const { [id]: _removed, ...rest } = elements;
      return commit(rest);
    },
    writeAs: (_, write) => write(),
    allOrNothing: (write) => write(),
    noteSelection: () => () => {},
  });
}

/** Hand-drawn roof planes over the outline (not part of any part), and the roof windows in them. */
export function handDrawnRoofOver(elements: Element[], outline: StoreyOutline, z: number): Element[] {
  const ring = outline.edges.map((e) => e.a);
  const planes = elements.filter((e) => e.type === 'BuildingElementOpaque' && (e.coordinates?.length ?? 0) >= 3
    && level(e) === z + 1 && !getHemieBundle(e) && !e.extra_json?.dormer_bundle
    && typeof (e as { pitch?: number }).pitch === 'number' && pitchFacing((e as { pitch: number }).pitch) === 'up'
    && isPointInPolygon2D({
      x: e.coordinates.reduce((s, q) => s + q.x, 0) / e.coordinates.length,
      y: e.coordinates.reduce((s, q) => s + q.y, 0) / e.coordinates.length,
    }, ring));
  const names = new Set(planes.map((e) => e.name));
  return [...planes, ...elements.filter((e) => e.type === 'BuildingElementTransparent' && names.has(e.parent_element ?? ''))];
}

type SlopeUpdates = { coordinates: P[]; pitch: number; orientation360: number; base_height: number };

/**
 * A window's pitch, orientation and heights on a slope, in its plane (`roofWindowInPlane`). A window
 * drawn as a plan shape on plane `from` (its host before the draw) at pitch `was` keeps its size on
 * the slope and its foot (`planAtPitch`), as an open reads its size from the plan (the store gives a
 * hosted window its slope's new pitch while the roof is drawn, so `was` is read before). Null when it
 * cannot: no `from`, the slope faces another way, or the window drawn again does not lie on the slope in plan.
 */
function onSlope(w: Element, slope: SlopeUpdates, from: SlopeUpdates | undefined, was: unknown = (w as { pitch?: unknown }).pitch): Partial<Element> | null {
  const height = (w as { height?: number }).height;
  const plane = roofPlaneOf(slope);
  // A plan shape with no plane it was on has no size on the slope to keep: it is refused.
  if (w.coordinates.length >= 3 && !from) return null;
  const plan = w.coordinates.length >= 3 && from ? planAtPitch(w.coordinates, roofPlaneOf(from), plane, was) : undefined;
  if (plan === null || (plan && !isPanelFullyOnRoof({ coordinates: plan }, [slope as unknown as Element]))) return null;
  const placed = roofWindowInPlane(plane, plan ?? w.coordinates, height);
  const foot = roundToTwoDecimals(placed.foot);
  return {
    ...(plan ? { coordinates: plan } : {}),
    pitch: slope.pitch,
    orientation360: slope.orientation360,
    base_height: foot,
    ...(typeof height === 'number' ? { mid_height: calculateDerivedWindowMidHeight(foot, height,
      windowOpeningPart(w as unknown as WindowOpeningSource), windowOpeningFreeHeight(w as unknown as WindowOpeningSource), slope.pitch) } : {}),
    ...(placed.face ? { extra_json: { ...w.extra_json, geometry_face: placed.face } } : {}),
  } as Partial<Element>;
}

/**
 * A plan shape drawn on plane `from` at pitch `was`, on `to` at its pitch: each corner's run up the
 * slope from the shape's foot scales by cos(new) / cos(was), so its foot and its size on the slope
 * stay, whatever its shape or corner order. Its width and height read back from the plan
 * (`deriveSlopedElementDimensions`) stay as they were only where its first edge runs along the eaves:
 * they are read from that edge. Undefined at the same pitch, or with no pitch to scale from; null
 * where `to` faces another way than `from` (no stretch keeps its size), or `was` is upright. To the
 * millimetre, as the file keeps it (`formatCoords`).
 */
function planAtPitch(ring: Element['coordinates'], from: RoofPlane, to: RoofPlane, was: unknown): Element['coordinates'] | null | undefined {
  if (typeof was !== 'number' || Math.abs(was - to.pitch) < 1e-6) return undefined;
  const cosWas = Math.cos((was * Math.PI) / 180);
  if (cosWas <= 1e-9 || from.up.x * to.up.x + from.up.y * to.up.y < Math.cos(Math.PI / 180)) return null;
  const inward = (q: P) => (q.x - to.foot.x) * to.up.x + (q.y - to.foot.y) * to.up.y;
  const foot = Math.min(...ring.map(inward));
  const k = Math.cos((to.pitch * Math.PI) / 180) / cosWas - 1;
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return ring.map((q) => {
    const by = (inward(q) - foot) * k;
    return { ...q, x: mm(q.x + to.up.x * by), y: mm(q.y + to.up.y * by) };
  });
}

/**
 * A window a redraw left on no member: `gone`, the roof has no such wall now (`wallMemberAfter`); `full`, the
 * window does not fit in its wall, or on the slope under it at its size (`onSlope`).
 */
interface WallWindowLeft { name: string; left: 'gone' | 'full' }

/**
 * Whether line window `w` fits in `wall`, a wall member as a draw writes it: on its line end to end
 * (`isOpeningWithinWallLine`) and inside its face (`openingInWallFace`), as validation reads both. A
 * window with no sill has no height to judge, so it is judged on the line only: the run asks for its
 * sill. A wall with no base height holds no window.
 */
function fitsWall(w: Element, wall: { coordinates: Element['coordinates']; base_height?: unknown; height?: unknown; extra_json?: unknown }): boolean {
  if (w.coordinates?.length !== 2 || wall.coordinates.length !== 2 || typeof wall.base_height !== 'number' || !isOpeningWithinWallLine(w, wall)) return false;
  const sill = (w as { base_height?: unknown }).base_height;
  return typeof sill !== 'number' || openingInWallFace(w, wall, sill, wall.base_height);
}

/**
 * Where a window in roof wall member `host` (a gable, a knee wall, a wall to the loft) goes once
 * `draft` is written by `plan`: into the draft's member that updates `host` (`planBundleUpdate`), or,
 * on a roof drawn out of another, the one that takes its role (`takeFrom`), by the name it keeps, while
 * it fits there (`fitsWall`). `gone`: the draft has no such wall; `full`: the window does not fit in
 * it. Then the draw names the window: it never puts a window from a wall on a slope.
 */
function wallMemberAfter(w: Element, host: Element, draft: HemieBundleDraft, plan: BundleUpdatePlan, outOf?: DrawnOutOf): { name: string; moved?: SquareAcross } | { left: 'gone' | 'full' } {
  const role = getHemieBundle(host)!.role;
  const oldRole = (m: HemieBundleMemberDraft) => {
    const { kind, rest } = parseRoofRole(roofRoleWithoutFloor(m.role))!;
    return formatRoofRole(kind, outOf!.wallOf.get(rest) ?? rest);
  };
  const wall = draft.members.find((m) => m.updates.coordinates.length === 2 && (outOf ? oldRole(m) === role : plan.ids[m.role] === host.id));
  if (!wall) return { left: 'gone' };
  const name = keptName(plan, wall.name);
  if (fitsWall(w, wall.updates)) return { name };
  // The wall moved square across (a set-in room drawn narrower): its one place for the window is
  // square across with it, at its sill, where it fits there (UI_Conventions §2, one candidate).
  const moved = squareAcross(w, host, wall.updates.coordinates);
  return moved && fitsWall({ ...w, coordinates: moved.coordinates }, wall.updates) ? { name, moved } : { left: 'full' };
}

/** Line window `w` moved square across with its wall, and how far (m). */
interface SquareAcross { coordinates: Element['coordinates']; by: number }

/**
 * Line window `w` moved along wall `host`'s normal by how far line `to` is off `host` at the window's
 * middle: `fitsWall` then judges it on `to` (a wall turned a little moves it as far as at its middle).
 */
function squareAcross(w: Element, host: Element, to: Element['coordinates']): SquareAcross | null {
  const [a, b] = host.coordinates;
  const [c, d] = to;
  if (w.coordinates?.length !== 2 || !a || !b || !c || !d) return null;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const toLen = Math.hypot(d.x - c.x, d.y - c.y);
  if (len < 1e-9 || toLen < 1e-9) return null;
  const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
  const [p, q] = w.coordinates;
  const mid = { x: (p!.x + q!.x) / 2, y: (p!.y + q!.y) / 2 };
  // Where the window's normal through its middle meets `to`.
  const dir = { x: d.x - c.x, y: d.y - c.y };
  const den = n.x * dir.y - n.y * dir.x;
  if (Math.abs(den) < 1e-9) return null;
  const by = ((c.x - mid.x) * dir.y - (c.y - mid.y) * dir.x) / den;
  return {
    coordinates: w.coordinates.map((r) => ({ ...r, x: roundToTwoDecimals(r.x + n.x * by), y: roundToTwoDecimals(r.y + n.y * by) })),
    by: roundToTwoDecimals(Math.abs(by)),
  };
}

/**
 * What the user set on each wall under the outline, but its type and its door or roof flags: a
 * storey's walls, or a part's and the house wall it abuts.
 */
function storeyWallFabric(elements: Element[], outline: StoreyOutline): Record<string, Record<string, unknown>> {
  const names = new Set(outline.edges.map((e) => e.wall).filter(Boolean));
  return Object.fromEntries(elements.flatMap((e) => {
    if (!(outline.part ? isInferenceWallElement(e) && e.coordinates?.length === 2 : isWall(e)) || !names.has(e.name)) return [];
    return [[e.name, constructionOf(e)]];
  }));
}

/**
 * The fabric a draw gives the members of each kind (as `authoredFields`): what an outside tool
 * states for the kind (`memberFabric`), under what the roof's drawn members of that kind agree on.
 * So a member a refit adds, or numbers again (a loft slope numbered by how the room fits), takes
 * its own kind's values, never another kind's (`MemberKind`). `copied`: the kinds whose drawn members agree on a
 * value; `mixed`: those whose drawn members differ, whose new members take none (the Fabric
 * default), and the draw's notice says so (`newMemberNotes`). A kind with a wall that follows its storey wall (`follows`)
 * is neither: its new walls follow theirs.
 */
function memberKindFabric(drawn: Element[], stated: RoofParameters['memberFabric'], follows: (member: Element) => boolean): {
  fabric: GroupFabric;
  copied: Set<MemberKind>;
  mixed: Set<MemberKind>;
  others: Map<MemberKind, number>;
} {
  const fabric: GroupFabric = Object.fromEntries(
    Object.entries(stated ?? {}).filter(([kind]) => kind !== 'byFloor' && kind !== 'byWall').map(([kind, extra]) => [kind, { extra_json: extra }]));
  const copied = new Set<MemberKind>();
  const mixed = new Set<MemberKind>();
  const byGroup = new Map<MemberKind, Element[]>();
  for (const m of drawn) {
    const { role } = getHemieBundle(m)!;
    const group = memberKindOf(role, m.type);
    // A roof's glazing takes its share from the part (`slopeGlazing`), not from other glazing; a member whose
    // type the user gave (a slope made a window) holds that type's values, not its kind's.
    if (group && group !== 'glazing' && !typeIsTheUsers(role, m)) byGroup.set(group, [...(byGroup.get(group) ?? []), m]);
  }
  for (const [group, row] of byGroup) {
    if (row.some(follows)) continue;
    const sets = row.map((m) => Object.fromEntries(Object.entries(authoredFields(m)).filter(([key]) => !WALL_OWN.has(key))));
    if (!sets.every((f) => JSON.stringify(f) === JSON.stringify(sets[0]))) {
      mixed.add(group);
      continue;
    }
    const agreed = sets[0]!;
    if (Object.keys(agreed).length > 1 || Object.keys(agreed.extra_json as Record<string, unknown>).length) copied.add(group);
    fabric[group] = { ...fabric[group], ...agreed, extra_json: { ...(fabric[group]?.extra_json as Record<string, unknown> | undefined), ...(agreed.extra_json as Record<string, unknown>) } };
  }
  const others = new Map([...byGroup].map(([group, row]) => [group, row.length]));
  return { fabric, copied, mixed, others };
}

const isKnee = (m: Element) => parseRoofRole(getHemieBundle(m)?.role ?? '')?.kind === 'knee';
const heightOf = (m: Element) => (m as { height?: number }).height;

/** Whether the user typed this knee wall's height on the wall (the wall form writes the marker). */
export const kneeHeightTyped = (m: Element): boolean => isOverrideActive(m as unknown as Record<string, unknown>, SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR);

/** The knee walls whose height is not the part's Knee wall height, for the roof editor to list. */
export function kneeWallsApart(members: Element[], kneeWallHeight: number | undefined): Array<{ name: string; height: number; typed: boolean }> {
  return members.flatMap((m) => {
    const h = heightOf(m);
    return isKnee(m) && typeof h === 'number' && Math.abs(h - (kneeWallHeight ?? 0)) > 0.005 ? [{ name: m.name, height: h, typed: kneeHeightTyped(m) }] : [];
  });
}

/** The storey wall a knee wall's role names (`knee:<wall>`, `knee:<wall>:set-in`, either with `:<n>` for a second piece). */
const kneeWallOf = (role: string) => parseRoofRole(role)?.rest.split(':')[0];

/**
 * The typed knee wall that a redraw's knee wall `m` takes its height from: the one of its role, else
 * of its storey wall (a set-in or common change). A storey wall rename renames the role with it.
 */
function typedKneeFor(typed: Element[], m: HemieBundleMemberDraft): Element | undefined {
  const role = (k: Element) => getHemieBundle(k)!.role;
  return typed.find((k) => role(k) === m.role) ?? typed.find((k) => kneeWallOf(role(k)) === kneeWallOf(m.role));
}

/** The roof part's Knee wall height, for a knee wall of it: what "Use the knee wall height" gives it. None without one. */
export function roofKneeHeight(knee: Element, elements: Element[]): number | undefined {
  const tag = getHemieBundle(knee);
  const anchor = tag ? roofAnchor(getHemieBundleMembers(elements, tag.bundle_id)) : undefined;
  return anchor ? roofParameters(anchor)?.kneeWallHeight : undefined;
}

/**
 * "Use the knee wall height" on a knee wall the user typed a height on: the marker goes, and the roof
 * is drawn again, which gives the wall the part's Knee wall height. All or nothing, in one undo step:
 * tried first on a copy, so a roof that cannot be drawn writes nothing. The problem, or null.
 */
export function resetKneeToRoofHeight(store: GeometryStoreApi, knee: Element): string | null {
  const state = store.getState();
  const tag = getHemieBundle(knee);
  const anchor = tag ? roofAnchor(getHemieBundleMembers(Object.values(state.elementsById), tag.bundle_id)) : undefined;
  const p = anchor ? roofParameters(anchor) : null;
  if (!anchor || !p) return `${knee.name} is on no roof part now.`;
  const cleared = { [knee.id]: { [SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR.flag]: false } as Partial<Element> };
  const elementsById = { ...state.elementsById, [knee.id]: { ...state.elementsById[knee.id]!, ...cleared[knee.id] } as Element };
  const tried = drawWithFollowers(trial(state, elementsById), p, anchor, []);
  if ('problem' in tried) return tried.problem;
  let problem: string | null = null;
  changeWithUndo(store, `${knee.name} takes the Knee wall height.`, () => {
    store.getState().updateElementsBulk(cleared);
    const now = store.getState();
    const drawn = drawRoofPart(now, p, now.elementsById[anchor.id] ?? anchor);
    if ('problem' in drawn) problem = drawn.problem;
  });
  return problem;
}

/** How the redraw notice names the members of a roof of each kind: one, and more than one. */
const MEMBER_WORDS: Partial<Record<RoofMemberGroup, [string, string]>> = {
  void: ['void slope', 'void slopes'],
  over: ['ceiling slope', 'ceiling slopes'],
  loft: ['slope over the loft', 'slopes over the loft'],
  knee: ['knee wall', 'knee walls'],
  gable: ['gable', 'gables'],
  'loft wall': ['wall to the loft', 'walls to the loft'],
  cheek: ['wall', 'walls'],
};

/** Whether a member a draw writes takes fabric of its own: any value the user sets (`authoredFields`), but its type and its door or roof flags. */
function drawsFabric(m: HemieBundleMemberDraft): boolean {
  const set = Object.fromEntries(Object.entries(authoredFields(m.updates as unknown as Element)).filter(([key]) => !WALL_OWN.has(key)));
  return Object.keys(set).length > 1 || Object.keys(set.extra_json as Record<string, unknown>).length > 0;
}

/** The notice lines for the members a redraw adds to roof `name`: what each kind's new members take. */
function newMemberNotes(name: string, added: HemieBundleMemberDraft[], kinds: ReturnType<typeof memberKindFabric>, room: boolean, slopesChanged: boolean): string[] {
  // On a roof where the user set fabric, any group with no members before (the first slopes over the
  // loft, the first walls to the loft) takes the Fabric default, and the notice says so. A new member
  // that the draw gives fabric (a gable, the wall under it's: `buildRoofDraft`) takes no Fabric default:
  // the line reads what the member takes, never what its kind would.
  // The fabric the change of Use took off the slopes was the user's too (`slopesForUse`).
  const userSet = kinds.copied.size > 0 || kinds.mixed.size > 0 || slopesChanged;
  const drawn = new Set([...kinds.others.keys()].map(groupOfKind));
  const first = (kind: MemberKind) => userSet && !drawn.has(groupOfKind(kind)) && !kinds.fabric[kind];
  const count = new Map<MemberKind, number>();
  for (const m of added) {
    const kind = memberKindOf(m.role, m.type);
    if (!kind || kind === 'glazing') continue;
    if (kinds.copied.has(kind) || ((first(kind) || kinds.mixed.has(kind)) && !drawsFabric(m))) count.set(kind, (count.get(kind) ?? 0) + 1);
  }
  return [...count].map(([kind, n]) => {
    const [one, many] = MEMBER_WORDS[groupOfKind(kind)] ?? (room ? ['room slope', 'room slopes'] : ['slope', 'slopes']);
    const what = n > 1 ? many : one;
    const others = (kinds.others.get(kind) ?? 0) > 1 ? many : one;
    if (first(kind)) return `${name}: the new ${what} ${n > 1 ? 'use' : 'uses'} the Fabric default. Set ${n > 1 ? 'their' : 'its'} insulation.`;
    return kinds.mixed.has(kind)
      ? `${name}: the new ${what} ${n > 1 ? 'use' : 'uses'} the Fabric default, because the other ${others} differ. Set ${n > 1 ? 'their' : 'its'} insulation.`
      : `${name}: the new ${what} ${n > 1 ? 'take' : 'takes'} the fabric of the other ${others}.`;
  });
}

/** The fabric the hand-drawn planes share (what the user set on them), or null when they differ. */
export function agreedFabric(planes: Element[]): Record<string, unknown> | null {
  const sets = planes.flatMap((e) => (e.type === 'BuildingElementOpaque' ? [authoredFields(e)] : []));
  if (!sets.length) return null;
  const key = (f: Record<string, unknown>) => JSON.stringify(f);
  return sets.every((f) => key(f) === key(sets[0])) ? sets[0] : null;
}

/**
 * Fits and draws a roof part: a new one, or `anchor`'s again (what the user set on a slope stays,
 * by role; a slope the refit adds takes what the others agree on). `replace` are hand-drawn planes
 * and their roof windows the new roof takes the place of: their fabric carries over when they
 * agree, heated planes make the roof vaulted, and each window moves to the new slope under its
 * centre (one under none goes). Returns the anchor's id.
 */
export function drawRoofPart(
  state: HemieBundleStore,
  parameters: RoofParameters,
  anchor?: Element,
  replace: Element[] = [],
): { anchorId: string; refitted?: string[]; unplaced?: string[]; wallWindows?: WallWindowLeft[]; notes?: string[]; wing?: RoomWingPick } | { problem: string } {
  const twice = anchor && roofParameters(anchor)?.outline ? coveredTwice(Object.values(state.elementsById), anchor, parameters) : null;
  if (twice) return { problem: twice };
  // All or nothing, in one undo step: tried first, so a part roof that cannot follow writes nothing.
  const tried = parameters.part ? null : drawWithFollowers(trial(state), parameters, anchor, replace);
  // A fit's refusal that names its walls (`named`) says the one to set, as the roof editor says it (`roofPartFit`), but
  // never a wall whose type this draw changes: the assessor just set it. A wall written with the type it had is no change.
  const was = anchor && roofParameters(anchor);
  const outline = was ? roofOutline(Object.values(state.elementsById), parameters) : null;
  const changed = new Set(!was || !outline || 'problem' in outline ? []
    : ((before, after) => outline.edges.filter((_, i) => before[i] !== after[i]).map((e) => e.wall))(roofEdgeTypes(outline, was), roofEdgeTypes(outline, parameters)));
  const withFix = (refused: { problem: string; said?: string }) => {
    const view = refused.said ? roofPartFit(Object.values(state.elementsById), parameters, state, { changed, anchor }) : null;
    return view && 'problem' in view && view.problem.startsWith(refused.said!) ? { problem: view.problem } : { problem: refused.problem };
  };
  if (tried && 'problem' in tried) return withFix(tried);
  const done = state.allOrNothing(() => drawWithFollowers(state, parameters, anchor, replace));
  if ('problem' in done) return withFix(done);
  // A dormer left on no slope has its own line, with its fix (`dormerNotPlacedLine`); the others share one.
  const now = state.currentElements();
  const dormerOf = (name: string) => Object.values(now).find((e) => isDormerAnchorElement(e) && getDormerBundleMetadata(e)?.bundle_name === name);
  const others = (done.unplaced ?? []).filter((name) => !dormerOf(name));
  const lines = [
    ...(done.refitted?.length ? [`Vulcan fitted ${done.refitted.join(', ')} again to the house roof.`] : []),
    ...(others.length ? [`Vulcan could not place ${others.join(', ')} on the new roof. Place ${others.length === 1 ? 'it' : 'them'} again.`] : []),
    ...(done.unplaced ?? []).flatMap((name) => {
      const dormer = dormerOf(name);
      return dormer ? [dormerNotPlacedLine(now, dormer, state.globalOrientationOffset, state.floors)] : [];
    }),
    ...(done.notes ?? []),
  ];
  if (lines.length) showNotice(lines.join(' '));
  return done;
}

/**
 * What `drawRoofPart` would draw, as a preview (`choicePreview`): the same draw on a copy of the
 * model, so the store, its undo history and its saved state are untouched. Null when the draw is refused.
 */
export function roofPartPreview(state: HemieBundleStore, parameters: RoofParameters, anchor?: Element): ChoiceDraw | null {
  const copy = trial(state);
  if ('problem' in drawWithFollowers(copy, parameters, anchor, [])) return null;
  // The storey's own walls stay out of it: a room moves only their tops, by the floor zone.
  const shown = (elements: Record<string, Element>) => Object.fromEntries(Object.entries(elements).filter(([, e]) => getHemieBundle(e) || !isWall(e)));
  const preview = choicePreviewOf(shown(state.elementsById), shown(copy.elementsById), state.elementsById);
  // The plan shows the new roof as a roof plan does: its ridge, hips and valleys.
  const outline = roofOutline(Object.values(state.elementsById), parameters);
  // The draw above refused an outline Vulcan cannot cut, so it is a storey outline here.
  const fit = outline && !('problem' in outline) && !parameters.flat ? fitRoofPart(outline, parameters) : null;
  return { ...preview, lines: fit && 'faces' in fit ? roofPlanLines(fit) : [] };
}

/**
 * A roof's lines on a roof plan: where two of its faces meet (ridges, hips, valleys, a mansard's
 * break), and the main ridge where the roof falls away from it (a mono roof's top edge, on its high wall).
 */
export function roofPlanLines(fit: RoofFit): Array<[P, P]> {
  const key = (a: P, b: P) => [a, b].map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`).sort().join(' ');
  const seen = new Map<string, { a: P; b: P; n: number }>();
  for (const face of fit.faces) {
    face.ring.forEach((a, i) => {
      const b = face.ring[(i + 1) % face.ring.length];
      if (dist(a, b) < 0.01) return;
      const k = key(a, b);
      const at = seen.get(k) ?? { a, b, n: 0 };
      seen.set(k, { ...at, n: at.n + 1 });
    });
  }
  const shared = [...seen.values()].filter((e) => e.n > 1);
  // The main ridge where the roof falls away on both sides of it (or off the roof: a mono roof's top
  // edge), between the face corners on it; not where another wing's roof runs on over it.
  const { a, b } = fit.ridge;
  const len = dist(a, b);
  const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
  const at = (t: number, off = 0) => ({ x: a.x + t * (b.x - a.x) + off * n.x, y: a.y + t * (b.y - a.y) + off * n.y });
  const t = (q: P) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len ** 2;
  const ts = [...new Set([0, 1, ...fit.faces.flatMap((f) => f.ring.filter((q) => Math.abs(cross(a, b, q)) / len < 1e-3 && t(q) > 0 && t(q) < 1).map(t))])].sort((x, y) => x - y);
  const isRidge = (m: number) => {
    const h = roofHeightAt(fit.faces, at(m));
    return [0.01, -0.01].every((off) => roofHeightAt(fit.faces, at(m, off)) < h - 1e-4);
  };
  const ridge = len < 0.01 ? [] : ts.slice(1).flatMap((t1, k) => {
    const t0 = ts[k];
    if (t1 - t0 < 1e-6 || !isRidge((t0 + t1) / 2)) return [];
    const [p, q] = [at(t0), at(t1)];
    return (seen.get(key(p, q))?.n ?? 0) > 1 ? [] : [{ a: p, b: q }];
  });
  return [...shared, ...ridge].map((e) => [{ x: e.a.x, y: e.a.y }, { x: e.b.x, y: e.b.y }]);
}

/**
 * The roof a new one is drawn out of (`storeyPartRoofsOnOpen`): its members before it was fitted
 * again over its own part, its name then, and what stood on them and is on no roof now. The new
 * roof's member of the same role takes what the user set on the old one and the name they typed on
 * it; any other takes what the old members of its kind agree on. `wallOf`: the old roof's name for
 * the edge over a wall, where one old edge ran over two walls in line (`OutlineEdge.inLine`).
 */
interface DrawnOutOf { members: Element[]; stem: string; unplaced: Element[]; wallOf: Map<string, string> }

/** `drawRoofPart`'s draw: a house roof takes with it the bay roofs on its storey that matched it before this edit. */
function drawWithFollowers(
  state: HemieBundleStore,
  parameters: RoofParameters,
  anchor: Element | undefined,
  replace: Element[],
  outOf?: DrawnOutOf,
): { anchorId: string; refitted?: string[]; unplaced?: string[]; wallWindows?: WallWindowLeft[]; notes?: string[]; wing?: RoomWingPick } | { problem: string } {
  const view = written(state);
  // The host's rules load together: with no rule for a room, the floor zone cannot be read either, and this says why.
  if (!hasRoomsInRoofRule()) return { problem: floorZoneUnavailable() };
  if (parameters.part) return drawOneRoofPart(view, parameters, anchor, replace);
  // A part roof, or a lower part of the storey's, already out of date stays so until the user refits it.
  const before = Object.values(state.elementsById);
  const lowerPart = (p: RoofParameters) => {
    const cut = roofOutline(before, p);
    return !!cut && !('problem' in cut) && !!cut.lower;
  };
  const follow = before.flatMap((e) => {
    const p = roofParameters(e);
    return p && e.id !== anchor?.id && !p.drawn && p.level === parameters.level && (p.part || lowerPart(p)) && !roofOutlineChanged(e, before) ? [{ id: e.id, eaves: p.eaves ?? 0 }] : [];
  // The tallest first: a lower part's roof runs on into a taller one beside it.
  }).sort((a, b) => b.eaves - a.eaves);
  const drawn = drawOneRoofPart(view, parameters, anchor, replace, outOf);
  if ('problem' in drawn) return drawn;
  const refitted: string[] = [];
  const unplaced = [...(drawn.unplaced ?? [])];
  const wallWindows = [...(drawn.wallWindows ?? [])];
  const notes = [...(drawn.notes ?? [])];
  for (const { id } of follow) {
    const part = view.elementsById[id];
    if (!part || !roofOutlineChanged(part, Object.values(view.elementsById))) continue;
    const name = getHemieBundle(part)?.bundle_name ?? part.name;
    const refit = drawOneRoofPart(view, roofParameters(part)!, part);
    if ('problem' in refit) return { problem: `${name} cannot follow the house roof. ${refit.problem}` };
    refitted.push(name);
    unplaced.push(...(refit.unplaced ?? []));
    wallWindows.push(...(refit.wallWindows ?? []));
    notes.push(...(refit.notes ?? []));
  }
  // A room whose floors below cannot be split (`storeyAndAbove`): refused, on Apply and on open, never drawn wrong.
  const split = roomFloorSplitProblem(Object.values(view.elementsById));
  if (split) return { problem: split };
  return { ...drawn, refitted, ...(unplaced.length ? { unplaced } : {}), ...(wallWindows.length ? { wallWindows } : {}), ...(notes.length ? { notes } : {}) };
}

/** Roof part draws under way: their writes to a roof's planes are the fit's, not a hand edit (`markHandEditedRoofs`). */
let fitting = 0;

/**
 * The anchors of the roofs a draw redrew since the user's write under way began (`markHandEditedRoofs`
 * `whole`): a follower that draws a roof again inside that write with its parameters unchanged (the
 * loft cut again at the floors, `refitRoofsOnFloorCuts`) changes its planes, and they are the fit's.
 */
const redrawnInWrite = new Set<string>();

/** False while an open draws a roof as a draw before writer 15 did (`uncutDraw`): its loft whole over the floors, and a set-in room set in however near its full width (`roofRoom`). */
let cutAtFloors = true;

/** `draw` as a draw before writer 15 made it (`loftFloorCutOnOpen`): each slope over the loft whole over the floors under it, and a set-in room set in. */
function uncutDraw<T>(draw: () => T): T {
  cutAtFloors = false;
  try {
    return draw();
  } finally {
    cutAtFloors = true;
  }
}

/** Tests only: `draw` as a draw before writer 15 made it (`uncutDraw`), to build a model an earlier version saved. */
export const __drawBeforeWriter15ForTests = <T>(draw: () => T): T => uncutDraw(draw);

function drawOneRoofPart(
  state: HemieBundleStore,
  parameters: RoofParameters,
  anchor?: Element,
  replace: Element[] = [],
  outOf?: DrawnOutOf,
): { anchorId: string; unplaced?: string[]; wallWindows?: WallWindowLeft[]; notes?: string[]; wing?: RoomWingPick } | { problem: string } {
  fitting += 1;
  try {
    const drawn = placingRoof((place, settle) => fitOneRoofPart(state, { place, settle }, parameters, anchor, replace, outOf));
    if (!('problem' in drawn)) redrawnInWrite.add(drawn.anchorId);
    return drawn;
  } catch (error) {
    // A refusal worded for the user (the glazing share, `slopeGlazing`; a name in use); any other throw is a fault.
    if (!isPlainMessageError(error)) throw error;
    return { problem: shownErrorText(error, '') };
  } finally {
    fitting -= 1;
  }
}

/**
 * A fitted roof whose planes the user changes by hand (a corner moved, a plane moved, turned,
 * pitched or raised, a plane deleted; a room's knee or gable wall too, which a fit would draw over)
 * is kept as drawn from then on (`drawn`): no fit draws over the edit, and the roof editor offers
 * Refit. The mark rides in the user's undo step. Not a hand edit: a write that changed the roof's
 * parameters (a draw, the roof editor's), or drew it again in the user's write with its parameters
 * unchanged (`redrawnInWrite`: a floor edit cuts its loft again), or moved its outline with it (the whole house moved or
 * turned, its walls raised by a floor zone, its storey moved); its roof windows; a part's end walls.
 */
type MarkingState = HemieBundleStore & {
  writeIntent: () => string;
  asEditFollowUp: <T>(write: () => T) => T;
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
};
export function markHandEditedRoofs(
  store: { getState: () => MarkingState; subscribe: (listener: (state: MarkingState, previous: MarkingState) => void) => () => void },
  rawSetState: (partial: Partial<MarkingState>) => void,
): void {
  const shape = (e: Element | undefined) => (e ? JSON.stringify([e.coordinates, ...['pitch', 'orientation360', 'base_height'].map((k) => (e as unknown as Record<string, unknown>)[k])]) : '');
  const near = (a: P, b: P) => Math.abs(a.x - b.x) <= 0.002 && Math.abs(a.y - b.y) <= 0.002;
  // The roof moved with its outline: one move (a shift and a turn) takes every changed plane and
  // the outline where they are now, or the planes kept their plan and the walls' tops moved (a
  // floor zone, a storey moved). A plane moved with only some of its walls is a hand edit.
  // The point the roof was placed at, where that move took it; null for a hand edit.
  const movedWithOutline = (changed: Array<[Element, Element]>, before: Element[], after: Element[], p: RoofParameters): P | null => {
    const [[from, to]] = changed;
    if (from.coordinates.length !== to.coordinates.length) return null;
    // The turn from the plane's longest edge, where a corner's 2 mm moves its bearing least.
    const n = from.coordinates.length;
    const k = from.coordinates.reduce((best, q, i) => (dist(q, from.coordinates[(i + 1) % n]!) > dist(from.coordinates[best]!, from.coordinates[(best + 1) % n]!) ? i : best), 0);
    const [a0, b0, a1, b1] = [from.coordinates[k]!, from.coordinates[(k + 1) % n]!, to.coordinates[k]!, to.coordinates[(k + 1) % n]!];
    const turn = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
    const move = (q: P): P => ({
      x: a1.x + (q.x - a0.x) * Math.cos(turn) - (q.y - a0.y) * Math.sin(turn),
      y: a1.y + (q.x - a0.x) * Math.sin(turn) + (q.y - a0.y) * Math.cos(turn),
    });
    if (!changed.every(([x, y]) => x.coordinates.length === y.coordinates.length && x.coordinates.every((q, i) => near(move(q), y.coordinates[i]!)))) return null;
    const was = roofOutline(before, p);
    const now = roofOutline(after, { ...p, at: move(p.at) });
    // An outline Vulcan cannot cut does not move the roof: the roof editor names the problem (`roofPartFit`).
    if (!was || !now || 'problem' in was || 'problem' in now || was.edges.length !== now.edges.length || !was.edges.every((e) => now.edges.some((f) => near(move(e.a), f.a)))) return null;
    const still = changed.every(([x, y]) => x.coordinates.every((q, i) => near(q, y.coordinates[i]!)));
    return !still || Math.abs(was.eaves - now.eaves) > 0.005 ? move(p.at) : null;
  };
  let syncing = false;
  // An update of several elements (a multi-select move or turn) is read whole: its walls and roof
  // change one by one, and only the end says whether the roof moved with its outline.
  let depth = 0;
  let start: Record<string, Element> | null = null;
  // `redrawn`: the roofs a draw redrew inside the write (`redrawnInWrite`).
  const check = (previousById: Record<string, Element>, redrawn: ReadonlySet<string> = new Set()) => {
    const state = store.getState();
    if (syncing || fitting > 0 || state.writeIntent() !== 'user' || state.elementsById === previousById) return;
    const before = Object.values(previousById);
    let after: Element[] | undefined;
    const marks: Record<string, Partial<Element>> = {};
    for (const anchor of Object.values(state.elementsById)) {
      const tag = getHemieBundle(anchor);
      const p = tag?.kind === 'roof' ? roofParameters(anchor) : undefined;
      const was = previousById[anchor.id];
      if (!tag || !p?.outline || p.drawn || !was || redrawn.has(anchor.id) || JSON.stringify(getHemieBundle(was)) !== JSON.stringify(tag)) continue;
      const changed = getHemieBundleMembers(before, tag.bundle_id)
        .filter((m) => isRoofPlane(m) && (m.coordinates?.length ?? 0) >= 3 && shape(m) !== shape(state.elementsById[m.id]));
      if (!changed.length) continue;
      after ??= Object.values(state.elementsById);
      const pairs = changed.map((m) => [m, state.elementsById[m.id]] as [Element, Element | undefined]);
      // A plane deleted is a hand edit. A roof moved with its walls takes the point it was placed at with it.
      const moved = pairs.every((pair): pair is [Element, Element] => !!pair[1]) ? movedWithOutline(pairs, before, after, p) : null;
      if (moved) {
        if (Math.hypot(moved.x - p.at.x, moved.y - p.at.y) > 1e-6) marks[anchor.id] = { extra_json: roofOnPlanAt(anchor, after, { x: Math.round(moved.x * 1e6) / 1e6, y: Math.round(moved.y * 1e6) / 1e6 }).extra_json };
        continue;
      }
      marks[anchor.id] = { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, drawn: true } } } };
    }
    if (!Object.keys(marks).length) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => state.updateElementsBulk(marks));
    } finally {
      syncing = false;
    }
  };
  const whole = <T>(write: () => T): T => {
    if (depth === 0) {
      start = store.getState().elementsById;
      redrawnInWrite.clear();
    }
    depth += 1;
    try {
      return write();
    } finally {
      depth -= 1;
      if (depth === 0 && start) {
        const from = start;
        start = null;
        check(from, new Set(redrawnInWrite));
        redrawnInWrite.clear();
      }
    }
  };
  const { updateElement, updateElementsBulk } = store.getState();
  rawSetState({
    updateElement: (id, updates, skipAutoSave) => whole(() => updateElement(id, updates, skipAutoSave)),
    updateElementsBulk: (perIdUpdates) => whole(() => updateElementsBulk(perIdUpdates)),
  });
  // Any other write (a plane deleted) is read on its own.
  store.subscribe((state, previous) => {
    if (depth === 0) check(previous.elementsById);
  });
}

/** A drawn roof's name, on its anchor's tag (`buildRoofDraft`). */
const roofStem = (draft: { members: HemieBundleMemberDraft[] }): string =>
  (draft.members[0]!.updates.extra_json as { hemie_bundle: { bundle_name: string } }).hemie_bundle.bundle_name;

/**
 * The floors under a house roof whose unheated slopes are cut where they meet (`floorsUnderOutline`):
 * none for a flat roof, or a bay's or conservatory's (its part has one floor).
 */
function roofFloors(elements: Element[], outline: StoreyOutline, p: RoofParameters): FloorUnderOutline[] | { problem: string } {
  if (p.part || p.flat || !cutAtFloors) return [];
  const floors = floorsUnderOutline(p.level, outline.edges.map((e) => [e.a.x, e.a.y] as [number, number]), elements);
  return 'failed' in floors ? { problem: loftFloorCutProblem(floors.failed) } : floors;
}

/**
 * The slopes a draw cuts where the floors meet, or joins where they no longer do: each new slope
 * over the loft whose role the old roof does not hold takes the values of the old slopes over its
 * floor where they agree, else of the old slope it lies over (`authoredFields`), and returns the
 * roles of those. A new slope over old slopes that differ
 * in a value is refused with the values and the fix: Vulcan never picks one of them.
 */
function acrossFloorCut(members: Element[], draft: { members: HemieBundleMemberDraft[] }, roofName: string, floors: FloorUnderOutline[]): { roles: string[] } | { problem: string } {
  const floorAt = (q: P) => floors.find((f) => f.plan.some((polygon) => isPointInPolygon2D(q, polygon[0]!.map(([x, y]) => ({ x, y })))))?.name;
  const under = new Set(floors.map((f) => f.name));
  const held = new Set(members.map((m) => getHemieBundle(m)!.role));
  const cutRole = (role: string) => roofRoleFloor(role) !== undefined;
  const kindOf = (role: string) => parseRoofRole(role)?.kind;
  const values = (e: Element) => {
    const { extra_json: extra, ...set } = authoredFields(e) as { extra_json: Record<string, unknown> };
    return { set: Object.fromEntries(Object.entries(set).filter(([key]) => !WALL_OWN.has(key))), extra };
  };
  const roles: string[] = [];
  for (const m of draft.members) {
    const kind = kindOf(m.role);
    if (kind !== 'loft' && kind !== 'slope') continue;
    const ring = m.updates.coordinates as P[];
    const at = pointInsidePolygon(ring);
    const like = (e: Element) => kindOf(getHemieBundle(e)!.role) === kind && e.type === m.type && (e.coordinates?.length ?? 0) >= 3;
    // A slope whose role the old roof holds keeps that slope's values (`planBundleUpdate`): it only checks what it joins.
    const holder = held.has(m.role) ? members.find((e) => getHemieBundle(e)!.role === m.role) : undefined;
    // The old slope under the new one's middle, and every old slope cut where the floors met whose
    // middle is under the new one: what a join puts together.
    const old = holder ?? members.find((e) => like(e) && isPointInPolygon2D(at, e.coordinates));
    if (!old) continue;
    const joined = members.filter((e) => like(e) && cutRole(getHemieBundle(e)!.role) && isPointInPolygon2D(pointInsidePolygon(e.coordinates as P[]), ring));
    if (!cutRole(m.role) && !cutRole(getHemieBundle(old)!.role) && !joined.some((e) => e !== old)) continue;
    // A floor's loft is one roof in HEM:EPC: a new slope over a floor takes the values of the old
    // slopes over that floor where they agree (a floor's edge moved under a hip), else the old slope's.
    const floor = roofRoleFloor(m.role) ?? floorAt(at);
    const peers = floor === undefined ? [] : members.filter((e) => like(e) && roofRoleFloor(getHemieBundle(e)!.role) === floor);
    const agreed = peers.length > 0 && peers.every((e) => JSON.stringify(values(e)) === JSON.stringify(values(peers[0]!)));
    const taken = values(holder ?? (agreed ? peers[0]! : old));
    // A slope over a floor still under the roof, not this one's, is not joined: its floor's edge moved.
    const moved = (e: Element) => { const g = roofRoleFloor(getHemieBundle(e)!.role); return g !== undefined && g !== floor && under.has(g); };
    const other = joined.find((e) => !moved(e) && JSON.stringify(values(e)) !== JSON.stringify(taken));
    if (other) {
      const [a, b] = [{ ...taken.set, ...taken.extra }, { ...values(other).set, ...values(other).extra }];
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key])).sort();
      const said = (v: Record<string, unknown>) => keys.map((key) => (v[key] === undefined ? `no ${fieldLabel(key).toLowerCase()}` : `${fieldLabel(key).toLowerCase()} ${hemieValueLabel(key, v[key])}`)).join(', ');
      return { problem: `${roofName} would make '${old.name}' and '${other.name}' one slope, but '${old.name}' has ${said(a)} and '${other.name}' has ${said(b)}. Give them the same values. Refit ${roofName}.` };
    }
    if (holder) continue;
    m.updates = {
      ...m.updates,
      ...taken.set,
      extra_json: { ...(m.updates.extra_json as Record<string, unknown>), ...taken.extra },
    };
    roles.push(m.role);
  }
  return { roles };
}

/** Gives a wall the draw adds over a storey wall the construction that `old` has of its own. */
function takeConstruction(m: HemieBundleMemberDraft, old: Element): void {
  m.updates = asRoofWall(m.updates, { storeyWall: m.storeyWall!, own: old });
}

/** The wall of the roof with a construction of its own that the new wall `m` is a stretch of: the storey wall under it was split. */
function cutFrom(m: HemieBundleMemberDraft, members: Element[]): Element | undefined {
  const [a, b] = m.updates.coordinates;
  const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
  return members.find((e) => ownsConstruction(e) && e.type === m.type && e.coordinates?.length === 2
    && distToSegment(mid, e.coordinates[0]!, e.coordinates[1]!) <= ROUNDING_M);
}

/** Gives each member of a new roof what the old one's member of the same role holds (`DrawnOutOf`), and returns the roles of those. */
function takeFrom({ members, stem, wallOf }: DrawnOutOf, draft: { members: HemieBundleMemberDraft[] }): Set<string> {
  const taken = new Set<string>();
  const now = roofStem(draft);
  // An old slope cut where the floors meet is also found by the role of the slope it was cut from.
  const byRole = new Map([
    ...members.map((m) => [roofRoleWithoutFloor(getHemieBundle(m)!.role), m] as const),
    ...members.map((m) => [getHemieBundle(m)!.role, m] as const),
  ]);
  for (const m of draft.members) {
    // A loft roof's slope over the house loft is the same plane as the slope it runs on from.
    // A slope over the loft cut where the floors meet is part of the old roof's slope (`piecesAtFloors`).
    const { kind, rest } = parseRoofRole(roofRoleWithoutFloor(m.role))!;
    const wall = wallOf.get(rest) ?? rest;
    const old = byRole.get(formatRoofRole(kind, wall))
      ?? (kind === 'loft' && m.updates.is_unheated_pitched_roof ? byRole.get(formatRoofRole('slope', wall)) : undefined);
    if (!old || old.type !== m.type) continue;
    taken.add(m.role);
    if (m.storeyWall) {
      if (ownsConstruction(old)) takeConstruction(m, old);
      if (getHemieBundle(old)!.role === m.role && old.name !== m.name.replace(now, stem)) m.name = old.name;
      continue;
    }
    const { extra_json: extra, ...set } = authoredFields(old) as { extra_json: Record<string, unknown> };
    m.updates = {
      ...m.updates,
      ...Object.fromEntries(Object.entries(set).filter(([key]) => !WALL_OWN.has(key))),
      extra_json: { ...(m.updates.extra_json as Record<string, unknown>), ...extra },
    };
    // The name Vulcan gave it holds the old roof's name; any other the user typed.
    if (getHemieBundle(old)!.role === m.role && old.name !== m.name.replace(now, stem)) m.name = old.name;
  }
  return taken;
}

/**
 * The outline a roof with a room in it now or before (`parameters`, `gone`) is drawn on once `draft` replaces `gone`:
 * the room puts the floor zone on the walls under it, stepped where it is over part of one, and a room taken away
 * takes it off (`applyWallStackCascade`, tried on a copy as `trial` does). The draw then puts its planes there and the
 * stack leaves them (`placingRoof`).
 * Null when the copy refuses the draw: the draw itself says why.
 */
function outlineOnWallsAsDrawn(state: HemieBundleStore, all: Element[], gone: Element[], draft: HemieBundleDraft, parameters: RoofParameters): StoreyOutline | null {
  const room = (p: RoofParameters | null | undefined) => p?.use === 'room';
  if (!room(parameters) && !gone.some((e) => room(roofParameters(e)))) return null;
  const ids = new Set(gone.map((e) => e.id));
  const zoneId = all.find((e) => isWall(e))?.zoneId;
  const drawn = draft.members.map((m, i) => ({ ...m.updates, id: `eaves-fit-${i}`, name: m.name, type: m.type, zoneId, parent_element: m.parent_element }) as unknown as Element);
  const after = Object.fromEntries([...all.filter((e) => !ids.has(e.id)), ...drawn].map((e) => [e.id, e]));
  if (!applyWallStackCascade(state.floors, Object.fromEntries(all.map((e) => [e.id, e])), after, state.floorsForZones(), state.floors, true)) return null;
  const cut = roofOutline(Object.values(after), parameters);
  return cut && !('problem' in cut) ? cut : null;
}

function fitOneRoofPart(
  state: HemieBundleStore,
  { place, settle }: { place: (bundleId: string) => void; settle: (write: () => void) => boolean },
  parameters: RoofParameters,
  anchor?: Element,
  replace: Element[] = [],
  outOf?: DrawnOutOf,
): { anchorId: string; unplaced?: string[]; wallWindows?: WallWindowLeft[]; notes?: string[]; wing?: RoomWingPick } | { problem: string } {
  const all = Object.values(state.elementsById);
  // The planes it replaces are not cut out of the outline: the flat roof the Roof tool's click is in.
  const cut = roofOutline(all.filter((e) => !replace.includes(e)), parameters);
  if (!cut) return { problem: parameters.part ? 'The part under this roof is gone: delete the roof.' : 'Click inside a storey outline: the roof is fitted to its walls.' };
  if ('problem' in cut) return cut;
  let outline: StoreyOutline = cut;
  const floors = roofFloors(all.filter((e) => !replace.includes(e)), outline, parameters);
  if ('problem' in floors) return floors;
  const planes = replace.filter((e) => e.type === 'BuildingElementOpaque');
  const windows = replace.filter((e) => e.type === 'BuildingElementTransparent');
  const sloped = planes.filter((e) => ((e as { pitch?: number }).pitch ?? 0) > 0);
  const heated = sloped.length > 0 && sloped.every((e) => (e as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false);
  // A fit replaces planes saved as drawn; the members take the values an outside tool states.
  const fitted = { ...parameters };
  delete fitted.drawn;
  delete fitted.memberFabric;
  const sizeFor = (under: StoreyOutline) => roofPartRoomFit(under, heated && fitted.use === undefined ? { ...fitted, use: 'vaulted' } : fitted, state.globalOrientationOffset);
  const sized = sizeFor(outline);
  if ('problem' in sized) return sized;
  let { p, fit, wing } = sized;
  const tag = anchor ? getHemieBundle(anchor) : null;
  let members = tag ? getHemieBundleMembers(all, tag.bundle_id) : [];
  // The slopes' fabric (a room's walls have their own; a bay roof's piece over the loft is loft).
  // By role: a member saved with no plane (`roofPartsFromParametersOnOpen`) has no pitch to read.
  // A drawn roof gives each kind of member its own kind's (`memberKindFabric`); a roof saved as its
  // parameters only (no plane yet) gives every slope what its anchor and rows state, as the
  // hand-drawn planes it replaces give theirs.
  const drawnBefore = members.some((m) => (m.coordinates?.length ?? 0) >= 3);
  // A change of Use gives the slopes the insulation fields the new one takes, before anything reads their fabric.
  const slopes = tag ? members.filter((m) => (m.coordinates?.length ?? 0) >= 3 && parseRoofRole(getHemieBundle(m)!.role)?.kind === 'slope') : planes;
  const used = slopesForUse(slopes, tag ? overLoftMembers(members) : [], p, all, { hemieSettings: state.complianceSettings.hemieSettings, existing: state.existingBuilding() });
  members = members.map((m) => used.changed[m.id] ?? m);
  const fabric = planes.length ? agreedFabric(planes.map((e) => used.changed[e.id] ?? e))
    : drawnBefore ? null : agreedFabric(members.filter((m) => ['slope', 'over', 'void'].includes(parseRoofRole(getHemieBundle(m)!.role)?.kind ?? '')));
  const storeyWallUnder = storeyWallFinder(all);
  const kinds = memberKindFabric(outOf ? outOf.members : drawnBefore ? members : [], parameters.memberFabric, (m) => !ownsConstruction(m) && !!storeyWallUnder(m));
  // A part's roof is named after it; a conservatory's is glazed over the share it states.
  const partAnchor = p.part ? all.find((e) => getHemieBundle(e)?.bundle_id === p.part && getHemieBundle(e)?.parameters) : undefined;
  const partTag = getHemieBundle(partAnchor);
  const partName = partTag ? partTag.bundle_name ?? partAnchor!.name : undefined;
  const partP = partTag && partTag.kind !== 'roof' ? hemieBundleParameters(partAnchor!, all) : null;
  // The part is drawn again under the roof: one it cannot be drawn from stops the roof first.
  const host = partAnchor ? hemieBundleHost(partAnchor, all) : null;
  const partProblem = partP && host
    ? partTag!.kind === 'bay' ? bayParametersProblem(host, partP as BayParameters) : conservatoryParametersProblem(host, partP as ConservatoryParameters)
    : null;
  if (partProblem) return { problem: partProblem };
  // A bay a bay above covers has no roof.
  if (!anchor && partP && host && partTag!.kind === 'bay' && bayCoveredAbove(host, partP as BayParameters, all)) {
    return { problem: `${partName} has a bay above it, which covers it: it has no roof of its own.` };
  }
  // What an outside tool states for the walls over a storey wall is that wall's from the first draw on (`OVER_WALL_CONSTRUCTION_KEY`).
  const overWalls: Record<string, Record<string, unknown>> = {
    ...Object.fromEntries(all.flatMap((e) => (e.extra_json?.[OVER_WALL_CONSTRUCTION_KEY] && !getHemieBundle(e) ? [[e.name, e.extra_json[OVER_WALL_CONSTRUCTION_KEY] as Record<string, unknown>]] : []))),
    ...parameters.memberFabric?.byWall,
  };
  const build = () => buildRoofDraft({
    outline,
    fit,
    parameters: p,
    existingNames: all.flatMap((e) => (replace.includes(e) ? [] : [e.name])),
    existingBundleIds: all.flatMap((e) => getHemieBundle(e)?.bundle_id ?? []),
    globalOrientationOffset: state.globalOrientationOffset,
    ...(fabric ? { fabric } : {}),
    wallFabric: storeyWallFabric(all, outline),
    kindFabric: kinds.fabric,
    copiedKinds: kinds.copied,
    floors,
    ...(parameters.memberFabric?.byFloor ? { floorFabric: parameters.memberFabric.byFloor } : {}),
    overWallFabric: overWalls,
    ...(partName ? { partName, bundleName: `${partName} roof` } : {}),
    ...(partTag?.kind === 'conservatory' && typeof (partP as ConservatoryParameters).roofGlazingFraction === 'number' ? { glazing: (partP as ConservatoryParameters).roofGlazingFraction } : {}),
    ...(tag ? { bundleId: tag.bundle_id, bundleName: tag.bundle_name, names: Object.fromEntries(members.map((m) => [getHemieBundle(m)!.role, m.name])) } : {}),
  });
  let draft = build();
  // A room in the roof puts the floor zone on the walls under it, and takes it off when it goes: the eaves sit on the
  // walls as the floor zone shapes them once the roof is drawn (`outlineOnWallsAsDrawn`), so the roof is drawn once.
  const shaped = outlineOnWallsAsDrawn(state, all, [...replace, ...members], draft, parameters);
  if (shaped && Math.abs(shaped.eaves - outline.eaves) > 0.005) {
    const resized = sizeFor(shaped);
    if ('problem' in resized) return resized;
    outline = shaped;
    ({ p, fit, wing } = resized);
    draft = build();
  }
  // An anchor saved as its parameters only (an outside tool's file) is the first slope drawn, as
  // the editor saves it, whatever slope the file named: it keeps its name and its parameters.
  const first = draft.members[0].role;
  if (anchor && !members.some((m) => (m.coordinates?.length ?? 0) >= 3 || getHemieBundle(m)!.role === first)) {
    members = members.map((m) => (m.id === anchor.id ? { ...m, extra_json: { ...m.extra_json, hemie_bundle: { ...getHemieBundle(m)!, role: first } } } as Element : m));
    draft = build();
  }
  members = withRolesInPlace(members, draft);
  draft = build();
  const taken = outOf ? takeFrom(outOf, draft) : new Set<string>();
  const across = acrossFloorCut(members, draft, tag?.bundle_name ?? anchor?.name ?? 'the roof', floors);
  if ('problem' in across) return across;
  for (const role of across.roles) taken.add(role);
  // A knee wall height the user typed on the wall stays through a redraw (`typedKneeFor`). An edit of
  // the part's Knee wall height gives every knee wall the new height, and the notice names the walls it changed.
  const typedKnees = members.filter((m) => isKnee(m) && kneeHeightTyped(m));
  const kneeHeightEdited = !!anchor && parameters.kneeWallHeight !== roofParameters(anchor)?.kneeWallHeight;
  const kneesReset = new Set<string>();
  const kneesCarried = new Set<Element>();
  for (const m of draft.members) {
    if (parseRoofRole(m.role)?.kind !== 'knee') continue;
    const typed = typedKneeFor(typedKnees, m);
    if (!typed) continue;
    kneesCarried.add(typed);
    if (kneeHeightEdited) {
      kneesReset.add(typed.name);
      m.updates = { ...m.updates, [SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR.flag]: false };
      continue;
    }
    const height = heightOf(typed)!;
    m.updates = { ...m.updates, height, area: roundToTwoDecimals((m.updates.width as number) * height), [SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR.flag]: true };
  }
  // A typed knee wall with no knee wall drawn in its place now: the notice names it, never dropped unsaid.
  const kneesGone = typedKnees.filter((k) => !kneesCarried.has(k)).map((k) => k.name);
  // The windows the user put on its members (not the roof's own glazing): a member's removal would
  // leave them on no roof, so each moves with the others below: a slope's to a slope, a wall's in its wall.
  const [from, on] = outOf ? [outOf.members, outOf.unplaced] : [members, all];
  const memberNames = new Set(from.map((m) => m.name));
  const memberIds = new Set(from.map((m) => m.id));
  const hosted = on.filter((e) => e.type === 'BuildingElementTransparent' && !getHemieBundle(e) && !!e.parent_element && memberNames.has(e.parent_element));
  // And the dormers on them, and what else is on a plane by its name (a fan, a terminal, a thermal bridge).
  const dormers = on.filter((e) => getDormerBundleMetadata(e) && memberNames.has(getDormerBundleMetadata(e)!.host_element_name));
  const onPlane = on.flatMap((e): Array<{ e: Element; key: 'parent_element' | 'host_element'; name: string }> => {
    if (getHemieBundle(e) || e.extra_json?.dormer_bundle || e.type === 'BuildingElementTransparent' || e.type === 'OnSiteGeneration') return [];
    return (['parent_element', 'host_element'] as const).flatMap((key) => {
      const name = (e as { parent_element?: string | null; host_element?: string | null })[key];
      return name && memberNames.has(name) ? [{ e, key, name }] : [];
    });
  });
  // And the PV on its planes (`_pvHostRoofId`).
  const panels = on.filter((e) => e.type === 'OnSiteGeneration' && memberIds.has((e as { _pvHostRoofId?: string })._pvHostRoofId ?? ''));
  place(draft.bundleId);
  // A refit keeps the anchor where it is: the parameters move to the first slope.
  const plan = planBundleUpdate(members, draft);
  // The walls whose own construction a new wall in their place takes: a piece of a split wall, or a gable made a hip and back.
  const passedOn = new Set<string>();
  for (const m of plan.add) {
    const whole = m.storeyWall ? cutFrom(m, members) : undefined;
    if (!whole) continue;
    takeConstruction(m, whole);
    passedOn.add(whole.id);
    taken.add(m.role);
  }
  const notes = drawnBefore || outOf ? newMemberNotes(tag?.bundle_name ?? anchor?.name ?? roofStem(draft), plan.add.filter((m) => !taken.has(m.role)), kinds, p.use === 'room', Object.keys(used.changed).length > 0) : [];
  notes.unshift(...used.notes(tag?.bundle_name ?? anchor?.name ?? roofStem(draft)));
  if (kneesReset.size) notes.push(`${tag?.bundle_name ?? anchor?.name ?? draft.bundleId}: ${[...kneesReset].join(', ')} ${kneesReset.size > 1 ? 'take' : 'takes'} the new Knee wall height.`);
  notes.push(...ownWallsGone(members.filter((m) => plan.remove.includes(m.id) && !passedOn.has(m.id)), plan.add, tag?.bundle_name ?? anchor?.name ?? roofStem(draft)));
  if (kneesGone.length) notes.push(`${tag?.bundle_name ?? anchor?.name ?? draft.bundleId}: the roof has no knee wall now where ${kneesGone.join(', ')} ${kneesGone.length > 1 ? 'were' : 'was'}. Vulcan did not keep the height that you set on ${kneesGone.length > 1 ? 'them' : 'it'}. Set the height on the new wall.`);
  // A removal or add the store refused (the floor zone it needs cannot be read) draws no roof.
  const removed = (ids: string[]) => ids.every((id) => state.removeElement(id) !== false);
  // A bridge that joins what goes goes too, and the notice names it. One hosted on a member that goes is placed again below.
  const again = new Set(onPlane.filter(({ name }) => members.some((m) => m.name === name && plan.remove.includes(m.id))).map(({ e }) => e));
  const joining = goneWithMembers(Object.fromEntries(all.filter((e) => !again.has(e)).map((e) => [e.id, e])),
    { add: plan.add, remove: [...planes.map((e) => e.id), ...plan.remove] });
  notes.push(...bridgesGoneLines(tag?.bundle_name ?? anchor?.name ?? roofStem(draft), joining.map((id) => state.elementsById[id]!.name)));
  if (!removed([...joining, ...planes.map((e) => e.id)])) return { problem: floorZoneUnavailable() };
  state.updateElementsBulk(plan.update as Record<string, Partial<Element>>);
  // Members going first: one coming may take its name (a knee wall set in, then common).
  if (!removed(plan.remove)) return { problem: floorZoneUnavailable() };
  const added = plan.add.length
    ? state.addElements(plan.add.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: all.find((e) => isWall(e))?.zoneId, parent_element: m.parent_element }) as ElementDraft))
    : [];
  if (plan.add.length && !added.length) return { problem: floorZoneUnavailable() };
  // The roof is drawn: its walls and storeys move now, once, with a write of the anchor's own parameters.
  // The anchor is the first slope drawn: an existing member kept by role, or one just added.
  const firstRole = draft.members[0]!.role;
  const anchorId = plan.ids[firstRole] ?? added[plan.add.findIndex((m) => m.role === firstRole)]!;
  if (!settle(() => state.updateElementsBulk({ [anchorId]: { extra_json: { ...state.currentElements()[anchorId]!.extra_json } } as Partial<Element> }))) return { problem: floorZoneUnavailable() };
  const statedOver = Object.entries(parameters.memberFabric?.byWall ?? {});
  // Once the walls stand as the roof shapes them.
  if (statedOver.length) state.updateElementsBulk(Object.fromEntries(statedOver.flatMap(([wall, over]) => all.filter((e) => isWall(e) && e.name === wall)
    .map((e) => [e.id, { extra_json: { ...state.currentElements()[e.id]!.extra_json, [OVER_WALL_CONSTRUCTION_KEY]: over } }]))));
  // Each roof window moves to the slope under its centre (one across two slopes goes to the one under
  // its centre), and lies in that slope's plane: its
  // pitch and orientation, and its foot at the slope's height there.
  // The members by the names their elements have now (`keptName`): every link written below names one of these.
  const placed = draft.members.map((m) => ({ ...m, name: keptName(plan, m.name) }));
  const planeAt = (q: P) => outsidePlanes(placed.filter((m) => m.type === 'BuildingElementOpaque' && isPointInPolygon2D(q, m.updates.coordinates)), ({ role }) => ({ role }))[0];
  const slopeUnder = (w: Element, by: P = { x: 0, y: 0 }) => {
    const c = w.coordinates.reduce((s, q) => ({ x: s.x + q.x / w.coordinates.length, y: s.y + q.y / w.coordinates.length }), by);
    return planeAt(c);
  };
  const rehost: Record<string, Partial<Element>> = {};
  // One on the roof with no new plane under it, or that the slope under it has no room for, keeps its
  // place, and the notice asks to place it again.
  const unplaced: string[] = [];
  const wallWindows: WallWindowLeft[] = [];
  const noRoom = (w: Element) => {
    rehost[w.id] = { parent_element: null };
    unplaced.push(w.name);
    wallWindows.push({ name: w.name, left: 'full' });
  };
  // One with no new slope under it (on a drawn overhang the roof does not cover) keeps its place on no roof, named as below.
  const offRoof = (w: Element) => {
    rehost[w.id] = { parent_element: null };
    unplaced.push(w.name);
  };
  const planeOf = (e: Element | undefined) => (e && e.coordinates.length >= 3 ? e as unknown as SlopeUpdates : undefined);
  for (const w of windows) {
    const slope = slopeUnder(w);
    const on = slope && onSlope(w, slope.updates as unknown as SlopeUpdates, planeOf(replace.find((e) => e.name === w.parent_element)));
    if (slope && on) rehost[w.id] = { parent_element: slope.name, ...on };
    else if (slope) noRoom(w);
    else offRoof(w);
  }
  for (const w of hosted) {
    // A window in a wall member stays in that wall while it fits there (`wallMemberAfter`), never on a slope.
    const host = from.find((m) => m.name === w.parent_element)!;
    if (host.coordinates?.length === 2) {
      const after = wallMemberAfter(w, host, draft, plan, outOf);
      rehost[w.id] = { parent_element: 'name' in after ? after.name : null, ...('moved' in after && after.moved ? { coordinates: after.moved.coordinates } : {}) };
      if ('moved' in after && after.moved && after.moved.by > 0) notes.push(`${tag?.bundle_name ?? anchor?.name ?? roofStem(draft)}: Vulcan moved '${w.name}' ${after.moved.by} m to stay in '${after.name}'.`);
      if ('left' in after) {
        unplaced.push(w.name);
        wallWindows.push({ name: w.name, left: after.left });
      }
      continue;
    }
    const slope = slopeUnder(w);
    const on = slope && onSlope(state.elementsById[w.id] ?? w, slope.updates as unknown as SlopeUpdates, planeOf(host), (w as { pitch?: unknown }).pitch);
    if (slope && on) rehost[w.id] = { parent_element: slope.name, ...on };
    else if (slope) noRoom(w);
    else offRoof(w);
  }
  // What is on a plane by name stays on it while the roof has it (written again: a plane drawn new
  // under its old name took the link with it); else it goes to the slope under it, or at whose edge
  // it lies. A thermal bridge line goes only to a slope that it runs along the edge of.
  const near = [[0, 0], [0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]].map(([x, y]) => ({ x: x!, y: y! }));
  const alongEdge = (e: Element) => placed.find(({ updates: { coordinates: ring } }) => ring.some((a, i) => e.coordinates.every((q) => toSegment(q, a, ring[(i + 1) % ring.length]!) <= 0.05)));
  for (const { e, key, name } of onPlane) {
    const on = placed.some((m) => m.name === name) ? name
      : e.type === 'ThermalBridgeLinear' ? alongEdge(e)?.name ?? null
      : e.coordinates?.length ? near.map((by) => slopeUnder(e, by)?.name).find(Boolean) ?? null : null;
    rehost[e.id] = { ...rehost[e.id], [key]: on } as Partial<Element>;
    if (on === null) unplaced.push(e.name);
  }
  // A dormer's heights and depth come from its slope: drawn again at its own place on the slope under
  // its front wall, where that slope is not the one it stood on.
  for (const anchorWall of dormers) {
    const { windowCenterPlanPoint: at, host_element_name: was, bundle_name: name } = getDormerBundleMetadata(anchorWall)!;
    const slope = planeAt(at);
    const host = slope && Object.values(state.elementsById).find((e) => e.name === slope.name && getHemieBundle(e)?.kind === 'roof') as BuildingElementOpaque | undefined;
    const before = all.find((e) => e.name === was && memberIds.has(e.id));
    const shape = (e: Element) => JSON.stringify([e.name, e.coordinates, ...(['pitch', 'orientation360', 'base_height'] as const).map((key) => (e as unknown as Record<string, unknown>)[key])]);
    if (host && before && host.id === before.id && shape(host) === shape(before)) continue;
    const fitted = host ? dormerOnHost(state.elementsById, anchorWall, host, state.globalOrientationOffset, state.floors) : null;
    if (fitted && 'writes' in fitted) {
      Object.assign(rehost, fitted.writes);
      if (fitted.line) notes.push(fitted.line);
    } else {
      rehost[anchorWall.id] = { parent_element: null };
      unplaced.push(name);
    }
  }
  // A panel takes the roof plane under its centre.
  for (const panel of panels) rehost[panel.id] = panelPlacedAgain(panel);
  state.updateElementsBulk(rehost);
  for (const panel of panels) if (!findHostRoofId(panel, state.elementsById)) unplaced.push(panel.name);
  // The part is drawn again under its roof: its walls' tops (a gable end, a lean-to's sides), and
  // a conservatory's wall glazing, follow it.
  if (partP && host) {
    // After the add, which recorded the undo step: these writes join that step.
    const redrawn = state.writeAs('derived', () => drawHemieBundle(state, partTag!.kind, host, partP, state.elementsById[partAnchor!.id], true, fit.faces));
    if ('problem' in redrawn) return redrawn;
    notes.push(...(redrawn.notes ?? []));
  }
  return { anchorId, ...(unplaced.length ? { unplaced } : {}), ...(wallWindows.length ? { wallWindows } : {}), ...(notes.length ? { notes } : {}), ...(wing ? { wing } : {}) };
}

/** A roof's wall over a lower slope (`withSteps`), by its role: `cheek:<wall>:step`, with `:<n>` for a second. */
export const isRoofStepRole = (role: string): boolean => /^cheek:.*:step(?::\d+)?$/.test(role);

/**
 * The notice lines for the walls with a construction of their own that a redraw takes away or draws as another type, and
 * passes on to no wall in their place, unless a wall of their kind that it adds has the same.
 */
function ownWallsGone(removed: Element[], added: HemieBundleMemberDraft[], name: string): string[] {
  const roleOf = (m: Element) => getHemieBundle(m)!.role;
  const lost = removed.filter((m) => ownsConstruction(m)
    && !added.some((a) => a.type === m.type && roofMemberGroup(a.role) === roofMemberGroup(roleOf(m)) && sameConstruction(a.updates, m)));
  const retyped = lost.filter((m) => added.some((a) => a.role === roleOf(m) && a.type !== m.type));
  const gone = lost.filter((m) => !retyped.includes(m)).map((m) => m.name);
  return [
    ...(gone.length ? [`${name}: Vulcan removed ${listed(gone)}, which had ${gone.length > 1 ? 'their' : 'its'} own construction, because the roof does not have ${gone.length > 1 ? 'these walls' : 'this wall'} now.`] : []),
    ...retyped.map((m) => `${name}: Vulcan removed the own construction of ${m.name}, because it is ${m.type === 'BuildingElementPartyWall' ? 'not a party wall' : 'a party wall'} now, as the wall under it. Check its construction.`),
  ];
}

/** Dormers on these hand-drawn planes: fitting a roof over them takes their slope away. */
export function dormersOn(elements: Element[], planes: Element[]): number {
  const names = new Set(planes.flatMap((e) => (e.type === 'BuildingElementOpaque' ? [e.name] : [])));
  return new Set(elements.flatMap((e) => {
    const bundle = e.extra_json?.dormer_bundle as { bundle_id?: string; host_element_name?: string } | undefined;
    return bundle?.host_element_name && names.has(bundle.host_element_name) ? [bundle.bundle_id ?? e.id] : [];
  })).size;
}

/** A room in the roof whose floors below cannot be split (`roomFloorSplitProblem`): an error at its Length, where the fix is, that stops the run. */
export function roomFloorSplitError(anchor: Element, elements: Element[]): string | null {
  return roofParameters(anchor)?.use === 'room' ? roomFloorSplitProblem(elements) : null;
}

/**
 * The warning on a roof part's anchor whose set-in room leaves less than MIN_EAVES of eaves beside
 * a knee wall (1 cm less still passes: a width rounded to the centimetre, as the address estimate
 * writes it). Null for any other roof, or one that cannot be drawn (its refusal says why).
 */
export function roomEavesWarning(anchor: Element, elements: Element[]): string | null {
  const p = roofParameters(anchor);
  if (p?.use !== 'room' || p.roomWalls !== 'set-in' || p.part || p.drawn) return null;
  const outline = roofOutline(elements, p);
  // An outline Vulcan cannot cut: the roof editor names it (`roofPartFit`).
  if (!outline || 'problem' in outline) return null;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) return null;
  const room = roofRoom(outline, p, fit);
  if (!room || 'problem' in room || !room.setIn || (room.w - room.wi) / (room.mono ? 1 : 2) >= MIN_EAVES - 0.01) return null;
  return `This width leaves less than ${MIN_EAVES} m of eaves beside ${room.mono ? 'the knee wall' : 'each knee wall'}. Check that you measured the width on the plan's wall lines, or set ${ROOM_FIELD_LABELS.roomWalls} to ${ROOM_WALLS_OPTIONS[0].label}.`;
}

/** Whether a roof part's `members` draw a room set in: a set-in knee wall, or a void strip beside the room. */
export const drawnSetIn = (members: Element[]) => members.some((m) => {
  const role = getHemieBundle(m)!.role;
  return /^knee:.*:set-in$/.test(role) || parseRoofRole(role)?.kind === 'void';
});

/** Whether `anchor` is a set-in room drawn as wide as its storey (`setInAsWide`). */
function roomDrawnAsWide(anchor: Element, elements: Element[]): boolean {
  const p = roofParameters(anchor);
  if (p?.use !== 'room' || p.roomWalls !== 'set-in' || p.part || p.drawn) return false;
  const outline = roofOutline(elements, p);
  if (!outline || 'problem' in outline) return false;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) return false;
  const room = roofRoom(outline, p, fit);
  return !!room && !('problem' in room) && !room.setIn;
}

/** The notes under the fields: what HEM:EPC does with this roof (EPC existing only). */
export function roofEpcNotes({ parameters: p, outline, fit }: { parameters: RoofParameters; outline: StoreyOutline | null; fit: RoofFit | null }): string[] {
  // A part's roof is entered with its part: the converter says how (`conservatory_roof`).
  if (!outline || !fit || p.flat || p.part) return [];
  const shape = roofShape(outline, p);
  const notes: string[] = [];
  const measured = p.use === 'room' ? roofRoom(outline, p, fit) : null;
  // A room under one wing is hipped where it reaches a closed end of the wing with no gable; one
  // that stops short of the hip ends in a wall to the loft there.
  const wing = measured && !('problem' in measured) && measured.span.across ? measured : null;
  const hipEnds = wing ? ([0, 1] as const).filter((end) => !wing.span.open![end] && !roomEndGables(outline, p, fit, 0, wing.span).some((g) => g.end === end)) : [];
  const reaches = (end: 0 | 1) => (end === 0 ? wing!.from < 1e-6 : wing!.from + wing!.l > wing!.length - 1e-6);
  const hipped = wing ? hipEnds.length > 0 : new Set(fit.faces.map((f) => f.edge)).size > 2 && shape !== 'mono';
  // A mansard or gambrel is said once, by the converter (`roof` in hemie.rs).
  const hippedOnly = hipped && shape !== 'mansard' && shape !== 'gambrel';
  // A shorter room under a hipped roof ends in walls to the loft, not in the hips.
  if (hippedOnly && measured && !('problem' in measured) && measured.shorter && !hipEnds.some(reaches)) notes.push('HEM:EPC has no hipped room in the roof. The room goes in with its own length, and its walls to the loft go in as its gable walls.');
  // The method (the slopes, the loft ceiling, a knee wall with no U-value, windows) is on the assumptions page (method-note: epc-hipped-end-gable).
  else if (hippedOnly && p.use === 'room') notes.push('HEM:EPC has no hipped room in the roof, so Vulcan enters each hip end as a gable wall.');
  // A hipped roof as dual pitch, and a vaulted ceiling as a loft roof: the converter's notices on its planes say so
  // (`roof` in hemie.rs), in the part editor's issues.
  return notes;
}

/**
 * The building part a roof part's room in the roof goes in, in plain words, when the check found
 * more than one part: the part that lists the roof part's slope (`hemie.rs` gives each part one
 * room, `room_over`). None for a roof that is no room, or before a check.
 */
export function roomPartNote(anchor: Element, parts: ReadonlyArray<{ name: string; elements: readonly string[] }> | undefined, zones: ReadonlyArray<{ id: string; name?: string }>, elements: Element[]): string | null {
  if (roofParameters(anchor)?.use !== 'room' || !parts || parts.length < 2) return null;
  const part = parts.find((p) => p.elements.some((path) => resolveIssueTarget(path, { zones, elements }).elementId === anchor.id));
  return part ? `HEM:EPC takes this room in the roof as the room of building part '${part.name}'.` : null;
}

const middleOf = (e: Pick<Element, 'coordinates'>): P => ({
  x: e.coordinates.reduce((sum, q) => sum + q.x, 0) / e.coordinates.length, y: e.coordinates.reduce((sum, q) => sum + q.y, 0) / e.coordinates.length,
});
/** The members a fit draws under the middle of a saved plane. */
const drawnUnder = (plane: Element, members: HemieBundleMemberDraft[]): HemieBundleMemberDraft[] =>
  outsidePlanes(members.filter((m) => isPointInPolygon2D(middleOf(plane), m.updates.coordinates)), ({ role }) => ({ role }));
/** How far (m) the middle of a saved closing wall can be from the one the fit draws in its place. */
const SAME_WALL_M = 0.05;

/**
 * Opening a model: a bay or conservatory saved with its own roof (before roofs were roof parts)
 * reads it as a roof part over its footprint, with parameters that fit the same planes: flat →
 * Flat; a pitched bay → mono at 35°, its sides gable ends (one slope from the front up to the
 * wall); a conservatory's lean-to over a rectangle → its sides gable ends, its front eaves; dual
 * over a rectangle → its front a gable end, its sides eaves. A conservatory's pitch is the one
 * saved, else the default. The planes, their glazing and their names stay as saved; only their
 * tags change, so no value changes and there is no notice. A lean-to over any other footprint (one
 * tilted plane) is no shape the roof owner draws: its plane stays, saved as drawn (`drawn`) until
 * the user refits it, as does a roof the owner cannot fit. A bay saved with no roof ('none') keeps it.
 * A bay roof part saved with a blank pitch and 35° slopes takes 35° as its pitch, so it is not redrawn at today's default.
 *
 * Returns, by anchor id, the roof glazed share of each such conservatory saved before the share
 * was asked (it states a dwarf wall and no share): its roof glazing's share of its planes, to 3
 * decimals. Its own roof is the marker only those files carry. `conservatoryRoofGlazingOnOpen`
 * writes it after the load's baseline, with a notice.
 */
export function partRoofsOnOpen(state: Pick<HemieBundleStore, 'elementsById' | 'updateElementsBulk' | 'globalOrientationOffset'>): Record<string, number> {
  const all = Object.values(state.elementsById);
  const updates: Record<string, Partial<Element>> = {};
  const shares: Record<string, number> = {};
  const area = (e: Element) => {
    const { width = 0, height = 0 } = e as { width?: number; height?: number };
    return width * height;
  };
  const ids = new Set(all.flatMap((e) => getHemieBundle(e)?.bundle_id ?? []));
  for (const anchor of all) {
    const tag = getHemieBundle(anchor);
    if ((tag?.kind !== 'conservatory' && tag?.kind !== 'bay') || tag.role !== 'front-wall' || !tag.parameters) continue;
    const bay = tag.kind === 'bay';
    const saved = tag.parameters as ConservatoryParameters & { roof?: 'flat' | 'lean-to' | 'dual' | 'pitched' | 'none'; roofPitch?: number };
    if (bay && saved.roof === 'none') continue;
    const { roof, roofPitch, ...rest } = saved;
    const members = getHemieBundleMembers(all, tag.bundle_id);
    const planes = members.filter((m) => /^roof(-2)?$/.test(getHemieBundle(m)!.role));
    const lights = members.filter((m) => getHemieBundle(m)!.role.startsWith('roof-glazing'));
    if (roof === undefined && !planes.length) continue;
    // The roof's parameters leave the part only with its planes, so nothing is half read.
    const stripped = { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: rest } } };
    if (!planes.length) {
      updates[anchor.id] = stripped;
      continue;
    }
    const planeArea = planes.reduce((sum, plane) => sum + area(plane), 0);
    const glazed = lights.reduce((sum, light) => sum + area(light), 0);
    if (given(rest.dwarfWallHeight) && !given(rest.roofGlazingFraction) && planeArea > 0 && glazed > 0) {
      shares[anchor.id] = round3(Math.min(glazed / planeArea, 1));
    }
    const outline = partOutline(all, tag.bundle_id);
    const defaults = partRoofParameters(all, tag.bundle_id);
    if (!outline || !defaults) continue;
    const rect = bay || isRectangularFootprint(conservatoryFootprint(rest));
    const byRole = new Map(members.map((m) => [getHemieBundle(m)!.role, m.name]));
    const front = byRole.get('front-wall')!;
    const sides = ['left-wall', 'right-wall'].flatMap((role) => byRole.get(role) ?? []);
    // A pitched bay roof as the bay drew it before roofs were parts: one 35° slope from the front up to the wall (saved planes stay as saved, so not today's default).
    const pitch = bay ? { pitchChoice: LEGACY_BAY_ROOF_PITCH } : roof !== 'flat' && typeof roofPitch === 'number' ? { pitchChoice: roofPitch } : {};
    const fitted: RoofParameters = roof === 'flat'
      ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, flat: true }
      : roof === 'dual' && rect
        ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, edges: Object.fromEntries([[front, 'gable'], ...sides.map((w) => [w, 'eaves'])]), ...pitch }
        : bay
          ? { level: defaults.level, at: defaults.at, part: tag.bundle_id, edges: Object.fromEntries(sides.map((w) => [w, 'gable'])), ...pitch }
          : { ...defaults, ...pitch, ...(rect ? {} : { drawn: true as const }) };
    const tried = fitted.drawn ? null : fitRoofPart(outline, fitted);
    // A roof the owner cannot fit is kept as drawn, with its pitch, until the user refits it.
    const fit = tried && !('problem' in tried) ? tried : null;
    const p: RoofParameters = fit || fitted.drawn ? fitted : { ...fitted, drawn: true };
    updates[anchor.id] = stripped;
    const bundleId = uniqueBundleId(`roof-${p.level}`, ids);
    ids.add(bundleId);
    const name = tag.bundle_name ?? anchor.name;
    // Each plane takes the role of the fitted slope under its middle; a plane saved as drawn falls from the house wall to the front.
    const draft = fit ? buildRoofDraft({ outline, fit, parameters: p, existingNames: [], globalOrientationOffset: state.globalOrientationOffset, bundleId, partName: name }) : null;
    const roleOf = (plane: Element, i: number) => {
      const under = drawnUnder(plane, draft?.members ?? [])[0];
      if (under) return under.role;
      // `plane <n>`, not a `:<n>` count: these are separate planes, not pieces of one face (`hostSurface`).
      return formatRoofRole('slope', i ? `${front}:plane ${i + 1}` : front);
    };
    const shape = fit ? roofShape(outline, p) : p.flat ? 'flat' : 'mono';
    // As `buildRoofDraft` tags them.
    const roofTag = (role: string, first: boolean): Record<string, unknown> => ({
      kind: 'roof',
      bundle_id: bundleId,
      role,
      shape,
      ...pitchChoiceTag(p),
      part: tag.bundle_id,
      ...(first ? { parameters: { ...p, outline: outline.edges.map((e) => e.a), eaves: outline.eaves }, bundle_name: `${name} roof` } : {}),
    });
    planes.forEach((plane, i) => {
      const role = roleOf(plane, i);
      updates[plane.id] = { extra_json: { ...plane.extra_json, hemie_bundle: roofTag(role, i === 0) } };
      for (const light of lights.filter((l) => l.parent_element === plane.name)) {
        updates[light.id] = { extra_json: { ...light.extra_json, hemie_bundle: roofTag(formatRoofRole('glazing', parseRoofRole(role)!.rest), false) } };
      }
    });
  }
  // A bay roof part saved with a blank pitch when that drew at 35° keeps its saved 35° planes (no
  // value changes, no notice); one drawn at today's default has no 35° slope.
  const bayIds = new Set(all.flatMap((e) => (getHemieBundle(e)?.kind === 'bay' ? [getHemieBundle(e)!.bundle_id] : [])));
  for (const anchor of all) {
    const p = roofParameters(anchor);
    if (!p?.part || p.flat || p.pitchChoice !== undefined || !bayIds.has(p.part)) continue;
    const members = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id);
    const slopePitches = members.flatMap((m) => (parseRoofRole(getHemieBundle(m)!.role)?.kind === 'slope' ? [(m as { pitch?: number }).pitch] : []));
    if (!slopePitches.length || !slopePitches.every((x) => typeof x === 'number' && Math.abs(x - LEGACY_BAY_ROOF_PITCH) <= 0.5)) continue;
    for (const m of members) {
      const t = getHemieBundle(m)!;
      updates[m.id] = { extra_json: { ...m.extra_json, hemie_bundle: { ...t, pitch_choice: LEGACY_BAY_ROOF_PITCH, ...(t.parameters ? { parameters: { ...t.parameters, pitchChoice: LEGACY_BAY_ROOF_PITCH } } : {}) } } };
    }
  }
  if (Object.keys(updates).length) state.updateElementsBulk(updates);
  return shares;
}

/** Whether line `[a, b]` runs up `slope` in plan, nearer its rise (`roofPlaneOf`) than 45° (`nearerLine`), not along its contour. */
export function runsUpSlope([a, b]: Element['coordinates'], slope: Pick<Element, 'coordinates'>): boolean {
  const { up } = roofPlaneOf({ coordinates: slope.coordinates, pitch: 0, base_height: 0 });
  return nearerLine({ x: b!.x - a!.x, y: b!.y - a!.y }, up);
}

/**
 * Opening a model an earlier editor saved (writers before 22): its redraw of a roof sent every window on
 * a roof member to the slope under it, so a window in a gable or a wall to the loft went onto a slope, at
 * the slope's pitch and facing, its base height the slope's height there. A window drawn as a line on a
 * slope of a roof, whose line runs up the slope on the line of a gable or a wall to the loft of that
 * roof, is one of them (`runsUpSlope`): a roof window's line runs across its slope (`isRoofWindowOpening`,
 * `slopeGlazing`). It goes back in that wall and takes its facing (`hostFacing`), and its sill is left
 * blank: the file holds the slope's height, and the run asks for the sill. On two such walls in line,
 * it goes on neither, and the notice names both. A window on a knee wall's line stays as saved, with no
 * line: a knee wall stands at its slope's foot, where a roof window drawn as a line lies too, so the
 * file cannot show which of them the redraw moved. The redraw no longer moves one (`wallMemberAfter`).
 * `lines`: the window's wall; `toCheck`: its sill, or its wall when two are in line.
 */
export function roofWallWindowsOnOpen(elements: readonly Element[]): { lines: string[]; toCheck: string[]; changed: Record<string, Element> } {
  const out = { lines: [] as string[], toCheck: [] as string[], changed: {} as Record<string, Element> };
  for (const w of elements) {
    if (w.type !== 'BuildingElementTransparent' || getHemieBundle(w) || getDormerBundleMetadata(w) || w.coordinates?.length !== 2) continue;
    const slope = elements.find((e) => e.name === w.parent_element);
    const tag = getHemieBundle(slope);
    if (tag?.kind !== 'roof' || (slope!.coordinates?.length ?? 0) < 3) continue;
    if (!runsUpSlope(w.coordinates, slope!)) continue;
    const walls = getHemieBundleMembers(elements, tag.bundle_id).filter((m) => parseRoofRole(getHemieBundle(m)!.role)?.kind === 'gable'
      && m.coordinates?.length === 2 && isOpeningWithinWallLine(w, m));
    if (!walls.length) continue;
    const { geometry_face: _face, ...extra } = w.extra_json ?? {};
    const { base_height: _sill, mid_height: _middle, ...rest } = w as Element & { base_height?: number; mid_height?: number };
    const wall = walls.length === 1 ? walls[0]! : undefined;
    out.changed[w.id] = { ...rest, parent_element: wall?.name ?? null, extra_json: extra } as Element;
    const names = walls.map((m) => m.name).join(' or ');
    out.lines.push(openNoticeLine({ what: `${w.name} On`, before: slope!.name, after: wall?.name ?? 'blank', why: `an earlier version moved the window from ${names} onto the slope when it drew the roof again` }));
    if (!wall) out.toCheck.push(openNoticeToCheck({ what: `${w.name} On`, action: `choose ${names}`, why: 'the window is on the line of both walls' }));
    out.toCheck.push(openNoticeToCheck({ what: `${w.name} sill`, action: 'enter the sill height', why: 'the saved value was the height of the slope there, so Vulcan left it blank' }));
  }
  return out;
}

/**
 * Opening a model: the roof part members whose role an earlier editor left with the old name of a
 * renamed wall. Its rename missed the glazing of a conservatory's roof, the slopes over the loft (a bay
 * roof's, or a house roof's beside a shorter room or a room under a wing) and the walls that close a bay
 * roof. A redraw matches members by role, so it would draw each as new, without its name and fabric, or
 * give them to the slope of another wall. A slope over the loft or a closing wall takes the role of the
 * one member of its kind the fit draws in its place; with none or several there, it stays as saved.
 * Glazing takes its slope's. Only a role that names another wall changes. `lines`: one per member.
 */
export function staleRoofRolesOnOpen(state: Pick<HemieBundleStore, 'elementsById' | 'globalOrientationOffset'>): { lines: string[]; changed: Record<string, Element> } {
  const all = Object.values(state.elementsById);
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  const roleOf = (e: Element) => getHemieBundle(e)!.role;
  const kindOf = (role: string) => parseRoofRole(role)?.kind;
  for (const anchor of all) {
    const p = getHemieBundle(anchor)?.kind === 'roof' ? roofParameters(anchor) : undefined;
    if (!p) continue;
    const members = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id);
    const roles = new Map(members.map((m) => [m, roleOf(m)]));
    const placed = members.filter((m) => ['loft', 'cheek'].includes(kindOf(roleOf(m)) ?? '') && m.coordinates?.length);
    const outline = placed.length ? outlineAsFitted(all, p) : null;
    const sized = outline && !('problem' in outline) ? drawOnOpen(() => roofPartRoomFit(outline, p, state.globalOrientationOffset)) : null;
    const floors = outline && !('problem' in outline) ? roofFloors(all, outline, p) : [];
    const draft = outline && !('problem' in outline) && sized && !('problem' in sized) && !('problem' in floors)
      ? drawOnOpen(() => buildRoofDraft({ outline, fit: sized.fit, parameters: sized.p, existingNames: [], globalOrientationOffset: state.globalOrientationOffset, floors }))
      : null;
    if (draft && !('problem' in draft)) {
      const drawn = draft.members;
      for (const m of placed) {
        const ofKind = drawn.filter((d) => kindOf(d.role) === kindOf(roleOf(m)));
        const there = kindOf(roleOf(m)) === 'loft' ? drawnUnder(m, ofKind) : ofKind.filter((d) => dist(middleOf(m), middleOf(d.updates)) <= SAME_WALL_M);
        if (there.length === 1) roles.set(m, there[0]!.role);
      }
    }
    for (const light of members) {
      const slope = kindOf(roleOf(light)) === 'glazing' && members.find((m) => m.name === light.parent_element);
      if (slope) roles.set(light, formatRoofRole('glazing', parseRoofRole(roleOf(slope))!.rest));
    }
    for (const [m, role] of roles) if (roofRoleWall(role) === roofRoleWall(roleOf(m))) roles.set(m, roleOf(m));
    // A role is a member's key in its part: none takes one that another member holds. A member that keeps its role can
    // block the next in turn, so this repeats until none clashes; a whole ring of changes applies together.
    for (let clashes = true; clashes;) {
      const held = [...roles.values()];
      const blocked = [...roles].filter(([m, role]) => role !== roleOf(m) && held.filter((r) => r === role).length > 1);
      for (const [m] of blocked) roles.set(m, roleOf(m));
      clashes = blocked.length > 0;
    }
    for (const [m, role] of roles) {
      if (role === roleOf(m)) continue;
      changed[m.id] = { ...m, extra_json: { ...m.extra_json, hemie_bundle: { ...getHemieBundle(m)!, role } } } as Element;
      lines.push(openNoticeLine({ what: m.name, after: `linked to wall '${roofRoleWall(role)}'`, why: 'an earlier version did not update the link when the wall was renamed' }));
    }
  }
  return { lines, changed };
}

/**
 * What the open of a room in the roof the file states by its measurements gives the assessor to check: `floor`, a room
 * drawn with a floor area off the one the file states (`roomFloorNear`), with both areas; `loft`, a floor's own loft
 * insulation (`memberFabric.byFloor`) that the room's roof does not take (`loftsUnderRoom`); `drawn`, the room it
 * draws (`roomDrawnLine`), which the file does not state. `line` says it. The open notice holds `floor` and `loft`; an
 * address start, whose first open the assessor does not see, shows each as a To check row (`fitEstimatedShading`).
 */
export type RoomCheck = Readonly<{ roof: string; line: string } & ({ kind: 'floor'; floorArea: number; stated: number; fact: string; check: readonly string[] } | { kind: 'loft' }
  | { kind: 'drawn'; fields: ReadonlyArray<readonly [RoomField, number]> } | { kind: 'wing'; wall: string; check: readonly string[] })>;

/**
 * The open's check of a room whose point is under no one wing, or that is wider than it (`roomOverFromPoint`): the wing Vulcan put it over and why,
 * the width it cut to that wing, and the fields the assessor sets to choose otherwise (`check`, by their labels).
 */
export function roomWingCheck(roof: string, pick: RoomWingPick, wall: string): RoomCheck & { kind: 'wing' } {
  const fits = pick.skipped ? ' where the room fits' : '';
  const over = pick.chose === 'largest' ? `, the largest wing${fits}` : pick.skipped ? '. Of the wings where the room fits, it holds most of the room' : ', which holds most of the room';
  const cut = pick.cutWidth === undefined ? '' : ` Vulcan made the room's ${ROOM_FIELD_LABELS.roomWidth} ${roundToTwoDecimals(pick.cutWidth)} m, the width of that wing.`;
  const check = [ROOM_FIELD_LABELS.roomWing, ...(pick.cutWidth === undefined ? [] : [ROOM_FIELD_LABELS.roomWidth])];
  const why = pick.chose === 'point' ? `The estimate gives a room wider than the ${pick.label} of ${roof}.`
    : `The estimate does not give the wing of ${roof} the room is under. Vulcan put the room over the ${pick.label}${over}.`;
  return { roof, kind: 'wing', wall, check,
    line: `${why}${cut} To put the room over another wing, set ${fieldList(check)} on the roof.` };
}

/** A room in the roof's measurement field (RoofPartFields `data-field-key`). */
export type RoomField = 'roomLength' | 'roomWidth' | 'kneeWallHeight' | 'maxCeilingHeight' | 'ceilingWidth';
/** The room's measurement fields in the roof editor's order. */
export const ROOM_FIELDS: readonly RoomField[] = ['roomLength', 'roomWidth', 'kneeWallHeight', 'maxCeilingHeight', 'ceilingWidth'];
const ROOM_FIELD_LABEL: Readonly<Record<RoomField, string>> = {
  roomLength: ROOM_FIELD_LABELS.length, roomWidth: ROOM_FIELD_LABELS.roomWidth, kneeWallHeight: ROOM_FIELD_LABELS.kneeWallHeight,
  maxCeilingHeight: ROOM_FIELD_LABELS.maxCeilingHeight, ceilingWidth: ROOM_FIELD_LABELS.ceilingWidth,
};

/**
 * The room a roof part draws from its measurements, as its fields show them: each figure is the drawn room's
 * (`roofRoom`), and its mean height is the drawn room's volume over its floor (`roofPartSpaces`), so no other text
 * states them.
 */
export function roomDrawnLine(roof: string, room: RoofRoom, mean: number): string {
  const m = (value: number) => `${roundToTwoDecimals(value)} m`;
  const ceiling = room.wc > 0 ? `a flat ceiling ${m(room.wc)} wide` : 'no flat ceiling';
  const knees = room.hw > 0 ? `knee walls ${m(room.hw)} high` : 'no knee walls';
  return `The model draws the room in ${roof} as ${m(room.l)} long${room.setIn ? ` and ${m(room.wi)} wide` : ''}, with ${knees}, `
    + `a max ceiling height of ${m(room.hv)} and ${ceiling}. Its mean height is ${m(mean)}.`;
}

/** The drawn room's measurement fields and their values, in the roof editor's order. */
export const roomDrawnFields = (room: RoofRoom): Array<readonly [RoomField, number]> => [
  ['roomLength', room.l], ...(room.setIn ? [['roomWidth', room.wi] as const] : []), ['kneeWallHeight', room.hw], ['maxCeilingHeight', room.hv], ['ceilingWidth', room.wc],
];

/** The fix for a drawn room: the fields to set, at least one, in the roof editor's order. */
export function roomMeasureLine(fields: readonly [RoomField, ...RoomField[]]): string {
  return `Measure the room, and set ${fieldList(fields.map(roomFieldLabel))} on the roof.`;
}

/** A room measurement field's name, as the roof editor shows it. */
export const roomFieldLabel = (field: RoomField): string => ROOM_FIELD_LABEL[field];

/**
 * The floors whose own loft insulation (`memberFabric.byFloor`) no member of the drawn roof part takes, and that differs
 * from the room's: their loft is part of the room's roof (`floorBesideRoom`), and HEM:EPC takes one unheated roof for a
 * room. The age band counts only where no thickness is stated.
 */
export function loftsUnderRoom(p: RoofParameters, members: Element[]): string[] {
  const room = p.memberFabric?.loft ?? {};
  const same = (a: Record<string, unknown>, b: Record<string, unknown>, keys: string[]) => keys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
  // The room's building part's age band: what its loft states, else its own slopes'.
  const roomBand = room.age_band ?? members.find((m) => parseRoofRole(getHemieBundle(m)!.role)?.kind === 'slope')?.extra_json?.age_band;
  return Object.entries(p.memberFabric?.byFloor ?? {}).flatMap(([floor, kinds]) => {
    const stated = kinds.loft;
    if (!stated) return [];
    const keys = Object.keys(stated).filter((k) => k !== 'age_band' || stated.insulation_thickness === undefined);
    const took = members.some((m) => roofRoleFloor(getHemieBundle(m)!.role) === floor && same(stated, m.extra_json ?? {}, Object.keys(stated)));
    const asRoom = same(stated, { ...room, age_band: roomBand }, keys);
    return took || asRoom ? [] : [floor];
  });
}

/** Rounding in the floor area of a drawn room (m²): a smaller difference is none. */
export const ROOM_FLOOR_ROUNDING_M2 = 0.5;

/** A room floor area within 0.5 m², or 5%, of the one the file states: no notice. */
const roomFloorNear = (floor: number, stated: number) => Math.abs(floor - stated) <= Math.max(ROOM_FLOOR_ROUNDING_M2, 0.05 * stated);

/**
 * The `extra_json` key of underfloor heating under the floor of a room in the roof saved as its
 * measurements: the roof part's bundle id. The room's floor is drawn only on open, so the open
 * gives the heating that floor as its outline (`roofPartsFromParametersOnOpen`); the address estimate writes it.
 */
export const UFH_ROOM_KEY = modelFileWords.keys.ufh_room_key;

/** The tops of the walls and party walls with a stated height (a wall is a plan line; a saved wall may have no pitch), other than the roofs' own walls: a room in the roof raises the storey's, or steps them up under it. */
const wallTops = (state: HemieBundleStore) => new Map(Object.values(state.currentElements()).flatMap((e) => {
  const { base_height: base = 0, height } = e as { base_height?: number; height?: number };
  const top = isFloorZoneFace(e) ? lineFaceEnvelope(e).top : height!;
  return (e.type === 'BuildingElementOpaque' || e.type === 'BuildingElementPartyWall') && !getHemieBundle(e) && e.coordinates?.length === 2 && Number.isFinite(height) ? [[e.id, base + top] as const] : [];
}));

/** The floor area of the roof part's room as drawn now (m²); 0 with none. */
const roomFloorOf = (state: HemieBundleStore, anchor: Element): number => roofPartSpaces(Object.values(state.currentElements())).find((r) => r.bundleId === getHemieBundle(anchor)!.bundle_id)?.floorArea ?? 0;

/**
 * Opening a model: a roof part saved as its parameters only (its anchor and no plane, as an outside
 * tool writes it) is drawn by its own owner, `drawRoofPart`: house roofs first, then the roofs of
 * bays and conservatories, which can run on into them. A row the file gives another member, by its
 * role and with no coordinates, keeps what it states (its fabric), as a refit keeps it. Drawing
 * adds the planes and changes what the editor's draw changes: a room in the roof raises the walls
 * under it by the floor zone.
 * `drawn`: one open-notice sentence per roof drawn; it gives the old and new height of each wall the draw raised under
 * the room, the walls it drew over the bays and conservatories under it, and when underfloor heating took the room's floor (`UFH_ROOM_KEY`). `roomChecks`: each room drawn off its
 * stated floor, whose line the roof's sentence ends with. `problems`: why a roof could not be drawn, one line each; its anchor stays as saved.
 * `removed`: the saved planes it takes out. `unhosted`: the windows, dormers and others it
 * leaves with no roof, each with its line for the save's warning.
 * `keep`: keeps the model as it is now
 * and returns what puts it back, so a roof that cannot be drawn leaves nothing of a part draw.
 */
export function roofPartsFromParametersOnOpen(
  state: HemieBundleStore,
  keep: () => () => void,
): OpenRefits & { roomChecks: RoomCheck[] } {
  const anchors = parametersOnlyRoofAnchors(Object.values(state.currentElements()))
    .sort((a, b) => Number(!!roofParameters(a)!.part) - Number(!!roofParameters(b)!.part));
  const out = { ...noRefits(), roomChecks: [] as RoomCheck[] };
  for (const anchor of anchors) {
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    const before = wallTops(state);
    const saved = state.currentElements();
    const back = keep();
    const view = written(state);
    const drawn = drawOnOpen(() => drawRoofPart(view, roofParameters(anchor)!, view.elementsById[anchor.id]));
    if ('problem' in drawn) {
      back();
      out.problems.push(`${ROOF_NOT_DRAWN}${name}. ${drawn.problem}`);
      continue;
    }
    // The floor zone puts the walls' tops over a bay or conservatory that ended at them: there is wall over the part now.
    // A draw the user makes has `followHemieBundleHosts` for this; an open is no edit, and adds it here.
    const higher = [...wallTops(state)].flatMap(([id, top]) => (top > (before.get(id) ?? Infinity) + 1e-6 ? [state.currentElements()[id]!] : []));
    const known = new Set(Object.keys(state.currentElements()));
    wallsOverPartsOnOpen(state, [...new Set(higher.flatMap((e) => getHostSplit(e)?.bundle_id ?? []))], 'the room is over it', true);
    const overParts = Object.values(state.currentElements()).filter((e) => !known.has(e.id)).map((e) => e.name);
    const heightOf = (e: Element) => `${roundToTwoDecimals((e as { height: number }).height)} m`;
    const raised = higher.map((e) => `${saved[e.id]!.name} from ${heightOf(saved[e.id]!)} to ${heightOf(e)}`);
    const stated = roofParameters(anchor)!.roomFloor;
    const floor = roomFloorOf(state, anchor);
    // Underfloor heating written for this room (`UFH_ROOM_KEY`) takes the floor drawn now as its
    // outline, which sets its area. A floor of separate pieces has no one outline: the open says so.
    const bundle = getHemieBundle(anchor)!.bundle_id;
    const heating = Object.values(state.currentElements()).filter((e) => e.type === 'WetEmitter' && e.extra_json?.[UFH_ROOM_KEY] === bundle);
    let laid: string[] = [];
    if (heating.length) {
      const space = roofPartSpaces(Object.values(state.currentElements())).find((r) => r.bundleId === bundle);
      const outline = space && clipOr(() => unionPolygons(space.plan.map((ring) => ring.map((q) => ({ x: q.x, y: q.y, z: space.level })))), () => null);
      if (outline) {
        state.updateElementsBulk(Object.fromEntries(heating.map((e) => [e.id, { coordinates: outline } as Partial<Element>])));
        laid = heating.map((e) => e.name);
      } else out.problems.push(...heating.map((e) => `Vulcan could not give ${e.name} the floor of the room in ${name}. Draw the outline of ${e.name}.`));
    }
    // The room on the roof drawn now, as the roof editor shows it.
    const now = roofParameters(state.currentElements()[anchor.id]!)!;
    const fitNow = roofPartFit(Object.values(state.currentElements()), now, state, { anchor: state.currentElements()[anchor.id] });
    // A room saved at a point under no one wing, or wider than it: the wing the draw put it over (`roomOverFromPoint`).
    const wing = drawn.wing ? roomWingCheck(name, drawn.wing, now.roomWing!) : null;
    if (wing) out.roomChecks.push(wing);
    // The floor area gap asks to check the fields that set the floor, but those the wing's line names.
    const fieldsToCheck = () => roomFloorFieldNames(now, 'fit' in fitNow ? roofWings(fitNow.fit) : []).filter((field) => !wing?.check.includes(field));
    const room = 'fit' in fitNow ? roofRoom(fitNow.outline, now, fitNow.fit) : null;
    const space = roofPartSpaces(Object.values(state.currentElements())).find((r) => r.bundleId === bundle);
    if (room && !('problem' in room) && space && space.floorArea > 0) {
      out.roomChecks.push({ roof: name, kind: 'drawn', line: roomDrawnLine(name, room, space.volume / space.floorArea), fields: roomDrawnFields(room) });
    }
    const fact = `Its room has a floor area of ${floor} m², and the EPC gives ${roundToTwoDecimals(stated ?? 0)} m².`;
    const gap = stated !== undefined && !roomFloorNear(floor, stated) ? {
      roof: name, kind: 'floor' as const, floorArea: floor, stated: roundToTwoDecimals(stated), fact, check: fieldsToCheck(),
      line: `${fact} ${roomSurveyLine(fieldsToCheck())}`,
    } : null;
    if (gap) out.roomChecks.push(gap);
    const members = getHemieBundleMembers(Object.values(state.currentElements()), bundle);
    // A room as wide as its storey, with no ceiling under the ridge and no void, has no loft: the room's slopes are over the floor.
    const loft = members.some((m) => ['loft', 'void', 'over'].includes(parseRoofRole(getHemieBundle(m)!.role)?.kind ?? ''));
    const lofts = loftsUnderRoom(roofParameters(anchor)!, members).map((floor): RoomCheck => ({
      roof: name, kind: 'loft',
      line: loft
        ? `The loft over ${floor} is in the room's roof. HEM:EPC takes one loft insulation for a room in the roof, so this loft takes the room's value, not the EPC value for ${floor}.`
        : `The room is over ${floor}, so ${floor} has no loft. HEM:EPC takes the room's roof there, not the EPC loft insulation for ${floor}.`,
    }));
    out.roomChecks.push(...lofts);
    const clauses = [...(raised.length ? [`raised the walls under its room (${listed(raised)})`] : []), ...(overParts.length ? [`drew ${listed(overParts)}`] : []), ...(laid.length ? [`gave ${laid.join(' and ')} the floor of its room`] : [])];
    out.drawn.push(`Opening the model drew ${name} from its measurements${clauses.map((c) => ` and ${c}`).join('')}.${[wing, gap, ...lofts].map((c) => (c ? ` ${c.line}` : '')).join('')}`);
  }
  return out;
}

/**
 * A fitted house roof (not one saved as drawn) whose saved planes are not what its fit draws now: an older fit drew it.
 * Its planes are Vulcan's, so it is drawn again as the fit draws it now, and the notice says so. One whose outline
 * changed offers Refit, unless only its eaves changed because an older open moved its anchor (`cascadeMovedAnchor`).
 * 'again': walls under it were put right, so it is compared again. `due.uncut`: a file saved before the loft cut at the
 * floors. `due.zone`: a file whose draws left planes one floor zone off (`movedByZone`). `due.step`: a file saved before
 * a heated roof drew its walls above a lower slope (`stepWallsRoof`).
 */
function olderFitRoof(c: RoofCause, due: { uncut: boolean; zone: boolean; step: boolean }): 'again' | boolean | undefined {
  const { state, keep, out, all, anchor, p, tag } = c;
  const name = tag.bundle_name ?? anchor.name;
  const withEaves = (eaves: number | undefined) => ({ ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, eaves } } } }) as Element;
  // A roof on an earlier rule's outline is compared with a draw on that outline; a later open fix fits it again (`OPEN_FIXES`).
  const rule = savedRule(all, p) ?? {};
  const older = Object.keys(rule).length > 0;
  if (byRule(rule, () => roofRefitOffered(withEaves(undefined), all))) return;
  const copy = trial(state);
  const tried = byRule(rule, () => drawOnOpen(() => drawWithFollowers(copy, p, copy.elementsById[anchor.id], [])));
  // Today's fit refuses it (a room with no heated slope): the roof stays as saved, and the open says why.
  if ('problem' in tried) {
    if (older) return;
    out.problems.push(`${ROOF_NOT_DRAWN}${name} again, so the roof keeps its saved planes. ${tried.problem}`);
    return false;
  }
  let pairs = matchedPlanes(getHemieBundleMembers(all, tag.bundle_id), getHemieBundleMembers(Object.values(copy.elementsById), tag.bundle_id));
  // A roof an earlier draw saved with no wall above a lower slope, and otherwise as the draw makes it now: its walls
  // are added by their own fix, with its own line (`roofStepWallsOnOpen`).
  if (!pairs && due.step && withoutStepWalls(all, copy.elementsById, tag.bundle_id)) return;
  // A file an earlier draw saved with its loft whole over two floors or more (`due.uncut`): drawn so,
  // it matches, and `loftFloorCutOnOpen` cuts it after the open fixes that move a roof.
  if (!pairs && due.uncut) {
    const uncut = trial(state);
    const drawnUncut = byRule(rule, () => uncutDraw(() => drawOnOpen(() => drawWithFollowers(uncut, p, uncut.elementsById[anchor.id], []))));
    if (!('problem' in drawnUncut)) pairs = matchedPlanes(getHemieBundleMembers(all, tag.bundle_id), getHemieBundleMembers(Object.values(uncut.elementsById), tag.bundle_id));
  }
  const zone = storeyFloorZone(p.level, state.floorsForZones());
  // A storey base the user typed moved the roof by a step the file does not hold (`updateFloor`), and a later edit below
  // changes the stack it was typed on: a right roof and one these draws left cannot be told apart, so it stays as saved.
  const typed = state.floors.some((f) => f.zIndex === p.level + 1 && f.baseHeightUserOverride === true);
  const off = pairs && due.zone && !typed ? movedByZone(all, copy.elementsById, tag.bundle_id, zone) : null;
  if (off) {
    const high = wallsLeftWithZone(all, copy.elementsById, byRule(rule, () => roofOutline(all, p)) as StoreyOutline, anchor, p, zone!);
    if (high.length) {
      const lower = (w: Element) => roundToTwoDecimals((w as { height: number }).height - zone!);
      writeInPlace(state, tag.bundle_id, Object.fromEntries(high.map((w) => [w.id, { height: lower(w), area: roundToTwoDecimals((w as { width: number }).width * lower(w)) } as Partial<Element>])));
      out.updated.push(...high.map((w) => openNoticeLine({ what: `${w.name} height`, before: `${roundToTwoDecimals((w as { height: number }).height)} m`, after: `${lower(w)} m`, why: 'an earlier version put a floor zone on it with no storey or room over it' })));
      // The roof is compared again, with the walls as they are now.
      return 'again';
    }
    return byRule(rule, () => refitOnOpen(state, keep, anchor.id, p, out, (problem) => `${ROOF_NOT_DRAWN}${name} on its walls again, so the roof keeps its saved planes. ${problem}`, () => movedByZoneLines(off, state.currentElements(), name)));
  }
  if (byRule(rule, () => roofOutlineChanged(anchor, all))) {
    const fix = pairs && cascadeMovedAnchor(anchor, p, pairs, roofParameters(copy.elementsById[anchor.id]!)?.eaves);
    if (fix) {
      state.updateElementsBulk({ [anchor.id]: { base_height: fix.base, extra_json: withEaves(fix.eaves).extra_json } as Partial<Element> });
      out.updated.push(openNoticeLine({ what: `${anchor.name} base height`, before: `${roundToTwoDecimals(fix.was)} m`, after: `${fix.base} m`, why: 'an earlier version put it off the rest of its roof' }));
    }
    return;
  }
  if (pairs || older) return;
  const before = wallTops(state);
  const floorBefore = roomFloorOf(state, anchor);
  const areasBefore = roofAreas(state.currentElements(), tag.bundle_id);
  const piecesBefore = roofPieceCounts(state.currentElements(), tag.bundle_id);
  const back = keep();
  const view = written(state);
  const drawn = drawOnOpen(() => drawWithFollowers(view, p.junction === undefined ? p : { ...p, junction: savedJunction(state, state.currentElements(), anchor, p) }, view.elementsById[anchor.id], []));
  if ('problem' in drawn) {
    back();
    out.problems.push(`${ROOF_NOT_DRAWN}${name} again, so the roof keeps its saved planes. ${drawn.problem}`);
    return false;
  }
  const now = state.currentElements();
  out.removed.push(...all.filter((e) => !now[e.id]));
  // What no plane is under now loses its link when the model is saved: the save's warning lists it.
  const left = unhostedLines(state, all, drawn.unplaced ?? [], name, drawn.wallWindows);
  out.unhosted.push(...left.unhosted);
  out.problems.push(...left.problems);
  const moved = [...wallTops(state)].some(([id, top]) => Math.abs(top - (before.get(id) ?? top)) > 1e-6);
  const floorNow = roomFloorOf(state, anchor);
  const floorLine = Math.abs(floorNow - floorBefore) >= 0.01 ? ` The room's floor area changed from ${roundToTwoDecimals(floorBefore)} m² to ${roundToTwoDecimals(floorNow)} m².` : '';
  const areaLines = `${changedAreas(areasBefore, roofAreas(now, tag.bundle_id))}${changedPieces(piecesBefore, roofPieceCounts(now, tag.bundle_id))}`;
  // What each kind of member the draw added takes (`newMemberNotes`), and what moved to another member.
  const lines = [...(drawn.notes ?? []), ...redrawnLines(all, Object.values(now), tag.bundle_id, name, out.named), ...resizedLines(all, Object.values(now), tag.bundle_id, state.globalOrientationOffset)];
  // A roof HEM reads as it read it (`sameRoof`) gives the assessor nothing to check.
  if (!moved && !areaLines && !floorLine && !lines.length && !left.unhosted.length && !left.problems.length
    && sameRoof(getHemieBundleMembers(all, tag.bundle_id), getHemieBundleMembers(Object.values(now), tag.bundle_id))) return;
  out.drawn.push(`Opening the model drew ${name} again${moved ? ' and moved the tops of the walls under it' : ''}: an earlier version fitted it another way, or you edited it by hand before 9 December 2026.${areaLines}${floorLine} If you edited the roof by hand, edit it again.`, ...lines);
  return undefined;
}
/**
 * Whether a saved roof `bundle` has no wall above a lower slope (`withSteps`) and its planes are otherwise as the draw makes
 * them now (`drawn`): an earlier draw left those walls out. A conservatory's roof glazing has no plane of its own: its
 * slope's.
 */
function withoutStepWalls(all: Element[], drawn: Record<string, Element>, bundle: string): boolean {
  const planes = (members: Element[]) => members.filter((m) => (m.coordinates?.length ?? 0) >= 3);
  const saved = getHemieBundleMembers(all, bundle);
  const now = getHemieBundleMembers(Object.values(drawn), bundle);
  const step = (m: Element) => isRoofStepRole(getHemieBundle(m)!.role);
  return !saved.some(step) && now.some(step) && !!matchedPlanes(planes(saved), planes(now.filter((m) => !step(m))));
}

/**
 * A fitted roof an earlier editor saved with no wall where a slope's high side stands above a lower slope of the same
 * roof, under a vaulted ceiling, a room in the roof, or over a bay or conservatory (`withSteps`): that wall is heated
 * envelope. Each such roof is drawn again, which adds the walls and changes nothing else (`withoutStepWalls`). One line
 * per wall, with its area. A roof that offers Refit, or one the fit refuses, keeps its planes. Hand-drawn roofs are not
 * read. `keep` as for `roofPartsFromParametersOnOpen`.
 */
function stepWallsRoof(c: RoofCause): boolean | undefined {
  const { state, keep, id, out, all, anchor, p, tag } = c;
  if (roofRefitOffered(anchor, all)) return;
  const copy = trial(state);
  const tried = drawOnOpen(() => drawWithFollowers(copy, p, copy.elementsById[id], []));
  if ('problem' in tried || !withoutStepWalls(all, copy.elementsById, tag.bundle_id)) return;
  return refitOnOpen(state, keep, id, p, out, (problem) => `${ROOF_NOT_DRAWN}${tag.bundle_name ?? anchor.name} with its walls above a lower slope, so the roof keeps its saved planes. ${problem}`, (name) => getHemieBundleMembers(Object.values(state.currentElements()), tag.bundle_id)
    .filter((m) => isRoofStepRole(getHemieBundle(m)!.role))
    .map((m) => `${name}: Vulcan added ${m.name} (${(m as BuildingElementOpaque).area.toFixed(2)} m²), the outside wall above a lower slope, because an earlier version left it out. Check its fabric.`));
}

/**
 * A fitted roof, a part's too, that an earlier version saved otherwise than the fit draws it now is drawn again as the
 * fit draws it, with a line that says what was wrong:
 * - with a fault (`savedFaults`) where the fit now has none: an earlier ranking took a cut that is not sound;
 * - a part's roof that does not close against or run on into the house roof as the fit draws it now (`closesOtherwiseNow`),
 *   such as a bay roof saved before bay roofs were closed against the house roof.
 * A roof that offers Refit for another reason, or that its walls have left, keeps its planes: its own issue names it.
 */
function faultyRoof(c: RoofCause): boolean | undefined {
  const { state, keep, id, out, all, anchor, p, tag } = c;
  const offset = state.globalOrientationOffset;
  const name = tag.bundle_name ?? anchor.name;
  const refused = (problem: string) => `${ROOF_NOT_DRAWN}${name} again, so the roof keeps its saved planes. ${problem}`;
  if (roofOffItsWalls(anchor, all, state)) return;
  if (roofRefitOffered(anchor, all)) {
    const closing = closesOtherwiseNow(anchor, all);
    if (!closing) return;
    const drawn = refitOnOpen(state, keep, id, closing, out, refused, () => `Vulcan drew '${name}' again and closed it against the house roof.`);
    if (drawn && p.pitchChoice === undefined && closing.pitchChoice !== undefined) {
      // The pitch was a draw argument: with none chosen, the roof's pitch still follows the roof behind.
      const now = getHemieBundleMembers(Object.values(state.currentElements()), tag.bundle_id).find((m) => roofParameters(m))!;
      const { pitchChoice: _drawnAt, ...stored } = roofParameters(now)!;
      state.updateElementsBulk({ [now.id]: { extra_json: { ...now.extra_json, hemie_bundle: { ...getHemieBundle(now)!, parameters: stored } } } as Partial<Element> });
    }
    return drawn;
  }
  const view = roofPartFit(all, p, state, { anchor });
  if ('problem' in view || fitFaults(view.fit).length) return;
  const [was] = savedFaults(all, anchor, view.outline, p, view.fit, offset);
  if (was) return refitOnOpen(state, keep, id, p, out, refused, () => `Vulcan drew '${name}' again: an earlier version ${was.bent ? 'drew a plane that is not flat' : FAULT_WAS[was.kind]}.`);
}

/** What an earlier fit did, for each fault (`faultSaid` says it of the roof now). */
const FAULT_WAS: Record<RoofFault['kind'], string> = {
  gap: 'left part of the area inside its walls with no roof plane over it',
  overlap: 'drew two of its planes over the same area',
  past: 'ran a slope past the ridge',
  raised: 'drew the roof above an eaves wall',
  inside: 'dropped a slope to its eaves inside the house',
  gable: 'dropped a slope to its eaves on a gable wall',
  step: 'drew a step in the roof with no wall under it',
  plane: 'drew a plane that does not match the pitch of any wall',
  unread: 'drew a roof Vulcan cannot read',
  floor: 'drew the room floor in more than one piece',
};

/**
 * What the open fixes that fit a roof again give: a line per roof, the ones the fit refused, what left the model or its
 * roof, and each value off the roof that the draw changed (`updated`). `stops`: the run stops until the assessor places
 * it, and a save keeps it; any other loses its link when the model is saved.
 */
export interface OpenRefits {
  drawn: string[];
  updated: string[];
  problems: string[];
  removed: Element[];
  /** The ids of `removed` members a line of `drawn` names, so no other line lists their rows. */
  named: string[];
  unhosted: Array<{ e: Element; line: string; stops?: true }>;
}
const noRefits = (): OpenRefits => ({ drawn: [], updated: [], problems: [], removed: [], named: [], unhosted: [] });

/** What the refits left on no roof, once each: two can leave one element, or the later one place it again, so its last line, where nothing holds it now. */
export function leftUnhosted(unhosted: OpenRefits['unhosted'], now: Record<string, Element>): OpenRefits['unhosted'] {
  return [...new Map(unhosted.map((u) => [u.e.id, u])).values()].filter(({ e }) => {
    const on = now[e.id] as { parent_element?: string | null; host_element?: string | null } | undefined;
    return !!on && !on.parent_element && !on.host_element;
  });
}

/**
 * What a draw of the roof `bundle` changed off it, a line each: a wall's height where the room in the roof came over it
 * or left it (the floor zone, `floorZoneFollowPatches`), and the base of what stands on those walls.
 */
export function changedBesideRoof(before: Element[], now: Record<string, Element>, bundle: string, name: string): string[] {
  const members = getHemieBundleMembers(before, bundle);
  const [ids, names] = [new Set(members.map((m) => m.id)), new Set(members.map((m) => m.name))];
  const onRoof = (e: Element) => ids.has(e.id) || ids.has((e as { _pvHostRoofId?: string })._pvHostRoofId ?? '')
    || names.has(getDormerBundleMetadata(e)?.host_element_name ?? (e as { parent_element?: string | null }).parent_element ?? '');
  const elements = Object.values(now);
  const value = (e: Element, key: 'height' | 'base_height') => (e as unknown as Record<typeof key, unknown>)[key];
  return before.flatMap((e) => {
    const after = now[e.id];
    // A dormer is one line, on its front wall.
    if (!after || onRoof(e) || (e.extra_json?.dormer_bundle && !isDormerAnchorElement(e))) return [];
    const line = (key: 'height' | 'base_height', label: string, why: (up: boolean) => string) => {
      const [was, is] = [value(e, key), value(after, key)];
      return typeof was === 'number' && typeof is === 'number' && Math.abs(is - was) > 0.005
        ? [openNoticeLine({ what: `${getDormerBundleMetadata(e)?.bundle_name ?? e.name} ${label}`, before: `${roundToTwoDecimals(was)} m`, after: `${roundToTwoDecimals(is)} m`, why: why(is > was) })] : [];
    };
    return [
      ...(isWall(e) ? line('height', 'height', (up) => (up || isFloorZoneFace(after) || wallUnderFloorAbove(after, elements) ? `the room in ${name} covers ${up ? 'more' : 'less'} of it now` : `the room in ${name} no longer covers it`)) : []),
      ...line('base_height', 'base height', () => 'the height of the walls under it changed'),
    ];
  });
}

/**
 * The one way an open fix fits a saved roof again (`next`), with what stood on it: what the draw placed on no roof is
 * listed (`unhostedLines`). `line` is the fix's notice line, or a line for each value it puts back, read once the roof is drawn (its anchor can be another member then); a line for the loft cut at the
 * floors follows where the draw made it too (`loftFloorCutOnOpen`). `refused`: why the roof keeps its saved planes.
 * `keep` as for `roofPartsFromParametersOnOpen`. False when the fit refuses it.
 */
function refitOnOpen(state: HemieBundleStore, keep: () => () => void, id: string, next: RoofParameters, out: OpenRefits, refused: (problem: string) => string, line: (name: string, id: string) => string | string[]): boolean {
  const all = Object.values(state.currentElements());
  const anchor = state.currentElements()[id]!;
  const { bundle_id: bundle, bundle_name: named } = getHemieBundle(anchor)!;
  const name = named ?? anchor.name;
  const wasCut = cutAtFloor(getHemieBundleMembers(all, bundle));
  const back = keep();
  const model = written(state);
  const drawn = drawOnOpen(() => drawWithFollowers(model, next, model.elementsById[id], []));
  if ('problem' in drawn) {
    back();
    out.problems.push(refused(drawn.problem));
    return false;
  }
  const now = state.currentElements();
  out.removed.push(...all.filter((e) => !now[e.id]));
  const left = unhostedLines(state, all, drawn.unplaced ?? [], name, drawn.wallWindows);
  out.unhosted.push(...left.unhosted);
  out.problems.push(...left.problems);
  const own = line(name, drawn.anchorId);
  const cutToo = !wasCut && cutAtFloor(getHemieBundleMembers(Object.values(now), bundle)) && !own.includes(loftCutLine(name));
  out.updated.push(...(typeof own === 'string' ? [] : own), ...changedBesideRoof(all, now, bundle, name));
  out.drawn.push(...(typeof own === 'string' ? [own] : []), ...(cutToo ? [`Vulcan ${loftCutLine(name)}`] : []), ...(drawn.notes ?? []), ...redrawnLines(all, Object.values(now), bundle, name, out.named));
  return true;
}

/** Whether a roof's slopes over the loft are cut at the floors under them. */
const cutAtFloor = (members: Element[]): boolean => members.some((m) => roofRoleFloor(getHemieBundle(m)!.role) !== undefined);
const loftCutLine = (name: string): string => `cut each slope over the loft of ${name} where the floors under it meet, so the loft above each floor can take its own insulation. Each new slope keeps the values of the slope it was part of.`;

/** The sentences a refit adds where a roof drawn by a rule that gave walls in line one edge (`was`) now has an edge for each: read from the roof as drawn. */
function inLineSentences(state: HemieBundleStore, id: string, was: OutlineRule | null): string {
  if (!was?.joined && !was?.step) return '';
  const all = Object.values(state.currentElements());
  const outline = roofOutline(all, roofParameters(state.currentElements()[id]!)!) as StoreyOutline;
  return (outline.whole ?? []).flatMap((line) => {
    const walls = wallEdges(line).map((e) => e.wall);
    if (outline.edges.filter((e) => walls.includes(e.wall)).length < 2) return [];
    return [` ${walls.slice(0, -1).join(', ')} and ${walls[walls.length - 1]} are in line. Each now has its own edge type. An earlier version gave ${walls.length === 2 ? 'both' : 'them all'} the edge type of the longest wall.`];
  }).join('');
}

/**
 * A fitted roof an earlier editor saved over the flat roofs beside them (it fitted a roof over the
 * storey's whole outline): each is fitted again around them (`aroundFlatRoofs`), as the Roof tool
 * fits it now, with one notice line each naming the flat roofs its saved outline covered. One the fit
 * refuses, or that would cover one outline with another roof, keeps its planes, and the line says why.
 * `keep` as for `roofPartsFromParametersOnOpen`.
 */
function flatsRoof(c: RoofCause, reported: Set<string>): boolean | undefined {
  const { state, keep, id, out, all, anchor, p } = c;
  const rule = savedRule(all, p);
  const rest = outlineAsFitted(all, p);
  const tallest = onTallestWall(all, p, rest);
  if (reported.has(id) || !rule?.flats || (!tallest && outlineMoved(rest, p))) return;
  const covered = flatRoofsOver(all, p.level).filter((f) => ringsOf(clipOr(() => robustClipping('intersection', asPolygon(p.outline!), asPolygon(f.coordinates)), () => []))
    .some((r) => planAreaOf(r) > 1e-3)).map((e) => e.name);
  const fitted = aroundFlatRoofs(all, anchor);
  if ('blocked' in fitted) {
    out.problems.push(fitted.blocked);
    fitted.others.forEach((other) => reported.add(other));
    return;
  }
  return refitOnOpen(state, keep, id, fitted, out, (problem) => `${ROOF_NOT_DRAWN}${getHemieBundle(anchor)!.bundle_name ?? anchor.name} around ${covered.join(' and ')}, so the roof keeps its saved planes. ${problem}`, (name, now) => {
    // Its eaves move too when the earlier editor put them on the tallest wall (`onTallestWall`).
    const eaves = tallest ? [`, on the walls most of its outline stands on, at ${roofParameters(state.currentElements()[now]!)!.eaves} m`, `, to its tallest wall, at ${p.eaves} m`] : ['', ''];
    return `Opening the model fitted ${name} again around ${covered.join(' and ')}${eaves[0]}: an earlier version fitted the roof over ${covered.length === 1 ? 'the flat roof' : 'the flat roofs'} too${eaves[1]}.${inLineSentences(state, now, rule)}`;
  });
}

/**
 * A fitted roof an earlier editor saved with edge types written before a wall under them became a
 * party wall or met the storey above (it kept them, so the Shape field read another shape): each,
 * with its corners in place, takes the shape picked on its outline now (`edgesAfterKindChange`) and
 * is drawn again, with one notice line naming the roof, its shape and the walls. One the fit refuses
 * keeps its planes, and the line says why. `keep` as for `roofPartsFromParametersOnOpen`.
 */
function edgeKindsRoof(c: RoofCause): boolean | undefined {
  const { state, keep, id, out, all, anchor, p, tag } = c;
  const cut = roofOutline(all, p);
  // Eaves still on the tallest wall: `tallestWallEavesOnOpen` could not fit it again, so it keeps its saved planes and edges, for Refit.
  if (outlineMoved(cut, p)) return;
  const walls = namedFixed(cut as StoreyOutline, p);
  if (!walls.length) return;
  // Names that read as the same shape, or under planes drawn with those edges fixed (the address
  // estimate names its party walls): the names change nothing drawn, so they go with no notice.
  const copy = trial(state);
  const tried = staleNamedFixed(cut as StoreyOutline, p).length ? drawOnOpen(() => drawWithFollowers(copy, p, copy.elementsById[id], [])) : null;
  if (!tried || (!('problem' in tried) && matchedPlanes(getHemieBundleMembers(all, tag.bundle_id), getHemieBundleMembers(Object.values(copy.elementsById), tag.bundle_id)))) {
    state.updateElementsBulk({ [id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, edges: withoutNamedFixed(cut as StoreyOutline, p) } } } } as Partial<Element> });
    return;
  }
  const name = tag.bundle_name ?? anchor.name;
  const changed = walls.map((e) => (e.fixed === 'party' ? `${e.wall} became a party wall` : `the storey above was drawn over ${e.wall}`)).join(' and ');
  const refused = (problem: string) => `Vulcan could not fit ${name} again after ${changed}. The roof keeps its saved planes. ${problem}`;
  const view = roofPartFit(all, p, state, { anchor });
  const edges = 'fit' in view ? edgesAfterKindChange(view.outline, p, view.fit) : null;
  if (!('fit' in view) || !edges) {
    if ('problem' in view) out.problems.push(refused(view.problem));
    return !('problem' in view);
  }
  return refitOnOpen(state, keep, id, { ...p, edges, outline: undefined }, out, refused, () => {
    const shape = roofShapeLabel(view.outline, roofShape(view.outline, { ...p, edges }, true));
    return `Opening the model fitted ${name} again: ${shape}. An earlier version did not fit it again when ${changed}.`;
  });
}

/** The lowest base (m) of the slopes of a roof part that rise from the wall named `wall` (`slope:<wall>` roles); none without one. */
function slopeBaseOn(elements: Element[], anchor: Element, wall: string): number | undefined {
  const bases = getHemieBundleMembers(elements, getHemieBundle(anchor)!.bundle_id).flatMap((m) => {
    const role = getHemieBundle(m)!.role ?? '';
    const base = (m as { base_height?: unknown }).base_height;
    return role.startsWith('slope:') && !role.includes(':upper') && roofRoleWall(role) === wall && typeof base === 'number' ? [base] : [];
  });
  return bases.length ? Math.min(...bases) : undefined;
}

/** How far a wall's top may be off the eaves of its fitted roof (`wallOffEaves`). */
const EAVES_TOL_M = 0.05;

/**
 * A wall of a storey whose fitted roof sits on most of its walls (`eavesOf`) whose top is off that
 * roof's eaves by more than `EAVES_TOL_M`; under a house roof saved as drawn, its eaves are the base of
 * its slope from that wall (`slopeBaseOn`), as drawn: its message, the height that meets the eaves (null when its
 * base is at or above them: the base is what moves), and whether the wall stands above them. The run
 * counts the wall to its top, so a wall above the eaves counts a strip the roof covers too
 * (validateElement stops the run, with the fix `eaves_height` when there is a height), and one below
 * them leaves a gap (a warning). Not a wall the storey above stands on (the roof abuts it), a shaped
 * wall, or the walls under a room in the roof (Vulcan sets those a floor zone apart). Null for any other wall.
 */
export function wallOffEaves(wall: Element, elements: Element[]): { message: string; height: number | null; above: boolean } | null {
  const { base_height: base, height } = wall as { base_height?: unknown; height?: unknown };
  if (!isWall(wall) || getHemieBundle(wall) || wall.extra_json?.geometry_face !== undefined || typeof base !== 'number' || typeof height !== 'number') return null;
  const z = level(wall);
  const along = (a: P, b: P, e: Element) => wallsAlong(a, b, [e]).length > 0;
  // The house roofs fitted to their walls, and those saved as drawn (the assessor edited their planes).
  const drawn = elements.filter((e) => getHemieBundle(e)?.kind === 'roof' && !!roofParameters(e)?.outline && roofParameters(e)!.drawn && !roofParameters(e)!.part);
  for (const anchor of [...fittedRoofAnchors(elements), ...drawn]) {
    const p = roofParameters(anchor)!;
    if (p.level !== z || p.use === 'room' || (!p.drawn && typeof p.eaves !== 'number') || !p.outline) continue;
    const ring = p.outline;
    const edge = ring.findIndex((a, i) => along(a, ring[(i + 1) % ring.length]!, wall));
    // A roof that no longer fits offers Refit (`roofRefitOffered`): the walls are not off its eaves. So every
    // fitted roof this wall is under has the eaves of the one storey outline the wall is on: the first answers.
    if (edge < 0 || (!p.drawn && outlineMoved(roofOutline(elements, p), p))) continue;
    // A drawn roof's eaves over the wall are its slope's from that wall, as drawn: the base of its lowest plane.
    const eaves = p.drawn ? slopeBaseOn(elements, anchor, wall.name) : p.eaves;
    if (eaves === undefined) continue;
    const [a, b] = [ring[edge]!, ring[(edge + 1) % ring.length]!];
    if (elements.some((e) => isWall(e) && level(e) === z + 1 && along(a, b, e))) return null;
    const gap = roundToTwoDecimals(base + height - eaves);
    if (Math.abs(gap) <= EAVES_TOL_M) return null;
    const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
    const meets = roundToTwoDecimals(eaves - base);
    // The wall's base is at or above the eaves: no height meets them; its base moves (the wall-below fix's words).
    if (meets <= 0) return { message: `The base of this wall is above the eaves of ${name}. Set the base below ${roundToTwoDecimals(eaves)} m.`, height: null, above: true };
    return { message: `This wall stands ${Math.abs(gap)} m ${gap > 0 ? 'above' : 'below'} the eaves of ${name}. Set the wall height to ${meets} m.`, height: meets, above: gap > 0 };
  }
  return null;
}

/**
 * The roof's saved eaves are the tallest of the walls under `cut`, the rule before 15 December 2026, and
 * not the eaves `cut` gives: `tallestWallEavesOnOpen` fits it again, and the flat-roof fix compares its
 * outline without its eaves (that fix skips a roof whose outline the flat roof moves). Other saved
 * eaves (a room an earlier release lowered) still count.
 */
function onTallestWall(all: Element[], p: RoofParameters, cut: StoreyOutline | null | OutlineProblem): boolean {
  if (!cut || 'problem' in cut || typeof p.eaves !== 'number' || Math.abs(cut.eaves - p.eaves) <= 0.005) return false;
  return Math.abs(tallestEaves(eavesWallTops(all.filter((e) => isWall(e) && level(e) === p.level), cut.edges)) - p.eaves) <= 0.005;
}

/** What a draw left on no roof, for the open's report: each with its line for the save's warning; a panel is linked by its place only, so the open says to place it again. */
function unhostedLines(state: HemieBundleStore, elements: Element[], unplaced: string[], roof: string, wallWindows: WallWindowLeft[] = []): Pick<OpenRefits, 'unhosted'> & { problems: string[] } {
  const left = elements.filter((e) => unplaced.includes(getDormerBundleMetadata(e)?.bundle_name ?? e.name));
  return {
    unhosted: left.filter((e) => e.type !== 'OnSiteGeneration').map((e) => {
      // A dormer is named by its front wall, the one member that names its slope, with its own fix (`dormerNotPlacedLine`).
      if (isDormerAnchorElement(e)) return { e, stops: true, line: dormerNotPlacedLine(state.currentElements(), e, state.globalOrientationOffset, state.floors) };
      const on = e as { parent_element?: string | null; host_element?: string | null };
      const before = on.parent_element ?? on.host_element ?? roof;
      // A window the draw left out of its wall (`wallMemberAfter`), and a roof window on no slope, stop the run (`validateElement`): neither is left out.
      const inWall = wallWindows.find((w) => w.name === e.name);
      // A roof window drawn again at its size where the slope under it has no room (`onSlope`).
      if (inWall && e.coordinates.length >= 3) {
        return { e, stops: true, line: `${openNoticeToCheck({ what: e.name, value: before, action: 'make it smaller or move it, then choose its slope in On', why: 'the roof has no room for it now' })}. The run stops until the roof window is on a roof slope.` };
      }
      if (inWall) {
        return { e, stops: true, line: inWall.left === 'full'
          ? `${openNoticeToCheck({ what: e.name, value: before, action: 'make it smaller or move it, then choose its wall in On', why: `${before} has no room for it now` })}. The run stops until the window is in a wall.`
          : `${openNoticeToCheck({ what: e.name, value: before, action: 'choose a wall for it in On', why: `${roof} has no ${before} now` })}. The run stops until the window is in a wall.` };
      }
      if (e.type === 'BuildingElementTransparent') return { e, stops: true, line: `${openNoticeToCheck({ what: `${e.name} roof`, value: before, action: 'move it onto a roof', why: `no plane of ${roof} is under it now` })}. The run stops until the window is on a roof.` };
      return { e, line: openNoticeLeftOut({ what: `${e.name} roof`, before, why: `no plane of ${roof} is under it now` }) };
    }),
    problems: left.filter((e) => e.type === 'OnSiteGeneration').map((e) => `Vulcan could not place ${e.name} on ${roof}. Place it again.`),
  };
}

/** How far (m) a drawn roof may be from the saved one with no notice: the notice's own rounding. */
const SAME_ROOF_M = 0.01;
/** How far (m) a width, height or area saved to the centimetre may be from another and be the same: `SAME_ROOF_M`. */
const SAME_SIZE_M = SAME_ROOF_M + 1e-9;
/** How far (°) a pitch saved to the 0.01° may be from another and be the same. */
const SAVED_PITCH_DEG = 0.01 + 1e-9;
/**
 * Whether two drawings of a roof are one roof as HEM reads it: each member over the same plan as one of the other, with
 * the same role, type, fabric and pitch, the same width, height and area to the centimetre they are saved to, and a
 * slope facing the same way (`samePlaneAs`). A roof cut into other pieces, or a piece that takes another role, is not.
 */
export function sameRoof(before: Element[], now: Element[]): boolean {
  const n = (m: Element, k: string) => (m as unknown as Record<string, number | undefined>)[k];
  const like = (x: Element, y: Element) => getHemieBundle(x)!.role === getHemieBundle(y)!.role && x.type === y.type
    && authoredKey(x) === authoredKey(y) && n(x, 'pitch') === n(y, 'pitch') && samePlaneAs(x, y)
    && ['width', 'area'].every((k) => (n(x, k) === undefined || n(y, k) === undefined ? n(x, k) === n(y, k) : Math.abs(n(x, k)! - n(y, k)!) <= SAME_SIZE_M));
  const pairs = planePairs(before, now, SAME_ROOF_M);
  return before.length === now.length && pairs.length === before.length && pairs.every(([x, y]) => like(x, y));
}

/**
 * A line for each value HEM reads that a roof drawn again changed on a member over the same plan: the way a slope faces
 * (`FOOT_FACES_DEG`), its width and its height (to the centimetre they are saved to), and the way a wall faces
 * (`wallFacesDeg`). A slope's saved size that is its outline's sized the way it faces (`deriveSlopedElementDimensions`) an
 * earlier fit drew on another outline; one sized from its first edge, an earlier draw took from that edge. A size neither
 * gives was edited by hand: the notice's heading says so, with no line of its own.
 */
function resizedLines(before: Element[], now: Element[], bundleId: string, offset: number): string[] {
  const n = (e: Element, k: 'orientation360' | 'width' | 'height') => (e as Partial<Record<typeof k, number>>)[k];
  // The saved value as a version drew it: sized the way the slope faces, or from its first edge; null where neither (an
  // edit by hand, which the notice's heading names).
  const why = (x: Element, k: 'width' | 'height') => {
    const sized = (axis: 'orientation' | undefined) => {
      const { [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: _, ...rest } = (x.extra_json ?? {}) as Record<string, unknown>;
      const v = deriveSlopedElementDimensions({ ...x, extra_json: axis ? { ...rest, [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: axis } : rest } as Element, offset)?.[k];
      return v !== undefined && Math.abs(v - n(x, k)!) <= SAME_SIZE_M;
    };
    return sized('orientation') ? 'an earlier version fitted the roof another way'
      : sized(undefined) ? 'an earlier version took it from one edge of the slope, not from the way the slope faces' : null;
  };
  // A wall that faces the other way (within `FLIP_DEG` of 180°) was drawn the other way along its line; else it turned.
  const wallWhy = (was: number, is: number) => {
    const turn = Math.abs(shortestSignedCompassDeltaDeg(was, is));
    return 180 - turn <= FLIP_DEG ? 'an earlier version drew the wall the other way along its line' : `an earlier version drew the wall facing ${roundToTwoDecimals(turn)}° another way`;
  };
  return planePairs(getHemieBundleMembers(before, bundleId), getHemieBundleMembers(now, bundleId), SAME_ROOF_M)
    .flatMap(([x, y]) => {
      const slope = (x as { pitch?: number }).pitch! > 0 && x.coordinates.length >= 3;
      return [
        ...(n(x, 'orientation360') !== undefined && n(y, 'orientation360') !== undefined && !facesAlike(x, y)
          ? [openNoticeLine({ what: `${y.name} orientation`, before: `${n(x, 'orientation360')}°`, after: `${n(y, 'orientation360')}°`, why: slope ? 'an earlier version took it from one edge of the slope, not from the way the slope faces' : wallWhy(n(x, 'orientation360')!, n(y, 'orientation360')!) })] : []),
        ...(!slope ? [] : (['width', 'height'] as const).filter((k) => n(x, k) !== undefined && n(y, k) !== undefined && Math.abs(n(x, k)! - n(y, k)!) > SAME_SIZE_M)
          .flatMap((k) => { const reason = why(x, k); return reason ? [openNoticeLine({ what: `${y.name} ${k}`, before: `${n(x, k)} m`, after: `${n(y, k)} m`, why: reason })] : []; })),
      ];
    });
}

/** What a roof drawn again on open moved to another of its planes (`movedHostLines`, `joinedFabricLines`): every open refit lists them. `named` takes the ids of the gone members a line names. */
const redrawnLines = (before: Element[], now: Element[], bundleId: string, roof: string, named: string[]): string[] =>
  [...movedHostLines(before, now, bundleId, roof), ...joinedFabricLines(before, now, bundleId, roof, named)];

const PLANE_LABEL = { slope: 'slope', void: 'void slope', over: 'slope over ceiling', loft: 'slope over the loft' } as const;

/**
 * What Vulcan names a roof plane, after the roof's name: its wall, its kind and the floor it is over. A part's walls
 * are named after it: "Conservatory 1 roof front slope", not "… Conservatory 1 front slope".
 */
function roofPlaneLabel({ kind, wall, upper, floor, flat }: { kind: keyof typeof PLANE_LABEL; wall: string; upper: boolean; floor?: string; flat: boolean }, partName?: string): string {
  const shown = partName && wall.startsWith(`${partName} `) ? wall.slice(partName.length + 1) : wall;
  return `${shown}${upper ? ' upper' : ''} ${flat ? 'flat' : PLANE_LABEL[kind]}${floor ? ` above ${floor}` : ''}`;
}

/**
 * Whether `m`'s name is one Vulcan gives a plane of its role in roof `roof` (`roofPlaneLabel`, numbered from 2 where
 * the name is taken; a pane its slope's name and "glazing"), not one the user typed. `partName`: the roof's part.
 */
function vulcanPlaneName(m: Element, roof: string, partName?: string): boolean {
  const parsed = parseRoofRole(getHemieBundle(m)!.role.replace(/:gone:.*$/, ''));
  const kind = parsed?.kind === 'glazing' ? 'slope' : parsed?.kind;
  if (!parsed || !kind || !(kind in PLANE_LABEL)) return false;
  const [placed, floor] = parsed.rest.replace(/:\d+$/, '').split(ROLE_FLOOR) as [string, string | undefined];
  const upper = placed.endsWith(':upper');
  const wall = upper ? placed.slice(0, -':upper'.length) : placed;
  // The name with and without a number Vulcan adds at its end (a floor's own name can end in one), and a pane's less
  // " glazing".
  const forms = (name: string) => [name, name.replace(/ \d+$/, '')];
  const bases = parsed.kind === 'glazing'
    ? forms(m.name).flatMap((name) => (name.endsWith(' glazing') ? forms(name.slice(0, -' glazing'.length)) : []))
    : forms(m.name);
  return [false, true].some((flat) => bases.includes(`${roof} ${roofPlaneLabel({ kind: kind as keyof typeof PLANE_LABEL, wall, upper, floor, flat }, partName)}`));
}

/**
 * A line for each plane the draw joined to another: the plane it is part of keeps its own fabric. A plane with the
 * same fabric gets one only where the user typed its name (`vulcanPlaneName`), which goes. A wall the draw takes
 * or plane the draw takes out with no plane over it gets one where no member of its kind left has its fabric.
 */
function joinedFabricLines(before: Element[], now: Element[], bundleId: string, roof: string, named: string[]): string[] {
  const members = getHemieBundleMembers(now, bundleId);
  const set = authoredKey;
  const anchor = getHemieBundleMembers(before, bundleId).find((m) => roofParameters(m));
  const part = anchor && roofParameters(anchor)?.part ? roof.replace(/ roof$/, '') : undefined;
  const uValue = (m: Element) => {
    const u = elementFabricU(m as never);
    return u === undefined ? undefined : `U-value ${roundToTwoDecimals(u)} W/m²K`;
  };
  const lines = (m: Element): string[] => {
    const into = m.coordinates.length === 2 ? undefined : members.find((e) => e.type === m.type && liesOver(m.coordinates, e.coordinates));
    if (!into) {
      // A member gone with no plane over it: its fabric is kept where another of its kind has it. One with no fabric the
      // user set (Vulcan's own, its fabric the default: `authoredFields` holds its type only) has nothing to leave out.
      if (!Object.keys(authoredFields(m).extra_json as Record<string, unknown>).length) return [];
      const group = roofMemberGroup(getHemieBundle(m)!.role);
      const kept = members.some((e) => e.type === m.type && roofMemberGroup(getHemieBundle(e)!.role) === group && set(e) === set(m));
      return kept ? [] : [openNoticeLeftOut({ what: `The fabric of ${m.name}`, before: uValue(m), why: `${roof} has no ${m.coordinates.length === 2 ? 'wall' : 'plane'} there now` })];
    }
    if (set(into) === set(m) && vulcanPlaneName(m, roof, part)) return [];
    if (set(into) === set(m)) return [`${m.name} is part of ${into.name} now, and its name is not kept.`];
    return [openNoticeLeftOut({ what: `The fabric of ${m.name}`, before: uValue(m), why: `it is part of ${into.name} now`, fix: `Check the fabric of ${into.name}` })];
  };
  return getHemieBundleMembers(before, bundleId).filter((m) => !members.some((e) => e.id === m.id)).flatMap((m) => {
    const said = lines(m);
    if (said.length) named.push(m.id);
    return said;
  });
}

/** A line for each roof window, dormer, panel and other item on the roof that the draw put on another of its planes (a plane keeps its element, `withRolesInPlace`). */
function movedHostLines(before: Element[], now: Element[], bundleId: string, roof: string): string[] {
  const hosts = (elements: Element[]) => {
    const planes = getHemieBundleMembers(elements, bundleId);
    return new Map(elements.flatMap((e) => {
      if (getHemieBundle(e)) return [];
      const on = e as { parent_element?: string | null; host_element?: string | null; _pvHostRoofId?: string };
      const dormer = getDormerBundleMetadata(e);
      const names = [dormer?.host_element_name, on.parent_element, on.host_element];
      const plane = planes.find((m) => names.includes(m.name) || m.id === on._pvHostRoofId);
      return plane ? [[e.id, { item: dormer?.bundle_name ?? e.name, name: plane.name, plane: plane.id }] as const] : [];
    }));
  };
  const after = hosts(now);
  return [...new Set([...hosts(before)].flatMap(([id, was]) => {
    const is = after.get(id);
    return is && is.plane !== was.plane ? [openNoticeLine({ what: `The plane of ${was.item}`, before: was.name, after: is.name, why: `that is the plane of ${roof} under it now` })] : [];
  }))];
}

/** The roof parameters that say where a roof is and what it was fitted to, and the room under it: a roof drawn over another part of the storey keeps all the others. */
const PLACED_PARAMETERS = ['level', 'at', 'part', 'outline', 'eaves', 'drawn', 'junction', 'memberFabric',
  'roomWalls', 'roomWidth', 'roomLength', 'roomPosition', 'roomWing', 'roomArm', 'roomAt', 'roomFloor', 'maxCeilingHeight', 'ceilingWidth', 'kneeWallHeight'] as const satisfies ReadonlyArray<keyof RoofParameters>;

/**
 * Fitted roofs an earlier editor saved over a whole storey whose walls stand at two heights (a lower
 * extension): it fitted one roof over both parts. Each is fitted again over the part its point is in,
 * and a roof with its other parameters, its members' fabric and the names typed on them (`DrawnOutOf`)
 * is drawn over each other part its saved outline covered, as the Roof tool fits them now
 * (`wallTopRegions`): the lower part's roof runs on into the taller part's. A roof window, dormer,
 * fan or panel goes to the roof now under it. One line each, with the new roofs' names. Only a roof
 * whose saved outline is those parts together. A room in the roof stays on its own part. A roof the
 * fit refuses, or whose outline moved too, keeps its planes, and the line says what to do.
 * `keep` as for `roofPartsFromParametersOnOpen`.
 */
export function storeyPartRoofsOnOpen(
  state: HemieBundleStore,
  keep: () => () => void,
): OpenRefits {
  const out = noRefits();
  for (const { id } of fittedRoofAnchors(Object.values(state.currentElements()))) {
    const all = Object.values(state.currentElements());
    const anchor = state.currentElements()[id]!;
    const p = roofParameters(anchor)!;
    // The rule the roof was saved under: a step it merged then is no new part (`straightenedJogRoofsOnOpen`).
    const cut = p.part ? roofOutline(all, p) : storeyOutline(all, p.level, p.at, { step: true, corner: true, jog: true });
    if (!cut || 'problem' in cut || !outlineMoved(cut, { ...p, eaves: undefined })) continue;
    const own = cut.edges.map((e) => e.a);
    const saved = p.outline!;
    // The other parts of the storey the saved outline covers: each wall height's own.
    const cuts: ZoneCuts = { failed: false };
    const rest = clipOr(() => (wallTopRegions(all, p.level, storeyRings(all, p.level + 1, cuts)) ?? []).filter(({ ring }) => {
      const inSaved = ringsOf(robustClipping('intersection', asPolygon(saved), asPolygon(ring))).reduce((sum, r) => sum + planAreaOf(r), 0);
      return !isPointInPolygon2D(pointInsidePolygon(ring), own) && 2 * inSaved > planAreaOf(ring);
    }), () => []);
    if (!rest.length) continue;
    const others = rest.map(({ ring }) => {
      const at = pointInsidePolygon(ring);
      const target = roofToolTarget(all, p.level, at);
      return target && !('problem' in target) && !target.taken && target.level === p.level ? { at, outline: target.outline } : null;
    });
    const tag = getHemieBundle(anchor)!;
    const name = tag.bundle_name ?? anchor.name;
    const notDrawn = `${ROOF_NOT_DRAWN}${name} over each part of its storey, so the roof keeps its saved planes. Refit ${name}. Then click the Roof tool on each part of the storey that has no roof.`;
    const parts = [own, ...others.map((o) => o?.outline.edges.map((e) => e.a) ?? [])];
    // Corners stored to the centimetre move an outline's edges by up to that.
    const rounding = 0.05 + 0.01 * saved.reduce((sum, a, i) => sum + dist(a, saved[(i + 1) % saved.length]!), 0);
    if (others.some((o) => !o) || Math.abs(parts.reduce((sum, r) => sum + planAreaOf(r), 0) - planAreaOf(saved)) > rounding) {
      out.problems.push(notDrawn);
      continue;
    }
    const members = getHemieBundleMembers(all, tag.bundle_id);
    const steepest = (es: Element[]) => Math.max(...es.filter((e) => e.coordinates.length > 2).map((e) => (e as { pitch?: number }).pitch ?? 0));
    const was = steepest(members);
    const back = keep();
    const view = written(state);
    const kept = Object.fromEntries(Object.entries(p).filter(([key]) => !(PLACED_PARAMETERS as readonly string[]).includes(key))) as Partial<RoofParameters>;
    if (kept.use === 'room') delete kept.use;
    const notes: string[] = [];
    const names: string[] = [];
    let unplaced: string[] = [];
    let wallWindows: WallWindowLeft[] = [];
    // One old edge over two walls in line (the house's and the extension's) is an edge of each part now:
    // each part's edge takes what the user set on the old one.
    const storeyWalls = all.filter((e) => isWall(e) && level(e) === p.level);
    const wallOf = new Map(p.outline!.flatMap((a, i) => {
      const [edge, ...inLine] = wallsAlong(a, p.outline![(i + 1) % p.outline!.length]!, storeyWalls).map((w) => w.name);
      return inLine.map((w) => [w, edge!] as const);
    }));
    const byWall = <T>(set: Record<string, T> | undefined, outline: StoreyOutline): Record<string, T> | undefined => set && Object.fromEntries(outline.edges.flatMap((e) => {
      const value = set[e.wall] ?? set[wallOf.get(e.wall) ?? ''];
      return value === undefined || e.fixed ? [] : [[e.wall, value]];
    }));
    const onEdges = (outline: StoreyOutline) => ({ edges: byWall(p.edges, outline), edgePitch: byWall(p.edgePitch, outline) });
    const draw = (parameters: RoofParameters, its?: Element): string | null => {
      const outOf = its ? undefined : { members, wallOf, stem: name, unplaced: all.filter((e) => unplaced.includes(getDormerBundleMetadata(e)?.bundle_name ?? e.name)) };
      const drawn = drawOnOpen(() => drawWithFollowers(view, parameters, its, [], outOf));
      if ('problem' in drawn) return drawn.problem;
      unplaced = drawn.unplaced ?? [];
      wallWindows = drawn.wallWindows ?? [];
      notes.push(...(drawn.notes ?? []));
      if (!its) names.push(getHemieBundle(view.elementsById[drawn.anchorId])!.bundle_name!);
      return null;
    };
    let problem = draw({ ...p, ...onEdges(cut), outline: undefined, eaves: undefined }, view.elementsById[id]);
    for (const o of others) problem ??= draw({ ...kept, ...onEdges(o!.outline), level: p.level, at: o!.at });
    if (problem) {
      back();
      out.problems.push(notDrawn);
      continue;
    }
    out.removed.push(...all.filter((e) => !state.currentElements()[e.id]));
    // A lower roof stays below the one behind it, so its default pitch can be another.
    const other = fittedRoofAnchors(Object.values(state.currentElements())).flatMap((a) => {
      const { bundle_id, bundle_name } = getHemieBundle(a)!;
      const pitch = steepest(getHemieBundleMembers(Object.values(state.currentElements()), bundle_id));
      return names.includes(bundle_name!) && Math.abs(pitch - was) > 0.5 ? [` ${bundle_name} has a pitch of ${Math.round(pitch)}°. The saved roof had ${Math.round(was)}°.`] : [];
    });
    const left = unhostedLines(state, all, unplaced, [name, ...names].join(' or '), wallWindows);
    out.unhosted.push(...left.unhosted);
    out.problems.push(...left.problems);
    out.drawn.push(`Opening the model fitted ${name} again over one part of its storey, and drew ${names.join(' and ')} over the ${names.length > 1 ? 'other parts' : 'other part'}: an earlier version fitted one roof over walls of two heights.${other.join('')}`, ...notes);
  }
  return out;
}

/**
 * A fitted roof whose saved outline is an earlier rule's that `due` picks (`savedRule`): each is fitted again with what
 * the user set on its edges, with one notice line. It gives the cause (`why`), any change in the count of its slopes or
 * gables, its eaves, each area the fit changed, the room's floor area, and the walls in line that each have their own
 * edge now. A roof whose outline moved for another reason offers Refit (`roofRefitOffered`). One the fit refuses keeps
 * its planes, and the line (`refused`) says why.
 */
function earlierOutlineRoof(c: RoofCause, due: (all: Element[], p: RoofParameters, rule: OutlineRule) => boolean, why: string, refused: string): boolean | undefined {
  const { state, keep, id, out, all, anchor, p } = c;
  const floorOf = (bundleId: string) => roofPartSpaces(Object.values(state.currentElements())).find((r) => r.bundleId === bundleId)?.floorArea;
  const shape = (bundleId: string) => {
    const members = getHemieBundleMembers(Object.values(state.currentElements()), bundleId);
    return { slopes: members.filter((m) => m.type !== 'BuildingElementTransparent' && m.coordinates.length >= 3).length, gables: members.filter((m) => parseRoofRole(getHemieBundle(m)!.role)?.kind === 'gable').length };
  };
  const rule = savedRule(all, p);
  if (!rule || rule.flats || !due(all, p, rule)) return;
  const { bundle_id: bundle, bundle_name: named } = getHemieBundle(anchor)!;
  const [areas, floor, before] = [roofAreas(state.currentElements(), bundle), floorOf(bundle), shape(bundle)];
  const junction = p.junction === undefined ? {} : { junction: savedJunction(state, state.currentElements(), anchor, p) };
  return refitOnOpen(state, keep, id, { ...p, ...junction, outline: undefined, eaves: undefined }, out, (problem) => `Vulcan could not fit ${named ?? anchor.name} again ${refused}. The roof keeps its saved planes. ${problem}`, (name, now) => {
    const [floorNow, after, eaves] = [floorOf(bundle), shape(bundle), roofParameters(state.currentElements()[now]!)!.eaves];
    const shapeLine = (['slopes', 'gables'] as const).flatMap((kind) => (before[kind] !== after[kind] ? [` It now has ${after[kind]} ${after[kind] === 1 ? kind.slice(0, -1) : kind}, not ${before[kind]}.`] : [])).join('');
    const eavesLine = p.eaves !== undefined && eaves !== undefined && Math.abs(eaves - p.eaves) > 0.005 ? ` Its eaves changed from ${p.eaves} m to ${eaves} m.` : '';
    const floorLine = floor !== undefined && floorNow !== undefined && Math.abs(floorNow - floor) >= 0.01 ? ` The room's floor area changed from ${roundToTwoDecimals(floor)} m² to ${roundToTwoDecimals(floorNow)} m².` : '';
    return `Opening the model fitted ${name} again${why}.${shapeLine}${eavesLine}${changedAreas(areas, roofAreas(state.currentElements(), bundle))}${floorLine}${inLineSentences(state, now, rule)}`;
  });
}

type EarlierOutline = [due: (all: Element[], p: RoofParameters, rule: OutlineRule) => boolean, why: string, refused: string];
/**
 * Fitted roofs an earlier editor saved over a step in their walls under `SHORT_EDGE_M`: it drew every
 * such step onto the line of the wall before it (`simplify`), the shorter wall's as often as not, so a
 * roof stopped short of a wall or ran on past one. A roof is fitted again only where a step moved its
 * outline (`earlierOutlineRoof`; the longer wall names the edge before and after, so what the user set on it holds).
 */
const JOG_REDRAW: EarlierOutline = [(_all, _p, rule) => !!rule.step, ` at each step under ${SHORT_EDGE_M} m in its walls: an earlier version put the roof's edge on the line before the step`, `at each step under ${SHORT_EDGE_M} m in its walls`];
/**
 * Fitted roofs an earlier editor saved over a step under `SHORT_EDGE_M` between parallel walls whose longer wall is the
 * outer: it put the step on that wall's line, so the roof reached past the shorter wall (`roofExtendsPastWalls`); or
 * across a wall `SHORT_EDGE_M` long that floating point gave as just under it. Each is fitted again on the walls
 * (`earlierOutlineRoof`). A roof saved by a rule before writer 27 is fitted again by that cause.
 */
const JOG_PAST_WALLS_REDRAW: EarlierOutline = [(_all, _p, rule) => !!rule.jog && !rule.corner, `: an earlier version drew the roof past a wall at a step under ${SHORT_EDGE_M} m, or across a wall ${SHORT_EDGE_M} m long`, `on its walls at each step under ${SHORT_EDGE_M} m and each wall ${SHORT_EDGE_M} m long`];
/**
 * Fitted roofs an earlier editor saved across a wall under `SHORT_EDGE_M` whose neighbours meet off the walls: it took
 * their corner wherever it landed (`simplify`), so the outline ran off the walls (a slope rose over the roof beside it,
 * or the roof reached past the walls). Each is fitted again with the short wall kept (`earlierOutlineRoof`). A roof saved by an earlier rule that
 * has its own cause (a step, walls in line, flat roofs) is fitted again by that cause, on today's rule.
 */
const SHORT_WALL_REDRAW: EarlierOutline = [(_all, _p, rule) => !!rule.corner && !rule.step && !rule.joined, `: an earlier version drew the roof across a wall shorter than ${SHORT_EDGE_M} m and moved a corner of the roof away from the walls`, `with each wall shorter than ${SHORT_EDGE_M} m as drawn`];
/**
 * Fitted roofs an earlier editor saved with one edge over walls in line whose types differ
 * (`splitInLine`): the longest wall's type was drawn over them all, so the eaves the address estimate
 * sets on an extension in line with a party wall were not drawn. Each is fitted again with the type
 * set on each wall (`earlierOutlineRoof`). A roof whose walls in line agree, or are under one
 * wing (`inOwnWings`), does not change. A roof whose eaves are off its walls offers Refit (`roofRefitOffered`).
 */
const IN_LINE_REDRAW: EarlierOutline = [(all, p, rule) => !!rule.joined && !outlineMoved(outlineAsFitted(all, p), p), '', 'over its walls in line'];

/**
 * Fitted house roofs an earlier editor saved with each slope over the loft whole over two floors or
 * more: the draw now cuts it where the floors under it meet (`piecesAtFloors`), so each floor's
 * building part takes its own loft insulation. Each such roof is drawn again, and each new slope
 * takes what the user set on the slope it was part of (`acrossFloorCut`), so no value changes. One
 * line each, with each area the draw changed. Also a set-in room within `ROOM_ROUNDING_M` of its
 * full width that an earlier draw drew set in (its knee walls and void strips a few centimetres in):
 * it is drawn as wide as the storey, with common walls (`setInAsWide`), and its Width stays as typed.
 * A roof that offers Refit, or one the fit refuses, keeps its planes. `keep` as for
 * `roofPartsFromParametersOnOpen`.
 */
function loftCutRoof(c: RoofCause): boolean | undefined {
  const { state, keep, id, out, all, anchor, p, tag } = c;
  if (p.part || roofRefitOffered(anchor, all)) return;
  const saved = getHemieBundleMembers(all, tag.bundle_id);
  // A set-in room within `ROOM_ROUNDING_M` of its full width that an earlier draw drew set in.
  const asWide = roomDrawnAsWide(anchor, all);
  if (cutAtFloor(saved) && !asWide) return;
  const copy = trial(state);
  const tried = drawOnOpen(() => drawWithFollowers(copy, p, copy.elementsById[id], []));
  if ('problem' in tried) return;
  const now = getHemieBundleMembers(Object.values(copy.currentElements()), tag.bundle_id);
  const cutNow = !cutAtFloor(saved) && cutAtFloor(now);
  const wideNow = asWide && drawnSetIn(saved) && !drawnSetIn(now);
  if (!cutNow && !wideNow) return;
  const areas = roofAreas(state.currentElements(), tag.bundle_id);
  return refitOnOpen(state, keep, id, p, out, (problem) => `${ROOF_NOT_DRAWN}${tag.bundle_name ?? anchor.name} ${cutNow ? 'with a slope over the loft above each floor' : 'with its room as wide as the storey'}, so the roof keeps its saved planes. ${problem}`, (name) => {
    const lines = [
      ...(cutNow ? [`Opening the model ${loftCutLine(name)}`] : []),
      ...(wideNow ? [`Opening the model drew the room in ${name} as wide as the storey, with common walls, because its width is within 5 cm of the full width.`] : []),
    ];
    return `${lines.join(' ')}${changedAreas(areas, roofAreas(state.currentElements(), tag.bundle_id))}`;
  });
}

/**
 * A fitted roof an earlier editor saved with their eaves on the tallest of their walls (`tallestEaves`),
 * over walls most of whose length stands lower: each is fitted again with its shape on the walls most
 * of its outline stands on (`eavesOf`), with one notice line. Only a roof whose saved eaves are the old
 * rule's and whose outline is otherwise as fitted: a roof whose outline moved offers Refit
 * (`roofRefitOffered`). One the fit refuses keeps its planes, and the line says why.
 * `keep` as for `roofPartsFromParametersOnOpen`.
 */
function tallestRoof(c: RoofCause): boolean | undefined {
  const { state, keep, id, out, all, p } = c;
  const rule = savedRule(all, p);
  if (!rule || rule.flats || rule.step || !onTallestWall(all, p, outlineAsFitted(all, p))) return;
  return refitOnOpen(state, keep, id, { ...p, outline: undefined }, out, (problem) => `Vulcan could not fit ${getHemieBundle(state.currentElements()[id]!)!.bundle_name ?? state.currentElements()[id]!.name} again on the walls most of its outline stands on. The roof keeps its saved planes. ${problem}`,
    (name, now) => `Opening the model fitted ${name} again on the walls most of its outline stands on, at ${roofParameters(state.currentElements()[now]!)!.eaves} m: an earlier version fitted it to its tallest wall, at ${p.eaves} m.${inLineSentences(state, now, rule)}`);
}

/**
 * A fitted roof on walls the open stepped for the floor zone (`partFloorZoneOnOpen`): a roof whose
 * saved eaves stood on the old top of a wall it stepped, and whose walls now give other eaves, is
 * fitted again on them, as a new draw fits it. `tops`: each stepped wall's old top (m), by id. A roof
 * whose outline moved otherwise offers Refit (`roofRefitOffered`); one the fit refuses keeps its
 * planes, and its line says why. `keep` as for `roofPartsFromParametersOnOpen`.
 */
function steppedWallRoof(c: RoofCause, tops: ReadonlyMap<string, number>, roofs: Array<{ name: string; from: number; to: number }>): boolean | undefined {
  const { state, keep, id, out, all, anchor, p } = c;
  const cut = roofOutline(all, p);
  if (typeof p.eaves !== 'number' || !cut || 'problem' in cut || outlineMoved(cut, { ...p, eaves: undefined }) || Math.abs(cut.eaves - p.eaves) <= 0.005) return;
  const named = eavesWalls(cut.edges);
  const eaves = p.eaves;
  if (!all.some((e) => isWall(e) && level(e) === p.level && named.has(e.name) && Math.abs((tops.get(e.id) ?? Infinity) - eaves) <= 0.005)) return;
  const name = getHemieBundle(anchor)!.bundle_name ?? anchor.name;
  const done = refitOnOpen(state, keep, id, { ...p, outline: undefined }, out, (problem) => `Vulcan could not fit ${name} again on the walls under it. The roof keeps its saved planes. ${problem}`,
    () => `Opening the model fitted ${name} again on the walls under it.`);
  if (done) roofs.push({ name, from: eaves, to: cut.eaves });
  return done;
}

/**
 * Rooms over one arm of a wing (`roofArms`), saved by an earlier editor whose Room over named the arm by the wall that now
 * names the whole wing: the saved room is in the arm, not in the wing. Opening a model never moves a room off the place the
 * assessor chose, so the arm is kept where the wing had two or more to choose from, or where the room's length is typed.
 * Where the wing has one arm (an L), the earlier editor gave no choice and cut the room at the part beside: that room goes
 * over the whole wing.
 */
export function roomArmsOnOpen(state: Pick<HemieBundleStore, 'elementsById'>): Record<string, Element> {
  const all = Object.values(state.elementsById);
  return Object.fromEntries(fittedRoofAnchors(all).flatMap((anchor) => {
    const p = roofParameters(anchor)!;
    if (p.use !== 'room' || p.roomWing === undefined || p.part) return [];
    const outline = roofOutline(all, p);
    const fit = outline && !('problem' in outline) ? fitRoofPart(outline, { ...p, use: 'loft', roomWing: undefined }) : null;
    if (!outline || 'problem' in outline || !fit || 'problem' in fit) return [];
    const tag = getHemieBundle(anchor)!;
    const saved = getHemieBundleMembers(all, tag.bundle_id).filter((m) => ['slope', 'over', 'void'].includes(parseRoofRole(getHemieBundle(m)!.role)?.kind ?? '')).flatMap((m) => m.coordinates);
    const savedAs = (q: RoofParameters) => {
      const room = roofRoom(outline, q, fit);
      if (!room || 'problem' in room) return false;
      const along = saved.map((c) => c.x * room.span.ax.x + c.y * room.span.ax.y - room.span.lo - room.from);
      return Math.abs(Math.min(...along)) < LINE_TOL_M && Math.abs(Math.max(...along) - room.l) < LINE_TOL_M;
    };
    const arm: RoofParameters = { ...p, roomArm: true };
    if (savedAs(p) || !savedAs(arm)) return [];
    const wall = outlineWallName(outline, p.roomWing);
    const of = roofWings(fit).map(roofArms).find((arms) => wingsNamed(outline, arms, wall).length > 0)!;
    if (of.length < 2 && !given(p.roomLength)) return [];
    return [[anchor.id, { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: arm } } } as Element]];
  }));
}

/**
 * Mono roofs over a stepped plan that an earlier fit cut into wings, saved with a Junction or with a
 * room whose Room over names a wing. One slope covers the whole plan, so the roof is one wing
 * (`fitRoof`), with no junction and no wing to name: the Junction goes and Room over goes back to
 * Whole roof, with one notice line each. The draw on open then draws the roof as the fit does now,
 * and names each area it changes (`roofPartsFromParametersOnOpen`).
 */
export function monoWingsOnOpen(state: Pick<HemieBundleStore, 'elementsById'>): { lines: string[]; changed: Record<string, Element> } {
  const all = Object.values(state.elementsById);
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  // A roof saved as its parameters only (an outside tool's) holds them too: its draw on open reads them.
  for (const anchor of [...fittedRoofAnchors(all), ...parametersOnlyRoofAnchors(all)]) {
    const p = roofParameters(anchor)!;
    const over = p.use === 'room' && p.roomWing !== undefined;
    if (!over && p.junction === undefined) continue;
    const outline = roofOutline(all, p);
    const fit = outline && !('problem' in outline) ? fitRoofPart(outline, { ...p, use: 'loft', roomWing: undefined }) : null;
    // One wing where the outline has more than one way to cut: the earlier fit cut it.
    if (!fit || 'problem' in fit || fit.wings.length !== 1 || fit.junctions < 2) continue;
    const tag = getHemieBundle(anchor)!;
    const name = tag.bundle_name ?? anchor.name;
    const why = `an earlier version cut the one slope of ${name} into wings`;
    changed[anchor.id] = { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, roomWing: undefined, junction: undefined } } } } as Element;
    if (p.junction !== undefined) lines.push(openNoticeLeftOut({ what: `${name} Junction`, before: p.junction === 0 ? 'main runs through' : 'swapped', why }));
    if (over) lines.push(openNoticeLine({ what: `${name} ${ROOM_FIELD_LABELS.roomWing}`, after: WHOLE_ROOF_LABEL, why }));
  }
  return { lines, changed };
}

/**
 * Rooms in the roof that an earlier editor drew as if under slopes on two sides of a ridge where the
 * roof over the room slopes one way (`slopesOneWay`; it read the edge types, `roofShape`): a lean-to
 * with hip ends or stepped eaves, a roof whose one eaves is between party walls (back-to-back), a
 * wing that rises to a gable. A slope over such a room is at the pitch for two sides, tan = 2 × (Max
 * ceiling height − Knee wall height) / (Width − Flat ceiling width). Its measurements stay: Width is
 * the room's width between its set-in walls, as its help has always said, and the earlier draw set
 * the knee wall in by half the difference only. The draw on open (`roofPartsFromParametersOnOpen`)
 * draws the room again at its measurements; this gives the notice line of its pitch, and of its
 * floor area where the knee wall moves (`oneSlopeRoomLines`), before and after. A saved model cannot show that the address estimate wrote its Width (for the earlier draw,
 * as (full width + Width) / 2 drawn), so every Width stays. A roof drawn by hand keeps its planes.
 */
export function oneSlopeRoomsOnOpen(state: Pick<HemieBundleStore, 'elementsById'>): OneSlopeRoom[] {
  const all = Object.values(state.elementsById);
  const parametersOnly = new Set(parametersOnlyRoofAnchors(all));
  return all.flatMap((anchor) => {
    const tag = getHemieBundle(anchor);
    const p = tag?.kind === 'roof' ? roofParameters(anchor) : undefined;
    if (!tag || !p?.outline || p.part || p.drawn || p.use !== 'room' || parametersOnly.has(anchor)) return [];
    const outline = roofOutline(all, p);
    if (!outline || 'problem' in outline || oneEavesEdge(outline, p)) return [];
    const fit = fitRoofPart(outline, { ...p, use: 'loft' });
    if ('problem' in fit) return [];
    const room = roofRoom(outline, p, fit);
    if (!room || 'problem' in room || !room.mono) return [];
    // Only a room drawn so: a slope over it at the pitch for slopes on two sides.
    const before = (Math.atan((2 * (room.hv - room.hw)) / (room.wi - room.wc)) * 180) / Math.PI;
    const heated = getHemieBundleMembers(all, tag.bundle_id).filter((m) => getHemieBundle(m)!.role.startsWith('slope:') && (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false);
    if (!heated.some((m) => Math.abs(((m as { pitch?: number }).pitch ?? NaN) - before) <= 0.011)) return [];
    const shown = (x: number) => `${Number(x.toFixed(1))}°`;
    if (shown(before) === shown(room.pitch)) return [];
    const floor = roofPartSpaces(all).find((r) => r.bundleId === tag.bundle_id)?.floorArea;
    return [{ bundleId: tag.bundle_id, name: tag.bundle_name ?? anchor.name, before: shown(before), after: shown(room.pitch), floor }];
  });
}

/**
 * The rooms in the roof an earlier editor saved with no way they slope (`room_slopes`, which the draw writes and the
 * converter sends): each fitted roof's anchor with a room, with the way the draw draws it now (`roofRoom`). The open
 * draws again a room drawn another way first (`redrawFittedRoofsOnOpen`), with its notice; this writes the way on
 * the rest, whose drawing it does not change, so no notice. A roof the draw cannot fit now is left: the converter
 * names it.
 */
export function roomSlopesOnOpen(state: Pick<HemieBundleStore, 'elementsById' | 'globalOrientationOffset'>): Record<string, Element> {
  const all = Object.values(state.elementsById);
  return Object.fromEntries(roomsWithNoWayStated(all).flatMap((anchor) => {
    const tag = getHemieBundle(anchor)!;
    const p = roofParameters(anchor)!;
    const outline = roofOutline(all, p);
    const fit = outline && !('problem' in outline) ? roofPartRoomFit(outline, p, state.globalOrientationOffset) : null;
    const room = fit && !('problem' in fit) ? roofRoom(outline as StoreyOutline, fit.p, fit.fit) : null;
    if (!room || 'problem' in room) return [];
    return [[anchor.id, { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, room_slopes: room.mono ? 'mono' : 'dual' } } } as Element]];
  }));
}

/** The anchors of fitted roofs with a room in the roof that state no way it slopes (`room_slopes`): `roomSlopesOnOpen` writes it. */
export function roomsWithNoWayStated(elements: Element[]): Element[] {
  return fittedRoofAnchors(elements).filter((anchor) => roofParameters(anchor)!.use === 'room' && !getHemieBundle(anchor)!.room_slopes);
}

/**
 * Whether the editor's open can draw a roof of this file, so a command line opens the file in the editor's store first: a
 * roof part saved as its parameters only, a room with no way it slopes, or a fitted roof an earlier Vulcan (`writer`) drew.
 */
export const opensWithRoofsDrawn = (elements: Element[], writer: number): boolean => parametersOnlyRoofAnchors(elements).length > 0
  || roomsWithNoWayStated(elements).length > 0 || (writer < CURRENT_VULCAN_WRITER && fittedRoofAnchors(elements).length > 0);

/** A room `oneSlopeRoomsOnOpen` found: its pitch before and after, and its floor area as saved (m²). */
export interface OneSlopeRoom { bundleId: string; name: string; before: string; after: string; floor?: number }

/** The notice line of each room `oneSlopeRoomsOnOpen` found, once the open has drawn it again (`elements`): its pitch, and its floor area where that changed. */
export function oneSlopeRoomLines(rooms: OneSlopeRoom[], elements: Element[]): string[] {
  const why = 'the roof over its room slopes one way, and an earlier version drew the room as if under slopes on two sides';
  const spaces = roofPartSpaces(elements);
  return rooms.map(({ bundleId, name, before, after, floor }) => {
    const now = spaces.find((r) => r.bundleId === bundleId)?.floorArea;
    const area = floor !== undefined && now !== undefined && Math.abs(now - floor) >= 0.01 ? ` and its floor area from ${roundToTwoDecimals(floor)} m² to ${roundToTwoDecimals(now)} m²` : '';
    return openNoticeLine({ what: `${name} ${ROOM_FIELD_LABELS.roomPitch}`, before, after: `${after}${area}`, why });
  });
}

/** A drawn roof's area now (m²): its slopes, and its walls by kind. */
function roofAreas(elements: Record<string, Element>, bundleId: string): Record<RoofAreaKind, number> {
  const members = roofAreaMembers(elements, bundleId);
  const sum = (kind: RoofAreaKind) => roundToTwoDecimals(members.filter((m) => roofAreaKind(m) === kind).reduce((total, m) => total + ((m as { area?: number }).area ?? 0), 0));
  return Object.fromEntries(ROOF_AREA_KINDS.map((kind) => [kind, sum(kind)])) as Record<RoofAreaKind, number>;
}

/** How many pieces of each kind a drawn roof has (`roofAreas`): HEM takes each piece as a member of its own. */
function roofPieceCounts(elements: Record<string, Element>, bundleId: string): Record<RoofAreaKind, number> {
  const members = roofAreaMembers(elements, bundleId);
  return Object.fromEntries(ROOF_AREA_KINDS.map((kind) => [kind, members.filter((m) => roofAreaKind(m) === kind).length])) as Record<RoofAreaKind, number>;
}

const roofAreaMembers = (elements: Record<string, Element>, bundleId: string) =>
  getHemieBundleMembers(Object.values(elements), bundleId).filter((m) => m.type !== 'BuildingElementTransparent');

function roofAreaKind(m: Element): RoofAreaKind {
  if (m.coordinates.length >= 3) return 'slopes';
  const group = roofMemberGroup(getHemieBundle(m)!.role);
  return group === 'knee' ? 'knee walls' : group === 'loft wall' ? 'walls to the loft' : group === 'gable' ? 'gables' : 'cheek walls';
}

/** A sentence for each kind of a roof's members that a redraw put in another number of pieces, with a space before it. */
const changedPieces = (before: Record<RoofAreaKind, number>, after: Record<RoofAreaKind, number>): string => ROOF_AREA_KINDS
  .flatMap((kind) => (after[kind] !== before[kind] ? [` Its ${kind} are in ${after[kind]} ${after[kind] === 1 ? 'piece' : 'pieces'} now, not ${before[kind]}.`] : [])).join('');

/** The parts of a roof whose area a redraw names: its slopes, and its walls by kind. */
const ROOF_AREA_KINDS = ['slopes', 'gables', 'knee walls', 'walls to the loft', 'cheek walls'] as const;
type RoofAreaKind = (typeof ROOF_AREA_KINDS)[number];

/** A sentence for each area of a roof that a redraw changed, with a space before it. */
const changedAreas = (before: Record<RoofAreaKind, number>, after: Record<RoofAreaKind, number>): string => ROOF_AREA_KINDS
  .flatMap((kind) => (Math.abs(after[kind] - before[kind]) >= 0.01 ? [` The area of its ${kind} changed from ${before[kind]} m² to ${after[kind]} m².`] : [])).join('');

/** A part roof whose slopes or closing walls are this far from its fit's (m²) has a run-on an earlier fit left out. */
const RUN_ON_LEFT_OUT_M2 = 0.1;

/**
 * A bay's fitted roof that an earlier fit did not join to the roof behind it on every slope: it left
 * out a run-on at some bearings of the plan (`intoHouseRoof`), so the slopes stopped at the wall line
 * or ran on over one side only. Each, with its outline in place and slopes or end walls that are not
 * the fit's now, is fitted again, with one notice line of its area before and after. One the fit refuses keeps
 * its planes, and the line says why. A mono roof that runs on nowhere is as `partRoofsOnOpen` read
 * it from a bay saved with its own roof: it keeps its planes, and the editor offers Refit.
 * `keep` as for `roofPartsFromParametersOnOpen`.
 */
export function partRoofRunOnsOnOpen(
  state: HemieBundleStore,
  keep: () => () => void,
): OpenRefits {
  const out = noRefits();
  const anchors = Object.values(state.currentElements()).filter((e) => {
    const p = getHemieBundle(e)?.kind === 'roof' ? roofParameters(e) : undefined;
    return !!p?.part && !!p.outline && !p.drawn;
  });
  for (const { id } of anchors) {
    const all = Object.values(state.currentElements());
    const anchor = state.currentElements()[id]!;
    const p = roofParameters(anchor)!;
    const outline = roofOutline(all, p);
    if (!outline || 'problem' in outline || !outline.houseRoof || outlineMoved(outline, p)) continue;
    // A bay off the wall it was drawn on (its walls turned, the wall's stored line not): a fit draws the bay on that line.
    const bay = getHemieBundleMembers(all, p.part!).find((m) => getHemieBundle(m)!.role === 'front-wall');
    if (!bay || hemieBundleHostProblem(bay, all)) continue;
    const fit = fitRoofPart(outline, p);
    if (!('problem' in fit)) {
      const { sameWalls, walls, plan } = partRoofAgainstFit(anchor, all, fit);
      // Corners saved to the millimetre move a run-on by a few hundredths of a m² (the roofs meet at a small angle).
      if (sameWalls && Math.abs(walls) <= RUN_ON_LEFT_OUT_M2 && Math.abs(plan) <= RUN_ON_LEFT_OUT_M2) continue;
    }
    const tag = getHemieBundle(anchor)!;
    const members = getHemieBundleMembers(all, tag.bundle_id).map((m) => getHemieBundle(m)!);
    if (oneEavesEdge(outline, p) && !members.some((m) => m.run_on || parseRoofRole(m.role)?.kind === 'cheek')) continue;
    const before = roofAreas(state.currentElements(), tag.bundle_id);
    refitOnOpen(state, keep, id, p, out, (problem) => `${ROOF_NOT_DRAWN}${tag.bundle_name ?? anchor.name} again, so the roof keeps its saved planes. ${problem}`,
      (name) => `Opening the model fitted ${name} again to the roof behind it: its saved slopes did not all meet that roof.${changedAreas(before, roofAreas(state.currentElements(), tag.bundle_id))}`);
  }
  return out;
}

/**
 * The house roofs fitted to their outline (not saved as drawn) that have planes: an open keeps one
 * as drawn when its planes are not what its fit draws now. A part roof is not checked: one an open
 * made a part keeps its planes as saved (`partRoofsOnOpen`). `parts`: the fitted part roofs too.
 */
export function fittedRoofAnchors(elements: Element[], parts = false): Element[] {
  const parametersOnly = new Set(parametersOnlyRoofAnchors(elements));
  return elements.filter((e) => {
    const p = getHemieBundle(e)?.kind === 'roof' ? roofParameters(e) : undefined;
    return !!p?.outline && !p.drawn && (parts || !p.part) && !parametersOnly.has(e);
  });
}

/** One roof as one cause of `redrawFittedRoofsOnOpen` reads it: the store, the roof as it is now, and where the cause's lines go. */
interface RoofCause {
  state: HemieBundleStore; keep: () => () => void; out: OpenRefits;
  id: string; all: Element[]; anchor: Element; p: RoofParameters; tag: NonNullable<ReturnType<typeof getHemieBundle>>;
}

/**
 * Opening a model: each fitted roof (not one saved as drawn) that an earlier version drew another way is drawn again,
 * once for each cause that is `due`, with the cause's own notice line. The causes, in order, each over every roof as
 * the separate fixes before it read them: an older fit (`olderFitRoof`), a step under 0.3 m (`JOG_REDRAW`), a short
 * wall whose neighbours meet off the walls (`SHORT_WALL_REDRAW`), a step drawn past the walls (`JOG_PAST_WALLS_REDRAW`), eaves on
 * the tallest wall (`tallestRoof`), the flat roofs beside it (`flatsRoof`), walls in line (`IN_LINE_REDRAW`), edge
 * types of walls that changed kind (`edgeKindsRoof`), the loft cut at the floors (`loftCutRoof`), the walls above a
 * lower slope (`stepWallsRoof`), a fault or a closing against the house roof the fit now draws otherwise (`faultyRoof`),
 * and walls the floor zone stepped (`steppedWallRoof`; `tops`, each stepped wall's old
 * top; its lines in `zone`). Each cause draws its own parameters, so a roof one cause could not draw is still tried
 * by the next; a refusal for the same reason on the same roof is listed once (`refused`, which a later call takes on).
 */
export function redrawFittedRoofsOnOpen(state: HemieBundleStore, keep: () => () => void, due: (cause: RedrawCause) => boolean, older: { uncut: boolean; zone: boolean; step: boolean }, tops: ReadonlyMap<string, number> = new Map(), refused = new Set<string>()): OpenRefits & { zone: OpenRefits & { roofs: Array<{ name: string; from: number; to: number }> }; refused: Set<string> } {
  const zone = { ...noRefits(), roofs: [] as Array<{ name: string; from: number; to: number }> };
  const reported = new Set<string>();
  const run: Record<RedrawCause, (c: RoofCause) => boolean | 'again' | undefined> = {
    olderFit: (c) => olderFitRoof(c, older),
    straightenedJogRoofsOnOpen: (c) => earlierOutlineRoof(c, ...JOG_REDRAW),
    shortWallCornerRoofsOnOpen: (c) => earlierOutlineRoof(c, ...SHORT_WALL_REDRAW),
    jogPastWallsRoofsOnOpen: (c) => earlierOutlineRoof(c, ...JOG_PAST_WALLS_REDRAW),
    tallestWallEavesOnOpen: tallestRoof,
    flatRoofsBesideFittedOnOpen: (c) => flatsRoof(c, reported),
    inLineWallRoofsOnOpen: (c) => earlierOutlineRoof(c, ...IN_LINE_REDRAW),
    staleRoofEdgeKindsOnOpen: edgeKindsRoof,
    loftFloorCutOnOpen: loftCutRoof,
    roofStepWallsOnOpen: stepWallsRoof,
    faultyRoofsOnOpen: faultyRoof,
    steppedWallRoofsOnOpen: (c) => (tops.size ? steppedWallRoof({ ...c, out: zone }, tops, zone.roofs) : undefined),
  };
  const roofAt = (bundle: string, out: OpenRefits): RoofCause | undefined => {
    const all = Object.values(state.currentElements());
    const anchor = fittedRoofAnchors(all, true).find((e) => getHemieBundle(e)!.bundle_id === bundle);
    return anchor && { state, keep, out, id: anchor.id, all, anchor, p: roofParameters(anchor)!, tag: getHemieBundle(anchor)! };
  };
  // A redraw keeps its roof's bundle id, so the roofs are read once.
  const bundles = fittedRoofAnchors(Object.values(state.currentElements()), true).map((e) => getHemieBundle(e)!.bundle_id);
  // Every refusal line ends `…saved planes. <why>`: the same why on the same roof is one line.
  // ponytail: keyed on the line's text after SAVED_PLANES; give refitOnOpen a reason key if a line ever drops that wording.
  const once = (bundle: string, problems: string[], from: number) => {
    const kept = problems.slice(from).filter((line) => {
      const at = line.indexOf(SAVED_PLANES);
      if (at < 0) return true;
      const key = `${bundle}|${line.slice(at + SAVED_PLANES.length)}`;
      if (refused.has(key)) return false;
      refused.add(key);
      return true;
    });
    problems.splice(from, problems.length - from, ...kept);
  };
  const outs = REDRAW_CAUSES.filter(due).map((cause) => {
    const out = noRefits();
    for (const bundle of bundles) {
      // A part roof is read only for its walls above a lower slope and for a fault or closing its fit now has not. An older fit compares a roof again once the walls
      // under it are put right ('again'): at most once for each wall.
      for (let tries = 0; ; tries += 1) {
        const c = roofAt(bundle, out);
        if (!c || (c.p.part && cause !== 'roofStepWallsOnOpen' && cause !== 'faultyRoofsOnOpen')) break;
        const [mine, zones] = [out.problems.length, zone.problems.length];
        const done = run[cause](c);
        once(bundle, out.problems, mine);
        once(bundle, zone.problems, zones);
        if (done !== 'again' || tries >= c.all.filter(isWall).length) break;
      }
    }
    return out;
  });
  return { drawn: outs.flatMap((o) => o.drawn), updated: outs.flatMap((o) => o.updated), problems: outs.flatMap((o) => o.problems), removed: outs.flatMap((o) => o.removed), named: outs.flatMap((o) => o.named), unhosted: outs.flatMap((o) => o.unhosted), zone, refused };
}

const SAVED_PLANES = 'saved planes. ';

/** The causes of `redrawFittedRoofsOnOpen`, in the order it reads them. */
export const REDRAW_CAUSES = ['olderFit', 'straightenedJogRoofsOnOpen', 'shortWallCornerRoofsOnOpen', 'jogPastWallsRoofsOnOpen', 'tallestWallEavesOnOpen', 'flatRoofsBesideFittedOnOpen', 'inLineWallRoofsOnOpen', 'staleRoofEdgeKindsOnOpen', 'loftFloorCutOnOpen', 'roofStepWallsOnOpen', 'faultyRoofsOnOpen', 'steppedWallRoofsOnOpen'] as const;
export type RedrawCause = (typeof REDRAW_CAUSES)[number];

const baseOf = (e: Element | undefined) => (e as { base_height?: number } | undefined)?.base_height;

/** What a draw of a release of 19 or 20 December 2026 left one floor zone off (`movedByZone`). */
interface MovedByZone { members: Element[]; on: Element[]; whole: boolean }

/**
 * What stands one floor zone (`zone`) off where a draw of the saved roof `bundle` puts it (`drawn`): its planes and walls,
 * and the roof windows and dormers on them. Those releases drew a roof in several commits, and the floor zone one of them
 * put on or took off the walls moved members already placed (now `placingRoof`). Null when none does, or when a member is
 * off by another step: that is not this fault. Not read on a storey whose base the user typed. A base typed on one plane
 * marks the roof as drawn (`markHandEditedRoofs`): it is not read here.
 */
function movedByZone(all: Element[], drawn: Record<string, Element>, bundle: string, zone: number | undefined): MovedByZone | null {
  if (!zone) return null;
  const step = (e: Element) => {
    const [was, is] = [baseOf(e), baseOf(drawn[e.id])];
    return was === undefined || is === undefined ? NaN : is - was;
  };
  const members = getHemieBundleMembers(all, bundle).filter((e) => !Number.isNaN(step(e)));
  // A window's base is rounded on its own slope, so two of one step can differ by 1 cm.
  const byZone = (e: Element) => Math.abs(Math.abs(step(e)) - zone) <= 0.011;
  const moved = members.filter((e) => Math.abs(step(e)) > 0.005);
  if (!moved.every(byZone)) return null;
  const names = new Set(members.map((m) => m.name));
  const on = all.filter((e) => (isDormerAnchorElement(e) || e.type === 'BuildingElementTransparent') && !getHemieBundle(e) && names.has((e as { parent_element?: string | null }).parent_element ?? '') && byZone(e));
  return moved.length || on.length ? { members: moved, on, whole: moved.length > 0 && moved.length === members.length } : null;
}

/**
 * The walls under a roof that those draws left with a floor zone and no storey or room over them: every plane but the
 * first stands one floor zone below the walls' tops (`eaves`), where the walls were before it. Empty for any other roof.
 * Not read on a storey whose base the user typed (`movedByZone`).
 */
function wallsLeftWithZone(all: Element[], drawn: Record<string, Element>, { edges, eaves }: StoreyOutline, anchor: Element, p: RoofParameters, zone: number): Element[] {
  const others = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id).filter((e) => e.id !== anchor.id && baseOf(e) !== undefined);
  if (!others.length || others.some((e) => Math.abs((baseOf(drawn[e.id]) ?? NaN) - baseOf(e)! - zone) > 0.005 || !drawn[e.id])) return [];
  const names = new Set(edges.flatMap((e) => [e.wall, ...(e.inLine ?? [])]));
  const walls = all.filter((e) => isWall(e) && level(e) === p.level && names.has(e.name) && !getHemieBundle(e) && !e.extra_json?.geometry_face);
  // A saved party wall states no base: it stands with the others.
  const foot = walls.map(baseOf).find((b) => b !== undefined);
  return walls.filter((w) => foot !== undefined && Math.abs((baseOf(w) ?? foot) + ((w as { height?: number }).height ?? NaN) - eaves) <= 0.005 && !wallUnderFloorAbove(w, all));
}

/** Writes the open makes to a roof or its walls with no stack cascade: each other element is where it belongs. */
const writeInPlace = (state: HemieBundleStore, bundle: string, writes: Record<string, Partial<Element>>) => placingRoof((place) => {
  place(bundle);
  state.updateElementsBulk(writes);
});

/**
 * The open notice's line for each element `movedByZone` found, as it stands once the roof `name` is drawn again (`now`). A
 * roof whose members all moved has one line, at the base of its lowest one.
 */
function movedByZoneLines({ members, on, whole }: MovedByZone, now: Record<string, Element>, name: string): string[] {
  const line = (e: Element, what: string, why: (down: boolean) => string) => {
    const [was, is] = [baseOf(e), baseOf(now[e.id])];
    return was === undefined || is === undefined ? [] : [openNoticeLine({ what: `${what} base height`, before: `${roundToTwoDecimals(was)} m`, after: `${roundToTwoDecimals(is)} m`, why: why(was > is) })];
  };
  const lowest = members.reduce<Element | undefined>((low, e) => (low && baseOf(low)! <= baseOf(e)! ? low : e), undefined);
  return [
    ...(whole ? line(lowest!, name, (down) => `an earlier version put the roof one floor zone ${down ? 'above' : 'below'} its walls`)
      : members.flatMap((e) => line(e, e.name, () => 'an earlier version put it off the rest of its roof'))),
    ...on.flatMap((e) => line(e, getDormerBundleMetadata(e)?.bundle_name ?? e.name, () => 'an earlier version moved it by one floor zone')),
  ];
}

/**
 * A fitted roof whose anchor plane and saved eaves alone moved by one step from where its other
 * planes put them: the 10 Dec and earlier releases drew a roof saved as its measurements on open,
 * then moved the anchor, which was on the storey before the draw, by the storey's change of height
 * (`cascadeWallChangeIfAny`, now fixed). The other planes are the fit's, raised or lowered together
 * by the same step from today's fit, so the anchor and the eaves take that step too.
 */
function cascadeMovedAnchor(anchor: Element, p: RoofParameters, pairs: Array<[Element, Element]>, fitEaves: number | undefined): { was: number; base: number; eaves: number } | null {
  const base = (e: Element) => (e as { base_height?: number }).base_height;
  const steps = pairs.flatMap(([saved, fit]) => {
    const [a, b] = [base(saved), base(fit)];
    return saved.id !== anchor.id && a !== undefined && b !== undefined ? [a - b] : [];
  });
  const fitted = pairs.find(([saved]) => saved.id === anchor.id)?.[1];
  const [was, fitBase] = [base(anchor), fitted && base(fitted)];
  if (!steps.length || fitEaves === undefined || p.eaves === undefined || was === undefined || fitBase === undefined) return null;
  const step = steps[0]!;
  if (steps.some((d) => Math.abs(d - step) > 0.005)) return null;
  const [baseNow, eavesNow] = [roundToTwoDecimals(fitBase + step), roundToTwoDecimals(fitEaves + step)];
  const moved = was - baseNow;
  if (Math.abs(moved) <= 0.005 || Math.abs(p.eaves - eavesNow - moved) > 0.005) return null;
  return { was, base: baseNow, eaves: eavesNow };
}

/**
 * Each plane of a saved roof with the plane the fit draws now, or null when the two differ: the same
 * outlines in plan, each corner within 2 mm, whatever their names, the corner they start at or the
 * way round they run, and the same pitch to the 0.01° it is saved to, or no pitch on both. (A
 * member's z is its storey, not a height: the pitch is its slope, so a room drawn at another pitch
 * over the same plan, as an earlier version drew one under a lean-to with hip ends, differs.) A
 * plane saved with a repeated corner is the plane without it (`roofRingsOnOpen` takes it out), and
 * one saved with a corner in line is the plane without that, unless it gave the plane another area
 * (a first edge of a millimetre). One saved as a ring that touched itself, or with no area, is no
 * plane the fit draws.
 */
function matchedPlanes(a: Element[], b: Element[]): Array<[Element, Element]> | null {
  const pairs = planePairs(a, b, 0.002);
  const pitch = (e: Element) => (e as { pitch?: number }).pitch;
  // Two planes with no pitch are alike: a missing pitch is a value of its own, not one that differs from itself.
  const samePitch = pairs.every(([x, y]) => {
    const [px, py] = [pitch(x), pitch(y)];
    return px === undefined || py === undefined ? px === py : Math.abs(px - py) <= SAVED_PITCH_DEG;
  });
  const area = (e: Element) => (e as { area?: number }).area ?? 0;
  if (pairs.some(([x, y]) => x.coordinates?.length !== y.coordinates?.length && Math.abs(area(x) - area(y)) > SAME_SIZE_M)) return null;
  // Each the same height, to the centimetre it is saved to, and facing the same way (`samePlaneAs`).
  return pairs.length === a.length && a.length === b.length && samePitch && pairs.every(([x, y]) => samePlaneAs(x, y)) ? pairs : null;
}

/**
 * Whether two roof members over one plan are saved alike where HEM reads them: the same height, to the centimetre it is
 * saved to, and facing the same way (`facesAlike`). (A base height is not read: the store keeps a piece's
 * base as it sizes it, not as the draw wrote it.)
 */
function samePlaneAs(x: Element, y: Element): boolean {
  const [hx, hy] = [(x as { height?: number }).height, (y as { height?: number }).height];
  return (hx === undefined || hy === undefined ? hx === hy : Math.abs(hx - hy) <= SAME_SIZE_M) && facesAlike(x, y);
}

/**
 * How far (°) a wall member (a gable, a step wall) may face from another over the same line and face the same way: its way
 * is its line's, each end saved to the millimetre (`PLAN_MM`), which turns a wall of `length` m by up to atan(2 mm /
 * length), tenths of a degree on a wall a few centimetres long; and the way is saved to 0.01°.
 */
/** How far (°) from 180° a wall's turn is a flip: the wall drawn the other way along its line. */
const FLIP_DEG = 1;

const wallFacesDeg = (length: number) => (Math.atan((2 * PLAN_MM) / length) * 180) / Math.PI + 0.01;

/** Whether two members over one plan face the same way, as HEM reads `orientation360`: a slope to `FOOT_FACES_DEG`, a wall to `wallFacesDeg`. */
function facesAlike(x: Element, y: Element): boolean {
  const [ox, oy] = [(x as { orientation360?: number }).orientation360, (y as { orientation360?: number }).orientation360];
  if (ox === undefined || oy === undefined) return ox === oy;
  const slope = (x as { pitch?: number }).pitch! > 0 && x.coordinates.length >= 3;
  const [a, b] = [x.coordinates[0]!, x.coordinates[1]!];
  return Math.abs(shortestSignedCompassDeltaDeg(ox, oy)) <= (slope ? FOOT_FACES_DEG : wallFacesDeg(Math.hypot(b.x - a.x, b.y - a.y)));
}

/** A ring without its corners on the line between the two beside them, to the plan's step. */
function withoutInLine(ring: P[]): P[] {
  const k = ring.length > 3 ? ring.findIndex((q, i) => {
    const [a, b] = [ring[(i + ring.length - 1) % ring.length]!, ring[(i + 1) % ring.length]!];
    return Math.abs(cross(a, b, q)) <= PLAN_STEP_M * dist(a, b);
  }) : -1;
  return k < 0 ? ring : withoutInLine(ring.filter((_, i) => i !== k));
}

/** The planes of `a` that have the same outline in plan, each corner within `tol` (m), as one of `b`, with it. */
function planePairs(a: Element[], b: Element[], tol: number): Array<[Element, Element]> {
  const plan = (e: Element) => {
    const ring = (e.coordinates ?? []).map((q) => ({ x: q.x, y: q.y }));
    const rings = ring.length >= 3 ? cleanRings(ring) : [];
    return rings.length === 1 ? withoutInLine(rings[0]!) : ring;
  };
  const same = (p: P[], q: P[]) => {
    if (p.length !== q.length) return false;
    const n = p.length;
    return n === 0 || [1, -1].some((dir) => p.some((_, start) => p.every((_, i) => {
      const [u, v] = [p[i]!, q[(((start + dir * i) % n) + n) % n]!];
      return Math.abs(u.x - v.x) <= tol && Math.abs(u.y - v.y) <= tol;
    })));
  };
  const left = [...b];
  return a.flatMap((x): Array<[Element, Element]> => {
    const k = left.findIndex((y) => x.type === y.type && same(plan(x), plan(y)));
    return k < 0 ? [] : [[x, left.splice(k, 1)[0]!]];
  });
}

/**
 * The Junction the user chose on a saved roof, as the fit numbers the cuts now: the cut whose planes
 * are most like the saved ones (an earlier version listed a cut twice on a plan at a bearing, and
 * ordered cuts of one size by the plan's rounding). The number saved, on a tie.
 */
function savedJunction(state: HemieBundleStore, elements: Record<string, Element>, anchor: Element, p: RoofParameters): number {
  const all = Object.values(elements);
  const id = getHemieBundle(anchor)!.bundle_id;
  const outline = roofOutline(all, p)!;
  // An outline Vulcan cannot cut keeps the saved junction: the roof editor names the problem (`roofPartFit`).
  if ('problem' in outline) return p.junction!;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) return p.junction!;
  const like = (junction: number) => {
    const copy = trial(state, elements);
    if ('problem' in drawWithFollowers(copy, { ...p, junction }, copy.elementsById[anchor.id], [])) return -1;
    return planePairs(getHemieBundleMembers(all, id), getHemieBundleMembers(Object.values(copy.elementsById), id), 0.05).length;
  };
  const score = Array.from({ length: fit.junctions }, (_, j) => like(j));
  const most = Math.max(...score);
  return score[p.junction!] === most ? p.junction! : score.indexOf(most);
}

/**
 * The fit of a roof part from its parameters, as the draw and the roof editor take it: the length
 * of a room a file gives by its floor area (`fitRoomToFloor`), its point resolved to a wing
 * (`roomOverFromPoint`), and a room with no floor refused (`emptyRoomProblem`). `p`: the parameters the draw
 * saves; `wing`: the wing Vulcan picked for a point under no one wing.
 */
export function roofPartRoomFit(outline: StoreyOutline, parameters: RoofParameters, offset: number): { p: RoofParameters; fit: PartRoofFit; wing?: RoomWingPick } | FitProblem {
  // The room's point names its wing from here on, as Room over does.
  const over = roomOverFromPoint(outline, parameters, offset);
  const p = fitRoomToFloor(outline, over.p);
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) return fit;
  delete p.roomAt;
  const empty = emptyRoomProblem(outline, p, fit, offset, parameters.roomLength === undefined ? parameters.roomFloor : undefined);
  return empty ? { problem: empty } : { p, fit, ...(over.pick ? { wing: over.pick } : {}) };
}

/** How a line of the open's warnings that says why a roof could not be drawn starts. */
export const ROOF_NOT_DRAWN = 'Vulcan could not draw ';

/**
 * The roof editor's fit of a roof part with these parameters on the model now, or why it has none:
 * the part or storey outline under it is gone, or the draw's fit (`roofPartRoomFit`) refuses them.
 */
export function roofPartFit(all: Element[], parameters: RoofParameters, basis: RoofBasis, { name, changed = new Set(), anchor }: RoofFitAs = {}): { outline: StoreyOutline; fit: PartRoofFit } | { outline: StoreyOutline | null; problem: string } {
  const offset = basis.globalOrientationOffset;
  const outline = roofOutline(all, parameters);
  if (!outline) {
    // The storey above or the flat roofs over it cover all of it: their problem (`roofPointNow`).
    const now = parameters.part ? null : roofPointNow(all, parameters, name);
    if (now && 'problem' in now) return { outline: null, problem: now.problem };
    return { outline: null, problem: parameters.part ? 'The part under this roof is gone: delete the roof.' : 'The storey outline under this roof is gone: draw its walls again, or delete the roof.' };
  }
  if ('problem' in outline) return { outline: null, problem: outline.problem };
  const fit = roofPartRoomFit(outline, parameters, offset);
  if (!('problem' in fit)) return { outline, fit: fit.fit };
  // A refusal that names its walls (`named`): the first that, set to eaves, draws a roof the check passes.
  const fix = fit.said && fit.bare ? soundFix(all, outline, parameters, basis, fit.bare.map((i) => ({ wall: outline.edges[i]!.wall, type: 'eaves' as const })), anchor, changed) : undefined;
  return { outline, problem: fix ? `${fit.said} Set ${fix.walls} to eaves, or draw the roof planes.` : fit.problem };
}

/**
 * How `roofPartFit` names and judges a fix: `name`, the roof's name in a problem; `changed`, walls whose type the draw
 * being refused changes, which its fix does not name (`soundFix`); `anchor`, the roof part drawn now, which a fix draws
 * again (none for a roof not drawn yet).
 */
export type RoofFitAs = { name?: string; changed?: ReadonlySet<string>; anchor?: Element };

/**
 * The first of `tries` (a wall and the type to set it to) that, set as its chip on the plan sets it (`edgeChoices`, which
 * keeps the walls that follow it and sets a line the fit draws as one edge together), draws a roof the check passes (not
 * refused, and no fault, `fitFaults`) and, on an existing building with a room in the roof, gives no room error the
 * converter's room rule does not give the model without this roof (`roomConverts`). The fix redraws `anchor`. None whose chip sets a wall in `changed` (the
 * walls the draw being refused changed: set back, they undo it). `takes`: another rule the
 * roof meets, in the search of an estimate's first open (`estimateRoofTypes.ts`); none for the check. The walls the chip sets, as its label names them, and the edge types with them set; undefined with none.
 */
export function soundFix(all: Element[], outline: StoreyOutline, p: RoofParameters, basis: RoofBasis, tries: Array<{ wall: string; type: RoofEdgeType }>, anchor?: Element, changed: ReadonlySet<string> = new Set(), takes?: (fit: PartRoofFit, outline: StoreyOutline) => boolean): { walls: string; type: RoofEdgeType; edges: Record<string, RoofEdgeType> } | undefined {
  // The room errors a fix may keep (`roomErrorsWithout`). Read once, at the first try the check passes.
  let before: Set<string> | null | undefined;
  const others = () => (before === undefined ? (before = roomErrorsWithout(all, p, basis, anchor)) : before);
  for (const { wall, type } of tries) {
    const chip = edgeChoices(all, outline, p, () => type, wall).find((c) => c.walls.includes(wall));
    if (!chip || chip.walls.some((w) => changed.has(w))) continue;
    const q = { ...p, edges: chip.edges };
    const now = roofOutline(all, q);
    if (!now || 'problem' in now) continue;
    // An estimate's roof has one pitch and no half-hip, so its room changes the pitch and not the shape: with a fault before the
    // room is fitted, it keeps one. A half-hip's height, an edge pitch or a mansard can lose the fault with the room.
    const bare = takes && q.use === 'room' ? fitRoofPart(now, { ...q, use: 'loft' }) : null;
    if (bare && ('problem' in bare || fitFaults(bare).length)) continue;
    const fit = roofPartRoomFit(now, q, basis.globalOrientationOffset);
    if (!('problem' in fit) && !fitFaults(fit.fit).length && (!takes || takes(fit.fit, now)) && (!others() || roomConverts(all, basis, q, anchor, others()!))) return { walls: chip.walls.join(' and '), type, edges: chip.edges };
  }
  return undefined;
}

/**
 * What a roof's fit reads besides the elements, and what a draw on a copy of the model takes (`roomConverts`): the
 * store's floors, north and settings (`HemieBundleStore`).
 */
export type RoofBasis = Pick<HemieBundleStore, 'floors' | 'floorsForZones' | 'globalOrientationOffset' | 'complianceSettings' | 'existingBuilding'>;

/**
 * The converter's room errors on `elements` (`roomInRoofErrors`), each as its code and the element it is on (its path).
 * Not its message: a message holds measured values, so a fix that only changes a measure in an error the model has now
 * adds no error.
 */
function roomErrorKeys(elements: readonly Element[], basis: RoofBasis): Set<string> {
  return new Set(roomInRoofErrors(elements, basis).map((e) => `${e.code}\n${e.path}`));
}

/**
 * The room errors the model gives without the roof `anchor` (its members taken out): a roof drawn there may keep those,
 * which other rooms give, and must add none (`roomConverts`). Null on a new building, or a model with no room in the
 * roof drawn or asked for: no room for the rule to refuse.
 */
function roomErrorsWithout(all: Element[], p: RoofParameters, basis: RoofBasis, anchor?: Element): Set<string> | null {
  if (!basis.existingBuilding() || (p.use !== 'room' && !roomsInRoof(all).length)) return null;
  const tag = anchor && getHemieBundle(anchor);
  const own = new Set(tag ? getHemieBundleMembers(all, tag.bundle_id).map((e) => e.id) : []);
  return roomErrorKeys(all.filter((e) => !own.has(e.id)), basis);
}

/**
 * The roof with parameters `q`, drawn on a copy of the model as the roof editor draws it (`drawWithFollowers`, `anchor`
 * drawn again), adds no room error the converter gives (`roomInRoofErrors`) to those the model gives without this roof
 * (`before`): a room this roof does not touch keeps its own. False when the draw refuses.
 */
function roomConverts(all: Element[], basis: RoofBasis, q: RoofParameters, anchor: Element | undefined, before: ReadonlySet<string>): boolean {
  const copy = trial(basis, Object.fromEntries(all.map((e) => [e.id, e])));
  if ('problem' in drawWithFollowers(copy, q, anchor, [])) return false;
  return [...roomErrorKeys(Object.values(copy.elementsById), basis)].every((key) => before.has(key));
}

/**
 * Whether the roof's Junction chip shows: the roofs it reaches (the fit's own, the roof drawn now, and the roof on each
 * cut) hold two valid roofs that differ (`roofsDiffer`: more than a step apart over more than a sliver of plan), or the
 * roof drawn now (a saved Junction) is not valid and another is. Valid: the check passes (`fitFaults`) and, on an
 * existing building with a room in the roof, the roof gives no room error the model without it does not (`roomConverts`).
 * Elsewhere the fit draws its own roof, and a saved Junction keeps drawing the roof it drew.
 */
export function junctionIsChoice(anchor: Element, elementsById: Record<string, Element>, basis: RoofBasis): boolean {
  return perRoofBasis(junctionChoices, elementsById, basis, anchor.id, () => {
    const p = roofParameters(anchor);
    const all = Object.values(elementsById);
    const outline = p && !p.flat ? roofOutline(all, p) : null;
    if (!p || !outline || 'problem' in outline) return false;
    const drawn = fitRoofPart(outline, p);
    if ('problem' in drawn || !drawn.junctionAt) return false;
    const before = roomErrorsWithout(all, p, basis, anchor);
    // The roof drawn now first: the others are each read once, when a pair needs them.
    // The roof on each cut: the fit's own roof, and the roof drawn now (a saved Junction), are each one of them.
    const roofs = Array.from({ length: drawn.junctions }, (_, junction) => {
      const q = { ...p, junction };
      const fit = junction === drawn.junction ? drawn : fitRoofPart(outline, q);
      let valid: boolean | undefined;
      return {
        now: junction === drawn.junction,
        faces: 'problem' in fit ? null : fit.fitted?.fit.faces ?? null,
        valid: () => (valid ??= !('problem' in fit) && !!fit.fitted && !fitFaults(fit).length && (!before || roomConverts(all, basis, q, anchor, before))),
      };
    }).filter((r) => r.faces);
    const now = roofs.find((r) => r.now);
    if (!now?.valid()) return roofs.some((r) => r !== now && r.valid());
    return roofs.some((a, i) => roofs.slice(i + 1).some((b) => roofsDiffer(a.faces!, b.faces!) && a.valid() && b.valid()));
  });
}
const junctionChoices: RoofBasisMemo<boolean> = new WeakMap();

/**
 * The converter's refusal of a roof part the editor could not draw (`E_ROOF_PART_NOT_DRAWN`, at the
 * roof part's anchor, the element its path resolves to) says the roof editor's reason (`roofPartFit`)
 * in place of pointing to it. A roof part the editor can fit now keeps the converter's words.
 */
export function withRoofPartReasons<Item extends { code?: string; path?: string; message: string; userMessage?: string }>(
  items: Item[],
  model: { zones: ReadonlyArray<{ id: string; name?: string }>; elements: readonly Element[]; basis: RoofBasis },
): Item[] {
  return items.map((item) => {
    if (item.code !== 'E_ROOF_PART_NOT_DRAWN') return item;
    const id = resolveIssueTarget(item.path, model).elementId;
    const anchor = model.elements.find((e) => e.id === id && roofParameters(e));
    const view = anchor && roofPartFit([...model.elements], roofParameters(anchor)!, model.basis, { anchor });
    if (!view || !('problem' in view)) return item;
    const said = (text: string) => text.replace(/Its roof editor says why: .*$/, `${view.problem} Or delete the roof part and draw the roof.`);
    return { ...item, message: said(item.message), ...(item.userMessage ? { userMessage: said(item.userMessage) } : {}) };
  });
}

/** The anchors of the roof parts saved as their parameters only: no member has a plane. */
export function parametersOnlyRoofAnchors(elements: Element[]): Element[] {
  return elements.filter((e) => {
    const tag = getHemieBundle(e);
    return tag?.kind === 'roof' && !!tag.parameters && !getHemieBundleMembers(elements, tag.bundle_id).some((m) => (m.coordinates?.length ?? 0) >= 3);
  });
}

/**
 * Opening a model, after its baseline: each conservatory `partRoofsOnOpen` found saved
 * before its roof glazed share was asked takes that share (`shares`, by anchor id). Each change is
 * a line of the open notice.
 */
export function conservatoryRoofGlazingOnOpen(state: Pick<HemieBundleStore, 'elementsById'>, shares: Record<string, number>): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const [id, share] of Object.entries(shares)) {
    const anchor = state.elementsById[id];
    const tag = getHemieBundle(anchor);
    if (!anchor || !tag?.parameters) continue;
    changed[id] = { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, roofGlazingFraction: share } } } } as Element;
    lines.push(openNoticeLine({ what: `${tag.bundle_name ?? anchor.name} roof glazed share`, after: share, why: 'its roof glazing gives it' }));
  }
  return { lines, changed };
}
