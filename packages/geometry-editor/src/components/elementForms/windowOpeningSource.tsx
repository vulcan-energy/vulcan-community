// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { DerivedSource, SourceNote } from '../FieldSource';
import { getHardcodedFieldInfo, resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { Tooltip } from '../Tooltip';
import { formatSourceValue, isOverridden } from '../../lib/fieldSource';
import { OPENING_STYLES, isHingedStyle, tableTag, type NoTableOpenArea, type OpeningStyle, type TableOpenArea } from '../../lib/windowOpenArea';
import type { OpeningChoice } from '../../lib/windowOpenings';

/** The opening fields' labels and the open area's source tag (WindowOpeningChoiceFields.tsx shows the fields). */

export const styleLabel = (style: OpeningStyle | undefined) => OPENING_STYLES.find((option) => option.value === style)?.label;
export const metres = (value: number) => `${value.toFixed(2)} m`;

/** A field's label, with its help (lib/schemaDescriptionOverrides.ts). */
export function openingFieldLabel(key: string): ReactNode {
  const label = resolveFieldLabelContent(key);
  const tip = getHardcodedFieldInfo(key, 'BuildingElementTransparent')?.description;
  return tip ? <Tooltip tier="field" label={label} text={tip} /> : label;
}

/** "Side hung, 1.20 m × 1.10 m, opens to 30°: AD O Table D3": the working of a table value. */
function tableWorking(choice: OpeningChoice, widthM: number | undefined, heightM: number | undefined, table: number): string {
  const size = widthM !== undefined && heightM !== undefined ? `, ${metres(widthM)} × ${metres(heightM)}` : '';
  const angle = isHingedStyle(choice.style) && choice.angle !== undefined ? `, opens to ${choice.angle}°` : '';
  return `${styleLabel(choice.style) ?? ''}${size}${angle}: AD O Table D${table}`;
}

/**
 * The open area's label row tag: `from AD O Table D3` (the working on hover) while blank, `↺ Use Table D3: 0.89 m²`
 * over a typed value; none when the tables give no value. And its placeholder: the table value, else `—`.
 */
export function openAreaSource({ table, typed, choice, widthM, heightM, onUseTable }: Readonly<{
  table: TableOpenArea | NoTableOpenArea | null;
  typed: number | '' | undefined;
  choice: OpeningChoice;
  widthM: number | undefined;
  heightM: number | undefined;
  onUseTable: () => void;
}>): { tag: ReactNode; placeholder: string; followsTable: boolean; /** The table has no value for this opening: the assessor types one. */ asks: boolean } {
  if (!table || !('areaM2' in table)) return { tag: undefined, placeholder: '—', followsTable: false, asks: !!table && (table.none === 'typed_only' || table.none === 'outside_tables') };
  return {
    tag: (
      <DerivedSource derived={table.areaM2} current={typed ?? ''} overridden={typed !== '' && typed !== undefined}
        info={<SourceNote title={tableWorking(choice, widthM, heightM, table.table)}>{tableTag(table.table)}</SourceNote>}
        useLabel={`Use Table D${table.table}`} unit="m²" fieldLabel="Open area" onUse={onUseTable} />
    ),
    placeholder: formatSourceValue(table.areaM2),
    asks: false,
    followsTable: typed === '' || typed === undefined || !isOverridden(table.areaM2, typed),
  };
}
