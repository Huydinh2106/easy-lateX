import type { AiImageMimeType, AiMessageAttachment } from "@easy-latex/shared-types";
import type { FileEntry } from "@zip.js/zip.js";
import { IGNORED_BUILD_EXTENSIONS, MAX_TREE_ENTRIES, isProtectedRelativePath } from "../../../shared/constants/files";

export const MAX_AI_ATTACHMENTS = 6;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const MAX_EXTRACTED_TEXT_CHARS = 150_000;

export const AI_ATTACHMENT_ACCEPT = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  ".pdf",
  ".zip",
  ".tex",
  ".bib",
  ".cls",
  ".sty",
  ".md",
  ".txt",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".css",
  ".log",
  ".py",
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".r",
  ".m",
  ".c",
  ".cpp",
  ".h",
  ".java",
  ".sh",
  ".sql"
].join(",");

const TEXT_EXTENSIONS = new Set([
  ".tex", ".ltx", ".bib", ".cls", ".sty", ".dtx", ".ins", ".bst", ".def", ".cfg",
  ".md", ".markdown", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml",
  ".xml", ".html", ".htm", ".css", ".log", ".aux", ".toc",
  ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".r", ".m", ".c", ".cc", ".cpp", ".h", ".hpp", ".java", ".go", ".rs",
  ".sh", ".bash", ".zsh", ".sql", ".ini", ".toml", ".env"
]);

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function createAttachmentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readFileAsUint8Array(file: File, offset = 0, length = file.size): Promise<Uint8Array> {
  const chunk = file.slice(offset, offset + length);
  if (typeof chunk.arrayBuffer === "function") {
    return chunk.arrayBuffer().then(buffer => new Uint8Array(buffer));
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read "${file.name}".`));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error(`Could not read binary data from "${file.name}".`));
      }
    };
    reader.readAsArrayBuffer(chunk);
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

function resolveDirectImageMime(file: File): AiImageMimeType | null {
  const mime = file.type.toLowerCase();
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp") {
    return mime;
  }
  const ext = getExtension(file.name);
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return null;
}

function isConvertibleImage(file: File): boolean {
  const mime = file.type.toLowerCase();
  const ext = getExtension(file.name);
  return (
    mime === "image/gif" ||
    mime === "image/bmp" ||
    mime === "image/svg+xml" ||
    ext === ".gif" ||
    ext === ".bmp"
  );
}

async function convertImageToPngBase64(file: File): Promise<string> {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error(`Unsupported image format "${file.name}". Use PNG, JPEG, or WebP.`);
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not decode image "${file.name}".`));
      el.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error(`Could not process image "${file.name}".`);
    }
    ctx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    if (comma === -1) throw new Error(`Could not encode "${file.name}" as PNG.`);
    return dataUrl.slice(comma + 1);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function extractPdfAttachment(file: File, bytes: Uint8Array): Promise<AiMessageAttachment> {
  const [{ GlobalWorkerOptions, getDocument }, workerMod] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")
  ]);
  if (!GlobalWorkerOptions.workerSrc && typeof workerMod.default === "string") {
    GlobalWorkerOptions.workerSrc = workerMod.default;
  }

  const loadingTask = getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  try {
    const maxPages = Math.min(pdf.numPages, 40);
    const chunks: string[] = [];
    let totalChars = 0;

    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map(item => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (pageText) {
        const block = `[Page ${pageNumber}]\n${pageText}`;
        chunks.push(block);
        totalChars += block.length;
        if (totalChars >= MAX_EXTRACTED_TEXT_CHARS) break;
      }
    }

    const joined = chunks.join("\n\n").trim();
    if (joined.length > 0) {
      const clipped = joined.length > MAX_EXTRACTED_TEXT_CHARS
        ? `${joined.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n... [truncated]`
        : joined;
      return {
        id: createAttachmentId(),
        name: file.name,
        mimeType: "application/pdf",
        kind: "file",
        size: file.size,
        textContent: clipped
      };
    }

    // Fallback for scanned image-only PDFs: render page 1 as PNG for vision models.
    if (typeof document !== "undefined") {
      const firstPage = await pdf.getPage(1);
      const viewport = firstPage.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        await firstPage.render({ canvas, canvasContext: ctx, viewport }).promise;
        const dataUrl = canvas.toDataURL("image/png");
        const comma = dataUrl.indexOf(",");
        if (comma !== -1) {
          return {
            id: createAttachmentId(),
            name: `${file.name} (page 1)`,
            mimeType: "image/png",
            kind: "image",
            size: file.size,
            dataBase64: dataUrl.slice(comma + 1)
          };
        }
      }
    }

    throw new Error(`"${file.name}" has no selectable text and could not be rendered as an image.`);
  } finally {
    await pdf.destroy().catch(() => undefined);
  }
}

