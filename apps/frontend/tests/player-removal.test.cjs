/* eslint-disable @typescript-eslint/no-require-imports -- runner CJS nativo sin dependencias nuevas. */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const Module = require('node:module')
const React = require('react')
const ReactDOMServer = require('react-dom/server')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, filename)
require.extensions['.tsx'] = require.extensions['.ts']
require.extensions['.css'] = module => { module.exports = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : String(key) }) }

const originalLoad = Module._load

test('ranking historical omits avatar URL while current member still loads it', () => {
  const TeamSurface = ({ children }) => React.createElement('section', null, children)
  const MaterialIcon = () => React.createElement('span')
  const AchievementMedia = () => React.createElement('span')
  Module._load = function (request, parent, isMain) { if (request === 'next/navigation') return { useParams: () => ({ slug: 'halcones' }) }; return originalLoad.call(this, request, parent, isMain) }
  let PlayerAvatar
  try { PlayerAvatar = require('../src/app/components/team/PlayerAvatar.tsx').PlayerAvatar } finally { Module._load = originalLoad }
  const aliases = {
    'next/navigation': { useParams: () => ({ slug: 'halcones' }) },
    '@/app/components/team/TeamPrimitives': { TeamSurface },
    '@/app/components/team/AchievementMedia': { AchievementMedia },
    '@/app/components/team/PlayerAvatar': { PlayerAvatar },
    '@/app/components/ui/icons/MaterialIcon': { default: MaterialIcon },
  }
  Module._load = function (request, parent, isMain) { if (aliases[request]) return aliases[request]; return originalLoad.call(this, request, parent, isMain) }
  let TeamRankingView
  try { TeamRankingView = require('../src/app/components/ranking/TeamRankingView.tsx').TeamRankingView } finally { Module._load = originalLoad }
  const player = (id, historical) => ({ id, displayName: historical ? 'Ana histórica' : 'Ana actual', role: 'PLAYER', joinedAt: '2025-01-01T00:00:00Z', puntos: historical ? 20 : 10, logrosCount: 1, position: historical ? 1 : 2, historical, ultimoLogro: null })
  const render = players => ReactDOMServer.renderToStaticMarkup(React.createElement(TeamRankingView, { slug: 'halcones', ranking: { players, totals: { members: 1, catalog: 1, awards: 2, points: 30, uniqueEarned: 1, participants: 1 }, season: null } }))
  const historical = render([player(7, true)])
  assert.equal(historical.includes('<img'), false)
  assert.equal(historical.includes('/avatar'), false)
  assert.ok(historical.includes('Ana histórica'))
  const current = render([player(7, false)])
  assert.ok((current.match(/<img/g) ?? []).length > 0)
  assert.match(current, /api\/equipos\/halcones\/jugadores\/7\/avatar/)
  const empty = render([])
  assert.match(empty, /Todavía no hay miembros en el ranking/)
  assert.doesNotMatch(empty, /NaN|Infinity|<canvas|<progress|<select/)
  assert.doesNotMatch(empty, /Próximamente|data-ranking-pending=/)
  assert.equal((current.match(/Participación no disponible/g) ?? []).length, 1)
  const points = Array.from({ length: 8 }, (_, i) => ({ week: `2026-01-${String(5 + i).padStart(2, '0')}`, points: i === 4 ? 5 : 10 }))
  const insight = { asOf: '2026-01-12T00:00:00Z', weeks: 8, evolution: { available: true, series: [{ id: 7, displayName: 'Ana actual', historical: false, points }] }, progress: { available: true, delta: 10, players: [{ id: 7, displayName: 'Ana actual' }] }, participation: { available: true, scope: 'TEAM_ALL_TIME', best: 4, winners: [{ id: 7, displayName: 'Ana actual' }], players: [{ id: 7, current: 3, best: 4 }] }, activity: { total: 2, items: [1, 2].map(id => ({ id: String(id), fecha: '2026-01-12T00:00:00Z', user: { id: 7, displayName: 'Ana actual', historical: false }, logro: { id, nombre: `Logro ${id}` }, level: id === 2 ? 'GOLD' : null })) } }
  const connected = ReactDOMServer.renderToStaticMarkup(React.createElement(TeamRankingView, { slug: 'halcones', ranking: { players: [player(7, false)], totals: { members: 1, catalog: 2, awards: 2, points: 10, uniqueEarned: 2, participants: 1 }, season: null }, insights: insight, onActivity() {} }))
  assert.match(connected, /<polyline/)
  assert.match(connected, /3 semanas de participación web/)
  assert.match(connected, /4 semanas/)
  assert.match(connected, /Consultar valores|Ver toda la actividad/)
  assert.match(connected, /Logro 2 · Oro/)
  assert.doesNotMatch(connected, /Próximamente|NaN|Infinity/)
  insight.evolution.series = [7, 8, 9, 10].map(id => ({ id, displayName: id === 7 ? 'Ana actual' : `Cercano ${id}`, isSelf: id === 7, historical: false, points }))
  const personal = ReactDOMServer.renderToStaticMarkup(React.createElement(TeamRankingView, { slug: 'halcones', ranking: { players: [player(7, false)], totals: { members: 1, catalog: 2, awards: 2, points: 10, uniqueEarned: 2, participants: 1 }, season: null }, insights: insight }))
  assert.equal((personal.match(/<polyline/g) ?? []).length, 4)
  assert.match(personal, /Tú · Ana actual/)
  assert.match(personal, /stroke="#68d5bb"/)
  insight.evolution = { available: false, reason: 'NO_PARTICIPATION', series: [] }
  const absent = ReactDOMServer.renderToStaticMarkup(React.createElement(TeamRankingView, { slug: 'halcones', ranking: { players: [], totals: { members: 0, catalog: 0, awards: 0, points: 0, uniqueEarned: 0, participants: 0 }, season: null }, insights: insight }))
  assert.match(absent, /Sin participación en esta temporada/)
  assert.doesNotMatch(absent, /<polyline/)
})

test('admin status presents CANCELED as neutral Cancelada', () => {
  const TeamStatus = ({ children, tone }) => React.createElement('span', { 'data-tone': tone }, children)
  const aliases = {
    '@/app/components/team/TeamPrimitives': { TeamStatus },
    '@/app/components/team/PageHeader': { PageHeader: () => null },
    'next/navigation': { useParams: () => ({ slug: 'halcones' }) },
    '@/lib/api': { apiFetch: async () => ({}), ApiError: class ApiError extends Error {} },
  }
  Module._load = function (request, parent, isMain) { if (aliases[request]) return aliases[request]; return originalLoad.call(this, request, parent, isMain) }
  let Status
  try { Status = require('../src/app/(workspace)/equipos/[slug]/admin/AdminUI.tsx').Status } finally { Module._load = originalLoad }
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(Status, { status: 'CANCELED' }))
  assert.match(html, /data-tone="neutral"/)
  assert.match(html, />Cancelada</)
  assert.equal(html.includes('Rechazada'), false)
})
