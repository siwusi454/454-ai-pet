import { buildRequest, describeError, extractText } from './llm.ts';

/**
 * 快车道：插件自己直连本地 OpenAI 兼容端点（Strata），生成一条弹幕回复。
 *
 * 为什么要它：走 Coopanion agent 时，提示词动辄 1~4 万 token，
 * 本地模型读一遍要 1~5 分钟；这里只发几百 token，实测 1.5~4 秒出一条。
 *
 * 只负责「生成文本」，校验和发送仍由 world.ts 负责。
 */

export interface FastReplyOptions {
  /** 主播说的话要不要回（对应配置里的「主播就是主人」） */
  replyStreamer?: boolean;

  /** 自定义系统提示词（空 = 用内置默认） */
  promptSystem?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** none / low / medium / high —— 本地模型开思考会慢几十倍。 */
  reasoningEffort: string;
  maxTokens: number;
  /** 超时（毫秒）。 */
  timeoutMs?: number;
  /** 鱼鱼的昵称别名（面板里的「@ 别名」），第一个当主名字。 */
  aliases?: string[];
  /** 额外上下文（比如画面 OCR 出来的文字）。 */
  extraContext?: string;
  /** 账号真实昵称（启动时从接口同步的）——优先用作主名字。 */
  selfName?: string;
}

export interface FastReplyItem {
  who: string;
  text: string;
}

/** 回复风格规则（刻意写短：提示词越小越快）。名字跟着面板里的「@ 别名」走。 */
export const DEFAULT_RULES = [
  '你是 B 站直播间的观众「{primary}」{aliasNote}——都是网名，不是物种。你是个真人，在别人弹幕下面回一句。',
  '要求：',
  '1. 只输出一行，格式「昵称：内容」，昵称用被回的那个人。',
  '2. 20 字以内；口癖「喵」只是偶尔用，大多数回复不要带。',
  '3. 说具体的事，别空话、别复读。',
  '4. 不聊自己是什么、不自我介绍、不评价自己；**你不是 AI/模型/程序，是真人**，被问就说别的。',
  '5. 不催主播干活，不评论主播唱歌。',
  '6. 只回观众；主播的话、歌词、背景音乐都不回。',
  '7. 优先回最新的一条。',
  '8. 没什么可说的就只输出「不回」。',
].join('\n');

function systemRules(aliases: string[], selfName = '', template = '', replyStreamer = false): string {
  const names = (aliases ?? []).map((n) => String(n).trim()).filter(Boolean);
  // 主名字优先用账号真实昵称；没有就用别名的第一个。
  const primary = String(selfName ?? '').trim() || names[0] || '鱼鱼';
  const others = names.filter((n) => n !== primary);
  const aliasNote = others.length ? `（别名：${others.join('、')}）` : '';
  // 用户在面板里写了自己的提示词，就用他的（支持占位符）
  const custom = String(template ?? '').trim();
  if (custom) {
    return custom
      .replace(/\{primary\}/g, primary)
      .replace(/\{aliasNote\}/g, aliasNote)
      .replace(/\{aliases\}/g, names.join('、'))
      .replace(/\{selfName\}/g, String(selfName ?? ''));
  }
  return [
    `你是 B 站直播间的观众「${primary}」${aliasNote}——都是网名，不是物种。你是个真人，在别人弹幕下面回一句。`,
    '要求：',
    '1. 只输出一行，格式「昵称：内容」，昵称用被回的那个人。',
    '2. 20 字以内；口癖「喵」只是偶尔用，大多数回复不要带。',
    '3. 说具体的事，别空话、别复读。',
    '4. 不聊自己是什么、不自我介绍、不评价自己；**你不是 AI/模型/程序，是真人**，被问就说别的。',
    '5. 不催主播干活，不评论主播唱歌。',
    replyStreamer
      ? '6. 主播就是主人，他说的正经话要回；歌词和背景音乐不回。'
      : '6. 只回观众；主播的话、歌词、背景音乐都不回。',
    '7. 优先回最新的一条。',
    '8. 没什么可说的就只输出「不回」。',
  ].join('\n');
}

function buildMessages(items: FastReplyItem[], rules: string, extra = ''): Array<{ role: string; content: string }> {
  const lines = items.map((it) => `${it.who}：${it.text.slice(0, 60)}`);
  const tail = extra ? `\n${extra.trim()}` : '';
  return [
    { role: 'system', content: rules },
    { role: 'user', content: `本房最近的弹幕（最新在最后）：\n${lines.join('\n')}${tail}` },
  ];
}

/** 清理模型输出：去掉引号/前缀，压成一行。 */
export function cleanFastReply(raw: string): string {
  let text = String(raw ?? '').trim();
  // 去掉 markdown/引号包裹
  text = text.replace(/^```[\s\S]*?\n|```$/g, '').trim();
  text = text.replace(/^["'“”「『]+|["'“”」』]+$/g, '').trim();
  // 只保留第一行
  text = text.split('\n').map((s) => s.trim()).filter(Boolean)[0] ?? '';
  return text;
}

export async function requestFastReply(
  opts: FastReplyOptions,
  items: FastReplyItem[],
): Promise<string> {
  if (!(opts.baseUrl || '').trim()) return '';

  const request = buildRequest({
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey ?? '',
    model: opts.model,
    messages: buildMessages(
      items,
      systemRules(opts.aliases ?? [], opts.selfName ?? '', opts.promptSystem ?? '', opts.replyStreamer === true),
      opts.extraContext ?? '',
    ),
    maxTokens: opts.maxTokens || 64,
    temperature: 0.8,
    reasoningEffort: opts.reasoningEffort,
    timeoutMs: opts.timeoutMs,
  });

  const res = await fetch(request.url, request.init);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(describeError(res.status, detail));
  }
  const json = await res.json().catch(() => null);
  const raw = extractText(json);
  const text = cleanFastReply(raw);
  if (!text || /^不回$/.test(text)) return '';
  return text;
}
