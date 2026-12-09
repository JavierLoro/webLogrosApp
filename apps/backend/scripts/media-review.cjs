// 📚 El diagnóstico observa DB, disco y S3; una coincidencia de nombres nunca autoriza borrar archivos.
const { createHash } = require("node:crypto")
const { constants } = require("node:fs")
const fs = require("node:fs/promises")
const { join, resolve } = require("node:path")

const ROOT_MARKER = ".weblogros-media-root"
const ROOT_CONTENT = "weblogros-media-runtime-v1\n"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ACTIVE = new Set(["RECEIVING", "QUEUED", "PROCESSING", "PUBLISHING"])

// 📚 Los identificadores opacos permiten comparar informes sin publicar rutas, claves S3 ni nombres desconocidos.
function reference(scope, value) {
  return createHash("sha256").update(`${scope}:${value}`).digest("hex")
}

async function inspectTemporaryRoot(root) {
  if (!root || !root.trim()) throw new Error("TEMPORARY_ROOT_REQUIRED")
  root = resolve(root)
  const stat = await fs.lstat(root)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(root) !== root) throw new Error("INVALID_TEMPORARY_ROOT")
  const marker = await fs.open(join(root, ROOT_MARKER), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await marker.stat()
    if (!info.isFile() || info.size !== Buffer.byteLength(ROOT_CONTENT)) throw new Error("INVALID_ROOT_MARKER")
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await marker.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== info.size || buffer.subarray(0, bytesRead).toString() !== ROOT_CONTENT) throw new Error("INVALID_ROOT_MARKER")
  } finally { await marker.close() }
  const entries = []
  // 📚 No entramos en carpetas ni seguimos enlaces dudosos; inspeccionar el contenido requerirá revisar su propiedad primero.
  const directory = await fs.opendir(root)
  for await (const entry of directory) {
    if (entry.name === ROOT_MARKER) continue
    if (entries.length >= 1000) throw new Error("TEMPORARY_REVIEW_LIMIT")
    entries.push({ reference: reference("temporary", entry.name), jobId: UUID.test(entry.name) ? entry.name.toLowerCase() : null,
      type: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" })
  }
  return { rootVerified: true, entries }
}

// 📚 READ ONLY lo impone PostgreSQL: incluso un error futuro en una consulta no obtiene permiso de escritura.
async function readDatabase(client) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
  try {
    await client.query("SET LOCAL statement_timeout = '5s'")
    const { rows: jobs } = await client.query('SELECT id, status, "temporaryCleanedAt" FROM "MediaJob" ORDER BY id')
    const { rows: assets } = await client.query(`SELECT a.id, a.state, a.variants, a."teamId", a."globalOwnerId", a."jobId", j."resourceKey", j."ownerId", j."teamId" AS "jobTeamId",
      c.status AS "cleanupStatus",
      ((SELECT count(*) FROM "Logro" l WHERE l."imageAssetId" = a.id)
       + (SELECT count(*) FROM "AchievementDraft" d WHERE d."imageAssetId" = a.id)
       + (SELECT count(*) FROM "PropuestaLogro" p WHERE p."imageAssetId" = a.id)
       + (SELECT count(*) FROM "Team" t WHERE t."logoAssetId" = a.id)
       + (SELECT count(*) FROM "User" u WHERE u."avatarAssetId" = a.id)
       + (SELECT count(*) FROM "TeamMembership" m WHERE m."avatarAssetId" = a.id))::int AS "references"
      FROM "MediaAsset" a JOIN "MediaJob" j ON j.id = a."jobId"
      LEFT JOIN "MediaAssetCleanup" c ON c."assetId" = a.id ORDER BY a.id`)
    const { rows: journals } = await client.query('SELECT id, status FROM "MediaOrphanCleanup" ORDER BY id')
    const { rows: [counts] } = await client.query(`SELECT
      (SELECT count(*)::int FROM "MediaRuntimeOwner") AS owners,
      (SELECT count(*)::int FROM "AchievementDraft") AS drafts,
      (SELECT count(*)::int FROM "MediaAssetCleanup") AS "assetCleanups",
      (SELECT count(*)::int FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrations`)
    await client.query("COMMIT")
    return { jobs, assets, journals, counts }
  } catch (error) { await client.query("ROLLBACK"); throw error }
}

// 📚 Una lista parcial no demuestra ausencia: exigimos todas las páginas y rechazamos continuaciones repetidas.
async function inspectObjects(listPage, known) {
  const seen = new Set()
  const unknown = []
  const tokens = new Set()
  let token
  let pages = 0
  let bytes = 0
  do {
    if (++pages > 100) throw new Error("OBJECT_REVIEW_LIMIT")
    const page = await listPage(token)
    if (typeof page.IsTruncated !== "boolean") throw new Error("INVALID_OBJECT_LIST")
    for (const object of page.Contents ?? []) {
      if (typeof object.Key !== "string" || !Number.isSafeInteger(object.Size) || object.Size < 0 || seen.has(object.Key)) {
        throw new Error("INVALID_OBJECT_LIST")
      }
      seen.add(object.Key)
      bytes += object.Size
      if (!known.has(object.Key)) unknown.push(reference("object", object.Key))
    }
    if (!page.IsTruncated) break
    token = page.NextContinuationToken
    if (typeof token !== "string" || !token || tokens.has(token)) throw new Error("INCOMPLETE_OBJECT_LIST")
    tokens.add(token)
  } while (true)
  return { count: seen.size, bytes, pages, unknown, seen }
}

