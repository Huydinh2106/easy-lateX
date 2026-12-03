import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { EditorStateService } from "../../../main/services/project/EditorStateService";
import type { FileManager } from "../../../main/services/filesystem/FileManager";

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

export function registerEditorMcpTools(
  server: McpServer,
  deps: {
    editorState: EditorStateService;
    files: FileManager;
  }
): void {
  server.registerTool(
    "get_active_document",
    {
      title: "Get Active Document",
      description: "Returns metadata (path, cursor position, dirty flag) and unsaved buffer status of the currently active document in Easy LaTeX.",
      inputSchema: {
        includeContent: z.boolean().optional().describe("Include active buffer text (useful when there are unsaved changes).")
      }
    },
    ({ includeContent }) => {
      const snap = deps.editorState.getSnapshot();
      const active = snap.activeDocument;
      if (!active) {
        return jsonResult({ active: null });
      }
      return jsonResult({
        path: active.path,
        dirty: active.dirty,
        cursorLine: active.cursorLine ?? 1,
        cursorColumn: active.cursorColumn ?? 1,
        ...(includeContent ? { content: active.content } : {})
      });
    }
  );

  server.registerTool(
    "get_selected_text",
    {
      title: "Get Selected Text",
      description: "Returns the user's current text selection in the Easy LaTeX editor (Code or Visual mode)."
    },
    () => {
      const snap = deps.editorState.getSnapshot();
      return jsonResult({ selection: snap.selection ?? null });
    }
  );

  server.registerTool(
    "get_cursor_position",
    {
      title: "Get Cursor Position",
      description: "Returns the active file path and 1-based cursor line/column in the Easy LaTeX editor."
    },
    () => {
      const active = deps.editorState.getSnapshot().activeDocument;
      if (!active) return jsonResult({ active: false });
      return jsonResult({
        active: true,
        path: active.path,
        line: active.cursorLine ?? 1,
        column: active.cursorColumn ?? 1
      });
    }
  );

  server.registerTool(
    "get_open_documents",
    {
      title: "Get Open Documents",
      description: "Lists documents currently open in Easy LaTeX with their unsaved/dirty state."
    },
    () => {
      const snap = deps.editorState.getSnapshot();
      return jsonResult({
        activePath: snap.activeDocument?.path ?? null,
        openDocuments: snap.openDocuments.map((doc) => ({
          path: doc.path,
          dirty: doc.dirty,
          cursorLine: doc.cursorLine ?? 1
        }))
      });
    }
  );

  server.registerTool(
    "get_editor_buffer",
    {
      title: "Get Editor Buffer",
      description: "Reads the live in-memory editor buffer for a project-relative document path (including unsaved edits not yet on disk).",
      inputSchema: {
        path: z.string().min(1).max(1024).describe("Project-relative path of the document.")
      }
    },
    async ({ path: rawPath }) => {
      const normalized = deps.files.normalizeRelativePath(rawPath);
      const snap = deps.editorState.getSnapshot();
      const openDoc =
        (snap.activeDocument?.path === normalized ? snap.activeDocument : undefined) ??
        snap.openDocuments.find((doc) => doc.path === normalized);

      if (openDoc) {
        return jsonResult({
          path: openDoc.path,
          source: "editor-buffer",
          dirty: openDoc.dirty,
          content: openDoc.content
        });
      }

      const disk = await deps.files.read(normalized);
      return jsonResult({
        path: disk.path,
        source: "disk",
        dirty: false,
        content: disk.content
      });
    }
  );
}
