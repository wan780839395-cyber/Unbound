/**
 * Universal-Worldview Inline Fate Dice & Elastic Causal Momentum Engine.
 *
 * Clean TypeScript port of YueJing's `StoryFateDice.swift`:
 * - Single-request inline merge (0 extra API calls): rolls before prompt assembly and injects
 *   concise universal-worldview causal guidance directly into the turn prompt.
 * - Elastic momentum rubber-band prevents monotonous winning streaks AND protects against
 *   3+ consecutive pure setbacks, with zero predictable fixed cycles.
 * - Routine/trivial actions (e.g. sipping tea, nodding) evaluate to `calm` without inflating
 *   winning streaks or forcing artificial drama.
 * - Rare wonder windows use a randomized 8..16 turn cooldown decoupled from setbacks.
 */

export type FateDiceMode = 'hybrid' | 'aiRealismOnly';
export type FateIntensity = 'restrained' | 'balanced' | 'turbulent';
export type FateQuadrant = 'calm' | 'smooth' | 'gainWithCost' | 'lossWithGain' | 'setback';

export interface FateDiceConfig {
  enabled: boolean;
  mode: FateDiceMode;
  intensity: FateIntensity;
  /** 1..10, neutral = 5; gently tilts silver linings vs hidden costs. */
  fortune: number;
}

export interface FateBranchMomentum {
  smoothStreak: number;
  setbackStreak: number;
  turnsSinceWonder: number;
  nextWonderThreshold: number;
}

export interface FateWeights {
  smooth: number;
  gainWithCost: number;
  lossWithGain: number;
  setback: number;
}

export interface FateRollOutcome {
  quadrant: FateQuadrant;
  mode: FateDiceMode;
  intensity: FateIntensity;
  rollDelta: number;
  wonderOffered: boolean;
  isTrivialCalm: boolean;
  badgeText: string;
  promptGuidance: string;
  timestamp: number;
}

export const DEFAULT_FATE_DICE_CONFIG: FateDiceConfig = {
  enabled: false,
  mode: 'hybrid',
  intensity: 'balanced',
  fortune: 5,
};

export const FATE_INTENSITY_META: Record<FateIntensity, { title: string; detail: string }> = {
  restrained: {
    title: '克制写实',
    detail: '多数回合顺势推进，仅在明显风险或连顺偏久时温和起波澜。',
  },
  balanced: {
    title: '跌宕奇遇',
    detail: '推荐：有来有回，防无脑连顺也防连崩，偶有稀缺奇遇入口。',
  },
  turbulent: {
    title: '风云莫测',
    detail: '博弈与暗流更紧凑，但仍严守场景与角色实力合理性。',
  },
};

export const FATE_QUADRANT_META: Record<
  FateQuadrant,
  { title: string; symbol: string; narrativeGuidance: string }
> = {
  calm: {
    title: '平静推进',
    symbol: '☁️',
    narrativeGuidance: '顺应当前场景与人物常理自然推进，不强行制造波折。',
  },
  smooth: {
    title: '顺遂如愿',
    symbol: '✨',
    narrativeGuidance: '正面办成眼前目标，展现主角的筹备、能力或临场判断，但不无故夸大实力。',
  },
  gainWithCost: {
    title: '得中有患',
    symbol: '⚡',
    narrativeGuidance:
      '眼前所求达成，但顺带引出合乎世界逻辑的后置涟漪（暴露线索、惊动某方注意、消耗筹码或欠下人情），波折自然落在行为余波上。',
  },
  lossWithGain: {
    title: '失中得机',
    symbol: '🌿',
    narrativeGuidance:
      '正面意图受阻或被打断，却在当前场景已有细节里阴差阳错收获贴地气的小转机（摸清对手习惯、听出话里破绽、赢得旁人留意或避开暗坑）；绝不凭空掉神兵宝物。',
  },
  setback: {
    title: '受阻带耗',
    symbol: '🌊',
    narrativeGuidance:
      '确实付出可见代价（失了先手、受小伤、消耗资源或被迫退让），让局面产生真实压力与转折，但保留翻盘余地，绝不写死或降智。',
  },
};

export function createInitialFateMomentum(nextWonderThreshold = 11): FateBranchMomentum {
  return {
    smoothStreak: 0,
    setbackStreak: 0,
    turnsSinceWonder: 0,
    nextWonderThreshold: Math.max(8, Math.min(16, Math.round(nextWonderThreshold))),
  };
}

