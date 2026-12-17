/**
 * 抖音 webcast 弹幕帧解码。
 *
 * 帧是页面自己那条 WebSocket 上的二进制包，我们只做解码，不参与握手：
 *   PushFrame.payload(8) = gzip(Response)
 *   Response.messages(1) = repeated Message
 *   Message.method(1) = 字符串（"WebcastChatMessage" 等）/ Message.payload(2)
 *   WebcastChatMessage: user(2) / content(3)
 *   WebcastMemberMessage: user(2)
 *   WebcastGiftMessage: user(7) / gift(15) → GiftStruct.name(16) / repeatCount(5)
 *   User: id(1) / nickname(3) / FansClub(24) → FansClub.data(1) → FansClubData.level(2)
 *
 * 认三种事件：聊天、进场、礼物；点赞/心跳等其它消息忽略。
 * 头像字段号在抖音各版本里变过，不猜死：扫 User 的字符串字段，
 * 先认值里带 avatar 的，再退认抖音 CDN 图床的 URL（详见 readUser）。
 */
import { gunzipSync } from 'node:zlib';

interface Field {
  wire: number;
  value: Buffer | bigint;
}

/** 解 protobuf 通用字段（同号多条按出现顺序收集，repeated 不会互相覆盖） */
function parseFields(buf: Buffer): Map<number, Field[]> {
  const out = new Map<number, Field[]>();
  let i = 0;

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

  const push = (field: number, f: Field) => {
    const arr = out.get(field);
    if (arr) arr.push(f);
    else out.set(field, [f]);
  };

  while (i < buf.length) {
    const tag = Number(readVarint());
    const field = tag >> 3;
    const wire = tag & 7;
    if (!field) throw new Error('bad tag');
    if (wire === 0) {
      push(field, { wire, value: readVarint() });
    } else if (wire === 1) {
      if (i + 8 > buf.length) throw new Error('truncated');
      push(field, { wire, value: buf.subarray(i, i + 8) });
      i += 8;
    } else if (wire === 2) {
      const len = Number(readVarint());
      if (len < 0 || i + len > buf.length) throw new Error('truncated');
      push(field, { wire, value: buf.subarray(i, i + len) });
      i += len;
    } else if (wire === 5) {
      if (i + 4 > buf.length) throw new Error('truncated');
      push(field, { wire, value: buf.subarray(i, i + 4) });
      i += 4;
    } else {
      throw new Error('unsupported wire type ' + wire);
    }
  }
  return out;
}

/** gzip 不了就当它是原文（有的层不压） */
function maybeGunzip(buf: Buffer): Buffer {
  try {
    return gunzipSync(buf);
  } catch {
    return buf;
  }
}

function lastField(m: Map<number, Field[]>, field: number): Buffer | bigint | undefined {
  const arr = m.get(field);
  return arr && arr.length ? arr[arr.length - 1].value : undefined;
}

function allFields(m: Map<number, Field[]>, field: number): Array<Buffer | bigint> {
  return (m.get(field) ?? []).map((f) => f.value);
}

/** 头像 URL 兜底认法：抖音系 CDN 图床 + 常见图片后缀（avatar 字样优先，走另一条分支） */
const AVATAR_CDN_RE = /^https?:\/\/[\w.-]*(?:douyinpic|byteimg|bytecdn|ixigua|snssdk)[\w.-]*\/\S+\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i;

/** 从一个包含 User 字段的消息体里解出「昵称 + uid + 粉丝团等级 + 头像（尽力）」 */
function readUser(m: Map<number, Field[]>, field: number): { uname: string; uid: string; medalLevel?: number; avatar?: string } {
  let uname = '';
  let uid = '';
  let medalLevel: number | undefined;
  let avatarWithWord: string | undefined;
  let avatarCdn: string | undefined;
  const userBuf = lastField(m, field);
  if (Buffer.isBuffer(userBuf)) {
    const user = parseFields(userBuf);
    const idv = lastField(user, 1);
    if (idv !== undefined) uid = String(idv);
    const nv = lastField(user, 3);
    if (Buffer.isBuffer(nv)) uname = nv.toString('utf8');
    // 头像：扫全部字符串字段（nickname=3、FansClub=24 跳过，其余逐个看值像不像头像）
    for (const [fnum, arr] of user) {
      if (fnum === 3 || fnum === 24) continue;
      for (const f of arr) {
        if (f.wire !== 2 || !Buffer.isBuffer(f.value)) continue;
        const s = f.value.toString('utf8');
        if (!/^https?:\/\/\S+$/.test(s)) continue;
        if (/avatar/i.test(s)) {
          if (!avatarWithWord) avatarWithWord = s;
        } else if (!avatarCdn && AVATAR_CDN_RE.test(s)) {
          avatarCdn = s;
        }
      }
    }
    // User.FansClub(24) → FansClub.data(1) → FansClubData.level(2)：粉丝团等级（有牌才有）
    const fc = lastField(user, 24);
    if (Buffer.isBuffer(fc)) {
      const data = lastField(parseFields(fc), 1);
      if (Buffer.isBuffer(data)) {
        const lv = lastField(parseFields(data), 2);
        if (lv !== undefined) {
          const n = Number(lv);
          if (Number.isFinite(n) && n > 0) medalLevel = n;
        }
      }
    }
  }
  return { uname, uid, medalLevel, avatar: avatarWithWord ?? avatarCdn };
}

