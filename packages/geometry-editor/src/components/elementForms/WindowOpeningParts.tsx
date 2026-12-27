// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import type { Element } from '../../geometry/types';
import {
  buildAddWindowOpeningPatch,
  buildRemainingOpeningPatch,
  classifyWindowOpenings,
  openingChoiceOf,
  openingTableArea,
  openingWidth,
  partWithOpeningStyle,
  SECURITY_RISK_OPTIONS,
  WINDOW_OPENING_PART_KEY,
  WINDOW_OPENING_PART_OPTIONS,
  windowOpeningsUseTable,
  type WindowOpeningField,
  type WindowOpeningPart,
  type WindowOpeningPatch,
  type WindowOpeningSource,
} from '../../lib/windowOpenings';
import { MODEL_RULES_PENDING_TEXT, OPENING_ANGLE_KEY, WIDTH_FRACTION_KEY } from '../../lib/windowOpenArea';
import { WINDOW_SECURITY_RISK_HELPER } from '../../lib/schemaDescriptionOverrides';
import { StandardInput } from '../StandardInput';
import { CompactSegmentedControl } from '../WindowDetailControls';
import { Tooltip } from '../Tooltip';
import { DerivedSource, DefaultNote, FieldLabelRow, SourceNote } from '../FieldSource';
import { ResetFieldButton } from '../ResetFieldButton';
import { backWords, lowerFirst } from '../../lib/bulkValues';
import { readExtraJsonRecord } from './formPrimitives';
import { isSecurityRiskChosen, shownSecurityRisk, type WindowSource } from '../../lib/windowSecurityRisk';
import { OpeningStyleRow, WidthShareField, type OpeningPreset } from './WindowOpeningChoiceFields';
import { openAreaSource, openingFieldLabel } from './windowOpeningSource';
import { useGeometrySchemaPort } from '../../../../geometry-editor-host/src/editorServicePorts';
import { targetSchemaMode } from '../../../../geometry-editor-host/src/schemaPort';

const FULL_ROW = { gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } as const;
const TWO_COLUMNS = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, gridColumn: '1 / -1' } as const;

