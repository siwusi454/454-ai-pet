/**
 * 调 B 站直播弹幕接口发一条弹幕。
 *
 * 需要登录态：SESSDATA、bili_jct(csrf)、DedeUserID，放在本机 JSON 文件里，
 * 不进配置、不进日志。发送成功与否以平台返回的 code 为准，原因原样交回调用方。
 */
import { readFile } from 'node:fs/promises';

export interface BiliCookieSet {
  sessdata: string;
  biliJct: string;
  uid: string;
}

const ENDPOINT = 'https://api.live.bilibili.com/msg/send';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/126.0.0.0 Safari/537.36';

/** 一次 card 请求同时取昵称与头像；失败/空 uid 返回两个空串。 */
async function fetchCard(uid: string): Promise<{ name: string; face: string }> {
  if (!uid) return { name: '', face: '' };
  try {
    const res = await fetch(`https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(uid)}`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(8_000),
    });
    const json = (await res.json()) as { data?: { card?: { name?: string; face?: string } } };
    const name = json?.data?.card?.name;
    const face = json?.data?.card?.face;
    return {
      name: typeof name === 'string' ? name.trim() : '',
      face: typeof face === 'string' ? face.trim() : '',
    };
  } catch {
    return { name: '', face: '' };
  }
}

/** 拿登录账号当前的昵称（改名后能在启动时就同步，不用等读到自己的弹幕）。失败返回空串。 */
export async function fetchAccountName(uid: string): Promise<string> {
  return (await fetchCard(uid)).name;
}

/** 拿观众头像 URL（悬浮层气泡用）。失败/无头像返回空串。 */
export async function fetchBiliFace(uid: string): Promise<string> {
  return (await fetchCard(uid)).face;
}

export async function loadBiliCookies(file: string): Promise<BiliCookieSet> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw new Error(`读不到 cookie 文件：${file}`);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // 打包时放的是空占位文件：当成没登录处理，别让程序起不来
    if (raw.trim() === '') return { sessdata: '', biliJct: '', uid: '' };
    throw new Error(`cookie 文件不是合法 JSON：${file}`);
  }
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = parsed[key];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return '';
  };
  const sessdata = pick('SESSDATA', 'sessdata');
  const biliJct = pick('bili_jct', 'biliJct', 'csrf');
  const uid = pick('DedeUserID', 'dedeUserID', 'uid');
  if (!sessdata || !biliJct || !uid) {
    throw new Error('cookie 文件缺字段：需要 SESSDATA、bili_jct、DedeUserID 三项');
  }
  return { sessdata, biliJct, uid };
}

function explain(code: number, platformMessage: string): string {
  switch (code) {
    case 0:
      return '发送成功';
    case -101:
      return '账号未登录：SESSDATA 过期或填错';
    case -111:
      return 'csrf 校验失败：bili_jct 与 SESSDATA 不配套';
    case -400:
      return '请求被拒：参数不合法，或被平台风控';
    case 10030:
      return '被拒绝：内容含敏感词，或发送太快';
    case 10031:
      return '被拒绝：发言频率超过平台限制';
    case 10032:
      return '被拒绝：该直播间已开启全员禁言';
    case 10033:
      return '被拒绝：账号等级或粉丝牌不够';
    case 10024:
      return '被拒绝：弹幕被房管的过滤规则拦下';
    default:
      return `失败 code=${code}${platformMessage ? ` ${platformMessage}` : ''}`;
  }
}

export interface SendDanmakuOptions {
  roomId: number;
  text: string;
  cookies: BiliCookieSet;
  maxChars: number;
  timeoutMs?: number;
}

export async function sendLiveDanmaku(
  opts: SendDanmakuOptions,
): Promise<{ ok: boolean; detail: string }> {
  const body = opts.text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(body).length;
  if (!body) return { ok: false, detail: '弹幕内容为空，没有发送' };
  if (chars > opts.maxChars) {
    return { ok: false, detail: `弹幕太长：${chars} 字，上限 ${opts.maxChars} 字，没有发送` };
  }

  const form = new URLSearchParams({
    bubble: '0',
    msg: body,
    color: '16777215',
    mode: '1',
    fontsize: '25',
    rnd: String(Math.floor(Date.now() / 1000)),
    roomid: String(opts.roomId),
    csrf: opts.cookies.biliJct,
    csrf_token: opts.cookies.biliJct,
  });

  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': UA,
        origin: 'https://live.bilibili.com',
        referer: `https://live.bilibili.com/${opts.roomId}`,
        cookie: `SESSDATA=${opts.cookies.sessdata}; bili_jct=${opts.cookies.biliJct}; `
          + `DedeUserID=${opts.cookies.uid}`,
      },
      body: form,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch (error) {
    return { ok: false, detail: `请求失败：${error instanceof Error ? error.message : String(error)}` };
  }

  let payload: { code?: unknown; message?: unknown } | null = null;
  try {
    payload = (await response.json()) as { code?: unknown; message?: unknown };
  } catch {
    payload = null;
  }
  if (!payload || typeof payload.code !== 'number') {
    return { ok: false, detail: `HTTP ${response.status}，响应不是 B 站接口格式` };
  }
  const platformMessage = typeof payload.message === 'string' ? payload.message : '';
  return { ok: payload.code === 0, detail: explain(payload.code, platformMessage) };
}
