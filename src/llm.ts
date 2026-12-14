/**
 * 各家大模型接口的适配层。
 *
 * 支持四种方言：
 *   openai     —— OpenAI 兼容（DeepSeek、通义、智谱、Kimi、硅基流动、OpenRouter、Ollama 的 /v1、LM Studio…）
 *   anthropic  —— Claude 官方 /v1/messages
 *   gemini     —— Google generateContent
 *   ollama     —— Ollama 原生 /api/chat（无 /v1 时）
 *   azure      —— Azure OpenAI（*.openai.azure.com）
 *
 * 对外只暴露 buildRequest / extractText，调用方不用管细节。
 */

export type Dialect = 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'azure';

export interface LlmOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 已拼好的 messages（role: system/user/assistant） */
  messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>;
  maxTokens: number;
  temperature?: number;
  reasoningEffort?: string;
  timeoutMs?: number;
}

export interface LlmRequest {
  url: string;
  init: RequestInit;
  dialect: Dialect;
}

const UA = 'CoopanionStandalone/1.0';

/** 按 baseUrl 判断用哪套协议。 */
export function detectDialect(baseUrl: string): Dialect {
  const u = (baseUrl || '').toLowerCase();
  if (u.includes('anthropic.com')) return 'anthropic';
  if (u.includes('generativelanguage.googleapis.com') || u.includes('generativelanguage')) return 'gemini';
  if (u.includes('.openai.azure.com')) return 'azure';
  // Ollama 原生：端口 11434 且没写 /v1
  if (u.includes(':11434') && !/\/v1(\/|$)/.test(u)) return 'ollama';
  if (/\/api\/chat$/.test(u)) return 'ollama';
  return 'openai';
}

/** 去掉末尾斜杠和用户可能误粘的 /chat/completions。 */
function trimBase(baseUrl: string): string {
  let b = (baseUrl || '').trim().replace(/\/+$/, '');
  b = b.replace(/\/chat\/completions$/i, '');
  b = b.replace(/\/messages$/i, '');
  return b;
}

/** OpenAI 兼容的完整地址：没写版本号就补 /v1。 */
function openAiUrl(baseUrl: string): string {
  const b = trimBase(baseUrl);
  const hasVersion = /\/v\d+[a-z]*(\/.*)?$/i.test(b)
    || /\/compatible-mode\/v\d+$/i.test(b)
    || /\/api\/paas\/v\d+$/i.test(b)
    || /\/openai$/i.test(b);
  return `${hasVersion ? b : `${b}/v1`}/chat/completions`;
}

/** 消息内容里的纯文字部分 */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
      .filter(Boolean).join('\n');
  }
  return '';
}

/** OpenAI 的 image_url → { mime, data }；也支持直接给 data URL */
export function imagePart(content: unknown): { mime: string; data: string } | null {
  if (!Array.isArray(content)) return null;
  for (const c of content as any[]) {
    const url = c?.image_url?.url ?? c?.url ?? '';
    if (typeof url !== 'string' || !url) continue;
    const m = /^data:([^;]+);base64,(.+)$/.exec(url);
    if (m) return { mime: m[1], data: m[2] };
    if (c?.inlineData?.data) return { mime: c.inlineData.mimeType || 'image/png', data: c.inlineData.data };
  }
  return null;
}

/** 转成 Anthropic 的 content blocks */
function toAnthropicContent(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content;
  const out: unknown[] = [];
  for (const c of content as any[]) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push({ type: 'text', text: c.text });
    else if (c?.type === 'image_url') {
      const img = imagePart([c]);
      if (img) out.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } });
    }
  }
  return out;
}

/** 转成 Gemini 的 parts */
function toGeminiParts(content: unknown): unknown[] {
  const out: unknown[] = [];
  if (typeof content === 'string') return [{ text: content }];
  if (!Array.isArray(content)) return out;
  for (const c of content as any[]) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push({ text: c.text });
    else if (c?.type === 'image_url') {
      const img = imagePart([c]);
      if (img) out.push({ inlineData: { mimeType: img.mime, data: img.data } });
    }
  }
  return out;
}

/** 转成 Ollama 的消息（图片放 images 数组） */
function toOllamaMessages(messages: Array<{ role: string; content: unknown }>): unknown[] {
  return messages.map((m) => {
    const img = imagePart(m.content);
    const base = { role: m.role, content: contentText(m.content) };
    return img ? { ...base, images: [img.data] } : base;
  });
}

