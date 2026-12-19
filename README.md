# ChatRoots · 聊源

English | [简体中文](README.zh-CN.md) · v0.2.0 · [Apache-2.0](LICENSE) · [Roadmap](ROADMAP.md)

A local web workspace for Codex, Claude Code, OpenCode, Kiro and WorkBuddy. Search conversations, review imported memories, and follow a decision back to its source. Keep global preferences separate from project knowledge.

![ChatRoots with synthetic data](docs/workbench.png)

## Quick start

Tested on macOS arm64 with Node.js 22.20.0. Node provides SQLite, Zstandard and HTTP. No dependency installation is required.

```sh
npm start
```

Use the complete private loopback URL printed in your terminal. The fragment contains a random access key that changes on restart. Do not share it. The default port is 7412. Set CHATROOTS_PORT to choose another one. Stop with Ctrl+C. Node may print an experimental SQLite warning.

- `npm run demo` runs synthetic fixtures only.
- `npm run sync` refreshes the local index once. Add `-- --full` to bypass file reuse.
- `npm test` uses temporary fixtures and a loopback HTTP server.

## Work and personal spaces (development build)

A fresh data directory starts with separate Work and Personal databases. Open **Spaces & sources → Preview & assign**, choose a default or assign individual workspaces, subtrees and chats. Sync each destination separately. Registering the same project in both spaces adds its path only. Each space owns its conversations, memories, reviews, tools and model settings. WorkBuddy uses the local SQLite session index and JSONL transcripts. Only nonempty MEMORY.md files become candidates. Daily notes are counted separately.

Existing indexes retain the original four-source workflow. Run `npm run cli -- preflight` for a read-only migration report. Enabling spaces leaves both old databases on disk and replaces the active view with two **empty** spaces. To keep historical data, run `npm run migrate -- --backup --snapshot "$HOME/chatroots-backup" --open` to back up the original pair and open the [B.1 migration wizard](docs/legacy-migration.md). Confirmation locks assignments. A separate offline command builds both spaces in a new directory.

In space mode append `--space work` or `--space personal` to sync, CLI, MCP, hook, exchange and backup examples. For example, run `npm run sync -- --space work` or `npm run cli -- context --space personal --global`. Restore preserves the original space and requires new source bindings. Local owner access covers both spaces. Use separate OS accounts if other processes must be prevented from reading local files.

## Admin console

The sidebar separates projects, sessions, memories, MCP servers and Skills. Click an Agent in the overview for project distribution. Click a resource count to open a filtered list. Pick a project to merge its settings with personal entries, then filter by scope, name, status or Agent. Choose all statuses to include disabled or unverified entries.

Counts use distinct names per Agent. The service reads local configuration and SKILL.md metadata on demand. It never executes MCP commands, makes connection probes or persists inventories to SQLite. File discovery cannot establish runtime availability or authentication. The demo uses synthetic resources only.

## Data covered

- **Codex** reads current and archived JSONL and Zstandard rollouts, with thread history fallback. Memory inputs include stage-one output records and Markdown memory files.
- **Claude Code** reads project and subagent JSONL files and Markdown documents in project memory directories.
- **OpenCode** reads messages and text parts from opencode.db. AGENTS.md is an instruction source. The optional configuration memory directory is a file convention, not a guarantee of automatic native memory support.
- **Kiro** reads local session metadata and message logs, plus default and identity-specific memories.db stores. Divergent versions of the same ID are held for explicit source selection. Native session references point to conversations. Exact messages require additional evidence.

To assign unresolved items, select a pending group and bind it to a known project. The mapping can be reversed. Removing a binding invalidates approval for imported memories in that group.

Instruction and steering documents remain separate from reviewed memories. Only confirmed, eligible records are included in the local preview. No hooks are installed and nothing is written into the original agents. This release refreshes on startup or on request. CLI, stdio MCP and an optional session hook can serve reviewed content to local clients. Live watching and team hosting are deferred.

## Privacy

Use only on authorized devices. The UI binds to 127.0.0.1. Two unencrypted SQLite databases live under .chatroots/ by default. Set CHATROOTS_DATA_DIR to a private location outside the repository for regular use. The demo has a separate directory. Conversations can contain secrets even after best-effort masking. Do not publish runtime directories, logs, private links or screenshots. Use the backup command below or stop the service before manually copying the data directory. The original sources must still exist to rebuild lost session text. The old prototype database is not migrated.

[Architecture and formats in Chinese](docs/architecture.md) · [Plugin contract](packages/plugin-sdk/contract.ts) · [Sample collector](plugins/sample/index.mjs) · [Schema](packages/store/001.sql) · [Notices](THIRD_PARTY_NOTICES.md)

## Memory Curator

Use the language picker in the header to switch between Simplified Chinese and English. The draft and context preview have their own language selector. Original messages and memories stay in their source language.

