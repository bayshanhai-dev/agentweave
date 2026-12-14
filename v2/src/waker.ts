import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { memberName, tokenHash } from "./wake-config.ts";
import {
  adapterFor,
  type Target,
  type Result,
  type WakeAdapter,
} from "./wake-host.ts";
import type { Store } from "./store.ts";

export const defaults = {
  interval: 3000,
  perMinute: 2,
  perThread: 4,
  daily: 40,
  timeout: 90000,
  backoff: 120000,
};
export type Limits = typeof defaults;
const minute = 60000,
  day = 86400000;

// A trigger supplies hints only. Always recheck authorization and budgets
// against current mailbox state when reserving a turn.
export interface WakeTrigger {
  pending(limits: Limits): string[] | Promise<string[]>;
}
export class InboxTrigger implements WakeTrigger {
  store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  pending(limits: Limits = defaults) {
    const now = this.store.now();
    // Return at most one candidate per membership. A capped thread must not
    // prevent a later unrelated request from being discovered.
    return this.store
      .all(
        `SELECT (
   SELECT d.id FROM deliveries d INDEXED BY inbox JOIN messages msg ON msg.id=d.message
   WHERE d.recipient=t.member AND d.state='pending' AND d.available<=?
   AND NOT EXISTS(SELECT 1 FROM wakes w WHERE w.delivery=d.id AND w.started>?)
   AND (SELECT count(*) FROM wakes w WHERE w.correlation=msg.correlation)<?
   LIMIT 1
 ) AS id FROM wake_targets t JOIN members m ON m.id=t.member AND m.active=1
 WHERE NOT EXISTS(SELECT 1 FROM wakes w WHERE w.member=t.member AND w.finished IS NULL)`,
        now,
        now - minute,
        limits.perThread,
      )
      .flatMap((row) => (row.id ? [String(row.id)] : []));
  }
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
export function recentWakes(store: Store) {
  return store.all(`SELECT m.alias,m.room,w.host,w.started,w.finished,w.outcome,w.exit_code FROM wakes w
 JOIN members m ON m.id=w.member ORDER BY w.started DESC,w.rowid DESC LIMIT 25`);
}
export class Waker {
  store: Store;
  limits: Limits;
  trigger: WakeTrigger;
  adapter: (host: string) => WakeAdapter;
  constructor(
    store: Store,
    limits: Partial<Limits> = {},
    trigger: WakeTrigger = new InboxTrigger(store),
    adapter = adapterFor,
  ) {
    this.store = store;
    this.limits = { ...defaults, ...limits };
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647)
        throw Error("Invalid wake limit: " + key);
    }
    this.trigger = trigger;
    this.adapter = adapter;
  }
  recover() {
    const s = this.store;
    for (const row of s.all(
      "SELECT id,child_pid FROM wakes WHERE finished IS NULL AND deadline<=?",
      s.now(),
    )) {
      // Never signal a PID recovered from disk. It could have been recycled.
      if (row.child_pid && alive(Number(row.child_pid))) continue;
      s.run(
        "UPDATE wakes SET outcome='interrupted',finished=?,token_hash=NULL WHERE id=? AND finished IS NULL AND child_pid IS ?",
        s.now(),
        row.id,
        row.child_pid,
      );
    }
  }
  reserve(delivery: string, dry: boolean, preview: string[] = []) {
    const s = this.store,
      l = this.limits;
    const check = () => {
      const now = s.now();
      const row = s.all(
        `SELECT t.*,d.id AS delivery,m.room,m.alias,msg.correlation FROM deliveries d
 JOIN wake_targets t ON t.member=d.recipient
 JOIN members m ON m.id=t.member AND m.active=1
 JOIN messages msg ON msg.id=d.message
 WHERE d.id=? AND d.state='pending' AND d.available<=?`,
        delivery,
        now,
      )[0];
      if (!row) return;
      const target = row as Target;
      memberName.parse(target.room);
      memberName.parse(target.alias);
      const blocked = s.all(
        `SELECT 1 WHERE
 EXISTS(SELECT 1 FROM wakes WHERE member=? AND finished IS NULL)
 OR EXISTS(SELECT 1 FROM wakes WHERE delivery=? AND started>?)
 OR EXISTS(SELECT 1 FROM wakes WHERE member=? AND finished>? AND outcome!='exited')
 OR (SELECT count(*) FROM wakes WHERE member=? AND started>?)>=?
 OR (SELECT count(*) FROM wakes WHERE correlation=?)>=?
 OR (SELECT count(*) FROM wakes WHERE started>=?)>=?`,
        row.member,
        delivery,
        now - minute,
        row.member,
        now - l.backoff,
        row.member,
        now - minute,
        l.perMinute,
        row.correlation,
        l.perThread - preview.filter((c) => c === row.correlation).length,
        Math.floor(now / day) * day,
        l.daily - preview.length,
      );
      if (blocked.length) return;
      const id = randomUUID(),
        token = randomBytes(32).toString("hex");
      if (!dry)
        s.run(
          `INSERT INTO wakes(id,member,delivery,host,correlation,started,deadline,outcome,token_hash)
 VALUES(?,?,?,?,?,?,?,'running',?)`,
          id,
          row.member,
          delivery,
          row.host,
          row.correlation,
          now,
          now + l.timeout,
          tokenHash(token),
        );
      return { id, target, token, correlation: String(row.correlation) };
    };
    return dry ? check() : s.tx(check);
  }
  async tick(signal = new AbortController().signal, dry = false) {
    if (!dry) this.recover();
    const seen = new Set<string>();
    const preview: string[] = [];
    const results = [];
    for (const delivery of await this.trigger.pending(this.limits)) {
      if (signal.aborted) break;
      const attempt = this.reserve(delivery, dry, preview);
      if (!attempt) continue;
      const { target, id, token } = attempt;
      const label = target.host + " " + target.alias + "@" + target.room;
      if (dry) {
        if (seen.has(target.member)) continue;
        results.push("Would wake " + label);
        preview.push(attempt.correlation);
        seen.add(target.member);
        continue;
      }
      const stop = new AbortController();
      const cancel = () => stop.abort("stopped");
      signal.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(
        () => stop.abort("timeout"),
        this.limits.timeout,
      );
      let result: Result;
      try {
        result = await this.adapter(target.host).wake({
          target,
          signal: stop.signal,
          token,
          onSpawn: (pid) => {
            this.store.run("UPDATE wakes SET child_pid=? WHERE id=?", pid, id);
          },
        });
      } catch {
        result = { outcome: "failed", code: null };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
      }
      this.store.run(
        "UPDATE wakes SET finished=?,outcome=?,exit_code=?,token_hash=NULL WHERE id=? AND finished IS NULL",
        this.store.now(),
        result.outcome,
        result.code,
        id,
      );
      results.push(
        label +
          " " +
          result.outcome +
          (result.message ? " " + result.message : ""),
      );
    }
    return results;
  }
  async run(signal: AbortSignal) {
    while (!signal.aborted) {
      for (const line of await this.tick(signal)) console.log(line);
      try {
        await sleep(this.limits.interval, undefined, { signal });
      } catch (e) {
        if (!signal.aborted) throw e;
      }
    }
  }
}
