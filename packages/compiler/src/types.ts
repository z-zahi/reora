import type { ResolvedReoraConfig } from "./config";

export type ModuleDirective = "client" | "server" | "neutral";
export type CompilationTarget = "server" | "rsc" | "client";
export type LocalImportKind = "relative" | "alias";

export interface LocalImport {
  kind: LocalImportKind;
  specifier: string;
  resolvedPath: string;
}

export interface CachedExport {
  exportName: string;
  id: string;
}

export interface ModuleMeta {
  absPath: string;
  moduleId: string;
  relPath: string;
  directive: ModuleDirective;
  fileUseCache: boolean;
  exports: string[];
  asyncExports: string[];
  actionExports: string[];
  cachedExports: CachedExport[];
  localImports: LocalImport[];
  externalImports: string[];
  hasDefaultExport: boolean;
  isPage: boolean;
  isLayout: boolean;
  isLoading: boolean;
  isError: boolean;
  isNotFound: boolean;
  isRouteHandler: boolean;
  isActionFile: boolean;
}

export interface CompiledRouteMatcher {
  pattern: string;
  params: string[];
}

export interface PageRoute {
  id: string;
  path: string;
  matcher: CompiledRouteMatcher;
  page: string;
  layouts: string[];
  loading?: string;
  error?: string;
  notFound?: string;
  params: string[];
}

export interface ApiRoute {
  id: string;
  path: string;
  matcher: CompiledRouteMatcher;
  file: string;
  methods: string[];
  params: string[];
}

export interface RouteManifest {
  version: number;
  appDir: string;
  pages: PageRoute[];
  apiRoutes: ApiRoute[];
}

export interface GraphSplit {
  serverModules: Set<string>;
  clientModules: Set<string>;
  clientEntries: Set<string>;
}

export interface ActionManifestEntry {
  id: string;
  moduleId: string;
  modulePath: string;
  exportName: string;
}

export interface ActionManifest {
  version: number;
  actions: Record<string, ActionManifestEntry>;
  byModule: Record<string, Record<string, string>>;
}

export interface CacheManifestEntry {
  id: string;
  moduleId: string;
  modulePath: string;
  exportName: string;
}

export interface CacheManifest {
  version: number;
  entries: Record<string, CacheManifestEntry>;
}

export interface RuntimeAssetManifestEntry {
  href: string;
  outputPath: string;
  chunks: string[];
}

export interface ClientManifestEntry {
  id: string;
  moduleId: string;
  modulePath: string;
  sourcePath: string;
  browserHref: string;
  outputPath: string;
  chunks: string[];
  exports: string[];
  hasDefaultExport: boolean;
}

export interface ClientManifest {
  version: number;
  buildId: string;
  protocolVersion: number;
  runtime: RuntimeAssetManifestEntry;
  modules: Record<string, ClientManifestEntry>;
}

export interface BuildRuntimeManifest {
  version: number;
  buildId: string;
  protocolVersion: number;
  rootDir: string;
  generatedDir: string;
  distDir: string;
  styles: Array<{
    href: string;
    sourcePath: string;
    outputPath: string;
  }>;
}

export interface BuildManifests {
  routes: RouteManifest;
  actions: ActionManifest;
  cache: CacheManifest;
  client: ClientManifest;
  runtime: BuildRuntimeManifest;
}

export interface ScannedProject {
  config: ResolvedReoraConfig;
  modules: Record<string, ModuleMeta>;
  routeManifest: RouteManifest;
  actionManifest: ActionManifest;
  cacheManifest: CacheManifest;
}

export interface BuildResult {
  buildId: string;
  rootDir: string;
  distDir: string;
  manifestsDir: string;
  generatedDir: string;
  config: ResolvedReoraConfig;
  manifests: BuildManifests;
}
