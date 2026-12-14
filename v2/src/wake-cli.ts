import { parseArgs } from "node:util";
import type { Store } from "./store.ts";
import { defaults, recentWakes, Waker } from "./waker.ts";

export async function wakeCommand(
  store: Store,
  action: string,
  args: string[],
) {
  if (action === "status") {
    console.table(
      store.all(
        `SELECT m.room,m.alias,t.host FROM wake_targets t JOIN members m ON t.member=m.id WHERE m.active=1`,
      ),
    );
    console.table(recentWakes(store));
    return;
  }
  if (action !== "run") throw Error("waker run [--dry-run] | waker status");
  const { values: v } = parseArgs({
    args,
    options: {
      "dry-run": { type: "boolean" },
      "interval-ms": { type: "string" },
      "per-minute": { type: "string" },
      "per-thread": { type: "string" },
      daily: { type: "string" },
      "timeout-ms": { type: "string" },
      "backoff-ms": { type: "string" },
    },
  });
  const waker = new Waker(store, {
    interval: Number(v["interval-ms"] ?? defaults.interval),
    perMinute: Number(v["per-minute"] ?? defaults.perMinute),
    perThread: Number(v["per-thread"] ?? defaults.perThread),
    daily: Number(v.daily ?? defaults.daily),
    timeout: Number(v["timeout-ms"] ?? defaults.timeout),
    backoff: Number(v["backoff-ms"] ?? defaults.backoff),
  });
  const stop = new AbortController();
  if (v["dry-run"]) {
    const lines = await waker.tick(stop.signal, true);
    console.log(lines.join("\n") || "No eligible wakes");
    return;
  }
  const cancel = () => stop.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    await waker.run(stop.signal);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
