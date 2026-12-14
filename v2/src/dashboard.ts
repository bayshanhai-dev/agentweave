import { recentWakes } from "./waker.ts";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Store } from "./store.ts";
export async function dashboard(s: Store) {
  const key = "/" + randomBytes(24).toString("hex") + "/";
  const nonce = randomBytes(18).toString("hex");
  const html = readFileSync(
    new URL("./dashboard.html", import.meta.url),
    "utf8",
  ).replaceAll("AW_NONCE", nonce);
  const server = createServer((req, res) => {
    const address = server.address();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'nonce-" +
        nonce +
        "'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (
      !address ||
      typeof address === "string" ||
      req.headers.host !== "127.0.0.1:" + address.port ||
      req.method !== "GET" ||
      !req.url?.startsWith(key)
    ) {
      res.writeHead(404).end();
      return;
    }
    if (req.url === key) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
      return;
    }
    if (req.url !== key + "data") {
      res.writeHead(404).end();
      return;
    }
    try {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          wakes: recentWakes(s),
          members: s.all(
            "SELECT m.room,m.alias,m.profile,s.host,s.seen FROM members m JOIN sessions s ON m.session=s.id WHERE m.active=1 ORDER BY room,alias",
          ),
          feed: s.all(
            `SELECT d.id,d.room,d.state,m.created,m.body,m.parent,m.correlation,a.alias AS sender,b.alias AS recipient FROM deliveries d JOIN messages m ON d.message=m.id JOIN members a ON m.sender=a.id JOIN members b ON b.id=d.recipient ORDER BY d.rowid DESC LIMIT 100`,
          ),
        }),
      );
    } catch {
      res.writeHead(503).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No local listener");
  const url = "http://127.0.0.1:" + address.port + key;
  return { server, url };
}
