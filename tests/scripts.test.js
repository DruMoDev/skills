'use strict';
// Pruebas de escuchar.sh y parar.sh (arranque y parada del receptor).
// Cada prueba usa su propia carpeta de estado (XDG_RUNTIME_DIR) y su sesión.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPTS = path.join(__dirname, '..', 'skills', 'explicar-en-web', 'scripts');
const ESCUCHAR = path.join(SCRIPTS, 'escuchar.sh');
const PARAR = path.join(SCRIPTS, 'parar.sh');
const SALTAR = process.platform === 'win32' ? 'necesita bash y señales POSIX' : false;

const limpiezas = [];
after(() => { for (const f of limpiezas) { try { f(); } catch (e) { /* ya no está */ } } });

function entorno(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explicar-en-web-'));
  limpiezas.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, XDG_RUNTIME_DIR: dir, CLAUDE_CODE_SESSION_ID: 'sesion-prueba' };
  delete env.CLAUDE_CODE_REMOTE_SESSION_ID; // las pruebas pueden correr dentro de una sesión remota
  Object.assign(env, extra);
  for (const k of Object.keys(extra)) if (extra[k] === undefined) delete env[k];
  return { dir, env, estado: path.join(dir, 'explicar-en-web') };
}

function ejecuta(script, env) {
  const r = spawnSync('bash', [script], { env, encoding: 'utf8', timeout: 20000 });
  const kv = {};
  for (const l of r.stdout.split('\n')) {
    const i = l.indexOf('=');
    if (i > 0 && /^[A-Z_]+$/.test(l.slice(0, i))) kv[l.slice(0, i)] = l.slice(i + 1);
  }
  return { ...r, kv };
}

function vivo(pid) {
  try { process.kill(pid, 0); } catch (e) { return false; }
  // Un zombi sigue respondiendo a la señal 0; para estas pruebas cuenta como muerto.
  const estado = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
  return !estado.startsWith('Z');
}

async function esperaMuerto(pid, ms = 3000) {
  const fin = Date.now() + ms;
  while (vivo(pid) && Date.now() < fin) await new Promise(r => setTimeout(r, 50));
  return !vivo(pid);
}

function pidDe(e) {
  return Number(fs.readFileSync(path.join(e.estado, 'sesion-prueba.pid'), 'utf8').trim());
}

// Un «node» falso delante en el PATH, para simular arranques lentos o rotos.
function nodeFalso(e, cuerpo) {
  const bin = path.join(e.dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'node'), `#!/usr/bin/env bash\n${cuerpo}\n`, { mode: 0o755 });
  e.env.PATH = `${bin}:${process.env.PATH}`;
  e.env.NODE_REAL = process.execPath;
}

test('arranca, es idempotente y se para', { skip: SALTAR }, async () => {
  const e = entorno();
  const a = ejecuta(ESCUCHAR, e.env);
  assert.equal(a.kv.STATUS, 'STARTED', a.stdout + a.stderr);
  assert.match(a.kv.URL, /^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{32}$/);
  const pid = pidDe(e);
  limpiezas.push(() => process.kill(pid));

  const r = await fetch(a.kv.URL, { method: 'POST', body: '{"skill":"explicar-en-web","kind":"eleccion","version":1}' });
  assert.equal(r.status, 200);
  assert.match(fs.readFileSync(a.kv.LOG, 'utf8'), /"method":"notifications\/claude\/channel"/);

  // Carpeta y ficheros privados: llevan el token de la sesión.
  assert.equal(fs.statSync(e.estado).mode & 0o777, 0o700);
  assert.equal(fs.statSync(a.kv.LOG).mode & 0o777, 0o600);

  const b = ejecuta(ESCUCHAR, e.env);
  assert.equal(b.kv.STATUS, 'ALREADY_RUNNING');
  assert.equal(b.kv.URL, a.kv.URL);
  assert.equal(pidDe(e), pid);

  fs.writeFileSync(a.kv.MIDF, 'monitor-123\n');
  const c = ejecuta(PARAR, e.env);
  assert.equal(c.kv.STATUS, 'STOPPED');
  assert.equal(c.kv.MONITOR_ID, 'monitor-123');
  assert.ok(await esperaMuerto(pid), 'el receptor sigue vivo tras parar.sh');
  assert.deepEqual(fs.readdirSync(e.estado), []);

  assert.equal(ejecuta(PARAR, e.env).kv.STATUS, 'INACTIVE');
});

