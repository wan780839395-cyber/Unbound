/**
 * Universal-Worldview Cast Dossier, Anti-OOC Appearance/Outfit Lock & Relationship Web.
 *
 * Pure TypeScript (zero React/DOM/Capacitor imports, zero genre bias, zero arbitrary caps).
 * - Adapts seamlessly to any genre (cultivation, western fantasy, urban, sci-fi, romance).
 * - Enforces Appearance/Outfit Lock: when `appearance.locked === true`, automatic story updates
 *   never silently overwrite locked physical traits or wardrobe.
 * - Supports Roleplay / Dialogue / Observe interaction modes (aligned with YueJing StoryCast).
 */

export type StoryInteractionMode = 'roleplay' | 'dialogue' | 'observe';

export type CastOrigin = 'player' | 'canon' | 'card' | 'worldbook' | 'story';

export type CastLifeStatus = 'unknown' | 'alive' | 'missing' | 'rumoredDead' | 'deceased';

export type CastPresence = 'unknown' | 'present' | 'away' | 'longAbsent';

export interface CastAppearance {
  hair: string;
  eyes: string;
  face: string;
  build: string;
  outfit: string;
  props: string;
  /** When true, automatic updates or image directors may NOT alter established traits/outfit. */
  locked: boolean;
}

export interface CastRelationship {
  id: string;
  targetName: string;
  targetCastId?: string | null;
  label: string;
  trust?: string;
  note: string;
}

export interface CastDossier {
  id: string;
  name: string;
  aliases: string[];
  roleTag: string;
  origin: CastOrigin;
  lifeStatus: CastLifeStatus;
  presence: CastPresence;
  appearance: CastAppearance;
  bio: string;
  knownFacts: string[];
  /** Relative FilePort path in Directory.Data for character portrait (定妆照). */
  portraitFilePath?: string | null;
  relationships: CastRelationship[];
  updatedAt: number;
}

export const INTERACTION_MODE_META: Record<
  StoryInteractionMode,
  { title: string; guidance: string }
> = {
  roleplay: {
    title: '扮演',
    guidance: '玩家扮演自己的角色。描写场景、其他人物与行动结果，玩家的决定与发言由本人作出，不代玩家越权决策。',
  },
  dialogue: {
    title: '对话',
    guidance: '以当前在场人物的口吻直接回应，保持人物性格与认知边界，给玩家留出接话空间。',
  },
  observe: {
    title: '旁观',
    guidance: '玩家在场外旁观并给出导演提示。不要把导演提示当作人物台词，也不要将玩家强行写入场景。',
  },
};

export const LIFE_STATUS_LABELS: Record<CastLifeStatus, string> = {
  unknown: '生死未明',
  alive: '健在',
  missing: '失踪',
  rumoredDead: '传闻身死',
  deceased: '确认离世',
};

export const PRESENCE_LABELS: Record<CastPresence, string> = {
  unknown: '去向未明',
  present: '在场',
  away: '不在场',
  longAbsent: '长期未见',
};

