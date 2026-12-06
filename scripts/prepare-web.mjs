import { cpSync, mkdirSync, rmSync } from 'node:fs';
rmSync('web', { recursive: true, force: true });
mkdirSync('web', { recursive: true });
for (const f of ['index.html', 'core.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-1024.png']) {
  cpSync(f, `web/${f}`);
}
console.log('web/ prepared');
