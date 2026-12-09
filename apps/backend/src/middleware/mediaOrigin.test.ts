import assert from "node:assert/strict"
import { createServer } from "node:http"
import test from "node:test"
import express from "express"
import { errorHandler } from "./errorHandler"
import { requireWriteOrigin } from "./mediaOrigin"

test("la política común protege las escrituras antes de leer el cuerpo y conserva los permisos", async () => {
  const allowedOrigin = "https://app.example.test"
  const app = express()
  let writes = 0
  app.use(requireWriteOrigin([allowedOrigin]), express.json())
  app.get("/sample", (_req, res) => { res.sendStatus(200) })
  app.options("/sample", (_req, res) => { res.sendStatus(200) })
  app.all("/sample", async (req, res) => {
    if (req.get("x-fixture-role") !== "writer") {
      res.sendStatus(401)
      return
    }
    if (req.is("multipart/form-data")) {
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      if (!Buffer.concat(parts).includes("benign fixture")) {
        res.sendStatus(400)
        return
      }
    }
    writes++
    res.status(200).json({ body: req.body ?? null })
  })
  app.use(errorHandler)

  const server = createServer(app)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const url = `http://127.0.0.1:${address.port}/sample`
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal((await fetch(url, { method })).status, 200)
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const origin of [undefined, "null", "https://other.example.test"]) {
        const headers = new Headers({ "x-fixture-role": "writer", "Content-Type": "application/json" })
        if (origin) headers.set("Origin", origin)
        const response = await fetch(url, { method, headers, body: "invalid JSON" })
        assert.equal(response.status, 403)
        assert.equal(response.headers.get("Cache-Control"), "no-store")
        assert.deepEqual(await response.json(), { error: "Origen no permitido" })
      }
      const unauthorized = await fetch(url, { method, headers: { Origin: allowedOrigin } })
      assert.equal(unauthorized.status, 401)
      await unauthorized.text()
    }
    assert.equal(writes, 0)

    const headers = { Origin: allowedOrigin, "x-fixture-role": "writer" }
    const json = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: '{"fixture":true}' })
    assert.equal(json.status, 200)
    assert.deepEqual(await json.json(), { body: { fixture: true } })
    const form = new FormData()
    form.set("image", new Blob(["benign fixture"]), "fixture.txt")
    const multipart = await fetch(url, { method: "POST", headers, body: form })
    assert.equal(multipart.status, 200)
    await multipart.json()
    const empty = await fetch(url, { method: "DELETE", headers })
    assert.equal(empty.status, 200)
    await empty.json()
    assert.equal(writes, 3)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
