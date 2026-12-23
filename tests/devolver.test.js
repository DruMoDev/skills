'use strict';
// Pruebas de assets/devolver.js (lo que la página usa para devolver el resultado).
// Se ejecuta en un contexto con un `window` y un `document` mínimos, sin navegador.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FUENTE = fs.readFileSync(
  path.join(__dirname, '..', 'skills', 'explicar-en-web', 'assets', 'devolver.js'), 'utf8');

function elemento(tag) {
  const el = {
    tag, style: {}, attrs: {}, hijos: [], textContent: '', value: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener() {},
    appendChild(h) { this.hijos.push(h); return h; },
    append(...hs) { this.hijos.push(...hs); },
    remove() {},
    focus() {},
    select() {},
  };
  return el;
}

// opciones: fetch (función), portapapeles ('ok' | 'falla'), execCommand (bool)
function pagina({ fetch, portapapeles = 'ok', execCommand = false } = {}) {
  const copiado = [];
  const body = elemento('body');
  const window = {};
  const contexto = {
    window,
    document: {
      body,
      createElement: elemento,
      execCommand: () => execCommand,
    },
    navigator: {
      platform: 'Linux',
      clipboard: {
        writeText: async t => {
          if (portapapeles === 'falla') throw new Error('NotAllowedError');
          copiado.push(t);
        },
      },
    },
    fetch: fetch || (async () => { throw new Error('no debería llamarse'); }),
    setTimeout: () => 0, // los avisos no hacen falta en las pruebas
  };
  vm.runInNewContext(FUENTE, contexto);
  return { window, copiado, body };
}

const ENVIO = { skill: 'explicar-en-web', kind: 'eleccion', data: { elegidas: ['b'], nota: 'la 2' }, version: 1 };

test('con receptor: hace POST del JSON compacto y no toca el portapapeles', async () => {
  const llamadas = [];
  const p = pagina({ fetch: async (url, o) => { llamadas.push({ url, o }); return { ok: true, status: 200 }; } });
  p.window.__CLAUDE_SUBMIT_URL__ = 'http://127.0.0.1:1234/?t=abc';
  const avisos = [];
  const via = await p.window.submitToClaude(ENVIO, { onResult: m => avisos.push(m) });
  assert.equal(via, 'server');
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].url, 'http://127.0.0.1:1234/?t=abc');
  assert.equal(llamadas[0].o.method, 'POST');
  assert.equal(llamadas[0].o.body, JSON.stringify(ENVIO));
  assert.deepEqual(p.copiado, []);
  assert.deepEqual(avisos, ['Enviado.']);
});

test('si el receptor rechaza o no contesta, copia al portapapeles y lo dice', async () => {
  for (const fetch of [async () => ({ ok: false, status: 403 }), async () => { throw new TypeError('Failed to fetch'); }]) {
    const p = pagina({ fetch });
    p.window.__CLAUDE_SUBMIT_URL__ = 'http://127.0.0.1:1234/?t=abc';
    const avisos = [];
    const via = await p.window.submitToClaude(ENVIO, { onResult: m => avisos.push(m) });
    assert.equal(via, 'clipboard');
    assert.deepEqual(JSON.parse(p.copiado[0]), ENVIO);
    assert.match(avisos[0], /^No he podido enviarlo directamente \((HTTP 403|sin respuesta)\)/);
  }
});

test('sin receptor va directo al portapapeles, con los mensajes de la página', async () => {
  const p = pagina();
  p.window.__CLAUDE_CLIPBOARD_MESSAGE__ = 'Mensaje propio de la página';
  const avisos = [];
  const via = await p.window.submitToClaude(ENVIO, { onResult: m => avisos.push(m) });
  assert.equal(via, 'clipboard');
  assert.deepEqual(JSON.parse(p.copiado[0]), ENVIO);
  assert.deepEqual(avisos, ['Mensaje propio de la página']);
});

test('si el navegador no deja copiar, enseña el resultado para copiarlo a mano', async () => {
  const p = pagina({ portapapeles: 'falla', execCommand: false });
  const via = await p.window.submitToClaude(ENVIO);
  assert.equal(via, 'manual');
  const banner = p.body.hijos.find(h => h.attrs.role === 'region');
  assert.ok(banner, 'no hay banner de copia manual');
  const cuadro = banner.hijos[0].hijos.find(h => h.tag === 'textarea');
  assert.deepEqual(JSON.parse(cuadro.value), ENVIO);
  assert.ok(cuadro.attrs['aria-label']);
});

test('redactSecrets oculta credenciales conocidas y avisa de cuántas', async () => {
  const p = pagina();
  const avisos = [];
  const secreto = 'ghp_' + 'a'.repeat(36);
  await p.window.submitToClaude(
    { ...ENVIO, data: { token: secreto, bd: 'postgres://ana:clave@host/db', nota: 'sk-corto no es clave' } },
    { redactSecrets: true, onResult: m => avisos.push(m) });
  const enviado = p.copiado[0];
  assert.ok(!enviado.includes(secreto));
  assert.ok(!enviado.includes('ana:clave'));
  assert.match(enviado, /\{\{REDACTED:github-token:…aaaa\}\}/);
  assert.match(enviado, /sk-corto no es clave/);
  assert.match(avisos[0], /2 valores con pinta de secreto, ocultados/);
});

test('copyToClipboard recurre a execCommand cuando falla la API moderna', async () => {
  const p = pagina({ portapapeles: 'falla', execCommand: true });
  const avisos = [];
  assert.equal(await p.window.copyToClipboard('hola', { onResult: m => avisos.push(m) }), 'copied');
  assert.deepEqual(avisos, ['Copiado.']);
});
