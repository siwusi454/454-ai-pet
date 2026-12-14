/** 日志 + 内存环形缓冲（面板要读）。 */

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  at: number;
  level: LogLevel;
  message: string;
  data?: unknown;
}

const buffer: LogEntry[] = [];
const MAX = 500;

function ts(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function push(level: LogLevel, message: string, data?: unknown): void {
  const entry: LogEntry = { at: Date.now(), level, message, data };
  buffer.push(entry);
  if (buffer.length > MAX) buffer.splice(0, buffer.length - MAX);
  const line = `[${ts(entry.at)}] ${message}`;
  if (data === undefined) {
    if (level === 'warn' || level === 'error') console.warn(line);
    else console.log(line);
  } else {
    const extra = JSON.stringify(data);
    if (level === 'warn' || level === 'error') console.warn(`${line} ${extra}`);
    else console.log(`${line} ${extra}`);
  }
}

export function log(message: string, data?: unknown): void {
  push('info', message, data);
}

export function warn(message: string, data?: unknown): void {
  push('warn', message, data);
}

export function error(message: string, data?: unknown): void {
  push('error', message, data);
}

/** 面板用：最近的日志（可按时间戳取增量）。 */
export function recentLogs(since = 0, limit = 200): LogEntry[] {
  const list = since > 0 ? buffer.filter((e) => e.at > since) : buffer;
  return list.slice(-limit);
}

/** 系统内部把自己当作 Logger 用。 */
export const logger = {
  debug: () => {},
  info: (message: string, data?: unknown) => log(message, data),
  warn: (message: string, data?: unknown) => warn(message, data),
  error: (message: string, data?: unknown) => error(message, data),
};