const TRIVIAL_ACTION_RE =
  /^(?:点头|摇头|微笑|笑笑|沉默|叹气|喝茶|喝水|坐下|站起|起身|继续|嗯|好|好的|明白|知道了|转身看|看看四周|打量一下)[。！!？?…\s]*$/;

export function isTrivialRoutineAction(actionText: string): boolean {
  const clean = actionText.trim();
  if (!clean) return true;
  if (clean.length <= 2) return true;
  return TRIVIAL_ACTION_RE.test(clean);
}

/**
 * Elastic probability weights preventing both monotonous winning streaks and consecutive setbacks.
 */
export function computeFateWeights(
  state: FateBranchMomentum,
  fortune: number,
  intensity: FateIntensity,
): FateWeights {
  let smooth: number;
  let gainWithCost: number;
  let lossWithGain: number;
  let setback: number;

  switch (intensity) {
    case 'restrained':
      smooth = 0.50;
      gainWithCost = 0.20;
      lossWithGain = 0.16;
      setback = 0.14;
      break;
    case 'balanced':
      smooth = 0.36;
      gainWithCost = 0.25;
      lossWithGain = 0.21;
      setback = 0.18;
      break;
    case 'turbulent':
      smooth = 0.26;
      gainWithCost = 0.30;
      lossWithGain = 0.23;
      setback = 0.21;
      break;
  }

  const clampedFortune = Math.max(1, Math.min(10, Math.round(fortune)));
  const fortuneDelta = clampedFortune - 5; // -4 .. +5
  lossWithGain += fortuneDelta * 0.028;
  gainWithCost -= fortuneDelta * 0.018;
  setback -= fortuneDelta * 0.010;

  // Elastic rubber band against monotonous winning streaks
  if (state.smoothStreak > 0) {
    const drift = Math.min(0.28, state.smoothStreak * 0.075);
    smooth -= drift;
    gainWithCost += drift * 0.52;
    lossWithGain += drift * 0.24;
    setback += drift * 0.24;
  }

  // Elastic protection against consecutive frustration (never force 3+ pure setbacks in a row)
  if (state.setbackStreak >= 2) {
    const relief = Math.max(0, setback - 0.04);
    setback = 0.04;
    smooth += relief * 0.55;
    lossWithGain += relief * 0.45;
  } else if (state.setbackStreak === 1) {
    const ease = Math.min(0.05, setback * 0.25);
    setback -= ease;
    lossWithGain += ease * 0.65;
    smooth += ease * 0.35;
  }

  const s = Math.max(0.05, smooth);
  const gc = Math.max(0.05, gainWithCost);
  const lg = Math.max(0.05, lossWithGain);
  const sb = Math.max(0.03, setback);
  const total = s + gc + lg + sb;
  return {
    smooth: s / total,
    gainWithCost: gc / total,
    lossWithGain: lg / total,
    setback: sb / total,
  };
}

export function shouldOfferWonderWindow(
  state: FateBranchMomentum,
  fortune: number,
  intensity: FateIntensity,
  unit = Math.random(),
): boolean {
  if (state.turnsSinceWonder < state.nextWonderThreshold) return false;
  const base = intensity === 'restrained' ? 0.14 : intensity === 'balanced' ? 0.22 : 0.30;
  const fortuneBonus = (Math.max(1, Math.min(10, Math.round(fortune))) - 5) * 0.025;
  const overdueBonus = Math.min(6, state.turnsSinceWonder - state.nextWonderThreshold) * 0.03;
  const chance = Math.max(0.05, Math.min(0.60, base + fortuneBonus + overdueBonus));
  const u = Math.max(0, Math.min(0.999999, unit));
  return u < chance;
}

/**
 * Rolls an inline single-request causal outcome (0 extra model requests).
 */
