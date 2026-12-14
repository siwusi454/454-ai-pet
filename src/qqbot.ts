/**
 * QQ 机器人（官方开放平台）：收 @ 消息 → 本地模型回话。
 *
 * 接口层是 vendor 副本（protocol/client/gateway/normalize/media），只依赖 ws 和 silk-wasm。
 *
 * 支持：
 *  - 群聊上下文（每个群各记一段）
 *  - 图片：下载后 OCR 成文字（本地模型看不了图）
 *  - 语音：SILK/WAV → 16k PCM → SenseVoice 转文字
 *  - 表情：<faceType=1,faceId=5,faceText=害羞> → [表情：害羞]
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readAttachment } from './vendor/qq/media.ts';
import { QQFaceName } from './vendor/qq/qface-map.ts';
import { QQOfficialClient, QQOFFICIAL_SANDBOX_URL } from './vendor/qq/client.ts';
import { QQOfficialGateway } from './vendor/qq/gateway.ts';
import { normalize } from './vendor/qq/normalize.ts';
import { route, targetKey, type QQOfficialTarget } from './vendor/qq/protocol.ts';
import { ocrFrame } from './ocr.ts';
import { log, warn } from './log.ts';

export interface QqHistoryItem {
  who: string;
  text: string;
}

export interface QqBotOptions {
  appId: string;
  appSecret: string;
  sandbox: boolean;
  ffmpegPath: string;
  /** 每段上下文保留多少条 */
  historySize: number;
  /** 收到一句话时调用，返回要发出去的回复（空串 = 不回）。 */
  respond: (input: { who: string; text: string; history: QqHistoryItem[] }) => Promise<{ text: string; imagePath?: string }>;
  /** 语音附件转文字（由 app 提供，内部用 SenseVoice）。 */
  /** 图片转文字（不传就用本地 OCR） */
  ocrImage?: (bytes: Buffer) => Promise<string[]>;

  transcribe?: (pcm16k: Buffer) => Promise<string>;
  /** ffmpeg 把任意音频转成 16k 单声道 s16le。 */
  toPcm?: (bytes: Buffer) => Promise<Buffer>;
  onState?: (state: 'offline' | 'connecting' | 'online' | 'error', detail?: string) => void;
}

