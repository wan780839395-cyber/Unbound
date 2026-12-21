import { describe, expect, it } from 'vitest';
import {
  exportUnboundArchiveJson,
  exportUnboundArchiveZip,
  parseOpenArchiveBytes,
} from '@core/archive/openArchive.js';
import type { FileEntryMeta, FilePort, StoragePort, StorageRecord } from '@core/ports/index.js';
import { DEFAULT_UNBOUND_PRESET } from '@core/tavern/preset.js';
import {
  addCastRelationship,
  createCastDossier,
  formatCastDossierPromptBlock,
  updateCastAppearance,
} from '@core/theater/castDossier.js';
import {
  buildZeroOocDirectorBrief,
  CinemaGalleryStore,
  selectCinemaSourceExcerpt,
} from '@core/theater/cinemaDirector.js';
import {
  advanceFateMomentum,
  computeFateWeights,
  createInitialFateMomentum,
  DEFAULT_FATE_DICE_CONFIG,
  rollInlineFateOutcome,
  shouldOfferWonderWindow,
} from '@core/theater/fateDice.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';

function createMemoryPorts(): { storage: StoragePort; files: FilePort } {
  const records = new Map<string, StorageRecord>();
  const blobs = new Map<string, Uint8Array>();

  const storage: StoragePort = {
    backendKind: 'memory',
    async init() {},
    async put(collection, id, payload) {
      const rec: StorageRecord = { id, collection, payload, updatedAt: Date.now() };
      records.set(`${collection}::${id}`, rec);
      return rec;
    },
    async get(collection, id) {
      return records.get(`${collection}::${id}`) ?? null;
    },
    async list(collection) {
      return [...records.values()].filter((r) => r.collection === collection);
    },
    async remove(collection, id) {
      records.delete(`${collection}::${id}`);
    },
    async count(collection) {
      return [...records.values()].filter((r) => r.collection === collection).length;
    },
  };

  const files: FilePort = {
    backendKind: 'memory',
    async init() {},
    async writeBytes(path, data, mimeType): Promise<FileEntryMeta> {
      blobs.set(path, new Uint8Array(data));
      return { path, size: data.byteLength, updatedAt: Date.now(), mimeType };
    },
    async readBytes(path) {
      const b = blobs.get(path);
      return b ? new Uint8Array(b) : null;
    },
    async writeText(path, text, mimeType) {
      const data = new TextEncoder().encode(text);
      blobs.set(path, data);
      return { path, size: data.byteLength, updatedAt: Date.now(), mimeType };
    },
    async readText(path) {
      const b = blobs.get(path);
      return b ? new TextDecoder().decode(b) : null;
    },
    async exists(path) {
      return blobs.has(path);
    },
    async remove(path) {
      blobs.delete(path);
    },
    async list(prefix = '') {
      return [...blobs.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([path, data]) => ({ path, size: data.byteLength, updatedAt: Date.now() }));
    },
  };

  return { storage, files };
}

