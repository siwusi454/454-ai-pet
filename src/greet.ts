/**
 * 向老板问好：配置里指定的昵称发弹幕时，鱼鱼发一条问候（每人每天一次，12:00 刷新）。
 * 移植自 Coopanion 插件的 greetUsers 功能。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AppConfig } from './config.ts';
import { requestFastReply } from './fastreply.ts';
import { log, warn } from './log.ts';

/** 今天的 key，按本地 12:00 分界 */
export function currentGreetDay(): string {
  const d = new Date(Date.now() - 12 * 3600 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

/** 按当前时段给一句问候前缀 */
export function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 5) return '凌晨好';
  if (h < 8) return '早上好';
  if (h < 11) return '上午好';
  if (h < 13) return '中午好';
  if (h < 17) return '下午好';
  if (h < 19) return '傍晚好';
  return '晚上好';
}

export interface GreetDeps {
  cfg: AppConfig;
  /** 当前账号昵称 */
  selfName: () => string;
  /** 生成问候（走模型），失败返回空串 */
  generate: (uname: string) => Promise<string>;
  /** 真的发出去 */
  send: (text: string) => Promise<void>;
}

let days: Record<string, string> = {};
let loaded = false;

function stateFile(cfg: AppConfig): string {
  const dir = cfg.dataDir || '.';
  return dir.replace(/[\\/]+$/, '') + '/greet-state.json';
}

export function loadGreetState(cfg: AppConfig): void {
  if (loaded) return;
  loaded = true;
  try {
    const parsed = JSON.parse(readFileSync(stateFile(cfg), 'utf8')) as { days?: Record<string, string> };
    if (parsed.days && typeof parsed.days === 'object') days = parsed.days;
  } catch {
    // 没有状态文件就从没问过算起
  }
}

function saveGreetState(cfg: AppConfig): void {
  try {
    mkdirSync(cfg.dataDir || '.', { recursive: true });
    writeFileSync(stateFile(cfg), JSON.stringify({ days }), 'utf8');
  } catch {
    // 写不了就只在内存里记
  }
}

/** 这个昵称是不是配置里的老板（精确或包含，防装饰前后缀） */
export function isGreetUser(cfg: AppConfig, uname: string): boolean {
  if (!uname) return false;
  return (cfg.greetUsers ?? []).some((name) => name && (uname === name || uname.includes(name)));
}

/**
 * 老板发弹幕了：该问就发一句问候。
 * 返回 true 表示今天已经问过（或刚问完），调用方别再当普通弹幕处理。
 */
export async function greetBoss(deps: GreetDeps, uname: string): Promise<boolean> {
  const { cfg } = deps;
  if (!isGreetUser(cfg, uname)) return false;
  loadGreetState(cfg);
  const today = currentGreetDay();
  if (days[uname] === today) return false;
  days[uname] = today;
  saveGreetState(cfg);

  let body = '';
  try {
    body = await deps.generate(uname);
  } catch (error) {
    warn('[greet] 生成问候失败，用兜底文案', { err: String(error) });
  }
  const content = (body || '欢迎老板，今天也辛苦啦').replace(/[\r\n]+/g, ' ').trim().slice(0, 24);
  const text = ('@' + uname + ' ' + timeGreeting() + '，' + content).slice(0, cfg.maxChars);
  log('[greet] 老板来了，触发问好', { uname, 内容: text });
  await deps.send(text);
  return true;
}

export const GREET_PROMPT = '你在直播间跟老板打招呼。只输出一句客气的问候（10~20 字），不要昵称前缀、不要引号、不要解释。';