export function createCastDossier(input: {
  name: string;
  roleTag?: string;
  origin?: CastOrigin;
  presence?: CastPresence;
  appearance?: Partial<CastAppearance>;
  bio?: string;
  aliases?: string[];
}): CastDossier {
  const now = Date.now();
  return {
    id: `cast_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || '未命名角色',
    aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    roleTag: input.roleTag?.trim() ?? '',
    origin: input.origin ?? 'player',
    lifeStatus: 'alive',
    presence: input.presence ?? 'present',
    appearance: {
      hair: input.appearance?.hair?.trim() ?? '',
      eyes: input.appearance?.eyes?.trim() ?? '',
      face: input.appearance?.face?.trim() ?? '',
      build: input.appearance?.build?.trim() ?? '',
      outfit: input.appearance?.outfit?.trim() ?? '',
      props: input.appearance?.props?.trim() ?? '',
      locked: input.appearance?.locked ?? true,
    },
    bio: input.bio?.trim() ?? '',
    knownFacts: [],
    portraitFilePath: null,
    relationships: [],
    updatedAt: now,
  };
}

/**
 * Applies an automatic story-derived appearance update while strictly honoring `appearance.locked`.
 * Locked non-empty appearance/outfit fields are NEVER overwritten by automatic updates;
 * explicit player edits should pass `forcePlayerEdit = true`.
 */
export function updateCastAppearance(
  dossier: CastDossier,
  patch: Partial<CastAppearance>,
  forcePlayerEdit = false,
): CastDossier {
  const prev = dossier.appearance;
  const pick = (key: Exclude<keyof CastAppearance, 'locked'>): string => {
    const incoming = patch[key];
    if (incoming === undefined) return prev[key];
    const clean = incoming.trim();
    if (!forcePlayerEdit && prev.locked && prev[key].trim().length > 0) {
      return prev[key];
    }
    return clean;
  };

  return {
    ...dossier,
    appearance: {
      hair: pick('hair'),
      eyes: pick('eyes'),
      face: pick('face'),
      build: pick('build'),
      outfit: pick('outfit'),
      props: pick('props'),
      locked: forcePlayerEdit && patch.locked !== undefined ? patch.locked : prev.locked,
    },
    updatedAt: Date.now(),
  };
}

export function addCastRelationship(
  dossier: CastDossier,
  rel: Omit<CastRelationship, 'id'>,
): CastDossier {
  const cleanTarget = rel.targetName.trim();
  const cleanLabel = rel.label.trim();
  if (!cleanTarget || !cleanLabel) return dossier;
  const nextRel: CastRelationship = {
    id: `rel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    targetName: cleanTarget,
    targetCastId: rel.targetCastId ?? null,
    label: cleanLabel,
    trust: rel.trust?.trim() || undefined,
    note: rel.note.trim(),
  };
  return {
    ...dossier,
    relationships: [...dossier.relationships, nextRel],
    updatedAt: Date.now(),
  };
}

export function cloneCastListForFork(cast: CastDossier[] | undefined): CastDossier[] {
  if (!cast || cast.length === 0) return [];
  return cast.map((c) => ({
    ...c,
    aliases: [...c.aliases],
    appearance: { ...c.appearance },
    knownFacts: [...c.knownFacts],
    relationships: c.relationships.map((r) => ({ ...r })),
  }));
}

export function describeAppearanceCompact(app: CastAppearance): string {
  const parts: string[] = [];
  if (app.hair) parts.push(`发色/发型：${app.hair}`);
  if (app.eyes) parts.push(`瞳色：${app.eyes}`);
  if (app.face) parts.push(`容貌特征：${app.face}`);
  if (app.build) parts.push(`体型气度：${app.build}`);
  if (app.outfit) parts.push(`当前穿搭：${app.outfit}`);
  if (app.props) parts.push(`随身物件：${app.props}`);
  return parts.join('；');
}

/**
 * Formats branch cast dossiers + interaction mode into an anti-OOC prompt block.
 * Never hardcodes any genre assumption.
 */
export function formatCastDossierPromptBlock(
  cast: CastDossier[] | undefined,
  interactionMode: StoryInteractionMode = 'roleplay',
): string {
  const sections: string[] = [];
  const modeInfo = INTERACTION_MODE_META[interactionMode];
  sections.push(`【互动模式 · ${modeInfo.title}】\n${modeInfo.guidance}`);

  if (cast && cast.length > 0) {
    const lines = cast.map((c) => {
      const aliasStr = c.aliases.length > 0 ? `（别名：${c.aliases.join('、')}）` : '';
      const header = `- ${c.name}${aliasStr} [${c.roleTag || '角色'} · ${PRESENCE_LABELS[c.presence]} · ${LIFE_STATUS_LABELS[c.lifeStatus]}]`;
      const details: string[] = [];
      const appText = describeAppearanceCompact(c.appearance);
      if (appText) {
        details.push(
          `  外貌穿搭${c.appearance.locked ? '（已锁定，严禁擅改）' : ''}：${appText}`,
        );
      }
      if (c.bio) details.push(`  性格/背景：${c.bio}`);
      if (c.knownFacts.length > 0) {
        details.push(`  已知情报：${c.knownFacts.join('；')}`);
      }
      if (c.relationships.length > 0) {
        const rels = c.relationships
          .map(
            (r) =>
              `对${r.targetName}：${r.label}${r.trust ? `（信任：${r.trust}）` : ''}${r.note ? `—${r.note}` : ''}`,
          )
          .join('；');
        details.push(`  人物关系：${rels}`);
      }
      return [header, ...details].join('\n');
    });
    sections.push(
      `【本分支角色档案与外貌锁定（严守人物知情范围与零 OOC）】\n${lines.join('\n')}`,
    );
  }

  return sections.join('\n\n').trim();
}
