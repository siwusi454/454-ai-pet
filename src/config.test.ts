import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, mergeConfig } from './config.ts';

test('抖音默认关闭、直播间号为空', () => {
  assert.equal(DEFAULTS.douyin.enabled, false);
  assert.equal(DEFAULTS.douyin.webRid, '');
});

test('弹幕悬浮层默认开启，文字大小默认 15px', () => {
  assert.equal(DEFAULTS.overlay.enabled, true);
  assert.equal(DEFAULTS.overlay.fontSize, 15);
});

test('桌宠默认不锁定', () => {
  assert.equal(DEFAULTS.pet.locked, false);
});

test('mergeConfig：配置缺 pet 段时锁定位兜底默认值', () => {
  assert.equal(mergeConfig({}).pet.locked, false);
});

test('mergeConfig：pet.locked 读写回环不丢', () => {
  const cfg = mergeConfig({ pet: { enabled: true, scale: 1, corner: 'right-bottom', locked: true } });
  assert.equal(cfg.pet.locked, true);
});

test('mergeConfig：旧配置 pet 段没有 locked 字段时，其余字段保留、locked 兜底 false', () => {
  const cfg = mergeConfig({ pet: { enabled: false, scale: 1.5, corner: 'left-top' } });
  assert.equal(cfg.pet.enabled, false);
  assert.equal(cfg.pet.scale, 1.5);
  assert.equal(cfg.pet.corner, 'left-top');
  assert.equal(cfg.pet.locked, false);
});
