// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useContext } from 'react';
import { LitButton } from './FieldSource';
import { Tooltip } from './Tooltip';
import { BulkValuesContext, takenWords, type DistributionEntry, type UseForAll } from '../lib/bulkValues';

/**
 * A row's values, one line each: its elements (hover lights them, a click selects only them), the value, and "Use for
 * all", which sets it on the row's other elements (`use`) in one undo step. `leftOut`: elements that hold a value here
 * but take none from the row (for all values, or per value); "Use for all" names them. `back`: the chip that takes out
 * the elements' own values, as the last line (UI conventions §1). A value that no other element can take has no "Use for all".
 */
export const ValuesList: React.FC<{
  label: string;
  entries: readonly DistributionEntry[];
  unit?: string;
  leftOut?: readonly string[] | ((entry: DistributionEntry) => readonly string[]);
  use?: UseForAll;
  /** The left-out elements' layers give them their own value. */
  layered?: boolean;
  valueText?: (entryLabel: string, entry: DistributionEntry) => string;
  back?: React.ReactNode;
}> = ({ label, entries, unit, leftOut = [], use, layered, valueText = (entryLabel) => entryLabel, back }) => {
  const port = useContext(BulkValuesContext);
  if (!port) throw new Error('A values list shows only in the bulk editor, which gives it the selection.');
  // Where some values are taken, the elements' own ones stand out, as on a line.
  const someTaken = entries.some((entry) => entry.taken);
  const total = entries.reduce((n, entry) => n + entry.count, 0);
  return (
    <ul className="multi-select-values" aria-label={`Values of ${label}`}>
      {entries.map((entry) => {
        const left = (typeof leftOut === 'function' ? leftOut(entry) : leftOut).filter((id) => !entry.ids.includes(id));
        const action = use && entry.label !== '-' && entry.count + left.length < total ? use(entry) : null;
        const cleared = action && 'extra' in action ? port.clears(action, total) : '';
        const note = `${left.length ? port.leftOutNote(left, layered) : ''}${cleared && ` ${cleared}`}`;
        const useText = left.length === 0 ? 'Use for all' : `Use for ${total - left.length} of ${total}`;
        const { name, names } = port.nameOf(entry);
        const value = entry.taken ? takenWords(entry.taken) : entry.label === '-' ? 'Not stated' : `${valueText(entry.label, entry)}${unit ? ` ${unit}` : ''}`;
        return (
          <li key={entry.ids[0]} className={`multi-select-values__row${entry.count > 1 && !names ? ' multi-select-values__row--named' : ''}`}>
            <Tooltip tier="hint" text={names ?? null}>
              <LitButton className="multi-select-values__name" lightIds={entry.ids}
                aria-label={`Select only ${names ? `the ${name}` : name} with ${value}`}
                onClick={() => port.selectOnly(entry.ids)}>{name}</LitButton>
            </Tooltip>
            <span className={`multi-select-values__value${someTaken && !entry.taken && entry.label !== '-' ? ' multi-select-values__value--own' : ''}`}>{value}</span>
            {action && (
              <Tooltip tier="hint" text={note.trim() || null}>
                <button type="button" className="multi-select-values__use" aria-label={`${useText}: ${value}.${note}`}
                  onClick={(event) => {
                    // The list goes with the press: the focus stays in the panel.
                    event.currentTarget.closest<HTMLElement>('.multi-select-panel')?.focus({ preventScroll: true });
                    if ('extra' in action) port.write(action); else action();
                  }}>{useText}</button>
              </Tooltip>
            )}
          </li>
        );
      })}
      {back && <li className="multi-select-values__row">{back}</li>}
    </ul>
  );
};
