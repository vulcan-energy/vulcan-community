// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import type { ValidationIssue } from '../geometry/validation/types';
import { Tooltip } from './Tooltip';

type ValidationVariant = 'error' | 'warning' | 'info';

const VALIDATION_PALETTE: Record<ValidationVariant, { background: string; border: string; foreground: string }> = {
  error: {
    background: 'var(--validation-error)',
    border: 'var(--validation-error-border)',
    foreground: 'var(--validation-error-on-fill)',
  },
  warning: {
    background: 'var(--validation-warning)',
    border: 'var(--validation-warning-border)',
    foreground: 'var(--validation-warning-on-fill)',
  },
  info: {
    background: 'var(--validation-info)',
    border: 'var(--validation-info-border)',
    foreground: 'var(--validation-info-on-fill)',
  },
};

type IssueItem = string | ValidationIssue;

function resolveMessages(items: readonly IssueItem[]): string[] {
  return items.map((item) => (typeof item === 'string' ? item : item.message));
}

interface ValidationIndicatorProps {
  hasIssues: boolean;
  issues?: readonly IssueItem[];
  size?: 'small' | 'medium';
  className?: string;
  variant?: ValidationVariant;
}

export const ValidationIndicator: React.FC<ValidationIndicatorProps> = ({
  hasIssues,
  issues = [],
  size = 'small',
  className = '',
  variant = 'error'
}) => {
  if (!hasIssues) return null;

  const sizePx = size === 'medium' ? 12 : 8;

  const messages = resolveMessages(issues);
  const title = messages.length > 0 ? messages.join(', ') : 'Validation issues detected';
  const colors = VALIDATION_PALETTE[variant];

  return (
    <div
      className={`validation-indicator ${className}`}
      data-variant={variant}
      title={title}
      style={{
        width: sizePx,
        height: sizePx,
        backgroundColor: colors.background,
        borderRadius: '50%',
        display: 'inline-block',
        flexShrink: 0,
        border: `1px solid ${colors.border}`
      }}
    />
  );
};

interface FieldValidationIndicatorProps {
  hasIssue: boolean;
  issue?: string;
  variant?: ValidationVariant;
}

export const FieldValidationIndicator: React.FC<FieldValidationIndicatorProps> = ({
  hasIssue,
  issue,
  variant = 'error'
}) => {
  if (!hasIssue) return null;

  const colors = VALIDATION_PALETTE[variant];

  return (
    <div
      className="field-validation-indicator"
      title={issue || 'This field has an issue'}
      style={{
        width: '8px',
        height: '8px',
        backgroundColor: colors.background,
        borderRadius: '50%',
        display: 'inline-block',
        flexShrink: 0,
        border: `1px solid ${colors.border}`,
        marginLeft: '4px',
        minWidth: '8px'
      }}
    />
  );
};

interface ValidationPillProps {
  message: string;
  /** The pill's hint on hover and focus, when it adds to the message. */
  hint?: string;
  variant: ValidationVariant;
  onClick?: () => void;
}

export const ValidationPill: React.FC<ValidationPillProps> = ({
  message,
  hint,
  variant,
  onClick
}) => {
  const colors = VALIDATION_PALETTE[variant];
  const isClickable = !!onClick;

  return (
    <Tooltip tier="hint" text={hint ?? null}>
    <button
      type="button"
      onClick={onClick}
      style={{
        border: 'none',
        background: 'none',
        padding: 0,
        margin: 0,
        cursor: isClickable ? 'pointer' : 'default',
        maxWidth: '100%',
        textAlign: 'left'
      }}
    >
      <div style={{
        fontSize: '11px',
        padding: '4px 8px',
        backgroundColor: colors.background,
        color: colors.foreground,
        borderRadius: '4px',
        display: 'inline-block',
        maxWidth: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'normal',
        lineHeight: 1.2
      }}>
        {message}
      </div>
    </button>
    </Tooltip>
  );
};

/**
 * The selected element's or zone's issue counts beside its name: a red badge for errors and an amber one for warnings,
 * each only above 0, in the Elements panel's badge style. A badge goes to the first field with that severity.
 */
export const ValidationCountBadges: React.FC<{
  errors: number;
  warnings: number;
  onSelect: (variant: 'error' | 'warning') => void;
}> = ({ errors, warnings, onSelect }) => {
  const badge = (variant: 'error' | 'warning', count: number) => {
    const name = variant === 'error'
      ? `${count} ${count === 1 ? 'error' : 'errors'} to fix`
      : `${count} ${count === 1 ? 'warning' : 'warnings'} to check`;
    return (
      <Tooltip tier="hint">
        <button
          type="button"
          className={`elements-panel__status-chip elements-panel__status-chip--${variant === 'error' ? 'critical' : 'warning'}`}
          aria-label={`${name}. Go to the ${count === 1 ? '' : 'next '}${variant}.`}
          onClick={() => onSelect(variant)}
        >
          {count}
        </button>
      </Tooltip>
    );
  };
  return (
    <span className="element-editor-header__issues">
      {/* Read out when the counts change, as a field is fixed. */}
      <output className="field-issue-sr-only">{[errors > 0 && `${errors} ${errors === 1 ? 'error' : 'errors'} to fix`, warnings > 0 && `${warnings} ${warnings === 1 ? 'warning' : 'warnings'} to check`].filter(Boolean).join(', ')}</output>
      {errors > 0 && badge('error', errors)}
      {warnings > 0 && badge('warning', warnings)}
    </span>
  );
};
