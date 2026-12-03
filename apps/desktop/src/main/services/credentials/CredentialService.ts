import { SecureSessionStorage, type Encryption } from "../account/SecureSessionStorage";

const CREDENTIAL_PATTERNS: RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{16,}\b/g,
  /\bsk-ant-[a-zA-Z0-9_-]{16,}\b/g,
  /\bsk-proj-[a-zA-Z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /((?:OPENAI|CODEX|ANTHROPIC|GEMINI|GOOGLE)_API_KEY\s*=\s*)[^\s"']+/gi
];

export function redactSensitiveText(input: string, knownSecrets: Iterable<string> = []): string {
  let output = input;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) {
      output = output.split(secret).join("[REDACTED]");
    }
  }
  for (const pattern of CREDENTIAL_PATTERNS) {
    output = output.replace(pattern, (match, prefix?: string) => (prefix ? `${prefix}[REDACTED]` : "[REDACTED]"));
  }
  return output;
}

export interface SecretVault {
  isPersistent(): boolean;
  getSecret(namespace: string, key: string): Promise<string | null>;
  setSecret(namespace: string, key: string, value: string): Promise<void>;
  deleteSecret(namespace: string, key: string): Promise<void>;
  hasSecret(namespace: string, key: string): Promise<boolean>;
}

export class CredentialService implements SecretVault {
  private readonly store: SecureSessionStorage;

  constructor(filePath: string, encryption: Encryption) {
    this.store = new SecureSessionStorage(filePath, encryption);
  }

  isPersistent(): boolean {
    return this.store.persistent();
  }

  private compositeKey(namespace: string, key: string): string {
    return `${namespace}:${key}`;
  }

  async getSecret(namespace: string, key: string): Promise<string | null> {
    const value = await this.store.getItem(this.compositeKey(namespace, key));
    const trimmed = value?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  }

  async setSecret(namespace: string, key: string, value: string): Promise<void> {
    const trimmed = value.trim();
    if (!trimmed) {
      await this.deleteSecret(namespace, key);
      return;
    }
    await this.store.setItem(this.compositeKey(namespace, key), trimmed);
  }

  async deleteSecret(namespace: string, key: string): Promise<void> {
    await this.store.removeItem(this.compositeKey(namespace, key));
  }

  async hasSecret(namespace: string, key: string): Promise<boolean> {
    const value = await this.getSecret(namespace, key);
    return value !== null;
  }
}
