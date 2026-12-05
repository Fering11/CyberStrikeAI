# Pi 底座 ↔ 上层：连接方式与耦合度分析

> 分析对象：`E:\cb\CyberStrikeAI`（Go + Pi 1.7.0），目的为评估「更换 Agent 底座」的可行性与工作量。
> 本文为静态分析结论，行号以当前工作区代码为准。

## 0. 结论速览

| 结论 | 说明 |
| --- | --- |
| 底座是**可替换**的，但不是在协议层换，而是在**语义层**换 | 存在进程级 + 协议级 + 类型级三层隔离，Go 侧不 import 任何 Pi 代码 |
| Pi 依赖高度集中 | 全仓库只有 **1 个文件** `runtime/pi/src/worker.ts` import `@earendil-works/*`（2 条 import 语句） |
| Pi 特化代码占比很小 | Go 非测试代码 131,765 行，Pi 特化约 **2.8k 行（≈2.1%）**；TS 适配层约 1.3k 行 |
| 但有 **3 处硬耦合** 会阻断「换个 SDK 直接跑」 | ① 对 `AgentSession` 内部字段的运行时改写 ② `SessionManager` JSONL 会话格式与断点续跑语义 ③ 模型传输层在 Worker 内（pi-ai）而非 Go |
| 真正的工作量在「事件流 + 生命周期钩子」的语义等价 | 这两块是**字符串/JSON 形状**约定，无编译期约束，出错时静默降级 |

---

## 1. 连接拓扑：三个物理/逻辑边界

```mermaid
flowchart TB
    subgraph GO["Go 单体进程（业务与治理全部在此）"]
        H["Handler / SSE"] --> MA["multiagent<br/>pi_*.go 业务适配"]
        MA --> AR["agentruntime<br/>进程池 + 协议编解码"]
        AR -->|"stdin: run/steer/cancel/tool_result"| P
        P -->|"stdout: ready/event/tool_call/result"| AR
        MA --> MCP["MCP / 内置工具 / YAML 工具"]
        MA --> DB[("SQLite")]
        MA --> FS[("Pi 会话文件<br/>data/pi-sessions")]
    end
    subgraph NODE["Node 子进程（池化，可复用）"]
        P["dist/worker.js"] --> SDK["@earendil-works/pi-coding-agent<br/>createAgentSession / SessionManager"]
        P --> AI["@earendil-works/pi-ai<br/>ModelRuntime / streamSimple"]
        AI --> NET["network.ts（undici）"]
    end
    NET --> LLM["模型 API（OpenAI 兼容 / Anthropic / Gemini / ...）"]
```

### 目录 → 角色映射

| 路径 | 角色 | 规模（LOC） | 对 Pi 的依赖 |
| --- | --- | --- | --- |
| `internal/agentruntime/types.go` | **引擎中立契约**：Request / Event / Tool / ToolCall / ToolResult / Control / Result | 123 | 无代码依赖，但字段形状是 Pi 语义 |
| `internal/agentruntime/pool.go` | 子进程池、握手、JSONL 收发、tool_call 并发与缓存、cancel 定时 | 349 | 无（只认 `record`） |
| `internal/agentruntime/pi.go` | `ResolveWorker` + `Run` 入口 | 115 | 无 |
| `internal/agentruntime/build.go` / `startup.go` / `session_lock.go` | 源码指纹构建、启动自检、会话串行锁 | 143 / 60 / 55 | 仅路径与 `sdkVersion` 常量 |
| `runtime/pi/src/worker.ts` | **唯一 SDK 适配层** | ~640 | 100% |
| `runtime/pi/src/network.ts` | 模型 HTTP 传输策略（代理/重定向/回退） | ~610 | 0（纯 undici） |
| `runtime/pi/src/protocol.ts` / `tool-output.ts` | JSONL 分帧 / 工具 JSON 压缩 | 36 / 15 | 无（`tool-output` 含 Claude 风格压缩，可留） |
| `internal/multiagent/pi_runner.go` | 运行编排：工具目录、事件翻译、控制绑定 | 725 | 依赖事件名与语义 |
| `internal/multiagent/pi_local_tools.go` | 宿主侧文件/Shell/skill 工具实现 | 717 | 工具**命名**沿用 Pi 风格 |
| `internal/multiagent/pi_plan_tools.go` / `pi_model.go` / `pi_memory.go` / `pi_background.go` / `pi_control.go` / `pi_image.go` | 任务板、渠道→Model 映射、历史净化、离屏生成、原生控制、图片探测 | 242 / 100 / 55 / 131 / 27 / 20 | 低 |

---

## 2. 协议层：这就是真正的「接口」

