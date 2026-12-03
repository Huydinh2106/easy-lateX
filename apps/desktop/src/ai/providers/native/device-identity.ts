import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const TOKEN_PATTERN = /^[a-f0-9]{32,64}$/;

export interface DeviceIdProvider {
  getId(): Promise<string>;
}

/**
 * Generates and persists a random opaque device token (`0o600`) used for fair-use
 * Guest Mode rate limiting against the Easy LaTeX Free AI Gateway.
 */
export class DeviceIdentity implements DeviceIdProvider {
  private cached: string | null = null;
  private loading: Promise<string> | null = null;

  constructor(private readonly filePath: string) {}

  async getId(): Promise<string> {
    if (this.cached) return this.cached;
    if (!this.loading) {
      this.loading = this.loadOrCreate().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  private async loadOrCreate(): Promise<string> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as { deviceId?: unknown };
      if (typeof parsed.deviceId === "string" && TOKEN_PATTERN.test(parsed.deviceId)) {
        this.cached = parsed.deviceId;
        return parsed.deviceId;
      }
    } catch {
      // Create a fresh opaque device token if missing or unreadable.
    }

    const generated = randomBytes(24).toString("hex");
    this.cached = generated;
    try {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      await writeFile(temporary, `${JSON.stringify({ deviceId: generated })}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, this.filePath);
    } catch {
      // Keep the generated token in memory for this session if disk persistence fails.
    }
    return generated;
  }
}
