/**
 * 独立版核心：弹幕/语音/画面 → 本地模型 → 发弹幕。
 *
 * 和插件版的区别：这里没有 Coopanion 的 agent 循环，一条事件走一条直线，
 * 所以延迟稳定在 2~4 秒，也不会出现「上下文涨到几万 token」的问题。
 */
import { loadConfig, type AppConfig } from './config.ts';
import { loadBiliCookies, sendLiveDanmaku, fetchAccountName } from './danmaku.ts';
import { requestFastReply } from './fastreply.ts';
import { GREET_PROMPT, greetBoss, isGreetUser } from './greet.ts';
import { createSenseVoiceSession, fetchAnchorName, fetchStreamUrl, startFfmpeg, type SenseVoiceSession } from './listen.ts';
import { log, warn } from './log.ts';
import { startQqBot } from './qqbot.ts';
import { candidatesBlock, loadStickers, pickCandidates } from './stickers.ts';
import { decode as silkDecode, isSilk } from 'silk-wasm';
import { spawn } from 'node:child_process';
import { petSay, petServerReady, petWindowWanted, startPet, stopPet, stopPetServer } from './pet.ts';
import { startPanel } from './server.ts';
import { startDesktop, stopDesktop } from './desktop.ts';
import { noteSend, state as ui } from './state.ts';
import { ocrFrame } from './ocr.ts';
import { visionOcr } from './vision.ts';
import { decodeWebcastEvent } from './douyin.ts';
import { emitReply, platformOf } from './platform.ts';
import { publishDanmaku } from './overlay-feed.ts';
import { startRoomReader, type DanmakuItem, type RoomReader } from './reader.ts';
import { appendUserMessage, cleanupOldBlocks, markCleanupToday, recentUserLines, searchUserMemory, shouldCleanupToday } from './usermemory.ts';
import { grabFrame } from './watch.ts';
import type { ChildProcess } from 'node:child_process';

interface BatchItem {
  who: string;
  text: string;
  at: number;
  bgm?: boolean;
  /** 来源平台：缺省按 bili；douyin 的回复只冒气泡、绝不发送 */
  platform?: string;
}

const cfg: AppConfig = loadConfig();

const state = {
  selfUid: '',
  selfName: '',
  streamerName: '',
  reading: false,
  lastSendAt: 0,
  sentAt: [] as number[],
  recentTexts: [] as Array<{ text: string; at: number }>,
  recentDanmaku: [] as Array<{ text: string; at: number }>,
  lastOcrLines: new Set<string>(),
  lastOcrNorm: [] as string[],
  recentTranscripts: [] as Array<{ key: string; at: number }>,
  recentOcrKeys: [] as Array<{ key: string; at: number }>,
  sceneText: '',
  muteUntil: 0,
  replyInFlight: false,
  lastFlushAt: 0,
  asrChild: null as ChildProcess | null,
  asrSession: null as SenseVoiceSession | null,
  /** SenseVoice 识别器底座：只在真有流要听时才加载（不开播不占内存） */
  asrRoot: null as SenseVoiceSession | null,
  /** 每次启停 ASR 自增；旧的一轮等待循环看到对不上就退出 */
  asrRunId: 0,
  // 抖音语音：和 B 站各跑一路，共用识别器，回复只冒气泡
  dyAsrChild: null as ChildProcess | null,
  dyAsrSession: null as SenseVoiceSession | null,
  dyStreamUrl: '',
  lastAudioAt: 0,
  lastTranscriptAt: 0,
  /** 鱼鱼上次开口（回复/关心）的时间，空闲关心用 */
  lastTalkAt: 0,
};

let readerHandle: RoomReader | null = null;
let watchTimer: ReturnType<typeof setInterval> | null = null;
/** 抖音帧计数（Task 3 只看帧在不在流，Task 4 接解码） */
let dyFrameCount = 0;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------- 基础判定

