// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import type { IconNode } from 'lucide';

/** A lucide icon as an inline SVG in the text colour, hidden from screen readers (the text beside it says it). */
export const LucideSvgIcon: React.FC<{ node: IconNode; size?: number; strokeWidth?: number; className?: string }> = ({
  node,
  size = 12,
  strokeWidth = 2,
  className,
}) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {node.map(([tag, attrs], index) =>
      React.createElement(tag as keyof React.JSX.IntrinsicElements, {
        key: index,
        ...(attrs as Record<string, unknown>),
      }),
    )}
  </svg>
);
