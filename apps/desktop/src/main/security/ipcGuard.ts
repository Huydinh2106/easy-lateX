import type { IpcMainInvokeEvent, WebContents } from "electron";

export function assertTrustedSender(event: IpcMainInvokeEvent, trusted: WebContents | null): void {
  if (!trusted || event.sender.id !== trusted.id || event.senderFrame !== trusted.mainFrame) {
    throw new Error("IPC request came from an untrusted frame");
  }
}

export function assertNonEmptyString(value: unknown, label: string, maximum = 4096): string {
  if (typeof value !== "string" || !value || value.length > maximum || value.includes("\0")) {
    throw new Error(`${label} must be a valid string`);
  }
  return value;
}

export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid external URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// URLs may be opened externally");
  }
  if (parsed.username || parsed.password) {
    throw new Error("External URL must not contain embedded credentials");
  }
  return parsed;
}
