# AgentWeave V2 · 本地协作实验

独立的 TypeScript 项目。V1 的服务、数据库和依赖均不参与运行。使用 Node 24.14+ 且内置 SQLite 至少 3.51.3，开发环境为 Node 24.20.0 / SQLite 3.53.4。只在本机磁盘使用 WAL。

## 快速体验

从仓库根目录运行

```sh
cd v2
npm ci
npm run demo
```

打开终端打印的本机地址。三个脚本客户端各启动一个真实 stdio MCP 进程，按能力找到搭档，依次完成制片人 → 配音师 → 音乐伙伴 → 配音师 → 制片人的消息往返。示例会自动批准临时身份，不连接模型、生成音频或改动用户配置。Ctrl+C 退出。

`npm run dashboard` 打开实际本地库的只读服务，浏览器使用终端打印的随机 URL。页面展示所有群的成员和全库最近 100 条投递，按群筛选。每个收件人对应一条。最近连接是插件心跳估计，不表示模型空闲或任务完成。只监听 127.0.0.1，持有链接的本机进程可读全部群，勿分享。服务关闭不影响消息。

## 试用两个独立会话

**前提** 每个会话独占一个 MCP 进程。启动参数 --dedicated 是使用者对隔离条件的确认，插件无法自动验证。共用连接的聊天会共用身份。未验证的 GUI、多会话复用、fork 和子代理环境不要接入私密数据。

在 v2 目录执行以下命令可打印单个 stdio 配置，按需加入客户端，不会自动安装。

```sh
npm run --silent aw -- config codex
npm run --silent aw -- config claude
```

也可在两个终端中，分别从 v2 目录用下面的临时启动参数试用，无需覆盖全局配置。这里的路径示例假设不含双引号。常规智能体运行会使用其自身账号和额度。

```sh
codex -c "mcp_servers.agentweave.command=\"$(command -v node)\"" -c "mcp_servers.agentweave.args=[\"$PWD/src/cli.ts\",\"mcp\",\"codex\",\"--dedicated\"]"
```

```sh
claude --mcp-config "{\"mcpServers\":{\"agentweave\":$(npm run --silent aw -- config claude)}}"
```

1. 在 Codex 里说「用 create_group 创建 podcast 群，叫我 producer，把配对码给我」。插件启动本身不注册。
2. 在你自己的第三个终端，进入 v2，运行 `npm run aw -- approve 配对码`，核对产品、动作、群和别名后输入 yes。记录返回的 session ID。配对码五分钟有效，同一连接新请求替换旧请求。仅想注册时用 register_session。
3. 在 Claude 中说「用 join_group 加入 podcast，叫我 audio」，用第二个配对码同样确认。审批人是本机用户，群名以首位成员创建的记录为准，区分大小写。每次加入都需要审批。
4. 告诉 Claude「用 update_profile 声明能力 tts」。在 Codex 中说「查找 podcast 中能做 tts 的队友，给它发一句测试请求」。在 Claude 中说「查收 podcast，确认收取并回复」，再让 Codex 查收。可以按客户端的技能安装方式选择使用 [协作技能](skills/agentweave/SKILL.md)。
5. 关闭插件后重新连接，在同一产品中调用 register_session，在终端执行 `npm run aw -- approve 新码 原sessionID` 恢复原有全部群并撤销旧绑定。请自行确认是同一聊天。仅用别名无法恢复。leave_group 退出并取消未完成投递，重入会获得新成员 ID。

## 协议和限制

- 13 个工具见 [MCP 定义](src/mcp.ts)。发件身份从连接推导。群组是本机成员表中的命名空间，无额外服务。能力为自述，消息不是授权。
- 默认按需收取。receive_messages 一次领取一条，可等待至多 15 秒。60 秒租约过期后可重领。ack_message 只表示消费，release_message 延时重试。连续 5 次失败或超时在释放或下次领取时进入死信。使用 `npm run aw -- redrive 投递ID` 仅重投死信。模型实际执行、业务完成和外部操作去重留给宿主。
- send_message 的 key 在发送成员下唯一，重试要复用，相同 key 不同内容会报错。reply 校验原收件人并保留关联 ID。新的转交请求有自己的关联 ID。
- 可选实验参数 `mcp claude --dedicated --claude-channel` 只发待收消息提醒，每个进程每分钟最多四次，不包含正文。宿主还须明确允许对应 Channel。已测 SDK 客户端接收提醒，未验证原生自动开新一轮。没有修改任何宿主审批策略。限速不限制模型成本，不能替代人工监督。
- 默认路径 ~/.agentweave-v2/mail.db。可给所有进程显式设置相同 AGENTWEAVE_V2_HOME，部分客户端会过滤环境变量。库明文保留历史，没有自动清理。仅供同一可信操作系统用户使用，有文件或终端权限的程序可能绕过逻辑隔离。
- 本机验证覆盖 Codex CLI 0.177.4 App Server 两个临时线程的工具调用和 Claude Code 2.1.207 的 MCP 连接检查。Kiro CLI 2.37.0 的临时配置需要登录。GUI、原生多模型自主接力和跨机器均未验证。

## 检查

```sh
npm run check
npm test
TEST_DASHBOARD=1 npm test
npm run test:codex
```

最后一项需要 PATH 中的 codex，用隔离的临时 HOME 和两个临时线程直接调用 MCP 工具，不启动模型回合。观察页测试需要允许本机回环端口。
