'use strict';
// Comprueba que cada skill del repo está bien formada: frontmatter, enlaces
// relativos, scripts ejecutables, evals completos y fila en el README.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const SKILLS = path.join(RAIZ, 'skills');
const nombres = fs.readdirSync(SKILLS).filter(n => fs.statSync(path.join(SKILLS, n)).isDirectory());

function ficheros(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return ficheros(p, ext);
    return p.endsWith(ext) ? [p] : [];
  });
}

// Frontmatter sencillo: líneas `clave: valor` entre dos `---`.
function frontmatter(texto) {
  const m = texto.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return null;
  const datos = {};
  for (const linea of m[1].split('\n')) {
    const i = linea.indexOf(':');
    if (i > 0) datos[linea.slice(0, i).trim()] = linea.slice(i + 1).trim();
  }
  return datos;
}

test('hay skills', () => {
  assert.ok(nombres.length > 0);
});

for (const nombre of nombres) {
  const dir = path.join(SKILLS, nombre);

  test(`${nombre}: SKILL.md con name y description válidos`, () => {
    const fm = frontmatter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
    assert.ok(fm, 'falta el frontmatter');
    assert.equal(fm.name, nombre, 'name debe coincidir con la carpeta');
    assert.match(fm.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(fm.description && fm.description.length >= 40, 'description demasiado corta');
    assert.ok(fm.description.length <= 1024, `description de ${fm.description.length} caracteres (máximo 1024)`);
  });

  test(`${nombre}: los enlaces relativos de los .md existen`, () => {
    for (const md of ficheros(dir, '.md')) {
      const texto = fs.readFileSync(md, 'utf8').replace(/```[\s\S]*?```/g, '');
      for (const m of texto.matchAll(/\]\(([^)\s]+)\)/g)) {
        const destino = m[1].split('#')[0];
        if (!destino || /^[a-z][a-z0-9+.-]*:/i.test(destino)) continue;
        assert.ok(fs.existsSync(path.resolve(path.dirname(md), destino)),
          `${path.relative(RAIZ, md)} enlaza a ${m[1]}, que no existe`);
      }
    }
  });

  test(`${nombre}: aparece en la tabla del README`, () => {
    const readme = fs.readFileSync(path.join(RAIZ, 'README.md'), 'utf8');
    assert.ok(readme.includes(`(skills/${nombre}/SKILL.md)`), `falta la fila de ${nombre} en README.md`);
  });

  test(`${nombre}: los scripts .sh son ejecutables y con saltos de línea Unix`, { skip: process.platform === 'win32' }, () => {
    for (const sh of ficheros(dir, '.sh')) {
      assert.ok(fs.statSync(sh).mode & 0o100, `${path.relative(RAIZ, sh)} no es ejecutable`);
      const texto = fs.readFileSync(sh, 'utf8');
      assert.ok(texto.startsWith('#!'), `${path.relative(RAIZ, sh)} no tiene shebang`);
      assert.ok(!texto.includes('\r'), `${path.relative(RAIZ, sh)} tiene saltos de línea de Windows`);
    }
  });

  test(`${nombre}: cada eval tiene case.yaml, prompt.md y graders seguidos`, () => {
    const evals = path.join(dir, 'evals');
    if (!fs.existsSync(evals)) return;
    const carpetas = fs.readdirSync(evals, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
    for (const caso of carpetas) {
      const c = path.join(evals, caso);
      const yaml = fs.readFileSync(path.join(c, 'case.yaml'), 'utf8');
      assert.match(yaml, new RegExp(`^name: ${caso}$`, 'm'), `${caso}: name de case.yaml distinto de la carpeta`);
      assert.ok(fs.readFileSync(path.join(c, 'prompt.md'), 'utf8').trim().length > 0);
      const graders = fs.readdirSync(path.join(c, 'graders')).filter(g => g.endsWith('.md')).sort();
      assert.ok(graders.length > 0, `${caso}: sin graders`);
      graders.forEach((g, i) => {
        assert.equal(g, `${String(i + 1).padStart(2, '0')}.md`, `${caso}: numeración de graders con huecos`);
        assert.ok(frontmatter(fs.readFileSync(path.join(c, 'graders', g), 'utf8')), `${caso}/${g}: sin frontmatter`);
      });
    }
  });
}
