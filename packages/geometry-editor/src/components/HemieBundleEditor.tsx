// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The part editor for a bay window or a conservatory: one panel for the whole part, opened by a
// click on any of its members. Header (kind, name, host wall), the measurements in HEM:EPC's
// terms (drawn values say so), the choices, one notice line, the member list and the actions.
// A committed change redraws the members in place; what the user set on a member (its fabric,
// a window's opening type) stays.

import { useState, type ReactNode } from 'react';
import type { BuildingElementOpaque, Element } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { useTargetRules } from '../hooks/useTargetRules';
import { openFabricTab } from '../lib/fieldSource';
import { changeWithUndo } from '../lib/undoToast';
import { hemieConstructionSetting } from '../lib/hemieFabric';
import { targetValidationIssues, type IssueAction } from '../lib/buildErrorDisplay';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { changedSinceCheck, type IssueFix } from '../types/buildErrors';
import {
  bayCoveredAbove,
  bayParametersProblem,
  bayShape,
  bayWindowsDrawn,
  conservatoryGlazingOpeningType,
  conservatoryParametersProblem,
  detachHemieBundle,
  drawHemieBundle,
  getHemieBundle,
  getHemieBundleMembers,
  hemieBundleHost,
  hemieBundleHostProblem,
  hemieBundleMissing,
  hemieBundleParameters,
  hemieBundleParts,
  parseRoofRole,
  partFixDeletes,
  partIssueElements,
  partRoofMembers,
  planBundleRename,
  withConservatoryGlazingOpeningType,
  type BayParameters,
  type BayWindow,
  type ConservatoryParameters,
  WINDOW_OPENING_TYPES,
  openingTypeBulkWindows,
  windowSections,
  withOpeningType,
} from '../lib/hemieBundles';
import { Labelled, TipLabel, type TipKind } from './PartFieldLabel';
import { CompactSegmentedControl } from './WindowDetailControls';
import { StandardDropdown } from './StandardDropdown';
import { StandardInput } from './StandardInput';
import { drawRoofPart, fitRoofPart, partRoofParameters, ROOF_SHAPE_LABELS, roofAnchor, roofBlankNotice, roofEpcNotes, roofOutline, roofOutlineChanged, roofParameters, roofPitchDegrees, roofShape, type RoofParameters } from '../lib/roofPart';
import { fhsFloorCodeForCanvasFloor } from '../lib/storeySemantics';
import { RoofPartFields, type RoofPartView } from './RoofPartFields';
import './HemieBundleEditor.css';

type Parameters = BayParameters & ConservatoryParameters;
type Edits = Partial<Record<keyof Parameters | keyof RoofParameters, unknown>>;

const SPACE_TYPES = ['corridor', 'garage', 'roof void', 'stairwell'] as const;
const fmt = (n: number) => String(roundToTwoDecimals(n));
const BAY_WINDOW_KEYS = ['frontWindow', 'leftWindow', 'rightWindow'] as const;

/** What a field kind needs from the part editor: the draft, the host and how to commit. */
interface FieldKit {
  draft: Parameters;
  host: BuildingElementOpaque | null;
  all: Element[];
  level: number;
  epc: boolean;
  commit: (next: Edits) => void;
  input: (key: keyof Parameters, label: string, placeholder?: string, unit?: string) => ReactNode;
  numberField: (key: keyof Parameters, label: string, options?: { unit?: string; placeholder?: string; source?: string; tip?: string }) => ReactNode;
  /** The part's roof: a roof part over it (Edit ›), or none yet (Add roof). */
  roofRow: ReactNode;
  edits: Edits;
  setEdits: (edits: Edits) => void;
  /** The glazing of its walls and roof. */
  glazing: Element[];
  /** A conservatory has its roof (a roof part over it). */
  hasRoof: boolean;
}

/** A bay's parameters with a window given width 0 taken out: 0 is how a window is removed. */
function withoutRemovedWindows(p: Parameters): Parameters {
  const out = { ...p };
  for (const key of BAY_WINDOW_KEYS) if (out[key]?.width === 0) delete out[key];
  return out;
}

const blank = (value: unknown) => value === undefined || value === '';

/** The conservatory fields shown only when it is entered (heated and open to the dwelling). */
const CONSERVATORY_ENTERED_FIELDS = new Set(['wallHeight', 'dwarfWallHeight', 'roofGlazingFraction']);