/** 把占位的「主播」换成主播真实昵称（拿不到就返回空 = 不带 @） */
function resolveAtName(name: string): string {
  const n = String(name ?? '').trim();
  if (!n) return '';
  if (n === '主播') return state.streamerName || '';
  if (n === '匿名' || n === '测试观众') return n;
  return n;
}
/** OCR 文本归一化：去掉空格/标点/符号，小写，用于比较（OCR 每次会抖一两个字） */
/** 一行 OCR 是不是有价值的文字：要有像样的汉字（≥3），或一段连续的字母/数字（≥4） */
function meaningfulOcrLine(line: string): boolean {
  const t = String(line ?? '').replace(/\s+/g, '');
  if (t.length < 4) return false;
  const cjk = (t.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk >= 3) {
    const good = (t.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
    return good / t.length >= 0.5;
  }
  return /[A-Za-z0-9]{4,}/.test(t); // 0傘人0 这类数字符号碎片直接丢
}
function ocrNorm(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** 两个 OCR 行是不是「同一行」（允许少量识别误差） */
function ocrSimilar(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length >= 4 && long.includes(short)) return true;
  if (short.length < 2) return false;
  // 编辑距离：允许 45% 误差（OCR 抖字比较多）
  const dist = editDistance(short, long);
  if (dist / long.length <= 0.45) return true;
  // 汉字/字符集合重合度：排球冠军赛 vs 求军赛 这种
  const setA = new Set(short);
  let hit = 0;
  for (const ch of long) if (setA.has(ch)) hit += 1;
  return hit / long.length >= 0.6;
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
function norm(text: string): string {
  return text.replace(/[\s，。！？、；：,.!?~～]/g, '').toLowerCase();
}

const recentDm: Array<{ who: string; text: string; at: number; atName: string }> = [];

/** 面板用：最近收到的弹幕（含 @ 目标） */
export function recentDanmakuList(): typeof recentDm {
  return recentDm.slice(-12);
}


/**
 * 模拟一条弹幕：只跑「识别 + 模型」，不发出去。
 * 用来验证 @ 检测和 API 连接，不用真的在直播间打字。
 */
async function simulateMention(text: string): Promise<{ named: boolean; reply: string; model?: string; baseUrl?: string; error?: string }> {
  const named = mentioned(text);
  if (!named) return { named: false, reply: '', model: cfg.model.model, baseUrl: cfg.model.baseUrl };
  try {
    const raw = await requestFastReply(
      {
        baseUrl: cfg.model.baseUrl,
        apiKey: cfg.model.apiKey,
        model: cfg.model.model,
        reasoningEffort: cfg.model.reasoningEffort,
        maxTokens: cfg.model.maxTokens,
        timeoutMs: cfg.model.timeoutMs,
        aliases: cfg.aliases,
        selfName: state.selfName,
        extraContext: (() => {
          const mem = memoryBlock([{ who: '测试观众', text }]);
          if (mem) log('[memory] 测试带上记忆', { 字数: mem.length, 预览: mem.slice(0, 60) });
          return [sceneBlock(), cfg.prompt?.extra ?? '', mem].filter(Boolean).join('\n');
        })(),
        promptSystem: cfg.prompt?.system ?? '',
        replyStreamer: cfg.streamerIsUser === true,
      },
      [{ who: '测试观众', text, at: Date.now() }],
    );
    return { named: true, reply: raw || '（模型选择不回）', model: cfg.model.model, baseUrl: cfg.model.baseUrl };
  } catch (error) {
    return { named: true, reply: '', model: cfg.model.model, baseUrl: cfg.model.baseUrl, error: error instanceof Error ? error.message : String(error) };
  }
}

function mentioned(text: string): boolean {
  if (!text) return false;
  for (const alias of cfg.aliases) {
    if (alias && text.includes(alias)) return true;
  }
  if (state.selfName && text.includes(state.selfName)) return true;
  return false;
}

/** 还要等多久才能再发一条；0 = 现在就能发。 */
function holdMs(now: number, isMention: boolean): number {
  let wait = 0;
  const gap = isMention ? cfg.mentionMinIntervalMs : cfg.minIntervalMs;
  if (state.lastSendAt > 0) {
    const left = state.lastSendAt + gap - now;
    if (left > 0) wait = left;
  }
  if (!isMention && cfg.maxPerMinute > 0) {
    const inMinute = state.sentAt.filter((at) => at > now - MINUTE_MS).length;
    if (inMinute >= cfg.maxPerMinute) wait = Math.max(wait, MINUTE_MS - (now % MINUTE_MS) + 500);
  }
  return wait;
}

// ---------------------------------------------------------------- 发送

async function send(text: string, isMention: boolean): Promise<boolean> {
  const now = Date.now();
  if (state.muteUntil > now) {
    log('[send] 静默中，跳过', { leftMin: Math.ceil((state.muteUntil - now) / MINUTE_MS) });
    return false;
  }
  if (state.lastSendAt > 0 && now - state.lastSendAt < HOUR_MS) {
    state.sentAt = state.sentAt.filter((at) => at > now - HOUR_MS);
  }
  const cutoff = now - cfg.dedupeWindowMin * MINUTE_MS;
  state.recentTexts = state.recentTexts.filter((item) => item.at > cutoff);
  if (cfg.dedupeWindowMin > 0 && state.recentTexts.some((item) => norm(item.text) === norm(text))) {
    log('[send] 和之前重复，跳过', { text });
    return false;
  }

  if (cfg.dryRun) {
    log('[dryRun] 不真的发，只打印：' + text);
    return true;
  }
  let cookies;
  try {
    cookies = await loadBiliCookies(cfg.cookieFile);
  } catch (error) {
    warn('[send] 读 cookie 失败', { err: String(error) });
    return false;
  }
  const result = await sendLiveDanmaku({
    roomId: cfg.roomId,
    text,
    cookies,
    maxChars: cfg.maxChars,
  });
  if (!result.ok) {
    warn('[send] 发送失败', { detail: result.detail, text });
    return false;
  }
  state.lastSendAt = Date.now();
  if (!isMention) state.sentAt.push(state.lastSendAt);
  state.recentTexts.push({ text, at: Date.now() });
  noteSend(text);
  petSay(text);
  log(`[send] 已发送：${text}`);
  return true;
}

// ---------------------------------------------------------------- 生成 + 校验

/** 拼提示词里的「画面文字」，让回复能接上直播画面。 */
/** 从弹幕里抽几个像样的关键词（人名/游戏名/话题词），用来翻历史记忆 */
function extractKeywords(text: string): string[] {
  const raw = String(text ?? '').replace(/@\S+/g, ' ');
  const runs = raw.match(/[\u4e00-\u9fff]{2,}|[A-Za-z]{3,}/g) ?? [];
  const stop = new Set([
    '什么', '这个', '那个', '我们', '你们', '他们', '自己', '就是', '不是', '可以', '没有', '怎么', '为什么',
    '但是', '因为', '所以', '然后', '还是', '已经', '一个', '一下', '知道', '觉得', '现在', '时候', '这样',
    '那样', '如果', '是不是', '有没有', '真的', '好像', '应该', '可能', '今天', '明天', '昨天', '主播', '弹幕',
    '出了', '了吗', '那个', '这个',
  ]);
  const out: string[] = [];
  const add = (w: string) => {
    if (w.length < 2 || stop.has(w) || out.includes(w)) return;
    out.push(w);
  };
  for (const run of runs) {
    // 整段最长 6 字，太长的就取 2 字切片（中文常见词大多是 2 字）
    if (/^[A-Za-z]+$/.test(run)) add(run);
    else if (run.length <= 6) add(run);
    for (let i = 0; i + 1 < run.length && out.length < 20; i += 1) add(run.slice(i, i + 2));
  }
  return out.slice(0, 12);
}

/** 拼「观众记忆」：最近说过的话 + 关键词命中的历史发言 */
function memoryBlock(items: Array<{ who: string; text: string }>): string {
  try {
    const parts: string[] = [];
    const streamerWho = state.streamerName || '主播';
    // A. 被回复的人最近说过什么
    const names = [...new Set(items.map((it) => it.who))]
      .filter((n) => n && n !== '匿名' && n !== '测试观众' && n !== streamerWho && n !== '主播' && !n.includes('***'))
      .slice(0, 3);
    for (const who of names) {
      const lines = recentUserLines(cfg.dataDir, who, 3);
      if (lines.length) parts.push(`【${who} 之前说过】\n${lines.map((l) => '- ' + l).join('\n')}`);
    }
    // B. 关键词在历史记忆里搜
    const words = extractKeywords(items.map((it) => it.text).join(' '));
    if (words.length) {
      const hits = searchUserMemory(cfg.dataDir, words, 4);
      if (hits.length) parts.push('【相关的历史发言】\n' + hits.map((h) => `- ${h.uname}：${h.text}`).join('\n'));
    }
    return parts.join('\n').slice(0, 700);
  } catch {
    return '';
  }
}
function sceneBlock(): string {
  return state.sceneText ? `\n直播画面里 OCR 到的文字：${state.sceneText}` : '';
}

/**
 * 生成并发送一条回复。
 * mentionName 非空 = 有人在叫鱼鱼（回复要用 @ 形式）。
 */
async function reply(items: BatchItem[], mentionName = ''): Promise<void> {
  const now = Date.now();
  if (state.muteUntil > now) {
    log('[reply] 静默中，不回');
    return;
  }
  // 只回真实观众：主播的语音转写、标了背景音乐的都不回。
  // 「主播就是主人」时，主播说的话按主人处理，也要回。
  const streamerWho = state.streamerName || '主播';
  const candidates = items.filter((it) => {
    if (it.bgm) return false;
    if (cfg.streamerIsUser && it.who === streamerWho) return true;
    return it.who !== streamerWho && it.who !== '主播';
  });
  const isMention = mentionName !== '';
  if (!isMention && !candidates.length) {
    log('[reply] 这批只有主播/背景音乐，不回');
    return;
  }
  if (state.replyInFlight) {
    log('[reply] 上一条还在生成，跳过');
    return;
  }
  state.replyInFlight = true;
  try {
    const pool = isMention ? items : candidates;
    const memory = memoryBlock(pool);
    if (memory) log('[memory] 回复带上观众记忆', { 字数: memory.length });
    const raw = await requestFastReply(
      {
        baseUrl: cfg.model.baseUrl,
        apiKey: cfg.model.apiKey,
        model: cfg.model.model,
        reasoningEffort: cfg.model.reasoningEffort,
        maxTokens: cfg.model.maxTokens,
        timeoutMs: cfg.model.timeoutMs,
        aliases: cfg.aliases,
        selfName: state.selfName,
        extraContext: [sceneBlock(), cfg.prompt?.extra ?? '', memory].filter(Boolean).join('\n'),
        promptSystem: cfg.prompt?.system ?? '',
        replyStreamer: cfg.streamerIsUser === true,
      },
      pool.map((it) => ({ who: it.who, text: it.text })),
    );
    if (!raw) {
      log('[reply] 模型选择不回');
      return;
    }

    let text = raw.replace(/^@\S+\s*/, '').trim();
    text = text.replace(/^鱼鱼(回复|说|答)?[：:]?\s*/, '');
    const who = pool[pool.length - 1]?.who || '主播';
    const names = new Set(pool.map((it) => it.who));
    const head = /^([^：:]{1,20})[：:]\s*(.*)$/.exec(text);
    const headOk = head !== null && names.has(head[1].trim());
    const headName = headOk ? head[1].trim() : who;
    const content = (headOk ? head[2] : text).replace(/^[^：:]{1,20}[：:]\s*/, '').trim();
    if (!content) return;

    // 只有「被叫 / 被 @」才带 @；普通发言（包括主播的）一律不 @。
    // 主播在配置的 ownerNames 里也可能有，所以要先把「这是主播」判掉。
    const headIsStreamer = headName === streamerWho
      || (state.streamerName !== '' && headName === state.streamerName)
      || headName === '主播';
    if (isMention) {
      // @ 的是主播本人时，用主播真实昵称（别写死成「主播」）
      const atName = resolveAtName(mentionName);
      text = atName ? `@${atName} ${content}` : content;
    } else if (headIsStreamer) {
      // 主播普通发言：不 @
      text = content;
    } else if (cfg.ownerNames.some((name) => name === headName || (name.length >= 2 && headName.includes(name)))) {
      // 主人（配置里填的昵称，且不是主播）：保持 @，方便看清在回谁
      text = `@${resolveAtName(headName)} ${content}`;
    } else {
      text = content;
    }
    text = text.replace(/\s+/g, ' ').trim().slice(0, cfg.maxChars);

    // 等间隔（被叫只隔 2 秒，普通批量可能刚被别的通道占用）。
    const wait = holdMs(Date.now(), isMention);
    if (wait > 0) {
      if (wait > 20_000) {
        log('[reply] 间隔太久，丢掉这条', { waitMs: wait });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, wait + 100));
    }
    // 平台分流：B 站走发送（内部会冒气泡），抖音只冒气泡。
    // 同一批里只要掺了抖音的，整批只冒气泡 —— 抖音的回复绝不进 B 站。
    const batchPlatform = items.some((it) => platformOf(it) === 'douyin') ? 'douyin' : platformOf(items[0]);
    emitReply(text, batchPlatform, {
      send: (t) => { void send(t, isMention); },
      bubble: (t) => {
        log('[reply] 抖音回复只冒气泡（不发 B 站）', { text: t.slice(0, 40) });
        petSay(t);
      },
    });
    state.lastTalkAt = Date.now();
  } catch (error) {
    warn('[reply] 生成失败', { err: String(error) });
  } finally {
    state.replyInFlight = false;
  }
}

// ---------------------------------------------------------------- 空闲关心

/** 太久没人说话时，鱼鱼主动说的几句（随机挑一句） */
const CARE_LINES = [
  '好安静呀，大家都去哪了',
  '有人吗？鱼鱼在这里呢',
  '好久没人说话了，是不是都在忙',
  '主播还在播吗？鱼鱼陪你聊聊天呀',
  '这么安静…是不是都睡着了',
  '鱼鱼有点想大家了',
  '呐呐，理理鱼鱼嘛',
];

let idleCareTimer: ReturnType<typeof setInterval> | null = null;

function startIdleCare(): void {
  state.lastTalkAt = Date.now();
  if (idleCareTimer) return;
  idleCareTimer = setInterval(() => {
    try {
      if (!cfg.idleCare?.enabled) return;
      const minutes = Math.max(1, Number(cfg.idleCare.minutes) || 10);
      // 直播间还连着才关心（B 站弹幕 / 语音 / 抖音开着）
      const live = state.reading || ui.listening || cfg.douyin?.enabled === true;
      if (!live) return;
      if (!state.lastTalkAt) state.lastTalkAt = Date.now();
      if (Date.now() - state.lastTalkAt < minutes * 60_000) return;
      state.lastTalkAt = Date.now();
      const line = CARE_LINES[Math.floor(Math.random() * CARE_LINES.length)];
      log('[care] 太久没人说话，主动关心一句', { text: line });
      petSay(line);
      // 通过 SSE 让语音播报也念（悬浮层会忽略 care，不进列表）
      publishDanmaku({ platform: 'bili', kind: 'care', who: state.selfName || '鱼鱼', text: line, at: Date.now() });
    } catch {
      // 忽略
    }
  }, 30_000);
  idleCareTimer.unref?.();
}

// ---------------------------------------------------------------- 批量
// B 站和抖音各自一个批次：队列、计时器、投递都分开，互相不掺。

type BatchPlatform = 'bili' | 'douyin';
interface BatchSlot {
  items: BatchItem[];
  timer: ReturnType<typeof setTimeout> | null;
  startedAt: number;
}
const batches: Record<BatchPlatform, BatchSlot> = {
  bili: { items: [], timer: null, startedAt: 0 },
  douyin: { items: [], timer: null, startedAt: 0 },
};

function batchLength(): number {
  return batches.bili.items.length + batches.douyin.items.length;
}

function scheduleBatch(platform: BatchPlatform): void {
  const slot = batches[platform];
  if (slot.timer) return;
  const intervalMs = Math.max(5_000, cfg.batchIntervalSec * 1000);
  slot.timer = setTimeout(() => {
    slot.timer = null;
    void flushBatch(platform);
  }, intervalMs);
  slot.timer.unref?.();
}

function enqueue(item: BatchItem): void {
  const now = Date.now();
  const platform = platformOf(item);
  const slot = batches[platform];
  if (!slot.startedAt) slot.startedAt = now;
  slot.items.push(item);
  if (slot.items.length > 30) slot.items.splice(0, slot.items.length - 30);
  ui.batchLength = batchLength();
  if (slot.items.length >= cfg.batchMaxItems) {
    void flushBatch(platform);
    return;
  }
  scheduleBatch(platform);
}

async function flushBatch(platform: BatchPlatform, force = false): Promise<void> {
  const slot = batches[platform];
  if (!slot.items.length) {
    slot.startedAt = 0;
    return;
  }
  const now = Date.now();
  if (!force) {
    const wait = holdMs(now, false);
    if (wait > 0) {
      if (slot.timer) clearTimeout(slot.timer);
      slot.timer = setTimeout(() => {
        slot.timer = null;
        void flushBatch(platform);
      }, Math.min(wait, 10 * MINUTE_MS));
      slot.timer.unref?.();
      return;
    }
  }
  if (slot.timer) {
    clearTimeout(slot.timer);
    slot.timer = null;
  }
  // 另一批正在生成回复：稍等一下再投，别把这一批吞了
  if (state.replyInFlight) {
    slot.timer = setTimeout(() => {
      slot.timer = null;
      void flushBatch(platform);
    }, 1_500);
    slot.timer.unref?.();
    return;
  }
  // 批次内同名同文只留一条
  const seenItem = new Set<string>();
  const items = slot.items.filter((it) => {
    const k = `${it.who}|${ocrNorm(it.text)}`;
    if (seenItem.has(k)) return false;
    seenItem.add(k);
    return true;
  });
  slot.items = [];
  slot.startedAt = 0;
  ui.batchLength = batchLength();
  state.lastFlushAt = now;
  log(`[batch] 投递 ${items.length} 条`, { platform, items: items.map((i) => `${i.who}：${i.text}`) });
  await reply(items);
}

// ---------------------------------------------------------------- 事件入口

/**
 * 这条弹幕是不是鱼鱼自己发的。
 * 直播间会把观众昵称打码（小明 → 小***），所以不能只比昵称：
 *   1) uid 一致
 *   2) 昵称完全一致
 *   3) 昵称被打码且打码前缀对得上自己的昵称（小*** ↔ 小明）
 *   4) 正文和最近 5 分钟发出去的话一模一样（最可靠，兜住改名/打码/uid 缺失）
 */
function isOwnDanmaku(item: DanmakuItem, now: number): boolean {
  if (state.selfUid !== '' && item.uid !== undefined && String(item.uid) === state.selfUid) return true;
  const uname = String(item.uname ?? '');
  const selfName = String(state.selfName ?? '');
  if (selfName && uname === selfName) return true;
  if (selfName && uname.includes('*')) {
    const head = uname.split('*')[0].trim();
    if (head && selfName.startsWith(head)) return true;
  }
  const mine = norm(item.text);
  if (mine && state.recentTexts.some((t) => now - t.at < 5 * 60_000 && norm(t.text) === mine)) return true;
  return false;
}
/**
 * 老板问好的发送出口 —— 按平台分流：
 * B 站发出去，抖音只冒气泡（绝不把抖音观众的问好发进 B 站直播间）。
 */
function greetDeps(platform: string) {
  return {
    cfg,
    selfName: () => state.selfName,
    generate: async (uname: string) =>
      requestFastReply(
        {
          baseUrl: cfg.model.baseUrl,
          apiKey: cfg.model.apiKey,
          model: cfg.model.model,
          reasoningEffort: cfg.model.reasoningEffort,
          maxTokens: Math.min(60, cfg.model.maxTokens),
          timeoutMs: cfg.model.timeoutMs,
          aliases: cfg.aliases,
          selfName: state.selfName,
          promptSystem: GREET_PROMPT,
        },
        [{ who: uname, text: '（老板刚进直播间）' }],
      ),
    send: async (text: string) => {
      emitReply(text, platformOf({ platform }), {
        send: (t) => { void send(t, true); },
        bubble: (t) => {
          log('[greet] 问好只冒气泡（不发 B 站）', { text: t.slice(0, 40) });
          petSay(t);
        },
      });
    },
  };
}

function onDanmaku(item: DanmakuItem): void {
  const now = Date.now();
  // 悬浮层广播：所有弹幕都送一份（含自己发的），不管后面回复流程怎么走
  publishDanmaku({ platform: 'bili', kind: 'chat', who: item.uname || '匿名', text: item.text, at: now, medalLevel: item.medalLevel, uid: String(item.uid ?? '') });
  const isSelf = isOwnDanmaku(item, now);
  if (isSelf) return;

  state.recentDanmaku.push({ text: item.text, at: now });
  if (state.recentDanmaku.length > 200) state.recentDanmaku.shift();
  recentDm.push({ who: item.uname || '匿名', text: item.text, at: now, atName: item.atName || '' });
  if (recentDm.length > 30) recentDm.shift();
  log('[dm] 收到弹幕', { who: item.uname, text: String(item.text).slice(0, 40), at: item.atName || '' });
  try {
    appendUserMessage(cfg.dataDir, item.uname, String(item.uid ?? ''), item.text, now);
  } catch {
    // 记不进去不影响主流程
  }

  // 闭嘴指令：必须带鱼鱼的名字才算（避免主播在对观众说闭嘴）。
  if (/闭嘴|别吵|安静点|安静一下|shut\s*up/i.test(item.text)
    && (/鱼|电子/.test(item.text) || mentioned(item.text))) {
    const minutes = 10;
    state.muteUntil = now + minutes * MINUTE_MS;
    ui.muteUntil = state.muteUntil;
    log('[mute] 被要求闭嘴，静默中', { minutes });
    return;
  }

  // 老板来了 → 先问好（每人每天一次，12:00 刷新）
  if (isGreetUser(cfg, item.uname || '')) {
    void greetBoss(greetDeps('bili'), item.uname || '').then((handled) => {
      if (!handled) enqueue({ who: item.uname || '匿名', text: item.text, at: now, platform: 'bili' });
    });
    return;
  }

  if (mentioned(item.text) || (item.atName ? mentioned(item.atName) : false)) {
    log('[danmaku] 叫鱼鱼', { uname: item.uname, text: item.text });
    void reply([{ who: item.uname || '匿名', text: item.text, at: now }], item.uname || '匿名');
    return;
  }
  enqueue({ who: item.uname || '匿名', text: item.text, at: now });
}

/** 同一句转写是不是刚出现过（90 秒内，允许少量误差） */
function transcriptIsDuplicate(text: string): boolean {
  const now = Date.now();
  const key = ocrNorm(text);
  state.recentTranscripts = state.recentTranscripts.filter((x) => now - x.at < 90_000);
  if (state.recentTranscripts.some((x) => ocrSimilar(key, x.key))) return true;
  state.recentTranscripts.push({ key, at: now });
  return false;
}

/** 主播是不是在念鱼鱼刚发出去的弹幕（ASR 回声：把自己发的话又转回来了） */
function isEchoOfOwnSend(text: string): boolean {
  const now = Date.now();
  const key = ocrNorm(text);
  if (key.length < 6) return false;
  return state.recentTexts.some((t) => now - t.at < 5 * 60_000 && ocrSimilar(key, ocrNorm(t.text)));
}

/** 「一二沐说……」= 主播在引用鱼鱼的话，不是在叫鱼鱼 */
function isQuotePattern(text: string): boolean {
  const suffix = '\\s*(说|讲道|念到|念)';
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (cfg.aliases.some((a) => a && new RegExp(esc(a) + suffix).test(text))) return true;
  return Boolean(state.selfName && new RegExp(esc(state.selfName) + suffix).test(text));
}

function onTranscript(raw: string, event: string, platform: 'bili' | 'douyin' = 'bili'): void {
  const text = raw.trim();
  if (!text) return;
  if (transcriptIsDuplicate(text)) return; // 同一句被转写两遍，跳过
  const bgm = /bgm|music/i.test(event);
  const hasPunct = /[，。！？、；：,.!?]/.test(text);
  if (bgm && text.length <= 6 && !hasPunct) return; // 短促的 BGM 碎片
  state.lastTranscriptAt = Date.now();

  // 主播在念鱼鱼发出去的弹幕 → 别接茬，不然就自己跟自己聊起来了
  if (isEchoOfOwnSend(text)) {
    log('[asr] 是回声（主播念鱼鱼发的话），跳过', { text: text.slice(0, 40) });
    return;
  }

  if (mentioned(text)) {
    if (isQuotePattern(text)) {
      log('[asr] 主播在引用鱼鱼的话，不当成呼叫', { text: text.slice(0, 40) });
      enqueue({ who: state.streamerName || '主播', text, at: Date.now(), bgm, platform });
      return;
    }
    log('[asr] 主播叫鱼鱼', { text });
    void reply([{ who: state.streamerName || '主播', text, at: Date.now(), bgm, platform }], state.streamerName || '主播');
    return;
  }
  enqueue({ who: state.streamerName || '主播', text, at: Date.now(), bgm, platform });
}

// ---------------------------------------------------------------- 启动

/** 语音识别模型底座。第一次真的拿到流要听时才加载 —— 不开播不占这 239MB。 */
async function ensureAsrRoot(): Promise<SenseVoiceSession | null> {
  if (state.asrRoot) return state.asrRoot;
  const { session, error } = await createSenseVoiceSession(cfg.asrModelDir, () => {}, 0, true);
  if (!session) {
    warn('[asr] 不可用，跳过语音识别', { err: error });
    return null;
  }
  state.asrRoot = session;
  return session;
}

async function startAsr(): Promise<void> {
  const runId = ++state.asrRunId;
  // 没开播时拿不到流：不要放弃，每 15 秒再试一次（开播后会自动接上）
  // 流拿到之前不加载模型、不占内存。
  let streamUrl = '';
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (runId !== state.asrRunId) return;
    try {
      const info = await fetchStreamUrl(cfg.roomId);
      if (info?.url) {
        streamUrl = info.url;
        break;
      }
    } catch (err) {
      if (attempt === 0) warn('[asr] 还没拉到直播流，等开播（每 15 秒重试）', { err: String(err) });
    }
    await new Promise((r) => setTimeout(r, 15_000));
  }
  if (runId !== state.asrRunId) return;
  if (!streamUrl) {
    warn('[asr] 一直没拉到直播流，语音识别跳过');
    return;
  }
  const root = await ensureAsrRoot();
  if (!root || runId !== state.asrRunId) return;
  // 每条流一个独立 VAD 会话，共用同一个识别器（模型只加载一次）
  const session = root.fork(() => {}, 0, true);
  state.asrSession = session;
  ui.listening = true;
  const attach = (url: string) => {
    let child: ChildProcess | null = null;
    child = startFfmpeg(
      cfg.ffmpegPath,
      url,
      (chunk) => {
        state.lastAudioAt = Date.now();
        void session.push(chunk).then((result) => {
          if (result?.text) onTranscript(result.text, result.event);
        }).catch(() => {});
      },
      (code) => {
        if (state.asrChild !== child) return;
        warn('[asr] ffmpeg 退出，5 秒后重连', { code });
        ui.listening = false;
        state.asrChild = null;
        setTimeout(() => {
          if (!cfg.autoListen || runId !== state.asrRunId) return;
          void fetchStreamUrl(cfg.roomId).then((next) => attach(next.url)).catch(() => {});
        }, 5_000).unref?.();
      },
      () => {},
    );
    state.asrChild = child;
    state.lastAudioAt = Date.now();
    log('[asr] 已开始监听');
  };
  attach(streamUrl);
}

