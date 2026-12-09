/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict'), { test } = require('node:test');
const fs = require('node:fs'), ts = require('typescript'), Module = require('node:module');
const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, f);
require.extensions['.tsx'] = require.extensions['.ts'];
require.extensions['.css'] = m => { m.exports = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : String(key) }); };
const { maximumAchievementPoints } = require('../src/lib/achievementPoints.ts');
const originalLoad = Module._load;
const aliases = {
  'next/link': { default: ({ children, ...props }) => React.createElement('a', props, children) },
  '@/app/components/team/AchievementMedia': { AchievementMedia: ({ className }) => React.createElement('div', { className }) },
  '@/app/components/ui/icons/MaterialIcon': { default: ({ name }) => React.createElement('span', { 'data-icon': name }) },
  '@/lib/achievementPoints': { maximumAchievementPoints },
};
let LogroCard;
Module._load = function(request, parent, isMain) { return aliases[request] ?? originalLoad.call(this, request, parent, isMain); };
try { LogroCard = require('../src/app/components/logros/LogroCard.tsx').LogroCard; } finally { Module._load = originalLoad; }
const base = { id: 5, nombre: 'Pase al espacio', descripcion: 'Completa un pase.', puntos: 25, categoria: 'Equipo', isHidden: false, isSecret: false, kind: 'STANDARD', earnedByMe: false, progress: null, levels: [], progressAvailable: true };
const render = values => renderToStaticMarkup(React.createElement(LogroCard, { slug: 'halcones', logro: { ...base, ...values } }));

test('máximo de niveles usa sus premios y conserva el importe estándar', () => {
  assert.equal(maximumAchievementPoints(base), 25);
  assert.equal(maximumAchievementPoints({ ...base, kind: 'LEVELLED', puntos: 0, levels: [{ totalPoints: 40 }, { totalPoints: 10 }] }), 40);
  assert.equal(maximumAchievementPoints({ ...base, kind: 'LEVELLED' }), 25);
  assert.match(render({ kind: 'LEVELLED', puntos: 0, levels: [{ totalPoints: 40 }] }), /Hasta 40/);
});
test('secreto oculto no filtra nombre, imagen, progreso ni puntos', () => {
  const html = render({ isHidden: true, nombre: 'NO_REVELAR', puntos: 8734, descripcion: 'TAMPOCO_REVELAR' });
  assert.match(html, /Logro secreto/);
  assert.doesNotMatch(html, /NO_REVELAR|TAMPOCO_REVELAR|8734|href=|<progress/);
});
test('pie compacto conserva avance, nivel y puntos efectivos', () => {
  const html = render({ kind: 'LEVELLED', earnedByMe: true, levels: [{ totalPoints: 40 }], progress: { status: 'IN_PROGRESS', currentValue: 6, targetValue: 10, level: 'BRONZE', effectivePoints: 10 } });
  assert.match(html, /6 \/ 10/); assert.match(html, /Bronce · 10 pts/); assert.match(html, /value="6" max="10"/);
  assert.doesNotMatch(html, /Vinculado a|puntos obtenidos/);
});
test('líder provisional mantiene su condición y temporada ausente no inventa barra', () => {
  assert.match(render({ earnedByMe: true, statisticLink: { provisional: true } }), /Líder provisional/);
  const html = render({ kind: 'PROGRESSIVE', progressAvailable: false, progress: { currentValue: 3, targetValue: 5, status: 'IN_PROGRESS' } });
  assert.match(html, /Progreso no disponible/); assert.doesNotMatch(html, /<progress/);
});
