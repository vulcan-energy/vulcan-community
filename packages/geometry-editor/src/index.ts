// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export {
  GeometryCanvas,
  type GeometryCanvasSelection,
} from './components/GeometryCanvas';
export {
  createGeometryStore,
  GeometryStoreProvider,
  type CreateGeometryStoreOptions,
  type GeometryStoreApi,
} from './stores/geometryStore';
export {
  GlobalSettingsFilenameAction,
} from './components/GlobalSettingsFilenameAction';
export { blockingFocusKey } from './lib/globalSettingsValidation';
export {
  GlobalSettingsModal,
  type GlobalSettingsDefaultsCompatibility,
  type GlobalSettingsIndicator,
} from './components/GlobalSettingsModal';
export {
  DefaultsEditorModal,
} from './components/DefaultsEditorModal';
export {
  canonicalGeometrySchemaPort,
  configureGeometrySchemaAssetSource,
} from './lib/geometrySchemaPort';
export {
  inspectDefaultsCompatibility,
} from './lib/defaultsCompatibility';
export type { FilenameBarActionContext } from './components/FilenameBar';
