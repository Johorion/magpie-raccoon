// The guards a chat request lives by: a stream that stalls, a 429 that names a
// rest, the model a refusal is about, and the two body shapes Raccoon refuses
// before it answers anything (a tool schema with no type, too many output
// tokens). Each is exercised through the export the loader uses, so a change
// that only looks right in isolation still fails here.

import { test, expect, beforeEach, afterEach } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RaccoonAuthPlugin, _internal } from "./index.mjs"

const enc = new TextEncoder()
let server = null
let topDir = null

function fakeJwt(claims) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url")
  return `${h}.${p}.sig`
}

function startServer(routes) {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url)
      const handler = routes[`${req.method} ${u.pathname}`] || routes[u.pathname]
      if (!handler) return new Response(JSON.stringify({ code: 404, message: "not found" }), { status: 404 })
      return handler(req, u)
    },
  })
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
  return server
}

async function loadedChat(body) {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: tok, expires: Date.now() + 3600_000 }))
  return loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify(body) })
}

function streamOf(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk))
      controller.close()
    },
  })
}

// a body that sends one chunk and then never speaks again
function stalledBody(first = "data: {\"model\":\"sn-kimi-k3-1-pro\"}\n\n") {
  return new ReadableStream({
    start(controller) {
      if (first) controller.enqueue(enc.encode(first))
    },
  })
}

async function readAll(body) {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let text = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    text += dec.decode(value, { stream: true })
  }
  return text + dec.decode()
}

const saved = {}
beforeEach(() => {
  saved.first = process.env.RACCOON_STREAM_FIRST_MS
  saved.idle = process.env.RACCOON_STREAM_IDLE_MS
  saved.site = process.env.RACCOON_MAIN_SITE_URL
  saved.top = process.env.RACCOON_TOP_BALANCE_FILE
  process.env.RACCOON_STREAM_FIRST_MS = "40"
  process.env.RACCOON_STREAM_IDLE_MS = "40"
  process.env.RACCOON_MAIN_SITE_URL = "http://127.0.0.1:9"
  process.env.RACCOON_AUTO_CLAIM = "0"
  process.env.RACCOON_BILL_CREDIT_TIMEOUT_MS = "0"
  topDir = mkdtempSync(join(tmpdir(), "raccoon-guard-"))
  process.env.RACCOON_TOP_BALANCE_FILE = join(topDir, "raccoon-top-balance.json")
})
afterEach(() => {
  server?.stop(true)
  server = null
  _internal.cooldowns.clear()
  for (const [key, name] of [
    ["first", "RACCOON_STREAM_FIRST_MS"],
    ["idle", "RACCOON_STREAM_IDLE_MS"],
    ["site", "RACCOON_MAIN_SITE_URL"],
    ["top", "RACCOON_TOP_BALANCE_FILE"],
  ]) {
    if (saved[key] === undefined) delete process.env[name]
    else process.env[name] = saved[key]
  }
})

test("a body that keeps sending passes through untouched", async () => {
  const body = _internal.timedSseBody(streamOf("data: a\n\n", "data: b\n\n"), { firstMs: 40, idleMs: 40 })
  expect(await readAll(body)).toBe("data: a\n\ndata: b\n\n")
})

test("a stream that never sends its first chunk is closed with an upstream_timeout frame", async () => {
  const body = _internal.timedSseBody(stalledBody(""), { firstMs: 30, idleMs: 5_000 })
  const text = await readAll(body)
  expect(text).toContain("upstream_timeout")
  expect(text).toContain("第一个数据块")
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
})

test("a stream that stops between chunks is closed with the idle wait named", async () => {
  const body = _internal.timedSseBody(stalledBody(), { firstMs: 5_000, idleMs: 30 })
  const text = await readAll(body)
  expect(text).toContain("data: {\"model\":\"sn-kimi-k3-1-pro\"}")
  expect(text).toContain("没有新数据")
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
})

test("readWithTimeout hands a read through when nothing is pending", async () => {
  const reader = streamOf("x").getReader()
  const read = await _internal.readWithTimeout(reader, 1_000, true)
  expect(new TextDecoder().decode(read.value)).toBe("x")
})

test("a tool that takes no arguments goes out as an object schema", () => {
  const body = { tools: [{ type: "function", function: { name: "now", parameters: {} } }] }
  expect(_internal.objectToolParams(body)).toBe(true)
  expect(body.tools[0].function.parameters).toEqual({ type: "object", properties: {} })
})

test("a tool schema that already names a type is left exactly as it came", () => {
  const params = { type: "object", properties: { q: { type: "string" } }, required: ["q"] }
  const body = { tools: [{ type: "function", function: { name: "search", parameters: params } }] }
  expect(_internal.objectToolParams(body)).toBe(false)
  expect(body.tools[0].function.parameters).toBe(params)
})

test("an untyped schema is given the object type, its other keys kept", () => {
  const params = { items: {} }
  const body = { tools: [{ function: { name: "x", parameters: params } }] }
  expect(_internal.objectToolParams(body)).toBe(true)
  expect(params).toEqual({ items: {}, type: "object", properties: {} })
})

test("output tokens above the model's own limit are capped, both spellings", () => {
  const body = { max_tokens: 900_000, max_completion_tokens: 900_000 }
  expect(_internal.capOutputTokens(body, 100_000)).toBe(true)
  expect(body).toEqual({ max_tokens: 100_000, max_completion_tokens: 100_000 })
})

test("a request under the limit is not changed", () => {
  const body = { max_tokens: 4_096 }
  expect(_internal.capOutputTokens(body, 100_000)).toBe(false)
  expect(body.max_tokens).toBe(4_096)
})