底层是**行分隔 JSON（JSONL）双向管道**，`PROTOCOL_VERSION = 1`（`protocol.ts:1`，Go `types.go:9`），单条记录上限 32 MiB。

| record.type | 方向 | 载荷要点 |
| --- | --- | --- |
| `ready` | Worker → Go | `{version, runtime:"pi", sdkVersion:"1.7.0"}` |
| `run` | Go → Worker | `{version, keepAlive:true, request:{runId, conversationId, systemPrompt, systemPromptDynamic, message, images, history, model, fallbackModels, tools[], sessionDir, maxTurns, ...}}` |
| `tool_call` | Worker → Go | `{call:{id, providerId, sessionEntryId, name, arguments}}` |
| `tool_result` | Go → Worker | `{id, result:{content, images, isError, executionId, terminate, structuredContent}}` |
| `steer` | Go → Worker | `{message}` —— 运行中插入指令 |
| `cancel` | Go → Worker | 无载荷；Go 侧 2 秒兜底强制返回（`pool.go:355-361`） |
| `event` | Worker → Go | `{event:{type, data}}` —— 见 §4 |
| `result` | Worker → Go | `{result:{response, history, status, error, sessionFile, totalTokens}}` |
| `fatal` | Worker → Go | `{error}` |

### 一次运行的时序

```mermaid
sequenceDiagram
    participant G as Go (agentruntime/pool.go)
    participant W as Node worker.ts
    participant S as Pi SDK
    participant T as Go 工具网关
    G->>W: run{request}（进程可能来自池）
    W->>S: createAgentSession / openSession
    W->>G: event{turn_start}
    W->>S: session.prompt(message)
    S-->>W: 模型流式增量
    W->>G: event{message_update, text_delta}
    S-->>W: toolCall 决策
    W->>G: tool_call{id, name, arguments}
    G->>T: RBAC → HITL → MCP/内置工具 → 监控
    T-->>G: ToolResult（含 executionId）
    G->>W: tool_result{id, result}
    W->>S: 作为 toolResult 消息回填
    S-->>W: 继续推理 / 结束
    W->>G: event{turn_end, usage}
    W->>G: result{response, history(OpenAI 形状), status}
    Note over G,W: 干净结束 → 进程回池（≤4 空闲 / 2min TTL / 单进程 ≤64 run）
```

**要点**

1. `Request` 就是 Go 结构体直接 `json.Marshal`（`pool.go:130-145`），**没有独立 IDL / 版本化 schema**；加字段必须同时改 Go 与 TS。
2. 握手是**精确匹配**：`r.Version != ProtocolVersion || r.SDKVersion != "1.7.0"` → 拒绝启动（`pool.go:86`、`startup.go:58`）。Pi 升版必须改这两处 Go 常量，否则服务启动失败。
3. `runRequest` 里还挂着 `LegacyProfile json.RawMessage`（`pi.go:19-22`），是 Eino 时代残留，无人使用。
4. 同一会话目录的调用在 Go 内用 map+channel 串行化（`session_lock.go`），**仅进程内有效**，多实例部署不具备保护。

---

## 3. 工具闭环：整个架构最关键的决策

模型在 Worker 内「决定」调用工具，但**工具永远在 Go 执行**：

- 工具目录由 Go 生成（`pi_runner.go:271-310`，来自角色/MCP 目录 + `pi_local_tools.go` 本地工具 + 编排用 `task`/`exit`/`write_todos`/`transfer_to_agent`）；
- Worker 用 `hostTool()`（`worker.ts:73-101`）把 `agentruntime.Tool` 包装成 Pi `ToolDefinition`，`execute` 只是把 `tool_call` 发回 Go 并 `await` 回复；
- 因此 **RBAC、HITL 审批、MCP 分发、审计、输出截断/落盘、提示词注入防护全部留在 Go**（`pi_runner.go:429-520`）。

这是很好的边界：底座只负责「模型 + 工具循环 + 上下文」，不碰权限与证据。

**残留耦合**：本地工具名 `read_file / write_file / edit_file / ls / glob / grep / execute / skill` 以及 `TaskCreate|TaskUpdate|TaskGet|TaskList` 是 Pi/Claude-Code 风格命名（`pi_local_tools.go:66-78`、`pi_plan_tools.go:19-`）。语义由 Go 实现，名字可保留；但模型侧提示与工具搜索白名单（`always` 集合，`worker.ts:428`）隐含了这套命名。

并发与重放：Go 侧限制工具并发 32（`pool.go:253,276-279`），并对同一 `call.ID` 做缓存 + 参数一致性校验（`pool.go:286-318`）——这是**底座必须遵守的契约**（同一 ID 换参数应被拒绝）。

