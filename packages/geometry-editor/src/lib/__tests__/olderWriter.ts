// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { VULCAN_WRITER_METADATA_KEY } from '../../geometry/io/openFixes';

/** A model's text as a Vulcan before the writer stamp saved it: no `VulcanWriter` row, so every open fix runs. */
export const asOlderWriter = (csv: string): string => {
  const out = csv.replace(new RegExp(`^${VULCAN_WRITER_METADATA_KEY},.*\\r?\\n`, 'm'), '');
  if (out === csv) throw new Error(`asOlderWriter: the text has no ${VULCAN_WRITER_METADATA_KEY} row`);
  return out;
};
