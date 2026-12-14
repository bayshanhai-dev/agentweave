import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Store } from "../src/store.ts";
import { tokenHash } from "../src/wake-config.ts";

test("fresh MCP processes get only their wake delivery until revocation", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "aw-grant-"));
  const a = new Store(home, "local"),
    b = new Store(home, "codex");
  const client = new Client({ name: "fixture", version: "1.0" });
  t.after(async () => {
    await client.close();
    a.db.close();
    b.db.close();
    rmSync(home, { recursive: true });
  });
  const room = "podcast";
  a.approve(a.request("create", room, "producer").code);
  a.approve(b.request("join", room, "audio").code);
  a.approve(
    a.request("wake-enable", room, "audio", {
      resumeId: "01a2761e-aaaa-7411-be86-933d7d987706",
    }).code,
  );
  a.send(room, "first", "other", ["audio"]);
  const request = a.send(room, "second", "target", ["audio"]);
  const d = a.one(
    "SELECT id,recipient FROM deliveries WHERE message=?",
    request.id,
  );
  a.run(
    `INSERT INTO wakes(id,member,delivery,host,started,deadline,outcome,correlation,token_hash)
 VALUES('turn',?,?,'codex',?,?,'running',?,?)`,
    d.recipient,
    d.id,
    Date.now(),
    Date.now() + 60000,
    request.correlation,
    tokenHash("test-only"),
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
        "mcp",
        "codex",
        "--dedicated",
      ],
      env: { AGENTWEAVE_V2_HOME: home, AGENTWEAVE_WAKE_TOKEN: "test-only" },
    }),
  );
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    "ack_message",
    "get_session",
    "receive_messages",
    "release_message",
    "reply",
  ]);
  const result = await client.callTool({
    name: "receive_messages",
    arguments: { room },
  });
  assert.equal(
    JSON.parse((result.content as { text: string }[])[0].text).messages[0].body,
    "target",
  );
  assert.equal(b.receive(room)?.body, "other");
  a.approve(a.request("wake-disable", room, "audio").code);
  assert.equal(
    (
      await client.callTool({
        name: "ack_message",
        arguments: { room, delivery: d.id, generation: 1 },
      })
    ).isError,
    true,
  );
  assert.equal(
    a.one("SELECT state FROM deliveries WHERE id=?", d.id).state,
    "claimed",
  );
});