/** The labels of a conservatory's required fields still blank, in panel order (Roof glazed once it has a roof). */
function blankRequired(draft: Parameters, epc: boolean, hasRoof: boolean): string[] {
  const fields: Array<[string, boolean]> = !epc || draft.conservatoryType === 'non-separated'
      ? [
          ['Dwarf wall', blank(draft.dwarfWallHeight)],
          ['Roof glazed', hasRoof && blank(draft.roofGlazingFraction)],
        ]
      : [
          ['Not entered in the EPC', epc && !draft.conservatoryType],
          ['Unheated space type', epc && draft.conservatoryType === 'unheated' && !draft.adjacentSpaceType],
        ];
  return fields.flatMap(([label, empty]) => (empty ? [label] : []));
}

/** Remount per part (`key` its bundle id): field edits not yet committed belong to one part. */
export function HemieBundleEditor({
  anchor,
  markedId,
  onEditMembers,
  onRedrawn,
  onDone,
  onDelete,
  onOpenPart,
}: {
  anchor: Element;
  /** The member clicked: marked in the parts list. */
  markedId: string;
  /** Opens these members' own editor (one member, or a row of them together). */
  onEditMembers: (ids: string[]) => void;
  /** The part was redrawn: these are its members now (a roof or windows may have come or gone). */
  onRedrawn: (ids: string[]) => void;
  onDone: () => void;
  onDelete: () => void;
  /** Opens another part's editor: a conservatory's roof, or the part a roof is over. */
  onOpenPart: (anchorId: string) => void;
}) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const { constructionBands: epc } = useTargetRules();
  const [edits, setEdits] = useState<Edits>({});
  const all = Object.values(elementsById);
  const tag = getHemieBundle(anchor)!;
  const isBay = tag.kind === 'bay';
  const isRoof = tag.kind === 'roof';
  const name = tag.bundle_name ?? anchor.name;
  const members = getHemieBundleMembers(all, tag.bundle_id);
  // A part's roof is a roof part over it; its slopes and glazing are listed with its parts.
  const ownRoof = isRoof ? [] : partRoofMembers(all, tag.bundle_id);
  // A part's roof links back to its part.
  const roofOf = isRoof ? roofParameters(anchor)?.part : undefined;
  const roofOfAnchor = roofOf ? all.find((e) => getHemieBundle(e)?.bundle_id === roofOf && getHemieBundle(e)?.parameters) : undefined;
  const host = hemieBundleHost(anchor, all);
  const draft = { ...hemieBundleParameters(anchor, all), ...edits } as Parameters;
  const problem = host ? (isBay ? bayParametersProblem(host, withoutRemovedWindows(draft)) : conservatoryParametersProblem(host, draft as ConservatoryParameters)) : null;
  const hostProblem = hemieBundleHostProblem(anchor, all);
  // A roof saved as drawn: an edit does not redraw it until it is refitted, as the roof editor says.
  const ownRoofAnchor = roofAnchor(ownRoof);
  const ownRoofDrawn = !!ownRoofAnchor && !!roofParameters(ownRoofAnchor)?.drawn;
  const level = Math.floor(anchor.coordinates[0]?.z ?? 0);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  /** Why the last rename, or the last roof change, did not go through. */
  // Why the last rename, roof fit or Place again was not drawn.
  const [problems, setProblems] = useState<{ rename?: string | null; roof?: string | null; draw?: string | null }>({});
  const renameProblem = problems.rename ?? null;
  const roofProblem = problems.roof ?? null;
  const drawProblem = problems.draw ?? null;
  const setRenameProblem = (rename: string | null) => setProblems((p) => ({ ...p, rename }));
  // Fitted with the values on screen, so the section, ridge and notice follow each edit.
  const roof = isRoof ? roofView(anchor, all, edits as Partial<RoofParameters>) : null;
  // Planes saved as drawn are kept until refitted, as an outline that changed is.
  const roofDrawn = isRoof && !!roof?.parameters.drawn;
  const roofChanged = isRoof && (roofDrawn || roofOutlineChanged(anchor, all));
  const notice = roofProblem ?? drawProblem ?? problem ?? hostProblem ?? hemieBundleMissing(anchor, all, epc) ?? (ownRoofDrawn ? 'Roof as drawn' : null);
  const roofNotice = roof
    ? roof.problem ?? roofProblem ?? (roof.outline ? roofBlankNotice(name, roof.outline, roof.parameters) : null) ?? (roofDrawn ? 'Roof as drawn' : roofChanged ? 'Outline changed: refit the roof' : null)
    : null;
  const roofNotes = roof ? [...('fit' in roof && roof.fit ? roof.fit.notes : []), ...(epc ? roofEpcNotes(roof) : [])] : [];
  const blankFields = isRoof || isBay ? [] : blankRequired(draft, epc, ownRoof.length > 0);
  const firstBlank = blankFields[0];

  /** Makes the part's members ordinary elements at once; the toast's Undo puts the part back. */
  const detach = () => {
    const what = isRoof ? 'separate roof planes' : `separate elements${isBay ? '' : ' and is not entered as a conservatory'}`;
    changeWithUndo(store, `Detached '${name}'. It is now ${members.length} ${what}.`, () => detachHemieBundle(store.getState(), tag.bundle_id));
    onDone();
  };

  /** Renames the part and the members named after it (`planBundleRename`). */
  const rename = (raw: string) => {
    setNameDraft(null);
    const plan = planBundleRename(anchor, raw, all);
    if (!plan) return;
    if ('problem' in plan) {
      setRenameProblem(plan.problem);
      return;
    }
    const { stem, renamed } = plan;
    setRenameProblem(null);
    const state = store.getState();
    for (const member of renamed) state.updateElement(member.id, { name: member.name });
    const current = store.getState().elementsById[anchor.id];
    state.updateElement(anchor.id, { extra_json: { ...current.extra_json, hemie_bundle: { ...getHemieBundle(current), bundle_name: stem } } });
  };

  /** Refits the roof with these parameters (undefined clears one). */
  const commitRoof = (next: Partial<RoofParameters>) => {
    const parameters = Object.fromEntries(
      Object.entries({ ...roofParameters(store.getState().elementsById[anchor.id] ?? anchor), ...edits, ...next }).filter(([, value]) => value !== undefined),
    ) as unknown as RoofParameters;
    const drawn = drawRoofPart(store.getState(), parameters, store.getState().elementsById[anchor.id] ?? anchor);
    setProblems((p) => ({ ...p, roof: 'problem' in drawn ? drawn.problem : null }));
    // Typed values stay on screen while they cannot be drawn, as for the other parts.
    setEdits('problem' in drawn ? { ...edits, ...next } : {});
    if (!('problem' in drawn)) onRedrawn(getHemieBundleMembers(Object.values(store.getState().elementsById), tag.bundle_id).map((member) => member.id));
  };

  /** Refits a conservatory's roof saved as drawn, as Refit does in the roof editor. */
  const refitOwnRoof = () => {
    const roofNow = store.getState().elementsById[ownRoofAnchor!.id];
    const drawn = drawRoofPart(store.getState(), { ...roofParameters(roofNow)!, outline: undefined }, roofNow);
    setProblems((p) => ({ ...p, roof: 'problem' in drawn ? drawn.problem : null }));
  };

  /** Draws the part with these parameters; typed values stay on screen while they cannot be drawn. */
  const commit = (next: Edits) => {
    if (isRoof) {
      commitRoof({});
      return;
    }
    // A conservatory not entered hides its entered-only fields: a value typed there and not drawn goes.
    const pending = tag.kind === 'conservatory' && ({ ...draft, ...next } as ConservatoryParameters).conservatoryType !== 'non-separated'
      ? Object.fromEntries(Object.entries(edits).filter(([key]) => !CONSERVATORY_ENTERED_FIELDS.has(key)))
      : edits;
    const parameters = withoutRemovedWindows(Object.fromEntries(
      Object.entries({ ...hemieBundleParameters(anchor, all), ...pending, ...next }).filter(([, value]) => value !== undefined && value !== ''),
    ) as unknown as Parameters);
    if (!host) {
      setEdits({ ...pending, ...next });
      return;
    }
    const drawn = drawHemieBundle(store.getState(), tag.kind, host, parameters, anchor);
    setEdits('problem' in drawn ? { ...pending, ...next } : {});
    if (!('problem' in drawn)) {
      onRedrawn(getHemieBundleMembers(Object.values(store.getState().elementsById), tag.bundle_id).map((member) => member.id));
    }
  };

  const input = (key: keyof Parameters, label: string, placeholder?: string, unit = 'm') => (
    <StandardInput
      type="number"
      // A stored value shows to 3 decimals (a dwarf wall read from a saved fraction is exact, not round).
      value={draft[key] === undefined ? '' : key in edits ? String(draft[key]) : String(Math.round(Number(draft[key]) * 1000) / 1000)}
      unit={unit}
      step="0.01"
      aria-label={label}
      aria-invalid={blankFields.includes(label) ? true : undefined}
      placeholder={placeholder}
      onChange={(e) => setEdits({ ...edits, [key]: e.target.value === '' ? undefined : Number(e.target.value) })}
      // Leaving a field unchanged (as after the focus on placing) redraws nothing, so adds no undo step.
      onBlur={() => { if (key in edits) commit({}); }}
      onKeyDown={(e) => { if (e.key === 'Enter') commit({}); }}
      variant="ghost"
      size="md"
    />
  );
  const roofRow = (
    <PartRoofRow
      partId={tag.bundle_id}
      kind={isBay ? 'Bay' : 'Conservatory'}
      roof={ownRoof}
      all={all}
      onOpenPart={onOpenPart}
      onProblem={(roof) => setProblems((p) => ({ ...p, roof }))}
    />
  );
  const kit: FieldKit = {
    roofRow,
    edits,
    setEdits,
    // Its walls' and roof's glazing, with any drawn by hand on its roof's slopes (entered as its roof glazing).
    glazing: [...members, ...ownRoof, ...all.filter((w) => !getHemieBundle(w) && ownRoof.some((plane) => plane.name === w.parent_element))]
      .filter((m) => m.type === 'BuildingElementTransparent'),
    hasRoof: ownRoof.length > 0,
    draft,
    host,
    all,
    level,
    epc,
    commit,
    input,
    numberField: (key, label, options = {}) => (
      <Labelled label={label} tip={options.tip} kind={isBay ? 'Bay' : 'Conservatory'}
        source={draft[key] === undefined ? options.source : undefined}>
        {input(key, label, options.placeholder, options.unit)}
      </Labelled>
    ),
  };

  const parts = hemieBundleParts([...members, ...ownRoof]);
  const marked = parts.find((part) => part.ids.includes(markedId));
  const where = roof ? (roofOf ? 'over the footprint' : `over ${fhsFloorCodeForCanvasFloor(roof.parameters.level)}`) : host ? `on ${host.name}` : null;

  return (
    <div className="element-creator part-editor">
      {roofOfAnchor ? (
        <div className="part-back-link">
          <button type="button" className="field-source-note__link" onClick={() => onOpenPart(roofOfAnchor.id)}>
            ‹ {getHemieBundle(roofOfAnchor)!.bundle_name ?? roofOfAnchor.name}
          </button>
        </div>
      ) : null}
      {/* Row 1, as the element editor's: the part's kind, its name and where it stands, on the drag handle's line. */}
      <div className="element-editor-header element-editor-header--rows">
        <span className="controls-label element-editor-header__title part-editor__kind">{isRoof ? 'Roof' : isBay ? 'Bay' : 'Conservatory'}</span>
        <div className="element-editor-header__name">
          <StandardInput
            type="text"
            value={nameDraft ?? name}
            aria-label="Part name"
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            variant="ghost"
            size="md"
            className="element-editor-name-input"
          />
        </div>
        {/* One line: a long host name ends in "…", in full on hover. */}
        <span className="part-editor__host" title={where ?? undefined}>{where}</span>
      </div>
      {/* Just after placing, GeometryCanvas focuses this field (a choice: its first option). */}
      <div className="part-editor__body" data-first-blank={firstBlank}>
        {roof ? <RoofPartFields view={roof} epc={epc} commit={commitRoof} /> : isBay ? <BayFields kit={kit} /> : <ConservatoryFields kit={kit} />}
        {renameProblem ?? (roof ? roofNotice : notice)
          ? <div className="field-source-note part-editor__notice" role="alert">{renameProblem ?? (roof ? roofNotice : notice)}</div>
          : null}
        {isRoof ? null : (
          <PartIssues anchor={anchor} members={[...members, ...ownRoof]} host={host} epc={epc} detach={detach}
            onProblem={(drawProblem) => setProblems((p) => ({ ...p, draw: drawProblem }))} onRedrawn={onRedrawn} />
        )}
        {roofNotes.map((text) => <div key={text} className="field-source-note">{text}</div>)}
        <div className="part-editor__divider" />
        <Labelled label="Parts" tip="parts" kind={isRoof ? 'Roof' : isBay ? 'Bay' : 'Conservatory'}>
          <div className="part-editor__chips">
            {parts.map((part) => (
              <button
                key={part.label}
                type="button"
                className={`part-editor__chip${part === marked ? ' is-marked' : ''}`}
                aria-pressed={part === marked}
                onClick={() => onEditMembers(part.ids)}
              >
                {part.label}{part.mixed ? ' · Mixed' : ''}
              </button>
            ))}
          </div>
          {roof && epc && roof.parameters.use === 'vaulted' ? (
            // HEM:EPC has no default for a vaulted ceiling: Fabric › Pitched roof holds loft fields only.
            <div className="field-source-note" title="HEM:EPC has no default for a vaulted ceiling.">Enter a U-value for each slope.</div>
          ) : roof && roof.parameters.use === 'room' ? (
            <>
              <div className="field-source-note">
                Slopes from{' '}
                <button type="button" className="field-source-note__link" onClick={() => openFabricTab(epc ? hemieConstructionSetting('heated_pitched_roof') : undefined)}>
                  Fabric › Heated pitched roof
                </button>
                .
              </div>
              {members.some((m) => parseRoofRole(getHemieBundle(m)?.role ?? '')?.kind === 'void') ? (
                <div className="field-source-note">
                  Voids from{' '}
                  <button type="button" className="field-source-note__link" onClick={() => openFabricTab(epc ? hemieConstructionSetting('unheated_pitched_roof') : undefined)}>
                    Fabric › Pitched roof
                  </button>
                  .
                </div>
              ) : null}
            </>
          ) : roof && !roof.parameters.part ? (
            <div className="field-source-note" title={roof.parameters.use === 'vaulted' ? 'A U-value set on a slope replaces it.' : undefined}>
              {roof.parameters.use === 'vaulted' ? 'Slopes' : 'Loft insulation'} from{' '}
              <button type="button" className="field-source-note__link" onClick={() => openFabricTab(epc ? hemieConstructionSetting('unheated_pitched_roof') : undefined)}>
                Fabric › Pitched roof
              </button>
              .
            </div>
          ) : null}
        </Labelled>
      </div>
      <div className="element-creator-sticky-footer">
        <div className="form-actions element-editor-actions-row element-editor-actions-row--three">
          <div className="element-editor-footer-group">
            {roofChanged || ownRoofDrawn ? (
              <button type="button" className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary" onClick={() => (roofChanged ? commitRoof({ outline: undefined }) : refitOwnRoof())}>Refit</button>
            ) : host && hostProblem ? (
              <button type="button" className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary" onClick={() => commit({})}>Place again</button>
            ) : (
              <button type="button" className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary" onClick={onDone}>Done</button>
            )}
            <button type="button" className="btn editor-action-btn editor-action-btn--secondary" onClick={detach}>Detach</button>
          </div>
          <div className="element-editor-footer-group element-editor-footer-group--danger">
            <button type="button" className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger" onClick={onDelete}>Delete</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The live check's errors on a bay's or conservatory's members (its roof's too) and on the windows and
 * doors drawn in its walls, each with the converter's one fix (`IssueFix`) as one undo step. A field's error stays
 * on its member's own editor.
 */
function PartIssues({ anchor, members, host, epc, detach, onProblem, onRedrawn }: {
  anchor: Element;
  members: Element[];
  host: BuildingElementOpaque | null;
  epc: boolean;
  detach: () => void;
  onProblem: (problem: string | null) => void;
  onRedrawn: (ids: string[]) => void;
}) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const targetValidation = useGeometryStore((s) => s.targetValidation);
  const zones = useGeometryStore((s) => s.zones);
  const epcForm = usesEpcGlobalValues(useTargetRules().requiredMetadataRows);
  const all = Object.values(elementsById);
  const tag = getHemieBundle(anchor)!;
  const name = tag.bundle_name ?? anchor.name;

  /** Draws the part again from its saved values on its host wall. */
  const placeAgain = (wall: BuildingElementOpaque) => {
    changeWithUndo(store, `Placed '${name}' again on '${wall.name}'.`, () => {
      const drawn = drawHemieBundle(store.getState(), tag.kind, wall, hemieBundleParameters(anchor, all)!, anchor, epc);
      onProblem('problem' in drawn ? drawn.problem : null);
    });
    onRedrawn(getHemieBundleMembers(Object.values(store.getState().elementsById), tag.bundle_id).map((member) => member.id));
  };
  const fixAction = (fix: IssueFix | undefined, element: Element): IssueAction | undefined => {
    if (fix === 'place_again') return host ? { label: 'Place again', run: () => placeAgain(host) } : undefined;
    if (fix === 'detach') return { label: 'Detach', run: detach };
    const going = fix === 'delete' ? partFixDeletes(element, all) : [];
    if (!going.length) return undefined;
    const label = going.length > 1 ? 'Delete windows' : going[0]!.type === 'BuildingElementTransparent' ? 'Delete window' : 'Delete door';
    return {
      label,
      run: () => changeWithUndo(store, `Deleted ${going.map((e) => `'${e.name}'`).join(', ')}.`, () => store.getState().removeElements(going.map((e) => e.id))),
    };
  };

  const checked = targetValidationIssues(targetValidation, { zones, elements: all }, { epcForm }).elements;
  const issues = partIssueElements(members, all).flatMap((element) => (changedSinceCheck(targetValidation, elementsById, element.id) ? [] : (checked.get(element.id) ?? [])
    .flatMap((issue) => (issue.warning || issue.fieldKey ? [] : [{ key: `${element.id}:${issue.message}`, message: issue.message, action: fixAction(issue.fix, element) }]))));
  return (
    <>
      {issues.map((issue) => (
        <div key={issue.key} className="part-editor__issue">
          <div className="field-source-note part-editor__notice" role="alert">{issue.message}</div>
          {issue.action ? <button type="button" className="btn btn-small btn-secondary" onClick={issue.action.run}>{issue.action.label}</button> : null}
        </div>
      ))}
    </>
  );
}

