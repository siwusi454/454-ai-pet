/**
 * 图像识别（视觉模型版）。
 *
 * 开关在配置里（visionApi）：开了之后抓到的画面/QQ 图片交给当前模型认字；
 * 当前模型不支持图片时，面板会提示并继续用本地 OCR（ocr.ts）。
 */
import { buildRequest, extractText } from './llm.ts';
import { warn } from './log.ts';
import type { AppConfig } from './config.ts';

/** 1x1 透明 PNG，用来探测模型能不能吃图 */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export interface VisionProbe {
  /** 这个模型能不能识图 */
  capable: boolean;
  /** 结论不可靠（比如 Key 不对、网络不通） */
  unknown?: boolean;
  detail: string;
}

const probeCache = new Map<string, VisionProbe>();

function cacheKey(cfg: AppConfig): string {
  return `${cfg.model.baseUrl}|${cfg.model.model}`;
}

/** 探测当前模型是否支持图片输入。结果会缓存（同一个地址+模型只问一次）。 */
export async function probeVision(cfg: AppConfig, force = false): Promise<VisionProbe> {
  const key = cacheKey(cfg);
  if (!force && probeCache.has(key)) return probeCache.get(key) as VisionProbe;

  if (!cfg.model.baseUrl || !cfg.model.model) {
    return { capable: false, unknown: true, detail: '还没填模型地址或模型名' };
  }

  let result: VisionProbe;
  try {
    const request = buildRequest({
      baseUrl: cfg.model.baseUrl,
      apiKey: cfg.model.apiKey ?? '',
      model: cfg.model.model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '这张图是什么颜色？只回答一个词。' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${TINY_PNG}` } },
          ],
        },
      ],
      maxTokens: 16,
      temperature: 0,
      reasoningEffort: 'none',
      timeoutMs: 20_000,
    });
    const res = await fetch(request.url, request.init);
    const text = await res.text().catch(() => '');
    if (res.ok) {
      result = { capable: true, detail: '模型能吃图' };
    } else if (res.status === 400 || res.status === 415 || res.status === 422) {
      const low = text.toLowerCase();
      const looksUnsupported = /image|vision|multimodal|multipart|unsupported|not support|unknown variant|invalid content/.test(low);
      result = looksUnsupported
        ? { capable: false, detail: '接口拒绝了图片输入（模型不支持识图）' }
        : { capable: false, unknown: true, detail: `接口返回 ${res.status}：${text.slice(0, 120)}` };
    } else if (res.status === 401 || res.status === 403) {
      result = { capable: false, unknown: true, detail: `鉴权失败（${res.status}），先检查 API Key` };
    } else if (res.status === 404) {
      result = { capable: false, unknown: true, detail: '接口地址或模型名不对（404）' };
    } else {
      result = { capable: false, unknown: true, detail: `接口返回 ${res.status}：${text.slice(0, 100)}` };
    }
  } catch (error) {
    result = { capable: false, unknown: true, detail: `连不上模型：${error instanceof Error ? error.message : String(error)}` };
  }

  // 只有结论明确的才缓存
  if (!result.unknown) probeCache.set(key, result);
  return result;
}

/**
 * 用当前模型识别图片里的文字。
 * 返回若干行文字；失败返回空数组（调用方会回退本地 OCR）。
 */
export async function visionOcr(jpeg: Buffer, cfg: AppConfig): Promise<string[]> {
  if (!Buffer.isBuffer(jpeg) || jpeg.length === 0) return [];
  const dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const request = buildRequest({
    baseUrl: cfg.model.baseUrl,
    apiKey: cfg.model.apiKey ?? '',
    model: cfg.model.model,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '这是直播画面或图片。只把它里面所有可见的文字按行输出，一行一条；' +
              '不要解释、不要加编号、不要描述画面、看不清就不要写。最多 12 行。',
          },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    maxTokens: 300,
    temperature: 0,
    reasoningEffort: 'none',
    timeoutMs: 30_000,
  });
  const res = await fetch(request.url, request.init);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    warn('[vision] 识图失败，将回退本地 OCR', { status: res.status, detail: detail.slice(0, 120) });
    return [];
  }
  const json = await res.json().catch(() => null);
  const raw = extractText(json);
  return raw
    .split(/\r?\n/)
    .map((s) => s.replace(/^\s*\d+[.、)]\s*/, '').replace(/^[-*•]\s*/, '').trim())
    .filter((s) => s.length >= 2)
    .slice(0, 12);
}
