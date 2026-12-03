import type {
  AgentAuthMethodKind,
  AgentId,
  AgentPermissionMode,
  AgentProtocolKind
} from "../../shared/contracts/ai";

export interface StandaloneReleaseAsset {
  /** Official HTTPS download URL for this exact platform/arch archive. */
  url: string;
  /** Expected lowercase hex SHA-256 checksum of the downloaded archive. */
  sha256: string;
  archiveType: "zip" | "tar.gz";
  /** Primary executable filename inside the extracted archive (e.g. `claude-agent-acp` or `claude-agent-acp.exe`). */
  executableName: string;
  /** Optional companion executable required next to the primary binary (e.g. `claude` or `claude.exe`). */
  companionExecutableName?: string | undefined;
}

export type StandalonePlatformKey =
  | "darwin-arm64"
  | "darwin-x64"
  | "win32-x64"
  | "win32-arm64"
  | "linux-x64"
  | "linux-x64-musl"
  | "linux-arm64"
  | "linux-arm64-musl";

export type StandaloneReleaseMap = Partial<Record<StandalonePlatformKey, StandaloneReleaseAsset>>;

export interface ManifestStandaloneReleaseSpec {
  /** Base HTTPS URL serving `<platformId>.json` manifests with `{ version, url, sha512 }`. */
  manifestBaseUrl: string;
  /** Allowlisted HTTPS hostnames for the payload download URL returned by the manifest. */
  allowedDownloadHosts: string[];
  /** Target executable filename placed in `bin/` (e.g. `agy` or `agy.exe`). */
  executableName: {
    posix: string;
    win32: string;
  };
  /** Candidate binary filenames inside an extracted archive (in lookup priority order). */
  archiveBinaryNames?: string[] | undefined;
  /** Platform key -> manifest filename (without `.json`) mapping. */
  platformManifestNames: Partial<Record<StandalonePlatformKey, string>>;
}

export interface AgentRuntimePackageSpec {
  /** Exact npm package name if distributed via npm (e.g. @agentclientprotocol/codex-acp). */
  npmPackage?: string | undefined;
  /** Exact tested version pinned by Easy LaTeX. */
  pinnedVersion: string;
  /** Binary or CLI command name to detect on PATH or managed runtime. */
  commandNames: string[];
  /** Relative entrypoint inside npm package (e.g. dist/index.js). */
  packageBinRelativePath?: string | undefined;
  /** Official prebuilt standalone binary archives with pinned SHA-256 (zero Node.js / npm required). */
  standaloneReleases?: StandaloneReleaseMap | undefined;
  /** Official vendor manifest-backed standalone binary installer with SHA-512 verification (zero Node.js / npm required). */
  manifestStandaloneRelease?: ManifestStandaloneReleaseSpec | undefined;
  /** Default CLI args passed to start the ACP server over stdio. */
  acpArgs: string[];
  /** Optional CLI args used to probe version (`--version`). */
  versionArgs: string[];
  /** Whether Easy LaTeX is legally permitted to bundle this runtime in its installer. */
  redistributionAllowed: boolean;
  /** Whether RuntimeManager can install this pinned package on user consent (via standalone binary or npm). */
  installableViaNpm: boolean;
  /** License identifier or note for packaging compliance. */
  license: string;
  /** Platform-specific standard install locations to probe beyond PATH. */
  wellKnownPaths?: {
    darwin?: string[] | undefined;
    win32?: string[] | undefined;
    linux?: string[] | undefined;
  } | undefined;
}

export interface AgentAuthSpec {
  supportedMethods: AgentAuthMethodKind[];
  /** Environment variable injected into the agent process when API-key auth is configured. */
  apiKeyEnvVar?: string | undefined;
  /** Optional secondary env var alias (e.g. OPENAI_API_KEY alongside CODEX_API_KEY). */
  fallbackApiKeyEnvVar?: string | undefined;
  /** Optional home directory env var (e.g. CODEX_HOME, CLAUDE_CONFIG_DIR) to isolate agent auth/state inside Easy LaTeX userData. */
  isolatedHomeEnvVar?: string | undefined;
  /** Optional CLI arguments built from Easy LaTeX's isolated agent home dir (e.g. `--gemini-dir <dir>`). */
  buildIsolatedHomeArgs?: ((isolatedHomeDir: string) => string[]) | undefined;
  /** When true, clears ambient shell API key env vars unless an API key is stored in Easy LaTeX Keychain. */
  isolateApiKeyEnv?: boolean | undefined;
  /** When true, automatically calls ACP `authenticate(preferredApiKeyMethodId)` during startup whenever a saved API key is injected. */
  authenticateApiKeyOnStart?: boolean | undefined;
  /** When true, signing out while using an Easy LaTeX API key skips ACP `logout` so a shared host OS keyring session is not purged. */
  preserveExternalKeyringOnApiKeyLogout?: boolean | undefined;
  /** Preferred ACP auth method ID when using browser/OAuth login. */
  preferredBrowserMethodId?: string | undefined;
  /** Preferred ACP auth method ID when using API key login. */
  preferredApiKeyMethodId?: string | undefined;
  /** Optional official sign-in documentation or portal URL (never scraped). */
  docsUrl?: string | undefined;
  /** Policy note displayed in UI when explaining authentication constraints. */
  policyNote?: string | undefined;
}

export interface AgentModeMapping {
  /** ACP mode IDs to try in priority order when switching Easy LaTeX permission mode. */
  ask: string[];
  agent: string[];
  fullAccess: string[];
  /** Whether the agent enforces a real sandbox/read-only barrier for Ask mode. */
  enforcesAskReadOnly: boolean;
  /** Whether the agent natively supports an explicit Full Access mode. */
  supportsFullAccess: boolean;
}

export interface AgentDefinition {
  id: AgentId;
  name: string;
  vendor: "Easy LaTeX" | "OpenAI" | "Anthropic" | "Google";
  protocol: AgentProtocolKind;
  description: string;
  runtime: AgentRuntimePackageSpec;
  auth: AgentAuthSpec;
  modes: AgentModeMapping;
  /** Environment variables constructed for a specific Easy LaTeX permission mode before launch. */
  buildModeEnv?: ((mode: AgentPermissionMode) => Record<string, string>) | undefined;
}
