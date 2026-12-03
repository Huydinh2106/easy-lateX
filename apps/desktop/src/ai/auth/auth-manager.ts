import type { AgentAuthStatus, AgentId } from "../../shared/contracts/ai";
import { assertSafeExternalUrl } from "../../main/security/ipcGuard";
import type { SecretVault } from "../../main/services/credentials/CredentialService";
import type { AgentProvider, AuthResult } from "../core/agent-provider";
import type { AgentRegistry } from "../registry/agent-registry";

const API_KEY_NAMESPACE = "ai-agent-api-key";

export interface AuthManagerOptions {
  registry: AgentRegistry;
  credentials: SecretVault;
  openExternalUrl: (url: string) => Promise<void>;
}

/**
 * Manages authentication independently of AgentManager and ACP transport.
 *
 * Security & Compliance guarantees:
 * - Never sends API keys or tokens to the renderer or logs.
 * - Uses OS Keychain encryption via `CredentialService` (Electron `safeStorage`).
 * - Uses only official agent auth flows (ACP `authenticate` / URL elicitation / official API keys).
 * - Never scrapes or forwards private OAuth tokens from third-party CLI credential stores.
 */
export class AuthManager {
  private readonly authStatusCache = new Map<AgentId, AgentAuthStatus>();

  constructor(private readonly options: AuthManagerOptions) {}

  isSecureStoragePersistent(): boolean {
    return this.options.credentials.isPersistent();
  }

  async getApiKeyForRuntime(agentId: AgentId): Promise<string | null> {
    return this.options.credentials.getSecret(API_KEY_NAMESPACE, agentId);
  }

  async hasApiKey(agentId: AgentId): Promise<boolean> {
    return this.options.registry.get(agentId).auth.supportedMethods.includes("api-key") &&
      await this.options.credentials.hasSecret(API_KEY_NAMESPACE, agentId);
  }

  async removeRetiredBuiltinApiKey(): Promise<void> {
    const { credentials } = this.options;
    if (await credentials.hasSecret(API_KEY_NAMESPACE, "builtin")) {
      await credentials.deleteSecret(API_KEY_NAMESPACE, "builtin");
    }
  }

  async setApiKey(
    agentId: AgentId,
    apiKey: string | null,
    provider?: AgentProvider
  ): Promise<AgentAuthStatus> {
    const def = this.options.registry.get(agentId);
    if (!def.auth.supportedMethods.includes("api-key") || !def.auth.apiKeyEnvVar) {
      throw new Error(`${def.name} does not accept API key authentication in Easy LaTeX.`);
    }

    if (apiKey === null || apiKey.trim() === "") {
      await this.options.credentials.deleteSecret(API_KEY_NAMESPACE, agentId);
    } else {
      await this.options.credentials.setSecret(API_KEY_NAMESPACE, agentId, apiKey.trim());
    }

    // Restart live provider process so updated API key env takes effect cleanly without leaking secrets.
    if (provider?.isAlive()) {
      await provider.dispose();
    }

    this.authStatusCache.delete(agentId);
    return this.getAuthStatus(agentId, provider);
  }

  async getAuthStatus(agentId: AgentId, provider?: AgentProvider): Promise<AgentAuthStatus> {
    const def = this.options.registry.get(agentId);
    const hasKey = await this.hasApiKey(agentId);
    const persistent = this.isSecureStoragePersistent();

    if (provider) {
      const status = await provider.getAuthStatus();
      const merged: AgentAuthStatus = {
        ...status,
        hasApiKey: hasKey,
        secureStorageAvailable: persistent
      };
      this.authStatusCache.set(agentId, merged);
      return merged;
    }

    const cached = this.authStatusCache.get(agentId);
    if (cached) {
      return {
        ...cached,
        hasApiKey: hasKey,
        secureStorageAvailable: persistent
      };
    }

    return {
      agentId,
      state: hasKey ? "authenticated" : "unknown",
      ...(hasKey ? { method: "api-key" as const } : {}),
      hasApiKey: hasKey,
      secureStorageAvailable: persistent,
      availableMethods: def.auth.supportedMethods.map((kind) => ({
        id:
          kind === "api-key"
            ? (def.auth.preferredApiKeyMethodId ?? "api-key")
            : (def.auth.preferredBrowserMethodId ?? kind),
        name:
          kind === "api-key"
            ? "API Key"
            : kind === "browser" || kind === "terminal"
              ? "Sign in with Browser"
              : "Native Sign-in",
        kind
      })),
      ...(def.auth.policyNote ? { message: def.auth.policyNote } : {})
    };
  }

  async login(
    agentId: AgentId,
    provider: AgentProvider,
    options: { methodId?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<AuthResult> {
    const def = this.options.registry.get(agentId);
    if (
      !def.auth.supportedMethods.includes("browser") &&
      !def.auth.supportedMethods.includes("terminal") &&
      !def.auth.supportedMethods.includes("native")
    ) {
      throw new Error(
        def.auth.policyNote ??
          `${def.name} uses API key authentication. Add your official API key in AI Settings.`
      );
    }

    let result = await provider.authenticate({
      ...(options.methodId ? { methodId: options.methodId } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      onAuthUrl: async (url) => {
        const safe = assertSafeExternalUrl(url);
        await this.options.openExternalUrl(safe.toString());
      }
    });

    // If the user just signed in with their browser account while a previous API key was
    // stored in Keychain, clear the old API key and restart so the new browser session wins.
    if (result.authenticated && (await this.hasApiKey(agentId))) {
      await this.options.credentials.deleteSecret(API_KEY_NAMESPACE, agentId);
      await provider.dispose();
      await provider.initialize();
      const refreshed = await provider.getAuthStatus();
      const nextStatus: AgentAuthStatus = {
        ...refreshed,
        state: refreshed.state === "unknown" ? "authenticated" : refreshed.state,
        method: refreshed.method ?? "browser",
        hasApiKey: false,
        secureStorageAvailable: this.isSecureStoragePersistent()
      };
      result = {
        authenticated: nextStatus.state === "authenticated",
        status: nextStatus,
        ...(nextStatus.state === "authenticated" ? {} : { message: nextStatus.message })
      };
    } else {
      const hasKey = await this.hasApiKey(agentId);
      result = {
        ...result,
        status: {
          ...result.status,
          hasApiKey: hasKey,
          secureStorageAvailable: this.isSecureStoragePersistent()
        }
      };
    }

    this.authStatusCache.set(agentId, result.status);
    return result;
  }

  async logout(agentId: AgentId, provider?: AgentProvider): Promise<AgentAuthStatus> {
    const def = this.options.registry.get(agentId);
    const hadApiKey = await this.hasApiKey(agentId);
    await this.options.credentials.deleteSecret(API_KEY_NAMESPACE, agentId);
    if (hadApiKey && def.auth.preserveExternalKeyringOnApiKeyLogout) {
      await provider?.dispose();
    } else if (provider?.logout) {
      await provider.logout();
    } else if (provider) {
      await provider.dispose();
    }
    const status: AgentAuthStatus = {
      agentId,
      state: "unauthenticated",
      hasApiKey: false,
      secureStorageAvailable: this.isSecureStoragePersistent(),
      availableMethods: def.auth.supportedMethods.map((kind) => ({
        id:
          kind === "api-key"
            ? (def.auth.preferredApiKeyMethodId ?? "api-key")
            : (def.auth.preferredBrowserMethodId ?? kind),
        name: kind === "api-key" ? "API Key" : "Sign in",
        kind
      }))
    };
    this.authStatusCache.set(agentId, status);
    return status;
  }
}
