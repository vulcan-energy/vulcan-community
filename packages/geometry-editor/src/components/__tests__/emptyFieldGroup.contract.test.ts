// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('an element form group with no fields', () => {
  // The kept-values line stands beside the fields: a rule that hid the group hid the line and its Clear.
  it('is hidden only when it holds nothing else', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../ElementCreator.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const shown = (inside: string) => {
      document.body.innerHTML = `<div class="advanced-fields-full-width">${inside}</div>`;
      return getComputedStyle(document.body.firstElementChild!).display !== 'none';
    };
    const empty = '<fieldset class="element-editor-fieldset"></fieldset>';
    expect(shown(empty)).toBe(false);
    expect(shown(`${empty}<div class="kept-values-line">Clear</div>`)).toBe(true);
    expect(shown('<fieldset class="element-editor-fieldset"><input></fieldset>')).toBe(true);
    style.remove();
  });
});
