import assert from "node:assert/strict"
import { once } from "node:events"
import { inspect } from "node:util"
import { test } from "node:test"
import express from "express"
import { AppError } from "../errors/AppError"
import { errorHandler } from "./errorHandler"

test("el manejador conserva el contrato HTTP sin copiar datos de la petición", { timeout: 10000 }, async (t) => {
    const marker = "MARCADOR_SINTETICO_JSON"
    const diagnostic = t.mock.method(console, "error", () => {})
    const app = express()
    app.use(express.json())
    app.post("/json", (req, res) => { res.json(req.body) })
    app.post("/unexpected", (req) => {
        throw Object.assign(new Error(req.body.label), { body: req.body })
    })
    app.get("/domain", (_req, res) => {
        res.set({ "Content-Type": "image/webp", "Content-Length": "100", ETag: '"image"', "Cache-Control": "public" })
        throw new AppError(409, "Conflict", "DOMAIN_CONFLICT")
    })
    let failStream: (() => void) | undefined
    app.get("/stream", (_req, res, next) => {
        failStream = () => next(new Error(marker))
        res.type("image/webp").write("partial")
    })
    app.use(errorHandler)
    const server = app.listen(0, "127.0.0.1")
    t.after(() => { server.close(); server.closeAllConnections() })
    await once(server, "listening")
    const address = server.address()
    assert(address && typeof address !== "string")
    const origin = `http://127.0.0.1:${address.port}`
    const post = (path: string, body: string) => fetch(`${origin}${path}?fixture=${marker}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Fixture": marker },
        body,
    })
    const valid = JSON.stringify({ label: marker })

    for (const [response, status, expected] of [
        [await post("/json", `{"label":"${marker}"`), 400, { error: "Invalid JSON" }],
        [await post("/json", JSON.stringify({ label: marker.repeat(5000) })), 413, { error: "Request body too large" }],
        [await post("/unexpected", valid), 500, { error: "Internal server error" }],
        [await fetch(`${origin}/domain`), 409, { error: "Conflict", code: "DOMAIN_CONFLICT" }],
    ] as const) {
        assert.equal(response.status, status)
        assert.equal(response.headers.get("cache-control"), "no-store")
        assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/)
        const body = await response.text()
        assert(!body.includes(marker))
        assert.deepEqual(JSON.parse(body), expected)
    }
    const accepted = await post("/json", valid)
    assert.equal(accepted.status, 200)
    assert.equal(await accepted.text(), valid)

    const partial = await fetch(`${origin}/stream`)
    assert.equal(partial.status, 200)
    assert.equal(partial.headers.get("content-type"), "image/webp")
    const reader = partial.body!.getReader()
    const first = await reader.read()
    assert.equal(Buffer.from(first.value!).toString(), "partial")
    assert(failStream)
    failStream()
    await assert.rejects(reader.read())

    const logs = diagnostic.mock.calls.map(({ arguments: args }) => args)
    assert(!inspect(logs, { depth: null }).includes(marker))
    assert.deepEqual(logs, [
        [{ event: "unexpected_request_error", status: 500 }],
        [{ event: "response_interrupted" }],
    ])
})