export interface QqBotHandle {
  stop: () => Promise<void>;
}

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** 群消息的 @ 前缀形如 "<@!841B65...> 内容"（十六进制 openid），要剥掉。 */
export function cleanText(raw: string): string {
  return String(raw ?? '')
    .replace(/<@!?[^>]{1,80}>/g, ' ')
    .replace(/<faceType=\d+,faceId=([^,>]+)(?:,faceText=([^>]*))?>/g, (_m, id: string, text?: string) => {
      const label = text && text.trim() ? text.trim() : (QQFaceName(id) ?? '表情');
      return ` [表情：${label}] `;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export async function startQqBot(opts: QqBotOptions): Promise<QqBotHandle> {
  const client = new QQOfficialClient({
    appId: opts.appId,
    secret: opts.appSecret,
    timeoutMs: 20_000,
    ...(opts.sandbox ? { apiUrl: QQOFFICIAL_SANDBOX_URL, tokenUrl: `${QQOFFICIAL_SANDBOX_URL}/app/getAppAccessToken` } : {}),
  });

  /** 每个会话（群/私聊）最近说过的话。 */
  const history = new Map<string, Array<QqHistoryItem & { at: number }>>();

  const pushHistory = (key: string, item: QqHistoryItem): void => {
    const list = history.get(key) ?? [];
    list.push({ ...item, at: Date.now() });
    const cutoff = Date.now() - 30 * 60_000;
    while (list.length && (list[0].at < cutoff || list.length > opts.historySize)) list.shift();
    history.set(key, list);
  };

  /** 把附件转成可读的文字描述。 */
  const describeAttachments = async (d: Record<string, unknown>): Promise<string> => {
    const list = Array.isArray(d.attachments) ? (d.attachments as Array<Record<string, unknown>>) : [];
    if (!list.length) return '';
    const parts: string[] = [];
    for (const att of list) {
      const mime = String(att.content_type ?? '').toLowerCase();
      const filename = String(att.filename ?? '');
      const url = String(att.voice_wav_url ?? att.url ?? '');
      if (!url) continue;
      try {
        if (mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|bmp)$/i.test(filename)) {
          const file = await readAttachment(url, { maxBytes: MAX_ATTACHMENT_BYTES, timeoutMs: 15_000, signal: AbortSignal.timeout(20_000) });
          const lines = opts.ocrImage ? await opts.ocrImage(file.bytes) : await ocrFrame(file.bytes);
          const text = lines.join(' / ').slice(0, 300);
          parts.push(text ? `（发了一张图，图里的文字：${text}）` : '（发了一张图，图里没认出文字）');
          continue;
        }
        const isVoice = mime.includes('voice') || mime.includes('audio') || /\.(silk|amr|wav|mp3|m4a|ogg|flac|aac|opus)$/i.test(filename);
        if (isVoice) {
          if (!opts.transcribe || !opts.toPcm) {
            parts.push('（发了一段语音，但语音识别没开启）');
            continue;
          }
          const file = await readAttachment(url, { maxBytes: MAX_ATTACHMENT_BYTES, timeoutMs: 15_000, signal: AbortSignal.timeout(20_000) });
          const pcm = await opts.toPcm(file.bytes);
          const text = await opts.transcribe(pcm);
          parts.push(text ? `（发了语音，说的是：${text}）` : '（发了一段语音，没听清）');
          continue;
        }
      } catch (error) {
        warn('[qq] 附件处理失败', { mime, filename, err: String(error) });
        parts.push('（有个附件没处理成功）');
      }
    }
    return parts.join(' ');
  };

  const send = async (target: QQOfficialTarget, text: string, msgId?: string, imagePath?: string): Promise<boolean> => {
    try {
      const base: Record<string, unknown> = {
        content: text || ' ',
        msg_type: 0,
        ...(msgId ? { msg_id: msgId, msg_seq: 1 } : {}),
      };
      let body: Record<string, unknown> | FormData = base;
      if (imagePath && (target.kind === 'group' || target.kind === 'c2c')) {
        // 群/私聊：先上传文件拿 file_info，再发 msg_type=7 的富媒体消息
        const bytes = readFileSync(imagePath);
        const uploaded = await client.request('POST', `${route(target)}/files`, {
          file_type: 1, // 1=图片
          file_name: basename(imagePath),
          srv_send_msg: false,
          file_data: bytes.toString('base64'),
        });
        const nested = (uploaded.data && typeof uploaded.data === 'object') ? uploaded.data as Record<string, unknown> : uploaded;
        const fileInfo = String(nested.file_info ?? '');
        if (!fileInfo) throw new Error('上传成功但没拿到 file_info');
        body = {
          msg_type: 7,
          media: { file_info: fileInfo },
          content: text || ' ',
          ...(msgId ? { msg_id: msgId, msg_seq: 1 } : {}),
        };
      } else if (imagePath) {
        // 频道/私信：走 multipart 的 file_image
        const form = new FormData();
        for (const [k, v] of Object.entries(base)) form.set(k, String(v));
        const bytes = readFileSync(imagePath);
        form.set('file_image', new Blob([new Uint8Array(bytes)]), basename(imagePath));
        body = form;
      }
      const result = await client.request('POST', `${route(target)}/messages`, body);
      log('[qq] 已回复', { id: result.id ?? '', 带图: !!imagePath });
      return true;
    } catch (error) {
      warn('[qq] 回复失败', { err: String(error), 带图: !!imagePath });
      return false;
    }
  };

  const gateway = new QQOfficialGateway({
    client,
    intents: 1 << 25,
    reconnectMs: 1_000,
    maxReconnectMs: 30_000,
    timeoutMs: 20_000,
    onState: (state, detail) => {
      opts.onState?.(state, detail);
      if (state === 'online') log('[qq] 已连接');
      else if (state === 'error') warn('[qq] 连接异常', { detail });
    },
    onEvent: async (event) => {
      let incoming;
      try {
        incoming = normalize(event);
      } catch (error) {
        warn('[qq] 事件解析失败', { t: event.t, err: String(error) });
        return;
      }
      if (incoming.kind !== 'message' || !incoming.target) return;
      const d = incoming.data as Record<string, unknown>;
      const key = targetKey(incoming.target);
      const text = cleanText(String(d.content ?? ''));
      const author = (d.author ?? {}) as Record<string, unknown>;
      const member = (d.member ?? {}) as Record<string, unknown>;
      const who = String(author.username ?? author.id ?? member.nick ?? '群友');

      const extra = await describeAttachments(d).catch(() => '');
      const full = [text, extra].filter(Boolean).join(' ').trim();
      if (!full) return;

      const past = (history.get(key) ?? []).map((x) => ({ who: x.who, text: x.text }));
      pushHistory(key, { who, text: full });
      log('[qq] 收到消息', { who, text: full.slice(0, 60), kind: incoming.target.kind, 上下文: past.length });

      try {
        const reply = await opts.respond({ who, text: full, history: past });
        if (!reply || !reply.text) {
          log('[qq] 选择不回');
          return;
        }
        await send(incoming.target, reply.text, incoming.messageId, reply.imagePath);
        pushHistory(key, { who: '鱼鱼', text: reply.text });
      } catch (error) {
        warn('[qq] 处理失败', { err: String(error) });
      }
    },
  });

  gateway.start();
  log('[qq] 网关启动中', { appId: opts.appId, sandbox: opts.sandbox });

  return { stop: () => gateway.stop() };
}
