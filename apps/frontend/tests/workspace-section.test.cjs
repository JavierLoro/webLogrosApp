/* eslint-disable @typescript-eslint/no-require-imports -- runner nativo, sin dependencias nuevas. */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, f)
const { workspaceSection } = require('../src/app/components/team/workspaceSection.ts')

test('each workspace section has its own heading and description', () => {
  const cases = [
    ['', 'Dashboard'], ['logros', 'Logros del equipo'], ['ranking', 'Ranking del equipo'],
    ['jugadores', 'Jugadores'], ['solicitudes', 'Mis solicitudes'], ['admin', 'Administración'],
    ['admin/jugadores', 'Gestión de jugadores'], ['admin/logros', 'Gestión de logros'],
    ['admin/invitaciones', 'Invitaciones del equipo'], ['admin/solicitudes', 'Solicitudes de obtención'],
    ['admin/propuestas', 'Propuestas de nuevos logros'], ['admin/estadisticas', 'Estadísticas'],
    ['admin/temporadas', 'Temporadas'],
  ]
  for (const [path, title] of cases) {
    const section = workspaceSection(`/equipos/equipo-prueba${path ? `/${path}` : ''}`)
    assert.equal(section.title, title)
    assert.equal(section.primaryHeading, true)
    assert.ok(section.description.length > 10)
    assert.deepEqual(workspaceSection(`/equipos/otro-equipo${path ? `/${path}` : ''}`), section)
  }
  assert.deepEqual(workspaceSection('/comunidad'), { title: 'Comunidad de logros', description: 'Logros publicados por otros equipos para incorporar o adaptar al tuyo.', primaryHeading: true })
})

test('details keep their own page heading and do not inherit another section', () => {
  for (const path of ['/comunidad/12', '/equipos/halcones/jugadores/1', '/equipos/halcones/logros/2', '/equipos/halcones/logros/nuevo', '/equipos/halcones/admin/logros/2/editar', '/equipos/halcones/admin/propuestas/3', '/equipos/halcones/admin/solicitudes/4']) {
    assert.equal(workspaceSection(path).primaryHeading, false)
  }
  assert.equal(workspaceSection('/equipos/halcones/solicitudes', true).primaryHeading, false)
  assert.equal(workspaceSection('/equipos/halcones/solicitudes', false).primaryHeading, true)
  assert.notEqual(workspaceSection('/equipos/halcones/solicitudes').title, workspaceSection('/equipos/halcones/admin/solicitudes').title)
})
