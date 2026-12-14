import test from "node:test";
import assert from "node:assert/strict";
import { scenario } from "./scenario.ts";
import { dashboard } from "../src/dashboard.ts";
test(
  "three real stdio servers discover peers, delegate, notify, and return correlated results",
  { timeout: 20000 },
  async () => {
    await scenario(async (store) => {
      assert.equal(
        store.all("SELECT * FROM deliveries WHERE state='acknowledged'").length,
        4,
      );
      if (!process.env.TEST_DASHBOARD) return;
      store.run(`INSERT INTO wakes(id,member,delivery,host,correlation,started,deadline,finished,outcome,exit_code)
        SELECT 'probe',d.recipient,d.id,'kiro',m.correlation,1,60,2,'failed',1
        FROM deliveries d JOIN messages m ON d.message=m.id LIMIT 1`);
      const { server, url } = await dashboard(store);
      try {
        assert.equal((await fetch(new URL("/data", url))).status, 404);
        assert.equal(
          (await fetch(url + "data", { method: "POST" })).status,
          404,
        );
        const response = await fetch(url + "data");
        const data = (await response.json()) as {
          feed: unknown[];
          wakes: Record<string, unknown>[];
        };
        assert.equal(data.feed.length, 4);
        assert.equal(data.wakes[0].outcome, "failed");
        assert.equal(data.wakes[0].exit_code, 1);
        assert.deepEqual(Object.keys(data.wakes[0]).sort(), [
          "alias",
          "exit_code",
          "finished",
          "host",
          "outcome",
          "room",
          "started",
        ]);
      } finally {
        server.close();
      }
    });
  },
);
