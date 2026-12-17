import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OBS_SHIM, withObsShim } from './petserver.ts';

test('OBS 假桥带桌宠 OBS 标记（页面靠它隐藏锁定按钮）', () => {
  assert.match(OBS_SHIM, /__COOP_OBS__\s*=\s*true/);
});

test('withObsShim 把假桥插在桌宠页模块脚本之前，且不丢原脚本', () => {
  const tag = '<script type="module" src="/web/pet-app.js"></script>';
  const out = withObsShim(`<body>${tag}</body>`, tag);
  assert.ok(out.indexOf(OBS_SHIM) >= 0);
  assert.ok(out.indexOf(OBS_SHIM) < out.indexOf('pet-app.js'));
  assert.equal(out.match(/<script type="module" src="\/web\/pet-app\.js"><\/script>/g)?.length, 1);
});

test('withObsShim 同样处理换装页的脚本标签', () => {
  const tag = '<script type="module" src="/web/dress.js"></script>';
  const out = withObsShim(`<div></div>${tag}`, tag);
  assert.ok(out.includes(OBS_SHIM));
  assert.ok(out.indexOf(OBS_SHIM) < out.indexOf('dress.js'));
});
