/**
 * 弹幕读取器：用我们自己的 LiveClient（从「B 站直播间」插件搬来的 vendor 副本），
 * 连到直播间，把 DANMU_MSG 解析成 { text, uname, uid }。
 *
 * 匿名连接（sessdata=''）也收得到弹幕，只是认不出自己；@ 检测靠文本里的「@」与昵称别名。
 */
import type { Logger } from './types.ts';
import { LiveClient } from './vendor/client.ts';

export interface DanmakuItem {
  text: string;
  uname: string;
  uid: number | string;
  /** 原始 info[0][15]（用户信息 JSON 字符串），里面可能带 @ / 回复关系。 */
  extra?: string;
  /** 从 extra 里解析出的「被 @ 的人」昵称（如果有）。 */
  atName?: string;
}

/** 从 extra 里找被 @ 的昵称（两层 JSON 都能处理）。 */
function findAtName(extra: string): string | undefined {
  try {
    const parsed = JSON.parse(extra) as Record<string, unknown>;
    const direct = parsed.reply_uname ?? parsed.at_uname ?? parsed.uname;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const nested = parsed.extra;
    if (typeof nested === 'string') {
      try {
        const inner = JSON.parse(nested) as Record<string, unknown>;
        const name = inner.reply_uname ?? inner.at_uname ?? inner.uname;
        if (typeof name === 'string' && name.trim()) return name.trim();
        const base = inner.base;
        if (base && typeof base === 'object') {
          const n = (base as Record<string, unknown>).name;
          if (typeof n === 'string' && n.trim()) return n.trim();
        }
      } catch {
        // 内层不是 JSON 就算了
      }
    }
  } catch {
    // 外层不是 JSON 就算了
  }
  return undefined;
}

export function parseDanmaku(msg: Record<string, unknown>): DanmakuItem | null {
  if (msg.cmd !== 'DANMU_MSG') return null;
  const info = msg.info;
  if (!Array.isArray(info) || info.length < 3) return null;
  const text = typeof info[1] === 'string' ? info[1] : '';
  if (!text) return null;
  const user = Array.isArray(info[2]) ? info[2] : [];
  const uid = user[0];
  const uname = typeof user[1] === 'string' ? user[1] : '';
  const meta = Array.isArray(info[0]) ? (info[0] as unknown[]) : [];
  const rawExtra = meta[15];
  const extra = typeof rawExtra === 'string'
    ? rawExtra
    : (rawExtra && typeof rawExtra === 'object' ? JSON.stringify(rawExtra) : undefined);
  return {
    text,
    uname,
    uid: typeof uid === 'number' ? uid : String(uid ?? ''),
    extra,
    atName: extra ? findAtName(extra) : undefined,
  };
}

export interface RoomReader {
  stop(): Promise<void>;
}

export async function startRoomReader(opts: {
  roomId: number;
  sessdata: string;
  onDanmaku: (item: DanmakuItem) => void;
  log: Logger;
}): Promise<RoomReader | null> {
  try {
    const client = new LiveClient({
      roomId: opts.roomId,
      sessdata: opts.sessdata,
      onCmd: (msg: Record<string, unknown>) => {
        const item = parseDanmaku(msg);
        if (item) opts.onDanmaku(item);
      },
      log: opts.log,
    });
    await client.start();
    return { stop: () => client.stop() };
  } catch (error) {
    opts.log.warn('弹幕读取链路启动失败', { err: String(error) });
    return null;
  }
}
