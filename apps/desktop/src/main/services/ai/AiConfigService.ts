import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  AiApprovalPolicy,
  AiProviderSource,
  AiSettings,
  AiSettingsUpdateInput
} from "@easy-latex/shared-types";

export interface SecretKeyStore {
  persistent(): boolean;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

interface StoredAiConfig {
  approvalPolicy: AiApprovalPolicy;
  autoCompile: boolean;
  maxCompileRetries: number;
  providerSource: AiProviderSource;
  ollamaBaseUrl: string;
  ollamaModel: string;
  byokBaseUrl: string;
  byokModel: string;
}

const BYOK_SECRET_KEY = "byokApiKey";
const VALID_POLICIES = new Set<AiApprovalPolicy>(["auto-safe", "ask-every-edit"]);
const VALID_SOURCES = new Set<AiProviderSource>(["gateway", "ollama", "byok-gemini", "byok-openai"]);

const DEFAULT_CONFIG: StoredAiConfig = {
  approvalPolicy: "auto-safe",
  autoCompile: true,
  maxCompileRetries: 3,
  providerSource: "gateway",
  ollamaBaseUrl: "http://127.0.0.1:11434/v1",
  ollamaModel: "qwen2.5-coder:7b",
  byokBaseUrl: "https://api.openai.com/v1",
  byokModel: "gemini-2.5-flash"
};

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}

export function normalizeEndpointUrl(raw: string, options: { allowHttpNonLocal: boolean; label: string }): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`${options.label} cannot be empty`);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${options.label} must be a valid URL`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${options.label} must not embed credentials`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`${options.label} must use http:// or https://`);
  }
  if (parsed.protocol === "http:" && !options.allowHttpNonLocal && !isLoopbackHost(parsed.hostname)) {
    throw new Error(`${options.label} must use https:// (http:// is allowed only for localhost/127.0.0.1)`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function clampRetries(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONFIG.maxCompileRetries;
  return Math.max(1, Math.min(5, Math.round(value)));
}

function sanitizeStoredConfig(raw: unknown): StoredAiConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_CONFIG };
  const input = raw as Record<string, unknown>;
  const approvalPolicy = typeof input.approvalPolicy === "string" && VALID_POLICIES.has(input.approvalPolicy as AiApprovalPolicy)
    ? (input.approvalPolicy as AiApprovalPolicy)
    : DEFAULT_CONFIG.approvalPolicy;
  const providerSource = typeof input.providerSource === "string" && VALID_SOURCES.has(input.providerSource as AiProviderSource)
    ? (input.providerSource as AiProviderSource)
    : DEFAULT_CONFIG.providerSource;
  const autoCompile = typeof input.autoCompile === "boolean" ? input.autoCompile : DEFAULT_CONFIG.autoCompile;
  const maxCompileRetries = typeof input.maxCompileRetries === "number"
    ? clampRetries(input.maxCompileRetries)
    : DEFAULT_CONFIG.maxCompileRetries;

  let ollamaBaseUrl = DEFAULT_CONFIG.ollamaBaseUrl;
  if (typeof input.ollamaBaseUrl === "string") {
    try {
      ollamaBaseUrl = normalizeEndpointUrl(input.ollamaBaseUrl, { allowHttpNonLocal: true, label: "Ollama URL" });
    } catch {
      ollamaBaseUrl = DEFAULT_CONFIG.ollamaBaseUrl;
    }
  }
  let byokBaseUrl = DEFAULT_CONFIG.byokBaseUrl;
  if (typeof input.byokBaseUrl === "string") {
    try {
      byokBaseUrl = normalizeEndpointUrl(input.byokBaseUrl, { allowHttpNonLocal: false, label: "API base URL" });
    } catch {
      byokBaseUrl = DEFAULT_CONFIG.byokBaseUrl;
    }
  }

  const ollamaModel = typeof input.ollamaModel === "string" && input.ollamaModel.trim()
    ? input.ollamaModel.trim().slice(0, 128)
    : DEFAULT_CONFIG.ollamaModel;
  const byokModel = typeof input.byokModel === "string" && input.byokModel.trim()
    ? input.byokModel.trim().slice(0, 128)
    : DEFAULT_CONFIG.byokModel;

  return {
    approvalPolicy,
    autoCompile,
    maxCompileRetries,
    providerSource,
    ollamaBaseUrl,
    ollamaModel,
    byokBaseUrl,
    byokModel
  };
}