/** 抖音语音会话：和 B 站共用同一个识别器（不重复加载模型）。 */
async function ensureDyAsrSession(): Promise<SenseVoiceSession | null> {
  if (state.dyAsrSession) return state.dyAsrSession;
  const root = await ensureAsrRoot();
  if (!root) return null;
  state.dyAsrSession = root.fork(() => {}, 0, true);
  return state.dyAsrSession;
}

/** 同一条流换 CDN 节点/签名时只更新地址，不重启 ffmpeg。 */
function dyStreamPath(url: string): string {
  try {
    const p = new URL(url).pathname;
    // stream-408841437779329897_or4.flv / _hd.flv 是同一路流的两种音质
    const m = p.match(/stream-\d+/);
    return m ? m[0] : p;
  } catch {
    return url;
  }
}

let dyAsrAttaching = false;

/** 抖音语音：ffmpeg 拉 flv → 16k PCM → SenseVoice → onTranscript(platform=douyin)。 */
async function attachDouyinAsr(url: string): Promise<void> {
  if (!cfg.autoListen || !url) return;
  if (dyAsrAttaching) return;
  dyAsrAttaching = true;
  try { state.dyAsrChild?.kill(); } catch { /* 忽略 */ }
  state.dyAsrChild = null;
  try {
    const session = await ensureDyAsrSession();
    if (!session) return;
    const child = startFfmpeg(
      cfg.ffmpegPath,
      url,
      (chunk) => {
        state.lastAudioAt = Date.now();
        void session.push(chunk).then((result) => {
          if (result?.text) onTranscript(result.text, result.event, 'douyin');
        }).catch(() => {});
      },
      (code) => {
        // 被我们主动 kill 掉的旧进程不参与重连，避免把新进程顶掉
        if (state.dyAsrChild !== child) return;
        warn('[dy-asr] ffmpeg 退出，5 秒后重连', { code });
        state.dyAsrChild = null;
        if (!cfg.autoListen || !state.dyStreamUrl) return;
        setTimeout(() => {
          if (cfg.autoListen && state.dyStreamUrl) void attachDouyinAsr(state.dyStreamUrl);
        }, 5_000).unref?.();
      },
    );
    state.dyAsrChild = child;
    log('[dy-asr] 已开始监听抖音语音');
  } finally {
    dyAsrAttaching = false;
  }
  // 起的过程中地址又变了 → 用最新的再起一次
  if (state.dyStreamUrl && state.dyStreamUrl !== url) void attachDouyinAsr(state.dyStreamUrl);
}

