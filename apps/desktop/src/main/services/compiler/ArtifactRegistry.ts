import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, realpath, rm, unlink } from "node:fs/promises";
import path from "node:path";

export class ArtifactRegistry {
  private readonly artifacts = new Map<string, string>();

  constructor(private readonly snapshotDirectory?: string) {}

  async registerPdf(pdfPath: string, outputDirectory: string): Promise<string> {
    const canonicalPdf = await realpath(pdfPath);
    const canonicalOutput = await realpath(outputDirectory);
    const relative = path.relative(canonicalOutput, canonicalPdf);
    if (relative.startsWith("..") || path.isAbsolute(relative) || path.extname(canonicalPdf).toLowerCase() !== ".pdf") {
      throw new Error("Compiler PDF output is outside the build directory");
    }
    const id = randomUUID();
    let targetDir = canonicalOutput;
    if (this.snapshotDirectory) {
      await mkdir(this.snapshotDirectory, { recursive: true });
      targetDir = await realpath(this.snapshotDirectory);
    }
    // A later failed build can replace the working PDF before BibTeX fails.
    const previewPath = path.join(targetDir, `.${id}.preview.pdf`);
    await copyFile(canonicalPdf, previewPath, constants.COPYFILE_EXCL);
    this.artifacts.set(id, previewPath);
    while (this.artifacts.size > 12) {
      const oldest = this.artifacts.keys().next().value;
      if (!oldest) break;
      const oldPath = this.artifacts.get(oldest);
      this.artifacts.delete(oldest);
      if (oldPath) await unlink(oldPath).catch(() => undefined);
    }
    return `easy-latex://pdf/${id}`;
  }

  resolve(url: string): string | null {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "easy-latex:" || parsed.hostname !== "pdf") return null;
      const id = parsed.pathname.replace(/^\//, "");
      return /^[0-9a-f-]{36}$/i.test(id) ? this.artifacts.get(id) ?? null : null;
    } catch {
      return null;
    }
  }

  async cleanupRuntimeSnapshots(): Promise<void> {
    this.artifacts.clear();
    if (this.snapshotDirectory) {
      await rm(this.snapshotDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  clear(): void {
    this.artifacts.clear();
  }
}
