# ChatRoots · 聊源

本机优先的多 Agent 会话与记忆管理　·　0.2.0　·　Apache-2.0

## 01　当前交付

本版从四个本地来源读取会话和可识别的记忆材料。统一查看、人工核对、项目隔离、上下文预览都在本机完成。名称使用 ChatRoots 和聊源，英文仓库标识统一小写 chatroots。

| 功能 | 0.2 已实现 | 后续版本 |
|---|---|---|
| 采集 | 受信插件显式注册，启动与按需同步 | 文件监听、Hook、持久调度、外部插件沙箱 |
| 会话 | 用户及助手正文，按来源、项目、关键词查询 | 细粒度分页、工具调用的可选摘要、归档规则 |
| 记忆 | 多选分类、分级整理、原生与手动修订、版本历史、批量审核 | 合并、逐行比较、彻底遗忘 |
| 关联 | 会话级来源与精确消息引用、反向查看、手工补链、失效暂停与独立修订 | 证据迁移、注入历史 |
| 个人洞察 | 决策演进、记忆有效性、显式反馈 | 错误复盘、习惯分析与改进建议 |
| 同步 | CLI、MCP、显式会话 Hook、本机备份恢复 | 使用反馈、跨工作树别名 |
| 范围 | 本机单用户，个人全局与精确项目 | 项目别名、工作树合并、可选团队发布 |

本版本采用独立实现的采集与索引模块，已移出早期原型中的第三方会话引擎。项目源码见 LICENSE。运行需要单独安装 Node.js，使用其内置模块，无 npm 运行时依赖。示例和真实数据默认分库，演示库不自动迁移。

## 02　运行架构

采用模块化单体。主线程负责本地页面和短查询，后台 Worker 顺序扫描来源。每个来源单独提交，某个来源失败不妨碍其余来源继续。

```text
浏览器  ───── 127.0.0.1 + 本次启动令牌 ───── apps/server.mjs
                                                 │ 读取 / 审阅
                                                 ↓
 Codex ───────┐                           packages/store
 Claude Code ─┤                          ↙              ↘
 OpenCode ────┼── Worker → 同步批次 → sessions.sqlite    memory.sqlite
 Kiro ────────┘                         会话索引         版本及证据
```

| 目录 | 责任 |
|---|---|
| apps/start.mjs | 实例配置、数据目录、组合根和来源级失败处理 |
| apps/sync.mjs | 一次性同步命令和后台任务入口 |
| apps/server.mjs、apps/web | 启动密钥、固定 API、本地浏览器资源 |
| packages/ingest | 授权路径配置、只读输入、内容规范化、批次装配 |
| packages/plugin-sdk | 独立的采集器契约、会话及消息身份 |
| packages/store | SQLite 表定义、快照提交、证据解析与审核 |
| plugins | 四个本地来源与独立的合成示例 |

## 03　插件接入

一个 Collector 包含稳定 ID、显示名称和 collect(sink)。宿主负责存储和作用域检查。插件通过 sink.session 提交会话，通过 sink.memory 提交原生记忆或参考规则，通过 sink.issue 报告无法完成的扫描。

```ts
interface Collector {
  id: string
  label: string
  collect(sink: Sink): Promise<void> | void
}
```

详细契约在 packages/plugin-sdk/contract.ts，最小实现见 plugins/sample/index.mjs。

1. 为每个来源分配稳定 ID。ID 重复会拒绝注册。同一来源当前使用一个数据根。多账号并存需要独立实例名和路径绑定。
2. 优先保留原生 session 和 message ID。实际存储按来源、会话、消息分段编码，避免不同产品的同名对象碰撞。没有原生 ID 时，采用角色、时间、文本摘要和重复次序作为降级标识，任何重写都需要重新验证。
3. 通过 sink.project 解析绝对路径。缺失或不可核验的目录走独立待分配项目。只有明确声明的全局来源才能将 project 设为 null。
4. 只输出允许展示的文本。禁止提交认证数据库、模型推理、原始终端输出和任意工具参数。解析失败时上报无敏感内容的问题码。
5. 交付完整快照，提供固定样本和重放测试。在 packages/ingest/scan.mjs 的来源清单显式注册。宿主不会扫描目录自动执行未知代码。