/** 抖音采集窗拿到音频流地址后调用（地址变了才重连）。 */
function onDouyinStream(url: string): void {
  const u = String(url ?? '').trim();
  if (!u) return;
  const path = dyStreamPath(u);
  const prev = state.dyStreamUrl ? dyStreamPath(state.dyStreamUrl) : '';
  state.dyStreamUrl = u;
  if (!cfg.autoListen) return;
  // 同一条流（只换了 CDN 节点/签名）不重复起
  if (path === prev && (state.dyAsrChild || dyAsrAttaching)) return;
  log('[dy-asr] 拿到抖音音频流', { path });
  void attachDouyinAsr(u);
}

async function startWatch(): Promise<void> {
  if (cfg.watchIntervalSec <= 0) return;
  const tick = async () => {
    try {
      const info = await fetchStreamUrl(cfg.roomId);
      const jpeg = await grabFrame(cfg.ffmpegPath, info.url);
      if (!jpeg) return;
      let lines: string[] = [];
      if (cfg.visionApi) {
        lines = await visionOcr(jpeg, cfg).catch(() => []);
        if (lines.length) log('[vision] 用 API 识别到 ' + lines.length + ' 行');
      }
      if (!lines.length) lines = await ocrFrame(jpeg);
      if (!lines.length) {
        log('[frame] OCR 没读到文字');
        return;
      }
      // 先丢掉噪音行（符号碎片）——不然每帧都「有新增」，去重永远不生效
      lines = lines.filter(meaningfulOcrLine);
      if (!lines.length) {
        log('[frame] OCR 只读到噪音，忽略');
        return;
      }
      // 帧内去重（OCR 有时同一行出两遍）
      const seen = new Set<string>();
      const uniq: string[] = [];
      for (const line of lines) {
        const key = ocrNorm(line);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        uniq.push(line);
      }
      // 跨帧去重：和上一帧比，允许识别误差（排球冠军赛 ≈ 排球军赛 ≈ 排球冠军寨）
      // 最近 10 分钟看过的行都算「见过」，避免同一块界面文字每帧都当新的
      const nowKey = Date.now();
      const OcrSeenMs = 10 * 60_000;
      state.recentOcrKeys = (state.recentOcrKeys ?? []).filter((x) => nowKey - x.at < OcrSeenMs);
      // 只有「上一帧也有、且这 10 分钟没出现过」的行才算真的新增。
      // OCR 每帧都会读出一些一次性的乱码，不稳住就不能当成新内容。
      const prevFrame = new Set(state.lastOcrNorm ?? []);
      const fresh = uniq.filter((line) => {
        const key = ocrNorm(line);
        if (state.recentOcrKeys.some((x) => ocrSimilar(key, x.key))) return false;
        const wasInPrev = [...prevFrame].some((p) => ocrSimilar(key, p));
        if (!wasInPrev) return false;
        state.recentOcrKeys.push({ key, at: nowKey });
        return true;
      });
      state.lastOcrLines = new Set(uniq);
      state.lastOcrNorm = uniq.map(ocrNorm);
      // 不管有没有「新增」，画面文字都要更新（模型回复时要看到当前画面）
      // 太碎的行（0傘人0 这类）不进上下文，免得模型对着乱码自言自语
      state.sceneText = uniq.filter((l) => ocrNorm(l).length >= 5).join(' / ').slice(0, 300);
      ui.frameCount += 1;
      ui.lastFrameAt = Date.now();
      ui.lastSceneText = state.sceneText;
      ui.watching = true;
      if (!fresh.length) {
        log('[frame] 画面文字没变化');
        return;
      }
      log('[frame] 画面文字已更新', { 新增: fresh.join(' / ').slice(0, 120) });
    } catch (error) {
      warn('[frame] 抓帧/OCR 失败', { err: String(error) });
    }
  };
  await tick();
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = setInterval(() => void tick(), Math.max(30, cfg.watchIntervalSec) * 1000);
  watchTimer.unref?.();
}