export function rollInlineFateOutcome(options: {
  config: FateDiceConfig;
  momentum: FateBranchMomentum;
  actionText: string;
  unit?: number;
  wonderUnit?: number;
}): FateRollOutcome {
  const { config, momentum, actionText } = options;
  const now = Date.now();

  if (config.mode === 'aiRealismOnly') {
    return {
      quadrant: 'calm',
      mode: 'aiRealismOnly',
      intensity: config.intensity,
      rollDelta: 0,
      wonderOffered: false,
      isTrivialCalm: false,
      badgeText: '⚖️ 写实因果判定（无随机骰）',
      promptGuidance:
        '【命运因果 · 写实模式】严格按当前场景逻辑、人物实力与已知信息推演结果，不加入随机偏折，禁止无脑开挂或强行降智。',
      timestamp: now,
    };
  }

  if (isTrivialRoutineAction(actionText)) {
    const meta = FATE_QUADRANT_META.calm;
    return {
      quadrant: 'calm',
      mode: 'hybrid',
      intensity: config.intensity,
      rollDelta: 0,
      wonderOffered: false,
      isTrivialCalm: true,
      badgeText: `${meta.symbol} ${meta.title}（日常过渡）`,
      promptGuidance: `【命运因果 · ${meta.title}】${meta.narrativeGuidance}`,
      timestamp: now,
    };
  }

  const u = Math.max(0, Math.min(0.999999, options.unit ?? Math.random()));
  const w = computeFateWeights(momentum, config.fortune, config.intensity);

  let quadrant: FateQuadrant;
  if (u < w.smooth) quadrant = 'smooth';
  else if (u < w.smooth + w.gainWithCost) quadrant = 'gainWithCost';
  else if (u < w.smooth + w.gainWithCost + w.lossWithGain) quadrant = 'lossWithGain';
  else quadrant = 'setback';

  const rollDelta =
    quadrant === 'smooth'
      ? Math.round(4 + (1 - u / Math.max(0.01, w.smooth)) * 8)
      : quadrant === 'gainWithCost'
        ? 2
        : quadrant === 'lossWithGain'
          ? -2
          : -8;

  const wonderOffered = shouldOfferWonderWindow(
    momentum,
    config.fortune,
    config.intensity,
    options.wonderUnit ?? Math.random(),
  );

  const meta = FATE_QUADRANT_META[quadrant];
  const sign = rollDelta >= 0 ? `+${rollDelta}` : `${rollDelta}`;
  const wonderSuffix = wonderOffered ? ' · 稀缺机缘窗口' : '';
  const badgeText = `${meta.symbol} ${meta.title}（因果偏折 ${sign}）${wonderSuffix}`;

  const wonderClause = wonderOffered
    ? '\n【可选稀缺机缘】若当前场景逻辑允许，可自然埋下一处贴合世界观的伏笔或罕见契机（绝非天降神物）。'
    : '';

  const promptGuidance = [
    `【命运因果单次合并判定 · ${meta.title}（偏折 ${sign}，强度：${FATE_INTENSITY_META[config.intensity].title}）】`,
    `叙事要求：${meta.narrativeGuidance}`,
    '通用铁律：必须贴合当前作品/场景自身世界观与人物能力边界，把因果起伏自然融进故事正文，绝不在正文中提及骰子、点数或系统判定。',
    wonderClause,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    quadrant,
    mode: 'hybrid',
    intensity: config.intensity,
    rollDelta,
    wonderOffered,
    isTrivialCalm: false,
    badgeText,
    promptGuidance,
    timestamp: now,
  };
}

/**
 * Advances per-branch elastic momentum ONLY after a turn actually commits.
 */
export function advanceFateMomentum(
  prev: FateBranchMomentum,
  quadrant: FateQuadrant,
  wonderTriggered = false,
  nextThreshold?: number,
): FateBranchMomentum {
  const next: FateBranchMomentum = { ...prev };
  if (wonderTriggered) {
    next.turnsSinceWonder = 0;
    next.nextWonderThreshold = Math.max(
      8,
      Math.min(16, Math.round(nextThreshold ?? 8 + Math.floor(Math.random() * 9))),
    );
  } else {
    next.turnsSinceWonder += 1;
  }

  switch (quadrant) {
    case 'calm':
      break;
    case 'smooth':
      next.smoothStreak = Math.min(8, next.smoothStreak + 1);
      next.setbackStreak = 0;
      break;
    case 'gainWithCost':
      next.smoothStreak = Math.max(0, next.smoothStreak - 1);
      next.setbackStreak = 0;
      break;
    case 'lossWithGain':
      next.smoothStreak = 0;
      next.setbackStreak = 0;
      break;
    case 'setback':
      next.smoothStreak = 0;
      next.setbackStreak = Math.min(4, next.setbackStreak + 1);
      break;
  }
  return next;
}
