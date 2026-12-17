import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishDanmaku, overlayHistory, subscribeOverlay } from './overlay-feed.ts';

test('进场消息不进滚动记录，但会实时广播', () => {
  const seen: string[] = [];
  const off = subscribeOverlay((it) => seen.push(it.platform + ':' + (it.kind ?? 'chat')));
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '观众A', text: '你好', at: 1 });
  publishDanmaku({ platform: 'douyin', kind: 'enter', who: '观众B', text: '进入直播间', at: 2 });
  off();
  const hist = overlayHistory();
  assert.ok(hist.some((x) => x.who === '观众A'));
  assert.ok(!hist.some((x) => x.who === '观众B'), '进场不应进历史记录');
  assert.deepEqual(seen, ['bili:chat', 'douyin:enter']);
});

test('鱼鱼主动关心不进滚动记录，但会广播（给语音播报念）', () => {
  const seen: string[] = [];
  const off = subscribeOverlay((it) => seen.push(it.kind ?? 'chat'));
  publishDanmaku({ platform: 'bili', kind: 'care', who: '一二沐', text: '有人吗', at: 3 });
  off();
  const hist = overlayHistory();
  assert.ok(!hist.some((x) => x.kind === 'care'), 'care 不应进历史记录');
  assert.ok(seen.includes('care'));
});

test('medalLevel 随弹幕原样透传（悬浮层用户名右侧显示）', () => {
  const seen: Array<number | undefined> = [];
  const off = subscribeOverlay((it) => seen.push(it.medalLevel));
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '奶白的糖', text: '你好', at: 4, medalLevel: 23 });
  publishDanmaku({ platform: 'douyin', kind: 'chat', who: '路人', text: '你好', at: 5000 });
  off();
  assert.deepEqual(seen, [23, undefined]);
});

test('uid 随弹幕原样透传（悬浮层据此拉头像）', () => {
  const seen: Array<string | undefined> = [];
  const off = subscribeOverlay((it) => seen.push(it.uid));
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '观众C', text: '你好', at: 7, uid: '1386304955' });
  publishDanmaku({ platform: 'douyin', kind: 'chat', who: '路人', text: '你好', at: 8 });
  off();
  assert.deepEqual(seen, ['1386304955', undefined]);
  const hist = overlayHistory();
  assert.equal(hist[hist.length - 1].uid, undefined);
  assert.equal(hist[hist.length - 2].uid, '1386304955');
});

test('短窗口内同内容重复发布只保留一条（修悬浮层重复显示）', () => {
  const seen: Array<string> = [];
  const off = subscribeOverlay((it) => seen.push(it.text));
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '重复测试', text: 'kook', at: 1000, uid: '524187031' });
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '重复测试', text: 'kook', at: 1005, uid: '524187031' }); // 相差 5ms：链路重复投递
  publishDanmaku({ platform: 'bili', kind: 'chat', who: '重复测试', text: 'kook', at: 2600, uid: '524187031' }); // 超窗口：正常保留
  off();
  assert.deepEqual(seen, ['kook', 'kook']);
  const hist = overlayHistory().filter((x) => x.who === '重复测试');
  assert.equal(hist.length, 2, '重复的一条不应进历史记录');
});

test('gift 结构化字段原样透传（悬浮层据此画礼物卡并合并）', () => {
  const seen: Array<unknown> = [];
  const off = subscribeOverlay((it) => seen.push(it.gift));
  publishDanmaku({ platform: 'bili', kind: 'gift', who: '观众甲', text: '送出了 粉丝团灯牌 ×1', at: 9, uid: '123', gift: { name: '粉丝团灯牌', count: 1, price: 10 } });
  off();
  assert.deepEqual(seen, [{ name: '粉丝团灯牌', count: 1, price: 10 }]);
  const hist = overlayHistory();
  assert.deepEqual(hist[hist.length - 1].gift, { name: '粉丝团灯牌', count: 1, price: 10 });
});
