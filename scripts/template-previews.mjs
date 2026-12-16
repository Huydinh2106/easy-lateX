// Run "node scripts/template-previews.mjs [template-id ...]" with latexmk,
// pdftoppm (Poppler) and cwebp on PATH. Omitting the IDs rebuilds all previews.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../apps/desktop/src/templates/", import.meta.url));
const available = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
const requested = process.argv.slice(2);
for (const id of requested.length ? requested : available) {
  if (!available.includes(id)) throw new Error(`Unknown template: ${id}`);
  const src = join(root, id);
  const cwd = mkdtempSync(join(tmpdir(), "easy-latex-template-"));
  try {
    for (const file of readdirSync(src).filter(name => /\.(tex|bib)$/.test(name))) {
      copyFileSync(join(src, file), join(cwd, file));
    }
    console.log(id);
    execFileSync("latexmk", ["-norc", "-pdf", "-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape", "main.tex"], { cwd });
    execFileSync("pdftoppm", ["-png", "-scale-to", "1200", "main.pdf", "page"], { cwd });
    const previews = new Set();
    for (const file of readdirSync(cwd).filter(name => /^page-\d+\.png$/.test(name))) {
      const name = file.replace(".png", ".webp");
      execFileSync("cwebp", ["-quiet", "-q", "88", file, "-o", name], { cwd });
      previews.add(name);
    }
    if (!previews.size) throw new Error("No pages rendered");
    for (const name of previews) copyFileSync(join(cwd, name), join(src, name));
    for (const old of readdirSync(src).filter(name => /^page-\d+\.webp$/.test(name))) {
      if (!previews.has(old)) rmSync(join(src, old));
    }
  } catch (error) {
    console.error(error.stdout?.toString().slice(-1800) || error.message);
    process.exitCode = 1;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
