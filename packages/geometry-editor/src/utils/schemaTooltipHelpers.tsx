// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import ReactMarkdown from 'react-markdown';
import type { GeometrySchemaParameterInfo } from '../../../geometry-editor-host/src/schemaPort';

/** A tooltip's markdown text, as every tooltip shows it. */
export function TooltipMarkdown({ children }: { children: string }) {
  return (
    <div className="tooltip-markdown">
      <ReactMarkdown>{children}</ReactMarkdown>
    </div>
  );
}

/**
 * Format ParameterInfo from schema into React content for tooltip display
 */
export function formatSchemaInfoForTooltip(info: GeometrySchemaParameterInfo): React.ReactNode {
  const parts: React.ReactNode[] = [];

  // Description (rendered as markdown)
  if (info.description) {
    parts.push(
      <TooltipMarkdown key="description">{info.description}</TooltipMarkdown>
    );
  }

  // Metadata section (type, units, constraints)
  const metadata: React.ReactNode[] = [];

  // Units, unless the description already says them ("… (unit: m)").
  if (info.units && !/\(units?: /i.test(info.description ?? '')) {
    metadata.push(
      <span key="units" className="tooltip-metadata-item">
        <strong>Units:</strong> {info.units}
      </span>
    );
  }

  // Constraints
  if (info.constraints) {
    const constraintParts: string[] = [];
    if (info.constraints.min !== undefined) {
      constraintParts.push(`Min: ${info.constraints.min}`);
    }
    if (info.constraints.max !== undefined) {
      constraintParts.push(`Max: ${info.constraints.max}`);
    }
    // Not the values of a list: the list shows them in words, and the stored ones are code names.
    if (constraintParts.length > 0) {
      metadata.push(
        <span key="constraints" className="tooltip-metadata-item">
          <strong>Constraints:</strong> {constraintParts.join(', ')}
        </span>
      );
    }
  }

  // Variants (if property only applies to certain element types)
  if (info.variants && info.variants.length > 0) {
    const variantText = info.variants.length === 1
      ? `Only in ${info.variants[0]}`
      : `Applies to: ${info.variants.join(', ')}`;
    metadata.push(
      <span key="variants" className="tooltip-metadata-item tooltip-variant">
        {variantText}
      </span>
    );
  }

  if (metadata.length > 0) {
    parts.push(
      <div key="metadata" className="tooltip-metadata">
        {metadata}
      </div>
    );
  }

  // If no content at all, return a fallback
  if (parts.length === 0) {
    return (
      <div className="tooltip-no-info">
        No schema information available
      </div>
    );
  }

  return <div className="tooltip-schema-content">{parts}</div>;
}
