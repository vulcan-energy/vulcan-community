// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Metadata row with the writer of a model file: every save writes CURRENT_VULCAN_WRITER (generateCSV).
 * It is not the file version (VulcanCsvVersion): a save keeps the version it opened, whose meaning
 * the converter reads, so the version cannot say which Vulcan wrote the file. A file with no row
 * was written before the row existed (writer 0). The converter ignores the row.
 */
export const VULCAN_WRITER_METADATA_KEY = 'VulcanWriter';

/**
 * The writer this Vulcan stamps on a save. Raise it by one in the change that fixes a writer fault,
 * and give that fault's open fix the new number (`fixedInWriter`). A test keeps it equal to the
 * highest `fixedInWriter`.
 */
export const CURRENT_VULCAN_WRITER = 44;

/** The Metadata row Save writes for `writer`. */
export const writerRow = (writer: number): string => `${VULCAN_WRITER_METADATA_KEY},${writer},,,,,,,,,,,,,`;

/** A model's text, Save's own, with its writer row stamped `writer`: as Save writes it once the open fixes ran. */
export function withWriterRow(csv: string, writer: number): string {
  const rows = csv.match(new RegExp(`^${VULCAN_WRITER_METADATA_KEY},\\d+,,,,,,,,,,,,,$`, 'gm')) ?? [];
  if (rows.length !== 1) throw new Error(`Expected one ${VULCAN_WRITER_METADATA_KEY} row in the saved text, found ${rows.length}`);
  return csv.replace(rows[0]!, writerRow(writer));
}

type OpenFix =
  /** Corrects what a writer before this one saved: it runs only on a file stamped before it. */
  | { fixedInWriter: number }
  /** Runs on every open, for the reason given: what it corrects is a state this writer can still save. */
  | { everyOpen: string }
  /** A step of another open fix, called only in its own file. */
  | { runBy: string };

/**
 * Every open fix: a function an open runs that changes a saved model. Each is listed here and runs
 * only through `runOpenFix`: a writer fault (`fixedInWriter`) then runs only on a file stamped before
 * that writer, or with no stamp, so a state the current draw or an edit makes is never changed on
 * open. A file saved before the stamp existed takes each fix once. openFixes.test.ts reads the open
 * sequence (ioSlice's open, savedCsvOnOpen) and fails on a call there that is neither listed here
 * nor a read it names, on a listed fix called or passed outside its `runOpenFix`, and on an
 * exported `*OnOpen` function not listed.
 *
 * The order of the roof fixes (ioSlice's open): first the fixes that put moved values back, then the one redraw of the
 * roofs an earlier version drew another way. A redraw draws on the walls' tops, so before them it hides what they read and list.
 * 1. Values: role, junction and room names; a roof per part of the storey; roofs saved as their parameters drawn
 *    (`roofPartsFromParametersOnOpen`); mean heights; roofs off their storey; repeated corners; lowered rooms with their
 *    walls; lifted roofs; the floor zone of walls round a void, then of walls a storey is over in part
 *    (`voidFloorZoneOnOpen`, `partFloorZoneOnOpen`, `splitWallTopsOnOpen`).
 * 2. The redraw (`redrawFittedRoofsOnOpen`), roof by roof, cause by cause, each cause gated by its own writer below: an
 *    older fit, steps, short walls, tallest wall, flat roofs, walls in line, edge kinds, loft cuts, walls above a lower slope, faulty fits, and
 *    walls the floor zone stepped.
 * A cause reads a saved roof on the outline it was drawn on (`outlineAsFitted`), so a later cause due on it does not hide it.
 */