test("a refusal names the model it is about, on the body and on the header", async () => {
  const res = new Response(JSON.stringify({ code: 2013, message: "output too long" }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })
  const out = await _internal.decorateUpstreamError(res, "sn-kimi-k3-1-pro", "kept")
  expect(out.headers.get("x-magpie-error-model")).toBe("sn-kimi-k3-1-pro")
  expect(out.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const payload = await out.json()
  expect(payload.model).toBe("sn-kimi-k3-1-pro")
})

test("200114 and 1000007 are spelled out, with Raccoon's own words kept", async () => {
  const res = new Response(JSON.stringify({ code: 1000007, message: "积分余额不足，请充值后重试" }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })
  const payload = await (await _internal.decorateUpstreamError(res, "sn-glm-5-4", "kept")).json()
  expect(payload.message).toContain("积分余额不足")
  expect(payload.message).toContain("1000007")
  expect(payload.model).toBe("sn-glm-5-4")
})

test("an error body that isn't JSON passes through, header only", async () => {
  const body = "<html><body>gateway</body></html>"
  const res = new Response(body, { status: 502, headers: { "content-type": "text/html" } })
  const out = await _internal.decorateUpstreamError(res, "sn-kimi-k3-1-pro", "kept")
  expect(out.headers.get("x-magpie-error-model")).toBe("sn-kimi-k3-1-pro")
  expect(await out.text()).toBe(body)
})

test("a 429 keeps its body exactly as Raccoon wrote it", async () => {
  const body = JSON.stringify({ code: 200108, message: "请求过于频繁，请稍后再试" })
  const res = new Response(body, { status: 429, headers: { "content-type": "application/json" } })
  const out = await _internal.decorateUpstreamError(res, "sn-kimi-k3-1-pro", "kept")
  expect(out.status).toBe(429)
  expect(out.headers.get("retry-after")).toBeNull()
  expect(await out.text()).toBe(body)
})

test("a rest the answer names is remembered and answered locally", async () => {
  const res = new Response(JSON.stringify({ code: 429 }), { status: 429, headers: { "retry-after": "7" } })
  const asked = _internal.retryAfterOf(res)
  expect(asked).toBe(7_000)
  const account = { accountId: "raccoon-test-cooldown" }
  const key = _internal.cooldownKeyOf(account)
  expect(_internal.noteCooldown(key, asked)).toBe(7_000)
  expect(_internal.cooldownLeft(key)).toBeGreaterThan(6_000)
  const answer = _internal.cooldownAnswer(_internal.cooldownLeft(key), "kept")
  expect(answer.status).toBe(429)
  expect(answer.headers.get("retry-after")).toBeTruthy()
  const payload = await answer.json()
  expect(payload.error.code).toBe("account_cooldown")
  expect(payload.error.resets_at).toBeGreaterThan(Math.ceil(Date.now() / 1000) - 1)
  _internal.clearCooldown(key)
  expect(_internal.cooldownLeft(key)).toBe(0)
})

test("a 429 with no wait is not remembered, and an HTTP date is read as a wait", async () => {
  expect(_internal.retryAfterOf(new Response("", { status: 429 }))).toBe(0)
  const when = new Date(Date.now() + 30_000).toUTCString()
  const asked = _internal.retryAfterOf(new Response("", { status: 429, headers: { "retry-after": when } }))
  expect(asked).toBeGreaterThan(25_000)
  expect(asked).toBeLessThan(35_000)
})

test("a cooldown never runs longer than the cap", () => {
  const key = "raccoon-test-cap"
  const wait = _internal.noteCooldown(key, 24 * 60 * 60 * 1000)
  expect(wait).toBe(30 * 60_000)
  _internal.clearCooldown(key)
})

test("keys a page or an endpoint echoes back are masked", () => {
  const said = _internal.maskSaid("key sk-abcdefghijklmnop1234 and access_token=abc123def456ghi and Bearer abcdef123456", "")
  expect(said).not.toContain("sk-abcdefghijklmnop1234")
  expect(said).not.toContain("abc123def456ghi")
  expect(said).not.toContain("abcdef123456")
})

test("the loader gives a tool with no parameters an object schema before it leaves", async () => {
  let sent = null
  startServer({
    "POST /api/web/llm/v2/chat/completions": async (req) => {
      sent = await req.json()
      return new Response(JSON.stringify({ id: "chatcmpl-1", model: "sn-kimi-k3", choices: [{ message: { content: "ok" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  })
  const res = await loadedChat({
    model: "sn-kimi-k3",
    messages: [{ role: "user", content: "what time is it" }],
    tools: [{ type: "function", function: { name: "now", description: "the clock", parameters: {} } }],
  })
  expect(res.status).toBe(200)
  expect(sent.tools[0].function.parameters).toEqual({ type: "object", properties: {} })
})

test("a 429 that names a rest keeps the next turn off the wire", async () => {
  let chats = 0
  const said = JSON.stringify({ code: 200108, message: "请求过于频繁，请稍后再试" })
  startServer({
    "POST /api/web/llm/v2/chat/completions": () => {
      chats++
      return new Response(said, { status: 429, headers: { "content-type": "application/json", "retry-after": "5" } })
    },
  })
  const first = await loadedChat({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }] })
  expect(first.status).toBe(429)
  expect(await first.text()).toBe(said)
  expect(chats).toBe(1)
  const second = await loadedChat({ model: "sn-kimi-k3", messages: [{ role: "user", content: "again" }] })
  expect(second.status).toBe(429)
  const payload = await second.json()
  expect(payload.error.code).toBe("account_cooldown")
  expect(second.headers.get("retry-after")).toBeTruthy()
  expect(chats).toBe(1)
})
