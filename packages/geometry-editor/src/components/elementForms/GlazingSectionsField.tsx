// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Fragment, useContext, type ReactNode } from 'react';
import type { Element } from '../../geometry/types';
import { describeDistribution, groupDistribution } from '../../lib/bulkValues';
import { OPENING_TYPE_OPTIONS, blankSectionWidth, openingPartCount, openingTypeLabel, windowSections, withWindowSections, type WindowSectionInput } from '../../lib/hemieBundles';
import { BulkValues } from '../BulkValues';
import { SourceNote } from '../FieldSource';
import { FieldHelpWords } from '../ResolvedFieldLabel';
import { StandardDropdown } from '../StandardDropdown';
import { StandardInput } from '../StandardInput';
import { resolveFieldPresentation } from '../../lib/fieldPresentation';
import { openingAngleOptions } from '../../lib/openingAngles';
import { OpeningTypeSourceContext } from '../openingTypeSource';

const PART_NAMES: Readonly<Record<number, readonly string[]>> = { 2: ['top', 'bottom'], 3: ['top', 'middle', 'bottom'] };
const WIDTH_LABEL = "Share of the window's width";
const percent = (fraction: number) => String(Math.round(fraction * 1e6) / 1e4);
/** The width a blank section takes, in % to one decimal, and what it is. */
const blankWidth = (sections: readonly WindowSectionInput[]): Readonly<{ width: string; source: string }> | null => {
  const width = blankSectionWidth(sections);
  if (width === undefined) return null;
  const blanks = sections.filter((section) => section.widthFraction === undefined).length;
  return { width: String(Math.round(width * 1000) / 10),
    source: blanks === sections.length ? 'equal share' : blanks === 1 ? 'the rest' : 'equal share of the rest' };
};
/** A field's label with its help; the opening type's drawing marks the choice. */
const help = (propertyKey: string, words: string, value?: string) => (
  <FieldHelpWords presentation={resolveFieldPresentation({ mode: 'core', propertyKey, elementType: 'BuildingElementTransparent', label: words })} words={words} value={value} />
);
/** A window's sections as the form shows them: one by default. */
const sectionsOf = (window: Element): readonly WindowSectionInput[] => {
  const stated = windowSections(window);
  return stated.length ? stated : [{ windowType: '' }];
};

/**
 * An existing building's window sections, left to right (a fixed pane beside a casement), each with its opening type,
 * width and opening angles: the one form for a window and for several with the same number of sections. A value they do
 * not share reads "2 values"; a change to it sets that value alone, on each. `onSave` gets each window's new extra_json.
 */