export const OPEN_FIXES = {
  // Writer faults: each corrects only what an older writer saved.
  tallestWallStoreyBasesOnOpen: { fixedInWriter: 1 },
  wallsBelowTheirStoreyOnOpen: { fixedInWriter: 1 },
  liftedRoofsOnOpen: { fixedInWriter: 1 },
  loweredRoomRoofsOnOpen: { fixedInWriter: 1 },
  typedCeilingHeightsOnOpen: { fixedInWriter: 1 },
  ceilingUnderRoofOnOpen: { fixedInWriter: 1 },
  bayFloorConstructionOnOpen: { fixedInWriter: 1 },
  templateCircuitThermalMassOnOpen: { fixedInWriter: 1 },
  oldCircuitPresetValuesOnOpen: { fixedInWriter: 1 },
  wallPresetHeatCapacityOnOpen: { fixedInWriter: 1 },
  legacyEmitterCircuitsOnOpen: { fixedInWriter: 1 },
  templateFabricFillOnOpen: { fixedInWriter: 1 },
  templateFabricOnOpen: { runBy: 'templateFabricFillOnOpen' },
  templateRowsOnOpen: { fixedInWriter: 1 },
  groundFloorsOnOpen: { fixedInWriter: 1 },
  strandedRoofsOnOpen: { fixedInWriter: 1 },
  roofRingsOnOpen: { fixedInWriter: 1 },
  flatRoofFlagsOnOpen: { fixedInWriter: 1 },
  roofWallShapesOnOpen: { fixedInWriter: 1 },
  staleRoofWallEdgesOnOpen: { fixedInWriter: 2 },
  conservatoryRoofGlazingOnOpen: { fixedInWriter: 1 },
  roofLocationsOnOpen: { fixedInWriter: 1 },
  windowsOnOpen: { fixedInWriter: 1 },
  windowOpenAreasOnOpen: { fixedInWriter: 1 },
  equivalentAreaOnOpen: { runBy: 'windowOpenAreasOnOpen' },
  markAssemblyGroundUValuesStated: { fixedInWriter: 1 },
  upgradePcdbProductReferences: { fixedInWriter: 1 },
  liftStoreyIndexDuctsToMetres: { fixedInWriter: 1 },
  markAddedEmitterLines: { fixedInWriter: 1 },
  renamedBuiltInFabricPreset: { fixedInWriter: 1 },
  correctRoofWindowMidHeight: { fixedInWriter: 1 },
  isLegacyLabelLivingArea: { fixedInWriter: 1 },
  openingsOnHostWallOnOpen: { fixedInWriter: 3 },
  // The host's: an address start's extract fans take the top of their wall (its `openedEstimateFans` runs it).
  estimateFansOnOpen: { fixedInWriter: 4 },
  // A fitted roof covers its storey less the flat roofs beside it: an earlier fit covered them too.
  flatRoofsBesideFittedOnOpen: { fixedInWriter: 5 },
  // A fitted roof's edge types follow a wall made a party wall or put under the storey above: an earlier editor kept the old ones.
  staleRoofEdgeKindsOnOpen: { fixedInWriter: 6 },
  // A door in a wall is a door of its wall's kind: an earlier editor offered Door: No on it and saved a line in its wall.
  doorsSetToNoOnOpen: { fixedInWriter: 6 },
  // A storey whose walls stand at two heights takes a roof per part: an earlier fit put one roof over both.
  storeyPartRoofsOnOpen: { fixedInWriter: 9 },
  // A bay's roof runs on into the roof behind it at every bearing of the plan: an earlier fit left slopes at the wall line at some.
  partRoofRunOnsOnOpen: { fixedInWriter: 9 },
  // At a step under 0.3 m in its walls a fitted roof's edge is on the longer wall's line: an earlier fit put it on the line before the step.
  straightenedJogRoofsOnOpen: { fixedInWriter: 10 },
  // A fitted roof's eaves are on the walls most of its outline stands on: an earlier fit put them on the tallest wall.
  tallestWallEavesOnOpen: { fixedInWriter: 6 },
  // A window's trickle vent is the vent drawn in it: an earlier editor saved a Yes/No on the window that no engine reads.
  trickleVentFlagsOnOpen: { fixedInWriter: 6 },
  // A wall with a sloped or stepped top edge holds its mean height: an earlier draw saved a party or unheated-space gable at its apex.
  faceHeightsOnOpen: { fixedInWriter: 6 },
  // A roof part member's role names its wall: an earlier rename of the wall kept the old name in some.
  staleRoofRolesOnOpen: { fixedInWriter: 7 },
  // A HEM:FHS model with Open field terrain: an earlier editor set it on new models. The value stays, and the notice asks to check it.
  openFieldTerrainOnOpen: { fixedInWriter: 8 },
  // A HEM:FHS model with no terrain class: an earlier converter ran it with Suburban. Open writes Suburban in, and the notice asks to check it.
  suburbanTerrainOnOpen: { fixedInWriter: 11 },
  // A HEM:FHS heat pump circuit with no controller: an earlier converter ran it with the notional class II at 0/20/21 °C. Open writes it in, and the notice asks to check it.
  heatPumpCircuitControllerOnOpen: { fixedInWriter: 11 },
  // Underfloor heating holds only an underfloor heating product: an earlier editor kept a radiator's type when the type changed.
  staleUfhProductsOnOpen: { fixedInWriter: 12 },
  // A mono roof over a stepped plan is one wing: an earlier fit cut it into wings, so its Junction and Room over could name one.
  monoWingsOnOpen: { fixedInWriter: 13 },
  // A bay's or conservatory's wall keeps its whole line: an earlier turn, mirror or move of the house left the line where it was.
  partHostLinesOnOpen: { fixedInWriter: 14 },
  // A dormer's window centre is the middle of its front wall: an earlier arrow nudge left the centre and cutout behind.
  dormerCentresOnOpen: { fixedInWriter: 14 },
  // A fitted roof's slopes over the loft are cut where the floors under it meet: an earlier draw kept each whole over two floors or more.
  loftFloorCutOnOpen: { fixedInWriter: 15 },
  // Walls under a storey set in by 50 to 100 mm (writer 43 and before), or whose walls close no outline (round a void, writer 15 and before), have the floor zone: an earlier editor read no storey over them.
  voidFloorZoneOnOpen: { fixedInWriter: 44 },
  // A room under a roof that slopes one way: an earlier editor drew it as if under slopes on two sides. The draw on open draws it again; this names its pitch before and after.
  oneSlopeRoomsOnOpen: { fixedInWriter: 17 },
  // A wall a storey above is over in part steps its top: an earlier editor gave it the floor zone over its whole length or none of it.
  partFloorZoneOnOpen: { fixedInWriter: 18 },
  // A roof on walls that fix, or `splitWallTopsOnOpen`, stepped is fitted again on them: an earlier editor fitted it on the walls whole.
  steppedWallRoofsOnOpen: { fixedInWriter: 42 },
  // An estimated tree group carries the tree mark: an earlier estimate named it "Tree N" only, so 3D drew it as a building.
  estimatedTreesOnOpen: { fixedInWriter: 19 },
  // A roof over walls in line whose edge types differ is fitted again with each: an earlier editor drew the longest wall's over them all.
  inLineWallRoofsOnOpen: { fixedInWriter: 20 },
  // A window in a roof's wall stays in it when the roof is drawn again: an earlier draw moved it onto the slope under it.
  roofWallWindowsOnOpen: { fixedInWriter: 22 },
  // A roof (fitted or drawn by hand; heated, flat, thatched or a loft) loses the insulation fields its construction does
  // not take, and a heated slope's insulation location is At rafters: an earlier editor kept a loft's when it changed.
  roofFieldsOnOpen: { fixedInWriter: 23 },
  // A dormer's left and right are as its next draw puts them: an earlier mirror kept the old sides.
  dormerSidesOnOpen: { fixedInWriter: 24 },
  // A type the user gave a roof part's member carries a mark: an earlier editor read it from the type alone.
  typedPartMembersOnOpen: { fixedInWriter: 24 },
  // A heated fitted roof has a wall where a slope's high side stands above a lower slope: an earlier draw left it out.
  roofStepWallsOnOpen: { fixedInWriter: 26 },
  // A fitted roof saved with a fault its fit now has not (an earlier ranking took a cut that is not sound), or a part's roof
  // saved before it closed against the house roof as the fit draws it now.
  faultyRoofsOnOpen: { fixedInWriter: 26 },
  // A fitted roof keeps a wall under 0.3 m whose neighbours meet off the walls: an earlier fit took their corner wherever it landed.
  shortWallCornerRoofsOnOpen: { fixedInWriter: 27 },
  // A room in the roof states the way it slopes as the draw draws it (`room_slopes`), which the converter sends: an
  // earlier editor saved no way, and the converter refuses a room with none.
  roomSlopesOnOpen: { fixedInWriter: 28 },
  // A wall on its ground floor keeps its storey's top: an earlier Use moved its base and kept its height.
  partGroundWallTopsOnOpen: { fixedInWriter: 29 },
  // A tree the address estimate drew is left out of the run until the assessor includes it: an earlier estimate sent
  // it as a solid block all year.
  estimatedTreesLeftOutOnOpen: { fixedInWriter: 30 },
  // A fitted roof keeps to its walls at a step under 0.3 m between parallel walls: an earlier fit put the step on the
  // longer wall's line where that ran the roof past the shorter wall.
  jogPastWallsRoofsOnOpen: { fixedInWriter: 31 },
  // Room over names a whole wing by the wall that named one arm of it: an earlier editor offered the arms only, and a room keeps the one that was chosen.
  roomArmsOnOpen: { fixedInWriter: 32 },
  // A window, door, vent or fan takes the storey and the height of the wall it moves to: an earlier editor left one or both.
  hostedStoreysOnOpen: { fixedInWriter: 33 },
  // An element of another age band states the insulation that its Fabric row gave it: a row is now for the model's age band only.
  bandRowsOnOpen: { fixedInWriter: 34 },
  // The ventilation zone height goes up to the top of the heated space under a roof: an earlier editor saved the storeys' height.
  isEarlierVentilationHeight: { fixedInWriter: 35 },
  // A typed zone height is the zone's mean height: an earlier editor read it as the height of the storeys, beside the space under a fitted roof.
  typedStoreyHeightOnOpen: { fixedInWriter: 35 },
  // A floor area the space labels gave follows them: an earlier editor marked it as typed, so it stayed when a floor changed under them.
  isLabelsFloorArea: { fixedInWriter: 35 },
  // A window moved to a roof lies in the roof: an earlier editor gave it the roof's name and pitch and left its line on the wall it came from.
  windowsLeftOffRoofOnOpen: { fixedInWriter: 35 },
  // A conservatory open to the home keeps the outside wall above its roof: an earlier editor lost it to the internal wall between them.
  openConservatoryWallsOnOpen: { fixedInWriter: 37 },
  // A thermal bridge line stops where a bay or conservatory opens the wall: an earlier editor left it running through the opening.
  wallBridgeLinesOnOpen: { fixedInWriter: 38 },
  // Each heat source has its own entry: an earlier editor saved one with none, or two under one key.
  heatSourceKeysOnOpen: { fixedInWriter: 38 },
  // An existing building's windows followed another ground floor in an earlier converter (a base height below 0 over a basement): `securityRisksOnOpen` lists each window that changes.
  releasedGroundFloor: { fixedInWriter: 39 },
  // A ground floor's exposed perimeter that is not marked as typed is the length of the outside walls round it, less the opening of a bay, which an editor before 43 counted.
  groundPerimetersOnOpen: { fixedInWriter: 43 },
  // A conservatory's roof states the top of its walls as its eaves: an earlier estimate left out the height of their base.
  conservatoryRoofEavesOnOpen: { fixedInWriter: 41 },
  // A wall split for a bay or conservatory has the floor zone only under a floor, the wall over the part too: an earlier editor gave it by the pieces.
  splitWallTopsOnOpen: { fixedInWriter: 42 },
  // Every open.
  wallsOverPartsOnOpen: { everyOpen: 'a bay or conservatory whose wall this open made higher (`splitWallTopsOnOpen`, or a room in the roof drawn from its measurements) gets the outside wall over it that the file has not' },
  securityRisksOnOpen: { everyOpen: 'an earlier editor, a batch edit of a released version or an outside tool saves a window with a security risk that the assessor did not choose: it goes, and the converter gives the window its value from its storey in the building' },
  sectionWidthsOnOpen: { everyOpen: 'a window with one glazing section is that section, so a width on it, as an earlier editor, an outside tool or a hand edit writes it, goes' },
  roofWallConstructionsOnOpen: { everyOpen: 'an earlier editor or an outside tool saves a roof\'s wall with other values than its storey wall, or with part of them: one that states nothing apart from that wall takes all of its construction, and one that does is marked as having its own' },
  partRoofsOnOpen: { everyOpen: 'it reads a bay or conservatory roof as a roof part and changes no value' },
  redrawFittedRoofsOnOpen: { everyOpen: 'a fitted roof an older fit drew another way is drawn again; each other cause has its own writer here' },
  roofPartsFromParametersOnOpen: { everyOpen: 'a roof Vulcan draws is drawn again on open, and an outside tool saves a roof as its parameters' },
  redrawBayFloorsOnOpen: { everyOpen: 'a bay floor Vulcan draws is drawn again on open' },
  projectShadingOnOpen: { everyOpen: 'the other plots of the project are read as they are saved now' },
  lineWidthsOnOpen: { everyOpen: 'a blank width on a drawn line, as an outside tool or a hand edit writes it, takes its drawn length' },
  placeDoorsOnTheirWalls: { everyOpen: 'a door an earlier editor drew was saved with no base: it takes the foot of its wall, where it always stood' },
  placeWallsWithoutBase: { everyOpen: 'a blank wall base, as an outside tool or a hand edit writes it, takes its storey\'s base' },
  rederiveContextShadingFromDrawing: { everyOpen: 'external shading is derived from its drawing' },
  materialLinksOutOnOpen: { fixedInWriter: 44 },
  fillLayerMaterialProperties: { everyOpen: 'a build-up layer that states no material properties, or a former density, takes the library\'s' },
  refitDerivedFabricValues: { everyOpen: 'the values a build-up gives are derived from its layers' },
  elementColumnsOnOpen: { everyOpen: 'a column another tool writes is judged by the pinned target\'s schema' },
} as const satisfies Record<string, OpenFix>;