// ---------- QQ 语音：SILK/WAV → 16k PCM → 文字 ----------
let qqAsrSession: SenseVoiceSession | null = null;

/** 用 ffmpeg 把任意音频转 16k 单声道 s16le。 */
function ffmpegToPcm(bytes: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg 退出码 ' + code))));
    child.stdin.end(bytes);
  });
}

/** SILK 或其它格式 → 16k PCM。 */
async function qqAudioToPcm(bytes: Buffer): Promise<Buffer> {
  if (isSilk(bytes)) {
    const result = await silkDecode(bytes, 16000);
    return Buffer.from(result.data);
  }
  return ffmpegToPcm(bytes);
}

/** 一段 PCM 转文字（末尾补静音，让 VAD 收尾）。 */
async function transcribeClip(pcm: Buffer): Promise<string> {
  if (!qqAsrSession) {
    const { session, error } = await createSenseVoiceSession(cfg.asrModelDir, () => {}, 0, true);
    if (!session) {
      warn('[qq] 语音识别不可用', { err: error });
      return '';
    }
    qqAsrSession = session;
  }
  const silence = Buffer.alloc(16_000 * 2 * 0.5); // 0.5 秒静音
  const result = await qqAsrSession.push(Buffer.concat([pcm, silence]));
  return result?.text ? result.text : '';
}