function BayFields({ kit }: { kit: FieldKit }) {
  const { draft, host, all, level, epc, numberField, roofRow, glazing } = kit;
  const covered = !!host && bayCoveredAbove(host, draft as BayParameters, all);
  const bow = bayShape(draft) === 'bow';
  const H = host ? (typeof draft.wallHeight === 'number' ? draft.wallHeight : host.height) : null;
  const front = host ? bayWindowsDrawn(host, withoutRemovedWindows(draft)).frontWindow : null;
  const centred = H !== null && front ? (H - front.height) / 2 : null;
  return (
    <>
      <div className="part-editor__two">
        {numberField('openingWidth', 'Opening width', { tip: 'openingWidth' })}
        {numberField('depth', 'Projection', { tip: 'depth' })}
      </div>
      <div className="part-editor__two">
        {bow
          ? numberField('facets', 'Facets', { unit: '', tip: 'facets' })
          : numberField('frontWidth', 'Front facet', { placeholder: `${fmt(draft.openingWidth)} (box)`, tip: 'frontWidth' })}
        {numberField('wallHeight', 'Bay height', { placeholder: host ? fmt(host.height) : undefined, source: host ? `from ${host.name}` : undefined, tip: 'wallHeight' })}
      </div>
      {covered
        ? <Labelled label="Roof" tip="roof" kind="Bay"><div className="part-editor__roof-row"><span>None · F{level + 2} covers it</span></div></Labelled>
        : roofRow}
      <div className="part-editor__divider" />
      <BayWindowRows kit={kit} />
      {/* HEM:EPC centres the windows; other targets take a sill (shown on EPC too when one was saved). */}
      {!epc || typeof draft.sillHeight === 'number' ? numberField('sillHeight', 'Sill height', { placeholder: centred !== null ? `${fmt(centred)} (centred)` : 'centred', tip: 'sillHeight' }) : null}
      {/* HEM:EPC asks how each window opens (no default), and takes its glazing from the window construction. */}
      {epc && glazing.length ? (
        <>
          <BayWindowsOpen glazing={glazing} />
          <div className="field-source-note" title="A value set on a window replaces it.">
            Frame and glazing from{' '}
            <button type="button" className="field-source-note__link" onClick={() => openFabricTab(hemieConstructionSetting('window'))}>
              Fabric › Window
            </button>
            .
          </div>
        </>
      ) : null}
    </>
  );
}