function looksBinary(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function zipSourcePriority(entry: FileEntry): number {
  if (/(^|[\\/])main\.tex$/i.test(entry.filename)) return 0;
  if (/\.(tex|ltx)$/i.test(entry.filename)) return 1;
  return 2;
}

async function readZipEntry(entry: FileEntry, remaining: number): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const stop = new Error("Finished reading ZIP preview");
  // Stop decompression at the text budget, even if the entry is much larger.
  const output = new WritableStream<Uint8Array>({
    write(bytes) {
      if (bytes.includes(0)) {
        text = "";
        throw stop;
      }
      text += decoder.decode(bytes, { stream: true });
      if (text.length > remaining) throw stop;
    }
  });
  try {
    await entry.getData(output, { checkCrc32: true });
    text += decoder.decode();
  } catch (error) {
    if (error !== stop) throw error;
  }
  return text;
}

async function readZipText(file: File): Promise<string> {
  const { Reader, ZipReader } = await import("@zip.js/zip.js/lib/zip-core-native.js");
  const source = new Reader(file);
  source.size = file.size;
  source.readUint8Array = (offset, length) => readFileAsUint8Array(file, offset, length);
  const archive = new ZipReader(source, { useWebWorkers: false });
  let text = "";
  try {
    const entries: FileEntry[] = [];
    let count = 0;
    for await (const entry of archive.getEntriesGenerator()) {
      if (++count > MAX_TREE_ENTRIES) break;
      if (entry.directory || entry.encrypted || entry.symlink || !entry.uncompressedSize) continue;
      const path = entry.filename.replaceAll("\\", "/");
      const ext = getExtension(path);
      if (!TEXT_EXTENSIONS.has(ext) || IGNORED_BUILD_EXTENSIONS.has(ext) || ext === ".env") continue;
      const hidden = path.split("/").some(part => (part !== "." && part.startsWith(".")) || part === "__MACOSX");
      if (hidden || isProtectedRelativePath(path)) continue;
      entries.push(entry);
    }
    entries.sort((a, b) => zipSourcePriority(a) - zipSourcePriority(b));
    for (const entry of entries) {
      const header = `${text ? "\n\n" : ""}--- ${entry.filename} ---\n`;
      const content = await readZipEntry(entry, MAX_EXTRACTED_TEXT_CHARS - text.length - header.length);
      if (content) text += header + content;
      if (text.length > MAX_EXTRACTED_TEXT_CHARS) break;
    }
    if (text && count > MAX_TREE_ENTRIES) text += "\n... [truncated]";
  } catch {
    throw new Error(`Could not read ZIP "${file.name}". Check that it is a valid, unencrypted ZIP archive.`);
  } finally {
    await archive.close();
  }
  if (!text) {
    throw new Error(`No readable text files in ZIP "${file.name}". Attach images or PDFs separately.`);
  }
  return text;
}

export interface ReadAttachmentsResult {
  added: AiMessageAttachment[];
  errors: string[];
}

