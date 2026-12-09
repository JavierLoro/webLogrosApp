/* eslint-disable @typescript-eslint/no-require-imports -- runner CJS nativo sin dependencias nuevas. */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, f)
const { memberCounts, memberMatches, allowedMemberActions, lifecycleOutcome } = require('../src/app/(workspace)/equipos/[slug]/admin/jugadores/memberManagement.ts')
const member = (id, role = 'PLAYER', archivedAt = null) => ({ id, membershipId: id + 10, displayName: `Persona ${id}`, globalAlias: 'Alias', firstSurname: 'Compuesto', role, joinedAt: '2026-01-01', archivedAt })
const owner = { ownerUserId: 1, canManageAdmins: true }
const admin = { ownerUserId: 1, canManageAdmins: false }

test('counts stay active while status, role and identity filters combine', () => {
  const rows = [member(1, 'TEAM_ADMIN'), member(2), member(3, 'PLAYER', '2026-10-20')]
  assert.deepEqual(memberCounts(rows), { members: 2, administrators: 1, players: 1 })
  assert.equal(memberMatches(rows[1], 'active', 'PLAYER', 'ALIAS'), true)
  assert.equal(memberMatches(rows[1], 'active', 'TEAM_ADMIN', ''), false)
  assert.equal(memberMatches(rows[2], 'active', 'all', ''), false)
  assert.equal(memberMatches(rows[2], 'archived', 'PLAYER', 'Compuesto'), true)
  assert.equal(memberMatches(rows[2], 'all', 'PLAYER', 'ausente'), false)
})

test('self, owner and legacy admin permissions stay closed in both states', () => {
  for (const archivedAt of [null, '2026-10-20']) {
    assert.equal(allowedMemberActions(member(1, 'TEAM_ADMIN', archivedAt), 2, admin), false)
    assert.equal(allowedMemberActions(member(2, 'TEAM_ADMIN', archivedAt), 2, admin), false)
    assert.equal(allowedMemberActions(member(3, 'TEAM_ADMIN', archivedAt), 1, owner), true)
    assert.equal(allowedMemberActions(member(3, 'TEAM_ADMIN', archivedAt), 2, admin), false)
    assert.equal(allowedMemberActions(member(3, 'TEAM_ADMIN', archivedAt), 2, { ownerUserId: null, canManageAdmins: true }), false)
    assert.equal(allowedMemberActions(member(3, 'PLAYER', archivedAt), 2, { ownerUserId: null, canManageAdmins: false }), true)
  }
})

test('reconciliation confirms committed state but never a replacement generation', () => {
  const target = member(3), archived = { ...target, archivedAt: '2026-10-20' }
  assert.equal(lifecycleOutcome({ kind: 'archive', member: target }, [archived], 1, owner), 'done')
  assert.equal(lifecycleOutcome({ kind: 'archive', member: target }, [target], 1, owner), 'pending')
  assert.equal(lifecycleOutcome({ kind: 'reactivate', member: archived }, [target], 1, owner), 'done')
  assert.equal(lifecycleOutcome({ kind: 'delete', member: target }, [], 1, owner), 'done')
  for (const kind of ['archive', 'reactivate', 'delete']) {
    assert.equal(lifecycleOutcome({ kind, member: target }, [{ ...target, membershipId: 999 }], 1, owner), 'changed')
  }
})

test('lost permission or changed role requires refreshing before another action', () => {
  const target = member(3, 'TEAM_ADMIN')
  assert.equal(lifecycleOutcome({ kind: 'archive', member: target }, [target], 2, admin), 'changed')
  assert.equal(lifecycleOutcome({ kind: 'archive', member: member(3) }, [target], 1, owner), 'changed')
  assert.equal(lifecycleOutcome({ kind: 'reactivate', member: target }, [], 1, owner), 'changed')
  assert.equal(lifecycleOutcome({ kind: 'delete', member: target }, [target], 1, { ownerUserId: 3, canManageAdmins: false }), 'changed')
})
