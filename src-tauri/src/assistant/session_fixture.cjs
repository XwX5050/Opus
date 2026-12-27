#!/usr/bin/env node
// Live conversations have only process memory. The restart tests opt into
// a private provider-side snapshot, readable only with the correct native ID.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  appendFileSync, closeSync, existsSync, readFileSync, writeFileSync, writeSync,
} = require("node:fs");
const { basename, dirname, join } = require("node:path");
const { createInterface } = require("node:readline");

const cli = basename(process.argv[1]);
const file = name => join(dirname(process.argv[1]), name);
const capability = existsSync(file("capability")) && readFileSync(file("capability"), "utf8");
const unavailable = existsSync(file("unavailable"))
  ? { code: -32603, message: "temporarily unavailable" } : null;
const snapshot = file("snapshot-" + basename(process.cwd()));
const send = message => writeSync(1, JSON.stringify(message) + "\n");
let session = randomUUID();
let memory = "empty";
let initialized = false;
let started = false;
let waiting;

function resume(id) {
  if (!existsSync(snapshot)) return false;
  const saved = JSON.parse(readFileSync(snapshot, "utf8"));
  assert.equal(id, saved.session);
  assert.equal(cli, saved.cli);
  assert.equal(process.cwd(), saved.cwd);
  session = id;
  memory = saved.memory;
  return true;
}

function answer(prompt) {
  if (prompt === "wait") return "partial";
  if (prompt === "disconnect") process.exit(23);
  if (prompt.startsWith("padding ")) {
    // A long conversation must still use the original live CLI. Reject
    // any concatenated history instead of relying on the expected PID alone.
    assert.equal(prompt, "padding " + "x".repeat(128 * 1024));
    assert.equal(memory, "杏花");
  } else if (prompt === "exit") {
    // Finish writing all frames before signalling EOF to the next submit.
    setImmediate(() => {
      closeSync(1);
      writeFileSync(file("closed"), "");
      process.exit(0);
    });
  } else if (prompt === "remember 杏花" || prompt === "remember 梨花") {
    memory = prompt.slice("remember ".length);
    if (capability) writeFileSync(snapshot, JSON.stringify({ cli, cwd: process.cwd(), session, memory }));
  } else if (capability && prompt !== "recall") {
    assert.equal(memory, "empty");
    assert(prompt.includes("saved question") && prompt.includes("saved answer") && prompt.endsWith("recall"));
    memory = "recovered";
  } else {
    assert.equal(prompt, "recall");
  }
  return JSON.stringify({
    cli, pid: process.pid, cwd: process.cwd(), value: memory,
    contains_history: prompt.includes("saved question"),
  });
}

function codex({ id, method, params }) {
  if (method === "initialized") return;
  if (method === "thread/start" || method === "thread/resume") {
    assert(initialized && !started);
    assert.equal(params.cwd, process.cwd());
    if (method === "thread/resume") {
      assert.equal(params.excludeTurns, true);
      if (unavailable) return send({ id, error: unavailable });
      if (!resume(params.threadId)) {
        return send({ id, error: { code: -32602, message: "thread not found" } });
      }
    } else assert.equal(params.ephemeral, false);
    assert.equal(params.sandbox, "read-only");
    assert.equal(params.approvalPolicy, "never");
    started = true;
    return send({ id, result: { thread: { id: session } } });
  }
  assert.equal(params.threadId, session);
  if (waiting) {
    assert.equal(method, "turn/interrupt");
    assert.equal(params.turnId, waiting);
    send({ id, result: {} });
    send({ method: "turn/completed",
      params: { threadId: session, turn: { id: waiting, status: "interrupted" } } });
    waiting = undefined;
    return;
  }
  assert.equal(method, "turn/start");
  assert.equal(params.input.length, 1);
  const text = answer(params.input[0].text);
  const turnId = randomUUID();
  const frame = { threadId: session, turnId };
  const item = { id: randomUUID(), type: "agentMessage", phase: "final_answer" };
  send({ id, result: { turn: { id: turnId } } });
  send({ method: "item/started", params: { ...frame, item } });
  send({ method: "item/agentMessage/delta", params: { ...frame, itemId: item.id, delta: text } });
  if (text === "partial") {
    waiting = turnId;
    return;
  }
  send({ method: "item/completed", params: { ...frame, item: { ...item, text } } });
  send({ method: "turn/completed",
    params: { threadId: session, turn: { id: turnId, status: "completed" } } });
}

