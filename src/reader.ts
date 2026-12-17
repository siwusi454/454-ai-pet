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
  /** 粉丝牌等级（info[3][0]；没牌或匿名连接拿不到时为 undefined）。 */
  medalLevel?: number;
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
  // info[3] = [勋章等级, 勋章名, 主播名, 房间ID, 颜色, ...]；空数组 = 没牌
  const medal = Array.isArray(info[3]) ? (info[3] as unknown[]) : [];
  const medalLevel = typeof medal[0] === 'number' && medal[0] > 0 ? medal[0] : undefined;
  return {
    text,
    uname,
    uid: typeof uid === 'number' ? uid : String(uid ?? ''),
    extra,
    atName: extra ? findAtName(extra) : undefined,
    medalLevel,
  };
}

/** 解 INTERACT_WORD_V2 的 base64 protobuf：field1=uid、field2=uname、field5=msg_type（1=进直播间） */
function decodeInteractV2(pbB64: string): { uname: string; uid: string } | null {
  try {
    const buf = Buffer.from(String(pbB64 || ''), 'base64');
    if (!buf.length) return null;
    let i = 0;
    let uid = '';
    let uname = '';
    let msgType = 0;
    const readVarint = (): bigint => {
      let result = 0n;
      let shift = 0n;
      while (i < buf.length) {
        const b = buf[i++];
        result |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7n;
        if (shift > 70n) throw new Error('varint too long');
      }
      return result;
    };
    while (i < buf.length) {
      const tag = Number(readVarint());
      const field = tag >> 3;
      const wire = tag & 7;
      if (wire === 0) {
        const v = readVarint();
        if (field === 1) uid = String(v);
        else if (field === 5) msgType = Number(v);
      } else if (wire === 1) {
        i += 8;
      } else if (wire === 2) {
        const len = Number(readVarint());
        if (len < 0 || i + len > buf.length) throw new Error('truncated');
        if (field === 2) uname = buf.subarray(i, i + len).toString('utf8');
        i += len;
      } else if (wire === 5) {
        i += 4;
      } else {
        throw new Error('unsupported wire ' + wire);
      }
    }
    if (msgType !== 1 || !uname) return null; // 只认「进直播间」
    return { uname, uid };
  } catch {
    return null;
  }
}

/**
 * B 站「有人进直播间」：老的 JSON 命令 INTERACT_WORD，或新的 protobuf 命令 INTERACT_WORD_V2。
 * 只认 msg_type=1（进入），关注/分享等忽略。
 */
export function parseInteractWord(msg: Record<string, unknown>): { uname: string; uid: string } | null {
  const cmd = String(msg.cmd ?? '').split(':')[0];
  if (cmd !== 'INTERACT_WORD' && cmd !== 'INTERACT_WORD_V2') return null;
  let data: Record<string, unknown> | undefined;
  if (typeof msg.data === 'string') {
    try {
      data = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (msg.data && typeof msg.data === 'object') {
    data = msg.data as Record<string, unknown>;
  }
  if (!data) return null;
  if (cmd === 'INTERACT_WORD_V2') {
    return typeof data.pb === 'string' ? decodeInteractV2(data.pb) : null;
  }
  if (Number(data.msg_type ?? 0) !== 1) return null;
  const uname = typeof data.uname === 'string' ? data.uname : '';
  if (!uname) return null;
  return { uname, uid: String(data.uid ?? '') };
}

/**
 * B 站礼物消息：SEND_GIFT（投喂礼物）/ GUARD_BUY（上舰）。
 * 返回「昵称 + 显示文字」；不是礼物类则 null。
 */
export function parseGift(msg: Record<string, unknown>): { uname: string; uid: string; text: string; gift?: { name: string; count: number; price?: number } } | null {
  const cmd = String(msg.cmd ?? '').split(':')[0];
  if (cmd !== 'SEND_GIFT' && cmd !== 'GUARD_BUY') return null;
  let data: Record<string, unknown> | undefined;
  if (typeof msg.data === 'string') {
    try {
      data = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (msg.data && typeof msg.data === 'object') {
    data = msg.data as Record<string, unknown>;
  }
  if (!data) return null;
  if (cmd === 'SEND_GIFT') {
    const uname = typeof data.uname === 'string' ? data.uname : '';
    const giftName = typeof data.giftName === 'string'
      ? data.giftName
      : (typeof data.gift_name === 'string' ? data.gift_name : '');
    if (!uname || !giftName) return null;
    const num = Number(data.num ?? data.gift_num ?? 1);
    const count = Number.isFinite(num) && num > 0 ? num : 1;
    const gift: { name: string; count: number; price?: number } = { name: giftName, count };
    const price = Number(data.price ?? 0);
    if (Number.isFinite(price) && price > 0) gift.price = price;
    return { uname, uid: String(data.uid ?? ''), text: `送出了 ${giftName} ×${count}`, gift };
  }
  // GUARD_BUY
  const uname = typeof data.username === 'string'
    ? data.username
    : (typeof data.uname === 'string' ? data.uname : '');
  if (!uname) return null;
  const lv = Number(data.guard_level ?? 0);
  const name = lv === 1 ? '总督' : lv === 2 ? '提督' : lv === 3 ? '舰长' : '大航海';
  return { uname, uid: String(data.uid ?? ''), text: `开通了 ${name}` };
}

export interface RoomReader {
  stop(): Promise<void>;
}

export async function startRoomReader(opts: {
  roomId: number;
  sessdata: string;
  onDanmaku: (item: DanmakuItem) => void;
  /** 有人进直播间（B 站进场消息） */
  onEnter?: (item: { uname: string; uid: string }) => void;
  /** 礼物（SEND_GIFT / GUARD_BUY） */
  onGift?: (item: { uname: string; uid: string; text: string; gift?: { name: string; count: number; price?: number } }) => void;
  log: Logger;
}): Promise<RoomReader | null> {
  try {
    const client = new LiveClient({
      roomId: opts.roomId,
      sessdata: opts.sessdata,
      onCmd: (msg: Record<string, unknown>) => {
        // 礼物帧取证开关：DUMP_GIFT=1 启动时打印 SEND_GIFT/GUARD_BUY 原始帧字段
        if (process.env.DUMP_GIFT === '1') {
          const cmdBase = String(msg.cmd ?? '').split(':')[0];
          if (cmdBase === 'SEND_GIFT' || cmdBase === 'GUARD_BUY') {
            const d = (msg.data && typeof msg.data === 'object' ? msg.data : {}) as Record<string, unknown>;
            opts.log.info('[dump-gift] 收到帧', { cmd: cmdBase, uname: d.uname, giftName: d.giftName, num: d.num, price: d.price, uid: d.uid });
          }
        }
        const item = parseDanmaku(msg);
        if (item) {
          opts.onDanmaku(item);
          return;
        }
        const enter = opts.onEnter ? parseInteractWord(msg) : null;
        if (enter) {
          opts.onEnter!(enter);
          return;
        }
        const gift = opts.onGift ? parseGift(msg) : null;
        if (gift) opts.onGift!(gift);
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
