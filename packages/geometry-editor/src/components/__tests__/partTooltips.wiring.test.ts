// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BAY_DEFAULT_PITCH, CONSERVATORY_DEFAULT_PITCH } from '../../lib/hemieBundles';
import { PITCH_CATEGORY_DEGREES } from '../../lib/roofPart';
import { TOOLTIP_OVERRIDES } from '../../lib/schemaDescriptionOverrides';

const source = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');
const keys = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
const has = (key: string) => key in TOOLTIP_OVERRIDES || Object.keys(TOOLTIP_OVERRIDES).some((k) => k.endsWith(`:${key}`));

describe('the part panels\' tooltip keys', () => {
  it('each one a panel passes to its label has a description in schemaDescriptionOverrides', () => {
    const hemie = source('HemieBundleEditor.tsx');
    const roof = source('RoofPartFields.tsx');
    const dormer = source('DormerBundleEditor.tsx');
    const used = [
      ...keys(hemie, /\btip[=:]\s*["']?\{?["'](\w+)["']/g),
      ...keys(hemie, /'(notEntered)'/g),
      ...keys(roof, /\btip="(\w+)"/g),
      ...keys(roof, /'(\w+)', 'Roof'\)/g),
      ...keys(roof, /\? '(bayPitch|conservatoryPitch|pitch)'/g),
      ...keys(roof, /: '(pitch)'/g),
      ...keys(dormer, /field\('[^']+', '(\w+)'/g),
    ];
    // Roof fields named by their parameter key.
    used.push('roomWidth', 'kneeWallHeight', 'maxCeilingHeight', 'ceilingWidth');
    expect(used.length).toBeGreaterThan(40);
    const missing = [...new Set(used)].filter((key) => !has(key));
    expect(missing).toEqual([]);
  });

  it('the roof pitch tooltips name the default each roof draws', () => {
    const description = (key: string) => TOOLTIP_OVERRIDES[`Roof:${key}`].description!;
    expect(description('pitch')).toContain(`Average (${PITCH_CATEGORY_DEGREES.Average}°).`);
    expect(description('conservatoryPitch')).toContain(`uses ${CONSERVATORY_DEFAULT_PITCH}°.`);
    expect(description('bayPitch')).toContain(`uses ${BAY_DEFAULT_PITCH}°.`);
    for (const key of ['pitch', 'bayPitch', 'conservatoryPitch']) {
      expect(description(key)).toContain(`Steep (${PITCH_CATEGORY_DEGREES.Steep}°), Average (${PITCH_CATEGORY_DEGREES.Average}°) or Moderate (${PITCH_CATEGORY_DEGREES.Moderate}°)`);
    }
  });
});
