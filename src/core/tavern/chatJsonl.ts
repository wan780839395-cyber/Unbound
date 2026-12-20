/**
 * Standard SillyTavern `.jsonl` chat import & export.
 * Compatible with SillyTavern and YueJing exported `.jsonl` archives.
 * Preserves swipes, swipe_id, extra metadata, and variables verbatim.
 */

export interface ChatTurnMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  name: string;
  content: string;
  reasoning?: string;
  swipes: string[];
  swipeIndex: number;
  createdAt: number;
  extra?: Record<string, unknown>;
}

export interface ImportedJsonlChat {
  userName: string;
  characterName: string;
  header: Record<string, unknown>;
  messages: ChatTurnMessage[];
  variables: Record<string, string>;
}

export function parseChatJsonl(rawText: string): ImportedJsonlChat {
  const cleaned = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error('聊天记录文件为空。');
  }

  let header: Record<string, unknown> = {};
  let userName = '你';
  let characterName = '叙事者';
  const variables: Record<string, string> = {};
  const messages: ChatTurnMessage[] = [];

  lines.forEach((line, idx) => {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      throw new Error(`第 ${idx + 1} 行不是有效的 JSON。`);
    }

    // Header row (no `mes` field)
    if (
      idx === 0 &&
      obj.mes === undefined &&
      (obj.chat_metadata !== undefined ||
        obj.user_name !== undefined ||
        obj.character_name !== undefined)
    ) {
      header = obj;
      if (typeof obj.user_name === 'string' && obj.user_name.trim()) {
        userName = obj.user_name.trim();
      }
      if (typeof obj.character_name === 'string' && obj.character_name.trim()) {
        characterName = obj.character_name.trim();
      }
      const meta = obj.chat_metadata as Record<string, unknown> | undefined;
      if (meta?.variables && typeof meta.variables === 'object') {
        for (const [k, v] of Object.entries(meta.variables as Record<string, unknown>)) {
          variables[k] = typeof v === 'string' ? v : JSON.stringify(v);
        }
      }
      return;
    }

    const isUser = obj.is_user === true;
    const isSystem = obj.is_system === true;
    const role: ChatTurnMessage['role'] = isSystem ? 'system' : isUser ? 'user' : 'assistant';
    const mes = typeof obj.mes === 'string' ? obj.mes : '';
    const swipesRaw = Array.isArray(obj.swipes)
      ? obj.swipes.map((s) => (typeof s === 'string' ? s : ''))
      : [mes];
    const swipes = swipesRaw.length > 0 ? swipesRaw : [mes];
    const swipeIdNum = Number(obj.swipe_id ?? 0);
    const swipeIndex =
      Number.isFinite(swipeIdNum) && swipeIdNum >= 0 && swipeIdNum < swipes.length
        ? Math.floor(swipeIdNum)
        : 0;

    const extra =
      obj.extra && typeof obj.extra === 'object'
        ? (obj.extra as Record<string, unknown>)
        : undefined;
    const reasoning = typeof extra?.reasoning === 'string' ? extra.reasoning : undefined;

    messages.push({
      id: `msg_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      role,
      name:
        typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim()
          : isUser
            ? userName
            : characterName,
      content: swipes[swipeIndex] ?? mes,
      reasoning,
      swipes,
      swipeIndex,
      createdAt: Date.now() + idx,
      extra,
    });
  });

  if (messages.length === 0) {
    throw new Error('未在该 JSONL 文件中找到有效聊天消息。');
  }

  return { userName, characterName, header, messages, variables };
}

export function serializeChatJsonl(params: {
  userName: string;
  characterName: string;
  messages: ChatTurnMessage[];
  variables: Record<string, string>;
  headerExtra?: Record<string, unknown>;
}): string {
  const headerLine = JSON.stringify({
    ...(params.headerExtra ?? {}),
    user_name: params.userName,
    character_name: params.characterName,
    create_date: new Date().toISOString(),
    chat_metadata: {
      variables: params.variables,
    },
  });

  const msgLines = params.messages.map((m) =>
    JSON.stringify({
      name: m.name,
      is_user: m.role === 'user',
      is_system: m.role === 'system',
      send_date: new Date(m.createdAt).toISOString(),
      mes: m.content,
      swipes: m.swipes.length > 0 ? m.swipes : [m.content],
      swipe_id: m.swipeIndex,
      extra: {
        ...(m.extra ?? {}),
        ...(m.reasoning ? { reasoning: m.reasoning } : {}),
      },
    }),
  );

  return [headerLine, ...msgLines].join('\n');
}
