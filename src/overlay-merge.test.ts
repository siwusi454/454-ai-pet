// 合并逻辑永久回归：从 overlay.html 的 merge-helpers 标记区抽取 DOM-free 纯逻辑做断言。
// 审查 #1（重渲染计数膨胀）与 #4（合并逻辑缺回归覆盖）的固定：纯函数不变量 = 重复调用不膨胀、原始数组不被改动。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HTML = readFileSync(fileURLToPath(new URL('./overlay.html', import.meta.url)), 'utf8');
const region = HTML.match(/\/\/ >>> merge-helpers[\s\S]*?\/\/ <<< merge-helpers/);
assert.ok(region, 'overlay.html 应包含 merge-helpers 标记区');
const api = vm.runInNewContext(region[0] + '\n;({ giftKey, mergeGiftList })');

const gift = (who, uid, name, count, at) => ({ platform: 'bili', kind: 'gift', who, uid, text: '', at, gift: { name, count } });

test('mergeGiftList：窗口内同人同礼物合并计数', () => {
  const out = api.mergeGiftList([gift('甲', '1001', '灯牌', 1, 1000), gift('甲', '1001', '灯牌', 2, 2000)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].gift.count, 3);
});

test('mergeGiftList：窗口过期（>=5000ms）不合并', () => {
  const out = api.mergeGiftList([gift('甲', '1001', '灯牌', 1, 0), gift('甲', '1001', '灯牌', 1, 5000)]);
  assert.equal(out.length, 2);
});

test('mergeGiftList：纯函数——重复调用计数不膨胀、原始数组不被改动', () => {
  const input = [gift('甲', '1001', '灯牌', 1, 1000), gift('甲', '1001', '灯牌', 1, 2000), gift('乙', '2002', '灯牌', 1, 2500)];
  const snap = JSON.parse(JSON.stringify(input));
  const a = api.mergeGiftList(input);
  const b = api.mergeGiftList(input);
  const c = api.mergeGiftList(input);
  assert.equal(a[0].gift.count, 2);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
  assert.deepEqual(input, snap);
});

test('giftKey：匿名 uid 0 退用户名，不同匿名发送者不并卡', () => {
  const k1 = api.giftKey({ uid: '0', who: '路人甲', gift: { name: '灯牌' } });
  const k2 = api.giftKey({ uid: '0', who: '路人乙', gift: { name: '灯牌' } });
  assert.notEqual(k1, k2);
  const kZero = api.giftKey({ uid: '0', who: '甲', gift: { name: '灯牌' } });
  const kEmpty = api.giftKey({ uid: '', who: '甲', gift: { name: '灯牌' } });
  assert.equal(kZero, kEmpty); // uid '0' 与缺 uid 同退用户名
  const kUid = api.giftKey({ uid: '1001', who: '甲', gift: { name: '灯牌' } });
  assert.notEqual(kUid, kEmpty); // uid 存在时优先 uid
});

test('mergeGiftList：非礼物事件原样透传', () => {
  const chat = { platform: 'bili', kind: 'chat', who: '普通', text: '你好' };
  const out = api.mergeGiftList([chat]);
  assert.equal(out.length, 1);
  assert.equal(out[0], chat);
});