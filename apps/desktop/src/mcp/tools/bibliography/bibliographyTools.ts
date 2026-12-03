import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FileManager } from "../../../main/services/filesystem/FileManager";

export interface BibEntry {
  key: string;
  type: string;
  file: string;
  line: number;
  title?: string | undefined;
  author?: string | undefined;
  year?: string | undefined;
  journal?: string | undefined;
  booktitle?: string | undefined;
  doi?: string | undefined;
}

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

function extractBibField(body: string, fieldName: string): string | undefined {
  const regex = new RegExp(`(?:^|[,\\s])${fieldName}\\s*=\\s*(?:\\{([^{}]*(?:\\{[^{}]*\\}[^{}]*)*)\\}|"([^"]*)")`, "i");
  const match = regex.exec(body);
  const raw = match?.[1] ?? match?.[2];
  return raw ? raw.replace(/\s+/g, " ").trim() : undefined;
}

export function parseBibTexEntries(content: string, filePath: string): BibEntry[] {
  const entries: BibEntry[] = [];
  const headerPattern = /@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/g;
  let match: RegExpExecArray | null;

  while ((match = headerPattern.exec(content)) !== null) {
    const entryType = match[1]!.toLowerCase();
    if (entryType === "comment" || entryType === "preamble" || entryType === "string") continue;
    const key = match[2]!.trim();
    const startIndex = match.index;
    const line = content.slice(0, startIndex).split("\n").length;

    // Scan balanced braces to capture entry body.
    let depth = 1;
    let cursor = match.index + match[0].length;
    while (cursor < content.length && depth > 0) {
      const ch = content[cursor];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      cursor += 1;
    }
    const body = content.slice(match.index + match[0].length, Math.max(match.index + match[0].length, cursor - 1));

    const title = extractBibField(body, "title");
    const author = extractBibField(body, "author");
    const year = extractBibField(body, "year");
    const journal = extractBibField(body, "journal");
    const booktitle = extractBibField(body, "booktitle");
    const doi = extractBibField(body, "doi");

    entries.push({
      key,
      type: entryType,
      file: filePath,
      line,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(year ? { year } : {}),
      ...(journal ? { journal } : {}),
      ...(booktitle ? { booktitle } : {}),
      ...(doi ? { doi } : {})
    });
  }

  return entries;
}

async function loadAllWorkspaceBibEntries(files: FileManager): Promise<BibEntry[]> {
  const tree = await files.list();
  const bibFiles = tree.filter((entry) => entry.kind === "file" && entry.path.toLowerCase().endsWith(".bib"));
  const all: BibEntry[] = [];

  for (const bibFile of bibFiles) {
    try {
      const loaded = await files.read(bibFile.path);
      all.push(...parseBibTexEntries(loaded.content, bibFile.path));
    } catch {
      // Skip unreadable bib files safely.
    }
  }
  return all;
}

export function registerBibliographyMcpTools(
  server: McpServer,
  deps: { files: FileManager }
): void {
  server.registerTool(
    "get_bibliography_entries",
    {
      title: "Get Bibliography Entries",
      description: "Lists all BibTeX entries parsed from .bib files inside the active LaTeX project.",
      inputSchema: {
        file: z.string().max(1024).optional().describe("Optional project-relative .bib file path to filter by.")
      }
    },
    async ({ file }) => {
      const entries = await loadAllWorkspaceBibEntries(deps.files);
      const filtered = file
        ? entries.filter((entry) => entry.file === deps.files.normalizeRelativePath(file))
        : entries;
      return jsonResult({
        count: filtered.length,
        entries: filtered.slice(0, 200)
      });
    }
  );

  server.registerTool(
    "search_academic_references",
    {
      title: "Search Academic References",
      description: "Searches the active project's BibTeX bibliography entries by keyword, citation key, author, title, or year. Never fabricates external citations.",
      inputSchema: {
        query: z.string().min(1).max(300).describe("Search keyword matching citation key, title, author, venue, or year."),
        limit: z.number().int().min(1).max(50).optional()
      }
    },
    async ({ query, limit }) => {
      const entries = await loadAllWorkspaceBibEntries(deps.files);
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = entries.filter((entry) => {
        const haystack = [entry.key, entry.title, entry.author, entry.year, entry.journal, entry.booktitle, entry.doi]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });
      return jsonResult({
        query,
        totalMatches: matches.length,
        entries: matches.slice(0, limit ?? 20)
      });
    }
  );
}