---

## 4. 事件流：单向、松散，但形状固定

`session.subscribe` → `send({type:"event", event:{type, data}})`（`worker.ts:519-540`），Go 侧 `emit` 消费（`pi_runner.go:524-628`）。

| 事件 | Go 侧用途 | 消费位置 |
| --- | --- | --- |
| `turn_start` | 迭代计数、切分推理流 | `pi_runner.go:551` |
| `turn_end` | token/缓存/推理 token 统计 | `pi_runner.go:559-579` |
| `message_update` (`text_delta` / `thinking_delta`) | SSE 正文/思维链增量 | `pi_runner.go:581-607` |
| `compaction_start` / `compaction_end` | 前端提示 + **写「项目续接记录」事实** | `pi_runner.go:534-550,625` |
| `session_metrics` | 上下文占用、压缩次数、工具定义字节数 | `worker.ts:507-518` → `deep_assessment_runtime.go:255` |
| `auto_retry_start` / `auto_retry_end` | 重试提示与失败码 | `pi_runner.go:608-624` |
| `model_failover` | 渠道切换提示（虚拟路由模型） | `worker.ts:338,401` |
| `tool_execution_start/update/end`、`agent_start/end/settled`、`message_start` | 深度测评「活动状态」机 | `deep_assessment_runtime.go:1369-1387` |

**风险**：这些是字符串常量 + JSON 字段名，编译期完全不校验。换底座时最典型的故障不是崩溃，而是「流式不流了 / token 统计变 0 / 压缩检查点不再产生 / 活动状态永远 idle」。

---

## 5. 会话与持久化：双轨制

- **Worker 侧**：`SessionManager.open(<dir>/session.jsonl)`，保留旧 `current-session` 指针兼容（`worker.ts:250-264`）；压缩摘要、叶子/条目 ID 都在 Pi 的 JSONL 里。
- **Go 侧**：SQLite 只存业务态 + 会话根目录（`pi_session_roots`）+ 会话版本号（`pi_session_revision`）+ 深度测评回执（含 `session_entry_id`）+ `pi_compaction` 来源节点。
- **防腐层**：返回给 Go 的 `history` 被翻译成 **OpenAI chat 形状**（`exportHistory`，`worker.ts:192-204`），Go 的 `agent.ChatMessage` 也是这个形状 → 上层不感知 Pi 的消息模型。这是设计得最好的一处解耦。
- **硬耦合**：
  - `resumeRequired` 时若 Pi 会话文件缺失直接报错（`worker.ts:417`）→ 深度测评的跨轮续跑**绑定 Pi 文件**；
  - `SessionEntryID` 用于把宿主回执精确绑定到某条 assistant 条目、并修复中断的 tool 调用（`repairInterruptedCalls`，`worker.ts:206-222`；`deepassessment/receipts.go:157-190,362-380`）。

**换底座影响**：旧会话一律不可续（文档已承认回滚到旧 Worker 时上下文需从宿主历史重建，`pi-runtime.md:49`）。好在 `history` 可从 SQLite 重建，所以是「降级」而非「丢数据」。

---

## 6. NativeWorkflow：Pi 生命周期泄漏进契约（最脆的一处）

`agentruntime/types.go:44-54` 的 `NativeWorkflow` 字段（`segmentSeconds` / `wrapupPrompt` / `wrapupTurns` / `completionTool` / `checkpointTool` / `receipts` / `resumeRequired`）本质就是 Pi 生命周期语义。Worker 的实现方式：

| 能力 | 实现手段 | 位置 |
| --- | --- | --- |
| 到点收口（必须调 completion tool） | 内联 extension 监听 `agent_before_settle`，注入 custom_message 并 `continue:true` | `worker.ts:438-447` |
| 时间片 / 最大轮次 / 续写 | **覆写** `session.agent.finishTurn` | `worker.ts:470-506` |
| 工具严格串行 | 直接赋 `session.agent.toolExecution = "sequential"` | `worker.ts:469` |
| 检查点留痕 | `manager.appendCustomEntry("assessment-checkpoint", ...)` | `worker.ts:461` |
| 运行中追加指令 | `session.steer()`（含 session 建立前的排队） | `worker.ts:541-544,620-624` |

`finishTurn` 虽是 `@earendil-works/pi-agent-core` 导出的类型（`Agent` 选项字段），但 Worker 是**从 `session.agent` 拿到实例后运行时改写字段**，属于对内部对象的打补丁。Pi 小版本升级可能破坏；换底座时**完全无法照搬**，必须在新底座里找等价钩子，或者把「分段/收口」上移为 Go 侧外层循环（多轮 Run + 强制收口提示）。

