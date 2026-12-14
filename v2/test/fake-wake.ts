import { Store } from "../src/store.ts";
import assert from "node:assert/strict";
const [home, room] = process.argv.slice(2);
const client = new Store(
  home,
  "kiro",
  Date.now,
  process.env.AGENTWEAVE_WAKE_TOKEN,
);
const m = client.receive(room)!;
assert.ok(m);
assert.equal(client.receive(room), null);
assert.throws(() => client.receive("private"));
assert.throws(() => client.send(room, "forged", "unrelated", ["audio"]));
client.settle(room, String(m.delivery), Number(m.generation), true);
if (!m.parent) client.send(room, "answer", "recorded", [], String(m.message));
client.db.close();
