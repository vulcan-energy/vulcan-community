// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useEffect, useId, useRef, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
import './GlobalButtonSystem.css';
import './DeleteConfirmModal.css';
import { ModalHeader } from './ModalHeader';
import { isTopModal } from '../lib/topModal';

// Focus-trap primitives, adapted from the parent app's ModalFrame, reimplemented here rather than imported, since this package does not
// depend on the parent app. Kept local to this file; promote to a shared helper if a second
// community component needs the same trap.
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && !el.hasAttribute('aria-hidden');
  });
}

interface DeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  itemName?: string;
  /** The item pill's type label, unless `itemTypeLabel` gives one. */
  itemType?: 'zone' | 'element' | 'file';
  itemTypeLabel?: string;
  childElements?: Array<{ name: string; type: string }>;
  actionButtonText?: string;
  /** Defaults to destructive red; use `primary` for non-delete confirmations (e.g. mode switches). */
  confirmVariant?: 'danger' | 'primary';
  /** When nested (e.g. confirm inside another modal), stack above the parent backdrop. */
  backdropZIndex?: number;
  /** Hide the default “cannot be undone” line (e.g. discard unsaved edits). */
  hideIrreversibleWarning?: boolean;
  /** Which button receives focus when the dialog opens. Defaults to `'cancel'` — the
   *  second element in tab order, after the header's close button — so Enter
   *  immediately after opening is a no-op rather than a destructive confirm.
   *  `'field'`: the first field in `children` (a question that takes a name). */
  initialFocus?: 'cancel' | 'confirm' | 'field';
  /** Shown under the message: a question's field. */
  children?: ReactNode;
  /** A second action between Cancel and the confirm button (`choose`, lib/question.ts). */
  otherAction?: Readonly<{ label: string; run: () => void }>;
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  itemName,
  itemType,
  itemTypeLabel,
  childElements = [],
  actionButtonText = 'Delete',
  confirmVariant = 'danger',
  backdropZIndex,
  hideIrreversibleWarning = false,
  initialFocus = 'cancel',
  children,
  otherAction,
}) => {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Move focus into the dialog on open, and restore it to whatever opened the dialog
  // on close/unmount — the same contract as ModalFrame's initial-focus effect.
  useEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container || typeof document === 'undefined') return;

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const target = initialFocus === 'confirm' ? confirmButtonRef.current
      : initialFocus === 'field' ? container.querySelector<HTMLElement>('.modal-body-field input, .modal-body-field textarea')
      : cancelButtonRef.current;
    (target ?? getFocusableElements(container)[0] ?? container).focus();

    return () => {
      previousFocusRef.current?.focus?.();
    };
  }, [isOpen, initialFocus]);

  // Trap Tab within the dialog and route Escape to onClose, both at the document level
  // (capture phase) so they win regardless of which descendant currently has focus —
  // the same contract as ModalFrame's key-handling effect.
  useEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container || typeof document === 'undefined') return;

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      // A dialog open over this one takes the keys.
      if (!isTopModal(container)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      const activeInside = active instanceof Node && container.contains(active);

      if (!activeInside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  // Enter confirms only as keyboard activation of the confirm button itself — never as
  // a blanket handler on the backdrop/document, which previously fired onConfirm on
  // Enter regardless of what had focus (one keystroke from an unintended delete).
  const handleConfirmKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onConfirm();
    }
  };

  const modalContent = (
    <div
      role="presentation"
      className="modal-backdrop"
      style={backdropZIndex != null ? { zIndex: backdropZIndex } : undefined}
      onClick={handleBackdropClick}
    >
      <div
        ref={containerRef}
        className="modal-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        {/* No icon: a confirmation reads the same whatever it confirms. */}
        <ModalHeader
          title={title}
          titleId={titleId}
          onClose={onClose}
        />

        <p className="modal-message">{message}</p>
        {children ? <div className="modal-body-field">{children}</div> : null}
        {itemName && (
          <div style={{ display: 'flex', alignItems: 'center', margin: '0 0 18px 0' }}>
            <div className="delete-pill">
              <span className="delete-pill-name">{itemName}</span>
              <span className="delete-pill-type">{itemTypeLabel || (itemType ? itemType.charAt(0).toUpperCase() + itemType.slice(1) : '')}</span>
            </div>
          </div>
        )}
        {childElements.length > 0 && (
          <div className="modal-child-elements">
            <p>The following child elements will also be deleted:</p>
            <div className="child-elements-list">
              {childElements.map((child, index) => (
                <div key={`${child.type}-${child.name}-${index}`} className="delete-pill">
                  <span className="delete-pill-name">{child.name}</span>
                  <span className="delete-pill-type">{child.type}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {!hideIrreversibleWarning ? (
          <p className="modal-warning">This action cannot be undone.</p>
        ) : null}
        <div className="modal-actions">
          <button
            type="button"
            ref={cancelButtonRef}
            className="btn btn-ghost btn-standard"
            onClick={onClose}
          >
            Cancel
          </button>
          {otherAction ? (
            <button type="button" className="btn btn-ghost btn-ghost--danger btn-standard" onClick={otherAction.run}>
              {otherAction.label}
            </button>
          ) : null}
          <button
            type="button"
            ref={confirmButtonRef}
            className={confirmVariant === 'primary' ? 'btn btn-standard btn-yellow' : 'btn btn-danger btn-standard'}
            onClick={onConfirm}
            onKeyDown={handleConfirmKeyDown}
          >
            {actionButtonText}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof window !== 'undefined'
    ? ReactDOM.createPortal(modalContent, document.body)
    : null;
};