async function startRoomServices(): Promise<void> {
  await startWatch().catch((error) => warn('[frame] 启动失败', { err: String(error) }));
  if (cfg.autoListen) {
    // 不 await：B 站没开播时 startAsr 会等 30 分钟，不能拖住弹幕读取
    void startAsr().catch((error) => warn('[asr] 启动失败', { err: String(error) }));
  }
  // 抖音语音：之前已经拿到流地址、且抖音连接还开着，就把它这一路也拉起来
  if (cfg.autoListen && cfg.douyin?.enabled && state.dyStreamUrl) {
    void attachDouyinAsr(state.dyStreamUrl);
  } else if (!cfg.douyin?.enabled) {
    state.dyStreamUrl = '';
  }
  readerHandle = await startRoomReader({
    roomId: cfg.roomId,
    // 带登录态连：能拿到观众完整昵称和真实 uid（匿名连会被 B 站打码成「某***」+ uid=0）。
    // 没登录就退回匿名（收得到弹幕，只是名字打码）。
    sessdata: (await loadBiliCookies(cfg.cookieFile).catch(() => null))?.sessdata ?? '',
    onDanmaku,
    onEnter: (item) => {
      publishDanmaku({
        platform: 'bili',
        kind: 'enter',
        who: item.uname || '匿名',
        text: '进入直播间',
        at: Date.now(),
      });
    },
    onGift: (item) => {
      if (process.env.DUMP_GIFT === '1') log('[dump-gift] 解析成功→feed', { who: item.uname, text: item.text, gift: item.gift });
      publishDanmaku({
        platform: 'bili',
        kind: 'gift',
        who: item.uname || '匿名',
        text: item.text,
        at: Date.now(),
        uid: String(item.uid ?? ''),
        gift: item.gift,
      });
    },
    log: {
      debug: () => {},
      info: (m: string, d?: unknown) => log('[reader] ' + m, d),
      warn: (m: string, d?: unknown) => warn('[reader] ' + m, d),
      error: (m: string, d?: unknown) => warn('[reader] ' + m, d),
    } as never,
  });
  const ok = readerHandle !== null;
  state.reading = ok;
  ui.reading = ok;
  return;
}