export async function readAiAttachmentFiles(
  files: File[],
  existingCount: number
): Promise<ReadAttachmentsResult> {
  const added: AiMessageAttachment[] = [];
  const errors: string[] = [];
  const remainingSlots = Math.max(0, MAX_AI_ATTACHMENTS - existingCount);

  if (files.length > remainingSlots) {
    errors.push(`You can attach up to ${MAX_AI_ATTACHMENTS} images or files per message.`);
  }

  for (const file of files.slice(0, remainingSlots)) {
    const ext = getExtension(file.name);
    const directImageMime = resolveDirectImageMime(file);

    // 1. Direct PNG / JPEG / WebP image
    if (directImageMime) {
      if (file.size > MAX_IMAGE_BYTES) {
        errors.push(`Image "${file.name}" exceeds the 5 MB limit.`);
        continue;
      }
      try {
        const bytes = await readFileAsUint8Array(file);
        added.push({
          id: createAttachmentId(),
          name: file.name || `image.${directImageMime.split("/")[1]}`,
          mimeType: directImageMime,
          kind: "image",
          size: file.size,
          dataBase64: bytesToBase64(bytes)
        });
      } catch (caught) {
        errors.push(caught instanceof Error ? caught.message : `Could not read "${file.name}".`);
      }
      continue;
    }

    // 2. Convertible image (GIF / BMP)
    if (isConvertibleImage(file)) {
      if (file.size > MAX_IMAGE_BYTES) {
        errors.push(`Image "${file.name}" exceeds the 5 MB limit.`);
        continue;
      }
      try {
        const pngBase64 = await convertImageToPngBase64(file);
        added.push({
          id: createAttachmentId(),
          name: file.name,
          mimeType: "image/png",
          kind: "image",
          size: file.size,
          dataBase64: pngBase64
        });
      } catch (caught) {
        errors.push(caught instanceof Error ? caught.message : `Could not process "${file.name}".`);
      }
      continue;
    }

    // 3. PDF documents (text extraction with page-1 image fallback)
    if (file.type === "application/pdf" || ext === ".pdf") {
      if (file.size > MAX_PDF_BYTES) {
        errors.push(`PDF "${file.name}" exceeds the 8 MB limit.`);
        continue;
      }
      try {
        const bytes = await readFileAsUint8Array(file);
        added.push(await extractPdfAttachment(file, bytes));
      } catch (caught) {
        errors.push(caught instanceof Error ? caught.message : `Could not extract text from "${file.name}".`);
      }
      continue;
    }

    // 4. Text files and ZIP projects share a bounded text preview.
    try {
      const isZip = ext === ".zip" || file.type === "application/zip" || file.type === "application/x-zip-compressed";
      let decoded: string;
      if (isZip) {
        decoded = await readZipText(file);
      } else {
        // Four bytes per character cover even multi-byte UTF-8 without loading the whole file.
        const bytes = await readFileAsUint8Array(file, 0, 4 * MAX_EXTRACTED_TEXT_CHARS);
        const isDeclaredText = file.type.startsWith("text/") || file.type === "application/json" || TEXT_EXTENSIONS.has(ext);
        if (!isDeclaredText && looksBinary(bytes)) {
          errors.push(`Unsupported binary file "${file.name}". Attach images, PDFs, ZIPs, or text/LaTeX/code files.`);
          continue;
        }
        decoded = new TextDecoder("utf-8").decode(bytes);
      }
      const clipped = decoded.length > MAX_EXTRACTED_TEXT_CHARS
        ? `${decoded.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n... [truncated]`
        : decoded;
      added.push({
        id: createAttachmentId(),
        name: file.name,
        mimeType: isZip ? "application/zip" : file.type || "text/plain",
        kind: "file",
        size: file.size,
        textContent: clipped
      });
    } catch (caught) {
      errors.push(caught instanceof Error ? caught.message : `Could not read "${file.name}".`);
    }
  }

  return { added, errors };
}
