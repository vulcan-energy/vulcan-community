// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A one-page PDF of made-up content. pdf.js finds the objects itself, so it needs no xref table. */
export function planPdf({ content, form = '', rotate = 0, resources = '' }: {
  content: string;
  /** A nested form, drawn by `/F1 Do`, moved 100 points right and 100 up. */
  form?: string;
  rotate?: number;
  resources?: string;
}): Uint8Array<ArrayBuffer> {
  const stream = (dict: string, body: string) => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [7 0 R] /D << /OFF [7 0 R] >> >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Rotate ${rotate} /Contents 4 0 R
      /Resources << /XObject << /F1 5 0 R /Im1 6 0 R >> /Properties << /Off 7 0 R >> ${resources} >> >>`,
    stream('', content),
    stream('/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix [1 0 0 1 100 100]', form),
    stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray', 'x'),
    '<< /Type /OCG /Name (Off) >>',
  ];
  const text = `%PDF-1.5\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R /Size 8 >>\n%%EOF`;
  return new Uint8Array([...text].map((c) => c.charCodeAt(0)));
}
