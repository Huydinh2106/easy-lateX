import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { isProtectedRelativePath } from "../../shared/constants/files";

export function isPathInsideRoot(canonicalRoot: string, candidateCanonical: string): boolean {
  const root = process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const target = process.platform === "win32" ? candidateCanonical.toLowerCase() : candidateCanonical;
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export async function canonicalizeWorkspaceRoot(workspacePath: string): Promise<string> {
  return realpath(workspacePath);
}

export async function assertSafeWorkspaceTarget(
  workspaceRoot: string,
  targetPath: string,
  options: { allowMissing?: boolean; allowProtected?: boolean } = {}
): Promise<{ canonicalRoot: string; absolutePath: string; relativePath: string }> {
  const canonicalRoot = await realpath(workspaceRoot);
  const resolved = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(canonicalRoot, targetPath);

  if (!isPathInsideRoot(canonicalRoot, resolved)) {
    throw new Error("Path escapes the active workspace");
  }

  let canonicalTarget = resolved;
  try {
    const info = await lstat(resolved);
    if (info.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed inside the workspace boundary");
    }
    canonicalTarget = await realpath(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && options.allowMissing) {
      // Verify nearest existing ancestor does not escape via symlink.
      let ancestor = path.dirname(resolved);
      while (ancestor && ancestor !== path.dirname(ancestor)) {
        try {
          const ancestorInfo = await lstat(ancestor);
          if (ancestorInfo.isSymbolicLink()) {
            throw new Error("Symbolic link ancestor is not allowed inside the workspace boundary");
          }
          const canonicalAncestor = await realpath(ancestor);
          if (!isPathInsideRoot(canonicalRoot, canonicalAncestor)) {
            throw new Error("Path escapes the active workspace via symlink");
          }
          break;
        } catch (ancestorError) {
          if ((ancestorError as NodeJS.ErrnoException).code === "ENOENT") {
            ancestor = path.dirname(ancestor);
            continue;
          }
          throw ancestorError;
        }
      }
    } else {
      throw error;
    }
  }

  if (!isPathInsideRoot(canonicalRoot, canonicalTarget)) {
    throw new Error("Path escapes the active workspace");
  }

  const relativePath = path.relative(canonicalRoot, canonicalTarget).split(path.sep).join("/");
  if (!options.allowProtected && relativePath && isProtectedRelativePath(relativePath)) {
    throw new Error(`Access to protected path "${relativePath}" is not permitted`);
  }

  return { canonicalRoot, absolutePath: canonicalTarget, relativePath };
}
