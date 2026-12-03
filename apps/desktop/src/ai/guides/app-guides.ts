import macosGuideRaw from "../../../resources/guides/easy-latex-guide-macos.md?raw";
import windowsLinuxGuideRaw from "../../../resources/guides/easy-latex-guide-windows-linux.md?raw";

export type EasyLatexGuidePlatform = "macos" | "windows-linux";

export interface HostPlatformInfo {
  hostOs: "macOS" | "Windows" | "Linux";
  guidePlatform: EasyLatexGuidePlatform;
}

export interface EasyLatexGuideDocument {
  id: EasyLatexGuidePlatform;
  title: string;
  appliesTo: string;
  content: string;
  sections: string[];
}

export interface EasyLatexGuideQueryResult {
  currentHostOs: HostPlatformInfo["hostOs"];
  defaultGuidePlatform: EasyLatexGuidePlatform;
  guidePlatform: EasyLatexGuidePlatform;
  title: string;
  availableGuides: EasyLatexGuidePlatform[];
  availableSections: string[];
  matchedSections?: string[] | undefined;
  content: string;
}

function extractLevel2Headings(markdown: string): string[] {
  const headings: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      headings.push(match[1]);
    }
  }
  return headings;
}

const GUIDE_DOCUMENTS: Record<EasyLatexGuidePlatform, EasyLatexGuideDocument> = {
  macos: {
    id: "macos",
    title: "Easy LaTeX User Guide — macOS",
    appliesTo: "macOS (native top menu bar, Command shortcuts)",
    content: macosGuideRaw.trim(),
    sections: extractLevel2Headings(macosGuideRaw)
  },
  "windows-linux": {
    id: "windows-linux",
    title: "Easy LaTeX User Guide — Windows & Linux",
    appliesTo: "Windows and Linux (in-window top menu bar, Ctrl shortcuts)",
    content: windowsLinuxGuideRaw.trim(),
    sections: extractLevel2Headings(windowsLinuxGuideRaw)
  }
};

export const AVAILABLE_GUIDE_PLATFORMS: EasyLatexGuidePlatform[] = ["macos", "windows-linux"];

export function resolveHostGuidePlatform(nodePlatform: NodeJS.Platform = process.platform): EasyLatexGuidePlatform {
  return nodePlatform === "darwin" ? "macos" : "windows-linux";
}

export function describeHostPlatform(nodePlatform: NodeJS.Platform = process.platform): HostPlatformInfo {
  if (nodePlatform === "darwin") {
    return { hostOs: "macOS", guidePlatform: "macos" };
  }
  if (nodePlatform === "win32") {
    return { hostOs: "Windows", guidePlatform: "windows-linux" };
  }
  return { hostOs: "Linux", guidePlatform: "windows-linux" };
}

export function listEasyLatexGuides(): Array<{
  id: EasyLatexGuidePlatform;
  title: string;
  appliesTo: string;
  sections: string[];
}> {
  return AVAILABLE_GUIDE_PLATFORMS.map((id) => {
    const doc = GUIDE_DOCUMENTS[id];
    return {
      id: doc.id,
      title: doc.title,
      appliesTo: doc.appliesTo,
      sections: [...doc.sections]
    };
  });
}

function splitMarkdownSections(markdown: string): { header: string; blocks: Array<{ heading: string; body: string }> } {
  const lines = markdown.split(/\r?\n/);
  const headerLines: string[] = [];
  const blocks: Array<{ heading: string; lines: string[] }> = [];

  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      blocks.push({ heading: match[1], lines: [line] });
    } else if (blocks.length === 0) {
      headerLines.push(line);
    } else {
      blocks[blocks.length - 1]!.lines.push(line);
    }
  }

  return {
    header: headerLines.join("\n").trim(),
    blocks: blocks.map((block) => ({
      heading: block.heading,
      body: block.lines.join("\n").trim()
    }))
  };
}

/**
 * Returns one of the two bundled Easy LaTeX user guides (`macos` or `windows-linux`).
 * Defaults to the user's active operating system when `platform` is omitted or `"auto"`.
 */
export function getEasyLatexGuide(options: {
  platform?: "auto" | EasyLatexGuidePlatform | undefined;
  section?: string | undefined;
  hostPlatform?: NodeJS.Platform | undefined;
} = {}): EasyLatexGuideQueryResult {
  const host = describeHostPlatform(options.hostPlatform);
  const requested = options.platform;
  const resolvedPlatform: EasyLatexGuidePlatform =
    requested === "macos" || requested === "windows-linux"
      ? requested
      : host.guidePlatform;
  const doc = GUIDE_DOCUMENTS[resolvedPlatform];
  const rawQuery = options.section?.trim();

  if (!rawQuery) {
    return {
      currentHostOs: host.hostOs,
      defaultGuidePlatform: host.guidePlatform,
      guidePlatform: doc.id,
      title: doc.title,
      availableGuides: [...AVAILABLE_GUIDE_PLATFORMS],
      availableSections: [...doc.sections],
      content: doc.content
    };
  }

  const terms = rawQuery
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  const { header, blocks } = splitMarkdownSections(doc.content);

  const headingMatches = blocks.filter((block) => {
    const headingLower = block.heading.toLowerCase();
    return terms.every((term) => headingLower.includes(term));
  });

  const bodyMatches =
    headingMatches.length > 0
      ? headingMatches
      : blocks.filter((block) => {
          const bodyLower = block.body.toLowerCase();
          return terms.every((term) => bodyLower.includes(term));
        });

  if (bodyMatches.length > 0) {
    const excerpt = [header, ...bodyMatches.map((block) => block.body)].filter(Boolean).join("\n\n");
    return {
      currentHostOs: host.hostOs,
      defaultGuidePlatform: host.guidePlatform,
      guidePlatform: doc.id,
      title: doc.title,
      availableGuides: [...AVAILABLE_GUIDE_PLATFORMS],
      availableSections: [...doc.sections],
      matchedSections: bodyMatches.map((block) => block.heading),
      content: excerpt
    };
  }

  // Fallback to full guide so the agent always gets complete context in one call.
  return {
    currentHostOs: host.hostOs,
    defaultGuidePlatform: host.guidePlatform,
    guidePlatform: doc.id,
    title: doc.title,
    availableGuides: [...AVAILABLE_GUIDE_PLATFORMS],
    availableSections: [...doc.sections],
    content: doc.content
  };
}
