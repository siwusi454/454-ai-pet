/**
 * B 站直播「看」模块：用 ffmpeg 从直播流里抓一帧 JPEG，供后台观看。
 * 不做常驻窗口截图，而是按需连一次流取一帧，缩到 360 高，省资源。
 */
import { spawn } from 'node:child_process';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/126.0.0.0 Safari/537.36';

export { fetchStreamUrl } from './listen.ts';

/** 抓一帧 JPEG；失败或超时返回 null。 */
export function grabFrame(ffmpegPath: string, streamUrl: string, timeoutMs = 15_000): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const args = [
      '-loglevel', 'error',
      '-user_agent', UA,
      '-headers', 'Referer: https://live.bilibili.com/\r\n',
      '-i', streamUrl,
      '-frames:v', '1',
      '-vf', 'scale=-2:360',
      '-q:v', '6',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      'pipe:1',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(null);
      return;
    }

    const chunks: Buffer[] = [];
    let done = false;
    const finish = (value: Buffer | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(null);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', () => finish(null));
    child.on('exit', (code) => {
      if (done) return;
      const bytes = Buffer.concat(chunks);
      finish(code === 0 && bytes.length > 100 ? bytes : null);
    });
  });
}

export { UA };
