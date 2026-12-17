import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platformOf, emitReply } from './platform.ts';

test('默认平台是 bili', () => {
  assert.equal(platformOf({}), 'bili');
  assert.equal(platformOf({ platform: 'douyin' }), 'douyin');
  assert.equal(platformOf({ platform: 'weird' }), 'bili');
});

test('douyin 回复不调用发送', () => {
  const calls: string[] = [];
  emitReply('hi', 'douyin', { send: () => calls.push('send'), bubble: () => calls.push('bubble') });
  assert.deepEqual(calls, ['bubble']);
});

test('bili 回复会发送（send 内部已负责冒气泡，这里不再重复）', () => {
  const calls: string[] = [];
  emitReply('hi', 'bili', { send: () => calls.push('send'), bubble: () => calls.push('bubble') });
  assert.deepEqual(calls, ['send']);
});