export type OpenFixName = keyof typeof OPEN_FIXES;
type RunName = { [K in OpenFixName]: (typeof OPEN_FIXES)[K] extends { runBy: string } ? never : K }[OpenFixName];

/**
 * Exported functions named `*OnOpen` that are not open fixes: they change no saved model.
 */
export const NOT_OPEN_FIXES: Readonly<Record<string, string>> = {
  savedCsvOnOpen: 'runs the open fixes of a path that reads the file without opening it',
  savedCsvOnOpenNotice: 'words the notice of savedCsvOnOpen',
  groundFloorsOnOpenMayChange: 'asks whether groundFloorsOnOpen could change a file',
  extraColumnsOnOpen: 'says what open does with a column Vulcan does not write',
  drawOnOpen: 'catches the error of a draw that an open fix runs',
};

/** True when `name` runs on a file stamped `fileWriter`. */
export function openFixDue(name: RunName, fileWriter: number): boolean {
  const fix: OpenFix = OPEN_FIXES[name];
  return !('fixedInWriter' in fix) || fileWriter < fix.fixedInWriter;
}

/**
 * True for a file the releases of 19 and 20 December 2026 saved (writers 18 and 19): their draws left planes of a roof one
 * floor zone off the rest (roofPart.ts `movedByZone`). An earlier writer's roof a floor zone off its walls has its own fix
 * (`liftedRoofsOnOpen`, `loweredRoomRoofsOnOpen`).
 */
export const roofsMovedByZoneDue = (fileWriter: number): boolean => fileWriter === 18 || fileWriter === 19;

/** The open fix `name` on a file stamped `fileWriter`: `run()` when it is due, else `skipped`. */
export function runOpenFix<T>(name: RunName, fileWriter: number, run: () => T, skipped: T): T {
  return openFixDue(name, fileWriter) ? run() : skipped;
}