受信的本机启动程序可以向 createApp 和 sync 的 options.extension 传入一个扩展入口文件的绝对路径。该文件默认导出 Collector。宿主把路径传给同步 Worker，在资源查询时按需调用可选的 inventory 入口。入口只允许由启动程序指定，HTTP 请求和项目本身无法选择加载路径。内置启动命令不设置该选项，演示模式忽略外部扩展。使用独立的 options.dir 可以将扩展数据与默认索引分开。

扩展可以通过 sink.inbox() 把没有项目目录的独立会话放在一个来源专属分组中。该分组没有文件路径，不参与项目资源发现和手动绑定，摘取的记忆仅在分组内部可用。来源不确定且需要用户指派的条目仍使用待分配项目。

进程内插件拥有宿主权限。私有适配器和测试样本应在公开工程目录之外独立维护。将来可增加独立进程和操作系统权限限制。当前插件接口不提供恶意代码隔离。

## 04　各来源数据映射

| 来源 | 会话 | 原生记忆与文档 | 只读参考 |
|---|---|---|---|
| Codex | 当前和归档 rollout，支持 .jsonl 和 .jsonl.zst。state 库补标题，thread_history 补缺 | memories_*.sqlite 的 stage1_outputs。memories 目录下的 Markdown 按可核验的线程 ID 绑定，混合文档待分配 | 全局和项目 AGENTS.md、AGENTS.override.md |
| Claude Code | projects 下的 JSONL，解析 user、assistant 文本块，子会话加前缀 | projects 下 memory/*.md，每个文档一个条目，含索引。无法唯一确定目录时保留为待分配 | CLAUDE.md、CLAUDE.local.md、.claude/rules |
| OpenCode | opencode.db 中 session、message、part 按消息顺序合并正常文本片段 | 可选配置目录 memory 下的 Markdown。仅作文件来源适配，第三方自动记忆存储需要单独定义格式 | [全局与项目 AGENTS.md](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/instructions.mdx) |
| Kiro | sessions 下工作区和会话两级目录的 session.json 与 messages.jsonl | memories/memories.db 的 memories 表。只将明确 Global 认定为全局，其他按 session_id 绑定唯一工作区，无法确定时单独隔离 | 全局 steering 及项目 .kiro/steering |

**目录配置**　默认使用 ~/.codex、~/.claude、~/.local/share/opencode、~/.config/opencode 和 ~/.kiro。识别 CODEX_HOME、CLAUDE_CONFIG_DIR、XDG_DATA_HOME、XDG_CONFIG_HOME、OPENCODE_CONFIG_DIR。OPENCODE_DATA_DIR 与 KIRO_HOME 也可在启动本程序时指定。路径建议使用绝对路径。指定的目录应对应来源根，不要指向工作区或整个主目录。

**统计口径**　只统计有用户或助手文本的会话。空会话、只有工具活动的日志、索引占位符和重复来源不会重复计数。记忆按原生数据库记录或文件计数，含可读的 Markdown 索引，并非经模型去重的事实数。规则与 steering 单列，引用只使用明确的关联。页面呈现的是上次成功同步的正文快照，部分敏感格式经遮盖。

## 05　同步、版本和恢复

每个插件完成读取后再提交。每一来源在 SQLite 同一连接上使用附加数据库和回滚日志模式，以一次事务覆盖会话刷新、原生版本登记和同步状态。主数据库为 memory.sqlite，会话索引为 sessions.sqlite。保留本机正常文件系统语义，不将运行目录放到多台设备共享的网络盘。

| 数据变化 | 处理 |
|---|---|
| 重复提交相同会话 | 指纹相同就保持原消息，更新时间和文件戳 |
| Kiro 来源未变化 | 核对会话 ID、项目、两个文件的路径、文件标识、大小、修改及状态时间，命中时复用 |
| 会话发生变化 | 在当前来源事务内重写该会话，按稳定消息 ID 重验引用。其余来源无需整体重建 |
| 扫描返回错误或空快照覆盖已有会话 | 保留上次成功数据，来源标记异常，暂停依赖此来源的召回，其他来源继续 |
| 新增或改变原生记忆 | 生成待确认版本。此前有效的已确认版本保留至替代版本通过审核 |
| 完整扫描未再发现某条原生记忆 | 设为不可见，保留审核和版本记录。手动记忆独立保留 |
| 同一版本号对应不同内容 | 拒绝本次提交，记录失败。不得无提示覆盖 |

0.2 按来源和会话快照同步。除 Kiro 的文件复用外，其他来源通常重新解析后比较摘要。没有承诺逐字节实时追踪。对于登录状态变化、日志轮转和源目录暂不可用，识别到的问题码会阻止提交。尚不能自动识别所有不完整源，尤其是上游静默调整格式的情况。

故障恢复时先检查来源详情和目录，再运行 npm run sync -- --full。该命令跳过文件复用，保留人工审阅记录。服务关闭后才可复制或迁移数据库。若单独丢失 sessions.sqlite，仍然存在的来源能够重新扫描。原始文件已经清理时不要指望通过记忆表还原整段对话。

## 06　双向证据与记忆状态

```text
project ── memory ── revision ── review_log
                         │
                       evidence ── chat ── message
```

memory 保存逻辑身份、来源、类型和项目。revision 保存标题、正文、内容摘要和审核状态。每条逻辑记忆最多有一个 confirmed 和一个 candidate。审核按版本 ID 进行，重复审核失效。新版本通过时，将上一已确认版本标记为 superseded。拒绝的版本保留审核记录，不再显示在审核列表。

**来源与回读**　evidence 指向 revision，每条记录关联来源与会话，可选具体消息。会话级关联展示“会话”。消息级同时验证本地索引中的来源、项目、角色和正文摘要，展示“原文”。消息消失或改变时，原记忆保留并进入待核对状态。只有再次同步后才会感知源文件变化。

**反向视图**　工作台仅加载当前项目可见的关系。在消息下显示该消息支撑的记忆，只有会话级来源的条目展示在会话标题下。人工摘取自动建立消息级证据，也可给本项目现有候选补充多条证据。审批后不允许再修改其引用。没有消息 ID 时不会仅用相似度填充证据。

## 07　全局与项目作用域

个人全局用于跨项目偏好。项目隔离按解析后的绝对目录摘要做精确相等判断，不按同名目录、路径前缀或 SQL LIKE 推断访问范围。目录别名可经 realpath 规范化，不同 worktree 默认分开。目录消失、一个来源目录对应多个项目、无法解析的混合记忆，均进入待分配范围。

- 选择待分配分组后，可用“项目绑定”把整个来源分组映射至一个已有目录。会话和记忆通过查询视图读取映射，不改动源文件。在目标项目中可解除绑定，原分组的已确认记忆回到待审或被新候选替代。
- 已知项目可预览本项目以及明确全局的已确认原生记忆与人工摘取。
- 全局记录可以在各项目看到正文，其原生会话链接只在来源项目可见。
- 待分配记录可以浏览，不能直接作为项目记忆确认或向其他项目注入。没有自动改成全局的路径。
- 指令与引导文件为只读参考，不进入可用记忆。当前项目的文档读取限于主目录内来源报告的实际目录和约定文件名。
- 当前为一个本机用户。项目隔离约束数据选择和预览，不提供同一操作系统账号下不同人的安全边界。

## 08　本机 Web 与 API

### 页面与用户动作

个人全局与项目记忆各有入口。项目列表默认隐藏全局，预览仍会包含符合条件的全局记忆。点击概览里的 Agent 可以查看项目分布。会话和记忆可双向定位。所有用户文本均按纯文本显示。

### 资源发现

浏览器提交已有项目 ID，服务端在目录表中解析，不接受用户输入的任意路径。只允许用户主目录下仍可核验的项目。清单由 packages/ingest/inventory.mjs 调用各来源的 inventory.mjs 生成，同名记录按 Agent 和类型合并，优先展示项目来源。浏览器缓存最近的全局清单，重新同步后失效。演示模式在读取真实目录之前直接返回样例。

| 来源 | MCP | Skills |
|---|---|---|
| [Codex](https://developers.openai.com/codex/mcp/) | 用户与项目 config.toml 的标准 mcp_servers 子表、已登记插件的 .mcp.json 和内联声明 | [个人及项目 .agents/skills](https://developers.openai.com/codex/skills/)、.codex/skills、内置与已登记缓存插件，读取 skills.config 禁用项 |
| [Claude Code](https://code.claude.com/docs/en/mcp) | .claude.json 及其项目设置、.mcp.json、用户和项目 settings 文件中的补充声明、插件 .mcp.json | [个人和项目 .claude/skills](https://code.claude.com/docs/en/skills)、本机安装清单中的标准插件目录 |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | 配置目录、项目根与 .opencode 中的 opencode.json 和 opencode.jsonc | [原生和兼容目录](https://opencode.ai/docs/skills/)，识别精确名称及全局通配禁用规则 |
| [Kiro](https://kiro.dev/docs/cli/v3/migration-guide/) | 用户与项目 .kiro/settings/mcp.json 和默认 kiro_default.json | 用户及项目 .kiro/skills |

只投影名称、状态、范围、来源、协议类型与有限的技能简介。服务器地址、请求头、环境变量、参数、命令和完整指令不进入清单。技能说明和文件名仍可能携带敏感文字。单个配置最多 8 MiB，每份技能仅读取开头 8 KiB，每个目录至多检查 2,000 个子目录。拒绝指向项目外部的项目链接，用户级技能允许链接至个人目录内的共享安装。遇到格式错误或读取限制会返回提示。

当前按常用目录与静态字段发现，不解析完整 TOML、YAML、自定义 Agent 的资源模式、任意父级目录、远端策略、临时注入及授权状态。Codex 缓存有多个版本时按目录版本号倒序选取一份。Agent 最终采用的版本和权限以实际运行环境为准。

### HTTP 接口


| 路径 | 输入与作用 |
|---|---|
| GET /api/inventory | 可选 project。返回经过筛选的资源清单与读取提示 |
| GET /api/catalog | 数据来源、项目、计数、同步状态和问题码 |
| GET /api/list | project、q、source。返回会话概要和可见记忆。项目为空时只查看个人全局 |
| GET /api/thread | project、session。按项目核验后返回该会话的展示消息 |
| GET /api/context | project。仅返回可用的已确认记忆 |
| POST /api/sync | 可选 force。合并同一服务进程内正在执行的同步 |
| POST /api/bind | 绑定时发送 project、target。解除时发送当前 project、原分组 origin 和空值 target |
| POST /api/note | project、session、message、body。创建候选，正文限制 8,000 个字符 |
| POST /api/link | project、id、session、message。给候选版本补充证据 |
| POST /api/review | project、id、action。确认或拒绝确切版本 |

只监听 IPv4 回环。每次启动随机生成访问密钥，首次从页面 URL 片段取出并移除，保存在当前标签页的 sessionStorage。访问 API 需要 X-ChatRoots 请求头。写请求还要校验本机 Origin 及 JSON 类型。无通用 SQL、任意文件读取、脚本执行和终端入口。

## 09　隐私与运维

本机索引可能包含个人和工作信息。数据默认以明文 SQLite 形式保存。常见密钥格式会被遮盖，未实现完备脱敏或磁盘加密。建议启用系统磁盘加密，设置只有当前用户可读的独立数据目录。使用受信电脑，勿把工作台放到公网、反向代理或多人共享环境。

内置采集器不读用户认证文件，不修改原生历史，不向远程服务发送内容。工具输出、推理、附件和无正文事件不纳入正常检索。普通消息可能自行引用敏感内容，因此导出和截图仍需人工审查。

建议按批次检查同步耗时、失败来源、缓存命中和异常证据。大规模使用前继续引入分页、按项目建立中文搜索索引、内存预算和敏感数据保留策略。删除个人库前注意确认、拒绝及人工输入无法靠重新读取来源恢复。

## 10　后续团队扩展

本节为设计预留，0.2 没有团队服务器、远程登录或上传功能。

```text
个人版本 → 明确选择 → 脱敏预览 → 发布草稿 → 审核通过
                                              ↓
本地上下文 ← 授权镜像 ← 版本增量 ← 团队项目记忆
```

1. 团队服务维护租户、工作区、项目、成员与角色。个人全局与团队全局独立命名。读取前由服务端校验主体和成员状态。
2. 发布时独立生成团队 ID，默认只提交选定的版本正文及标签。原始会话、文件路径、个人标识和未授权证据保留在个人电脑。可选摘录需再次授权并脱敏。
3. 发布、撤回、审核写入持久发送队列。服务端以请求 ID 去重并检查基线版本，冲突保留双方版本供人工解决。团队同步按变更令牌拉取，包含删除与撤销记录。
4. 离线缓存设定租约，敏感项目仅在线读取。成员撤权后清理镜像、检索索引与待发送任务。已进入其他 Agent 的内容不能承诺远程收回。
5. 模型输出属于候选。团队审核通过的知识不自动取得可执行权限。团队强制规则走独立的管理和审批路径。

## 11　版本验收和下一步

新增的个人工作流见第 14 节。后续方向以[项目路线图](../ROADMAP.md)为准，下表中的规划版本为早期设想。

| 优先级 | 工作 | 验收条件 |
|---|---|---|
| 0.1 | 四来源读取、记忆文件、人工审核、会话与消息证据、本机工作台 | 合成数据可重放，来源错误保留旧索引，真实来源只读验收 |
| 0.2 | CLI、MCP、会话 Hook、分发记录、备份恢复、在线复审 | 跨客户端按范围提供可用版本，候选需人工确认，恢复到新目录 |
| 候选 | 彻底遗忘、保留策略 | 同一知识跨版本可追溯，已遗忘内容不自动重新导入 |
| 候选 | 文件监听、补扫、工作树别名 | 短时挂载失败不触发删除 |
| 团队试点 | 授权发布及撤回、差异审阅、冲突处理、离线过期 | 无成员权限不能访问，私有原文不随默认发布传输 |

发布检查包括仓库与压缩包分别核对、运行测试、临时目录重新解压、真实数据与示例隔离、上游授权核对和敏感路径扫描。测试样例全部为人工构造。安装目录中不得放入用户数据库、真实历史、私有插件或本地访问码。

## 12　候选记忆初审

初审记录单独保存到 assessment，关联 revision.id、payload_hash 和实际项目范围。每个当前版本最多一份结果。规则、引导、已确认和已拒绝版本不进入队列。初审不更改原文、原始证据或审核状态。来源更新产生新版本时旧建议不自动复用。待归属的记忆首次绑定项目时保留待确认草稿，更新审核凭据，并要求人工确认。解除绑定后原项目的建议和确认均失效。

本机评审程序可使用 store.pendingAssessments() 与 store.assess(entries)，也可以通过 apps/assess.mjs 的标准输入输出交换 JSON。status 仅输出未初审数量。pending 仅用于管道，输出包含私有原文，禁止写入公开仓库或日志。apply 从标准输入读取 JSON 数组，按批次验证全部记录后在同一事务里保存。使用 CHATROOTS_DATA_DIR 指定现有索引。自动初审默认关闭。

每条结果必须原样返回 id、hash、project，另附 verdict 和 reason。离线 verdict 为 rewrite、keep、check、duplicate 或 skip。rewrite 需要 variants 下的 zh-CN 和 en，各自有 title 和 body。改写应明确适用范围、触发条件、动作与例外，移除无关助手署名、个人标识、密钥与本机路径，项目内保留复现必需的工具名称，保留影响正确性的数值、单位和字段。冲突或需要外部确认的内容只给出理由。

POST /api/review 对已有初审的条目要求携带当前 stamp，确认时还需明确 choice 为 rewrite 或 original。确认双语稿后 GET /api/context 使用 language=zh-CN 或 language=en 返回单个版本，默认中文。旧版确认的原文继续使用原文。语种切换不修改记忆范围或证据。

## 13　Memory Curator 插件

评审插件和采集器独立注册。内置适配器位于 `plugins/curator`。宿主还可以向 `createApp({ dir, curators: [plugin] })` 传入可信插件。插件接口见 `packages/plugin-sdk/contract.ts`。插件在服务进程中运行，必须审查代码。Web 只能选择注册的 ID，无法提交可执行路径、脚本、参数模板或动态模块。配置不会传给采集 worker。

```js
const plugin = {
  id: 'internal-review',
  label: 'Internal reviewer',
  available: true,
  async complete({ prompt, model, signal }) {
    return await internalTransport({ prompt, model, signal })
  },
}
```

插件将整段提示传给模型并返回 JSON 文本。自行处理鉴权，响应取消信号，不打印提示或回复。超时时间为每条 120 秒。模型只负责建议，宿主控制队列、引用编号、版本校验、存储和人工审核。

- `GET /api/curator` 返回插件列表、配置版本、队列数和最近任务进度。所有请求仍须携带工作台访问码，写入还要求同源和 JSON。
- `POST /api/curator/settings` 校验 version、config、可选 apiKey 和 clearKey。SQLite 仅存 provider、model、scope、limit、auto、baseUrl、needsKey。密钥留在内存，修改地址或切换插件会丢弃旧密钥。重启后缺少先前要求的密钥时暂停任务。
- `POST /api/curator/run` 携带 version，test 为 true 时只校验虚构输入。单次最多 100 条，串行执行。使用 `POST /api/curator/cancel` 取消当前批次。取消本地等待无法撤回已发送的请求。
- `packages/curator/review.mjs` 只比较当前范围内已确认或已初审的参考。按词项与汉字二元组重合度选取最多 16 个候选，每条参考正文截取最多 1,250 个字符。先处理的候选可以被后续项引用。未附带原始会话、来源路径字段或内部记录 ID。正文可能含敏感内容，遮盖是尽力而为。
- 模型响应包含 verdict、中文 reason 和英文 reason_en。rewrite 必须包含两个语言版本，校验长度、常见助手品牌和中英文数字一致性。duplicate 和 conflict 必须指向本次提交的参考编号 related。check 和 skip 仅给出原因。任何模型输出都不持有批准权。
- 复用 assessment，另建 curator_result 存储模型来源、英文理由和关联版本。冲突在旧表中兼容为 check，由关联表标识 conflict。每条结果独立事务提交，版本、范围或引用失效时不写入。绑定解除时级联清理相应建议。运行控制器保留在内存，批次和已完成条目持久化。重启后可查看中断批次，重新启动初审时仅处理尚未完成的版本。

## 14　个人工作流

### 原文、语言稿与分类

同一逻辑记忆可有多条 revision。来源内容和 payload_hash 绑定采集版本，人工修改生成新的候选 revision，memory_edit 记录父版本和一到两种语言稿。未改变来源的重复扫描不覆盖手动稿。原文及之前的审核记录可查，历史版本只能作为新候选的起点。新候选获批前不替换旧确认稿。规则和引导材料保持只读。

memory_tag 以版本和标签作为联合主键。分类使用 summary、fact、decision、guide、preference、constraint、lesson、principle，兼容旧 category 单值。未分类按摘要展示。assessment_strategy 保存保留原文、轻度整理、结构改写、摘要、跨项目提炼和忠实翻译。项目禁止跨项目提炼。omissions 比较部分显式代码标识与各语言稿，给出核对提示。它无法判断全部事实、数字和例外是否保留。

### 批次与审核

review_batch 保存来源插件、模型、范围、起止时间、计划数量和结束状态。batch_entry 按原始版本保存建议，并跟随同一候选的本地修订。旧 assessment 合并为单一 legacy 批次，不推断历史边界。测试连接不创建批次。取消或失败仍保留已完成的结果。

| 接口 | 约束 |
|---|---|
| GET /api/report | batch 缺省为最近批次，无历史时展示 pending。pending 聚合当前全部待确认。返回历史批次、初审建议分布、审核状态和可见条目 |
| POST /api/review-batch | batch 与 choices，每项带 id、project、token、stamp、action 和可选 choice。确认时选择 rewrite、original 或 edit。存在标识提醒的稿件需要 checkedDetails。拒绝不删除原文。单次 1 至 500 条 |
| POST /api/edit | 带 id、project、state、token、stamp、categories 和 variants。决策需 topic、stage，可带 rationale。独立核实时显式传 detach |
| GET /api/history | 传 project 与当前 id，返回同一条逻辑记忆的版本、语言稿、分类和状态 |
| GET /api/insights | scope 为 *、空字符串或项目 ID。可选 source。days 可选 7、30、90、180、365。决定时间线不按事件统计窗口截断 |
| POST /api/feedback | 已确认版本可设置 helpful、unhelpful、outdated 或传空值撤销 |
| POST /api/copied | 成功写入剪贴板后由页面提交当前可用版本的 ID 与范围。只记版本、范围和时间 |

批量审核在写事务内重新读批次和当前版本。每个版本只可选择一次，必须匹配作用域、建议凭据和含证据状态的版本校验值。出现过期数据或错选时整批回滚。已拒绝、被替代和移除的结果在批次统计中保留。待确认版重新编辑后，原先对此项的选择失效。

### 复审与旧稿对照

常规增量整理仍跳过已评审版本。受信的离线评审器可以用 `store.reassess(batch, entries)` 提交新建议，或把含 `batch` 与 `entries` 的 JSON 对象通过标准输入交给 `node apps/assess.mjs reassess`。该入口只导入已经完成的复审，不会自动调用模型。

使用原批次 ID 和实际版本的 id、hash、project、原建议 stamp。每条提供 categories、verdict、中文 reason 和英文 reason_en。改写需要双语 variants 和对应 strategy。冲突或重复需用 related 指向同次复审中同范围的另一条版本 ID。已采纳、已拒绝、手动修订、证据失效及已被复审替代的建议均不能再次从旧批次提交。后续复审从最新批次发起。

同一事务内，assessment_history 保存原始建议、分类、凭据、标识提醒和批次关联，assessment 保留当前建议并更新 stamp。原始 revision、证据和审核日志不变。任何条目失败会回滚整个批次。GET /api/report 在新批次的每条结果中用 previous 返回上一版，在原批次中用 archives 返回只读历史。项目解绑会使相应范围的建议与历史失效。标识对照只比较显式字符串，不能证明业务含义正确。

### 证据寿命与决策记录

完整同步在 sessions.sqlite 中删除消失的会话及消息。memory.sqlite 中仍保留记忆版本、可能摘录的文字、证据标识和摘要。来源中断或突然全空时保留上次索引并标记同步异常。消息摘要改变、原文缺失、跨范围或同步失败均暂停使用，同时排除出初审队列和参考。仅当来源正常且失效原因是缺失或内容变更时可独立核实。新版本带 independent_edit 标记并不再依赖旧证据，原引用留在历史版本。此操作仍需确认。整库备份会包含当前会话索引。尚无彻底遗忘功能。

decision_detail 记录确切主题、阶段、依据和范围。用同一范围与同一主题串联提议、已确认与曾经确认过的历史版本。阶段仅由人填写。没有阶段时按提议显示。仅已决定、已执行或已验证且审核通过、来源正常的决策可进入上下文。有效性视图按当前已确认版本统计最近一条显式反馈，审核日志按所选窗口统计事件，复制次数按当前版本及窗口统计。反馈用于人工核对，单独标记过时不会改动审批或正文。


## 0.2　分发、复审和恢复

- Web 在 POST /api/curator/run 中传 from 选择旧批次，省略时处理增量队列。复审沿用当前评审器和范围，逐条核对原建议凭据，单条归档和新建议写入同一事务。任务停止、失败或中断后可从原批次继续未完成项。手动编辑、已做决定、冲突未选择或证据不可用的条目不发送。已完成部分保存在新批次。离线批量导入仍采用整批事务。
- Kiro 采集默认库和 identities/*/memories/memories.db，跳过符号链接。默认库保留旧键，扩展库使用身份来源路径和原 ID 的摘要作为键。同 ID 按内容、范围和会话辨别版本。不同版本暂停使用。POST /api/variant 仅在当前范围选择来源，校验版本令牌。来源集合变化后重新核对。选择来源独立于人工确认。
- apps/cli.mjs 使用同一索引。启动时解析真实目录并锁定工作区。MCP、CLI 和会话 Hook 按当前有效性读取个人及项目记忆，跳过过期版本、未决决策、失效证据及未经批准的候选。先按查询词匹配度排序，同分优先本项目，按序列化字符预算保留完整条目。搜索不记录原始查询。delivery_event 记录渠道和时间，delivery_item 关联版本和作用域，成功写入输出流后标记 emitted。该字段无法证明下游已收到或使用。GET /api/delivery 返回汇总和本机配置示例所需的路径，仅限已认证页面。
- MCP 按 [stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 实现初始化及 [tools/list 和 tools/call](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。模型参数不能设置工作目录、脚本、数据库或审核结果。Hook 使用 [SessionStart](https://code.claude.com/docs/en/hooks) 的标准输入输出形式。三个入口均由客户端显式启动。只读权限针对记忆，检索统计仍写入本机。
- 导入经同一事务校验并创建新候选。整库快照在两个附加库的回滚日志模式下持有写入保留锁，复制一对数据库，校验结构、摘要和外键。恢复只允许新目录。摘要只用于检测不完整或损坏，备份没有加密、签名或来源认证。仅使用受信任的备份。