export class AiConfigService {
  private config: StoredAiConfig = { ...DEFAULT_CONFIG };
  private loaded = false;
  private operations: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly configPath: string,
    private readonly secrets?: SecretKeyStore
  ) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operations.catch(() => undefined).then(operation);
    this.operations = result;
    return result;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await readFile(this.configPath, "utf8");
      this.config = sanitizeStoredConfig(JSON.parse(raw));
    } catch {
      this.config = { ...DEFAULT_CONFIG };
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.configPath), { recursive: true });
    const temp = `${this.configPath}.tmp`;
    await writeFile(temp, `${JSON.stringify(this.config, null, 2)}\n`, "utf8");
    await rename(temp, this.configPath);
  }

  async getSettings(): Promise<AiSettings> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const apiKey = await this.secrets?.getItem(BYOK_SECRET_KEY).catch(() => null);
      return {
        ...this.config,
        hasByokApiKey: Boolean(apiKey && apiKey.trim().length > 0),
        secureStorageAvailable: Boolean(this.secrets?.persistent())
      };
    });
  }

  async getByokApiKey(): Promise<string | null> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const apiKey = await this.secrets?.getItem(BYOK_SECRET_KEY).catch(() => null);
      const trimmed = apiKey?.trim() ?? "";
      return trimmed.length > 0 ? trimmed : null;
    });
  }

  async updateSettings(input: AiSettingsUpdateInput): Promise<AiSettings> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const next: StoredAiConfig = { ...this.config };

      if (input.approvalPolicy !== undefined) {
        if (!VALID_POLICIES.has(input.approvalPolicy)) {
          throw new Error("Invalid AI approval policy");
        }
        next.approvalPolicy = input.approvalPolicy;
      }
      if (input.autoCompile !== undefined) {
        next.autoCompile = Boolean(input.autoCompile);
      }
      if (input.maxCompileRetries !== undefined) {
        next.maxCompileRetries = clampRetries(input.maxCompileRetries);
      }
      if (input.providerSource !== undefined) {
        if (!VALID_SOURCES.has(input.providerSource)) {
          throw new Error("Invalid AI provider source");
        }
        next.providerSource = input.providerSource;
      }
      if (input.ollamaBaseUrl !== undefined) {
        next.ollamaBaseUrl = normalizeEndpointUrl(input.ollamaBaseUrl, {
          allowHttpNonLocal: true,
          label: "Ollama URL"
        });
      }
      if (input.ollamaModel !== undefined) {
        const model = input.ollamaModel.trim();
        if (!model) throw new Error("Ollama model cannot be empty");
        next.ollamaModel = model.slice(0, 128);
      }
      if (input.byokBaseUrl !== undefined) {
        next.byokBaseUrl = normalizeEndpointUrl(input.byokBaseUrl, {
          allowHttpNonLocal: false,
          label: "API base URL"
        });
      }
      if (input.byokModel !== undefined) {
        const model = input.byokModel.trim();
        if (!model) throw new Error("Model name cannot be empty");
        next.byokModel = model.slice(0, 128);
      }

      if (input.byokApiKey !== undefined) {
        if (input.byokApiKey === null || input.byokApiKey.trim() === "") {
          await this.secrets?.removeItem(BYOK_SECRET_KEY);
        } else {
          if (!this.secrets) {
            throw new Error("Secure storage is not configured for API keys");
          }
          await this.secrets.setItem(BYOK_SECRET_KEY, input.byokApiKey.trim());
        }
      }

      this.config = next;
      await this.persist();

      const apiKey = await this.secrets?.getItem(BYOK_SECRET_KEY).catch(() => null);
      return {
        ...this.config,
        hasByokApiKey: Boolean(apiKey && apiKey.trim().length > 0),
        secureStorageAvailable: Boolean(this.secrets?.persistent())
      };
    });
  }
}
