import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Resolve the browser bundle without enumerating the Windows workspace's ancestors. */
export const nodeResolver = {
  name: 'node-resolution',
  setup(api) {
    api.onResolve({ filter: /.*/ }, args => {
      const local = args.kind === 'entry-point' || args.path.startsWith('.') || path.isAbsolute(args.path);
      const file = local ? path.resolve(args.resolveDir, args.path) : fileURLToPath(import.meta.resolve(args.path));
      return { path: file, namespace: 'node-resolved' };
    });
    api.onLoad({ filter: /.*/, namespace: 'node-resolved' }, async ({ path: file }) => ({
      contents: await readFile(file),
      loader: path.extname(file) === '.glb' ? 'base64' : 'js',
      resolveDir: path.dirname(file),
    }));
  },
};