test('sin sesión va por portapapeles; en sesión remota, WEB', { skip: SALTAR }, () => {
  assert.equal(ejecuta(ESCUCHAR, entorno({ CLAUDE_CODE_SESSION_ID: undefined }).env).kv.STATUS, 'CLIPBOARD');
  assert.equal(ejecuta(ESCUCHAR, entorno({ CLAUDE_CODE_SESSION_ID: '../fuera' }).env).kv.STATUS, 'CLIPBOARD');
  assert.equal(ejecuta(PARAR, entorno({ CLAUDE_CODE_SESSION_ID: undefined }).env).kv.STATUS, 'INACTIVE');
  const web = entorno({ CLAUDE_CODE_REMOTE_SESSION_ID: 'remota' });
  assert.equal(ejecuta(ESCUCHAR, web.env).kv.STATUS, 'WEB');
  assert.equal(ejecuta(PARAR, web.env).kv.STATUS, 'WEB');
});

test('un pidfile viejo que apunta a otro proceso ni se da por bueno ni se mata', { skip: SALTAR }, async () => {
  const e = entorno();
  fs.mkdirSync(e.estado, { recursive: true });
  const ajeno = spawn('sleep', ['60'], { stdio: 'ignore' });
  limpiezas.push(() => ajeno.kill());
  fs.writeFileSync(path.join(e.estado, 'sesion-prueba.pid'), `${ajeno.pid}\n`);
  fs.writeFileSync(path.join(e.estado, 'sesion-prueba.url'), 'http://127.0.0.1:9/?t=viejo\n');

  // parar.sh no debe matar un proceso que no es el receptor.
  const p = ejecuta(PARAR, e.env);
  assert.equal(p.kv.STATUS, 'STOPPED');
  await new Promise(r => setTimeout(r, 200));
  assert.ok(vivo(ajeno.pid), 'parar.sh ha matado un proceso ajeno');

  // escuchar.sh no debe devolver la URL muerta: arranca un receptor de verdad.
  fs.mkdirSync(e.estado, { recursive: true });
  fs.writeFileSync(path.join(e.estado, 'sesion-prueba.pid'), `${ajeno.pid}\n`);
  fs.writeFileSync(path.join(e.estado, 'sesion-prueba.url'), 'http://127.0.0.1:9/?t=viejo\n');
  const a = ejecuta(ESCUCHAR, e.env);
  assert.equal(a.kv.STATUS, 'STARTED', a.stdout + a.stderr);
  const pid = pidDe(e);
  limpiezas.push(() => process.kill(pid));
  assert.notEqual(pid, ajeno.pid);
  assert.ok(vivo(ajeno.pid), 'escuchar.sh ha matado un proceso ajeno');
  assert.equal((await fetch(a.kv.URL, { method: 'POST', body: '{}' })).status, 200);
  ejecuta(PARAR, e.env);
  assert.ok(await esperaMuerto(pid));
  assert.ok(vivo(ajeno.pid));
});

test('espera a un arranque lento en vez de dar error', { skip: SALTAR }, async () => {
  const e = entorno();
  nodeFalso(e, 'sleep 1.5\nexec "$NODE_REAL" "$@"');
  const a = ejecuta(ESCUCHAR, e.env);
  assert.equal(a.kv.STATUS, 'STARTED', a.stdout + a.stderr);
  const pid = pidDe(e);
  limpiezas.push(() => process.kill(pid));
  assert.equal((await fetch(a.kv.URL, { method: 'POST', body: '{}' })).status, 200);
  ejecuta(PARAR, e.env);
  assert.ok(await esperaMuerto(pid));
});

test('si el receptor no llega a escuchar, da error y no deja el proceso suelto', { skip: SALTAR }, async () => {
  const e = entorno();
  const marca = path.join(e.dir, 'pid-falso');
  nodeFalso(e, `echo $$ > "${marca}"\nexec sleep 60`);
  const a = ejecuta(ESCUCHAR, e.env);
  const pid = Number(fs.readFileSync(marca, 'utf8'));
  limpiezas.push(() => process.kill(pid));
  assert.equal(a.kv.STATUS, 'ERROR');
  assert.equal(a.kv.ERROR, 'no-listening-line-in-log');
  assert.ok(await esperaMuerto(pid), 'ha quedado un proceso huérfano');
  assert.equal(fs.existsSync(path.join(e.estado, 'sesion-prueba.pid')), false);
});

test('si node no arranca, da el error con el registro', { skip: SALTAR }, () => {
  const e = entorno();
  nodeFalso(e, 'echo "no puedo arrancar" >&2\nexit 3');
  const a = ejecuta(ESCUCHAR, e.env);
  assert.equal(a.kv.STATUS, 'ERROR');
  assert.equal(a.kv.ERROR, 'receiver-died-on-startup');
  assert.match(a.stdout, /no puedo arrancar/);
  assert.equal(fs.existsSync(path.join(e.estado, 'sesion-prueba.pid')), false);
});
