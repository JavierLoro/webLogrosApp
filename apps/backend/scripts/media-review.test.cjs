const assert = require("node:assert/strict")
const { test } = require("node:test")
const fs = require("node:fs/promises")
const { tmpdir } = require("node:os")
const { join } = require("node:path")
const { spawnSync } = require("node:child_process")
const { inspectTemporaryRoot, readDatabase, inspectObjects, assess } = require("./media-review.cjs")

const database = () => ({ jobs: [], assets: [], journals: [], counts: { owners: 1, drafts: 0, assetCleanups: 0, migrations: 27 } })
const temporary = { rootVerified: true, entries: [] }
const objects = () => ({ count: 0, bytes: 0, pages: 1, unknown: [], seen: new Set() })

test("no existe modo apply ni se refleja un argumento privado en el error", () => {
  const result = spawnSync(process.execPath, [join(__dirname, "media-review.cjs"), "--apply-private-value"], { encoding: "utf8" })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, "")
  assert.equal(JSON.parse(result.stderr).code, "MEDIA_REVIEW_FAILED")
  assert.ok(!result.stderr.includes("private-value"))
})

test("sin restos confirma PASS sin conceder permiso de borrado", () => {
  const report = assess(database(), temporary, objects())
  assert.equal(report.status, "PASS")
  assert.equal(report.readOnly, true)
  assert.equal(report.deletionAuthorized, false)
})

test("cuarentena conserva archivos desconocidos y enlaces sin leer su destino ni publicar nombres", async () => {
  const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "media-review-"))
  try {
    await fs.writeFile(join(root, ".weblogros-media-root"), "weblogros-media-runtime-v1\n")
    const name = "private-name-do-not-publish"
    await fs.writeFile(join(root, name), "keep")
    await fs.symlink("/does-not-exist", join(root, "unknown-link"))
    const inventory = await inspectTemporaryRoot(root)
    assert.equal(inventory.entries.length, 2)
    assert.ok(inventory.entries.some(entry => entry.type === "symlink"))
    assert.ok(!JSON.stringify(inventory).includes(name))
    const report = assess(database(), inventory, objects())
    assert.equal(report.status, "REVIEW")
    assert.ok(report.cases.some(entry => entry.code === "TEMPORARY_SYMLINK"))
    assert.equal(await fs.readFile(join(root, name), "utf8"), "keep")
    assert.equal(await fs.readlink(join(root, "unknown-link")), "/does-not-exist")
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("raíz, marcador incorrecto y marcador enlazado fallan cerrados", async () => {
  const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "media-review-"))
  try {
    await assert.rejects(inspectTemporaryRoot(undefined))
    const marker = join(root, ".weblogros-media-root")
    await fs.writeFile(marker, "foreign")
    await assert.rejects(inspectTemporaryRoot(root))
    await fs.unlink(marker)
    await fs.writeFile(join(root, "target"), "weblogros-media-runtime-v1\n")
    await fs.symlink(join(root, "target"), marker)
    await assert.rejects(inspectTemporaryRoot(root))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("ListObjects pagina, suma bytes y oculta claves ajenas sin emitir DELETE", async () => {
  const calls = []
  const inventory = await inspectObjects(async token => {
    calls.push(token)
    return token === undefined
      ? { Contents: [{ Key: "known", Size: 10 }], IsTruncated: true, NextContinuationToken: "next" }
      : { Contents: [{ Key: "private-object-key", Size: 20 }], IsTruncated: false }
  }, new Set(["known"]))
  assert.deepEqual(calls, [undefined, "next"])
  assert.equal(inventory.count, 2)
  assert.equal(inventory.bytes, 30)
  assert.equal(inventory.unknown.length, 1)
  const report = assess(database(), temporary, inventory)
  assert.equal(report.status, "REVIEW")
  assert.ok(!JSON.stringify(report).includes("private-object-key"))
})

test("paginación incompleta, repetida u objetos duplicados no pueden dar PASS", async () => {
  await assert.rejects(inspectObjects(async () => ({}), new Set()))
  await assert.rejects(inspectObjects(async () => ({ IsTruncated: true }), new Set()))
  await assert.rejects(inspectObjects(async () => ({ IsTruncated: true, NextContinuationToken: "same" }), new Set()))
  await assert.rejects(inspectObjects(async () => ({ Contents: [{ Key: "x", Size: 1 }, { Key: "x", Size: 1 }] }), new Set()))
})

test("asset READY con referencia y objeto permanece protegido; ausente exige revisión", () => {
  const data = database()
  data.assets.push({ id: "asset", state: "READY", references: 1, validManifest: true, keys: ["known"] })
  const present = objects()
  present.seen.add("known")
  present.count = 1
  const report = assess(data, temporary, present)
  assert.equal(report.status, "PASS")
  assert.equal(report.database.protectedAssets, 1)
  assert.equal(report.deletionAuthorized, false)
  assert.ok(assess(data, temporary, objects()).cases.some(entry => entry.code === "MISSING_READY_OBJECT"))
})

test("trabajo vivo, sello reaparecido, asset sin referencias y journals quedan señalados", () => {
  const data = database()
  const id = "11111111-1111-4111-8111-111111111111"
  data.jobs.push({ id, status: "SUCCEEDED", temporaryCleanedAt: new Date() }, { id: "live", status: "PROCESSING" })
  data.assets.push({ id: "asset", state: "READY", references: 0, validManifest: false, keys: [], cleanupStatus: "PENDING" },
    { id: "retired", state: "RETIRED", references: 1, validManifest: true, keys: ["old"], cleanupStatus: "PENDING" })
  data.journals.push({ id: "journal", status: "PENDING" })
  const inventory = objects()
  inventory.seen.add("old")
  const report = assess(data, { ...temporary, entries: [{ jobId: id, type: "directory", reference: "opaque" }] }, inventory)
  for (const code of ["ACTIVE_JOB", "REAPPEARED_WORKSPACE", "INVALID_ASSET_MANIFEST", "UNREFERENCED_ASSET_REVIEW", "CLEANUP_WITH_LIVE_ASSET",
    "REFERENCED_ASSET_NOT_READY", "ASSET_CLEANUP_UNCONFIRMED", "RETIRED_OBJECT_REMAINS", "ORPHAN_CLEANUP_PENDING"]) {
    assert.ok(report.cases.some(entry => entry.code === code), code)
  }
})

test("DB usa transacción READ ONLY y revierte un error en vez de asumir cero referencias", async () => {
  for (const fail of [false, true]) {
    const statements = []
    const client = { async query(sql) {
      statements.push(sql)
      if (fail && sql.startsWith("SELECT")) throw new Error("unavailable")
      return { rows: sql.includes("AS owners") ? [database().counts] : [] }
    } }
    if (fail) await assert.rejects(readDatabase(client))
    else assert.equal((await readDatabase(client)).jobs.length, 0)
    assert.equal(statements[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    assert.equal(statements.at(-1), fail ? "ROLLBACK" : "COMMIT")
    assert.ok(statements.every(sql => /^(BEGIN|SET LOCAL|SELECT|COMMIT|ROLLBACK)/.test(sql)))
  }
})
