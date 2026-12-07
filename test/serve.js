import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative, extname, sep } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = resolve(root, '.' + (path === '/' ? '/test/preview.html' : path));
    if (relative(root, file).split(sep).includes('..') || !types[extname(file)]) {
      res.writeHead(404).end();
      return;
    }
    const data = await readFile(file);
    res
      .writeHead(200, {
        'Content-Type': types[extname(file)] + '; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(Number(process.env.STORYGRID_PORT) || 0, '127.0.0.1', () =>
  console.log('StoryGrid 预览 http://127.0.0.1:' + server.address().port + '/test/preview.html'),
);
