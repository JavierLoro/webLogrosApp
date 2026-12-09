import assert from "node:assert/strict"
import { test } from "node:test"
import { communityAdoptSchema, communityClassificationSchema, communityDefinitionSchema, communityProposalSchema, communityPublishSchema } from "./community"

test("clasificación sin duplicados y General exclusivo", () => {
  assert.equal(communityClassificationSchema.safeParse({ isGeneral: true, sportIds: [], categoryIds: ["equipo"] }).success, true)
  for (const value of [
    { isGeneral: true, sportIds: ["futbol"], categoryIds: ["equipo"] },
    { isGeneral: false, sportIds: [], categoryIds: ["equipo"] },
    { isGeneral: false, sportIds: ["futbol", "futbol"], categoryIds: ["equipo"] },
    { isGeneral: false, sportIds: ["futbol"], categoryIds: ["equipo", "equipo"] },
    { isGeneral: false, sportIds: ["a", "b", "c", "d", "e"], categoryIds: ["equipo"] },
  ]) assert.equal(communityClassificationSchema.safeParse(value).success, false)
})

test("las nuevas categorías editoriales son identificadores válidos de clasificación", () => {
  for (const categoryId of ["comunidad", "crecimiento-equipo", "participacion"]) {
    assert.equal(communityClassificationSchema.safeParse({ isGeneral: true, sportIds: [], categoryIds: [categoryId] }).success, true)
  }
  assert.equal(communityClassificationSchema.safeParse({
    isGeneral: false,
    sportIds: ["ultimate"],
    categoryIds: ["comunidad", "participacion", "competicion"],
  }).success, true)
})

test("la versión solo acepta datos de definición", () => {
  const definition = { nombre: "Prueba", descripcion: null, criterios: [], puntos: 10, scope: "PERMANENT", isSecret: false, kind: "STANDARD", targetValue: null, levels: null }
  assert.equal(communityDefinitionSchema.safeParse(definition).success, true)
  assert.equal(communityDefinitionSchema.safeParse({ ...definition, userId: 1 }).success, false)
  assert.equal(communityDefinitionSchema.safeParse({ ...definition, kind: "PROGRESSIVE" }).success, false)
})

test("acciones comunitarias no aceptan assets ni actores aportados por el cliente", () => {
  const classification = { isGeneral: true, sportIds: [], categoryIds: ["equipo"] }
  assert.equal(communityPublishSchema.safeParse({ expectedVersion: null, classification, confirmSecret: true }).success, true)
  assert.equal(communityPublishSchema.safeParse({ expectedVersion: null, classification, confirmSecret: true, imageAssetId: "ajeno" }).success, false)
  assert.equal(communityProposalSchema.safeParse({ kind: "ADOPT", versionId: 2 }).success, true)
  assert.equal(communityProposalSchema.safeParse({ kind: "ADOPT", versionId: 2, teamId: 3 }).success, false)
  assert.equal(communityAdoptSchema.safeParse({ expectedVersionId: -1 }).success, false)
})
