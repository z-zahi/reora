import path from "node:path";

function cacheControlForPath(urlPath: string): string {
  if (urlPath.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }

  return "no-store";
}

function contentTypeForPath(filePath: string): string | null {
  if (filePath.endsWith(".js")) {
    return "text/javascript; charset=utf-8";
  }
  if (filePath.endsWith(".map")) {
    return "application/json; charset=utf-8";
  }
  if (filePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (filePath.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }
  return null;
}

export async function serveStaticAsset(filePath: string, urlPath: string): Promise<Response> {
  const file = Bun.file(filePath);
  if (!await file.exists()) {
    return new Response("Not found", { status: 404 });
  }

  const headers = new Headers({
    "Cache-Control": cacheControlForPath(urlPath),
  });
  const contentType = contentTypeForPath(filePath);
  if (contentType) {
    headers.set("Content-Type", contentType);
  }

  return new Response(file, { headers });
}

export function resolveDistAssetPath(distDir: string, urlPath: string): string {
  const normalized = urlPath.replace(/^\/+/, "");
  return path.join(distDir, normalized);
}
