// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import type { ResolvedFieldPresentation } from '../lib/fieldPresentation';
import { fieldHelpLinks } from '../lib/helpRegistry';
import { formatSchemaInfoForTooltip } from '../utils/schemaTooltipHelpers';
import { Tooltip } from './Tooltip';

/**
 * A field label's words: the trigger of the field's help when it has help text, else the words alone. Inside the
 * field's `<label htmlFor>`, the open help describes the control the label names.
 */
export function FieldHelpWords({ presentation, words, value }: {
  presentation: Pick<ResolvedFieldPresentation, 'tooltipInfo' | 'overrideMetadata' | 'context'> | null | undefined;
  words: React.ReactNode;
  /** The field's value now: a choice field's diagram marks it. */
  value?: unknown;
}): React.ReactElement {
  if (!presentation?.tooltipInfo) return <span>{words}</span>;
  const links = fieldHelpLinks(presentation, value);
  return (
    <Tooltip tier="field" label={words} text={formatSchemaInfoForTooltip(presentation.tooltipInfo)}
      guide={links?.guide} diagram={links?.diagram} />
  );
}

/** Label and help rendered from the same presentation used by the unit adornment. */
export function ResolvedFieldLabel({ presentation, value }: {
  presentation: ResolvedFieldPresentation;
  /** The field's value now: a choice field's diagram marks it. */
  value?: unknown;
}): React.ReactElement {
  return (
    <span style={{ fontSize: '12px', fontWeight: 500, color: 'var(--text-primary)' }}>
      <FieldHelpWords presentation={presentation} words={presentation.label} value={value} />
    </span>
  );
}
