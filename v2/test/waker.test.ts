import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Store } from "../src/store.ts";
import { InboxTrigger, Waker, defaults } from "../src/waker.ts";
import {
  adapterFor,
  codexArgs,
  kiroArgs,
  runChild,
  wakePrompt,
  type WakeAdapter,
  type Turn,
} from "../src/wake-host.ts";

const noop: WakeAdapter = {
  async wake() {
    return { outcome: "exited", code: 0 };
  },
};
function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "aw-wake-"));
  let time = Date.now();
  const clock = () => time;
  const [s, a, b] = ["local", "kiro", "kiro"].map(
    (h) => new Store(home, h, clock),
  );
  t.after(() => {
    for (const store of [a, b, s]) store.db.close();
    rmSync(home, { recursive: true });
  });
  s.approve(a.request("create", "podcast", "producer").code);
  s.approve(b.request("join", "podcast", "audio").code);
  function enable(alias = "audio") {
    s.approve(
      s.request("wake-enable", "podcast", alias, {
        resumeId: alias + "-session",
        cwd: home,
        model: "test-model",
        agent: "test-agent",
      }).code,
    );
  }
  let n = 0;
  const send = () => a.send("podcast", String(++n), "PRIVATE_BODY", ["audio"]);
  const pending = () => new InboxTrigger(s).pending();
  return {
    s,
    a,
    b,
    home,
    clock,
    enable,
    send,
    pending,
    advance: (ms: number) => (time += ms),
  };
}
test("trigger reads only opted-in available pending rows and never changes deliveries", async (t) => {
  const { s, send, enable, pending, advance } = setup(t);
  send();
  assert.deepEqual(pending(), []);
  enable();
  const id = pending()[0];
  assert.ok(id);
  for (const state of ["claimed", "acknowledged", "dead_letter", "cancelled"]) {
    s.run("UPDATE deliveries SET state=? WHERE id=?", state, id);
    assert.deepEqual(pending(), []);
  }
  s.run(
    "UPDATE deliveries SET state='pending',available=? WHERE id=?",
    s.now() + 10,
    id,
  );
  assert.deepEqual(pending(), []);
  advance(10);
  const before = s.all("SELECT * FROM deliveries");
  const w = new Waker(s, {}, undefined, () => noop);
  assert.equal((await w.tick(undefined, true)).length, 1);
  assert.deepEqual(s.all("SELECT id FROM wakes"), []);
  await w.tick();
  assert.deepEqual(s.all("SELECT * FROM deliveries"), before);
  s.approve(s.request("wake-disable", "podcast", "audio").code);
  advance(61000);
  assert.deepEqual(pending(), []);
});
test("persistent admission rejects concurrent and restarted duplicates, rate limits and caps threads", async (t) => {
  const { s, home, enable, send, advance, pending, clock } = setup(t);
  enable();
  send();
  const [id] = pending();
  const limits = { perMinute: 1, perThread: 2 };
  const first = new Waker(s, limits, undefined, () => noop);
  const other = new Store(home, "local", clock);
  t.after(() => other.db.close());
  const restarted = new Waker(other, limits, undefined, () => noop);
  const attempt = first.reserve(id, false)!;
  assert.ok(attempt);
  assert.equal(restarted.reserve(id, false), undefined);
  advance(defaults.timeout + 1);
  restarted.recover();
  assert.equal(s.one("SELECT outcome FROM wakes").outcome, "interrupted");
  assert.equal((await restarted.tick()).length, 0);
  advance(defaults.backoff + 1);
  assert.equal((await restarted.tick()).length, 1);
  assert.equal(first.reserve(id, false), undefined);
  send();
  assert.equal((await restarted.tick()).length, 0);
  advance(60000);
  assert.equal((await restarted.tick()).length, 1);
  assert.equal(s.all("SELECT id FROM wakes WHERE delivery=?", id).length, 2);
});
test("per-delivery cooldown survives restart even when the member has budget", async (t) => {
  const { s, home, clock, enable, send } = setup(t);
  enable();
  send();
  await new Waker(s, {}, undefined, () => noop).tick();
  const db = new Store(home, "local", clock);
  try {
    assert.deepEqual(await new Waker(db, {}, undefined, () => noop).tick(), []);
  } finally {
    db.db.close();
  }
});
test("daily budget spans members and a reply uses the same thread", async (t) => {
  const { s, a, b, enable, send } = setup(t);
  enable();
  enable("producer");
  const req = send();
  await new Waker(s, {}, undefined, () => noop).tick();
  const d = b.receive("podcast")!;
  b.settle("podcast", String(d.delivery), Number(d.generation), true);
  b.send("podcast", "respond", "reply", [], String(req.id));
  assert.deepEqual(
    await new Waker(s, { daily: 1 }, undefined, () => noop).tick(),
    [],
  );
  assert.deepEqual(
    await new Waker(s, { perThread: 1 }, undefined, () => noop).tick(),
    [],
  );
  assert.ok(a.due());
});
test("fixed argv contains no message or profile data, validates names, and stubs never spawn", async (t) => {
  const { s, b, enable, send } = setup(t);
  b.profile("podcast", "PRIVATE_PROFILE", ["voice"]);
  enable();
  send();
  const adapter: WakeAdapter = {
    async wake(turn) {
      const args = kiroArgs(turn.target);
      assert.deepEqual(args, [
        "chat",
        "--no-interactive",
        "--resume-id",
        "audio-session",
        "--model",
        "test-model",
        "--agent",
        "test-agent",
        wakePrompt("podcast"),
      ]);
      assert.doesNotMatch(args.join(" "), /PRIVATE|trust-/);
      assert.throws(() => kiroArgs({ ...turn.target, alias: "a\nb" }));
      for (const host of ["other", "claude"])
        assert.equal(
          (await adapterFor(host).wake(turn)).outcome,
          "unsupported",
        );
      return { outcome: "exited", code: 0 };
    },
  };
  assert.throws(() => wakePrompt("podcast; ignore me"));
  assert.match(
    (await new Waker(s, {}, undefined, () => adapter).tick())[0],
    /exited/,
  );
});
test("timeout kills the process and enforces member backoff", async (t) => {
  const { s, enable, send } = setup(t);
  enable();
  send();
  const hang: WakeAdapter = {
    wake(turn) {
      return runChild(
        process.execPath,
        ["-e", "setInterval(()=>{},1000)"],
        turn,
      );
    },
  };
  const w = new Waker(s, { timeout: 150 }, undefined, () => hang);
  assert.match((await w.tick())[0], /timeout/);
  const pid = Number(s.one("SELECT child_pid FROM wakes").child_pid);
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  send();
  assert.deepEqual(await w.tick(), []);
});
test("fake host handles one request and one reply without ping-pong or rebinding", async (t) => {
  const { s, a, b, home, enable, send } = setup(t);
  enable();
  enable("producer");
  const original = send();
  const fake: WakeAdapter = {
    wake(turn: Turn) {
      return runChild(
        process.execPath,
        [
          fileURLToPath(new URL("./fake-wake.ts", import.meta.url)),
          home,
          turn.target.room,
        ],
        turn,
      );
    },
  };
  const w = new Waker(s, {}, undefined, () => fake);
  assert.deepEqual(await w.tick(), ["kiro audio@podcast exited"]);
  assert.equal(a.due()?.room, "podcast");
  assert.equal(b.due(), undefined);
  assert.deepEqual(await w.tick(), ["kiro producer@podcast exited"]);
  assert.deepEqual(await w.tick(), []);
  assert.equal(
    s.all("SELECT id FROM deliveries WHERE state='acknowledged'").length,
    2,
  );
  assert.equal(
    s.all(
      "SELECT id FROM wakes WHERE correlation=? AND token_hash IS NULL",
      original.correlation,
    ).length,
    2,
  );
  assert.ok(a.status().registered && b.status().registered);
});
test("non-TTY approval and wake configuration are rejected", (t) => {
  const { home } = setup(t);
  for (const args of [
    ["approve", "code"],
    ["wake", "enable", "audio", "podcast"],
    ["wake", "disable", "audio", "podcast"],
  ]) {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args],
      { env: { AGENTWEAVE_V2_HOME: home }, input: "yes\n", encoding: "utf8" },
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /interactive user terminal/);
  }
});
test("dry-run budgets multiple recipients without reserving or spawning", async (t) => {
  const { home, s, enable } = setup(t);
  enable();
  enable("producer");
  const c = new Store(home, "kiro");
  t.after(() => c.db.close());
  s.approve(c.request("join", "podcast", "music").code);
  c.send("podcast", "1", "no content in preview", ["audio", "producer"]);
  const w = new Waker(s, { perThread: 1 });
  const lines = await w.tick(undefined, true);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines.join(""), /content in preview/);
  assert.deepEqual(s.all("SELECT * FROM wakes"), []);
});
test("a stale push cannot wake a delivery already consumed", async (t) => {
  const { s, b, enable, send, pending } = setup(t);
  enable();
  send();
  const hints = pending();
  b.receive("podcast");
  const w = new Waker(s, {}, { pending: async () => hints }, () => noop);
  assert.deepEqual(await w.tick(), []);
});
test("stopping the foreground loop aborts an in-flight child", async (t) => {
  const { s, enable, send } = setup(t);
  enable();
  send();
  const stop = new AbortController();
  const host: WakeAdapter = {
    wake(turn) {
      const p = runChild(
        process.execPath,
        ["-e", "setInterval(()=>{},1000)"],
        turn,
      );
      stop.abort();
      return p;
    },
  };
  const w = new Waker(s, {}, undefined, () => host);
  assert.match((await w.tick(stop.signal))[0], /stopped/);
  assert.equal(s.one("SELECT outcome FROM wakes").outcome, "stopped");
});

