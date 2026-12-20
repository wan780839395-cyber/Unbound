import type { CanonHandoff } from '@core/books/bookStore.js';
import type { StoragePort } from '@core/ports/index.js';
import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';
import { DEFAULT_UNBOUND_PRESET, type TavernPreset } from '@core/tavern/preset.js';
import type { TavernRegexScript } from '@core/tavern/regexPipeline.js';
import type { TavernWorldBook } from '@core/tavern/worldBook.js';

export interface TheaterSession {
  id: string;
  title: string;
  userName: string;
  characterName: string;
  persona: string;
  presetId: string;
  characterCardId: string | null;
  enabledWorldBookIds: string[];
  canon: CanonHandoff | null;
  messages: ChatTurnMessage[];
  localVars: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

const SESSIONS_COL = 'theater_sessions';
const PRESETS_COL = 'tavern_presets';
const CARDS_COL = 'tavern_cards';
const WORLDBOOKS_COL = 'tavern_worldbooks';
const REGEX_COL = 'tavern_regex';
const GLOBAL_VARS_COL = 'tavern_globals';

export class TavernWorkspaceStore {
  constructor(private readonly storage: StoragePort) {}

  // --- Sessions ---
  async listSessions(): Promise<TheaterSession[]> {
    const rows = await this.storage.list(SESSIONS_COL);
    return rows.map((r) => r.payload as unknown as TheaterSession);
  }

  async getSession(id: string): Promise<TheaterSession | null> {
    const rec = await this.storage.get(SESSIONS_COL, id);
    return rec ? (rec.payload as unknown as TheaterSession) : null;
  }

  async saveSession(session: TheaterSession): Promise<TheaterSession> {
    const updated: TheaterSession = { ...session, updatedAt: Date.now() };
    await this.storage.put(
      SESSIONS_COL,
      updated.id,
      updated as unknown as Record<string, unknown>,
    );
    return updated;
  }

  async deleteSession(id: string): Promise<void> {
    await this.storage.remove(SESSIONS_COL, id);
  }

  // --- Presets ---
  async listPresets(): Promise<TavernPreset[]> {
    const rows = await this.storage.list(PRESETS_COL);
    const imported = rows.map((r) => r.payload as unknown as TavernPreset);
    return [DEFAULT_UNBOUND_PRESET, ...imported];
  }

  async savePreset(preset: TavernPreset): Promise<TavernPreset> {
    await this.storage.put(PRESETS_COL, preset.id, preset as unknown as Record<string, unknown>);
    return preset;
  }

  async deletePreset(id: string): Promise<void> {
    if (id === DEFAULT_UNBOUND_PRESET.id) return;
    await this.storage.remove(PRESETS_COL, id);
  }

  // --- Character Cards ---
  async listCharacterCards(): Promise<TavernCharacterCard[]> {
    const rows = await this.storage.list(CARDS_COL);
    return rows.map((r) => r.payload as unknown as TavernCharacterCard);
  }

  async saveCharacterCard(card: TavernCharacterCard): Promise<TavernCharacterCard> {
    await this.storage.put(CARDS_COL, card.id, card as unknown as Record<string, unknown>);
    return card;
  }

  async deleteCharacterCard(id: string): Promise<void> {
    await this.storage.remove(CARDS_COL, id);
  }

  // --- World Books ---
  async listWorldBooks(): Promise<TavernWorldBook[]> {
    const rows = await this.storage.list(WORLDBOOKS_COL);
    return rows.map((r) => r.payload as unknown as TavernWorldBook);
  }

  async saveWorldBook(wb: TavernWorldBook): Promise<TavernWorldBook> {
    await this.storage.put(WORLDBOOKS_COL, wb.id, wb as unknown as Record<string, unknown>);
    return wb;
  }

  async deleteWorldBook(id: string): Promise<void> {
    await this.storage.remove(WORLDBOOKS_COL, id);
  }

  // --- Regex Scripts ---
  async listRegexScripts(): Promise<TavernRegexScript[]> {
    const rows = await this.storage.list(REGEX_COL);
    return rows.map((r) => r.payload as unknown as TavernRegexScript);
  }

  async saveRegexScript(script: TavernRegexScript): Promise<TavernRegexScript> {
    await this.storage.put(REGEX_COL, script.id, script as unknown as Record<string, unknown>);
    return script;
  }

  async deleteRegexScript(id: string): Promise<void> {
    await this.storage.remove(REGEX_COL, id);
  }

  // --- Global Variables ---
  async getGlobalVars(): Promise<Record<string, string>> {
    const rec = await this.storage.get(GLOBAL_VARS_COL, 'vars');
    if (!rec || !rec.payload || typeof rec.payload.vars !== 'object') return {};
    return { ...(rec.payload.vars as Record<string, string>) };
  }

  async saveGlobalVars(vars: Record<string, string>): Promise<void> {
    await this.storage.put(GLOBAL_VARS_COL, 'vars', { vars });
  }
}
