import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { createServerEnvironment } from './server/environment.mjs';
import react from '@vitejs/plugin-react';
import {installApplication} from './server/application.mjs';

const playbook = 'playbook-operacional.html';
const root = fileURLToPath(new URL('.', import.meta.url));
const demo = new URL('./demo/' + playbook, import.meta.url);
const fontLicense = new URL('./src/design-system/Montserrat-OFL.txt', import.meta.url);
const local = { host: '127.0.0.1', strictPort: true };
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'";
const devPolicy = policy.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:5173");

function installLocal(server) {
  const environment=createServerEnvironment(server.config.mode,root);
  installApplication(server,{environment});
}

export default defineConfig(({ command }) => ({
  base: './',
  server: { ...local, port: 5173, fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] } },
  preview: { ...local, port: 4173, headers: { 'X-Solve-Mesa': 'copilot-negociador-v1' } },
  plugins: [react(), {
    name: 'solve-local-assets',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html.replace('%MESA_CSP%', command === 'serve' ? devPolicy : policy);
      }
    },
    configureServer: installLocal,
    configurePreviewServer: installLocal,
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: playbook, source: readFileSync(demo) });
      this.emitFile({ type: 'asset', fileName: 'assets/Montserrat-OFL.txt', source: readFileSync(fontLicense) });
    }
  }]
}));
