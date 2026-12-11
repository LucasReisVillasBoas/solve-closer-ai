import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);
const files = await readdir(dist, { recursive: true });
assert.ok(files.every(file => !file.split(/[\\/]/).some(part =>
  part === '.local' || part === '.git' || /^\.env(?:\.|$)|\.(?:crt|pem)$/i.test(part))), 'O build deve excluir arquivos privados');
const html = await readFile(new URL('index.html', dist), 'utf8');
assert.match(html, /http-equiv="Content-Security-Policy"/);
for (const directive of ["default-src 'none'", "connect-src 'self'", "style-src 'self'", "script-src 'self'"]) {
  assert.ok(html.includes(directive), directive);
}
assert.match(html, /connect-src 'self';/);
assert.doesNotMatch(html, /unsafe-inline|unsafe-eval|localhost|127\.0\.0\.1|%MESA_CSP%/);
for (const [, path] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
  assert.match(path, /^\.\/assets\//);
  await readFile(new URL(path, dist));
}
const playbook = await readFile(new URL('playbook-operacional.html', dist));
const demo = await readFile(new URL('../demo/playbook-operacional.html', import.meta.url));
assert.ok(playbook.equals(demo), 'O build deve distribuir exclusivamente o playbook fictício desta aplicação');
const fontLicense = await readFile(new URL('assets/Montserrat-OFL.txt', dist));
assert.deepEqual(fontLicense, await readFile(new URL('../src/design-system/Montserrat-OFL.txt', import.meta.url)));
console.log('CSP de produção, recursos locais e playbook de demonstração conferidos.');