/** How a bay's windows open: one choice written to each of its windows, as bulk edit does. HEM:EPC gives no default. */
function BayWindowsOpen({ glazing }: { glazing: Element[] }) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const windows = openingTypeBulkWindows(glazing, elementsById);
  // Windows that differ show as mixed until one choice is made.
  const types = new Set(windows.map((w) => windowSections(w)[0]?.windowType ?? ''));
  const value = types.size <= 1 ? [...types][0] ?? '' : 'mixed';
  const skipped = glazing.length - windows.length;
  return (
    <Labelled label="Windows open" tip="windowsOpen" kind="Bay">
      {windows.length ? <StandardDropdown
        value={value}
        onChange={(type) => {
          if (!type || type === 'mixed') return;
          store.getState().updateElementsBulk(Object.fromEntries(windows.map((w) => [w.id, { extra_json: withOpeningType(w, type) }])));
        }}
        options={[
          { value: '', label: 'Choose' },
          ...(value === 'mixed' ? [{ value: 'mixed', label: 'Mixed', disabled: true }] : []),
          ...WINDOW_OPENING_TYPES.map((type) => ({ value: type, label: type.charAt(0).toUpperCase() + type.slice(1) })),
        ]}
        aria-label="Windows open"
        variant="ghost"
        size="md"
      /> : null}
      {skipped > 0 ? <div className="field-source-note" title="Select each window to set its opening type.">{skipped === 1
        ? '1 window not changed: set its opening type.'
        : `${skipped} windows not changed: set each one.`}</div> : null}
    </Labelled>
  );
}

