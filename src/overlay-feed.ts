/**
 * 弹幕悬浮层的实时广播 + 最近 50 条记录。
 *
 * B 站和抖音两边收到的每一条弹幕都丢进来：
 *   - 订阅者（SSE 连接）立刻拿到新弹幕
 *   - 环形缓冲留最近 50 条，悬浮页打开时先补一遍历史
 */
export interface OverlayDanmaku {
  platform: 'bili' | 'douyin';
  /** chat = 弹幕；enter = 有人进直播间；gift = 礼物；care = 鱼鱼主动关心（缺省按 chat） */
  kind?: 'chat' | 'enter' | 'gift' | 'care';
  /** 完整昵称，不截断 */
  who: string;
  text: string;
  at: number;
  /** 粉丝牌/粉丝团等级（有牌才有；悬浮层显示在用户名右侧） */
  medalLevel?: number;
  /** 观众 uid（B站聊天/礼物带；悬浮层据此拉头像） */
  uid?: string;
  /** 头像 URL（抖音帧里带就透传，悬浮层直接用；B站没有，走 /api/avatar?uid） */
  avatar?: string;
  /** 礼物结构化字段（kind=gift 时带；悬浮层画礼物卡并按同人同礼物合并） */
  gift?: { name: string; count: number; price?: number };
}

/** 悬浮层最多能翻到的记录条数 */
export const OVERLAY_HISTORY_MAX = 50;

/**
 * 去重短窗口（毫秒）：同平台同人同内容在这个窗口内重复发布，视为链路重复投递
 * （实测过同一条弹幕在毫秒级内被投递两次），只保留第一条；超窗口的同内容
 * 连发（比如观众刷屏）照常显示。
 */
export const OVERLAY_DEDUP_MS = 1500;

const history: OverlayDanmaku[] = [];
const listeners = new Set<(item: OverlayDanmaku) => void>();
const lastPublishAt = new Map<string, number>();

function dedupKey(item: OverlayDanmaku): string {
  return `${item.platform}|${item.kind ?? 'chat'}|${item.who}|${item.uid ?? ''}|${item.text}`;
}

/** 收到一条弹幕：存进最近 50 条，并立刻推给所有订阅者。 */
export function publishDanmaku(item: OverlayDanmaku): void {
  const key = dedupKey(item);
  const prev = lastPublishAt.get(key);
  if (prev !== undefined && item.at >= prev && item.at - prev <= OVERLAY_DEDUP_MS) {
    return; // 短窗口内的重复投递：不进历史也不广播，悬浮层就不会显示两遍
  }
  lastPublishAt.set(key, item.at);
  if (lastPublishAt.size > 500) {
    for (const [k, at] of lastPublishAt) {
      if (item.at - at > OVERLAY_DEDUP_MS) lastPublishAt.delete(k);
    }
  }
  // 进场消息只做底部提示；care 是鱼鱼主动说的话，也不占滚动记录
  if (item.kind !== 'enter' && item.kind !== 'care') {
    history.push(item);
    if (history.length > OVERLAY_HISTORY_MAX) history.splice(0, history.length - OVERLAY_HISTORY_MAX);
  }
  for (const listener of listeners) {
    try {
      listener(item);
    } catch {
      // 单个订阅者出错不影响其它
    }
  }
}

/** 最近的弹幕（旧 → 新）。 */
export function overlayHistory(): OverlayDanmaku[] {
  return [...history];
}

/** 订阅新弹幕；返回取消订阅函数。 */
export function subscribeOverlay(listener: (item: OverlayDanmaku) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
