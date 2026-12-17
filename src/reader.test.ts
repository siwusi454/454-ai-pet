import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDanmaku, parseGift, parseInteractWord } from './reader.ts';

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
const ld = (field: number, data: Buffer) => Buffer.concat([vi((field << 3) | 2), vi(data.length), data]);
const vf = (field: number, value: number) => Buffer.concat([vi((field << 3) | 0), vi(value)]);

test('INTERACT_WORD：msg_type=1 是进直播间', () => {
  const msg = { cmd: 'INTERACT_WORD', data: { msg_type: 1, uname: '观众甲', uid: 12345 } };
  assert.deepEqual(parseInteractWord(msg), { uname: '观众甲', uid: '12345' });
});

test('INTERACT_WORD：关注/分享不算进场', () => {
  assert.equal(parseInteractWord({ cmd: 'INTERACT_WORD', data: { msg_type: 2, uname: '观众甲' } }), null);
  assert.equal(parseInteractWord({ cmd: 'INTERACT_WORD', data: { msg_type: 3, uname: '观众甲' } }), null);
  assert.equal(parseInteractWord({ cmd: 'DANMU_MSG', data: {} }), null);
});

test('INTERACT_WORD_V2：pb 解出 uid/uname/msg_type', () => {
  // pb: field1 uid=4242, field2 uname=观众乙, field5 msg_type=1
  const pb = Buffer.concat([vf(1, 4242), ld(2, Buffer.from('观众乙', 'utf8')), vf(5, 1)]).toString('base64');
  const msg = { cmd: 'INTERACT_WORD_V2', data: { pb } };
  assert.deepEqual(parseInteractWord(msg), { uname: '观众乙', uid: '4242' });
});

test('INTERACT_WORD_V2：msg_type 不是 1 不算进场', () => {
  const pb = Buffer.concat([vf(1, 4242), ld(2, Buffer.from('观众乙', 'utf8')), vf(5, 2)]).toString('base64');
  assert.equal(parseInteractWord({ cmd: 'INTERACT_WORD_V2', data: { pb } }), null);
});

test(' INTERACT_WORD_V2：坏 pb 不崩', () => {
  assert.equal(parseInteractWord({ cmd: 'INTERACT_WORD_V2', data: { pb: '!!!bad!!!' } }), null);
});

test('SEND_GIFT：礼物名和数量', () => {
  const msg = { cmd: 'SEND_GIFT', data: { uname: '观众甲', uid: 123, giftName: '辣条', num: 2 } };
  assert.deepEqual(parseGift(msg), { uname: '观众甲', uid: '123', text: '送出了 辣条 ×2', gift: { name: '辣条', count: 2 } });
});

test('SEND_GIFT：结构化礼物字段（带金额）', () => {
  const msg = { cmd: 'SEND_GIFT', data: { uname: '观众甲', uid: 123, giftName: '粉丝团灯牌', num: 1, price: 10, coin_type: 'silver' } };
  const g = parseGift(msg);
  assert.ok(g);
  assert.deepEqual(g.gift, { name: '粉丝团灯牌', count: 1, price: 10 });
});

test('SEND_GIFT：无金额字段 → gift 不带 price 键', () => {
  const g = parseGift({ cmd: 'SEND_GIFT', data: { uname: 'a', uid: 1, giftName: '辣条', num: 2 } });
  assert.ok(g);
  assert.deepEqual(g.gift, { name: '辣条', count: 2 });
});

test('SEND_GIFT：非法金额 → gift 不带 price 键', () => {
  const g = parseGift({ cmd: 'SEND_GIFT', data: { uname: 'a', uid: 1, giftName: '辣条', num: 1, price: 0 } });
  assert.ok(g);
  assert.deepEqual(g.gift, { name: '辣条', count: 1 });
});

test('GUARD_BUY：上舰', () => {
  const msg = { cmd: 'GUARD_BUY', data: { username: '观众乙', uid: 456, guard_level: 3, num: 1 } };
  assert.deepEqual(parseGift(msg), { uname: '观众乙', uid: '456', text: '开通了 舰长' });
});

test('parseGift：普通弹幕不算礼物', () => {
  assert.equal(parseGift({ cmd: 'DANMU_MSG', data: {} }), null);
});

test('parseDanmaku：info[3] 带勋章 → medalLevel', () => {
  // 真实样本：奶白的糖 uid=275733327，info[3] = [等级, 牌名, 主播名, 房间ID, 颜色, ...]
  const msg = {
    cmd: 'DANMU_MSG',
    info: [
      [],
      '你好B站',
      [275733327, '奶白的糖'],
      [23, '肆伍肆', '肆伍肆454', 13952630, 1725515, '', 0, 1725515, 1725515, 5414290, 0, 1, 305714004],
    ],
  };
  const item = parseDanmaku(msg);
  assert.ok(item);
  assert.equal(item.uname, '奶白的糖');
  assert.equal(item.medalLevel, 23);
});

test('parseDanmaku：info[3] 空数组 → 没牌', () => {
  const msg = { cmd: 'DANMU_MSG', info: [[], '你好', [10977587, '一二沐'], []] };
  const item = parseDanmaku(msg);
  assert.ok(item);
  assert.equal(item.medalLevel, undefined);
});

test('parseDanmaku：info[3] 缺失 → 没牌', () => {
  const msg = { cmd: 'DANMU_MSG', info: [[], '你好', [1, '路人']] };
  const item = parseDanmaku(msg);
  assert.ok(item);
  assert.equal(item.medalLevel, undefined);
});
