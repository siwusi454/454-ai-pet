import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getFace, peekFace, AVATAR_CACHE_MAX } from './avatar-cache.ts';

test('缓存命中：同 uid 第二次不再调 fetcher', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return 'https://face/a.jpg'; };
  assert.equal(await getFace('u1', fetcher), 'https://face/a.jpg');
  assert.equal(await getFace('u1', fetcher), 'https://face/a.jpg');
  assert.equal(calls, 1);
  assert.equal(peekFace('u1'), 'https://face/a.jpg');
});

test('并发同 uid：fetcher 只调一次', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'https://face/b.jpg';
  };
  const [a, b] = await Promise.all([getFace('u2', fetcher), getFace('u2', fetcher)]);
  assert.equal(a, 'https://face/b.jpg');
  assert.equal(b, 'https://face/b.jpg');
  assert.equal(calls, 1);
});

test('拉取失败：返回空串进负缓存，第二次不重试', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; throw new Error('风控'); };
  assert.equal(await getFace('u3', fetcher), '');
  assert.equal(await getFace('u3', fetcher), '');
  assert.equal(calls, 1);
  assert.equal(peekFace('u3'), '');
});

test('空 uid：直接返回空串，不走网络', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return 'x'; };
  assert.equal(await getFace('', fetcher), '');
  assert.equal(calls, 0);
});

test('LRU：超容量淘汰最久未用，被访问过的留下', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return 'https://face/x.jpg'; };
  for (let i = 0; i < AVATAR_CACHE_MAX; i += 1) await getFace('k' + i, fetcher);
  await getFace('k0', fetcher);
  await getFace('overflow', fetcher);
  assert.equal(peekFace('k0'), 'https://face/x.jpg');
  assert.equal(peekFace('k1'), undefined);
  // 500 次填充 + 1 次 overflow；访问 k0 是缓存命中不重拉
  assert.equal(calls, AVATAR_CACHE_MAX + 1);
});