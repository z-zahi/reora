import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

const SOURCE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"] as const;

export function normalizeSlashes(value: string): string {
  return value.replaceAll("\\", "/");
}

export function toModuleId(rootDir: string, absPath: string): string {
  return normalizeSlashes(path.relative(rootDir, absPath));
}

export function isSourceFile(filePath: string): boolean {
  return SOURCE_EXTENSIONS.some(ext => filePath.endsWith(ext));
}

export async function collectSourceFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath);
        continue;
      }

      if (entry.isFile() && isSourceFile(absPath)) {
        files.push(absPath);
      }
    }
  }

  await walk(rootDir);
  return files.toSorted();
}

export async function ensureCleanDir(dir: string): Promise<void> {
  await rm(dir, { force: true, recursive: true });
  await mkdir(dir, { recursive: true });
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

export function appRelativePath(srcDir: string, absPath: string): string {
  return normalizeSlashes(path.relative(srcDir, absPath));
}

export function stripExtension(filePath: string): string {
  const extension = path.extname(filePath);
  return filePath.slice(0, filePath.length - extension.length);
}

export function replaceExtension(filePath: string, extension: string): string {
  return `${stripExtension(filePath)}${extension}`;
}

export function buildGeneratedPath(rootDir: string, mode: string, absPath: string, baseDir: string): string {
  return path.join(rootDir, mode, normalizeSlashes(path.relative(baseDir, absPath)).replaceAll(":", "_"));
}

export function slugifyModuleId(moduleId: string): string {
  return moduleId
    .replaceAll("/", "_")
    .replaceAll("\\", "_")
    .replaceAll(".", "_")
    .replaceAll(":", "_")
    .replaceAll("[", "_")
    .replaceAll("]", "_");
}

export function posixRelative(fromPath: string, toPath: string): string {
  let value = normalizeSlashes(path.relative(path.dirname(fromPath), toPath));
  if (!value.startsWith(".")) {
    value = `./${value}`;
  }
  return value;
}

export function segmentParamName(segment: string): string | null {
  if (segment.startsWith("[[...") && segment.endsWith("]]")) {
    return segment.slice(5, -2);
  }
  if (segment.startsWith("[...") && segment.endsWith("]")) {
    return segment.slice(4, -1);
  }
  if (segment.startsWith("[") && segment.endsWith("]")) {
    return segment.slice(1, -1);
  }
  return null;
}

export function routePathFromSegments(segments: string[]): string {
  if (segments.length === 0) {
    return "/";
  }

  const mapped = segments.map((segment) => {
    if (segment.startsWith("[[...") && segment.endsWith("]]")) {
      return `:${segment.slice(5, -2)}*?`;
    }
    if (segment.startsWith("[...") && segment.endsWith("]")) {
      return `:${segment.slice(4, -1)}*`;
    }
    if (segment.startsWith("[") && segment.endsWith("]")) {
      return `:${segment.slice(1, -1)}`;
    }
    return segment;
  });

  return `/${mapped.join("/")}`;
}

export function pathToRegex(routePath: string): string {
  if (routePath === "/") {
    return "^/$";
  }

  const pattern = routePath
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (segment.endsWith("*?") && segment.startsWith(":")) {
        return "(?:/(.*))?";
      }
      if (segment.endsWith("*") && segment.startsWith(":")) {
        return "/(.+)";
      }
      if (segment.startsWith(":")) {
        return "/([^/]+)";
      }
      return `/${segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
    })
    .join("");

  return `^${pattern}/?$`;
}

export function parseRouteParams(routePath: string): string[] {
  return routePath
    .split("/")
    .filter(Boolean)
    .flatMap((segment) => {
      if (!segment.startsWith(":")) {
        return [];
      }
      return [segment.replace(/^:/, "").replace(/\*\??$/, "")];
    });
}

export function removeDirectiveFromPrologue(source: string, directive: string): string {
  const pattern = new RegExp(
    `^(\\s*(?:['"]use (?:client|server|cache)['"];?\\s*)*)(['"]${directive}['"];?\\s*)`,
  );
  return source.replace(pattern, (_, prefix: string) => prefix);
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
