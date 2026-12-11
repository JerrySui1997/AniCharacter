import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const editor = new URL('../AniCharacter.html', import.meta.url);
const kit = new URL('../assets/local/groza-pack.js', import.meta.url);
const landmarkPack = new URL('../assets/local/anime-landmarks.js', import.meta.url);
const models = new Map([
  'Studio character.glb', 'Fixed body.glb', 'Groza base.glb', 'Stylized Woman original.glb',
  'Groza P2 original reference.glb', 'Groza P2 blockout.glb',
].map(name => ['/assets/local/standardized/' + encodeURIComponent(name), new URL('../assets/local/standardized/' + encodeURIComponent(name), import.meta.url)]));
const port = Number(process.env.PORT || 4163);
const server = createServer(async (req, res) => {
  const route = req.url?.split('?')[0];
  const packRequested = route === '/assets/local/groza-pack.js';
  const landmarkRequested = route === '/assets/local/anime-landmarks.js';
  const model = models.get(route);
  if (!['GET', 'HEAD'].includes(req.method) || (!packRequested && !landmarkRequested && !model && route !== '/' && route !== '/AniCharacter.html')) {
    res.writeHead(404).end();
    return;
  }
  try {
    const script = packRequested ? kit : landmarkRequested ? landmarkPack : null;
    const body = await readFile(script ?? model ?? editor);
    const type = model ? 'model/gltf-binary' : (script ? 'text/javascript' : 'text/html') + '; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    if (packRequested && error.code === 'ENOENT') res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end();
    else if (model && error.code === 'ENOENT') res.writeHead(404).end();
    else res.writeHead(503, { 'Content-Type': 'text/plain' }).end('Run the local editor build before starting the server.');
  }
});
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log('AniCharacter Studio: http://127.0.0.1:' + server.address().port));
