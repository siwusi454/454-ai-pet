/**
 * B 站扫码登录：生成二维码 → 轮询确认 → 拿到 SESSDATA / bili_jct / DedeUserID → 写进 cookie 文件。
 * 流程照 B 站世界里的扫码登录（passport.bilibili.com），不碰短信验证码（那条要过极验）。
 */
import { writeFile } from 'node:fs/promises';

const PASSPORT = 'https://passport.bilibili.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/126.0.0.0 Safari/537.36';

export interface QrStart {
  url: string;
  key: string;
}

export interface QrCookies {
  sessdata: string;
  biliJct: string;
  uid: string;
}

export interface QrPollResult {
  phase: 'waiting' | 'scanned' | 'done' | 'expired' | 'failed';
  error?: string;
  cookies?: QrCookies;
}

async function fetchJson(path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${PASSPORT}${path}`, {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`B 站账号接口 HTTP ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function cookieValue(setCookies: readonly string[], name: string): string {
  for (const line of setCookies) {
    const pair = line.split(';', 1)[0];
    const eq = pair.indexOf('=');
    if (eq > 0 && pair.slice(0, eq).trim() === name) {
      const value = pair.slice(eq + 1).trim();
      if (value) return value;
    }
  }
  return '';
}

/** 生成二维码，返回扫码链接与轮询 key。 */
export async function startQrLogin(): Promise<QrStart> {
  const body = await fetchJson('/x/passport-login/web/qrcode/generate');
  const data = obj(body.data);
  if (body.code !== 0 || !data.url || !data.qrcode_key) {
    throw new Error(`B 站没给二维码：code=${String(body.code)} ${String(body.message ?? '')}`);
  }
  return { url: String(data.url), key: String(data.qrcode_key) };
}

/** 查一次登录状态；成功时从响应 cookie 里取三个值。 */
export async function pollQrLogin(key: string): Promise<QrPollResult> {
  const response = await fetch(
    `${PASSPORT}/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
    {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10_000),
    },
  );
  const body = (await response.json()) as { code?: number; message?: string; data?: { code?: number; message?: string } };
  const code = body?.data?.code ?? body?.code;
  if (code === 86101) return { phase: 'waiting' };
  if (code === 86090) return { phase: 'scanned' };
  if (code === 86038) return { phase: 'expired' };
  if (code !== 0) return { phase: 'failed', error: `code=${String(code)} ${String(body?.message ?? body?.data?.message ?? '')}` };

  const cookies = response.headers.getSetCookie();
  const sessdata = cookieValue(cookies, 'SESSDATA');
  const biliJct = cookieValue(cookies, 'bili_jct');
  const uid = cookieValue(cookies, 'DedeUserID');
  if (!sessdata) return { phase: 'failed', error: '确认了登录，但响应里没有 SESSDATA' };
  return { phase: 'done', cookies: { sessdata, biliJct, uid } };
}

/** 把三个值写进 cookie JSON 文件。 */
export async function writeCookies(file: string, cookies: QrCookies): Promise<void> {
  const payload = `${JSON.stringify({
    SESSDATA: cookies.sessdata,
    bili_jct: cookies.biliJct,
    DedeUserID: cookies.uid,
  }, null, 2)}\n`;
  await writeFile(file, payload, 'utf8');
}