const partValue = (part: unknown, key: WindowOpeningField): number | undefined => {
  const value = readExtraJsonRecord(part)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** A typed number in a part's row, written on blur; blank takes the value out (the run derives it, or asks). */
function PartNumberInput({ id, value, unit, placeholder, hint, label, labelExtra, line, onCommit }: Readonly<{
  /** A value the run works out: one row, changed in place (UI conventions §3). */
  line?: boolean;
  id: string; value: number | undefined; unit: string; placeholder?: string; hint?: string; label: ReactNode; labelExtra?: ReactNode;
  onCommit: (value: number | undefined) => void;
}>) {
  return (
    <StandardInput id={id} key={String(value ?? '')} type="text" inputMode="decimal" unit={unit} label={label} labelExtra={labelExtra} line={line}
      variant="ghost" size="md" defaultValue={value ?? ''} placeholder={placeholder} hint={hint}
      onBlur={(event) => {
        const text = event.target.value.trim();
        const next = text === '' ? undefined : Number(text);
        if (next === value || (next !== undefined && !Number.isFinite(next))) return;
        onCommit(next);
      }} />
  );
}

/**
 * a8/a9 openings beyond the first, in the main form: each part states the same choices as one opening (Part that
 * opens, Free area height, Width, How it opens, Opens to); its mid height comes from the drawing and its open area
 * from Approved Document O unless typed. Then the host's fields for that part, and the button that adds one. One
 * opening stays in the main-form inputs above; removing down to one part writes it back there. A window that follows
 * its preset's parts list shows the preset's parts; an edit makes the list the window's own.
 */
export function WindowOpeningParts({ source, commit, renderPartFields, openingKeys, windowWidth, midHeightOf, preset, presetParts }: Readonly<{
  source: WindowOpeningSource;
  commit: (patch: WindowOpeningPatch) => void;
  renderPartFields?: ((partIndex: number) => ReactNode) | null;
  /** Window keys that describe its one opening: they move onto part 1 when a second part is added. */
  openingKeys?: readonly string[];
  /** The window's width, for each part's share in metres and its table value. */
  windowWidth?: number;
  /** A part's mid height from the drawing: the centre of the part that opens (`calculateDerivedWindowMidHeight`); NaN while pending. */
  midHeightOf?: (part: WindowOpeningPart, freeHeight: number | undefined) => number;
  /** The window's preset, when it holds opening values or a parts list. */
  preset?: OpeningPreset;
  /** The preset's parts list the run takes for this window (`followedElement`), while it states no parts of its own. */
  presetParts?: readonly unknown[] | null;
}>) {
  const openings = classifyWindowOpenings(source);
  // A list this HEM version cannot read is repaired in Advanced Fields ("Convert to a single opening").
  if (openings.kind === 'repair' && openings.reason !== 'incomplete_parts') return null;
  const extra = readExtraJsonRecord(source.extra_json);
  const own = windowOpeningsUseTable(source) ? extra.window_part_list as readonly unknown[] : null;
  const followed = !own && preset && presetParts && presetParts.length >= 2 ? presetParts : null;
  const parts = own ?? followed;
  const writeParts = (next: readonly unknown[]) => commit(next.length === 1
    ? buildRemainingOpeningPatch(source, readExtraJsonRecord(next[0]))
    : { extra_json: { ...extra, window_part_list: next } });
  const writePart = (index: number, key: string, value: unknown) => writeParts(parts!.map((entry, i) => {
    if (i !== index) return entry;
    const row = { ...readExtraJsonRecord(entry) };
    if (value === undefined) delete row[key];
    else row[key] = value;
    return row;
  }));
  return <>
    {parts?.map((part, index) => {
      const choice = openingChoiceOf(part);
      const free = partValue(part, 'free_area_height');
      const mid = partValue(part, 'mid_height');
      const area = partValue(part, 'max_window_open_area');
      const widthM = openingWidth(choice, windowWidth, parts.length);
      const table = openingTableArea(choice, { windowWidth, freeHeight: free, parts: parts.length });
      const derivedMid = midHeightOf ? midHeightOf(choice.part, free) : 0;
      const openArea = openAreaSource({ table, typed: area, choice, widthM, heightM: free, onUseTable: () => writePart(index, 'max_window_open_area', undefined) });
      const key = (field: string) => `window_part_list.${index}.${field}`;
      const id = (field: string) => `window-opening-${index}-${field}`;
      return (
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- window parts are positional and carry no id.
        <div key={index} style={{ display: 'contents' }}>
          <div style={FULL_ROW}>
            <span className="element-label" style={{ fontWeight: 600 }}>Opening {index + 1}</span>
            {followed ? <DefaultNote preset={preset!.ref} /> : (
              <button type="button" className="btn btn-small btn-secondary" aria-label={`Remove opening ${index + 1}`}
                onClick={() => writeParts(parts.filter((_, i) => i !== index))}>Remove</button>
            )}
          </div>
          <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>{openingFieldLabel(WINDOW_OPENING_PART_KEY)}</div>
          <div className="element-input" data-host-field-key={key(WINDOW_OPENING_PART_KEY)}>
            <CompactSegmentedControl<WindowOpeningPart> value={choice.part} options={WINDOW_OPENING_PART_OPTIONS}
              ariaLabel={`Opening ${index + 1} part that opens`}
              onChange={(next) => writePart(index, WINDOW_OPENING_PART_KEY, next === 'whole' ? undefined : next)} />
          </div>
          <div data-message-row style={TWO_COLUMNS}>
            <div className="element-input" data-host-field-key={key('free_area_height')}>
              <PartNumberInput id={id('free_area_height')} value={free} unit="m" label={openingFieldLabel('free_area_height')}
                onCommit={(value) => writePart(index, 'free_area_height', value)} />
            </div>
            <WidthShareField own={choice.share} parts={parts.length} windowWidth={windowWidth} idSuffix={String(index)}
              fieldKey={key} onCommit={(share) => writePart(index, WIDTH_FRACTION_KEY, share)} />
          </div>
          <OpeningStyleRow own={choice} shown={choice} idSuffix={String(index)} fieldKey={key}
            onStyle={(style) => writeParts(parts.map((entry, i) => (i === index
              ? partWithOpeningStyle(entry, style, { partWidth: widthM, windowWidth, height: typeof source.height === 'number' && Number.isFinite(source.height) ? source.height : undefined }) : entry)))}
            onAngle={(angle) => writePart(index, OPENING_ANGLE_KEY, angle)} />
          <div className="element-input" style={{ gridColumn: '1 / -1' }} data-host-field-key={key('mid_height')}>
            <PartNumberInput line id={id('mid_height')} value={mid} unit="m" label={openingFieldLabel('mid_height')}
              placeholder={derivedMid > 0 ? String(derivedMid) : '—'}
              hint={Number.isNaN(derivedMid) ? MODEL_RULES_PENDING_TEXT : undefined}
              labelExtra={derivedMid > 0 ? (
                <DerivedSource derived={derivedMid} current={mid ?? ''} info={<SourceNote>from the drawing</SourceNote>}
                  useLabel="Use the drawing" unit="m" fieldLabel="Mid height" onUse={() => writePart(index, 'mid_height', undefined)} />
              ) : undefined}
              onCommit={(value) => writePart(index, 'mid_height', value)} />
          </div>
          <div className="element-input" style={{ gridColumn: '1 / -1' }} data-host-field-key={key('max_window_open_area')}>
            <PartNumberInput line={!openArea.asks} id={id('max_window_open_area')} value={area} unit="m²" label={openingFieldLabel('max_window_open_area')}
              placeholder={openArea.placeholder} labelExtra={openArea.tag}
              onCommit={(value) => writePart(index, 'max_window_open_area', value)} />
          </div>
          {renderPartFields?.(index)}
        </div>
      );
    })}
    <div style={FULL_ROW}>
      <button type="button" className="btn btn-small btn-secondary"
        onClick={() => commit(parts ? { extra_json: { ...extra, window_part_list: [...parts, {}] } } : buildAddWindowOpeningPatch(source, openingKeys))}>
        Add openable part
      </button>
    </div>
  </>;
}

/**
 * The window's `security_risk` (`shownSecurityRisk`): the user's choice, else the target's `derived` value (the
 * converter's, `hemie_security.rs`, from `targetSecurityRisk`). Nothing when the target's window does not take it. `commit` records a choice: a click on the
 * value shown also records it, so the user can keep it.
 */
export function SecurityRiskField({ element, fieldRef, commit, source, onReset, tagged }: Readonly<{
  element: Element;
  fieldRef?: (node: HTMLDivElement | null) => void;
  commit: (securityRisk: boolean) => void;
  /** What the target takes when the user chooses none (`windowSourceValue`). */
  source?: WindowSource<'security_risk'>;
  /** Takes the user's choice out, so the field follows `source` again. */
  onReset?: () => void;
  /** Its source is a tag in the label row (UI conventions §1), not a sentence under it. */
  tagged?: boolean;
}>) {
  const schemaPort = useGeometrySchemaPort();
  const windowSchema = schemaPort.availability === 'available'
    ? schemaPort.getElementSubschema(targetSchemaMode(schemaPort), 'BuildingElementTransparent') : undefined;
  if (!(windowSchema?.properties as Record<string, unknown> | undefined)?.security_risk) return null;
  const chosen = isSecurityRiskChosen(element);
  const fromTarget = chosen ? undefined : source;
  const value = shownSecurityRisk(element, fromTarget);
  const shown = value === undefined ? '' : String(value);
  const back = source && backWords([{ value: source.value ? 'Yes' : 'No', from: source.from }], 1, 'window');
  const title = SECURITY_RISK_OPTIONS.find((option) => option.value === shown)?.title;
  const note = fromTarget ? `Default for ${fromTarget.from ?? 'the window'}.` : `${title}.`;
  return <>
    <div className="element-label" style={{ fontWeight: 500 }}>
      <FieldLabelRow label={<Tooltip tier="field" label="Security risk" text={WINDOW_SECURITY_RISK_HELPER} />}
        labelExtra={chosen ? back && onReset ? <ResetFieldButton align="note" label={back} hint={back} ariaLabel={`Security risk: ${lowerFirst(back)}`} onClick={onReset} /> : undefined
          : tagged && shown ? <SourceNote>{fromTarget?.from ? `from ${fromTarget.from}` : 'default'}</SourceNote> : undefined} />
    </div>
    <div className="element-input" ref={fieldRef}>
      <CompactSegmentedControl ariaLabel="Security risk" value={shown} options={SECURITY_RISK_OPTIONS}
        onChange={(next) => { if (next !== shown || !chosen) commit(next === 'true'); }} />
    </div>
    {shown && !tagged ? <div className="field-source-note">{note}</div> : null}
  </>;
}