describe('Slice 3/4/5: Cast Dossier, Fate Dice, Zero-OOC Cinema Director & Open Archive', () => {
  it('enforces Cast Dossier anti-OOC appearance lock and respects pureTavernMode bypass', () => {
    let person = createCastDossier({
      name: '沈青崖',
      roleTag: '旧祠堂守夜人',
      appearance: {
        hair: '乌黑长发高束',
        outfit: '藏青粗布长衫',
        locked: true,
      },
    });

    // Automatic story update must NOT overwrite locked non-empty appearance/outfit!
    const autoAttempt = updateCastAppearance(
      person,
      { hair: '银白短发', outfit: '机甲战服' },
      false,
    );
    expect(autoAttempt.appearance.hair).toBe('乌黑长发高束');
    expect(autoAttempt.appearance.outfit).toBe('藏青粗布长衫');

    // Explicit player edit CAN update locked traits
    const playerEdit = updateCastAppearance(person, { outfit: '深灰蓑衣' }, true);
    expect(playerEdit.appearance.outfit).toBe('深灰蓑衣');

    person = addCastRelationship(person, {
      targetName: '阿宁',
      label: '旧日同门',
      trust: '谨慎信任',
      note: '共守青石井秘密',
    });

    const block = formatCastDossierPromptBlock([person], 'dialogue');
    expect(block).toContain('沈青崖');
    expect(block).toContain('藏青粗布长衫');
    expect(block).toContain('已锁定，严禁擅改');
    expect(block).toContain('旧日同门');

    // Pure Tavern Mode bypasses cast dossier and fate dice injections completely
    const purePrompt = assembleTheaterPrompt({
      preset: DEFAULT_UNBOUND_PRESET,
      worldBooks: [],
      regexScripts: [],
      history: [],
      castDossiers: [person],
      interactionMode: 'observe',
      pureTavernMode: true,
      userName: '你',
      characterName: '叙事者',
      localVars: {},
      globalVars: {},
    });
    const joined = purePrompt.messages.map((m) => m.content).join('\n');
    expect(joined).not.toContain('藏青粗布长衫');
    expect(joined).not.toContain('互动模式');
  });

  it('rolls inline Fate Dice with elastic momentum (anti-streak & anti-frustration) and calm trivial actions', () => {
    const baseState = createInitialFateMomentum(10);
    const config = { ...DEFAULT_FATE_DICE_CONFIG, enabled: true };

    // Routine trivial action -> calm without inflating smoothStreak
    const trivial = rollInlineFateOutcome({
      config,
      momentum: baseState,
      actionText: '喝茶',
      unit: 0.01,
    });
    expect(trivial.quadrant).toBe('calm');
    expect(trivial.isTrivialCalm).toBe(true);
    const afterCalm = advanceFateMomentum(baseState, trivial.quadrant, false);
    expect(afterCalm.smoothStreak).toBe(0);

    // High winning streak reduces smooth probability elastically
    const w0 = computeFateWeights(baseState, 5, 'balanced');
    const hotStreak = { ...baseState, smoothStreak: 4 };
    const wHot = computeFateWeights(hotStreak, 5, 'balanced');
    expect(wHot.smooth).toBeLessThan(w0.smooth);

    // 2 consecutive setbacks cap pure setback chance low (elastic protection)
    const coldStreak = { ...baseState, setbackStreak: 2 };
    const wCold = computeFateWeights(coldStreak, 5, 'balanced');
    expect(wCold.setback).toBeLessThan(0.06);

    // Wonder window obeys randomized cooldown
    expect(shouldOfferWonderWindow({ ...baseState, turnsSinceWonder: 4 }, 5, 'balanced', 0.0)).toBe(
      false,
    );
    expect(
      shouldOfferWonderWindow({ ...baseState, turnsSinceWonder: 10 }, 5, 'balanced', 0.05),
    ).toBe(true);
  });

  it('builds zero-OOC director briefs respecting scene breaks and stores shots in FilePort', async () => {
    const prose = [
      '白日集市熙熙攘攘，摊贩叫卖声此起彼伏。',
      '---',
      '入夜后，沈青崖提着一盏昏黄纸灯站在青石古井旁，细雨打湿了他的藏青粗布长衫。',
    ].join('\n\n');

    expect(selectCinemaSourceExcerpt(prose, 'scene')).not.toContain('白日集市');
    expect(selectCinemaSourceExcerpt(prose, 'scene')).toContain('青石古井');
    expect(selectCinemaSourceExcerpt(prose, 'throughMoment')).toContain('白日集市');

    const shen = createCastDossier({
      name: '沈青崖',
      presence: 'present',
      appearance: { hair: '黑发高马尾', outfit: '藏青粗布长衫', locked: true },
    });
    const absentPerson = createCastDossier({
      name: '远方路人',
      presence: 'away',
      appearance: { outfit: '红披风', locked: true },
    });

    const sceneBrief = buildZeroOocDirectorBrief({
      prose,
      scope: 'scene',
      cast: [shen, absentPerson],
      worldTitle: '青石古卷',
    });
    expect(sceneBrief.prompt).toContain('沈青崖');
    expect(sceneBrief.prompt).toContain('藏青粗布长衫');
    expect(sceneBrief.prompt).not.toContain('远方路人');

    const portraitBrief = buildZeroOocDirectorBrief({
      prose: '',
      scope: 'scene',
      cast: [shen, absentPerson],
      portraitForCastId: shen.id,
    });
    expect(portraitBrief.origin).toBe('cast-portrait');
    expect(portraitBrief.prompt).toContain('角色定妆照');
    expect(portraitBrief.prompt).toContain('黑发高马尾');

    // Save & read back via CinemaGalleryStore (FilePort + StoragePort)
    const { storage, files } = createMemoryPorts();
    const gallery = new CinemaGalleryStore(storage, files);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const saved = await gallery.saveShot({
      sessionId: 'sess_1',
      turnId: 'turn_1',
      turnSequence: 1,
      origin: 'scene-shot',
      scope: 'scene',
      targetCastIds: [shen.id],
      targetCastNames: [shen.name],
      prompt: sceneBrief.prompt,
      bytes: pngBytes,
      mimeType: 'image/png',
    });
    const readBack = await gallery.readShotBytes(saved);
    expect(readBack).toEqual(pngBytes);
    expect((await gallery.listShots('sess_1')).length).toBe(1);
  });

  it('exports/imports unbound.archive.v1 JSON & ZIP with zero API keys and imports YueJing open packages', () => {
    const sneakyPreset = {
      ...DEFAULT_UNBOUND_PRESET,
      raw: { api_key: 'sk-NEVER-EXPORT-THIS', customFlag: 'keep-me' },
    };

    const jsonText = exportUnboundArchiveJson({
      sessions: [],
      presets: [sneakyPreset],
      characterCards: [],
      worldBooks: [],
      regexScripts: [],
      quickReplySets: [],
      globalVars: { moon: 'full' },
    });
    expect(jsonText).not.toContain('sk-NEVER-EXPORT-THIS');
    expect(jsonText).toContain('unbound.archive.v1');
    expect(jsonText).toContain('keep-me');

    // ZIP round-trip with binary gallery attachment
    const sampleImg = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xde, 0xad, 0xbe, 0xef]);
    const zipBytes = exportUnboundArchiveZip(
      {
        sessions: [],
        presets: [sneakyPreset],
        characterCards: [],
        worldBooks: [],
        regexScripts: [],
        quickReplySets: [],
        globalVars: { moon: 'full' },
      },
      [{ path: 'cinema/sess_1/shot_1.png', bytes: sampleImg }],
    );
    const parsedZip = parseOpenArchiveBytes(zipBytes);
    expect(parsedZip.kind).toBe('unbound-archive');
    if (parsedZip.kind === 'unbound-archive') {
      expect(parsedZip.archive.includesSecrets).toBe(false);
      expect(parsedZip.archive.globalVars.moon).toBe('full');
      expect(parsedZip.attachments.get('cinema/sess_1/shot_1.png')).toEqual(sampleImg);
    }

    // YueJing open package import (yuejing.production.v1)
    const yjPkg = JSON.stringify({
      format: 'yuejing.production.v1',
      world: {
        format: 'yuejing.world.v1',
        worldPrompt: '严格遵守低魔古典世界观，人物行动须符合常理。',
        peoplePrompt: '角色不得知晓未亲历的密谈。',
        apiKey: 'sk-should-be-stripped',
      },
      cinema: {
        style: '工笔淡彩电影光影',
      },
    });
    const parsedYj = parseOpenArchiveBytes(new TextEncoder().encode(yjPkg));
    expect(parsedYj.kind).toBe('yuejing-package');
    if (parsedYj.kind === 'yuejing-package') {
      expect(parsedYj.pkg.format).toBe('yuejing.production.v1');
      expect(parsedYj.pkg.generatedPreset?.prompts[0]?.content).toContain('低魔古典世界观');
      expect(parsedYj.pkg.strippedCredentialKeys.length).toBeGreaterThan(0);
    }
  });
});
