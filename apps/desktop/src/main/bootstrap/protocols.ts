import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import type { ArtifactRegistry } from "../services/compiler/ArtifactRegistry";
import type { PreviewCacheManager } from "../services/compiler/PreviewCacheManager";

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: "easy-latex", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
  ]);
}

export function registerEasyLatexProtocol(
  artifacts: ArtifactRegistry,
  previewCache: PreviewCacheManager
): void {
  protocol.handle("easy-latex", async (request) => {
    const artifact = artifacts.resolve(request.url) ?? await previewCache.resolveCoverUrl(request.url);
    if (!artifact) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(artifact).toString());
  });
}
