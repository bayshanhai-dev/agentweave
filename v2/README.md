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

## 可选的本机唤醒（Codex CLI）

默认关闭。适用于已保存、当前无人操作的独立聊天。前台进程轮询本机邮箱，按成员启动一次 `codex exec resume 线程UUID 固定提示`，可能产生模型费用。不会启动服务、修改宿主配置或跳过审批。无法判断原生聊天是否忙碌，也无法保证打开的 GUI 同步显示新回合。一个线程只绑定一个成员，勿与手动操作并用。

1. 在两个已登录的 Codex CLI 聊天中按上文创建和加入 podcast。分别记录 Codex 线程 UUID（可在聊天中用 `/status` 查看），不要填配对码或 AgentWeave session ID。两个工作目录均应为可信的本地项目。实验时用临时 HOME 和独立的 AGENTWEAVE_V2_HOME，所有进程指向同一个邮箱。
2. 用 `npm run --silent aw -- config codex` 打印参数。请手动为恢复时使用的 Codex 配置同一个独占 MCP，首次聊天的临时参数不会自动重放。下面是 TOML 示例，替换为打印的绝对路径。仅转发变量名，不要把令牌值写进配置、提示或日志。

```toml
[mcp_servers.agentweave]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/v2/src/cli.ts", "mcp", "codex", "--dedicated"]
env_vars = ["AGENTWEAVE_V2_HOME", "AGENTWEAVE_WAKE_TOKEN"]
```

3. 交互式审批在 Codex exec 中会被拒绝。仅当用户同意在该测试配置下自动收信、确认和回复时，才在上述表内加入以下三行。这会影响使用该配置的所有聊天。其他工具保持原策略。若不允许无人值守操作，请手动查收。

```toml
tools.receive_messages.approval_mode = "approve"
tools.ack_message.approval_mode = "approve"
tools.reply.approval_mode = "approve"
```

4. 在自己的交互终端执行。宿主来自已批准的成员身份，逐次核对群、别名、线程和路径后输入 yes。可加 `--model 名称`，默认沿用宿主选择。先让 producer 给 audio 发一条只要求回复 AUDIO_READY 的请求，再预览并启动。

```sh
npm run aw -- wake enable audio podcast --resume-id "$AUDIO_UUID" --cwd "$AUDIO_PROJECT"
npm run aw -- wake enable producer podcast --resume-id "$PRODUCER_UUID" --cwd "$PRODUCER_PROJECT"
npm run aw -- waker run --dry-run
npm run aw -- waker run
```

预览只检查一次，不占额度或启动聊天。Ctrl+C 或 SIGTERM 停止并终止当前唤醒。另一个终端可查看授权和最近 25 次记录，只读观察页也显示结果。停用会撤销临时访问，无法撤回已经执行的操作。离群或重新绑定身份后需重新启用。

```sh
npm run aw -- waker status
npm run aw -- wake disable audio podcast
npm run aw -- wake disable producer podcast
```

- `waker run` 的默认参数为 `--interval-ms 3000 --per-minute 2 --per-thread 4 --daily 40 --timeout-ms 90000 --backoff-ms 120000`。按成员滚动一分钟、按消息关联 ID 跨成员累计、全库按 UTC 日计数，失败也占额度。同一成员不并发，同一投递 60 秒内不重复，重启后沿用记录。异常退出后等截止时间且子进程消失才恢复。父进程被强杀时不能保证终止遗留子进程。
- 只扫描到期的 pending。唤醒器不读正文、不领取、不确认。提示仅插入校验过的群名。恢复后的独占 MCP 用短期令牌访问本次投递，最多收一条，确认后按需回复。租约、死信与外部操作去重规则不变。超时遗留的 claimed 需正常查收流程回收。exited 仅表示进程返回 0，仍须检查投递状态。未读且额度耗尽时需人工介入。
- 已实测 Codex CLI 0.177.4 两个临时线程按原 UUID 恢复，临时参数仅允许上述三个工具自动执行，收信、确认、回复、再确认后停止。默认交互审批下查收被拒，进程仍返回 0。测试使用已有登录和临时邮箱，成员及唤醒授权由测试夹具建立。未验证 GUI、并发手动回合或跨机器唤醒。Claude 暂不支持。Kiro 适配器可指定会话 ID 和可选 `--agent`，未验证登录后的收发。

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
