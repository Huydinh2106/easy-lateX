export type FileEntryKind = "file" | "directory";

export interface FileEntry {
  path: string;
  name: string;
  parentPath: string;
  kind: FileEntryKind;
  size?: number;
  modifiedAt?: number;
}

export interface FileContent {
  path: string;
  content: string;
  modifiedAt: number;
  size: number;
}

export interface ImageFileContent {
  path: string;
  mimeType: string;
  dataUrl: string;
  modifiedAt: number;
  size: number;
}

export interface WriteFileInput {
  path: string;
  content: string;
  expectedModifiedAt?: number;
}

export interface WriteFileResult {
  path: string;
  modifiedAt: number;
  size: number;
}

export interface FileMutationResult {
  paths: string[];
}

export interface MoveFileInput {
  sourcePath: string;
  targetPath: string;
}

export type FileChangeKind =
  | "created"
  | "changed"
  | "deleted"
  | "dir-created"
  | "dir-deleted"
  | "renamed"
  | "rescan";

export interface FileChangeItem {
  path?: string | undefined;
  kind: FileChangeKind;
}

export interface FileChangeEvent {
  path?: string | undefined;
  kind: FileChangeKind;
  changes?: FileChangeItem[] | undefined;
  source?: "external" | "agent" | "editor" | undefined;
}
