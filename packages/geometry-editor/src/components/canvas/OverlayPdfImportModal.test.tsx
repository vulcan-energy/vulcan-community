// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OverlayPdfImportModal } from './OverlayPdfImportModal';
import { DEFAULT_OVERLAY_PDF_PAGE } from '../../lib/overlayPdfPage';

describe('PDF overlay import page', () => {
  it('shows the default page when the field is blank and uses it', () => {
    const onPageChange = vi.fn();
    render(
      <OverlayPdfImportModal isOpen fileName="plan.pdf" page={3} numPages={5} previewUrl={null}
        isPreviewLoading={false} isImporting={false} error={null} onClose={vi.fn()} onPageChange={onPageChange} onConfirm={vi.fn()} />,
    );
    const field = screen.getByRole('textbox');
    expect(screen.queryByText('default')).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: '' } });
    expect(field).toHaveAttribute('placeholder', String(DEFAULT_OVERLAY_PDF_PAGE));
    expect(field).toHaveValue('');
    expect(screen.getByText('default')).toBeInTheDocument();
    expect(onPageChange).toHaveBeenLastCalledWith(DEFAULT_OVERLAY_PDF_PAGE);
  });
});