// 📚 Clasificar un caso solo pide revisión; ni una referencia ausente ni PASS conceden permiso de borrado.
function assess(database, temporary, objects) {
  const cases = []
  for (const entry of temporary.entries) {
    const job = database.jobs.find(job => job.id.toLowerCase() === entry.jobId)
    cases.push({ reference: entry.reference, code: entry.type === "symlink" ? "TEMPORARY_SYMLINK"
      : !job ? "UNKNOWN_TEMPORARY_ENTRY" : ACTIVE.has(job.status) ? "ACTIVE_WORKSPACE"
      : job.temporaryCleanedAt ? "REAPPEARED_WORKSPACE" : "TERMINAL_WORKSPACE_REVIEW", type: entry.type })
  }
  for (const job of database.jobs) {
    if (ACTIVE.has(job.status) || !job.temporaryCleanedAt) cases.push({ reference: reference("job", job.id),
      code: ACTIVE.has(job.status) ? "ACTIVE_JOB" : "TEMPORARY_CLEANUP_UNCONFIRMED" })
  }
  for (const asset of database.assets) {
    const ref = reference("asset", asset.id)
    if (!asset.validManifest) cases.push({ reference: ref, code: "INVALID_ASSET_MANIFEST" })
    if (asset.cleanupStatus && asset.state !== "RETIRED") cases.push({ reference: ref, code: "CLEANUP_WITH_LIVE_ASSET" })
    if (asset.references > 0 && asset.state !== "READY") cases.push({ reference: ref, code: "REFERENCED_ASSET_NOT_READY" })
    if (asset.references === 0 && asset.state !== "RETIRED") cases.push({ reference: ref, code: "UNREFERENCED_ASSET_REVIEW" })
    if (asset.state === "RETIRED" && asset.cleanupStatus !== "COMPLETE") cases.push({ reference: ref, code: "ASSET_CLEANUP_UNCONFIRMED" })
    for (const key of asset.keys) {
      if (asset.state === "READY" && !objects.seen.has(key)) cases.push({ reference: reference("object", key), code: "MISSING_READY_OBJECT" })
      if (asset.state === "RETIRED" && objects.seen.has(key)) cases.push({ reference: reference("object", key), code: "RETIRED_OBJECT_REMAINS" })
    }
  }
  for (const journal of database.journals) {
    if (journal.status === "PENDING") cases.push({ reference: reference("journal", journal.id), code: "ORPHAN_CLEANUP_PENDING" })
  }
  for (const ref of objects.unknown) cases.push({ reference: ref, code: "OBJECT_WITHOUT_VALID_MANIFEST" })
  return { status: cases.length ? "REVIEW" : "PASS", readOnly: true, deletionAuthorized: false,
    database: { ...database.counts, jobs: database.jobs.length, assets: database.assets.length, orphanCleanups: database.journals.length,
      protectedAssets: database.assets.filter(asset => asset.references > 0).length },
    temporary: { rootVerified: temporary.rootVerified, entries: temporary.entries.length },
    objects: { count: objects.count, bytes: objects.bytes, pages: objects.pages }, cases }
}

async function main() {
  if (process.argv.length !== 2) throw new Error("NO_ARGUMENTS_ALLOWED")
  const { Client } = require("pg")
  const { S3Client, ListObjectsV2Command } = require("@aws-sdk/client-s3")
  const { objectStoreConfigFromEnv } = require(resolve("dist/config/objectStoreEnv"))
  const { mediaAssetVariantSchema } = require(resolve("dist/lib/mediaPublication"))
  const { parseImageTarget, imageObjectKey, imageTargetMatches } = require(resolve("dist/lib/mediaTargets"))
  const config = objectStoreConfigFromEnv()
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_REQUIRED")
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  const s3 = new S3Client({ endpoint: config.endpoint, region: config.region, forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }, maxAttempts: 1 })
  const startedAt = new Date().toISOString()
  try {
    await client.connect()
    const database = await readDatabase(client)
    const known = new Set()
    for (const asset of database.assets) {
      const result = mediaAssetVariantSchema.array().min(1).max(3).safeParse(asset.variants)
      const target = parseImageTarget(asset.resourceKey)
      asset.validManifest = result.success && target && imageTargetMatches(target, { teamId: asset.jobTeamId, ownerId: asset.ownerId }, asset)
        && result.data.every(variant => variant.key === imageObjectKey(target, asset.jobId, variant.filename))
      asset.keys = asset.validManifest ? result.data.map(variant => variant.key) : []
      for (const key of asset.keys) known.add(key)
    }
    const temporary = await inspectTemporaryRoot(process.env.MEDIA_TEMP_ROOT)
    const objects = await inspectObjects(token => s3.send(new ListObjectsV2Command({ Bucket: config.bucket,
      MaxKeys: 1000, ContinuationToken: token }), { abortSignal: AbortSignal.timeout(10000) }), known)
    const report = { startedAt, completedAt: new Date().toISOString(), ...assess(database, temporary, objects) }
    console.log(JSON.stringify(report, null, 2))
    if (report.status !== "PASS") process.exitCode = 2
  } finally { s3.destroy(); await client.end() }
}

module.exports = { inspectTemporaryRoot, readDatabase, inspectObjects, assess, reference }
if (require.main === module || process.argv[1] === "-") main().catch(() => {
  // 📚 Los errores del proveedor pueden contener endpoints y credenciales; el diagnóstico público falla con un código fijo.
  console.error(JSON.stringify({ status: "ERROR", readOnly: true, deletionAuthorized: false, code: "MEDIA_REVIEW_FAILED" }))
  process.exitCode = 1
})
