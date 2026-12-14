import { wakeCommand } from "./wake-cli.ts";
import { Store } from "./store.ts";
import { serve } from "./mcp.ts";
import { dashboard } from "./dashboard.ts";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
process.umask(0o077);
const [command, arg, resume, ...flags] = process.argv.slice(2);
async function main() {
  if (command === "waker")
    return wakeCommand(new Store(), arg, process.argv.slice(4));
  if (command === "mcp") {
    if (!arg || !/^[a-z0-9_-]{1,40}$/.test(arg) || resume !== "--dedicated")
      throw Error(
        "Requires one isolated MCP process per conversation. Use mcp HOST --dedicated",
      );
    const channel = flags.includes("--claude-channel");
    if (channel && arg !== "claude") throw Error("Claude only");
    const token = process.env.AGENTWEAVE_WAKE_TOKEN;
    delete process.env.AGENTWEAVE_WAKE_TOKEN;
    return serve(new Store(undefined, arg, Date.now, token), channel && !token);
  }
  if (command === "config") {
    const args = [process.argv[1], "mcp", arg ?? "codex", "--dedicated"];
    console.log(
      JSON.stringify(
        {
          command: process.execPath,
          args,
          ...((arg ?? "codex") === "codex"
            ? { env_vars: ["AGENTWEAVE_V2_HOME", "AGENTWEAVE_WAKE_TOKEN"] }
            : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "dashboard")
    return console.log((await dashboard(new Store())).url);
  if (command === "approve" || command === "wake") {
    if (!process.stdin.isTTY || process.env.AGENTWEAVE_WAKE_TOKEN)
      throw Error("Approve from an interactive user terminal");
    const store = new Store();
    let code = arg;
    const restore = command === "approve" ? resume : undefined;
    if (command === "wake") {
      if (!["enable", "disable"].includes(arg) || !resume || !flags[0])
        throw Error(
          "wake enable|disable ALIAS ROOM [--resume-id ID] [--cwd DIR] [--model NAME] [--agent NAME]",
        );
      const { values } = parseArgs({
        args: flags.slice(1),
        options: {
          "resume-id": { type: "string" },
          cwd: { type: "string" },
          model: { type: "string" },
          agent: { type: "string" },
        },
      });
      if (arg === "disable" && flags.length > 1)
        throw Error("disable takes only ALIAS ROOM");
      code = store.request(
        arg === "enable" ? "wake-enable" : "wake-disable",
        flags[0],
        resume,
        {
          resumeId: values["resume-id"],
          cwd: values.cwd,
          model: values.model,
          agent: values.agent,
        },
      ).code;
    }
    const request = store.one(
      "SELECT host,action,room,alias FROM approvals WHERE code=? AND expires>?",
      code,
      Date.now(),
    );
    console.table([request]);
    const wake = store.all(
      "SELECT config FROM wake_requests WHERE code=?",
      code,
    )[0];
    if (wake?.config) {
      console.log(
        "Allow automatic turns in this chat, potentially using paid models:",
        JSON.parse(String(wake.config)),
      );
    }
    if (restore)
      console.log(
        "Replace existing connection and restore ALL memberships of",
        restore,
      );
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      if (
        (await rl.question(
          "Confirm the request above. Type yes to approve: ",
        )) === "yes"
      )
        console.log(store.approve(code, restore));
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
    "agentweave-v2: config HOST | mcp HOST --dedicated [--claude-channel] | approve CODE [SESSION_ID] | waker run [--dry-run] | waker status | wake enable|disable ALIAS ROOM | dashboard | redrive DELIVERY_ID",
  );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
