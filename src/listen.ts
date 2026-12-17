/**
 * B 站直播「听」模块：拉流 → ffmpeg 转 16k 单声道 PCM → SenseVoice（sherpa-onnx）离线识别。
 *
 * 复用 Coopanion 内置的 SenseVoice Small int8 模型与 sherpa-onnx 运行库，
 * 因此不需要再下载 X-ASR。识别是「离线分段」：攒够一段就整段转写，不是逐字流式。
 *
 * 仍是第一版草稿，API 形状按 sherpa-onnx-node 文档写，未在真实环境跑过。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/126.0.0.0 Safari/537.36';

/** 探测 CDN 节点首包的超时（毫秒）。 */
const PROBE_TIMEOUT_MS = 3_000;

export interface StreamInfo {
  url: string;
  protocol: string;
}

/** 拿主播昵称（房间信息接口）。失败返回空串，调用方回退到「主播」。 */
export async function fetchAnchorName(roomId: number): Promise<string> {
  const api =
    'https://api.live.bilibili.com/xlive/web-room/v1/index/getRoomBaseInfo'
    + `?req_biz=web&room_ids=${roomId}`;
  try {
    const response = await fetch(api, {
      headers: { 'user-agent': UA, referer: `https://live.bilibili.com/${roomId}` },
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await response.json()) as {
      code?: number;
      data?: { by_room_ids?: Record<string, { uname?: string }> };
    };
    if (json.code !== 0) return '';
    const map = json.data?.by_room_ids ?? {};
    for (const key of Object.keys(map)) {
      const name = map[key]?.uname;
      if (typeof name === 'string' && name.trim()) return name.trim();
    }
  } catch {
    // 忽略：调用方回退到「主播」
  }
  return '';
}

/** 用 B 站 playurl 接口拿直播流地址；qn=80(流畅) 只要大致能看清画面文字即可，音频不变，下载量最小。 */
export async function fetchStreamUrl(roomId: number): Promise<StreamInfo> {
  const api =
    'https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo'
    + `?room_id=${roomId}&protocol=0,1&format=0,1,2&codec=0,1&qn=80&platform=web&ptype=8`;
  const response = await fetch(api, {
    headers: { 'user-agent': UA, referer: `https://live.bilibili.com/${roomId}` },
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await response.json()) as {
    code?: number;
    message?: string;
    data?: { playurl_info?: { playurl?: { stream?: StreamBlock[] } } };
  };
  const stream = json?.data?.playurl_info?.playurl?.stream;
  if (json.code !== 0 || !Array.isArray(stream) || stream.length === 0) {
    throw new Error(`没拉到直播流：code=${json.code ?? '?'} ${json.message ?? ''}`);
  }
  for (const block of stream) {
    const formats = block?.format;
    if (!Array.isArray(formats)) continue;
    for (const format of formats) {
      const codec = format?.codec?.[0];
      const base = codec?.base_url ?? '';
      const urlInfo = codec?.url_info ?? [];
      const candidates: string[] = [];
      for (const info of urlInfo) {
        const url = `${info?.host ?? ''}${base}${info?.extra ?? ''}`;
        if (typeof url === 'string' && url.startsWith('http')) candidates.push(url);
      }
      if (candidates.length) {
        // 同一档位有多个 CDN 节点：并发探测首包时间，挑最快的（不同节点能差好几秒）。
        const best = await pickFastestHost(candidates);
        return { url: best, protocol: format?.format_name ?? 'flv' };
      }
    }
  }
  throw new Error('直播流结构里没有可用的播放地址');
}

/** 探测一个地址的首包耗时（毫秒）；失败返回 Infinity。 */
async function probeTtfb(url: string): Promise<number> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, referer: 'https://live.bilibili.com/', range: 'bytes=0-2047' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // 拿到响应头就算数；把 body 丢掉，别真下载。
    try {
      await res.body?.cancel();
    } catch {
      // 忽略
    }
    return res.ok || res.status === 206 ? Date.now() - started : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** 并发探测多个 CDN 节点，返回首包最快的那个；全失败就用第一个。 */
async function pickFastestHost(urls: string[]): Promise<string> {
  if (urls.length === 1) return urls[0];
  const results = await Promise.all(urls.map(async (url) => ({ url, ms: await probeTtfb(url) })));
  results.sort((a, b) => a.ms - b.ms);
  const best = results[0];
  if (!Number.isFinite(best.ms)) return urls[0];
  return best.url;
}

interface StreamBlock {
  format?: Array<{
    format_name?: string;
    codec?: Array<{ base_url?: string; url_info?: Array<{ host?: string; extra?: string }> }>;
  }>;
}

/** 音频预处理：砍掉低频（鼓/贝斯）和高频（镲），再把 BGM 的峰值压下去，让主播人声更突出。 */
const AUDIO_FILTER = [
  'highpass=f=180',
  'lowpass=f=4200',
  'acompressor=threshold=-22dB:ratio=4:attack=5:release=150:makeup=4',
  'dynaudnorm=f=250:g=8:p=0.9',
].join(',');

/** 起一个 ffmpeg，把直播流转成 16k 单声道 s16le 从 stdout 吐字节。 */
export function startFfmpeg(
  ffmpegPath: string,
  streamUrl: string,
  onChunk: (chunk: Buffer) => void,
  onExit: (code: number | null) => void,
  onStderr?: (chunk: Buffer) => void,
): ChildProcess {
  const args = [
    '-loglevel', 'error',
    '-user_agent', UA,
    '-headers', 'Referer: https://live.bilibili.com/\r\n',
    // 注意：别加 -probesize / -analyzeduration / -flags low_delay 这类「低延迟」参数——
    // 实测它们会让拉流进程不出音频（11-05 11:40 那轮 70 分钟 0 条转写就是这么来的）。
    '-i', streamUrl,
    '-vn',
    '-af', AUDIO_FILTER,
    '-acodec', 'pcm_s16le',
    '-ar', '16000',
    '-ac', '1',
    '-f', 's16le',
    'pipe:1',
  ];
  const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', onChunk);
  if (onStderr) child.stderr.on('data', onStderr);
  child.on('exit', (code) => onExit(code));
  return child;
}

/** 把 s16le 字节转成 Float32Array。 */
export function pcmToFloat(chunk: Buffer): Float32Array {
  const int16 = new Int16Array(chunk.buffer, chunk.byteOffset, Math.floor(chunk.length / 2));
  const out = new Float32Array(int16.length);
  for (let index = 0; index < int16.length; index += 1) out[index] = int16[index] / 32768;
  return out;
}

let sherpa: any | null = null;

/** Coopanion 自带 sherpa-onnx 的入口；用绝对路径加载，避开扩展 node_modules 里没有它的限制。 */
/** sherpa-onnx 的候选入口：应用自带优先，其次本机 Coopanion，最后按包名解析 */
const SHERPA_CANDIDATES = [
  'file://' + new URL('./runtime/sherpa-onnx-node/sherpa-onnx.js', import.meta.url).pathname.replace(/^\//, ''),
  'file:///D:/Coopanion/resources/app/node_modules/sherpa-onnx-node/sherpa-onnx.js',
  'sherpa-onnx-node',
];

export async function loadSherpa(): Promise<{ mod: any; error: string | null }> {
  if (sherpa) return { mod: sherpa, error: null };
  let lastError = '';
  for (const candidate of SHERPA_CANDIDATES) {
    try {
      const mod = await import(candidate);
      sherpa = mod?.default ?? mod;
      return { mod: sherpa, error: null };
    } catch (error) {
      lastError = `${candidate}：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { mod: null, error: `sherpa-onnx 加载失败（${lastError}）` };
}

/**
 * 一个 SenseVoice 识别会话：做能量 VAD，把说话切成一段一段，每段只解码一次。
 * 说完（静音 400ms）立刻出结果，不用等固定的识别间隔。
 */
const SAMPLE_RATE = 16000;
/** 一段语音最长多少秒（超过强制切，防止一直不停顿时无限长）。 */
const MAX_SEGMENT_SECONDS = 8;
/** 一段语音最短多少秒（太短丢弃，多半是噪音）。 */
const MIN_SEGMENT_SECONDS = 0.4;
/** 静音多久算一句话说完。 */
const SILENCE_END_MS = 300;

/** 语气词/口水词：句中独立出现时删掉（不含「哈/嘿」，避免误伤「哈喽」这类词）。 */
const FILLER_RE = /[嗯哦噢喔呃额唉诶欸哎啊呀]+/g;
/** SenseVoice 会在文本里带 <|zh|><|NEUTRAL|><|Speech|> 这类标记，先去掉。 */
const TAG_RE = /<\|[^>]*\|>/g;

/** 清理转写文本：去标记 → 去开头/标点后的语气词 → 收敛重复标点。 */
export function cleanTranscript(text: string): string {
  let out = text.replace(TAG_RE, ' ');
  // 句首 / 标点后 / 空格后的语气词（连同它后面的标点）删掉
  out = out.replace(
    new RegExp(`(^|[，。！？、；：\\s])${FILLER_RE.source}[，。！？、；：\\s]*`, 'g'),
    '$1',
  );
  // 句尾的语气词删掉
  out = out.replace(new RegExp(`[，。！？、；：\\s]*${FILLER_RE.source}$`, 'g'), '');
  // 连续标点收敛成一个
  out = out.replace(/([，。！？])[，。！？、；：]+/g, '$1');
  return out
    .replace(/^[，。！？、；：\s]+/, '')
    .replace(/[，。！？、；：\s]+$/, '')
    .trim();
}

export class SenseVoiceSession {
  private recognizer: any;

  private lastText = '';

  private onLog: ((message: string) => void) | null;

  /** 音量阈值（0 = 完全自动）：作为自适应阈值的上限。 */
  private minVolume: number;

  /** 是否去掉转写里的语气词（嗯/哦/啊…）。 */
  private stripFillers: boolean;

  /** 最近若干次的音量采样（每 100ms 一个），用来估计环境底噪。 */
  private volumes: number[] = [];

  private static readonly VOLUME_WINDOW = 60;

  /** 还没凑满一帧（100ms）的音频。 */
  private pending = new Float32Array(0);

  /** 当前语音段的采样。 */
  private speech: number[] = [];

  private inSpeech = false;

  private silenceMs = 0;

  /** 串行化 push，避免并发改状态。 */
  private chain: Promise<unknown> = Promise.resolve();

  /** 自适应阈值：只允许**往下调**（低于面板值），永远不高于它。
   *  面板设太高时自动放宽到「最近音量中位数 × 0.6」，避免一次设高就整段识别不到。 */
  private adaptiveThreshold(): number {
    const floor = this.minVolume > 0 ? this.minVolume : 2;
    if (this.volumes.length < 5) return floor;
    const sorted = [...this.volumes].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const relaxed = Math.max(1.5, median * 0.6);
    return Math.min(floor, relaxed);
  }

  constructor(recognizer: any, onLog?: (message: string) => void, minVolume = 0, stripFillers = true) {
    this.recognizer = recognizer;
    this.onLog = onLog ?? null;
    this.minVolume = Number.isFinite(minVolume) ? Math.min(100, Math.max(0, minVolume)) : 0;
    this.stripFillers = stripFillers;
  }

  setMinVolume(minVolume: number): void {
    this.minVolume = Number.isFinite(minVolume) ? Math.min(100, Math.max(0, minVolume)) : 0;
  }

  /**
   * 再开一个独立会话，共用同一个 recognizer。
   * 抖音和 B 站两路音频各跑各的 VAD 状态，又不重复加载模型。
   */
  fork(onLog?: (message: string) => void, minVolume = 0, stripFillers = true): SenseVoiceSession {
    return new SenseVoiceSession(this.recognizer, onLog ?? this.onLog, minVolume, stripFillers);
  }

  /** 最近一段音频的「音量」（RMS × 100，0~100）。 */
  private volumeOf(samples: Float32Array | number[]): number {
    if (!samples.length) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = (samples as ArrayLike<number>)[i];
      sum += v * v;
    }
    return Math.sqrt(sum / samples.length) * 100;
  }

  /** 解码一段语音，返回文字（含 SenseVoice 的音频事件）。 */
  private async decodeSegment(samples: Float32Array): Promise<{ text: string; event: string } | null> {
    try {
      const stream = this.recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
      await this.recognizer.decodeAsync(stream);
      const result = this.recognizer.getResult(stream);
      const raw = (result && typeof result.text === 'string' ? result.text : '').trim();
      const text = this.stripFillers ? cleanTranscript(raw) : raw.replace(TAG_RE, ' ').trim();
      const event = result && typeof result.event === 'string' ? result.event : '';
      if (text && text !== this.lastText) {
        this.lastText = text;
        return { text, event };
      }
      return null;
    } catch (error) {
      this.onLog?.(`识别出错：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** 处理一帧（100ms）：能量 VAD 判断说话起止，说完一整句就解码一次。 */
  private async processFrame(frame: Float32Array): Promise<{ text: string; event: string } | null> {
    const volume = this.volumeOf(frame);
    this.volumes.push(volume);
    if (this.volumes.length > SenseVoiceSession.VOLUME_WINDOW) this.volumes.shift();
    const loud = volume >= this.adaptiveThreshold();

    if (loud) {
      this.inSpeech = true;
      this.silenceMs = 0;
    } else if (this.inSpeech) {
      this.silenceMs += 100;
    }
    if (this.inSpeech) {
      for (let i = 0; i < frame.length; i += 1) this.speech.push(frame[i]);
    }

    const tooLong = this.speech.length >= SAMPLE_RATE * MAX_SEGMENT_SECONDS;
    const ended = this.inSpeech && this.silenceMs >= SILENCE_END_MS;
    if (!ended && !tooLong) return null;

    const segment = new Float32Array(this.speech);
    this.speech = [];
    this.inSpeech = false;
    this.silenceMs = 0;
    if (segment.length < SAMPLE_RATE * MIN_SEGMENT_SECONDS) return null;
    return this.decodeSegment(segment);
  }

  /** 送一段 PCM 字节；按 100ms 帧做能量 VAD，一说完就解码一次并返回文字。 */
  async push(chunk: Buffer): Promise<{ text: string; event: string } | null> {
    const run = () => this.pushInternal(chunk);
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p as Promise<{ text: string; event: string } | null>;
  }

  private async pushInternal(chunk: Buffer): Promise<{ text: string; event: string } | null> {
    const floats = pcmToFloat(chunk);
    const merged = new Float32Array(this.pending.length + floats.length);
    merged.set(this.pending);
    merged.set(floats, this.pending.length);

    const frameSize = Math.floor(SAMPLE_RATE / 10);
    let offset = 0;
    let result: { text: string; event: string } | null = null;
    while (merged.length - offset >= frameSize) {
      const frame = merged.subarray(offset, offset + frameSize);
      offset += frameSize;
      const r = await this.processFrame(frame);
      if (r) result = r;
    }
    this.pending = merged.slice(offset);
    return result;
  }
}

/** 加载 SenseVoice 模型，返回识别会话或明确错误。 */
export async function createSenseVoiceSession(
  modelDir: string,
  onLog?: (message: string) => void,
  minVolume = 0,
  stripFillers = true,
): Promise<{ session: SenseVoiceSession | null; error: string | null }> {
  const { mod, error } = await loadSherpa();
  if (error || !mod || typeof mod.OfflineRecognizer !== 'function') {
    return { session: null, error: error ?? 'sherpa-onnx 里没有 OfflineRecognizer' };
  }
  const model = join(modelDir, 'model.int8.onnx');
  const tokens = join(modelDir, 'tokens.txt');
  try {
    const recognizer = new mod.OfflineRecognizer({
      modelConfig: {
        senseVoice: {
          model,
          useInverseTextNormalization: 1,
        },
        tokens,
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
    });
    return { session: new SenseVoiceSession(recognizer, onLog, minVolume, stripFillers), error: null };
  } catch (err) {
    return {
      session: null,
      error: `SenseVoice 模型加载失败（${err instanceof Error ? err.message : String(err)}）; model=${model}; tokens=${tokens}`,
    };
  }
}
