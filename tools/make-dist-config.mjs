/**
 * 生成「分发给别人」的 config.json。
 * 来源：项目根目录的 config.json（你自己在用的那套）。
 * 输出：data/config.dist.json —— 个人信息全部清空，路径指向包内相对路径。
 *
 * 用法：node tools/make-dist-config.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(ROOT, 'config.json');
const out = join(ROOT, 'data', 'config.dist.json');

// 内置的通用预设（不依赖你本机的状态）
const PRESETS = [
  { name: '本地 Strata', baseUrl: 'http://127.0.0.1:47831/v1', apiKey: '', model: 'qwen4-35b-a3b-custom-qwen4-35b-a3b-compact', reasoningEffort: 'none', maxTokens: 64 },
  { name: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash', reasoningEffort: 'none', maxTokens: 300 },
  { name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: '', model: 'qwen-plus', reasoningEffort: 'none', maxTokens: 300 },
  { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: '', model: 'glm-4-flash', reasoningEffort: 'none', maxTokens: 300 },
  { name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKey: '', model: 'kimi-k2-0905-preview', reasoningEffort: 'none', maxTokens: 300 },
  { name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '', model: 'Qwen/Qwen2.5-7B-Instruct', reasoningEffort: 'none', maxTokens: 300 },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: '', model: 'deepseek/deepseek-chat', reasoningEffort: 'none', maxTokens: 300 },
  { name: 'Claude 官方', baseUrl: 'https://api.anthropic.com', apiKey: '', model: 'claude-haiku-5-5', reasoningEffort: 'none', maxTokens: 300 },
  { name: 'Gemini 官方', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: '', model: 'gemini-2.5-flash', reasoningEffort: 'none', maxTokens: 300 },
  { name: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen2.5:7b', reasoningEffort: 'none', maxTokens: 300 },
];

/** 当前配置：有 config.json 就用它（只取结构），没有就用默认 */
let cur = {};
if (existsSync(src)) {
  try {
    cur = JSON.parse(readFileSync(src, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    console.warn('config.json 解析失败，改用默认模板');
  }
}

const c = {
  ...cur,
  // 直播间：清空
  roomId: 0,
  roomHistory: [],
  // 身份：只留通用别名
  ownerNames: [],
  greetUsers: [],
  aliases: ['鱼鱼'],
  streamerIsUser: false,
  // QQ：整套清空
  qq: {
    enabled: false,
    sandbox: false,
    appId: '',
    appSecret: '',
    autoSticker: true,
    historySize: 8,
    stickerIndex: '',
    stickerDir: '',
  },
  // 模型：地址给默认，Key 清空
  model: {
    ...(cur.model ?? {}),
    baseUrl: 'http://127.0.0.1:47831/v1',
    apiKey: '',
    model: 'qwen4-35b-a3b-custom-qwen4-35b-a3b-compact',
    reasoningEffort: 'none',
    maxTokens: 200,
    timeoutMs: 25000,
  },
  modelPresets: PRESETS,
  // 提示词：留空 = 用内置默认
  prompt: { system: '', extra: '' },
  // 路径：全部指向包内（程序按应用目录展开）
  cookieFile: 'data/bili-cookie.json',
  ffmpegPath: 'runtime/ffmpeg.exe',
  asrModelDir: 'data/models/sensevoice',
  dataDir: 'workspace',
  // 默认更新源：GitHub Releases 的最新 update.json
  updateUrl: 'https://github.com/siwusi454/454-ai-pet/releases/latest/download/update.json',
  updateMirror: true,
  // 安全阀
  dryRun: true,
  pet: { ...(cur.pet ?? {}), enabled: true, mode: (cur.pet?.mode ?? 'full') },
};

writeFileSync(out, JSON.stringify(c, null, 2) + '\n', 'utf8');

console.log('已生成 data\\config.dist.json（分发用）');
console.log('  roomId      :', c.roomId, '| roomHistory:', c.roomHistory.length);
console.log('  ownerNames  : [] | greetUsers: [] | aliases:', JSON.stringify(c.aliases));
console.log('  qq.appId    : "" | appSecret: ""');
console.log('  model.apiKey: "" | 预设 Key 全空');
console.log('  dryRun      :', c.dryRun);
console.log('  cookieFile  :', c.cookieFile);
console.log('  ffmpegPath  :', c.ffmpegPath);
console.log('  asrModelDir :', c.asrModelDir);
console.log('  dataDir     :', c.dataDir);
