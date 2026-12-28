// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type {
  GeometryDocumentContents,
  GeometryDocumentDerivedResource,
  GeometryDocumentInput,
  GeometryDocumentSession,
  GeometryDocumentSnapshot,
} from './contracts';
export { toPortableGeometryDocument } from './documentContents';
export {
  formatGeometryCsvField,
  parseGeometryCsvLine,
} from './geometryCsvSections';
export { createInMemoryGeometryDocumentSession } from './inMemoryGeometryDocumentSession';
export {
  createSerializedGeometryDocumentHostPort,
  type GeometryDocumentHostDestructiveRequest,
  type GeometryDocumentHostDriver,
  type GeometryDocumentHostDriverSnapshot,
  type GeometryDocumentHostNewRequest,
  type GeometryDocumentHostOpenRequest,
  type GeometryDocumentHostPort,
  type GeometryDocumentHostPreparedOperation,
  type GeometryDocumentHostResult,
  type GeometryDocumentHostSnapshot,
  type GeometryDocumentHostTarget,
} from './documentHostPort';
export {
  filterGeometryDocumentCatalogueEntries,
  GeometryWorkspaceProviderError,
  type GeometryDocumentCatalogueEntry,
  type GeometryDocumentCatalogueFilter,
  type GeometryDocumentDuplicateRequest,
  type GeometryDocumentPersistenceReceipt,
  type GeometryProjectGroupCatalogueEntry,
  type GeometryStoredDocument,
  type GeometryWorkspaceProvider,
  type GeometryWorkspaceProviderIdKind,
  type GeometryWorkspaceSnapshot,
} from './providerContracts';
export {
  nextDuplicateGeometryDocumentName,
  normalizeGeometryDocumentName,
  normalizeGeometryProjectGroupName,
} from './documentNaming';
export {
  createInMemoryGeometryWorkspaceProvider,
} from './inMemoryGeometryWorkspaceProvider';
export {
  createGeometryDocumentCoordinator,
  GeometryDocumentCoordinatorError,
  type GeometryDocumentDirtyDecision,
} from './geometryDocumentCoordinator';
export {
  createGeometryDocumentDownload,
  GEOMETRY_CSV_MIME_TYPE,
  GeometryDocumentFileError,
  readGeometryDocumentDrop,
  readGeometryDocumentUpload,
} from './browserGeometryDocumentFiles';
export {
  decodePortableGeometryDocument,
  encodePortableGeometryDocument,
} from './portableDocumentCodec';
export {
  PORTABLE_GEOMETRY_DOCUMENT_EXTENSION,
  PORTABLE_GEOMETRY_DOCUMENT_FORMAT,
  PORTABLE_GEOMETRY_DOCUMENT_LIMITS,
  PORTABLE_GEOMETRY_DOCUMENT_MIME_TYPE,
  PortableGeometryDocumentError,
  type PortableGeometryDocument,
} from './portableDocumentContracts';
export {
  createPortableGeometryDocumentDownload,
  readPortableGeometryDocumentUpload,
} from './browserPortableDocumentFiles';
export {
  createBrowserPortableGeometryDocumentFileSystem,
  PortableGeometryDocumentFileSystemError,
} from './browserPortableDocumentFileSystem';
export {
  IFC_IMPORT_LIMITS,
  IfcImportError,
  type IfcImportConverter,
  type IfcImportConverterRequest,
  type IfcImportConverterResult,
  type IfcImportMode,
  type IfcImportProgress,
  type IfcImportProgressPhase,
  type IfcImportRequest,
  type IfcImportSource,
  type LocalIfcImportAdapter,
} from './ifcImportContracts';
export { createLocalIfcImportAdapter } from './localIfcImportAdapter';
export {
  BROWSER_DIRECTORY_WORKSPACE_METADATA_FORMAT,
  BROWSER_DIRECTORY_WORKSPACE_METADATA_VERSION,
  decodeBrowserDirectoryWorkspaceMetadata,
  encodeBrowserDirectoryWorkspaceMetadata,
} from './browserDirectoryWorkspaceMetadata';
export {
  BrowserDirectoryWorkspaceError,
  type BrowserDirectoryWorkspaceAccess,
  type BrowserDirectoryWorkspaceConnected,
  type BrowserDirectoryWorkspaceHandleStore,
  type BrowserDirectoryWorkspaceResourceAccess,
} from './browserDirectoryWorkspaceContracts';
export { createBrowserDirectoryWorkspaceAccess } from './browserDirectoryWorkspaceAccess';
export { createIndexedDbBrowserDirectoryWorkspaceHandleStore } from './indexedDbDirectoryWorkspaceHandleStore';
export {
  createCommunityGeometryFilesController,
  CommunityGeometryFilesControllerError,
  type CommunityGeometryFilesController,
  type CommunityGeometryFilesControllerOptions,
  type CommunityGeometryFilesResult,
  type CommunityGeometryFilesSnapshot,
} from './communityGeometryFilesController';
