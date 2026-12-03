// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { openNoticeLeftOut, openNoticeLine } from '../openNoticeLine';

it('writes what changed and why, and refuses a line with no reason', () => {
  expect(openNoticeLine({ what: 'Floor width', before: 0, after: 'blank', why: 'the drawing gives it' })).toBe('Floor width changed from 0 to blank, because the drawing gives it');
  expect(openNoticeLine({ what: 'Loft', after: 'unknown', why: 'a new model starts so' })).toBe('Loft is now unknown, because a new model starts so');
  expect(openNoticeLeftOut({ what: 'Row', why: 'the save writes none' })).toBe('Row is left out, because the save writes none');
  expect(() => openNoticeLine({ what: 'Floor', after: 1, why: ' ' })).toThrow();
});
