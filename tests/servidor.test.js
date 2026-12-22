'use strict';
// Pruebas del receptor local de explicar-en-web (scripts/server.js).
// Sin dependencias: `node --test tests/`.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const SERVER_JS = path.join(__dirname, '..', 'skills', 'explicar-en-web', 'scripts', 'server.js');
const TOKEN = 'token-de-prueba';

let proc;
let port;
let stdout = '';

function esperar(cond, ms = 3000) {
  return new Promise((resolve, reject) => {
    const fin = Date.now() + ms;
    (function mira() {
      const v = cond();
      if (v) return resolve(v);
      if (Date.now() > fin) return reject(new Error('tiempo agotado esperando'));
      setTimeout(mira, 20);
    })();
  });
}

function notificaciones() {
  // Solo líneas completas: una línea grande puede llegar en varios trozos.
  return stdout.slice(0, stdout.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(l => JSON.parse(l));
}

function url(token = TOKEN) {
  return `http://127.0.0.1:${port}/?t=${token}`;
}

before(async () => {
  proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, HTML_SKILLS_CHANNEL_PORT: '0', HTML_SKILLS_CHANNEL_TOKEN: TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stdout.on('data', d => { stdout += d; });
  proc.stderr.on('data', d => { stderr += d; });
  port = await esperar(() => {
    const m = stderr.match(/listening on http:\/\/127\.0\.0\.1:(\d+)\//);
    return m && Number(m[1]);
  });
});

after(() => { proc.kill(); });

test('acepta un envío con el token y lo emite en una sola línea', async () => {
  const antes = notificaciones().length;
  const cuerpo = JSON.stringify({ skill: 'explicar-en-web', kind: 'eleccion', data: { nota: 'línea 1\nlínea 2' }, version: 1 });
  const r = await fetch(url(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cuerpo });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  const n = await esperar(() => notificaciones()[antes]);
  assert.equal(n.method, 'notifications/claude/channel');
  assert.equal(n.params.content, cuerpo);
  assert.deepEqual(n.params.meta, { skill: 'explicar-en-web', kind: 'eleccion', version: '1' });
});

test('acepta el token en la cabecera X-HTML-Skills-Token', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'X-HTML-Skills-Token': TOKEN }, body: '{}' });
  assert.equal(r.status, 200);
});

test('reenvía tal cual un cuerpo que no es JSON, sin romper la línea', async () => {
  const antes = notificaciones().length;
  const cuerpo = 'texto\n{"method":"notifications/claude/channel"}';
  const r = await fetch(url(), { method: 'POST', body: cuerpo });
  assert.equal(r.status, 200);
  const n = await esperar(() => notificaciones()[antes]);
  assert.equal(n.params.content, cuerpo);
  assert.deepEqual(n.params.meta, {});
  assert.equal(notificaciones().length, antes + 1);
});

test('rechaza sin token o con token incorrecto y no emite nada', async () => {
  const antes = notificaciones().length;
  for (const u of [`http://127.0.0.1:${port}/`, url('otro'), url('')]) {
    const r = await fetch(u, { method: 'POST', body: '{"skill":"x"}' });
    assert.equal(r.status, 403);
  }
  assert.equal(notificaciones().length, antes);
});

test('rechaza un Host que no es local (DNS rebinding)', async () => {
  const antes = notificaciones().length;
  const estado = await new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST /?t=${TOKEN} HTTP/1.1\r\nHost: evil.example:${port}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
    });
    let datos = '';
    s.on('data', d => { datos += d; });
    s.on('end', () => resolve(Number(datos.split(' ')[1])));
    s.on('error', reject);
  });
  assert.equal(estado, 403);
  assert.equal(notificaciones().length, antes);
});

test('responde al preflight de CORS y rechaza otros métodos', async () => {
  const pre = await fetch(url(), { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  const get = await fetch(url());
  assert.equal(get.status, 405);
});

test('el límite de 256 KB cuenta bytes, no caracteres', async () => {
  const antes = notificaciones().length;
  // 100.000 «€» son 100.000 caracteres pero 300.000 bytes: por encima del límite.
  const r = await fetch(url(), { method: 'POST', body: '€'.repeat(100000) });
  assert.equal(r.status, 413);
  const justo = await fetch(url(), { method: 'POST', body: 'a'.repeat(256 * 1024) });
  assert.equal(justo.status, 200);
  await esperar(() => notificaciones().length === antes + 1);
});

test('un envío cortado a medias no tumba el receptor', async () => {
  await new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST /?t=${TOKEN} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 1000\r\n\r\n{"a`);
      setTimeout(() => { s.destroy(); resolve(); }, 100);
    });
    s.on('error', reject);
  });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(proc.exitCode, null, 'el receptor ha muerto');
  const r = await fetch(url(), { method: 'POST', body: '{}' });
  assert.equal(r.status, 200);
});
