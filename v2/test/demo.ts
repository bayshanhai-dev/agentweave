import { scenario } from "./scenario.ts";
import { dashboard } from "../src/dashboard.ts";
import { once } from "node:events";
console.log("脚本演示 · 三个独立 MCP 进程 · 临时数据库 · 不调用模型");
await scenario(async (store) => {
  const { server, url } = await dashboard(store);
  console.log(url);
  console.log("Press Ctrl+C to close the dashboard");
  await once(process, "SIGINT");
  server.close();
});
