// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A notice longer than the room on the canvas (what opening the model changed) keeps its panel inside the
// canvas and scrolls its message inside the panel's padding. When the panel scrolled, its text ran to the
// panel's edge and read as cut off at the bottom of the screen.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../UndoToast.css'), 'utf8');
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

it('scrolls a long notice\'s message inside its panel, not the panel', () => {
  expect(rule('.undo-toast')).toMatch(/overflow: hidden;/);
  const message = rule('.undo-toast .undo-toast-message');
  expect(message).toMatch(/overflow-y: auto;/);
  expect(message).toMatch(/align-self: stretch;/);
  expect(message).toMatch(/min-height: 0;/);
});

// A field moved under a tester's pointer when a notice above the form closed by itself.
it('takes no room from an open editor\'s form', () => {
  expect(rule('.undo-toast--in-editor')).toMatch(/position: absolute;/);
});
