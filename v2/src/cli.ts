import { Store } from "./store.ts";
import { serve } from "./mcp.ts";
import { dashboard } from "./dashboard.ts";
import { createInterface } from "node:readline/promises";
process.umask(0o077);
const [command, arg, resume, ...flags] = process.argv.slice(2);
async function main() {
  if (command === "mcp") {
    if (!arg || !/^[a-z0-9_-]{1,40}$/.test(arg) || resume !== "--dedicated")
      throw Error(
        "Requires one isolated MCP process per conversation. Use mcp HOST --dedicated",
      );
    const channel = flags.includes("--claude-channel");
    if (channel && arg !== "claude") throw Error("Claude only");
    return serve(new Store(undefined, arg), channel);
  }
  if (command === "config") {
    const args = [process.argv[1], "mcp", arg ?? "codex", "--dedicated"];
    console.log(JSON.stringify({ command: process.execPath, args }, null, 2));
    return;
  }
  if (command === "dashboard")
    return console.log((await dashboard(new Store())).url);
  if (command === "approve") {
    if (!process.stdin.isTTY)
      throw Error("Approve from an interactive user terminal");
    const store = new Store();
    const request = store.one(
      "SELECT host,action,room,alias FROM approvals WHERE code=? AND expires>?",
      arg,
      Date.now(),
    );
    console.table([request]);
    if (resume)
      console.log(
        "Replace existing connection and restore ALL memberships of",
        resume,
      );
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      if (
        (await rl.question(
          "Confirm this is a dedicated chat. Type yes to approve: ",
        )) === "yes"
      )
        console.log(store.approve(arg, resume));
    } finally {
      rl.close();
    }
    return;
  }
  if (command === "redrive") {
    const s = new Store();
    console.log(
      s.run(
        "UPDATE deliveries SET state='pending',attempts=0,owner=NULL,available=0 WHERE id=? AND state='dead_letter'",
        arg,
      ),
    );
    return;
  }
  console.log(
    "agentweave-v2: config HOST | mcp HOST --dedicated [--claude-channel] | approve CODE [SESSION_ID] | dashboard | redrive DELIVERY_ID",
  );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
