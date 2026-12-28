// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import ReactDOM from 'react-dom';
import { ModalHeader } from '../ModalHeader';
import { DraftSafeNumberInput } from '../DraftSafeNumberInput';
import { SourceNote } from '../FieldSource';
import { DEFAULT_OVERLAY_PDF_PAGE } from '../../lib/overlayPdfPage';
import './OverlayPdfImportModal.css';
import { onEscapeKey } from '../../lib/topModal';
import { closeOnBackdropClick, notePressOnBackdrop } from '../../lib/keyActivation';

interface OverlayPdfImportModalProps {
  isOpen: boolean;
  fileName: string | null;
  page: number;
  numPages: number;
  previewUrl: string | null;
  isPreviewLoading: boolean;
  isImporting: boolean;
  error: string | null;
  onClose: () => void;
  onPageChange: (page: number) => void;
  onConfirm: () => void;
}

// Mounted only while open, so a blank page field is forgotten when the modal closes.
export const OverlayPdfImportModal: React.FC<OverlayPdfImportModalProps> = (props) =>
  props.isOpen && typeof document !== 'undefined' ? <OpenOverlayPdfImportModal {...props} /> : null;

const OpenOverlayPdfImportModal: React.FC<OverlayPdfImportModalProps> = ({
  fileName,
  page,
  numPages,
  previewUrl,
  isPreviewLoading,
  isImporting,
  error,
  onClose,
  onPageChange,
  onConfirm,
}) => {
  const [pageBlank, setPageBlank] = React.useState(false);

  const canGoPrev = page > 1;
  const canGoNext = page < numPages;

  return ReactDOM.createPortal(
    <div role="presentation" className="modal-backdrop" onMouseDown={notePressOnBackdrop} onClick={(event) => closeOnBackdropClick(event, onClose)} onKeyDown={(e) => onEscapeKey(e, onClose)}>
      <div
        className="modal-container overlay-pdf-import-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Select PDF overlay page"
      >
        <ModalHeader
          title="Select PDF overlay page"
          onClose={onClose}
          titleAccessory={fileName ? <span className="overlay-pdf-import-file">{fileName}</span> : undefined}
        />

        <div className="modal-body overlay-pdf-import-body">
          <div className="overlay-pdf-import-controls">
            <button type="button"
              className="draw-button"
              onClick={() => { setPageBlank(false); onPageChange(page - 1); }}
              disabled={!canGoPrev || isPreviewLoading || isImporting}
            >
              Previous
            </button>
            <label className="overlay-pdf-import-page-field">
              <span>Page</span>
              {pageBlank && <SourceNote>default</SourceNote>}
              <DraftSafeNumberInput
                className="compact-input"
                inputMode="numeric"
                min={1}
                max={numPages}
                value={pageBlank ? '' : page}
                placeholder={String(DEFAULT_OVERLAY_PDF_PAGE)}
                onChange={(e) => {
                  const blank = e.target.value.trim() === '';
                  setPageBlank(blank);
                  onPageChange(blank ? DEFAULT_OVERLAY_PDF_PAGE : Number(e.target.value));
                }}
                disabled={isPreviewLoading || isImporting}
              />
              <span>of {numPages}</span>
            </label>
            <button type="button"
              className="draw-button"
              onClick={() => { setPageBlank(false); onPageChange(page + 1); }}
              disabled={!canGoNext || isPreviewLoading || isImporting}
            >
              Next
            </button>
          </div>

          <div className="overlay-pdf-import-preview">
            {isPreviewLoading && <div className="overlay-pdf-import-preview-status">Rendering preview...</div>}
            {!isPreviewLoading && error && (
              <div className="overlay-pdf-import-preview-status overlay-pdf-import-preview-status--error">
                {error}
              </div>
            )}
            {!isPreviewLoading && !error && previewUrl && (
              <img
                src={previewUrl}
                alt={`PDF overlay page ${page} preview`}
                className="overlay-pdf-import-preview-image"
              />
            )}
          </div>
        </div>

        <div className="modal-actions">
          <button className="btn btn-secondary btn-standard" type="button" onClick={onClose} disabled={isImporting}>
            Cancel
          </button>
          <button
            className="btn btn-primary btn-standard"
            type="button"
            onClick={onConfirm}
            disabled={isPreviewLoading || isImporting || !!error || !previewUrl}
          >
            {isImporting ? 'Importing...' : 'Use this page'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