`deep_assessment_runtime.go:853` 构造该结构（`SegmentSeconds: 900`、`WrapupTurns: 4`），并通过 `assessmentStepControl.native.Steer` 下发人工引导（`:1353`）——即**深度测评的功能完整度直接取决于底座的 steer + 分段能力**。

---

## 7. 模型层在 Worker 内（不在 Go）

`pi-ai` 承担：`ModelRuntime.create` → `registerProvider` → `streamSimple`（含 `pairToolResults` 修补、`compactToolJSON`、`extraFields` 注入）→ `retryAssistantCall`（重试策略）→ 虚拟路由模型 `cyberstrike-router/auto`（失败自动切渠道，`worker.ts:331-345`）。

- **可复用资产**：`pi_model.go:10-82` 已把渠道配置压成中立的 `agentruntime.Model`（provider/api/baseUrl/headers/contextWindow/inputBudget/thinking/extraFields/compat），并处理了 DeepSeek `thinkingFormat`、`supportsDeveloperRole`、`maxTokensField`、`supportsStore` 等兼容位。换底座时这份映射逻辑可整体搬走。
- **隐藏成本**：`network.ts`（~610 行）是 undici 层的传输策略（环境代理、仅同源重定向、IPv4/TLS1.2 回退、干净公共 DNS、经典 ECDH 曲线绕中间盒），与 Pi 无关但**依附于 Node**。若新底座是 Python/Go 实现，这 610 行的等价物 + 重试/故障切换语义要重写；若仍是 Node，可直接复用。

---

## 8. 换底座会「丢」的扩展能力

| 能力 | 现状实现 | 换底座后果 |
| --- | --- | --- |
| `tool_search`（按需曝光工具） | Pi 内置 extension `createToolSearchExtension()` | 需自研或退化为全量工具 |
| `codemode`（QuickJS-WASI 沙箱批量调用） | Pi 内置 `createCodemodeExtension()` | 基本等于丢失 |
| Skills（`SKILL.md`） | `loadSkills` + `formatSkillsForPrompt` | 格式与提示拼装需重写（Go 侧 `skillpackage` 只负责目录与摘要） |
| 自动压缩 `compaction` | Pi SettingsManager 阈值（`reserveTokens`/`keepRecentTokens`） | 需自研，且「续接记录」事实链路要改 |
| Steering（运行中插话） | `session.steer()` | 深度测评 guidance、聊天「中断并继续」全部依赖 |
| 图片输入 | `ImageContent` 直通 | 需确认新底座多模态消息形状 |

这些在 Go 侧都有配置开关（`config.MultiAgent.Runtime.*`：`ToolSearch*` / `Codemode*` / `Skills.*`），换底座时应做**能力协商**而不是硬编码。

---

## 9. 耦合度量化

| 层 | 代码量 | Pi 依赖密度 | 替换动作 |
| --- | --- | --- | --- |
| 协议传输（`agentruntime/pool.go` + `protocol.ts`） | ~390 行 | 0% | **原样复用** |
| 中立契约（`types.go`） | 123 行 | 形状耦合 | 裁剪 `NativeWorkflow` / `ToolSearch` / `Codemode` 到「可选能力」 |
| 业务适配（`multiagent/pi_*.go`） | 2,017 行 | ~30%（事件名、工具命名、生命周期） | 改事件映射与 native 段 |
| SDK 适配（`worker.ts`） | ~640 行 | 100% | **整文件重写**为 `runtime/<base>/src/worker.ts` |
| 模型传输（`network.ts`） | ~610 行 | 0%（但绑 Node） | Node 底座可复用 |
| 前端 | 0 行 | 0% | 不感知（无 `agent_runtime` / 事件名引用） |
| SQLite Schema | — | `session_entry_id` / `pi_session_roots` / `pi_compaction` | 保留兼容，语义改写 |
| **合计** | Go 131,765 非测试行 | **Pi 特化 ≈2.8k 行（2.1%）** | 替换面可控 |

**入口收敛度**：所有 Agent 执行最终只走 4 种驱动形态（`runtime_dispatch.go:36,65` + `pi_control.go:28` + `pi_background.go:52,117`）：

1. 单代理循环（`RunSingleAgent` → `runPiSingle`）
2. 多代理编排（`RunMultiAgent` → `runPiMulti`，`task`/`exit`/`write_todos` 由 Go 的工具实现）
3. 原生工作流控制（`RunNativeControl`，CompletionTool + 分段 + resume）
4. 离屏生成 / 图片探测（`GenerateOnly`，单轮无会话）

