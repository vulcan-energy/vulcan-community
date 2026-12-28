// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The open fix registry (openFixes.ts). The open sequence is read with the TypeScript compiler: every
// function it calls is an open fix run through runOpenFix, or one this file names as changing no model.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CURRENT_VULCAN_WRITER, NOT_OPEN_FIXES, OPEN_FIXES, openFixDue, withWriterRow, writerRow } from '../openFixes';

const ROOT = join(import.meta.dirname, '../../../../..');
const SOURCE_DIRS = ['geometry-editor/src', '../apps/cli/src', '../apps/geometry-editor/src'].map((dir) => join(ROOT, dir));
const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(path);
  return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
});
const files = SOURCE_DIRS.flatMap(sources).map((path) => ({
  path, name: relative(ROOT, path), source: ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true),
}));
type File = (typeof files)[number];
const fixes = OPEN_FIXES as Record<string, { fixedInWriter?: number; runBy?: string; everyOpen?: string }>;
const isFix = (name: string) => Object.hasOwn(fixes, name);

/**
 * The open sequence: the functions an open runs, by file. Every call they make outside a runOpenFix run
 * is a read below or a closure of their own.
 */
const OPEN_SEQUENCE: Record<string, readonly string[] | 'all'> = {
  'geometry-editor/src/stores/geometryStore/slices/ioSlice.ts': ['applyCsvDocument', 'templateValuesOnOpen', 'typedCeilingsOnOpen', 'applyTemplateValues', 'waitForElementColumns'],
  'geometry-editor/src/lib/savedCsvOnOpen.ts': 'all',
  'geometry-editor/src/lib/zonesFromDrawing.ts': 'all',
};

/**
 * What the open sequence calls that changes no saved model: it reads the file into the model as
 * saved (before the open's baseline), works out a notice, a check or a value to compare, or keeps
 * the store's own state (history, notices, waits). A new call that changes the model is an open fix
 * (OPEN_FIXES), never a name added here.
 */
