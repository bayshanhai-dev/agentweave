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
      const { server, url } = await dashboard(store);
      try {
        assert.equal((await fetch(new URL("/data", url))).status, 404);
        assert.equal(
          (await fetch(url + "data", { method: "POST" })).status,
          404,
        );
        const response = await fetch(url + "data");
        assert.equal(
          ((await response.json()) as { feed: unknown[] }).feed.length,
          4,
        );
      } finally {
        server.close();
      }
    });
  },
);