1. Open **Memory Curator**. Select Codex CLI, Claude Code or an OpenAI-compatible Chat Completions service. CLI models are optional. API mode needs a model ID and a base URL such as `http://127.0.0.1:1234/v1`. Use HTTPS outside loopback. API keys live in server memory only. Enter the key again after restarting the server or changing the endpoint.
2. Choose personal, a single project, or all scopes processed separately. Save and test with one fictional example. Tests and reviews may incur charges. CLI availability does not imply authentication. Isolated CLI settings may bypass a custom gateway. Use the API option if a gateway is required.
3. **Start review** processes one batch of new or changed candidates. Automatic review is off by default. Enabling it runs up to one batch after each web workspace sync, including startup. The standalone sync command only indexes data.
4. Stay on the review screen to open **Review summary** when the batch ends. You can also reopen any batch from the sidebar. Filter, select ready items and approve or reject the selection after checking scope and content. Stopping preserves completed suggestions. Retry failed work by starting again.

Each model request sends a candidate plus up to 16 relevant same-scope reference excerpts. The model compares meanings and conditions. The shortlist is heuristic and can miss matches. Both CLI and API providers may send content to external services. Masking is partial. Only enable an authorized provider. A review cannot merge, delete, approve, or write back to an agent.

See the [plugin interface](packages/plugin-sdk/contract.ts) and [built-in providers](plugins/curator/index.mjs). Only trusted code registered by the host can add a transport.

## Personal workspace

The first visit after a reassessment opens **Review summary**. Filter by previous warnings, current warnings or changed verdicts. Expand an item to compare the two drafts in the selected language. Previous suggestions stay read-only in their original batch. Reassessment leaves approvals and scopes unchanged.

- **Personal memories** contains reusable preferences and knowledge. Project lists show local entries by default. The context preview also includes eligible personal memories. A project review aims to preserve identifiers, parameters, steps, exceptions and rationale. Personal reviews favor concise, reusable wording.
- **Review summary** groups results by run. Earlier assessments appear as a single group. Compare originals and drafts, filter by scope, verdict or category, and select ready entries. Decisions, independent edits and flagged drafts require individual attention. Submit up to 500 choices after checking the preview. Stale items cause the entire submission to roll back.
- **Edit** supports multiple categories and one or two language versions. Saving creates a draft. Approval replaces the active version. You can start a new edit from history.
- **Insights** groups decision revisions by exact topic and scope. Approval and implementation are separate. Proposals and withdrawn decisions stay out of the context preview. Effectiveness shows current availability, source issues, explicit ratings and clipboard actions. Actual Agent usage and outcomes are unknown.
- A successful refresh removes vanished conversations from the session index. Memories and their review history remain. Missing or changed evidence suspends context use and model review. After independent verification you may save and approve a separate revision. Failed or unexpectedly empty scans retain the previous snapshot and pause affected records. Deleting a source conversation does not erase existing excerpts or provide a backup of that conversation.


## Deliver approved memories

Open **Memory delivery** for a local MCP configuration or CLI example. Select a trusted client and pin its directory. Clients and their models may see personal and project content. Resync after source changes. CLI and MCP use the last local index without needing a running web server.

```sh
node apps/cli.mjs context --cwd /path/to/project --language en --query orders --budget 6000 --limit 12
node apps/cli.mjs context --global
node apps/cli.mjs mcp --cwd /path/to/project
```

- Scope is fixed at launch. Without flags, the nearest indexed directory is selected, stopping at a Git boundary, the home directory or the filesystem root. Unmatched directories fail closed. Use `--global` for personal records only. Project mode includes global preferences. Items marked outdated are excluded. Budgets count UTF-16 units of serialized entries and skip whole items that do not fit.
- stdio MCP exposes `chatroots_search`. Add `--allow-proposals` to expose `chatroots_propose`. The CLI command `propose` accepts one JSON object with title, body and optional categories on stdin. Only a person can approve. Automatic review, if enabled, may send candidates to the configured model on a later sync.
- An optional `hook --cwd /path/to/project` reads a JSON object containing hook_event_name set to SessionStart and a matching cwd from stdin. It emits hookSpecificOutput.additionalContext for compatible clients. No hook is installed.
- Use **Review summary → Reassess batch** to change provider, model or scope, then confirm the run. Each successful suggestion archives its predecessor. After interruption, select the original batch to retry only outstanding items. Resolve conflicting Kiro sources from the memory page before using them.

## Backup and exchange

```sh
node apps/cli.mjs backup --to ~/chatroots-backup
node apps/cli.mjs restore --from ~/chatroots-backup --to ~/chatroots-restored
node apps/cli.mjs export --global --language en --file ~/chatroots-export.json
node apps/cli.mjs import --global --file ~/chatroots-export.json
```

Keep these plaintext files outside source control. Full snapshots include both databases, settings, conversation history and review versions. Restore trusted snapshots into a new directory only. Switch with CHATROOTS_DATA_DIR. Web startup syncs and honors the restored automatic review setting. Use the CLI before launching the UI for a pre-sync check. Exchange files contain single-scope, single-language active memories, including title, body and categories. Imports accept JSON arrays or Markdown sections headed by `##` and create fresh candidates without approvals or evidence. Limit each import to 500 entries with up to 8000 characters per body.
