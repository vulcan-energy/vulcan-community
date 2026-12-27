// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isLibrarySnippet,
  listCategoryJsonOptions,
  listElementPresetOptions,
  loadLibraryManifest,
  libraryPresetNameTaken,
  manifestIncludesSnippet,
  presetFileStem,
} from '../parameterLibraryCatalog';
import { libraryFileLabel } from '../libraryLabels';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';

const resources: GeometryWorkspaceResourcePort = {
  availability: 'available',
  readText: vi.fn(),
  readFile: vi.fn(),
  writeText: vi.fn(),
  writeBytes: vi.fn(),
  removeFile: vi.fn(),
  ensureDirectory: vi.fn(),
  exists: vi.fn(),
  list: vi.fn(),
};

const readFileMock = vi.mocked(resources.readText);
const listFilesMock = vi.mocked(resources.list);

describe('parameterLibraryCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads only array-valued manifest categories', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({
      heat_source_wet: ['gas_boiler.json'],
      ignored: 'not a list',
    }));

    await expect(loadLibraryManifest(resources)).resolves.toEqual({
      heat_source_wet: ['gas_boiler.json'],
    });
  });

  it('treats a file the library sync kept as the user\'s own as a user file, not a library file', async () => {
    const files: Record<string, string> = {
      'input/batch_parameters/manifest.json': JSON.stringify({ element_presets: ['standard_wall.json', 'timber_wall.json'] }),
      'input/batch_parameters/.paramlib_manifest.json': JSON.stringify({
        version: 'v', files: {}, own: ['input/batch_parameters/element_presets/timber_wall.json'],
      }),
    };
    readFileMock.mockImplementation(async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      return files[path]!;
    });
    listFilesMock.mockResolvedValue(['standard_wall.json', 'timber_wall.json']);

    await expect(loadLibraryManifest(resources)).resolves.toEqual({ element_presets: ['standard_wall.json'] });
    expect((await listCategoryJsonOptions(resources, 'element_presets')).map((o) => [o.id, o.source])).toEqual([
      ['standard_wall', 'library'],
      ['timber_wall', 'user'],
    ]);
    await expect(isLibrarySnippet(resources, 'element_presets', 'timber_wall')).resolves.toBe(false);
  });

  // One file name for every preset save: two names share a file only when they differ in case,
  // spacing, accents or punctuation, and a name in any script keeps its letters.
  it('gives each preset name one file name, keeping letters and digits in any script', () => {
    expect(presetFileStem('Plot 7/8')).toBe('plot_7_8');
    expect(presetFileStem('Plot 7-8')).toBe('plot_7_8');
    expect(presetFileStem('  Tŷ Gwyn ')).toBe('ty_gwyn');
    expect(presetFileStem('Façade')).toBe('facade');
    expect(presetFileStem('Стена')).toBe('стена');
    expect(presetFileStem('壁')).toBe('壁');
    expect(presetFileStem('Стена')).not.toBe(presetFileStem('壁'));
    expect(presetFileStem('???')).toBeNull();
  });

  it('checks manifest membership by id or filename', () => {
    const manifest = { heat_source_wet: ['gas_boiler.json'] };

    expect(manifestIncludesSnippet(manifest, 'heat_source_wet', 'gas_boiler')).toBe(true);
    expect(manifestIncludesSnippet(manifest, 'heat_source_wet', 'gas_boiler.json')).toBe(true);
    expect(manifestIncludesSnippet(manifest, 'heat_source_wet', 'custom_boiler')).toBe(false);
  });

  // A user's own Gas_Boiler.json beside the library gas_boiler.json (a case-sensitive file system)
  // stays the user's; but a new file by that name would overwrite the library file on macOS and Windows.
  it('matches a library file exactly, and a new name against the library ignoring letter case', () => {
    const manifest = { heat_source_wet: ['gas_boiler.json'] };

    expect(manifestIncludesSnippet(manifest, 'heat_source_wet', 'Gas_Boiler')).toBe(false);
    expect(libraryPresetNameTaken(manifest, 'heat_source_wet', 'Gas_Boiler')).toBe(true);
    expect(libraryPresetNameTaken(manifest, 'heat_source_wet', 'GAS_BOILER.json')).toBe(true);
    expect(libraryPresetNameTaken(manifest, 'heat_source_wet', 'custom_boiler')).toBe(false);
  });

  it('lists actual workspace files while using manifest only for source and ordering', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({
      heat_source_wet: ['gas_boiler.json', 'missing_library_file.json'],
    }));
    listFilesMock.mockResolvedValueOnce([
      { name: 'custom_boiler.json', kind: 'file' as const },
      { name: 'README.md', kind: 'file' as const },
      { name: 'gas_boiler.json', kind: 'file' as const },
    ]);

    await expect(listCategoryJsonOptions(resources, 'heat_source_wet')).resolves.toEqual([
      {
        id: 'gas_boiler',
        file: 'gas_boiler.json',
        label: 'Gas boiler',
        source: 'library',
      },
      {
        id: 'custom_boiler',
        file: 'custom_boiler.json',
        label: 'Custom boiler',
        source: 'user',
      },
    ]);
  });

  it('names shipped heat pump files in plain words and other files by their name in sentence case', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({ heat_source_wet: ['hp.json', 'hp_large.json', 'a2a_heat_pump.json'] }));
    listFilesMock.mockResolvedValueOnce(['hp', 'hp_large', 'a2a_heat_pump', 'my_heat_pump'].map((name) => ({ name: `${name}.json`, kind: 'file' as const })));
    const options = await listCategoryJsonOptions(resources, 'heat_source_wet');
    expect(options.map((option) => option.label)).toEqual(['Heat pump', 'Heat pump, large', 'Air-to-air heat pump', 'My heat pump']);
  });

  // UI_Conventions §7: labels are sentence case. Tester round 10 saw "wet distribution" and "gas boiler" in the
  // Preset list while Scenarios named the same files "Wet distribution" (two owners, `libraryFileLabel` now).
  it('names every preset file in sentence case, as Scenarios does', async () => {
    const ids = ['wet_distribution', 'warm_air_heat_pump', 'gas_boiler', 'heat_battery', 'RAF_Bedford_01'];
    readFileMock.mockResolvedValueOnce(JSON.stringify({ heat_source_wet: ids.map((id) => `${id}.json`) }));
    listFilesMock.mockResolvedValueOnce(ids.map((id) => ({ name: `${id}.json`, kind: 'file' as const })));
    const labels = (await listCategoryJsonOptions(resources, 'heat_source_wet')).map((option) => option.label);
    expect(labels).toEqual(['Wet distribution', 'Warm air heat pump', 'Gas boiler', 'Heat battery', 'RAF Bedford 01']);
    // Scenarios' formatParameterName names a file by libraryFileLabel too.
    expect(labels).toEqual(ids.map((id) => libraryFileLabel(id, true)));
  });

  it('names the no_cooling library file "Cooling as drawn"', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({ space_cooling_systems: ['no_cooling.json'] }));
    listFilesMock.mockResolvedValueOnce([{ name: 'no_cooling.json', kind: 'file' as const }]);
    expect((await listCategoryJsonOptions(resources, 'space_cooling_systems')).map((option) => option.label)).toEqual(['Cooling as drawn']);
  });

  it('names a user file that shares a library name by its file name', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({ heat_source_wet: ['gas_boiler.json'] }));
    listFilesMock.mockResolvedValueOnce([{ name: 'hp.json', kind: 'file' as const }]);
    expect((await listCategoryJsonOptions(resources, 'heat_source_wet')).map((option) => option.label)).toEqual(['Hp']);
  });

  it('keeps custom snippets available after a refreshed manifest omits them', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({
      heat_source_wet: ['gas_boiler.json'],
    }));
    listFilesMock.mockResolvedValueOnce([
      { name: 'custom_boiler.json', kind: 'file' as const },
      { name: 'gas_boiler.json', kind: 'file' as const },
    ]);

    const options = await listCategoryJsonOptions(resources, 'heat_source_wet');

    expect(options.map((option) => option.id)).toEqual(['gas_boiler', 'custom_boiler']);
    expect(options.find((option) => option.id === 'custom_boiler')?.source).toBe('user');
  });

  it('filters element presets by file payload type, labels library membership from manifest, and lists the files it left out', async () => {
    const files: Record<string, string> = {
      'input/batch_parameters/manifest.json': JSON.stringify({ element_presets: ['standard_wall.json'] }),
      'input/batch_parameters/element_presets/standard_wall.json': JSON.stringify({ type: 'BuildingElementOpaque', label: 'Standard Wall', source: 'system' }),
      'input/batch_parameters/element_presets/customer_wall.json': JSON.stringify({ type: 'BuildingElementOpaque', label: 'Customer Wall', source: 'system' }),
      'input/batch_parameters/element_presets/window.json': JSON.stringify({ type: 'BuildingElementTransparent', label: 'Window', source: 'user' }),
      'input/batch_parameters/element_presets/broken.json': '{"type": "BuildingElementOpaque",',
    };
    readFileMock.mockImplementation(async (path: string) => {
      // A cloud-only file that the cloud client does not download in time.
      if (path.endsWith('/cloud_wall.json')) throw Object.assign(new Error('The file is not available offline.'), { name: 'NotReadableError' });
      if (!(path in files)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      return files[path]!;
    });
    listFilesMock.mockResolvedValueOnce([
      { name: 'standard_wall.json', kind: 'file' as const },
      { name: 'window.json', kind: 'file' as const },
      { name: 'customer_wall.json', kind: 'file' as const },
      { name: 'broken.json', kind: 'file' as const },
      { name: 'cloud_wall.json', kind: 'file' as const },
    ]);

    await expect(listElementPresetOptions(resources, 'BuildingElementOpaque')).resolves.toEqual({
      options: [
        { id: 'standard_wall', file: 'standard_wall.json', label: 'Standard Wall', source: 'library', type: 'BuildingElementOpaque' },
        { id: 'customer_wall', file: 'customer_wall.json', label: 'Customer Wall', source: 'user', type: 'BuildingElementOpaque' },
      ],
      problems: [
        'Left out, broken.json is not a valid preset file.',
        'Left out, could not read cloud_wall.json. Make the file available on this computer, then open the list again.',
      ],
    });
  });

  it('uses the same manifest source for async snippet protection', async () => {
    readFileMock.mockResolvedValueOnce(JSON.stringify({
      heat_source_wet: ['gas_boiler.json'],
    }));

    await expect(isLibrarySnippet(resources, 'heat_source_wet', 'gas_boiler')).resolves.toBe(true);
  });
});