export interface WebcastEvent {
  kind: 'chat' | 'enter' | 'gift';
  uname: string;
  uid: string;
  /** chat: 内容；gift: 「礼物名 ×数量」 */
  text?: string;
  /** chat: 粉丝团等级（有牌才有） */
  medalLevel?: number;
  /** 头像 URL（抖音帧里带就透传；B站走 /api/avatar?uid 服务端代理，不用这个） */
  avatar?: string;
  /** gift: 结构化礼物（名字/数量；悬浮层画礼物卡） */
  gift?: { name: string; count: number };
}

/**
 * 解一条 webcast 帧：聊天 或 进场。
 * 返回 null = 其它消息 / 解不开 / 坏帧（绝不抛）。
 */
export function decodeWebcastEvent(b64: string): WebcastEvent | null {
  try {
    if (!b64) return null;
    const raw = Buffer.from(String(b64), 'base64');
    if (!raw.length) return null;

    const push = parseFields(maybeGunzip(raw));
    const payload = lastField(push, 8);
    if (!Buffer.isBuffer(payload)) return null;

    const resp = parseFields(maybeGunzip(payload));
    for (const item of allFields(resp, 1)) {
      if (!Buffer.isBuffer(item)) continue;
      const msg = parseFields(item);
      const methodBuf = lastField(msg, 1);
      const method = Buffer.isBuffer(methodBuf) ? methodBuf.toString('utf8') : '';
      const isChat = /ChatMessage$/i.test(method);
      const isMember = /MemberMessage$/i.test(method);
      const isGift = /GiftMessage$/i.test(method);
      if (!isChat && !isMember && !isGift) continue; // 点赞等其它消息跳过
      const body = lastField(msg, 2);
      if (!Buffer.isBuffer(body)) continue;
      const chat = parseFields(body);
      if (isChat) {
        const content = lastField(chat, 3);
        if (!Buffer.isBuffer(content)) continue;
        const { uname, uid, medalLevel, avatar } = readUser(chat, 2);
        return { kind: 'chat', uname, uid, text: content.toString('utf8'), medalLevel, avatar };
      }
      if (isMember) {
        // WebcastMemberMessage = 有人进直播间；user 在 field 2
        const { uname, uid, avatar } = readUser(chat, 2);
        if (!uname) continue;
        return { kind: 'enter', uname, uid, avatar };
      }
      // WebcastGiftMessage：user(7)、gift(15) → GiftStruct.name(16)、repeatCount(5)
      const { uname, uid, medalLevel, avatar } = readUser(chat, 7);
      let giftName = '';
      const giftBuf = lastField(chat, 15);
      if (Buffer.isBuffer(giftBuf)) {
        const gs = parseFields(giftBuf);
        const nv = lastField(gs, 16);
        if (Buffer.isBuffer(nv)) giftName = nv.toString('utf8');
      }
      if (!giftName) continue;
      let count = 1;
      const rc = lastField(chat, 5);
      if (rc !== undefined) {
        const n = Number(rc);
        if (Number.isFinite(n) && n > 0) count = n;
      }
      return { kind: 'gift', uname, uid, text: `${giftName} ×${count}`, gift: { name: giftName, count }, medalLevel, avatar };
    }
    return null;
  } catch {
    return null;
  }
}

/** 只认聊天消息（老的调用方/测试用） */
export function decodeWebcastFrame(b64: string): { uname: string; uid: string; text: string } | null {
  const ev = decodeWebcastEvent(b64);
  if (ev && ev.kind === 'chat') return { uname: ev.uname, uid: ev.uid, text: ev.text ?? '' };
  return null;
}
