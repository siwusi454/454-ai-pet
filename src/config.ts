/**
 * 配置：读写 config.json。
 * 所有可调项都在这里，先用文件改，以后再加面板。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { asrModelDir, cookieFile, ffmpegPath, stickerDir, stickerIndex } from './paths.ts';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = join(ROOT, 'config.json');

export interface AppConfig {
  /** 直播间房号 */
  roomId: number;
  /** B 站 cookie 文件（含 SESSDATA / DedeUserID） */
  cookieFile: string;
  /** ffmpeg 可执行文件 */
  ffmpegPath: string;
  /** SenseVoice 模型目录（sherpa-onnx） */
  asrModelDir: string;

  /** 本地模型（OpenAI 兼容） */
  model: {
    baseUrl: string;
    apiKey: string;
    model: string;
    /** none / low / medium / high */
    reasoningEffort: string;
    maxTokens: number;
    timeoutMs: number;
  };

  /** 走国内 GitHub 镜像（直连失败时自动切换） */
  updateMirror: boolean;

  /** 更新源：update.json 的地址（留空 = 不检查更新） */
  updateUrl: string;

  /** 用当前模型（API）识别图片里的文字；false = 用本地 OCR */
  visionApi: boolean;

  /** 要专门问好的老板昵称（逗号分隔）；空 = 不开启。每人每天问一次，12:00 刷新。 */
  greetUsers: string[];

  /** 提示词：system 为空用内置默认；extra 会拼在用户消息后面当背景 */
  prompt: {
    system: string;
    extra: string;
  };

  /** 保存好的模型预设（面板里下拉切换，切换即写入 model） */
  modelPresets: Array<{
    name: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    reasoningEffort: string;
    maxTokens: number;
  }>;

  /** 鱼鱼的昵称别名：第一个是主名字 */
  aliases: string[];
  /** 主人自己的 B 站昵称 */
  ownerNames: string[];

  /** 批量投递 */
  batchIntervalSec: number;
  batchMaxItems: number;
  /** 两条弹幕之间最小间隔（毫秒） */
  minIntervalMs: number;
  /** 被叫时最小间隔（毫秒） */
  mentionMinIntervalMs: number;
  /** 每分钟最多发几条（被叫不算） */
  maxPerMinute: number;
  /** 单条字数上限 */
  maxChars: number;
  /** 去重窗口（分钟） */
  dedupeWindowMin: number;

  /** 语音识别 */
  autoListen: boolean;
  /** 主播就是主人（主人自己的直播间）：主播说话按主人处理 */
  streamerIsUser: boolean;
  /** 去过的直播间（最新的排前面，切换时用） */
  roomHistory: Array<{ id: number; name?: string }>;
  /** 抓帧间隔（秒），0 = 不抓 */
  watchIntervalSec: number;
  /** 演练模式：只打印不真的发弹幕 */
  dryRun: boolean;
  /** QQ 机器人（官方开放平台） */
  qq: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    sandbox: boolean;
    /** 每个群保留多少条上下文 */
    historySize: number;
    /** 让模型自己挑表情包一起发 */
    autoSticker: boolean;
    /** 表情包索引文件 */
    stickerIndex: string;
    /** 表情包图片目录 */
    stickerDir: string;
  };
  /** 桌宠窗口 */
  pet: {
    enabled: boolean;
    /** 显示大小倍数 0.6~2 */
    scale: number;
    /** 位置：right-bottom / right-top / left-bottom / left-top */
    corner: string;
    /** 锁定：鼠标点击穿透（不能拖动/右键）；由独立置顶小开关或面板解锁 */
    locked: boolean;
  };
  /** 抖音直播间（只读弹幕，回复只冒气泡不发送） */
  douyin: {
    enabled: boolean;
    /** live.douyin.com/<webRid> 里的那个号 */
    webRid: string;
  };
  /** 弹幕悬浮层：桌面悬浮窗 + OBS 浏览器源（http://127.0.0.1:7788/danmaku） */
  overlay: {
    /** 显示桌面悬浮窗 */
    enabled: boolean;
    /** 显示 B 站弹幕 */
    bili: boolean;
    /** 显示抖音弹幕 */
    douyin: boolean;
    /** 锁定：鼠标穿透（不能拖动/滚动/右键）；解锁后可操作 */
    locked: boolean;
    /** 弹幕文字大小（px）：昵称/粉丝牌/正文/进场条/行高整块等比缩放；默认 15 */
    fontSize: number;
  };
  /** 弹幕语音播报（Electron Web Speech API，用系统自带语音） */
  speech: {
    enabled: boolean;
    /** 播报 B 站弹幕 */
    bili: boolean;
    /** 播报抖音弹幕 */
    douyin: boolean;
    /** 语速 0.5 ~ 2 */
    rate: number;
    /** 音量 0 ~ 1 */
    volume: number;
  };
  /** 时间久了关心：长时间没人说话时，鱼鱼主动说一句（只冒气泡） */
  idleCare: {
    enabled: boolean;
    /** 多久没回复就关心（分钟） */
    minutes: number;
  };
  /** 数据目录（日志、用户记忆） */
  dataDir: string;
}

