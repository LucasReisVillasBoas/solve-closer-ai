import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const rawModules = /^(?:(?:node:)?(?:http|https|http2|net|tls)|undici|axios|got|node-fetch|cross-fetch|superagent|@supabase\/supabase-js)(?:\/|$)/;
const globalNames = new Set(['globalThis', 'global', 'window', 'self']);
const transportNames = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']);

async function sources(dir) {
  const files = [];
  for (const entry of await readdir(resolve(root, dir), { withFileTypes: true })) {
    const name = dir + '/' + entry.name;
    if (entry.isDirectory()) files.push(...await sources(name));
    else if (/\.[cm]?[jt]sx?$/.test(name)) files.push(name);
  }
  return files;
}

function directTransport(file, code) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const findings = [];
  function flag(node, reason) {
    const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    findings.push(file + ':' + line + ' ' + reason);
  }
  function visit(node) {
    // Só a composição do gravador escolhe o transportador bruto. Os adaptadores recebem a função por injeção.
    if (ts.isIdentifier(node) && transportNames.has(node.text)) {
      const p = node.parent;
      const member = ts.isPropertyAccessExpression(p) && p.name === node;
      const declarationKey = ts.isPropertyAssignment(p) && p.name === node;
      const captureDefault = file === 'server/governance-capture.mjs' && ts.isBindingElement(p)
        && p.initializer === node && p.name.getText() === 'fetchImpl';
      const writerDefault = file === 'server/governance-remote.mjs' && ts.isParameter(p)
        && p.initializer === node && p.name.getText() === 'writerFetch';
      const rootTransport = file === 'server/governance.mjs' && member && p.expression.getText() === 'globalThis'
        && ts.isBinaryExpression(p.parent) && p.parent.left.getText() === 'options.fetchImpl';
      const governedMember = member && ['capture', 'governance'].includes(p.expression.getText()) && node.text === 'fetch';
      const deploymentRoot = file==='scripts/deployment-http.mjs' && member && p.expression.getText()==='globalThis'
        && ts.isVariableDeclaration(p.parent) && p.parent.name.getText()==='deploymentFetch';
      const realtimeFactory=file==='server/governance-realtime.mjs' && node.text==='WebSocket' && ts.isNewExpression(p) &&
        p.expression===node && ts.isArrowFunction(p.parent) && ts.isVariableDeclaration(p.parent.parent) &&
        p.parent.parent.name.getText()==='openSocket' && p.arguments?.[0]?.getText()==='url' &&
        p.arguments?.[1]?.getText()==='{headers}';
      if (!declarationKey && !captureDefault && !writerDefault && !rootTransport && !governedMember && !realtimeFactory && !deploymentRoot) {
        flag(node, 'transporte direto (' + node.text + ')');
      }
    }
    if (ts.isElementAccessExpression(node) && globalNames.has(node.expression.getText())
        && ts.isStringLiteralLike(node.argumentExpression) && transportNames.has(node.argumentExpression.text)) {
      flag(node, 'transporte global por propriedade');
    }
    const module = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require')
        ? node.arguments[0] : null;
    const inboundServer=file==='server/http-server.mjs' && ts.isImportDeclaration(node)
      && module?.text==='node:http' && node.importClause?.namedBindings?.elements?.length===1
      && node.importClause.namedBindings.elements[0].name.text==='createServer';
    if (module && ts.isStringLiteralLike(module) && rawModules.test(module.text) && !inboundServer) flag(node, 'módulo de transporte direto ' + module.text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return findings;
}

test('detecta chamadas, referência indireta ao fetch global e importação de clientes HTTP em adaptadores fictícios', () => {
  const file = 'server/fake-fixture.mjs';
  for (const sample of [
    'export const send = url => fetch(url)',
    'const direct = globalThis.fetch',
    'const direct = globalThis["fetch"]',
    'const {fetch: transport} = globalThis',
    'import {request as get} from "node:https"',
    'async function run() { const {request} = await import("undici"); return request; }',
    'const http = require("node:http")',
    'const conn = new WebSocket(endpoint)',
  ]) assert.ok(directTransport(file, sample).length > 0, sample);
  assert.deepEqual(directTransport(file, 'export const read = (url, fetchImpl) => fetchImpl(url)'), []);
  assert.deepEqual(directTransport(file, 'export const read = url => governance.fetch(url)'), []);
});

test('todo adaptador de servidor e CLI usa o transporte governado, inclusive arquivos novos', async () => {
  const files = [...await sources('server'), ...await sources('scripts'), 'vite.config.js'];
  const findings = (await Promise.all(files.map(async file => directTransport(file, await readFile(resolve(root, file), 'utf8'))))).flat();
  assert.deepEqual(findings, []);
});

test('o transporte bruto de persistência é privado ao gravador e as consultas funcionais recebem o transporte auditado', async () => {
  const files = [...await sources('server'), ...await sources('scripts'), 'vite.config.js'];
  const calls = new Map();
  for (const file of files) {
    const code = await readFile(resolve(root, file), 'utf8');
    const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(ast);
        if (['createGovernanceRemote', 'createCheckpointMiddleware', 'discoverHubSpot', 'createGovernanceAccess'].includes(name)) {
          const rows = calls.get(name) ?? [];
          rows.push([file, node.arguments.map(a => a.getText(ast))]);
          calls.set(name, rows);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  const remotes = calls.get('createGovernanceRemote') ?? [];
  assert.equal(remotes.length, 1, 'A criação do transporte de persistência pertence à composição do gravador.');
  const [[file, args]] = remotes;
  assert.equal(file, 'server/governance.mjs');
  assert.match(args[2] ?? '', /capture\.fetch\b/, 'A leitura RPC do painel deve ser auditada.');
  assert.ok(calls.get('createCheckpointMiddleware')?.some(([f, params]) => f === 'server/application.mjs' && params[1] === 'governance.fetch'));
  assert.ok(calls.get('createGovernanceAccess')?.some(([, params]) => params[1] === 'capture.fetch'));
  assert.ok(calls.get('discoverHubSpot')?.some(([f, params]) => f === 'scripts/discover-hubspot.mjs' && params[1] === 'governance.fetch'));
});
