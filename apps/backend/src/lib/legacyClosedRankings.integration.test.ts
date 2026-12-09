import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { DATABASE_URL } from "../config/env"
import prisma from "./prisma"
import { controlAchievement } from "./achievementControl"
import { prepareLegacyClosedRankings } from "./legacyClosedRankings"
import { readTeam } from "./teamRead"

// 📚 Una base exclusiva demuestra que el baseline visible no se reescribe con premios posteriores.
test("baseline legacy visible al actualizar es idempotente y conserva la revisión original", { skip: process.env.COMMUNITY_BASELINE_TEST !== "1", timeout: 90000 }, async () => {
  const database = new URL(DATABASE_URL)
  assert.ok(database.hostname === "127.0.0.1" && database.port === "5432" && /^\/communityqa_[a-f0-9]+$/.test(database.pathname), "base aislada obligatoria")
  const run = randomUUID(), users: number[] = []
  let teamId: number | undefined
  try {
    for (const name of ["admin", "player"]) {
      const user = await prisma.user.create({ data: { email: `${run}-${name}@example.invalid`, password: "test", firstName: "Prueba", firstSurname: "Prueba", globalAlias: name, ageDeclaredAt: new Date(), agePolicyVersion: "16-v1" } }); users.push(user.id)
    }
    const [admin, player] = users
    const team = await prisma.team.create({ data: { slug: `baseline-${run}`, nombre: "Baseline", miembros: { create: [{ userId: admin, role: "TEAM_ADMIN" }, { userId: player, role: "PLAYER" }] } } }); teamId = team.id
    const season = await prisma.season.create({ data: { teamId, name: "Cerrada legacy", status: "CLOSED", startsAt: new Date("2024-01-01"), endsAt: new Date("2024-12-31") } })
    const old = await prisma.logro.create({ data: { teamId, nombre: "Anterior", puntos: 100 } })
    await prisma.userLogro.create({ data: { userId: player, logroId: old.id, awardedPoints: 100 } })
    await Promise.all([prepareLegacyClosedRankings(prisma), prepareLegacyClosedRankings(prisma)])
    await prepareLegacyClosedRankings(prisma)
    assert.equal(await prisma.seasonRankingRevision.count({ where: { seasonId: season.id } }), 1)
    const baseline = await prisma.seasonRankingRevision.findFirstOrThrow({ where: { seasonId: season.id, revision: 0 } })
    assert.equal((baseline.snapshot as any).baseline, "LEGACY_VISIBLE_AT_UPGRADE")
    assert.ok(Number.isFinite(Date.parse((baseline.snapshot as any).capturedAt)))
    assert.equal((await prisma.season.findUniqueOrThrow({ where: { id: season.id } })).rankingSnapshot, null)
    const later = await prisma.logro.create({ data: { teamId, nombre: "Posterior", puntos: 150 } })
    await controlAchievement(teamId, later.id, admin, { userId: player, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "GRANT", reason: "Concesión posterior" })
    assert.equal((await readTeam(teamId, season.id))!.players.find(row => row.id === player)!.puntos, 100)
    await controlAchievement(teamId, old.id, admin, { userId: player, seasonId: null, expectedVersion: 0, operationKey: randomUUID(), action: "CORRECT_POINTS", value: 50, reason: "Rectificación" })
    assert.equal((await readTeam(teamId, season.id))!.players.find(row => row.id === player)!.puntos, 50)
    assert.deepEqual((await prisma.seasonRankingRevision.findUniqueOrThrow({ where: { seasonId_revision: { seasonId: season.id, revision: 0 } } })).snapshot, baseline.snapshot)
    assert.equal(await prisma.seasonRankingRevision.count({ where: { seasonId: season.id, revision: 1 } }), 1)
    assert.equal((await prisma.season.findUniqueOrThrow({ where: { id: season.id } })).rankingSnapshot, null)
  } finally {
    if (teamId !== undefined) {
      await prisma.seasonRankingRevision.deleteMany({ where: { season: { teamId } } })
      await prisma.achievementEvent.deleteMany({ where: { route: { logro: { teamId } } } })
      await prisma.userLogro.deleteMany({ where: { logro: { teamId } } })
      await prisma.achievementRoute.deleteMany({ where: { logro: { teamId } } })
      await prisma.logro.deleteMany({ where: { teamId } })
      await prisma.teamMembership.deleteMany({ where: { teamId } })
      await prisma.season.deleteMany({ where: { teamId } })
      await prisma.team.delete({ where: { id: teamId } })
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await prisma.$disconnect()
  }
})
