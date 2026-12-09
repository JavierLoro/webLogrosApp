import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { measureTemporaryUsage } from "./mediaRuntime"

const jobId = "11111111-1111-4111-8111-111111111111"

test("el marker vacío durante open→write no bloquea la medición", async () => {
  const root = await mkdtemp(join(tmpdir(), "media-runtime-usage-"))
  try {
    const directory = join(root, jobId)
    await mkdir(directory)
    await writeFile(join(directory, ".receipt-owner.json"), Buffer.alloc(0))
    assert.equal(await measureTemporaryUsage(root), 0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("la medición conserva las guardas de marker sobredimensionado, symlink y nombres ajenos", async () => {
  const root = await mkdtemp(join(tmpdir(), "media-runtime-usage-"))
  try {
    const directory = join(root, jobId)
    await mkdir(directory)
    await writeFile(join(directory, ".receipt-owner.json"), Buffer.alloc(1025))
    await assert.rejects(measureTemporaryUsage(root), /archivos desconocidos o inválidos/)

    await rm(join(directory, ".receipt-owner.json"))
    await writeFile(join(root, "outside"), "x")
    await assert.rejects(measureTemporaryUsage(root), /archivos desconocidos o inválidos/)

    await rm(join(root, "outside"))
    await symlink("/tmp", join(directory, ".receipt-owner.json"))
    await assert.rejects(measureTemporaryUsage(root), /archivos desconocidos o inválidos/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