/**
 * A bay's windows: a row per facet (Front, Left, Right), width × height. A blank size is its
 * facet's default (the placeholder), which follows the facet; 0 width removes the window, and a
 * size typed in a row without one adds it. HEM:EPC's existing building takes one size for both
 * sides: one Sides row.
 */
function BayWindowRows({ kit: { draft, host, epc, commit, edits, setEdits } }: { kit: FieldKit }) {
  const drawn = host ? bayWindowsDrawn(host, withoutRemovedWindows(draft)) : null;
  const rows: Array<{ label: string; keys: Array<typeof BAY_WINDOW_KEYS[number]>; tip?: string }> = epc
    ? [{ label: 'Front', keys: ['frontWindow'] }, { label: 'Sides', keys: ['leftWindow', 'rightWindow'], tip: 'sides' }]
    : [{ label: 'Front', keys: ['frontWindow'] }, { label: 'Left', keys: ['leftWindow'] }, { label: 'Right', keys: ['rightWindow'] }];
  const field = (label: string, keys: Array<typeof BAY_WINDOW_KEYS[number]>, dim: 'width' | 'height') => {
    const spec = keys.map((key) => draft[key]).find(Boolean) as BayWindow | undefined;
    const shown = keys.map((key) => drawn?.[key]).find(Boolean);
    const typed = spec?.[dim];
    const fallback = shown?.[dim];
    return (
      <StandardInput
        type="number"
        value={typed === undefined ? '' : String(typed)}
        unit="m"
        step="0.01"
        aria-label={`${label} window ${dim}`}
        placeholder={spec && fallback !== undefined ? fmt(fallback) : 'none'}
        onChange={(e) => {
          const raw = e.target.value;
          const next: Edits = {};
          for (const key of keys) {
            const window: BayWindow = { ...(draft[key] ?? spec) };
            if (raw === '') delete window[dim];
            else window[dim] = Number(raw);
            next[key] = window;
          }
          setEdits({ ...edits, ...next });
        }}
        onBlur={() => { if (keys.some((key) => key in edits)) commit({}); }}
        onKeyDown={(e) => { if (e.key === 'Enter') commit({}); }}
        variant="ghost"
        size="md"
      />
    );
  };
  return (
    <div className="part-editor__windows">
      <span />
      <div className="element-label part-editor__label"><TipLabel label="Window width" tip="windowWidth" kind="Bay" /></div>
      <div className="element-label part-editor__label"><TipLabel label="Height" tip="windowHeight" kind="Bay" /></div>
      {rows.map(({ label, keys, tip }) => (
        <div key={label} className="part-editor__window-row">
          <div className="part-editor__window-label"><TipLabel label={label} tip={tip} kind="Bay" /></div>
          {field(label, keys, 'width')}
          {field(label, keys, 'height')}
        </div>
      ))}
    </div>
  );
}

