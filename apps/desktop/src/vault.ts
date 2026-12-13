import fs from "node:fs";
import path from "node:path";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class SecretVault {
  readonly vaultFilePath: string;
  private readonly adapter: SafeStorageAdapter | null;
  private readonly memoryFallback = new Map<string, string>();

  constructor(vaultFilePath: string, adapter?: SafeStorageAdapter | null) {
    this.vaultFilePath = path.resolve(vaultFilePath);
    this.adapter = adapter ?? null;
  }

  isOsEncryptionActive(): boolean {
    return Boolean(this.adapter && this.adapter.isEncryptionAvailable());
  }

  private readCipherMap(): Record<string, string> {
    if (!fs.existsSync(this.vaultFilePath)) {
      return {};
    }
    try {
      const raw = fs.readFileSync(this.vaultFilePath, "utf-8");
      return JSON.parse(raw) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private writeCipherMap(map: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.vaultFilePath), { recursive: true });
    fs.writeFileSync(this.vaultFilePath, JSON.stringify(map, null, 2), "utf-8");
  }

  setSecret(key: string, value: string): void {
    if (!this.isOsEncryptionActive()) {
      // Never write plaintext API keys to disk when OS encryption is unavailable.
      this.memoryFallback.set(key, value);
      return;
    }

    const encrypted = this.adapter!.encryptString(value);
    const map = this.readCipherMap();
    map[key] = encrypted.toString("base64");
    this.writeCipherMap(map);
  }

  getSecret(key: string): string | undefined {
    if (!this.isOsEncryptionActive()) {
      return this.memoryFallback.get(key);
    }

    const map = this.readCipherMap();
    const b64 = map[key];
    if (!b64) {
      return undefined;
    }
    return this.adapter!.decryptString(Buffer.from(b64, "base64"));
  }

  deleteSecret(key: string): boolean {
    if (!this.isOsEncryptionActive()) {
      return this.memoryFallback.delete(key);
    }

    const map = this.readCipherMap();
    if (!(key in map)) {
      return false;
    }
    delete map[key];
    this.writeCipherMap(map);
    return true;
  }

  listSecretKeys(): string[] {
    if (!this.isOsEncryptionActive()) {
      return Array.from(this.memoryFallback.keys()).sort();
    }
    return Object.keys(this.readCipherMap()).sort();
  }
}
