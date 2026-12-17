/**
 * 平台分流 —— 抖音回复的底线：**绝不调用发送**。
 *
 * - B 站：走 `send()`（发送成功后它自己会 `petSay` 冒气泡）
 * - 抖音：只 `bubble`（桌宠气泡；桌面鱼鱼关着时 OBS 那条照样收到）
 */

export type Platform = 'bili' | 'douyin';

export interface ReplyIo {
  send: (text: string) => void;
  bubble: (text: string) => void;
}

/** 不认识的平台一律按 bili 处理（保守：走既有发送路径）。 */
export function platformOf(item: { platform?: string } | null | undefined): Platform {
  return item && item.platform === 'douyin' ? 'douyin' : 'bili';
}

export function emitReply(text: string, platform: Platform, io: ReplyIo): void {
  if (platform === 'douyin') {
    // 抖音没有安全的发送接口；发了有封号风险，而且会把抖音观众的话发进 B 站
    io.bubble(text);
    return;
  }
  io.send(text);
}