function ConservatoryFields({ kit: { draft, host, glazing, epc, commit, numberField, roofRow, hasRoof } }: { kit: FieldKit }) {
  // Only the existing-building EPC leaves a separated or unheated conservatory out; elsewhere
  // every conservatory's members are entered as drawn.
  const entered = !epc || draft.conservatoryType === 'non-separated';
  // Its roof's glazed share is asked once it has a roof.
  const roofGlazed = hasRoof ? numberField('roofGlazingFraction', 'Roof glazed', { unit: '0–1', tip: 'roofGlazingFraction' }) : null;
  return (
    <>
      {/* Placed heated and open to the dwelling; one saved separated or unheated is read as saved. */}
      {!entered ? (
        <>
          <Labelled label="Not entered in the EPC" readout={draft.conservatoryType === 'unheated' ? 'Unheated' : draft.conservatoryType === 'separated' ? 'Separated' : 'Not stated'} tip="notEntered" kind="Conservatory" />
          {draft.conservatoryType === 'unheated' ? (
            <Labelled label="Unheated space type" tip="unheatedSpaceType" kind="Conservatory">
              <StandardDropdown
                value={draft.adjacentSpaceType ?? ''}
                onChange={(value) => commit({ adjacentSpaceType: value || undefined })}
                options={[{ value: '', label: 'Choose' }, ...SPACE_TYPES.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))]}
                aria-label="Unheated space type"
                variant="ghost"
                size="md"
              />
            </Labelled>
          ) : null}
          <button type="button" className="btn-link" onClick={() => commit({ conservatoryType: 'non-separated', adjacentSpaceType: undefined })}>
            Make it heated and open
          </button>
        </>
      ) : null}
      {/* Not entered: the converter reads only the type, the space type and the drawn span. */}
      {entered ? (
        <>
          <div className="part-editor__two">
            {numberField('wallHeight', 'Eaves height', { placeholder: host ? fmt(host.height) : undefined, source: host ? `from ${host.name}` : undefined, tip: 'eavesHeight' })}
            {numberField('dwarfWallHeight', 'Dwarf wall', { tip: 'dwarfWallHeight' })}
          </div>
          {/* The roof is a roof part over the footprint: its shape and pitch are in the roof editor. */}
          {roofRow}
          {/* Only the existing-building EPC enters how the glazing opens. */}
          {epc ? <div className="part-editor__two">{roofGlazed}<GlazingOpens glazing={glazing} /></div> : roofGlazed}
        </>
      ) : null}
    </>
  );
}