/** 停掉当前房间的所有服务（切房 / 退出用）。 */
async function stopRoomServices(): Promise<void> {
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
  try {
    state.asrChild?.kill();
  } catch {
    // 忽略
  }
  state.asrChild = null;
  state.asrSession = null;
  state.asrRoot = null;
  state.asrRunId += 1;
  try {
    state.dyAsrChild?.kill();
  } catch {
    // 忽略
  }
  state.dyAsrChild = null;
  state.dyAsrSession = null;
  ui.listening = false;
  try {
    await readerHandle?.stop();
  } catch {
    // 忽略
  }
  readerHandle = null;
  state.reading = false;
  ui.reading = false;
  for (const p of ['bili', 'douyin'] as BatchPlatform[]) {
    batches[p].items = [];
    batches[p].startedAt = 0;
    if (batches[p].timer) {
      clearTimeout(batches[p].timer);
      batches[p].timer = null;
    }
  }
  ui.batchLength = 0;
  state.lastOcrLines = new Set();
  state.lastOcrNorm = [];
  state.sceneText = '';
  ui.lastSceneText = '';
  ui.frameCount = 0;
}


/**
 * 重新载入 config.json 并重建服务。
 * 面板左上角 ↻ 走的就是这里：先应用磁盘上的配置，再把房间/语音/QQ 全重启一遍。
 */