const OPEN_SEQUENCE_READS = new Set([
  // The file as saved: parse, ids, floors, zones, hosts, defaults, the read of each row.
  'parseCsvToGeometry', 'reuseKnownIds', 'emptyKnownIds', 'repeatedNameIds', 'invalidatePendingDefaultsWork',
  'normalizeDefaultsPathForMetadata', 'defaultsReadPathAttempts', 'tryReadFirstAvailable', 'loadDefaultsWithRetry', 'isWorkspaceUnavailableError',
  'openedFabricPreset', 'standardDefaultsPath', 'resolveGuideOverlayForFloor', 'resolveGuideOverlaySourceForFloor', 'applyFloorHeightOverrides',
  'applyFloorBaseHeightOverrides', 'applyFloorZones', 'deriveFloorsFromElements', 'calculateGroundFloorArea', 'calculateSuggestedVentilationHeight',
  'storeyStackHeight', 'storeyWallFoot', 'calculateDwellingLengthWidthFromGroundElements', 'calculateDwellingDetailsSuggestion',
  'calculateSuggestedVentilationBaseHeight', 'aggregateDwellingCounts', 'dwellingCountZoneIds', 'systemsRowVentilationBaseHeight',
  'createElementNameLookup', 'importedMechanicalVentilationByName', 'importedTerminalHostByName', 'importedOpaqueByName',
  'resolveThermalBridgeLinearFloorIdAfterHostsReady', 'resolvePhysicalZElementStoreyForCsvLoad', 'resolveMechanicalVentilationDuctworkStoreyForCsvLoad', 'resolveMechanicalVentilationTerminalStoreyForCsvLoad', 'withEffectiveStoreyHeights', 'deriveSlopedPolygonOrientation360',
  'isSlopedFabricEnvelopePolygon', 'polygonAreaCentroid', 'drawnLineBearing360', 'effectiveDrawnBearing',
  'getParentOrientation360', 'isOrientationPitchAxis', 'isWallLikeLineElement', 'facesOutside', 'facingHost', 'hostFacing', 'takesHostFacing',
  'isFanHost', 'isMvhrTerminalHost', 'getParentByName', 'getDrawnStoredArea',
  'calculateDerivedFloorArea', 'calculateLegacyDerivedFloorArea', 'calculateDerivedHeight', 'calculateLegacyMeanZoneHeight',
  'calculateLegacyStoreyWeightedHeight', 'heatedSpace', 'measureZoneDrawing', 'analyzeZoneSpaceLabels', 'zoneValueReason', 'isSavedStoreyHeight',
  'isOverrideDescriptorAuthoritative', 'acceptsSuspendedShieldLocation', 'metadataFillRoot', 'provenanceTableFromMetadata', 'editorFloorsAndElementsForParsedCsv', 'parseCsvSections',
  'parseCsvLine', 'formatGeometryCsvField', 'readExtraJsonRecord', 'parseJson', 'savedRowOf', 'cannotFindRow', 'String', 'Number', 'elementCsvSection',
  // What a fix or a notice reads.
  'getElementGrossArea', 'getElementEffectiveArea',
  'targetRules', 'targetSchemaMode', 'hasFabricPresetRules', 'fabricPresetRulesFailure', 'modelRulesReady', 'modelRulesFailure', 'fabricPresetForTarget',
  'followedElementsById', 'groundUWholeBasement', 'hasGroundUValueCalculator', 'groundFloorsOnOpenMayChange', 'statedBuildType',
  'getHemieBundle', 'constructionOf', 'ownsConstruction', 'isSecurityRiskChosen', 'roofParameters', 'outlineAsFitted', 'eavesWalls', 'parametersOnlyRoofAnchors', 'fittedRoofAnchors', 'openAreasToCheck',
  'coerceElementToStrictestNumericTyping', 'isRecord', 'numericClose', 'roundToTwoDecimals', 'zoneRowKey', 'zoneCells', 'Boolean',
  // The open's notices and its own state: the baseline, waits, history, selection.
  'openNoticeLine', 'oneSlopeRoomLines', 'leftUnhosted', 'openedNotice', 'openNoticeKinds', 'appendedLateNotice', 'replacedValuesNotice', 'placementReasons', 'savedMetadataReason',
  'rederivedShadingChanges', 'namedRowLine', 'lostValuesWarning', 'uncheckedValuesNotice', 'renamedPresetLine', 'plainMessageError',
  'withWriterRow', 'openedCsvVersion', 'roofsMovedByZoneDue', 'openNoticeLeftOut', 'ventilationHeightLeftOut', 'whenRulesArrive', 'cancelRulesWaits', 'rememberIds', 'survivingSelection', 'set', 'get', 'runOpenFix', 'openFixDue',
]);
/**
 * What the open sequence derives on every open, as an edit derives it: the same for any writer, so a
 * file this Vulcan saved opens unchanged (the last test proves it on the transform fixtures).
 * A value an older writer got wrong is an open fix (OPEN_FIXES), never an entry here.
 */
