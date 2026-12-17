/**
 * 观众头像的服务端缓存：uid → 头像 URL（空串 = 确认没有，负缓存）。
 * LRU 按容量淘汰；同 uid 在途合并成一个 promise。
 * fetcher 由接线处注入（默认走 B站 card 接口见 danmaku.ts fetchBiliFace），测试注入假 fetcher。
 */

export type FaceFetcher = (uid: string) => Promise<string>;

export const AVATAR_CACHE_MAX = 500;

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

/** 已缓存的值（'' 表示确认没有）；undefined 表示没查过。 */
export function peekFace(uid: string): string | undefined {
  return cache.get(uid);
}

function touch(uid: string, face: string): void {
  cache.delete(uid);
  cache.set(uid, face);
}

export async function getFace(uid: string, fetcher: FaceFetcher): Promise<string> {
  if (!uid) return '';
  const hit = cache.get(uid);
  if (hit !== undefined) {
    touch(uid, hit);
    return hit;
  }
  const pending = inflight.get(uid);
  if (pending) return pending;
  const task = (async () => {
    let face = '';
    try {
      const got = await fetcher(uid);
      face = typeof got === 'string' ? got.trim() : '';
    } catch {
      face = '';
    }
    inflight.delete(uid);
    touch(uid, face);
    while (cache.size > AVATAR_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return face;
  })();
  inflight.set(uid, task);
  return task;
}