import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, lease, maxAttempts } from "../src/store.ts";

function setup(t: import("node:test").TestContext) {
  const home = mkdtempSync(join(tmpdir(), "weave-"));
  let time = 1;
  const [a, b, c] = ["codex", "claude", "claude"].map(
    (host) => new Store(home, host, () => time),
  );
  t.after(() => {
    for (const s of [a, b, c]) s.db.close();
    rmSync(home, { recursive: true });
  });
  assert.deepEqual(a.status(), { registered: false });
  const code = a.request("create", "podcast", "producer").code;
  assert.equal(a.status().registered, false);
  a.approve(code);
  assert.throws(() => a.approve(code));
  const session = a.approve(b.request("join", "podcast", "audio").code).session;
  return { a, b, c, session, advance: () => (time += lease + 1) };
}
test("opt-in, profile and alias isolation, leave and rejoin", (t) => {
  const { a, b, c } = setup(t);
  assert.throws(() => c.receive("podcast"));
  assert.throws(() => a.approve(c.request("join", "podcast", "audio").code));
  assert.equal(c.status().registered, false);
  a.approve(b.request("create", "dev", "backend").code);
  b.profile("podcast", "speech", ["tts"]);
  assert.equal(b.members("dev")[0].capabilities, undefined);
  assert.throws(() => a.send("dev", "x", "hi", ["backend"]));
  a.send("podcast", "x", "hi", ["audio"]);
  b.leave("podcast");
  a.approve(c.request("join", "podcast", "audio").code);
  assert.equal(c.receive("podcast"), null);
  assert.throws(() => b.receive("podcast"));
});
test("atomic fanout, conflict, private replies, repeated ack", (t) => {
  const { a, b, c } = setup(t);
  a.approve(c.request("join", "podcast", "music").code);
  a.db.exec(
    "CREATE TRIGGER fail_insert BEFORE INSERT ON deliveries WHEN (SELECT count(*) FROM deliveries)>0 BEGIN SELECT RAISE(ABORT,'inject'); END",
  );
  assert.throws(
    () => a.send("podcast", "1", "hi", ["audio", "music"]),
    /inject/,
  );
  assert.equal(a.all("SELECT * FROM messages").length, 0);
  assert.equal(b.receive("podcast"), null);
  a.db.exec("DROP TRIGGER fail_insert");
  const result = a.send("podcast", "1", "hi", ["audio", "music"]);
  assert.deepEqual(a.send("podcast", "1", "hi", ["music", "audio"]), result);
  assert.throws(
    () => a.send("podcast", "1", "different", ["audio", "music"]),
    /conflict/,
  );
  for (const client of [b, c]) {
    const m = client.receive("podcast")!;
    assert.equal(m.message, result.id);
    for (let i = 0; i < 2; i++)
      assert.equal(
        client.settle("podcast", String(m.delivery), Number(m.generation), true)
          .state,
        "acknowledged",
      );
  }
  const reply = b.send("podcast", "2", "done", [], String(result.id));
  assert.equal(reply.correlation, result.id);
  assert.throws(() => c.send("podcast", "3", "oops", [], String(reply.id)));
});
test("recovery fences old process and stale claims, retries reach dead letter", (t) => {
  const { a, b, c, session, advance } = setup(t);
  a.send("podcast", "1", "hi", ["audio"]);
  const m = b.receive("podcast")!;
  const d = String(m.delivery);
  assert.equal(b.receive("podcast"), null);
  a.approve(c.request("register").code, String(session));
  assert.throws(() => b.settle("podcast", d, 1, true));
  assert.equal(c.receive("podcast"), null);
  advance();
  assert.equal(c.receive("podcast")!.generation, 2);
  assert.throws(() => c.settle("podcast", d, 1, true));
  for (let attempt = 3; attempt <= maxAttempts; attempt++) {
    advance();
    assert.equal(c.receive("podcast")!.generation, attempt);
  }
  advance();
  assert.equal(c.receive("podcast"), null);
  assert.equal(a.one("SELECT state FROM deliveries").state, "dead_letter");
});
test("approval expiry and retry delay are enforced without a daemon", (t) => {
  const { a, b, c, advance } = setup(t);
  const pending = c.request("join", "podcast", "music");
  for (let i = 0; i < 5; i++) advance();
  assert.throws(() => a.approve(pending.code));
  a.send("podcast", "1", "hello", ["audio"]);
  const m = b.receive("podcast")!;
  b.settle("podcast", String(m.delivery), 1, false);
  assert.equal(b.receive("podcast"), null);
  advance();
  assert.equal(b.receive("podcast")!.generation, 2);
});

test("wake configuration requires approval and cannot follow a reused alias", (t) => {
  const { a, b, c } = setup(t);
  const pending = a.request("wake-enable", "podcast", "audio", {
    resumeId: "chat-1",
  });
  assert.deepEqual(a.all("SELECT * FROM wake_targets"), []);
  a.approve(pending.code);
  assert.equal(a.one("SELECT host FROM wake_targets").host, "claude");
  assert.throws(() => a.approve(pending.code));
  const stale = a.request("wake-enable", "podcast", "audio", {
    resumeId: "chat-2",
  });
  b.leave("podcast");
  a.approve(c.request("join", "podcast", "audio").code);
  assert.throws(() => a.approve(stale.code));
  assert.deepEqual(a.all("SELECT * FROM wake_targets"), []);
  assert.throws(() =>
    a.request("wake-enable", "podcast", "audio", {
      resumeId: "--trust-all-tools",
    }),
  );
});