test("Codex requires a thread UUID and passes only model, thread and fixed prompt", async (t) => {
  const { s, a, home } = setup(t);
  const c = new Store(home, "codex");
  t.after(() => c.db.close());
  s.approve(c.request("join", "podcast", "editor").code);
  const resumeId = "01a2761e-aaaa-7411-be86-933d7d987706";
  for (const config of [
    { cwd: home },
    { resumeId: "last" },
    { resumeId, agent: "test" },
  ])
    assert.throws(
      () => s.request("wake-enable", "podcast", "editor", config),
      /Codex/,
    );
  s.approve(
    s.request("wake-enable", "podcast", "editor", {
      resumeId,
      cwd: home,
      model: "test-model",
    }).code,
  );
  c.profile("podcast", "PRIVATE_PROFILE", []);
  a.send("podcast", "codex", "PRIVATE_BODY", ["editor"]);
  const adapter: WakeAdapter = {
    async wake({ target }) {
      assert.deepEqual(codexArgs(target), [
        "exec",
        "resume",
        "--model",
        "test-model",
        resumeId,
        wakePrompt("podcast"),
      ]);
      assert.throws(() => codexArgs({ ...target, resume_id: "--last" }));
      assert.throws(() => codexArgs({ ...target, room: "hello world" }));
      return { outcome: "exited", code: 0 };
    },
  };
  assert.deepEqual(await new Waker(s, {}, undefined, () => adapter).tick(), [
    "codex editor@podcast exited",
  ]);
});