const LOAD_DERIVATIONS: Record<string, string> = {
  mergeThermalBridgeExtraJsonFloorId: "a thermal bridge's storey, from its saved floor id or host",
  mergeServiceLineExtraJsonFloorId: "a pipe's or duct's storey, from its saved floor id",
  ingestThermalBridgeLinearPostParse: "a thermal bridge's host storey",
  hostedSlopedOpeningEavesFirst: "a rooflight's corner order, its low edge first, from its roof",
  deriveFromHostRoof: "a panel's pitch, facing and base, from its roof",
  buildTransparentHostDerivedPatch: "a rooflight's pitch, facing and base, from its roof",
  reconstructSlopedDimensionOverrideFlags: "which sloped sizes are the user's, from the saved values",
  reconstructPvHostLinkAndOverrideFlags: "a panel's link to its roof, and which of its values are the user's",
  migrateElementsToNormalized: "the store form of the saved rows",
  ownFacingPatch: "a hosted element's facing, from its host",
  applySpaceLabelsToZonesAndCompliance: "a zone's areas, from its space labels",
  deriveZoneProperties: "a zone's volume, from its area and height",
  measureZoneDrawing: "what the drawing gives a zone, which the two entries beside it read",
  zoneVolume: "a zone's volume, from the area its space labels give",
  savedZones: "which of a zone's values the assessor typed, from the saved values",
  zonesFromDrawing: "a zone's floor area, height and volume, from the drawing and its space labels",
  fillSuspendedFloorDefaults: "a suspended floor's blank defaults, as an edit fills them",
  absentMetadataRowFill: "a setting with no row in the file, filled with its default",
  'get().syncAutoGeneratedElementNames': "an element's automatic name, from where it is",
};
/** The store calls the open sequence makes (`get().x(…)`) that change no saved model. */
const STORE_READS = new Set(['get().generateCSV', 'get().seedHistory', 'get().floorsForZones', 'get().writeAs', 'get().asDocumentLoad',
  // The file as saved, before the baseline: its settings, its storeys and the names the editor gives.
  'get().ensureFloorForZ', 'get().setGlobalOrientationOffset', 'get().setJunctionPsiDefaultsPath', 'get().setDetailedBridgePsiProfile',
  'get().replaceComplianceSettings',
  // The view.
  'get().closeSpaceLabeller', 'get().setCurrentFloor']);

