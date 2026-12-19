# ChatRoots · 聊源 Roadmap

[中文版使用说明](README.zh-CN.md) · [English guide](README.md) · [架构说明](docs/architecture.md)

## 已交付 · v0.2.0

当前重点是让个人能解释、筛选和纠正自己的记忆。已支持个人全局与项目分开管理、多选分类、按范围整理、可追溯的手动修订和逐批审核。个人洞察包含决策演进和记忆有效性。证据失效会暂停使用，独立修订由用户明确确认。

已支持在线复审与保留旧稿、技术标识提醒、版本差异、Kiro 多身份冲突隔离、备份恢复和 Markdown / JSON 导入导出。CLI、stdio MCP 和可选 SessionStart Hook 共用本地记忆筛选逻辑。Agent 可提交待审候选。检索请求和客户端输出分别记录。

## 暂缓开发

以下是候选方向，均未在本版实现。排序代表依赖关系，没有承诺版本或上线时间。

| 方向 | 要解决的问题 | 开发前需要满足的条件 |
|---|---|---|
| 错误复盘 · Incident review | 识别重复返工，区分用户选择、Agent 失误、项目欠账、外部依赖及尚未验证的推断 | 先有独立事件和可追溯证据。一次事件跨会话反复提及只计一次。允许合并、纠正归因，分开记录已修复与已验证 |
| 研发习惯分析 · Work patterns | 在足够多的独立任务中查看工作方式随时间的变化 | 区分用户明确偏好与行为推断，展示样本量、时间范围和采集盲区。稀疏样本或历史删除影响结论时应明确提示 |
| 改进建议 · Suggestions | 从有证据且重复出现的问题中提炼可执行的小改动 | 每项建议能回到原始事件，展示反例和适用边界。允许忽略和更正。用户采纳后再进入记忆审核 |
| 使用与结果 · Usage and outcomes | 区分检索、注入、实际引用、用户反馈与任务结果 | 需要客户端提供经用户允许的事件及准确版本号。复制、浏览量和相关性不能证明 Agent 使用或任务成功。暂不做自动评分、排行榜、自动淘汰 |
| 决策关联与冲突处理 · Decision links | 跨主题别名、跨来源关联和语义合并 | 先验证误合并率并提供人工拆分、撤销及清晰的项目边界。避免把提议误作已执行决定 |
| 长期留存与删除 · Retention | 可选归档、清除本地历史、阻止已遗忘记录重新导入 | 明确区分原始会话、本地索引、记忆版本和派生数据的生命周期。先支持影响预览和可验证的删除范围，默认不复制整段会话 |
| 跨 Agent 使用 · Delivery | 更多客户端原生适配、授权管理和实际采用回执 | 明确授权、按项目和有效版本过滤、可停用与追踪。继续保留无 Hook 的本地模式 |
| 团队空间 · Teams | 按需分享可复用知识，支持审核、撤回与冲突处理 | 个人内容默认私有，团队发布需要明确选择、脱敏预览与权限检查。默认不发布原始会话或个人洞察 |

## Future directions

Development beyond the current personal workflow is deferred. Incident review needs verified events and correct attribution. Habit analysis needs independent examples and enough coverage. Suggestions need evidence and a way to dismiss or correct them. Measuring actual Agent use requires client-side events tied to specific versions. More retention options, client integrations and team sharing require explicit choices about what may leave a user's workspace.
