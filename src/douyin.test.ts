import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { decodeWebcastEvent, decodeWebcastFrame } from './douyin.ts';

/* ------------------------------------------------------------------
 * 构造样本：真帧要等抖音直播间号（Task 3 待验），这里手工拼 protobuf。
 * 字段号按抖音 webcast 实际协议：
 *   PushFrame.payload(8) = gzip(Response)
 *   Response.messages(1) = repeated Message
 *   Message.method(1) = 字符串 / Message.payload(2)
 *   WebcastChatMessage.user(2) / .content(3)
 *   User.id(1) / User.nickname(3)
 * ------------------------------------------------------------------ */

function vi(n: number): Buffer {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

/** length-delimited 字段 */
function ld(field: number, data: Buffer): Buffer {
  return Buffer.concat([vi((field << 3) | 2), vi(data.length), data]);
}

/** varint 字段 */
function vf(field: number, value: number): Buffer {
  return Buffer.concat([vi((field << 3) | 0), vi(value)]);
}

function makeFrame(method: string, payload: Buffer): string {
  const message = Buffer.concat([ld(1, Buffer.from(method, 'utf8')), ld(2, payload)]);
  const response = ld(1, message); // repeated messages = field 1
  const pushFrame = ld(8, gzipSync(response));
  return pushFrame.toString('base64');
}

const USER = Buffer.concat([vf(1, 4242), ld(3, Buffer.from('测试昵称', 'utf8'))]);
const CHAT = Buffer.concat([ld(2, USER), ld(3, Buffer.from('你好抖音', 'utf8'))]);
const SAMPLE_B64 = makeFrame('WebcastChatMessage', CHAT);
const NON_CHAT_B64 = makeFrame('WebcastGiftMessage', CHAT);
const MEMBER_B64 = makeFrame('WebcastMemberMessage', ld(2, USER)); // 进场消息：user 在 field 2
const GIFT_STRUCT = ld(16, Buffer.from('小心心', 'utf8')); // GiftStruct.name = field 16
const GIFT_BODY = Buffer.concat([ld(7, USER), vf(5, 3), ld(15, GIFT_STRUCT)]); // user=7, repeatCount=5, gift=15
const GIFT_B64 = makeFrame('WebcastGiftMessage', GIFT_BODY);
// User.FansClub(24) → FansClub.data(1) → FansClubData{ clubName(1), level(2) }
const FANS_CLUB_DATA = Buffer.concat([ld(1, Buffer.from('测试粉丝团', 'utf8')), vf(2, 15)]);
const USER_WITH_CLUB = Buffer.concat([USER, ld(24, ld(1, FANS_CLUB_DATA))]);
const CHAT_WITH_CLUB_B64 = makeFrame('WebcastChatMessage', Buffer.concat([ld(2, USER_WITH_CLUB), ld(3, Buffer.from('你好带牌', 'utf8'))]));
// 礼物帧带粉丝团：user(7) 用带牌样本
const GIFT_WITH_CLUB_B64 = makeFrame('WebcastGiftMessage', Buffer.concat([ld(7, USER_WITH_CLUB), vf(5, 3), ld(15, GIFT_STRUCT)]));

test('构造样本：解出 chat 帧的昵称与内容', () => {
  const msg = decodeWebcastFrame(SAMPLE_B64);
  assert.ok(msg, '应该解出消息');
  assert.equal(msg.uname, '测试昵称');
  assert.equal(msg.uid, '4242');
  assert.equal(msg.text, '你好抖音');
});

test('构造样本：非 chat method 返回 null', () => {
  assert.equal(decodeWebcastFrame(NON_CHAT_B64), null);
});

test('坏帧不崩，返回 null', () => {
  assert.equal(decodeWebcastFrame('AAAA'), null);
  assert.equal(decodeWebcastFrame(''), null);
  assert.equal(decodeWebcastFrame('!!!not-base64!!!'), null);
});

test('构造样本：WebcastMemberMessage 解出进场', () => {
  const ev = decodeWebcastEvent(MEMBER_B64);
  assert.ok(ev, '应该解出进场事件');
  assert.equal(ev.kind, 'enter');
  assert.equal(ev.uname, '测试昵称');
  assert.equal(ev.uid, '4242');
  // 老的只认聊天的接口对进场返回 null
  assert.equal(decodeWebcastFrame(MEMBER_B64), null);
});

test('构造样本：decodeWebcastEvent 对聊天带 kind=chat', () => {
  const ev = decodeWebcastEvent(SAMPLE_B64);
  assert.ok(ev);
  assert.equal(ev.kind, 'chat');
  assert.equal(ev.text, '你好抖音');
});

test('构造样本：WebcastGiftMessage 解出礼物名与数量', () => {
  const ev = decodeWebcastEvent(GIFT_B64);
  assert.ok(ev);
  assert.equal(ev.kind, 'gift');
  assert.equal(ev.uname, '测试昵称');
  assert.equal(ev.uid, '4242');
  assert.equal(ev.text, '小心心 ×3');
});

test('构造样本：聊天带 FansClub → medalLevel', () => {
  const ev = decodeWebcastEvent(CHAT_WITH_CLUB_B64);
  assert.ok(ev);
  assert.equal(ev.kind, 'chat');
  assert.equal(ev.uname, '测试昵称');
  assert.equal(ev.medalLevel, 15);
});

test('构造样本：聊天不带 FansClub → medalLevel 为 undefined', () => {
  const ev = decodeWebcastEvent(SAMPLE_B64);
  assert.ok(ev);
  assert.equal(ev.medalLevel, undefined);
});

test('构造样本：WebcastGiftMessage 结构化礼物 + 粉丝牌等级', () => {
  const ev = decodeWebcastEvent(GIFT_WITH_CLUB_B64);
  assert.ok(ev);
  assert.equal(ev.kind, 'gift');
  assert.deepEqual(ev.gift, { name: '小心心', count: 3 });
  assert.equal(ev.medalLevel, 15);
});

test('构造样本：礼物不带粉丝团 → medalLevel 为 undefined', () => {
  const ev = decodeWebcastEvent(GIFT_B64);
  assert.ok(ev);
  assert.deepEqual(ev.gift, { name: '小心心', count: 3 });
  assert.equal(ev.medalLevel, undefined);
});

/* ------------------------------------------------------------------
 * 头像透传：抖音 User 的头像字段号不固定（各版本变过），解码端不猜死字段号，
 * 而是扫 User 里所有字符串字段：先认值里带 avatar 的，再退认抖音 CDN 图床 URL。
 * 这里用字段 7 放头像 URL 做样本（真帧来了扫得到就行）。
 * ------------------------------------------------------------------ */
const AVATAR_URL = 'https://p3-sign.douyinpic.com/avatar~tplv-dy-aweme.jpeg';
const USER_WITH_AVATAR = Buffer.concat([USER, ld(7, Buffer.from(AVATAR_URL, 'utf8'))]);
const CHAT_WITH_AVATAR_B64 = makeFrame('WebcastChatMessage', Buffer.concat([ld(2, USER_WITH_AVATAR), ld(3, Buffer.from('你好带头像', 'utf8'))]));
const MEMBER_WITH_AVATAR_B64 = makeFrame('WebcastMemberMessage', ld(2, USER_WITH_AVATAR));
const GIFT_WITH_AVATAR_B64 = makeFrame('WebcastGiftMessage', Buffer.concat([ld(7, USER_WITH_AVATAR), vf(5, 1), ld(15, GIFT_STRUCT)]));
// 昵称里恰好带 avatar 字样也不能被误认成头像（nickname 是字段 3，要跳过）
const USER_TRICKY_NICK = Buffer.concat([vf(1, 4242), ld(3, Buffer.from('avatar小助手', 'utf8'))]);
const CHAT_TRICKY_NICK_B64 = makeFrame('WebcastChatMessage', Buffer.concat([ld(2, USER_TRICKY_NICK), ld(3, Buffer.from('hi', 'utf8'))]));
// 没有 avatar 字样、但是抖音 CDN 的图床 URL → 兜底也认
const USER_CDN_IMG = Buffer.concat([vf(1, 4242), ld(3, Buffer.from('路人', 'utf8')), ld(8, Buffer.from('https://p11-sign.douyinpic.com/obj/xxx.jpeg', 'utf8'))]);
const CHAT_CDN_IMG_B64 = makeFrame('WebcastChatMessage', Buffer.concat([ld(2, USER_CDN_IMG), ld(3, Buffer.from('hi', 'utf8'))]));

test('构造样本：User 带头像字段 → chat/enter/gift 都带出 avatar', () => {
  const chat = decodeWebcastEvent(CHAT_WITH_AVATAR_B64);
  assert.ok(chat);
  assert.equal(chat.avatar, AVATAR_URL);
  const enter = decodeWebcastEvent(MEMBER_WITH_AVATAR_B64);
  assert.ok(enter);
  assert.equal(enter.avatar, AVATAR_URL);
  const gift = decodeWebcastEvent(GIFT_WITH_AVATAR_B64);
  assert.ok(gift);
  assert.equal(gift.avatar, AVATAR_URL);
});

test('构造样本：昵称带 avatar 字样不误认；没头像字段 → undefined', () => {
  const ev = decodeWebcastEvent(CHAT_TRICKY_NICK_B64);
  assert.ok(ev);
  assert.equal(ev.uname, 'avatar小助手');
  assert.equal(ev.avatar, undefined);
  const plain = decodeWebcastEvent(SAMPLE_B64);
  assert.ok(plain);
  assert.equal(plain.avatar, undefined);
});

test('构造样本：抖音 CDN 图床 URL 兜底认作头像', () => {
  const ev = decodeWebcastEvent(CHAT_CDN_IMG_B64);
  assert.ok(ev);
  assert.equal(ev.avatar, 'https://p11-sign.douyinpic.com/obj/xxx.jpeg');
});
