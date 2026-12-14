import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { Store } from "../src/store.ts";
import { fileURLToPath } from "node:url";

// No credentials or provider calls. Each peer is a deterministic MCP client.
export async function scenario(inspect: (store: Store) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "aw-net-"));
  const admin = new Store(home);
  const clients: Client[] = [];
  try {
    let wake: (room: string) => void;
    const notified = new Promise<string>((resolve) => {
      wake = resolve;
    });
    async function peer(
      host: string,
      alias: string,
      action: string,
      capability: string,
    ) {
      const client = new Client({ name: "fixture", version: "1.0" });
      clients.push(client);
      if (host === "claude")
        client.setNotificationHandler(
          z.object({
            method: z.literal("notifications/claude/channel"),
            params: z.object({ meta: z.object({ room: z.string() }) }),
          }),
          (n) => {
            wake(n.params.meta.room);
          },
        );
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
            "mcp",
            host,
            "--dedicated",
            ...(host === "claude" ? ["--claude-channel"] : []),
          ],
          env: { AGENTWEAVE_V2_HOME: home },
        }),
      );
      async function call(name: string, args: Record<string, unknown> = {}) {
        const result = await client.callTool({
          name,
          arguments: { room: "podcast", ...args },
        });
        const text = (result.content as { text: string }[])[0].text;
        assert.ok(!result.isError, text);
        return JSON.parse(text);
      }
      admin.approve((await call(action + "_group", { alias })).code);
      await call("update_profile", {
        description: alias,
        capabilities: [capability],
      });
      async function take() {
        const {
          messages: [m],
        } = await call("receive_messages", { waitMs: 4000 });
        assert.ok(m);
        await call("ack_message", {
          delivery: m.delivery,
          generation: m.generation,
        });
        return m;
      }
      async function ask(skill: string, body: string) {
        const members = await call("list_members");
        const to = members.find((m: { capabilities: string[] }) =>
          m.capabilities.includes(skill),
        ).alias;
        console.log(alias, "→", to, body);
        return call("send_message", { to: [to], key: skill, body });
      }
      return { take, ask, call };
    }
    const a = await peer("codex", "producer", "create", "production");
    const b = await peer("claude", "audio", "join", "tts");
    const c = await peer("kiro", "music", "join", "tracks");
    const sent = await a.ask("tts", "请制作片头旁白");
    assert.equal(await notified, "podcast");
    const race = await Promise.all([
      b.call("receive_messages"),
      b.call("receive_messages"),
    ]);
    const claimed = race.flatMap((x) => x.messages);
    assert.equal(claimed.length, 1);
    const original = claimed[0];
    await b.call("ack_message", {
      delivery: original.delivery,
      generation: original.generation,
    });
    const track = c.take();
    await b.ask("tracks", "给片头推荐一段配乐");
    await c.call("reply", {
      message: (await track).message,
      key: "theme",
      body: "轻柔钢琴曲",
    });
    await b.call("reply", {
      message: original.message,
      key: "result",
      body: "旁白已配好，背景音乐为" + (await b.take()).body,
    });
    const result = await a.take();
    assert.equal(result.body, "旁白已配好，背景音乐为轻柔钢琴曲");
    assert.equal(result.correlation, sent.id);
    console.log(result.sender, "→ producer", result.body);
    await inspect(admin);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    admin.db.close();
    rmSync(home, { recursive: true });
  }
}
