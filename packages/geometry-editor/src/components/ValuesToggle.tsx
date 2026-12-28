// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide';
import { LucideSvgIcon } from './LucideSvgIcon';

/** The arrow beside a row's label that shows or hides its values, after `text` ("3 methods", or a line's "2 values") when given. */
export const ValuesToggle: React.FC<{ label: string; count: number; open: boolean; onToggle: () => void; text?: string }> = ({ label, count, open, onToggle, text }) => (
  <button type="button" className="multi-select-values-toggle" data-values-toggle aria-expanded={open}
    aria-label={`Show the ${count} values of ${label}`} onClick={onToggle}>
    {text}
    <LucideSvgIcon node={open ? ChevronUp : ChevronDown} size={12} />
  </button>
);