const fixName = (call: ts.CallExpression): string | undefined => {
  const arg = call.arguments[0];
  return ts.isIdentifier(call.expression) && call.expression.text === 'runOpenFix' && arg && ts.isStringLiteral(arg) ? arg.text : undefined;
};
/** The runOpenFix call whose run (third argument) holds `node`, if any. */
const runHolding = (node: ts.Node): ts.CallExpression | undefined => {
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const call = at.parent;
    if (ts.isCallExpression(call) && fixName(call) !== undefined && call.arguments[2] === at) return call;
  }
  return undefined;
};
const walk = (node: ts.Node, visit: (node: ts.Node) => void) => { visit(node); node.forEachChild((child) => walk(child, visit)); };
const at = (file: File, node: ts.Node) => `${file.name}:${file.source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
/** The names a function declares inside itself: its closures, values and parameters. */
const ownNames = (fn: ts.Node): Set<string> => {
  const names = new Set<string>();
  walk(fn, (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isParameter(node)) && node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) names.add(node.name.text);
  });
  return names;
};
const sequenceFunctions = (file: File): ts.Node[] => {
  const wanted = OPEN_SEQUENCE[file.name];
  if (!wanted) return [];
  if (wanted === 'all') return [file.source];
  const found: ts.Node[] = [];
  walk(file.source, (node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name) && wanted.includes(node.name.text)) found.push(node);
  });
  expect(found.map((node) => ((node as ts.FunctionDeclaration).name as ts.Identifier).text).sort()).toEqual([...wanted].sort());
  return found;
};

describe('the open fix registry', () => {
  it('runs every function of the open sequence that can change the model as a listed open fix', () => {
    const unlisted: string[] = [];
    for (const file of files) {
      for (const fn of sequenceFunctions(file)) {
        // Its closures, and the other functions of the sequence (each read here too).
        const own = new Set([...ownNames(fn), ...Object.values(OPEN_SEQUENCE).flatMap((names) => (names === 'all' ? [] : names))]);
        walk(fn, (node) => {
          if (!ts.isCallExpression(node) || runHolding(node)) return;
          const callee = node.expression;
          if (ts.isIdentifier(callee)) {
            if (isFix(callee.text)) unlisted.push(`${at(file, node)}: ${callee.text} outside its runOpenFix`);
            else if (!own.has(callee.text) && !OPEN_SEQUENCE_READS.has(callee.text) && !(callee.text in LOAD_DERIVATIONS)) unlisted.push(`${at(file, node)}: ${callee.text}`);
          } else if (ts.isPropertyAccessExpression(callee) && ts.isCallExpression(callee.expression)
            && ts.isIdentifier(callee.expression.expression) && callee.expression.expression.text === 'get') {
            const name = `get().${callee.name.text}`;
            if (!STORE_READS.has(name) && !(name in LOAD_DERIVATIONS)) unlisted.push(`${at(file, node)}: ${name}`);
          }
        });
      }
    }
    expect(unlisted.join("\n")).toBe("");
  });

  // A writer fault runs only through its runOpenFix. An every-open fix is a derivation the editor may run on an edit too.
  it('names each writer fault only in its runOpenFix: never aliased, passed on, or called in what a skipped fix gives', () => {
    const outside: string[] = [];
    const home = (name: string) => files.find((file) => file.source.statements.some((statement) =>
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name))));
    for (const file of files) {
      if (file.name.endsWith('geometry/io/openFixes.ts')) continue;
      walk(file.source, (node) => {
        if (ts.isImportSpecifier(node) && isFix((node.propertyName ?? node.name).text) && node.propertyName) {
          outside.push(`${at(file, node)}: ${node.propertyName.text} imported as ${node.name.text}`);
        }
        if (!ts.isIdentifier(node) || !isFix(node.text) || fixes[node.text]!.everyOpen) return;
        const parent = node.parent;
        if (ts.isTypeQueryNode(parent)) return;
        // Its own name, an import or export of it, a property of that name, or a mention in its own file.
        if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name === node) return;
        if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return;
        if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node)) return;
        if (home(node.text) === file) return;
        const run = runHolding(node);
        if (fixes[node.text]!.runBy || !run || fixName(run) !== node.text) outside.push(`${at(file, node)}: ${node.text}`);
      });
      // A runOpenFix names a listed fix that may be run, and its run calls it.
      walk(file.source, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = fixName(node);
        if (name === undefined) return;
        if (!isFix(name) || fixes[name]!.runBy) outside.push(`${at(file, node)}: runOpenFix('${name}') is no fix it runs`);
        let calls = false;
        walk(node.arguments[2]!, (inner) => { if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === name) calls = true; });
        if (!calls) outside.push(`${at(file, node)}: runOpenFix('${name}') does not call ${name}`);
      });
    }
    expect(outside.join("\n")).toBe("");
  });

  it('lists every exported function named *OnOpen, as an open fix or as one that changes no model', () => {
    const named = files.flatMap((file) => [...file.source.getFullText().matchAll(/export (?:function|const) (\w+OnOpen)\b/g)].map((match) => match[1]!));
    expect(named.filter((name) => !isFix(name) && !(name in NOT_OPEN_FIXES))).toEqual([]);
  });

  it('keys each writer fault to a writer this Vulcan stamps, and the stamp is the newest such writer', () => {
    const keyed = Object.values(fixes).flatMap((fix) => (fix.fixedInWriter === undefined ? [] : [fix.fixedInWriter]));
    expect(Math.max(...keyed)).toBe(CURRENT_VULCAN_WRITER);
    for (const fix of Object.values(fixes)) if (fix.runBy) expect(isFix(fix.runBy)).toBe(true);
  });

  it('runs a writer fault on a file with no stamp or an older one, and never on one this writer saved', () => {
    expect(openFixDue('liftedRoofsOnOpen', 0)).toBe(true);
    expect(openFixDue('liftedRoofsOnOpen', CURRENT_VULCAN_WRITER)).toBe(false);
    expect(openFixDue('projectShadingOnOpen', CURRENT_VULCAN_WRITER)).toBe(true);
    expect(withWriterRow(`a\n${writerRow(0)}\nb`, 1)).toBe(`a\n${writerRow(1)}\nb`);
  });
});