export async function reloadConfig(): Promise<{ ok: boolean; detail: string }> {
  try {
    const mod = await import('./config.ts');
    const fresh = mod.loadConfig();
    // 保留历史房间（磁盘里本来就有，这里只是稳妥）
    Object.assign(cfg as unknown as Record<string, unknown>, fresh);
    ui.roomId = cfg.roomId;
    ui.modelName = cfg.model.model;
    ui.modelBaseUrl = cfg.model.baseUrl;
    ui.dryRun = cfg.dryRun;
    log('[app] 重新载入配置并重启服务');
    await stopRoomServices();
    await startRoomServices();
    state.streamerName = '';
    if (cfg.roomId) {
      void fetchAnchorName(cfg.roomId).then((name) => {
        state.streamerName = name || '';
        ui.streamerName = state.streamerName;
      }).catch(() => {});
    }
    return { ok: true, detail: '已重新载入配置并重启服务' };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** 切换直播间：保存房间号 → 重建所有服务。 */
export async function switchRoom(nextId: number): Promise<{ ok: boolean; detail: string }> {
  const id = Number(nextId);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, detail: '房间号不合法' };
  if (id === cfg.roomId) return { ok: true, detail: '已经是这个直播间了' };
  log(`[room] 切换直播间 ${cfg.roomId} → ${id}`);
  await stopRoomServices();
  cfg.roomId = id;
  ui.roomId = id;
  // 记住这个房间（最多存 12 个，最新的排前面）
  const history = (cfg.roomHistory ?? []).filter((x) => x.id !== id);
  history.unshift({ id });
  cfg.roomHistory = history.slice(0, 12);
  try {
    const { saveConfig } = await import('./config.ts');
    saveConfig(cfg);
  } catch {
    // 存不了就只在内存里生效
  }
  await startRoomServices();
  state.streamerName = '';
  void fetchAnchorName(id).then((name) => {
    state.streamerName = name || '';
    ui.streamerName = state.streamerName;
  }).catch(() => {});
  log(`[room] 已切换到 ${id}`, { 主播: state.streamerName || '获取中' });
  return { ok: state.reading, detail: state.reading ? `已切换到 ${id}` : `切换到 ${id} 失败（没开播？）` };
}

async function main(): Promise<void> {
  log('=== 独立版启动 ===');
  // 桌宠服务总要开（OBS 的 /pet-obs 依赖它），窗口按 pet.enabled 显隐
  startPet(cfg);
  ui.startedAt = Date.now();
  ui.roomId = cfg.roomId;
  // 把当前房间记进历史（面板的「历史房间」下拉要用）
  if (cfg.roomId) {
    const history = (cfg.roomHistory ?? []).filter((x) => x.id !== cfg.roomId);
    history.unshift({ id: cfg.roomId });
    cfg.roomHistory = history.slice(0, 12);
  }
  ui.modelBaseUrl = cfg.model.baseUrl;
  ui.modelName = cfg.model.model;
  ui.dryRun = cfg.dryRun;
  startPanel(cfg, {
    switchRoom,
    petWindow: () => petWindowWanted() && petServerReady(),
    reload: reloadConfig,
    recentDanmaku: recentDanmakuList,
    onDouyinFrame: (b64) => {
      if (!b64) return;
      dyFrameCount += 1;
      const msg = decodeWebcastEvent(b64);
      if (msg) {
        if (msg.kind === 'enter') {
          publishDanmaku({
            platform: 'douyin',
            kind: 'enter',
            who: msg.uname || '匿名',
            text: '进入直播间',
            at: Date.now(),
            avatar: msg.avatar,
          });
          return;
        }
        if (msg.kind === 'gift') {
          publishDanmaku({
            platform: 'douyin',
            kind: 'gift',
            who: msg.uname || '匿名',
            text: `送出了 ${msg.text ?? ''}`,
            at: Date.now(),
            uid: msg.uid,
            medalLevel: msg.medalLevel,
            avatar: msg.avatar,
            gift: msg.gift,
          });
          return;
        }
        log('[douyin] 收到', msg);
        const uname = msg.uname || '匿名';
        const at = Date.now();
        publishDanmaku({ platform: 'douyin', kind: 'chat', who: uname, text: msg.text ?? '', at, medalLevel: msg.medalLevel, avatar: msg.avatar });
        // 抖音的老板也要问好 —— 但走平台分流，只冒气泡
        if (isGreetUser(cfg, uname)) {
          void greetBoss(greetDeps('douyin'), uname).then((handled) => {
            if (!handled) enqueue({ who: uname, text: msg.text ?? '', at, platform: 'douyin' });
          });
          return;
        }
        enqueue({ who: uname, text: msg.text ?? '', at, platform: 'douyin' });
        return;
      }
      // 不是聊天/进场/礼物帧（点赞、心跳等）或解不开：只在开头和每 50 条报一次
      if (dyFrameCount <= 3 || dyFrameCount % 50 === 0) {
        log('[douyin] 非聊天帧', { n: dyFrameCount, len: b64.length });
      }
    },
    onDouyinStream: (url) => onDouyinStream(url),
    testMention: simulateMention,    quit: () => {
      try {
        stopPet();
        stopPetServer();
        stopDesktop();
      } catch { }
      log('[app] 收到退出指令，正在关闭');
      setTimeout(() => process.exit(0), 400);
    },
    pet: {
      running: petServerReady,
      start: () => startPet(cfg),
      stop: stopPet,
      say: petSay,
    },
  });
  // 起桌面外壳（面板窗口），不再依赖系统浏览器
  startDesktop(7788);
  startIdleCare();
  // 主播昵称拿不到会导致「@主播」这种字样，定时重试直到拿到
  if (cfg.roomId) {
    const retryAnchor = async () => {
      if (state.streamerName) return;
      try {
        const n = await fetchAnchorName(cfg.roomId);
        if (n) { state.streamerName = n; ui.streamerName = n; log('[self] 主播昵称已获取', { name: n }); }
      } catch { }
    };
    void retryAnchor();
    const t = setInterval(() => { if (state.streamerName) { clearInterval(t); return; } void retryAnchor(); }, 30_000);
    t.unref?.();
  }
  // 没填房间号也照样起来：面板能开，用户填完点「切换」再接入
  const hasRoom = Number(cfg.roomId) > 0;
  if (!hasRoom) {
    warn('还没填房间号 —— 面板已打开，填好房间号点「切换」即可');
  }
  if (cfg.model.baseUrl === '') warn('没填 model.baseUrl，回复会失败');

  try {
    const cookies = await loadBiliCookies(cfg.cookieFile);
    state.selfUid = String(cookies.uid ?? '');
    void fetchAccountName(state.selfUid).then((name) => {
      if (name) {
        state.selfName = name;
        log('[self] 账号昵称已同步', { name });
      }
    });
  } catch (error) {
    warn('[self] cookie 读取失败，可能无法发弹幕', { err: String(error) });
  }

  // 每天第一次启动清理过期的用户记忆
  try {
    if (shouldCleanupToday(cfg.dataDir)) {
      const removed = cleanupOldBlocks(cfg.dataDir, 30);
      markCleanupToday(cfg.dataDir);
      log('[usermem] 用户记忆清理完成', { removed });
    }
  } catch {
    // 忽略
  }

  if (hasRoom) {
    await startRoomServices();
    if (!state.reading) {
      warn('弹幕读取启动失败（检查房间号是否开播）—— 面板仍然可用，改好房间号点「切换」再试');
    }
  }

  const stickers = cfg.qq?.autoSticker
    ? loadStickers(cfg.qq.stickerIndex, cfg.qq.stickerDir)
    : [];
  if (stickers.length) log(`[sticker] 已加载 ${stickers.length} 个表情包`);

  // QQ 机器人：@ 鱼鱼就回话（和 B 站弹幕共用同一套提示词风格）
  if (cfg.qq?.enabled && cfg.qq.appId && cfg.qq.appSecret) {
    ui.qqAppId = cfg.qq.appId;
    ui.qqState = 'connecting';
    try {
      await startQqBot({
        appId: cfg.qq.appId,
        appSecret: cfg.qq.appSecret,
        sandbox: cfg.qq.sandbox === true,
        ffmpegPath: cfg.ffmpegPath,
        historySize: cfg.qq.historySize ?? 8,
        ocrImage: async (bytes: Buffer) => {
          if (cfg.visionApi) {
            const lines = await visionOcr(bytes, cfg).catch(() => []);
            if (lines.length) return lines;
          }
          return ocrFrame(bytes);
        },
        transcribe: transcribeClip,
        toPcm: qqAudioToPcm,
        onState: (s) => {
          ui.qqState = s === 'offline' ? 'off' : s;
        },
        respond: async ({ who, text, history }) => {
          if (state.muteUntil > Date.now()) return { text: '' };
          // 按这段对话挑几个表情包候选，让模型自己决定要不要配
          const context = [...(history ?? []).map((h: { who: string; text: string }) => h.text), text].join(' ');
          const cands = stickers.length ? pickCandidates(context, stickers, 6) : [];
          const extra = [
            '（现在是 QQ 群聊，回得更随意一点，不用太短）',
            cands.length
              ? '想配表情包时，**必须在回复最后单独写一行** [图:完整文件名]（照抄下面清单里的名字，不要改字）。不合适就别写。\n' +
                '例：这波确实亏麻了 [图:crying-girl-appraisal-failed.jpg]\n' +
                `候选清单：\n${candidatesBlock(cands)}`
              : '',
          ].filter(Boolean).join('\n');
          const raw = await requestFastReply(
            {
              baseUrl: cfg.model.baseUrl,
              apiKey: cfg.model.apiKey,
              model: cfg.model.model,
              reasoningEffort: cfg.model.reasoningEffort,
              maxTokens: cfg.model.maxTokens,
              timeoutMs: cfg.model.timeoutMs,
              aliases: cfg.aliases,
              selfName: state.selfName,
              extraContext: [extra, cfg.prompt?.extra ?? ''].filter(Boolean).join('\n'),
              promptSystem: cfg.prompt?.system ?? '',
        replyStreamer: cfg.streamerIsUser === true,
            },
            [
              ...(history ?? []).map((h: { who: string; text: string }) => ({ who: h.who, text: h.text })),
              { who, text },
            ],
          );
          if (!raw) return { text: '' };
          let out = raw
            .replace(/^@\S+\s*/, '')
            .replace(/^[^：:]{1,20}[：:]\s*/, '')
            .trim();
          // [图:xxx] → 找到对应文件，正文里去掉这个标记
          let imagePath: string | undefined;
          const mark = /\[图[:：]\s*([^\]]+)\]/.exec(out);
          if (mark) {
            const want = mark[1].trim();
            const hit = stickers.find((s) => s.name === want || s.name.startsWith(want));
            if (hit) imagePath = hit.path;
            out = out.replace(mark[0], '').trim();
            log('[sticker] 配图', { 选: want, 命中: hit?.name ?? '没找到' });
          }
          // 兜底：对方明确要表情包，但模型没写标记 → 插件直接配一张
          if (!imagePath && cands.length && /表情包|发表情|来个表情|发个图|来张图|发张图/.test(text)) {
            imagePath = cands[0].path;
            log('[sticker] 对方要表情包，直接配', { 选中: cands[0].name });
          }
          return { text: out.slice(0, 80), imagePath };
        },
      });
      log('[qq] 已启动', { appId: cfg.qq.appId });
    } catch (error) {
      ui.qqState = 'error';
      warn('[qq] 启动失败', { err: String(error) });
    }
  } else if (cfg.qq?.enabled) {
    warn('[qq] 已开启但没填 appId / appSecret，跳过');
  }

  log(hasRoom
    ? `=== 已接入直播间 ${cfg.roomId}，等待弹幕 ===`
    : '=== 面板已就绪：还没有房间号，请在面板里填好房间号点「切换」 ===');
}

process.on('SIGINT', () => {
  stopPet();
  stopPetServer();
  log('收到退出信号，正在关闭');
  state.asrChild?.kill();
  process.exit(0);
});

await main();