/** 拼请求。 */
export function buildRequest(opts: LlmOptions): LlmRequest {
  const dialect = detectDialect(opts.baseUrl);
  const maxTokens = Math.max(16, Math.min(4096, Math.round(opts.maxTokens || 64)));
  const temperature = opts.temperature ?? 0.8;
  const system = opts.messages.filter((m) => m.role === 'system' && typeof m.content === 'string').map((m) => m.content as string).join('\n\n');
  const talk = opts.messages.filter((m) => m.role !== 'system');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': UA,
  };

  if (dialect === 'anthropic') {
    const b = trimBase(opts.baseUrl);
    headers['x-api-key'] = opts.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    return {
      dialect,
      url: `${/\/v\d+$/.test(b) ? b : `${b}/v1`}/messages`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: opts.model,
          max_tokens: maxTokens,
          temperature,
          ...(system ? { system } : {}),
          messages: talk.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toAnthropicContent(m.content) })),
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      },
    };
  }

  if (dialect === 'gemini') {
    const b = trimBase(opts.baseUrl);
    if (opts.apiKey) headers['x-goog-api-key'] = opts.apiKey;
    const root = /\/v\d+[a-z]*$/i.test(b) ? b : `${b}/v1beta`;
    return {
      dialect,
      url: `${root}/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: talk.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: toGeminiParts(m.content),
          })),
          generationConfig: { maxOutputTokens: maxTokens, temperature },
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      },
    };
  }

  if (dialect === 'ollama') {
    const b = trimBase(opts.baseUrl).replace(/\/api\/chat$/i, '');
    return {
      dialect,
      url: `${b}/api/chat`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: opts.model,
          messages: toOllamaMessages(opts.messages as Array<{ role: string; content: unknown }>),
          stream: false,
          options: { num_predict: maxTokens, temperature },
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      },
    };
  }

  if (dialect === 'azure') {
    const b = trimBase(opts.baseUrl);
    const apiVersion = /[?&]api-version=([^&]+)/.exec(opts.baseUrl)?.[1] ?? '2024-06-01';
    headers['api-key'] = opts.apiKey;
    return {
      dialect,
      url: `${b}/openai/deployments/${encodeURIComponent(opts.model)}/chat/completions?api-version=${apiVersion}`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messages: opts.messages,
          max_tokens: maxTokens,
          temperature,
          stream: false,
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      },
    };
  }

  // OpenAI 兼容
  const effort = (opts.reasoningEffort || 'none').toLowerCase();
  const isLocal = /127\.0\.0\.1|localhost|:11434|:47831/.test(opts.baseUrl);
  const isQwen = /qwen/i.test(opts.model);
  // o1 / o3 / gpt-5 这些只认 max_completion_tokens，且不接受 temperature
  const isReasoningModel = /^(o1|o3|o4|gpt-5)/i.test(opts.model);

  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: false,
  };
  if (isReasoningModel) {
    body.max_completion_tokens = maxTokens;
  } else {
    body.max_tokens = maxTokens;
    body.temperature = temperature;
  }
  // 关掉思考链：本地模型（尤其千问）不关会把 token 全花在推理上。
  // 只发给本机或千问系，别的服务可能因为未知字段直接 400。
  if (isLocal || isQwen) body.chat_template_kwargs = { enable_thinking: effort !== 'none' };
  if (effort !== 'none') body.reasoning_effort = effort;
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;

  return {
    dialect,
    url: openAiUrl(opts.baseUrl),
    init: {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    },
  };
}

/** 从各家返回体里抠出正文。 */
export function extractText(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const j = json as Record<string, any>;

  // Anthropic
  if (Array.isArray(j.content)) {
    const part = j.content.find((c: any) => c && (c.type === 'text' || typeof c.text === 'string'));
    if (part?.text) return String(part.text);
    const joined = j.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('');
    if (joined) return joined;
  }
  // Gemini
  const cand = j.candidates?.[0];
  if (cand?.content?.parts) {
    const text = cand.content.parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('');
    if (text) return text;
  }
  // Ollama 原生
  if (j.message?.content) return String(j.message.content);
  // OpenAI 兼容
  const choice = j.choices?.[0];
  if (choice?.message?.content) return String(choice.message.content);
  if (typeof choice?.text === 'string') return choice.text;
  // OpenAI Responses API
  if (Array.isArray(j.output)) {
    const text = j.output
      .flatMap((o: any) => (Array.isArray(o?.content) ? o.content : []))
      .map((c: any) => (typeof c?.text === 'string' ? c.text : ''))
      .join('');
    if (text) return text;
  }
  // 有些网关直接给
  if (typeof j.text === 'string') return j.text;
  if (typeof j.content === 'string') return j.content;
  return '';
}

/** 统一错误信息，方便面板显示。 */
export function describeError(status: number, body: string): string {
  let detail = body.slice(0, 200);
  try {
    const j = JSON.parse(body) as Record<string, any>;
    detail = j.error?.message || j.message || j.msg || j.error?.msg || detail;
  } catch {
    // 不是 JSON
  }
  const hint: Record<number, string> = {
    401: '（API Key 不对）',
    403: '（没权限或被风控）',
    404: '（地址或模型名不对）',
    429: '（限流或余额不足）',
    500: '（服务端错误）',
    502: '（网关错误）',
    503: '（服务不可用）',
  };
  return `接口 ${status}${hint[status] ?? ''}：${detail}`;
}

/**
 * 拉取服务商的模型列表，统一返回字符串数组。
 * OpenAI 兼容 / Anthropic / Gemini / Ollama 各自端点不同。
 */
export async function listModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const dialect = detectDialect(baseUrl);
  const headers: Record<string, string> = { 'user-agent': UA };
  const b = trimBase(baseUrl);
  let url = '';

  if (dialect === 'anthropic') {
    const root = /\/v\d+$/.test(b) ? b : `${b}/v1`;
    url = `${root}/models`;
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (dialect === 'gemini') {
    const root = /\/v\d+[a-z]*$/i.test(b) ? b : `${b}/v1beta`;
    url = `${root}/models?key=${encodeURIComponent(apiKey)}`;
  } else if (dialect === 'ollama') {
    url = `${b.replace(/\/api\/chat$/i, '')}/api/tags`;
  } else {
    const hasVersion = /\/v\d+[a-z]*(\/.*)?$/i.test(b)
      || /\/compatible-mode\/v\d+$/i.test(b)
      || /\/api\/paas\/v\d+$/i.test(b);
    url = `${hasVersion ? b : `${b}/v1`}/models`;
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(describeError(res.status, text));
  const json = JSON.parse(text) as Record<string, unknown>;

  const ids: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v && !ids.includes(v)) ids.push(v);
  };
  const rows = (json.data ?? json.models ?? []) as Array<Record<string, unknown>>;
  for (const m of rows) push(m?.id ?? m?.name ?? m?.model);

  return ids
    .map((s) => s.replace(/^models\//, ''))
    .filter((s) => s && !s.includes('embed'));
}
