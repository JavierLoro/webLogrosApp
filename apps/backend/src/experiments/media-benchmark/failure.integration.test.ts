import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { test } from "node:test"

test("drena el upload pendiente y conserva snapshot terminal tras el primer 503", { skip: process.env.RUN_MEDIA_BENCH_FAILURE !== "1", timeout: 120_000 }, async () => {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/weblogros_diagnostics_ct112")
  assert.equal(process.env.S3_BUCKET, "lockerboard-benchmark-ct112")
  const root = await mkdtemp(join(tmpdir(), "weblogros-media-failure-"))
  const preload = join(root, "runner-preload.cjs")
  // 📚 El preload vive solo en el runner: generator y actor se lanzan sin execArgv
  // 📚 heredado, por lo que la prueba no falsifica el servidor aislado ni su JWT.
  await writeFile(preload, `
const originalFetch = globalThis.fetch;
let imagePosts = 0;
let release;
const secondAccepted = new Promise(resolve => { release = resolve; });
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (init?.method === "POST" && url.includes("/imagen")) {
    imagePosts++;
    if (imagePosts === 1) {
      await secondAccepted;
      return new Response(JSON.stringify({ error: "El directorio temporal contiene archivos desconocidos o inválidos", cause: "secret-must-not-be-retained" }), { status: 503, headers: { "content-type": "application/json" } });
    }
    let response;
    try { response = await originalFetch(input, init); }
    finally { release(); }
    await new Promise(resolve => setTimeout(resolve, 100));
    return response;
  }
  return originalFetch(input, init);
};
`)
  const output = join(root, "result")
  const runFile = join(__dirname, "run.js")
  const child = spawn(process.execPath, ["--require", preload, runFile, "--batches", "3", "--database", "weblogros_diagnostics_ct112", "--bucket", "lockerboard-benchmark-ct112", "--allow-fixtures", "--output", output], {
    cwd: join(__dirname, "../../.."), env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = "", stderr = ""
  child.stdout.on("data", (chunk) => { stdout += chunk.toString() })
  child.stderr.on("data", (chunk) => { stderr += chunk.toString() })
  const exitCode = await new Promise<number>((resolve, reject) => { child.once("error", reject); child.once("close", (code) => resolve(code ?? -1)) })
  try {
    const report = JSON.parse(await readFile(join(output, "report.json"), "utf8")) as any
    const samples = JSON.parse(await readFile(join(output, "samples.json"), "utf8")) as any
    assert.equal(exitCode, 1)
    assert.equal(report.fatal, "UPLOAD_EXPECTED_202_GOT_503")
    assert.equal(samples.uploads.filter((item: any) => item.status === 202).length, 1)
    assert.equal(samples.uploads.filter((item: any) => item.status === 503 && item.error?.category === "temporary_scan_rejected").length, 1)
    assert(samples.uploads.every((item: any) => typeof item.requestId === "string" && typeof item.phase === "string"))
    assert.equal(samples.snapshots.at(-1).phase, "terminal")
    assert.equal(samples.snapshots.at(-1).jobs.filter((job: any) => job.status === "SUCCEEDED").length, 1)
    assert.deepEqual(report.cleanup.before, report.cleanup.after)
    assert.deepEqual(report.cleanup.errors, [])
    assert.equal(report.checks.workerMetricsComplete, true)
    assert.equal(samples.workers.length, 1)
    assert.equal(samples.workers[0].final, true)
    assert.equal(report.actorShutdown.actorExited, true)
    assert.equal(report.actorShutdown.actorClosed, true)
    assert.equal(report.checks.workerLifecycleComplete, true)
    assert.equal(report.checks.actorExitClean, true)
    assert(!JSON.stringify(samples).includes("secret-must-not-be-retained"))
    assert(!stdout.includes("secret-must-not-be-retained") && !stderr.includes("secret-must-not-be-retained"))
  } catch (error) {
    // 📚 Si falla una aserción, la raíz queda disponible para inspeccionar el
    // 📚 shutdown real; no ocultamos la evidencia eliminando el mkdtemp.
    throw new Error(`failure benchmark evidence preserved at ${root}: ${error instanceof Error ? error.message : String(error)}`)
  }
  await rm(root, { recursive: true, force: true })
})