function acp({ id, method, params }) {
  if (method === "session/new" || method === "session/resume" || method === "session/load") {
    assert(initialized && !started);
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.mcpServers, []);
    started = true;
    if (method !== "session/new") {
      assert.equal(method, "session/" + capability);
      if (unavailable) return send({ jsonrpc: "2.0", id, error: unavailable });
      if (!resume(params.sessionId)) {
        return send({ jsonrpc: "2.0", id, error: { code: -32602, message: "session not found" } });
      }
      if (method === "session/load") {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "history" } } } });
      }
      return send({ jsonrpc: "2.0", id, result: {} });
    }
    return send({ jsonrpc: "2.0", id, result: { sessionId: session } });
  }
  assert.equal(params.sessionId, session);
  if (waiting !== undefined) {
    assert.equal(method, "session/cancel");
    send({ jsonrpc: "2.0", id: waiting, result: { stopReason: "cancelled" } });
    waiting = undefined;
    return;
  }
  assert.equal(method, "session/prompt");
  assert.equal(params.prompt.length, 1);
  const text = answer(params.prompt[0].text);
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
  if (text === "partial") {
    waiting = id;
    return;
  }
  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  if (cli === "kimi" && params.prompt[0].text !== "exit") {
    // Kimi resolves the prompt before it looks up the model and context.
    setTimeout(() => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session,
      update: { sessionUpdate: "usage_update", used: id * 100, size: 262144 } } }), 10);
  }
}

function claude(packet) {
  assert.equal(process.argv[process.argv.indexOf("--input-format") + 1], "stream-json");
  assert(!process.argv.includes("--no-session-persistence"));
  if (!started && process.argv.includes("--resume")) {
    assert.equal(packet.type, "control_request");
    assert.equal(packet.request_id, "opus-init");
    assert.equal(packet.request.subtype, "initialize");
    const id = process.argv[process.argv.indexOf("--resume") + 1];
    started = true;
    const result = !unavailable && resume(id)
      ? { subtype: "success", response: {} }
      : { subtype: "error", error: unavailable?.message ?? "No conversation found with session ID: " + id };
    return send({ type: "control_response", response: { request_id: packet.request_id, ...result } });
  }
  if (waiting) {
    assert.equal(packet.type, "control_request");
    assert.equal(packet.request.subtype, "interrupt");
    send({ type: "control_response", response: {
      request_id: packet.request_id, subtype: "success", response: {} } });
    send({ type: "result", subtype: "error_during_execution", is_error: true,
      session_id: session, user_message_uuid: waiting });
    waiting = undefined;
    return;
  }
  assert.equal(packet.type, "user");
  assert.equal(packet.message.role, "user");
  assert.equal(packet.client_composed, true);
  assert(packet.uuid);
  if (started) assert.equal(packet.session_id, session);
  started = true;
  const text = answer(packet.message.content);
  const turn = { session_id: session, user_message_uuid: packet.uuid };
  send({ type: "system", subtype: "init", session_id: session });
  send({ type: "stream_event", ...turn, event: {
    type: "content_block_delta", delta: { type: "text_delta", text } } });
  if (text === "partial") waiting = packet.uuid;
  else send({ type: "result", subtype: "success", result: text, ...turn });
}

createInterface({ input: process.stdin }).on("line", line => {
  const packet = JSON.parse(line);
  // Count even malformed, misrouted or interrupted submissions. No text is logged.
  if (packet.type === "user" || packet.method === "turn/start" || packet.method === "session/prompt") {
    appendFileSync(file("requests"), "1");
  }
  if (cli === "claude") return claude(packet);
  if (packet.method === "initialize") {
    assert.equal(initialized, false);
    initialized = true;
    const agentCapabilities = capability === "resume"
      ? { sessionCapabilities: { resume: {} }, loadSession: true }
      : { loadSession: capability === "load" };
    return send({ id: packet.id, result: { protocolVersion: 1, agentCapabilities } });
  }
  if (cli === "codex") codex(packet);
  else acp(packet);
});
