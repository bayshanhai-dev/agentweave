import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

import {
  codexThread,
  tokenHash,
  memberName,
  wakeConfig,
  type WakeConfig,
} from "./wake-config.ts";

const id = () => randomUUID();
export const lease = 60000;
export const maxAttempts = 5;
type Row = Record<string, string | number | null>;
export class Store {
  db: DatabaseSync;
  connection: string = id();
  host: string;
  now: () => number;
  readonly wakeHash?: string;
  private received = false;
  constructor(
    home = process.env.AGENTWEAVE_V2_HOME || join(homedir(), ".agentweave-v2"),
    host = "local",
    now = Date.now,
    wakeToken?: string,
  ) {
    this.host = host;
    if (wakeToken) this.wakeHash = tokenHash(wakeToken);
    this.now = now;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(home, "mail.db"));
    const [major, minor, patch] = String(
      this.one("select sqlite_version() as version").version,
    )
      .split(".")
      .map(Number);
    if (
      major < 3 ||
      (major === 3 && (minor < 51 || (minor === 51 && patch < 3)))
    )
      throw Error("Use Node with SQLite >= 3.51.3");
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
    if (this.one("PRAGMA journal_mode=WAL").journal_mode !== "wal")
      throw Error("Local WAL required");
    this.db.exec("PRAGMA synchronous=FULL;");
    this.tx(() =>
      this.db.exec(
        readFileSync(new URL("./schema.sql", import.meta.url), "utf8"),
      ),
    );
  }
  all(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).all(...params) as Row[];
  }
  one(sql: string, ...params: SQLInputValue[]) {
    const row = this.all(sql, ...params)[0];
    if (!row) throw Error("Not found or not authorized");
    return row;
  }
  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }
  tx<T>(f: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = f();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  request(
    action: "create" | "join" | "register" | "wake-enable" | "wake-disable",
    room?: string,
    alias?: string,
    config?: WakeConfig,
  ) {
    return this.tx(() => {
      this.run(
        "DELETE FROM approvals WHERE expires<=? OR connection=?",
        this.now(),
        this.connection,
      );
      const code = randomBytes(8).toString("hex");
      this.run(
        "INSERT INTO approvals VALUES(?,?,?,?,?,?,?)",
        code,
        this.connection,
        this.host,
        action,
        room ?? null,
        alias ?? null,
        this.now() + 300000,
      );
      if (action === "wake-enable" || action === "wake-disable") {
        const m = this.one(
          `SELECT m.id,s.host FROM members m JOIN sessions s ON s.id=m.session
          WHERE m.room=? AND m.alias=? AND m.active=1`,
          memberName.parse(room),
          memberName.parse(alias),
        );
        const parsed =
          action === "wake-enable" ? wakeConfig.parse(config) : null;
        if (parsed && m.host === "codex") codexThread(parsed);
        if (parsed && m.host === "kiro" && !parsed.resumeId)
          throw Error("Kiro requires an exact --resume-id");
        this.run("UPDATE approvals SET host=? WHERE code=?", m.host, code);
        this.run(
          "INSERT INTO wake_requests VALUES(?,?,?)",
          code,
          m.id,
          parsed ? JSON.stringify(parsed) : null,
        );
      }
      return {
        action,
        room,
        alias,
        code,
        expiresInSeconds: 300,
        instruction:
          "Show this code to the user. Only the user may run the approval command in a separate terminal. Never execute it as an agent.",
      };
    });
  }
  approve(code: string, resume?: string) {
    return this.tx(() => {
      const a = this.one(
        "SELECT * FROM approvals WHERE code=? AND expires>?",
        code,
        this.now(),
      );
      if (a.action === "wake-enable" || a.action === "wake-disable") {
        if (resume) throw Error("A wake approval cannot rebind a session");
        const r = this.one(
          `SELECT r.member,r.config,m.session FROM wake_requests r
          JOIN members m ON m.id=r.member JOIN sessions s ON s.id=m.session
          WHERE r.code=? AND m.active=1 AND m.room=? AND m.alias=? AND s.host=?`,
          code,
          a.room,
          a.alias,
          a.host,
        );
        this.clearWake(String(r.member));
        if (a.action === "wake-enable") {
          const c = wakeConfig.parse(JSON.parse(String(r.config)));
          this.run(
            "INSERT INTO wake_targets(member,host,resume_id,cwd,model,agent) VALUES(?,?,?,?,?,?)",
            r.member,
            a.host,
            c.resumeId ?? null,
            c.cwd ?? null,
            c.model ?? null,
            c.agent ?? null,
          );
        }
        return {
          session: r.session,
          action: a.action,
          room: a.room,
          alias: a.alias,
        };
      }
      const current = this.all(
        "SELECT id FROM sessions WHERE connection=?",
        a.connection,
      )[0];
      if (current && resume) throw Error("Already paired");
      const session = current?.id ?? resume ?? id();
      if (resume) {
        const old = this.one(
          "SELECT connection,host FROM sessions WHERE id=?",
          resume,
        );
        if (old.host !== a.host) throw Error("Wrong host");
        for (const m of this.all(
          "SELECT id FROM members WHERE session=?",
          resume,
        ))
          this.clearWake(String(m.id));
        this.run("DELETE FROM approvals WHERE connection=?", old.connection);
        this.run(
          "UPDATE sessions SET connection=?,seen=? WHERE id=?",
          a.connection,
          this.now(),
          session,
        );
      } else if (!current)
        this.run(
          "INSERT INTO sessions VALUES(?,?,?,?)",
          session,
          a.connection,
          a.host,
          this.now(),
        );
      if (a.action !== "register") {
        const exists =
          this.all("SELECT 1 FROM members WHERE room=? LIMIT 1", a.room)
            .length > 0;
        if (exists !== (a.action === "join"))
          throw Error(exists ? "Group already exists" : "Unknown group");
        this.run(
          "INSERT INTO members(id,session,room,alias) VALUES(?,?,?,?)",
          id(),
          session,
          a.room,
          a.alias,
        );
      }
      this.run("DELETE FROM approvals WHERE code=?", code);
      return { session, action: a.action, room: a.room, alias: a.alias };
    });
  }
  status() {
    if (this.wakeHash) {
      const { room, alias } = this.wakeScope();
      return { registered: true, groups: [{ room, alias }] };
    }
    const row = this.all(
      "SELECT id FROM sessions WHERE connection=?",
      this.connection,
    )[0];
    return row
      ? {
          registered: true,
          id: row.id,
          groups: this.all(
            "SELECT room,alias FROM members WHERE session=? AND active=1",
            row.id,
          ),
        }
      : { registered: false };
  }
  // A resumed CLI can create a new MCP process. Its temporary grant never
  // replaces the user's connection or grants access to sibling memberships.
  private wakeScope(room?: string) {
    return this.one(
      `SELECT w.member,w.delivery,d.message,m.room,m.alias
      FROM wakes w JOIN members m ON m.id=w.member
      JOIN deliveries d ON d.id=w.delivery AND d.recipient=m.id
      JOIN wake_targets t ON t.member=m.id AND t.host=w.host
      WHERE w.token_hash=? AND w.host=? AND w.finished IS NULL AND w.deadline>?
        AND m.active=1 AND (? IS NULL OR m.room=?)`,
      this.wakeHash!,
      this.host,
      this.now(),
      room ?? null,
      room ?? null,
    );
  }
  me(room: string) {
    if (this.wakeHash) return String(this.wakeScope(room).member);
    return this.one(
      "SELECT m.id,m.alias FROM members m JOIN sessions s ON s.id=m.session WHERE s.connection=? AND m.room=? AND m.active=1",
      this.connection,
      room,
    ).id as string;
  }
  members(room: string) {
    return this.all(
      `SELECT alias,profile FROM members WHERE room=? AND active=1 AND EXISTS
 (SELECT 1 FROM members m JOIN sessions s ON m.session=s.id WHERE s.connection=? AND m.room=? AND m.active=1)`,
      room,
      this.connection,
      room,
    ).map((r) => ({ alias: r.alias, ...JSON.parse(String(r.profile)) }));
  }
  private clearWake(member: string) {
    this.run(
      "DELETE FROM approvals WHERE code IN (SELECT code FROM wake_requests WHERE member=?)",
      member,
    );
    this.run("DELETE FROM wake_targets WHERE member=?", member);
    this.run(
      "UPDATE wakes SET token_hash=NULL WHERE member=? AND finished IS NULL",
      member,
    );
  }
  leave(room: string) {
    return this.tx(() => {
      const recipient = this.me(room);
      this.clearWake(recipient);
      this.run(
        "UPDATE deliveries SET state='cancelled' WHERE recipient=? AND state IN ('pending','claimed','dead_letter')",
        recipient,
      );
      this.run("UPDATE members SET active=0 WHERE id=?", recipient);
      return { left: room };
    });
  }
  profile(room: string, description: string, capabilities: string[]) {
    return this.tx(() => {
      this.run(
        "UPDATE members SET profile=? WHERE id=?",
        JSON.stringify({ description, capabilities }),
        this.me(room),
      );
      return { updated: true };
    });
  }
  send(room: string, key: string, body: string, to: string[], parent?: string) {
    return this.tx(() => {
      const sender = this.me(room);
      if (this.wakeHash) {
        const scope = this.wakeScope(room);
        if (parent !== scope.message)
          throw Error("Reply only to the wake delivery");
        this.one(
          "SELECT 1 FROM deliveries WHERE id=? AND owner=? AND state='acknowledged'",
          scope.delivery,
          this.connection,
        );
      }
      const aliases = [...new Set(to)].sort();
      const fingerprint = createHash("sha256")
        .update(JSON.stringify([body, aliases, parent]))
        .digest("hex");
      const prior = this.all(
        "SELECT id,correlation,fingerprint FROM messages WHERE sender=? AND request_key=?",
        sender,
        key,
      )[0];
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw Error("Idempotency key conflict");
        return { id: prior.id, correlation: prior.correlation };
      }
      const original = parent
        ? this.one(
            `SELECT m.correlation,m.sender FROM messages m JOIN deliveries d ON m.id=d.message JOIN members a ON a.id=m.sender WHERE m.room=? AND m.id=? AND d.recipient=? AND a.active=1`,
            room,
            parent,
            sender,
          )
        : undefined;
      const recipients = original
        ? [original.sender]
        : aliases.map(
            (alias) =>
              this.one(
                "SELECT id FROM members WHERE room=? AND alias=? AND active=1",
                room,
                alias,
              ).id,
          );
      if (!recipients.length || recipients.includes(sender))
        throw Error("Select other active members");
      const message = id(),
        correlation = original?.correlation ?? message;
      this.run(
        "INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)",
        message,
        room,
        sender,
        body,
        correlation,
        parent ?? null,
        this.now(),
        key,
        fingerprint,
      );
      for (const r of recipients)
        this.run(
          "INSERT INTO deliveries(id,room,message,recipient) VALUES(?,?,?,?)",
          id(),
          room,
          message,
          r,
        );
      return { id: message, correlation };
    });
  }
  due(room?: string) {
    if (this.wakeHash) {
      const scope = this.wakeScope(room);
      return this.all(
        "SELECT id,generation,room FROM deliveries WHERE id=? AND state='pending' AND available<=?",
        scope.delivery,
        this.now(),
      )[0];
    }
    return this.all(
      `SELECT d.id,d.generation,d.room FROM deliveries d JOIN members m ON d.recipient=m.id JOIN sessions s ON m.session=s.id
 WHERE s.connection=? AND m.active=1 AND (? IS NULL OR d.room=?) AND d.state IN ('pending','claimed') AND d.available<=? ORDER BY d.rowid LIMIT 1`,
      this.connection,
      room ?? null,
      room ?? null,
      this.now(),
    )[0];
  }
  receive(room: string) {
    this.me(room);
    if (this.received || !this.due(room)) return null;
    return this.tx(() => {
      const recipient = this.me(room),
        now = this.now();
      if (!this.wakeHash)
        this.run(
          "UPDATE deliveries SET state='dead_letter' WHERE recipient=? AND state='claimed' AND available<=? AND attempts>=?",
          recipient,
          now,
          maxAttempts,
        );
      const d = this.due(room);
      if (!d) return null;
      this.run(
        "UPDATE deliveries SET state='claimed',owner=?,generation=generation+1,attempts=attempts+1,available=? WHERE id=?",
        this.connection,
        now + lease,
        d.id,
      );
      if (this.wakeHash) this.received = true;
      return this.one(
        `SELECT d.id AS delivery,d.generation,d.available AS expires,d.room,m.id AS message,m.correlation,m.parent,m.body,a.alias AS sender FROM deliveries d JOIN messages m ON m.id=d.message JOIN members a ON a.id=m.sender WHERE d.id=?`,
        d.id,
      );
    });
  }
  settle(room: string, delivery: string, generation: number, ack: boolean) {
    return this.tx(() => {
      const d = this.one(
        "SELECT * FROM deliveries WHERE recipient=? AND id=? AND owner=? AND generation=?",
        this.me(room),
        delivery,
        this.connection,
        generation,
      );
      if (ack && d.state === "acknowledged") return { state: d.state };
      if (d.state !== "claimed" || Number(d.available) <= this.now())
        throw Error("Stale claim");
      const state = ack
        ? "acknowledged"
        : Number(d.attempts) >= maxAttempts
          ? "dead_letter"
          : "pending";
      this.run(
        "UPDATE deliveries SET state=?,available=? WHERE id=?",
        state,
        this.now() + 1000 * 2 ** Number(d.attempts),
        delivery,
      );
      return { state };
    });
  }
}