export const DEFAULTS: AppConfig = {
  roomId: 0,
  cookieFile: cookieFile(),
  ffmpegPath: ffmpegPath(),
  asrModelDir: asrModelDir(),
  model: {
    baseUrl: 'http://127.0.0.1:47831/v1',
    apiKey: '',
    model: 'qwen4-35b-a3b-custom-qwen4-35b-a3b-compact',
    reasoningEffort: 'none',
    maxTokens: 64,
    timeoutMs: 25_000,
  },
  greetUsers: [],
  visionApi: false,
  updateUrl: '',
  updateMirror: true,
  prompt: { system: '', extra: '' },
  modelPresets: [
    {
      name: '本地 Strata',
      baseUrl: 'http://127.0.0.1:47831/v1',
      apiKey: '',
      model: 'qwen4-35b-a3b-custom-qwen4-35b-a3b-compact',
      reasoningEffort: 'none',
      maxTokens: 64,
    },
    {
      name: 'DeepSeek 官方',
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-flash',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: '通义千问',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: '',
      model: 'qwen-plus',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: '智谱 GLM',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      apiKey: '',
      model: 'glm-4-flash',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: '月之暗面 Kimi',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: '',
      model: 'kimi-k2-0905-preview',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: '硅基流动',
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: 'Qwen/Qwen2.5-7B-Instruct',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: 'deepseek/deepseek-chat',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: 'Claude 官方',
      baseUrl: 'https://api.anthropic.com',
      apiKey: '',
      model: 'claude-haiku-5-5',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: 'Gemini 官方',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: '',
      model: 'gemini-2.5-flash',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
    {
      name: 'Ollama 本地',
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: '',
      model: 'qwen2.5:7b',
      reasoningEffort: 'none',
      maxTokens: 200,
    },
  ],
  aliases: ['鱼鱼'],
  ownerNames: [],
  batchIntervalSec: 60,
  batchMaxItems: 10,
  minIntervalMs: 30_000,
  mentionMinIntervalMs: 2_000,
  maxPerMinute: 2,
  maxChars: 28,
  dedupeWindowMin: 10,
  autoListen: true,
  streamerIsUser: false,
  roomHistory: [],
  watchIntervalSec: 600,
  dryRun: false,
  pet: { enabled: true, scale: 1, corner: 'right-bottom', locked: false },
  qq: {
    enabled: false,
    appId: '',
    appSecret: '',
    sandbox: false,
    historySize: 8,
    autoSticker: true,
    stickerIndex: stickerIndex(),
    stickerDir: stickerDir(),
  },
  douyin: { enabled: false, webRid: '' },
  overlay: { enabled: true, bili: true, douyin: true, locked: false, fontSize: 15 },
  speech: { enabled: false, bili: true, douyin: true, rate: 1, volume: 1 },
  idleCare: { enabled: true, minutes: 10 },
  dataDir: join(ROOT, 'workspace'),
};

/** 读配置；文件不存在就写一份默认的出来。 */
/** 配置里的相对路径按应用目录展开，分发包可以直接写 runtime/ffmpeg.exe 这种 */
function resolvePath(p: string): string {
  const v = String(p ?? '').trim();
  if (!v) return v;
  if (/^[A-Za-z]:[\\/]/.test(v) || v.startsWith('\\\\')) return v; // Windows 绝对路径
  if (v.startsWith('/')) return v;
  return join(ROOT, v);
}
/** 原始配置与默认值合并：pet/overlay 等分段逐字段合并，旧配置缺新字段时兜底默认值。 */
export function mergeConfig(raw: Partial<AppConfig>): AppConfig {
  return {
    ...structuredClone(DEFAULTS),
    ...raw,
    model: { ...DEFAULTS.model, ...(raw.model ?? {}) },
    aliases: Array.isArray(raw.aliases) && raw.aliases.length ? raw.aliases : DEFAULTS.aliases,
    ownerNames: Array.isArray(raw.ownerNames) ? raw.ownerNames : DEFAULTS.ownerNames,
    greetUsers: Array.isArray(raw.greetUsers) ? raw.greetUsers : DEFAULTS.greetUsers,
    prompt: { ...DEFAULTS.prompt, ...(raw.prompt ?? {}) },
    overlay: { ...DEFAULTS.overlay, ...(raw.overlay ?? {}) },
    pet: { ...DEFAULTS.pet, ...(raw.pet ?? {}) },
    speech: { ...DEFAULTS.speech, ...(raw.speech ?? {}) },
    idleCare: { ...DEFAULTS.idleCare, ...(raw.idleCare ?? {}) },
  };
}

export function loadConfig(): AppConfig {
  if (!existsSync(CONFIG_FILE)) {
    writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULTS, null, 2) + '\n', 'utf8');
    console.log(`[config] 没找到 config.json，已生成默认配置：${CONFIG_FILE}`);
    return structuredClone(DEFAULTS);
  }
  // 注意：PowerShell 的 Set-Content -Encoding utf8 会写 BOM，JSON.parse 会直接报错，这里先去掉。
  const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8').replace(/^﻿/, '')) as Partial<AppConfig>;
  const merged = mergeConfig(raw);
  // 路径类字段留空 = 用应用自带的默认位置（分发包就是这么用的）
  if (!merged.asrModelDir) merged.asrModelDir = DEFAULTS.asrModelDir;
  if (!merged.ffmpegPath) merged.ffmpegPath = DEFAULTS.ffmpegPath;
  if (!merged.cookieFile) merged.cookieFile = DEFAULTS.cookieFile;
  if (!merged.dataDir) merged.dataDir = DEFAULTS.dataDir;
  merged.cookieFile = resolvePath(merged.cookieFile);
  merged.ffmpegPath = resolvePath(merged.ffmpegPath);
  merged.asrModelDir = resolvePath(merged.asrModelDir);
  merged.dataDir = resolvePath(merged.dataDir);
  if (merged.qq) {
    merged.qq.stickerIndex = resolvePath(merged.qq.stickerIndex);
    merged.qq.stickerDir = resolvePath(merged.qq.stickerDir);
  }
  if (false) {
    if (!merged.qq.stickerIndex) merged.qq.stickerIndex = DEFAULTS.qq.stickerIndex;
    if (!merged.qq.stickerDir) merged.qq.stickerDir = DEFAULTS.qq.stickerDir;
  }
  return merged;
}

/** 保存配置（面板以后用）。 */
export function saveConfig(config: AppConfig): void {
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n', 'utf8');
}
