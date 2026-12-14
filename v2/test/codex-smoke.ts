import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Store } from "../src/store.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
// Diagnostic only. No turn/start, access to user config or persistent registrations.
const home = mkdtempSync(join(tmpdir(), "aw-codex-"));
const codexHome = join(home, "codex");
mkdirSync(codexHome);
const file = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
writeFileSync(
  join(codexHome, "config.toml"),
  "[mcp_servers.weave]\ncommand = " +
    JSON.stringify(process.execPath) +
    "\nargs = " +
    JSON.stringify([file, "mcp", "codex", "--dedicated"]) +
    "\n",
);
const db = new Store(join(home, ".agentweave-v2"));
const child = spawn("codex", ["app-server"], {
  cwd: home,
  env: { HOME: home, CODEX_HOME: codexHome, PATH: process.env.PATH },
  stdio: ["pipe", "pipe", "ignore"],
});
let seq = 0;
const waits = new Map();
function send(
  method: string,
  params: object,
  request = true,
): Promise<any> | undefined {
  const id = request ? ++seq : undefined;
  child.stdin.write(JSON.stringify({ method, id, params }) + "\n");
  if (request)
    return new Promise((resolve, reject) => waits.set(id, { resolve, reject }));
}
createInterface({ input: child.stdout }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id && waits.has(m.id)) {
    const w = waits.get(m.id);
    m.error ? w.reject(m.error) : w.resolve(m.result);
    waits.delete(m.id);
  }
});
const done = new Promise<void>((resolve) =>
  child.on("close", () => {
    for (const w of waits.values()) w.reject(Error("Codex closed"));
    resolve();
  }),
);
child.on("error", (e) => console.error(e.message));
const timeout = setTimeout(() => child.kill(), 16000);
try {
  await send("initialize", {
    clientInfo: { name: "aw_check", version: "0.1.0" },
    capabilities: { experimentalApi: true },
  });
  send("initialized", {}, false);
  const thread = async () =>
    (await send("thread/start", { ephemeral: true, cwd: home })).thread.id;
  const call = async (threadId: string, tool: string, args = {}) => {
    const r = await send("mcpServer/tool/call", {
      threadId,
      server: "weave",
      tool,
      arguments: args,
    });
    return JSON.parse(r.content[0].text);
  };
  const a = await thread(),
    b = await thread();
  assert.notEqual(a, b);
  assert.equal((await call(a, "get_session")).registered, false);
  assert.equal((await call(b, "get_session")).registered, false);
  db.approve(
    (await call(a, "create_group", { room: "team", alias: "alice" })).code,
  );
  assert.equal((await call(a, "get_session")).registered, true);
  assert.equal(
    (await call(b, "get_session")).registered,
    false,
    "Threads share a connection. Do not enable dedicated mode.",
  );
  db.approve(
    (await call(b, "join_group", { room: "team", alias: "bob" })).code,
  );
  await call(a, "send_message", {
    room: "team",
    key: "test",
    body: "hello",
    to: ["bob"],
  });
  assert.deepEqual(
    (await call(a, "receive_messages", { room: "team" })).messages,
    [],
  );
  const [message] = (await call(b, "receive_messages", { room: "team" }))
    .messages;
  assert.equal(message.body, "hello");
  assert.equal(message.sender, "alice");
  await call(b, "ack_message", {
    room: "team",
    delivery: message.delivery,
    generation: message.generation,
  });
  await call(b, "reply", {
    room: "team",
    key: "reply",
    message: message.message,
    body: "received",
  });
  const [reply] = (await call(a, "receive_messages", { room: "team" }))
    .messages;
  assert.equal(reply.body, "received");
  assert.equal(reply.sender, "bob");
  console.log(
    "PASS: two separate Codex App Server threads, opt-in membership, mailbox isolation and reply",
  );
} finally {
  child.kill();
  clearTimeout(timeout);
  await done;
  db.db.close();
  rmSync(home, { recursive: true });
}