const GLAZING_OPENS = [
  { value: 'closed', label: 'Closed' },
  { value: 'half opening top', label: 'Top ½' },
  { value: 'top third opening', label: 'Top ⅓' },
];

/** How a conservatory's glazing opens: one choice written to every glazing of its walls and roof (blank is closed). */
function GlazingOpens({ glazing }: { glazing: Element[] }) {
  const store = useGeometryStoreApi();
  const types = new Set(glazing.map((w) => conservatoryGlazingOpeningType(w) || 'closed'));
  // Blank is closed, so a conservatory with no glazing yet shows Closed; glazing that differs shows no choice.
  const value = types.size === 0 ? 'closed' : types.size === 1 ? [...types][0] : '';
  return (
    <Labelled label="Glazing opens" tip="glazingOpens">
      <div className="part-editor__opens">
      <CompactSegmentedControl
        ariaLabel="Glazing opens"
        value={value}
        options={GLAZING_OPENS}
        onChange={(type) => store.getState().updateElementsBulk(Object.fromEntries(glazing.map((w) => [w.id, {
          extra_json: withConservatoryGlazingOpeningType(w, type === 'closed' ? null : type),
        }])))}
      />
      </div>
    </Labelled>
  );
}

/** A part's roof: a roof part over it, as shape · pitch · slopes with Edit ›, or None with Add roof. */
function PartRoofRow({ partId, kind, roof, all, onOpenPart, onProblem }: {
  partId: string;
  kind: TipKind;
  roof: Element[];
  all: Element[];
  onOpenPart: (anchorId: string) => void;
  onProblem: (problem: string | null) => void;
}) {
  const store = useGeometryStoreApi();
  const anchor = roofAnchor(roof);
  /** Adds its roof (a conservatory a lean-to with gable ends, a bay a hipped roof, at the default pitch) and opens it. */
  const add = () => {
    const state = store.getState();
    const parameters = partRoofParameters(Object.values(state.elementsById), partId);
    const drawn = parameters ? drawRoofPart(state, parameters) : { problem: `Draw the ${kind.toLowerCase()} again: its walls do not close on its wall.` };
    onProblem('problem' in drawn ? drawn.problem : null);
    if (!('problem' in drawn)) onOpenPart(drawn.anchorId);
  };
  const view = anchor ? roofView(anchor, all, {}) : null;
  const slopes = roof.filter((m) => m.type === 'BuildingElementOpaque').length;
  const summary = view?.parameters.drawn ? 'Drawn roof'
    : view?.outline ? [
      ROOF_SHAPE_LABELS[roofShape(view.outline, view.parameters)],
      view.parameters.flat ? null : `${fmt(roofPitchDegrees(view.parameters, view.outline.part))}°`,
      slopes === 1 ? '1 slope' : `${slopes} slopes`,
    ].filter(Boolean).join(' · ') : 'Roof';
  return (
    <Labelled label="Roof" tip="roof" kind={kind}>
      <div className={`part-editor__roof-row${anchor ? '' : ' is-missing'}`}>
        <span>{anchor ? summary : 'None'}</span>
        <button type="button" className="field-source-note__link" onClick={() => (anchor ? onOpenPart(anchor.id) : add())}>
          {anchor ? 'Edit ›' : 'Add roof'}
        </button>
      </div>
    </Labelled>
  );
}

/** A roof part's parameters, its storey outline now and the fit they give. */
function roofView(anchor: Element, all: Element[], edits: Partial<RoofParameters>): RoofPartView & { problem: string | null } {
  const parameters = { ...(roofParameters(anchor) ?? ({ level: 0, at: { x: 0, y: 0 } } as RoofParameters)), ...edits } as RoofParameters;
  const outline = roofOutline(all, parameters);
  if (!outline) return { parameters, outline: null, fit: null, problem: parameters.part ? 'The part under this roof is gone: delete the roof.' : 'The storey outline under this roof is gone: draw its walls again, or delete the roof.' };
  const fit = fitRoofPart(outline, parameters);
  return 'problem' in fit ? { parameters, outline, fit: null, problem: fit.problem } : { parameters, outline, fit, problem: null };
}
