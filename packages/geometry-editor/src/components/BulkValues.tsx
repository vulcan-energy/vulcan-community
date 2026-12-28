// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useState, type ReactNode } from 'react';
import type { DistributionEntry, Summary, UseForAll } from '../lib/bulkValues';
import { ValuesList } from './ValuesList';
import { ValuesToggle } from './ValuesToggle';

/**
 * A field of the bulk editor drawn by its own control (a host's field): `children` draws it with the placeholder,
 * hover text and arrow that "2 values" takes, and its list follows when open. Shared values pass through unchanged.
 */
export function BulkValues({ label, summary, unit, use, leftOut, valueText, line, back, children }: {
  label: string;
  summary: Summary;
  unit?: string;
  use?: UseForAll;
  /** The elements a value's "Use for all" does not write, which it names (`ValuesList`). */
  leftOut?: (entry: DistributionEntry) => readonly string[];
  valueText?: (entryLabel: string) => string;
  /** The control is a line: "2 values" is itself the button that opens the list. */
  line?: boolean;
  /** The chip that takes out the elements' own values: the list's last line (`ValuesList`). */
  back?: ReactNode;
  children: (mixed: { placeholder: string; title: string; toggle: ReactNode } | null) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (summary.kind !== 'mixed') return <>{children(null)}</>;
  return (
    <>
      {children({
        placeholder: summary.placeholder,
        title: summary.title,
        toggle: <ValuesToggle label={label} count={summary.count} open={open} text={line ? summary.text : undefined} onToggle={() => setOpen(!open)} />,
      })}
      {open && <ValuesList label={label} entries={summary.entries} unit={unit} use={use} leftOut={leftOut} valueText={valueText} back={back} />}
    </>
  );
}
