import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';

const root = new URL('../packages/electron/dist/renderer/', import.meta.url);
const contentTypes = {js: 'text/javascript', css: 'text/css'};
const extensionPattern = /\.(js|css)$/;
function contentType(pathname) {
  const extension = extensionPattern.exec(pathname)?.[1];
  return contentTypes[extension] ?? 'text/html';
}

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:5179');
  const file = new URL(url.pathname === '/' ? 'index.html' : `.${url.pathname}`, root);
  if (!file.href.startsWith(root.href)) {
    response.writeHead(403).end();
    return;
  }

  try {
    const body = await readFile(fileURLToPath(file));
    response.writeHead(200, {'Content-Type': contentType(file.pathname)}).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(5179, '127.0.0.1');
