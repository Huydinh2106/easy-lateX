import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveManagedCachePaths, resolveTeXLiveExecutable } from "./TeXLivePaths";

export interface OpenTypeFontMetadata {
  family: string;
  subfamily: string;
}

function readUint16BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0);
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) >>> 0) +
    (((buf[offset + 1] ?? 0) << 16) >>> 0) +
    (((buf[offset + 2] ?? 0) << 8) >>> 0) +
    (buf[offset + 3] ?? 0)
  );
}

function decodeUtf16BE(bytes: Uint8Array): string {
  const chars: string[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    chars.push(String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)));
  }
  return chars.join("").replace(/\0/g, "").trim();
}

/**
 * Pure binary parser for OpenType/TrueType SFNT `name` tables.
 * Extracts the preferred font family (Name ID 16 or 1) and subfamily (Name ID 17 or 2).
 */
export function parseOpenTypeFontMetadata(bytes: Uint8Array): OpenTypeFontMetadata | null {
  if (bytes.length < 12) return null;
  const numTables = readUint16BE(bytes, 4);
  if (numTables === 0 || 12 + numTables * 16 > bytes.length) return null;

  let nameTableOffset = -1;
  let nameTableLength = 0;
  for (let i = 0; i < numTables; i++) {
    const entryOffset = 12 + i * 16;
    const tag = String.fromCharCode(
      bytes[entryOffset] ?? 0,
      bytes[entryOffset + 1] ?? 0,
      bytes[entryOffset + 2] ?? 0,
      bytes[entryOffset + 3] ?? 0
    );
    if (tag === "name") {
      nameTableOffset = readUint32BE(bytes, entryOffset + 8);
      nameTableLength = readUint32BE(bytes, entryOffset + 12);
      break;
    }
  }
  if (nameTableOffset < 0 || nameTableOffset + 6 > bytes.length || nameTableLength < 6) return null;

  const count = readUint16BE(bytes, nameTableOffset + 2);
  const stringOffset = nameTableOffset + readUint16BE(bytes, nameTableOffset + 4);
  if (nameTableOffset + 6 + count * 12 > bytes.length) return null;

  const names = new Map<number, { priority: number; value: string }>();
  for (let i = 0; i < count; i++) {
    const recOffset = nameTableOffset + 6 + i * 12;
    const platformId = readUint16BE(bytes, recOffset);
    const encodingId = readUint16BE(bytes, recOffset + 2);
    const languageId = readUint16BE(bytes, recOffset + 4);
    const nameId = readUint16BE(bytes, recOffset + 6);
    const length = readUint16BE(bytes, recOffset + 8);
    const offset = readUint16BE(bytes, recOffset + 10);

    if (nameId !== 1 && nameId !== 2 && nameId !== 16 && nameId !== 17) continue;
    const start = stringOffset + offset;
    const end = start + length;
    if (start < 0 || end > bytes.length || length === 0) continue;

    let decoded = "";
    let priority = 0;
    if (platformId === 3 && (encodingId === 1 || encodingId === 10)) {
      decoded = decodeUtf16BE(bytes.subarray(start, end));
      priority = languageId === 0x0409 ? 10 : 8;
    } else if (platformId === 0) {
      decoded = decodeUtf16BE(bytes.subarray(start, end));
      priority = 7;
    } else if (platformId === 1 && encodingId === 0) {
      decoded = Buffer.from(bytes.subarray(start, end)).toString("latin1").replace(/\0/g, "").trim();
      priority = languageId === 0 ? 5 : 3;
    }

    if (!decoded) continue;
    const existing = names.get(nameId);
    if (!existing || priority > existing.priority) {
      names.set(nameId, { priority, value: decoded });
    }
  }

  const family = names.get(16)?.value ?? names.get(1)?.value;
  if (!family) return null;
  const subfamily = names.get(17)?.value ?? names.get(2)?.value ?? "Regular";
  return { family, subfamily };
}

interface FontFaceGroup {
  family: string;
  extension: ".otf" | ".ttf";
  upright?: string;
  bold?: string;
  italic?: string;
  boldItalic?: string;
}

function classifyStyle(subfamily: string, basename: string): "upright" | "bold" | "italic" | "boldItalic" | "other" {
  const combined = `${subfamily} ${basename}`.toLowerCase();
  const isBold = /\bbold\b|[-_]bold\b|\bbd\b/.test(combined) && !/semibold|demibold|extrabold|ultrabold/.test(combined);
  const isItalic = /\b(?:italic|oblique|slanted)\b|[-_](?:italic|oblique|it)\b/.test(combined);
  if (isBold && isItalic) return "boldItalic";
  if (isBold) return "bold";
  if (isItalic) return "italic";
  if (/\b(?:regular|roman|normal|book|upright)\b|[-_](?:regular|roman)\b/.test(combined)) return "upright";
  return "other";
}

function sanitizeFontspecFilename(family: string): string {
  return family.replace(/\s+/g, "").replace(/[\\/:*?"<>|]/g, "");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function collectFontFiles(dir: string, acc: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFontFiles(full, acc);
    } else if (entry.isFile() && /\.(?:otf|ttf)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

async function collectUpstreamFontspecNames(texmfDist: string): Promise<Set<string>> {
  const result = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".fontspec")) {
        result.add(entry.name.toLowerCase());
      }
    }
  };
  await walk(path.join(texmfDist, "tex"));
  return result;
}

function runQuickCommand(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve) => {
    if (!existsSync(command)) {
      resolve();
      return;
    }
    const child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      env,
      stdio: "ignore"
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
}

