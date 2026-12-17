import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 契约测试：悬浮层视觉要求的 CSS 护栏（无浏览器测试设施，用源码断言防回归）。
const HTML = readFileSync(fileURLToPath(new URL('./overlay.html', import.meta.url)), 'utf8');

function ruleBlock(selector: string): string {
  const m = HTML.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `CSS 规则不存在: ${selector}`);
  return m[1];
}

test('.col 子项顶部对齐：气泡宽度随文字长度（要求①，防 stretch 成整行宽）', () => {
  assert.match(ruleBlock('.col'), /align-items:\s*flex-start/);
});