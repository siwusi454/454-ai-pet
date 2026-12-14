import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = 'D:/CoopanionStandalone/dist';
const server = createServer(async (req, res) => {
  const p = join(ROOT, decodeURIComponent((req.url ?? '/').split('?')[0]));
  try {
    const buf = await readFile(p);
    res.writeHead(200);
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('no');
  }
});
server.listen(8899, '127.0.0.1', () => console.log('update server on 8899'));