export function GlazingSectionsField({ windows, others = [], onSave }: Readonly<{
  windows: readonly Element[];
  /** Selected windows these fields do not change (`glazingSectionBulkWindows`): the opening type says that theirs differ. */
  others?: readonly Element[];
  onSave: (extraJsonOf: (window: Element) => Record<string, unknown>) => void;
}>) {
  const sections = sectionsOf(windows[0]!);
  const blank = blankWidth(sections);
  const typeSource = useContext(OpeningTypeSourceContext);
  const save = (change: (sections: readonly WindowSectionInput[]) => WindowSectionInput[]) => onSave((window) => {
    const next = change(sectionsOf(window));
    return withWindowSections(window, next.length === 1 && !next[0]!.windowType ? [] : next);
  });
  const patchSection = (index: number, change: (section: WindowSectionInput) => Partial<WindowSectionInput>) =>
    save((all) => all.map((section, i) => (i === index ? { ...section, ...change(section) } : section)));
  /**
   * One value of the section at `index`: the shared one, or its "2 values" with each window's. The first opening type's
   * row takes the messages on the sections as a whole.
   */
  const value = (index: number, field: 'window_type' | 'width_fraction' | null, label: string, read: (section: WindowSectionInput) => string, words: (value: string, held: readonly Element[]) => string, write: (value: string) => void,
    control: (shown: string, mixed: { placeholder: string; toggle: ReactNode } | null) => ReactNode) => {
    const of = (window: Element) => read(sectionsOf(window)[index]!);
    const all = field === 'window_type' && index === 0 ? [...windows, ...others] : windows;
    const summary = describeDistribution(groupDistribution(all, (window) => {
      const own = sectionsOf(window);
      // One with other sections reads by their number; a conservatory's glazing, which has its own list, by its type.
      if (own.length !== sections.length) return `${own.length} glazing section${own.length === 1 ? '' : 's'}`;
      const held = all.filter((other) => of(other) === of(window));
      if (of(window)) return words(of(window), held);
      // An opening angle's field: a blank part takes HEMIE's default.
      if (!field) return `${words('', held)}, default`;
      const blank = field === 'width_fraction' ? blankWidth(own) : null;
      return blank ? `${blank.width}%, ${blank.source}` : '-';
    }));
    const windowOf = (id: string | undefined) => all.find((window) => window.id === id)!;
    return (
      <div key={label} data-host-field-key={field ? `window_sections.${index}.${field}` : undefined} data-field-keys={index === 0 && field === 'window_type' ? 'window_sections' : undefined} className="element-input" style={{ display: 'block' }}>
        <BulkValues label={label} summary={summary}
          use={(entry) => { const window = windowOf(entry.ids[0]); return sectionsOf(window).length === sections.length && of(window) !== '' ? () => write(of(window)) : null; }}
          leftOut={() => (all === windows ? [] : others.map((window) => window.id))}>
          {(mixed) => control(mixed ? '' : of(windows[0]!), mixed)}
        </BulkValues>
      </div>
    );
  };
  // The fields of every section are rows of the form (`element-form-grid`, `element-input`), so they are spaced as its others are.
  return (
    <div className="element-form-grid" style={{ marginBottom: 0 }}>
      {sections.map((_, index) => {
        const several = sections.length > 1;
        const name = (label: string) => (several ? `Section ${index + 1} ${label.toLowerCase()}` : label);
        const partCounts = new Set(windows.map((window) => { const type = sectionsOf(window)[index]!.windowType; return type ? openingPartCount(type) : 0; }));
        const copiedFrom = windows.length === 1 ? typeSource?.sourceOf(windows[0]!, index) : undefined;
        const parts = partCounts.size === 1 ? [...partCounts][0]! : 0;
        const anglesOf = (all: readonly Element[]) => openingAngleOptions(all.map((window) => sectionsOf(window)[index]!.windowType));
        return (
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- sections are positional (left to right) and carry no id.
          <Fragment key={index}>
            {/* The form's divider between groups, then the group's heading as an opening's ("Opening 1") is. */}
            <div className={several && index > 0 ? 'advanced-fields-full-width' : undefined}>
            {several && <div className="element-label" style={{ fontWeight: 600, marginBottom: 8 }}>Section {index + 1}</div>}
            {value(index, 'window_type', name('Opening type'), (section) => section.windowType, openingTypeLabel, (windowType) => patchSection(index, () => ({ windowType })), (shown, mixed) => (
              <StandardDropdown label={help('window_sections', 'Opening type', shown)} value={shown} onChange={(windowType) => { if (windowType || !mixed) patchSection(index, () => ({ windowType })); }}
                labelExtra={mixed?.toggle ?? (copiedFrom ? <SourceNote link={copiedFrom.name} title={`Select ${copiedFrom.name}`} lightIds={[copiedFrom.id]}
                  onGo={() => typeSource!.select(copiedFrom)}>from</SourceNote> : undefined)} options={[{ value: '', label: mixed?.placeholder ?? 'Choose' }, ...OPENING_TYPE_OPTIONS]}
                aria-label={name('Opening type')} variant="ghost" size="md" />
            ))}
            </div>
            {/* One angle for each opening part, top to bottom (HEMIE's part order); a closed section has none. */}
            {Array.from({ length: parts }, (__, part) => {
              const label = parts > 1 ? `Opening angle (${PART_NAMES[parts]![part]} part)` : 'Opening angle';
              const write = (angle: string) => patchSection(index, (section) => ({
                openingAngles: Array.from({ length: parts }, (___, i) => (i === part ? angle || undefined : section.openingAngles?.[i])),
              }));
              return value(index, null, several ? `Section ${index + 1} ${label.toLowerCase()}` : label, (section) => { const angle = section.openingAngles?.[part]; return !angle || angle === 'standard' ? '' : angle; },
                (angle, held) => anglesOf(held).find((option) => option.value === angle)?.label ?? angle, write, (shown, mixed) => (
                  <StandardDropdown label={help('opening_angle', label)} aria-label={several ? `Section ${index + 1} ${label.toLowerCase()}` : label} labelExtra={mixed ? mixed.toggle : shown ? undefined : <SourceNote>default</SourceNote>} className={shown ? '' : 'field-value--source'}
                    value={mixed ? '__mixed__' : shown} onChange={(angle) => { if (angle !== '__mixed__') write(angle); }}
                    options={[...(mixed ? [{ value: '__mixed__', label: mixed.placeholder }] : []), ...anglesOf(windows)]} variant="ghost" size="md" />
                ));
            })}
            {several && value(index, 'width_fraction', name(WIDTH_LABEL), (section) => (section.widthFraction === undefined ? '' : percent(section.widthFraction)), (share) => `${share}%`,
              (share) => patchSection(index, () => ({ widthFraction: share === '' ? undefined : Number(share) / 100 })), (shown, mixed) => (
                // The section's share of the window width: shown in %, stored 0-1; blank shows the share the run takes.
                <StandardInput type="number" label={WIDTH_LABEL} labelExtra={mixed ? mixed.toggle : shown === '' && blank ? <SourceNote>{blank.source}</SourceNote> : undefined}
                  unit="%" placeholder={mixed?.placeholder ?? blank?.width ?? '—'} value={shown}
                  onChange={(e) => {
                    const share = e.target.value === '' ? undefined : Number(e.target.value) / 100;
                    patchSection(index, () => ({ widthFraction: share !== undefined && Number.isFinite(share) ? share : undefined }));
                  }}
                  variant="ghost" size="md" />
              ))}
            {several && (
              <button type="button" className="btn btn-small btn-secondary" style={{ justifySelf: 'start' }} onClick={() => save((all) => all.filter((__, i) => i !== index))}>
                Remove glazing section {index + 1}
              </button>
            )}
          </Fragment>
        );
      })}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-small btn-secondary" onClick={() => save((all) => [...all, { windowType: '' }])}>
          Add glazing section
        </button>
      </div>
    </div>
  );
}
