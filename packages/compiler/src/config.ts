import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type babel from "@babel/core";

export const MANIFEST_VERSION = 1;
export const DEFAULT_PROTOCOL_VERSION = 1;

export interface CacheSnapshot {
  value: unknown;
  expiresAt?: number;
  tags: string[];
  path?: string;
}

export interface CacheAdapter {
  get(key: string): Promise<CacheSnapshot | undefined>;
  set(key: string, value: CacheSnapshot): Promise<void>;
  delete(key: string): Promise<void>;
  entries(): AsyncIterable<[string, CacheSnapshot]> | Iterable<[string, CacheSnapshot]> | Promise<Array<[string, CacheSnapshot]>>;
  clear?(): Promise<void> | void;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface ActionHookContext {
  request: Request;
  actionId: string;
  args: unknown[];
}

export interface ActionHooks {
  authorize?(context: ActionHookContext): Promise<void> | void;
  beforeInvoke?(context: ActionHookContext): Promise<void> | void;
  afterInvoke?(context: ActionHookContext & { result: unknown }): Promise<void> | void;
  onError?(context: ActionHookContext & { error: unknown }): Promise<void> | void;
}

export interface ReactCompilerOptions {
  enabled?: boolean;
  filter?: RegExp;
  reactCompilerConfig?: babel.PluginOptions;
}

export interface ReoraConfig {
  srcDir?: string;
  appDir?: string;
  styles?: string[];
  dev?: {
    liveReload?: boolean;
    debounceMs?: number;
  };
  build?: {
    distDir?: string;
    cacheDir?: string;
    assetPrefix?: string;
    runtimeEntryNaming?: string;
    moduleEntryNaming?: string;
    chunkNaming?: string;
  };
  server?: {
    port?: number;
    hostname?: string;
    trustProxyHeaders?: boolean;
    secureCookies?: boolean;
    healthPath?: string;
    readyPath?: string;
    actions?: {
      bodyLimitBytes?: number;
      timeoutMs?: number;
      hooks?: ActionHooks;
    };
  };
  cache?: {
    adapter?: CacheAdapter;
  };
  logger?: Logger;
  reactCompiler?: ReactCompilerOptions;
  experimental?: {
    protocolVersion?: number;
  };
}

export interface ResolvedStyleAsset {
  sourcePath: string;
  href: string;
  outputPath: string;
}

export interface ResolvedReoraConfig {
  rootDir: string;
  workspaceRoot: string;
  srcDir: string;
  appDir: string;
  build: {
    distDir: string;
    manifestsDir: string;
    clientDir: string;
    stylesDir: string;
    cacheDir: string;
    generatedDir: string;
    entriesDir: string;
    assetPrefix: string;
    runtimeEntryNaming: string;
    moduleEntryNaming: string;
    chunkNaming: string;
  };
  dev: {
    liveReload: boolean;
    debounceMs: number;
  };
  server: {
    port: number;
    hostname: string;
    trustProxyHeaders: boolean;
    secureCookies: boolean;
    healthPath: string;
    readyPath: string;
    actions: {
      bodyLimitBytes: number;
      timeoutMs: number;
      hooks?: ActionHooks;
    };
  };
  cache: {
    adapter?: CacheAdapter;
  };
  logger: Logger;
  reactCompiler: Required<Pick<ReactCompilerOptions, "enabled">> & Omit<ReactCompilerOptions, "enabled">;
  experimental: {
    protocolVersion: number;
  };
  styles: ResolvedStyleAsset[];
}

export function defineConfig(config: ReoraConfig): ReoraConfig {
  return config;
}

function createConsoleLogger(): Logger {
  const emit = (level: "debug" | "info" | "warn" | "error", message: string, fields?: Record<string, unknown>) => {
    const payload = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
    console[level](`[reora] ${message}${payload}`);
  };

  return {
    debug(message, fields) {
      emit("debug", message, fields);
    },
    info(message, fields) {
      emit("info", message, fields);
    },
    warn(message, fields) {
      emit("warn", message, fields);
    },
    error(message, fields) {
      emit("error", message, fields);
    },
  };
}

async function resolveWorkspaceRoot(startDir: string): Promise<string> {
  let currentDir = path.resolve(startDir);
  while (true) {
    const packageJsonPath = path.join(currentDir, "package.json");
    if (existsSync(packageJsonPath)) {
      const parsed = JSON.parse(await readFile(packageJsonPath, "utf8")) as { workspaces?: unknown };
      if (parsed.workspaces) {
        return currentDir;
      }
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return startDir;
    }
    currentDir = parentDir;
  }
}

export async function loadReoraConfig(rootDir: string): Promise<ResolvedReoraConfig> {
  const normalizedRoot = path.resolve(rootDir);
  const workspaceRoot = await resolveWorkspaceRoot(normalizedRoot);
  const configPath = path.join(normalizedRoot, "reora.config.ts");
  const userConfig = existsSync(configPath)
    ? (await import(`${new URL(`file://${configPath}`).href}?t=${Date.now()}`)).default as ReoraConfig | undefined
    : undefined;

  const srcDir = path.join(normalizedRoot, userConfig?.srcDir ?? "src");
  const appDir = path.join(normalizedRoot, userConfig?.appDir ?? path.join("src", "app"));
  const distDir = path.join(normalizedRoot, userConfig?.build?.distDir ?? "dist");
  const manifestsDir = path.join(distDir, "manifests");
  const clientDir = path.join(distDir, "client");
  const stylesDir = path.join(distDir, "styles");
  const cacheDir = path.join(normalizedRoot, userConfig?.build?.cacheDir ?? ".reora", "cache");
  const generatedDir = path.join(cacheDir, "generated");
  const entriesDir = path.join(cacheDir, "entries");
  const assetPrefix = userConfig?.build?.assetPrefix ?? "/assets";
  const styles = (userConfig?.styles ?? ["styles/globals.css"]).map((stylePath) => {
    const normalized = stylePath.replaceAll("\\", "/");
    return {
      sourcePath: path.join(normalizedRoot, stylePath),
      href: `/${normalized}`,
      outputPath: path.join(distDir, normalized),
    };
  });

  return {
    rootDir: normalizedRoot,
    workspaceRoot,
    srcDir,
    appDir,
    build: {
      distDir,
      manifestsDir,
      clientDir,
      stylesDir,
      cacheDir,
      generatedDir,
      entriesDir,
      assetPrefix,
      runtimeEntryNaming: userConfig?.build?.runtimeEntryNaming ?? "runtime/[name]-[hash].[ext]",
      moduleEntryNaming: userConfig?.build?.moduleEntryNaming ?? "modules/[name]-[hash].[ext]",
      chunkNaming: userConfig?.build?.chunkNaming ?? "chunks/[name]-[hash].[ext]",
    },
    dev: {
      liveReload: userConfig?.dev?.liveReload ?? true,
      debounceMs: userConfig?.dev?.debounceMs ?? 75,
    },
    server: {
      port: userConfig?.server?.port ?? 3000,
      hostname: userConfig?.server?.hostname ?? "0.0.0.0",
      trustProxyHeaders: userConfig?.server?.trustProxyHeaders ?? false,
      secureCookies: userConfig?.server?.secureCookies ?? process.env.NODE_ENV === "production",
      healthPath: userConfig?.server?.healthPath ?? "/healthz",
      readyPath: userConfig?.server?.readyPath ?? "/readyz",
      actions: {
        bodyLimitBytes: userConfig?.server?.actions?.bodyLimitBytes ?? 128 * 1024,
        timeoutMs: userConfig?.server?.actions?.timeoutMs ?? 10_000,
        hooks: userConfig?.server?.actions?.hooks,
      },
    },
    cache: {
      adapter: userConfig?.cache?.adapter,
    },
    logger: userConfig?.logger ?? createConsoleLogger(),
    reactCompiler: {
      enabled: userConfig?.reactCompiler?.enabled ?? true,
      filter: userConfig?.reactCompiler?.filter,
      reactCompilerConfig: userConfig?.reactCompiler?.reactCompilerConfig,
    },
    experimental: {
      protocolVersion: userConfig?.experimental?.protocolVersion ?? DEFAULT_PROTOCOL_VERSION,
    },
    styles,
  };
}
