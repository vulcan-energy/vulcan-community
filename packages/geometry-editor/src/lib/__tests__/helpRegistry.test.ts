// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { FIELD_HELP, PANEL_HELP, fieldHelpLinks } from '../helpRegistry';
import { TOOLTIP_OVERRIDES } from '../schemaDescriptionOverrides';

// The form the app's docs-link check reads: that gate check fails when the guide or heading is not in the
// website snapshot, so this test checks only that each link is in a form it reads.
const GUIDE = /^\/docs\/[a-z0-9][a-z0-9-]*#[a-z0-9][a-z0-9-]*$/;

describe('the help registry', () => {
  it('gives each guide link a field with help text: its own key, or a kind with keys', () => {
    for (const [key, links] of Object.entries(FIELD_HELP)) {
      if (!links.guide) continue;
      if (key.endsWith(':*')) {
        const kind = key.slice(0, -1);
        expect(Object.keys(TOOLTIP_OVERRIDES).some((field) => field.startsWith(kind) && TOOLTIP_OVERRIDES[field]!.description), key).toBe(true);
      } else {
        expect(TOOLTIP_OVERRIDES[key]?.description, key).toBeTruthy();
      }
      expect(links.guide, key).toMatch(GUIDE);
    }
  });

  it("gives a field its kind's guide, its own diagram, and marks a choice field's value", () => {
    const at = (elementType: string, propertyKey: string) => ({ overrideMetadata: null, context: { mode: 'fhs' as const, elementType, propertyKey } });
    expect(fieldHelpLinks(at('BuildingElementTransparent', 'width'))?.diagram).toEqual({ id: 'window-areas', part: 'BuildingElementTransparent:width' });
    expect(fieldHelpLinks(at('BuildingElementGround', 'floor_type'), 'Suspended_floor')?.diagram)
      .toEqual({ id: 'ground-floor-types', part: 'BuildingElementGround:floor_type', option: 'Suspended_floor' });
    expect(fieldHelpLinks(at('Dormer', 'width'))).toEqual({ guide: '/docs/hem-epc-guide#dormers' });
    expect(fieldHelpLinks(at('BuildingElementOpaque', 'colour'))).toBeUndefined();
  });

  it('gives each listed panel its words and a guide link', () => {
    for (const [id, help] of Object.entries(PANEL_HELP)) {
      expect(help.lead, id).toMatch(/^[A-Z].*\.$/);
      expect(help.text, id).toMatch(/^[A-Z].*\.$/);
      expect(help.guide, id).toMatch(GUIDE);
    }
  });
});
