/** 面板用的运行时状态。app.ts 往里写，server.ts 读出来给网页。 */
export interface RuntimeState {
  startedAt: number;
  roomId: number;
  streamerName: string;
  selfName: string;
  reading: boolean;
  listening: boolean;
  watching: boolean;
  frameCount: number;
  lastFrameAt: number;
  lastSceneText: string;
  batchLength: number;
  lastSendAt: number;
  sentToday: number;
  muteUntil: number;
  lastReply: string;
  recentSends: Array<{ at: number; text: string }>;
  modelBaseUrl: string;
  modelName: string;
  dryRun: boolean;
  /** QQ 机器人连接状态。 */
  qqState: 'off' | 'connecting' | 'online' | 'error';
  qqAppId: string;
}

export const state: RuntimeState = {
  startedAt: Date.now(),
  roomId: 0,
  streamerName: '',
  selfName: '',
  reading: false,
  listening: false,
  watching: false,
  frameCount: 0,
  lastFrameAt: 0,
  lastSceneText: '',
  batchLength: 0,
  lastSendAt: 0,
  sentToday: 0,
  muteUntil: 0,
  lastReply: '',
  recentSends: [],
  modelBaseUrl: '',
  modelName: '',
  dryRun: false,
  qqState: 'off',
  qqAppId: '',
};

/** 记一条发出去的弹幕（面板「最近发送」用）。 */
export function noteSend(text: string): void {
  state.lastSendAt = Date.now();
  state.sentToday += 1;
  state.recentSends.unshift({ at: state.lastSendAt, text });
  if (state.recentSends.length > 30) state.recentSends.pop();
}