→ 新底座只要满足这 4 种形态，上层 Handler、工作流、批量队列、深度测评的**调度代码不需要动**。

---

## 10. 新底座的「必交清单」

按契约重要性排序，可直接当验收项：

**A. 进程与协议**
- `ready` 握手（含版本与能力宣告）；`run`/`result` 生命周期；`tool_call`↔`tool_result` 严格配对
- `steer` 可在会话建立前排队、运行中生效；`cancel` 必须在 ~2s 内落地
- 32 MiB 单记录上限；严格 JSONL（空行/截断要报错）
- 同一 `tool_call.id` 换参数必须拒绝

**B. 事件（形状对齐即可，不必同名）**
- 流式正文/思维链增量、每轮 usage、压缩开始/结束（带摘要与条目 ID）、会话指标、自动重试、渠道切换、工具执行起止、最终 settle

**C. 会话持久化**
- 文件化会话 + 可恢复 + 稳定条目 ID（供回执绑定）+ 压缩摘要可外部读取
- 缺失会话时 `resumeRequired` 必须**明确失败**，不得静默重跑

**D. 工具**
- JSON Schema 参数直通；`isError` / `terminate` / `structuredContent` / `images` 支持；并发上限
- 工具目录完全由宿主提供，**不得自动发现**用户目录/全局插件（现设计的硬约束：`resources()` 桩 + `noExtensions/noSkills/noContextFiles`）

**E. 模型**
- 多通道 + 失败切换 + 重试退避；thinking 档位；图片输入；系统提示走 `system` 角色兼容层
- `history` 以 OpenAI chat 形状回传

**F. 可选能力**：`tool_search` / `codemode` / `skills` / `compaction` —— 建议以 capabilities 协商，缺失时降级并清理相关开关。

---

## 11. 建议的迁移路径

1. **先抽接口，不动行为**：`config.AgentRuntimeConfig.Validate()` 目前只允许 `"pi"`（`agent_runtime.go:31-35`），`runtime_dispatch.go:36,65` 直接 `agentruntime.Pi{...}`。把 `Pi` 抽成 `Runtime interface { Run(ctx, Request, ToolExecutor, emit, bind) (*Result, error) }` + `New(engine)` 工厂；`Pi` 已是该签名，改造量极小。
2. **把 `sdkVersion` 精确校验改为能力协商**（`ready.capabilities`），否则每次 Pi 升级都要改两处 Go 常量。
3. **把 `NativeWorkflow` 从核心契约降级为可选扩展**，并准备「Go 侧外层分段循环」的降级实现——这是更换底座时唯一无法平移的语义。
4. **复用现有测试作为一致性套件**：`runtime/pi/test/worker.test.mjs`（985 行）事实上就是协议规格，`internal/multiagent/pi_integration_test.go`（41 KB）覆盖工具边界/取消/中断/故障切换。新底座先跑通这两套再谈切换。
5. **灰度与并行**：`engine` 字段可按会话/项目落库，新旧底座并行双跑；旧 Pi 会话只读不写，删除轮次时统一由 `ConversationStorageKey` 清理（已按目录哈希隔离，互不干扰）。

---

## 12. 快速定位索引

| 关注点 | 位置 |
| --- | --- |
| 引擎中立契约 | `internal/agentruntime/types.go:61-126` |
| 子进程池 / 握手 / 工具回调 | `internal/agentruntime/pool.go:52-104,225-364` |
| 唯一 SDK 适配层 | `runtime/pi/src/worker.ts`（import 在 4-9 行） |
| 会话打开 / 续跑校验 | `runtime/pi/src/worker.ts:250-264,416-419` |
| 事件出口 | `runtime/pi/src/worker.ts:519-540` |
| 工具回调入口 | `runtime/pi/src/worker.ts:73-101` |
| 生命周期补丁（最脆） | `runtime/pi/src/worker.ts:438-506` |
| 模型注册 / 路由 / 兼容位 | `runtime/pi/src/worker.ts:279-345`；`internal/multiagent/pi_model.go:10-82` |
| 事件消费 / 业务适配 | `internal/multiagent/pi_runner.go:524-628,650-713` |
| 本地工具（命名耦合） | `internal/multiagent/pi_local_tools.go:37-80` |
| 深度测评原生段 | `internal/handler/deep_assessment_runtime.go:844-870,1361-1391` |
| 回执与条目 ID | `internal/deepassessment/receipts.go:157-190,362-380` |
| 引擎校验（当前只允许 pi） | `internal/config/agent_runtime.go:30-36` |
| 版本硬校验 | `internal/agentruntime/pool.go:86`；`startup.go:58` |
