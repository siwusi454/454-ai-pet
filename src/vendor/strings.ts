/**
 * 从「B 站直播间」插件搬来的文案表：只保留中文，去掉对 Coopanion 的依赖。
 */

export type Language = string;

/** 兜底：没列到的 key 返回空串，避免调用方炸掉。 */
const EMPTY: Record<string, string> = new Proxy({} as Record<string, string>, {
  get() {
    return '';
  },
});

export function text(_language: Language): Record<string, string> {
  return EMPTY;
}

export type BilibiliText = Record<string, string>;
