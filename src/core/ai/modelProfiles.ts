import { normalizeEndpointUrl } from '@core/net/endpointPolicy.js';
import type { SecretVaultPort, StoragePort } from '@core/ports/index.js';

export type AiProviderKind = 'openai' | 'gemini';

export interface ModelProfile {
  id: string;
  label: string;
  provider: AiProviderKind;
  baseUrl: string;
  model: string;
  approvedCleartextBaseUrl: string | null;
  enabled: boolean;
  priority: number;
  updatedAt: number;
}

const COLLECTION = 'model_profiles';

export function vaultKeyForProfile(profileId: string): string {
  return `unbound_profile_key:${profileId}`;
}

export class ModelProfileStore {
  constructor(
    private readonly storage: StoragePort,
    private readonly vault: SecretVaultPort,
  ) {}

  async listProfiles(): Promise<ModelProfile[]> {
    const records = await this.storage.list(COLLECTION);
    return records
      .map((r) => r.payload as unknown as ModelProfile)
      .sort((a, b) => a.priority - b.priority || b.updatedAt - a.updatedAt);
  }

  async saveProfile(
    input: Omit<ModelProfile, 'updatedAt'> & { apiKey?: string; keepExistingKey?: boolean },
  ): Promise<ModelProfile> {
    const norm = normalizeEndpointUrl(input.baseUrl);
    if (!norm.ok) {
      throw new Error(norm.message);
    }

    const existingRec = await this.storage.get(COLLECTION, input.id);
    const existing = existingRec ? (existingRec.payload as unknown as ModelProfile) : null;
    const baseUrlChanged = existing !== null && existing.baseUrl !== norm.endpoint.baseUrl;

    const approvedCleartextBaseUrl =
      norm.endpoint.requiresCleartextApproval &&
      input.approvedCleartextBaseUrl === norm.endpoint.baseUrl
        ? norm.endpoint.baseUrl
        : null;

    const profile: ModelProfile = {
      id: input.id,
      label: input.label.trim() || `${input.provider.toUpperCase()} · ${input.model || '未命名路线'}`,
      provider: input.provider,
      baseUrl: norm.endpoint.baseUrl,
      model: input.model.trim(),
      approvedCleartextBaseUrl,
      enabled: input.enabled,
      priority: input.priority,
      updatedAt: Date.now(),
    };

    await this.storage.put(COLLECTION, profile.id, profile as unknown as Record<string, unknown>);

    // Security policy: changing endpoint never silently carries over the previous endpoint's key
    const vaultKey = vaultKeyForProfile(profile.id);
    if (typeof input.apiKey === 'string') {
      const trimmedKey = input.apiKey.trim();
      if (trimmedKey) {
        await this.vault.setSecret(vaultKey, trimmedKey);
      } else if (!input.keepExistingKey || baseUrlChanged) {
        await this.vault.deleteSecret(vaultKey);
      }
    } else if (baseUrlChanged) {
      await this.vault.deleteSecret(vaultKey);
    }

    return profile;
  }

  async getProfileApiKey(profileId: string): Promise<string | null> {
    return this.vault.getSecret(vaultKeyForProfile(profileId));
  }

  async deleteProfile(profileId: string): Promise<void> {
    await this.storage.remove(COLLECTION, profileId);
    await this.vault.deleteSecret(vaultKeyForProfile(profileId));
  }
}