export function buildPortableFontconfigXml(rootDir: string, platform: NodeJS.Platform = process.platform): string {
  const paths = resolveManagedCachePaths(rootDir);
  const dirs = [
    path.join(rootDir, "texmf-dist", "fonts", "opentype"),
    path.join(rootDir, "texmf-dist", "fonts", "truetype"),
    path.join(rootDir, "texmf-local", "fonts", "opentype"),
    path.join(rootDir, "texmf-local", "fonts", "truetype")
  ];

  if (platform === "darwin") {
    dirs.push("/System/Library/Fonts", "/Library/Fonts", "~/Library/Fonts");
  } else if (platform === "win32") {
    dirs.push("WINDOWSFONTDIR");
  } else {
    dirs.push("/usr/share/fonts", "/usr/local/share/fonts", "~/.local/share/fonts", "~/.fonts");
  }

  return [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    "<fontconfig>",
    ...dirs.map((dir) => `  <dir>${escapeXml(dir)}</dir>`),
    `  <cachedir>${escapeXml(paths.fontCacheDir)}</cachedir>`,
    "</fontconfig>",
    ""
  ].join("\n");
}

/**
 * Keeps managed TeX Live OpenType/TrueType fonts discoverable by display name in both
 * XeLaTeX (via `.fontspec` files for macOS CoreText and `fonts.conf` for Linux/Windows)
 * and LuaLaTeX (by clearing stale `luaotfload` font caches after font installations).
 */
export async function syncManagedTeXLiveFonts(
  rootDir: string,
  env: NodeJS.ProcessEnv,
  options: {
    platform?: NodeJS.Platform;
    arch?: string;
    invalidateLuaOtfCache?: boolean;
  } = {}
): Promise<{ generatedDescriptors: number }> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const paths = resolveManagedCachePaths(rootDir);
  const texmfDist = path.join(rootDir, "texmf-dist");

  await Promise.all([
    mkdir(path.dirname(paths.fontConfigFile), { recursive: true }),
    mkdir(paths.fontCacheDir, { recursive: true }),
    mkdir(paths.localFontsDir, { recursive: true })
  ]);

  await writeFile(paths.fontConfigFile, buildPortableFontconfigXml(rootDir, platform), "utf8");

  const fontFiles = [
    ...(await collectFontFiles(path.join(texmfDist, "fonts", "opentype"))),
    ...(await collectFontFiles(path.join(texmfDist, "fonts", "truetype")))
  ];

  const groups = new Map<string, FontFaceGroup>();
  for (const fontPath of fontFiles) {
    const ext = path.extname(fontPath).toLowerCase() as ".otf" | ".ttf";
    const stem = path.basename(fontPath, path.extname(fontPath));
    // Read up to 128 KB — SFNT header + table directory + `name` table sit near the start.
    // Fallback to full read only if `name` table wasn't inside the first slice.
    let bytes: Uint8Array;
    try {
      bytes = await readFile(fontPath);
    } catch {
      continue;
    }
    const meta = parseOpenTypeFontMetadata(bytes);
    if (!meta?.family) continue;
    const key = meta.family.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { family: meta.family, extension: ext };
      groups.set(key, group);
    }
    if (group.extension !== ext) continue;

    const style = classifyStyle(meta.subfamily, stem);
    if (style === "upright" && !group.upright) group.upright = stem;
    else if (style === "bold" && !group.bold) group.bold = stem;
    else if (style === "italic" && !group.italic) group.italic = stem;
    else if (style === "boldItalic" && !group.boldItalic) group.boldItalic = stem;
  }

  const upstreamFontspecs = await collectUpstreamFontspecNames(texmfDist);
  let generatedDescriptors = 0;

  for (const group of groups.values()) {
    if (!group.upright) continue;
    const noSpaces = sanitizeFontspecFilename(group.family);
    if (!noSpaces) continue;
    const fileName = `${noSpaces}.fontspec`;
    if (upstreamFontspecs.has(fileName.toLowerCase())) continue;

    const targetNames = group.family === noSpaces ? group.family : `${group.family}, ${noSpaces}`;
    const features: string[] = [
      `  Extension = ${group.extension},`,
      `  UprightFont = ${group.upright}`
    ];
    if (group.bold) features.push(`  BoldFont = ${group.bold}`);
    if (group.italic) features.push(`  ItalicFont = ${group.italic}`);
    if (group.boldItalic) features.push(`  BoldItalicFont = ${group.boldItalic}`);

    const lines = [
      `\\defaultfontfeatures[${targetNames}]{`,
      ...features.map((line, index) => (index < features.length - 1 && !line.endsWith(",") ? `${line},` : line)),
      "}",
      ""
    ];
    await writeFile(path.join(paths.localFontsDir, fileName), lines.join("\n"), "utf8");
    generatedDescriptors++;
  }

  const mktexlsr = resolveTeXLiveExecutable(rootDir, "mktexlsr", platform, arch);
  await runQuickCommand(mktexlsr, [path.join(rootDir, "texmf-local")], env);

  if (options.invalidateLuaOtfCache) {
    // Clear luaotfload's font names cache so LuaLaTeX immediately sees newly installed fonts.
    const luaCacheNamesDir = path.join(rootDir, "texmf-var", "luatex-cache", "generic", "names");
    await rm(luaCacheNamesDir, { recursive: true, force: true }).catch(() => undefined);
  }

  return { generatedDescriptors };
}
