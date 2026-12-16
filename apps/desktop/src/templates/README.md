# Built-in project templates

Each directory has a matching ID in [catalog.ts](catalog.ts). The desktop main process bundles its top-level `.tex` and `.bib` files as text. The gallery loads only metadata and WebP page previews.

To add a template, create a directory with a unique, stable ID, put the root document in `main.tex` and keep chapter or bibliography files alongside it. Add a catalog entry with the document language, a short description and search terms in both languages. Use files and packages that work with the default pdfLaTeX engine.

Run this example from the repository root after editing a template. It uses `latexmk`, Poppler's `pdftoppm` and `cwebp` on your PATH.

```sh
node scripts/template-previews.mjs thesis-vi
```

Omit the ID to rebuild all previews. Review the generated pages and include them with the sources. Run `npm test` for creation and gallery checks. The optional `npm run compiler:test` suite also compiles each template with the managed TeX Live runtime.
