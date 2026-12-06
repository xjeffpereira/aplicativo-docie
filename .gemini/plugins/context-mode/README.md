# Antigravity Context Mode

> **Stop context bloat. Save 90%+ of your prompt tokens. Keep your agent fast, focused, and sharp.**

[![npm version](https://img.shields.io/npm/v/antigravity-plugin-context-mode.svg)](https://www.npmjs.com/package/antigravity-plugin-context-mode)
[![Live Simulator](https://img.shields.io/badge/Live%20Simulator-domush.github.io-10b981?style=flat&logo=github)](https://domush.github.io/antigravity-plugin-context-mode/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)]()
[![Antigravity App Compatible](https://img.shields.io/badge/Antigravity%20App-Native%20Plugin-6366f1.svg)]()

**Antigravity Context Mode** is a free, local-first plugin built specifically for the **Google Antigravity App**. It prevents terminal commands, build logs, and multi-megabyte source files from flooding your conversation history — saving thousands of tokens per turn and stopping "agent amnesia" in its tracks.

## Major 2.0 update - Update now. See table below for details

> 🌐 **Interactive Simulator & Documentation:** [domush.github.io/antigravity-plugin-context-mode](https://domush.github.io/antigravity-plugin-context-mode/)

<img width="838" height="839" alt="image_e74feae3118b629d" src="https://github.com/user-attachments/assets/282d2c19-d1f6-4278-a5ca-dc01b088038f" />

---

## Quick Install (10 Seconds)

Install directly into Google Antigravity using `npx`:

```bash
# Global install (available across all Antigravity chats)
npx antigravity-plugin-context-mode install

# Or per-project install (scoped to current workspace only)
npx antigravity-plugin-context-mode install --workspace
```

Restart or open the **Google Antigravity App**, and Context Mode is active immediately (installed into `~/.gemini/config/plugins/context-mode`, or `.gemini/plugins/context-mode` for workspace installs).

---

## The Problem: Context Window Bloat

When an AI coding agent executes tools, standard workflows dump everything directly into your conversation context:

* Running `Get-Content Logs/Editor.log` dumps **65 KB (~16,000 tokens)** into your prompt.
* Running test suites, compiler outputs, or git diffs dumps **100+ KB** of repetitive text.
* Reading large files or documentation dumps **thousands of lines** of irrelevant boilerplate.

### Why this hurts:
1. **Agent Amnesia**: Important system instructions, user constraints, and earlier architectural decisions get drowned out.
2. **Slower Responses**: Generation times climb as the context window fills up with raw text.
3. **Burned Quota**: You hit model context ceilings and rate limits after only a few turns.

---

## How It Works

```text
┌────────────────────────────────────────────────────────┐
│ 1. Agent attempts to read a large file or command      │
│    (e.g. 5,000-line build log or 40 KB source file)    │
└───────────────────────────┬────────────────────────────┘
                            │
                            ▼
┌────────────────────────────────────────────────────────┐
│ 2. Pre-Tool Lifecycle Hook Intercepts Unbounded Dumps  │
│    • Files under 8 KB pass through normally            │
│    • Un-paged dumps over 8 KB are safely intercepted   │
│    • Images, docs, and chat attachments are exempted   │
└───────────────────────────┬────────────────────────────┘
                            │
                            ▼
┌────────────────────────────────────────────────────────┐
│ 3. Sandboxed Execution ("Thinking in Code")            │
│    • Agent filters data locally using Node/Python      │
│    • Indexes text into local SQLite FTS5 BM25 database │
│    • Returns only the exact answer or error to chat!   │
└────────────────────────────────────────────────────────┘
```

---

## Proven Results

Tested live on real-world build logs and source files in the Antigravity App:

| Operation | Without Context Mode | With Context Mode | Savings |
| :--- | :---: | :---: | :---: |
| **Parsing 665-line Unity Editor.log** | 65,242 B (~16,300 tokens) | **550 B (~137 tokens)** | **99.2% saved** |
| **Full File Read on 40 KB component** | 40,960 B (~10,240 tokens) | Intercepted & paged to 50 lines (**~800 tokens**) | **92.1% saved** |
| **Searching Compiler Warnings** | Entire log dumped into chat | Top 2 ranked FTS5 snippets (**~350 tokens**) | **97.8% saved** |

---

## Key Features

* 🛡️ **Automated Interception**: Blocks unbounded file dumps and commands before they bloat your context window.
* 🧠 **Intelligent Language-Aware Chunking (v2.0)**: Intelligently chunks source code (JS, TS, Python, Java, C#, Go, Rust, Ruby, PHP, C/C++, Shell, SQL), Markdown, JSON, YAML, TOML, HTML/XML, and logs. Never slices methods, headings, or stack traces mid-block.
* 🎯 **Context-Expanding Search Results**: `ctx_search` returns complete source code methods, paragraphs, or markdown sections intact, along with `startLine`, `endLine`, and enclosing scope metadata.
* ⚡ **Thinking in Code**: Filters multi-thousand-line outputs in 50 ms via local sandboxed scripts.
* 🔍 **Project-Scoped FTS5 Search**: Isolates searches and indexed files strictly per workspace by default, supports multi-directory path arrays and explicit global search overrides, and respects `.gitignore` rules during broad directory scans.
* ⚙️ **Layered JSON Configuration & Automatic Retention**: Customize cutoffs, scan limits, ignored folders, and retention rules via `~/.context-mode/context-mode.json` or per-project `.agents/context-mode.json`, with automatic age-based pruning and incremental space reclamation under a 500 MB database ceiling.
* 📊 **Built-In Sidecar Dashboard**: Real-time stats pane inside Antigravity showing tokens kept out of context.
* 🔒 **100% Local & Private**: All indexed data stays on your machine in `~/.context-mode/context.db`. Zero network calls.
* 📦 **Zero Dependencies**: Pure native Node.js (`node:sqlite`). No native builds, no `node-gyp`.

---
### 📊 Release Summary Matrix

| Feature / Capability | v1.4.0 | v1.5.0 | v2.0.0 |
| :--- | :---: | :---: | :---: |
| **Tool Read Cutoff & Hook Interception** | ✅ Dynamic line scaling | ✅ Auto-index on hook | ✅ Auto-index on hook |
| **File Exemption Controls** | ✅ 1-click category pills | ✅ Injected into agent context | ✅ Injected into agent context |
| **Indexing Model** | Manual (`ctx_index`) | ✅ Just-In-Time (`ctx_search`) | ✅ Just-In-Time (`ctx_search`) |
| **MCP Tool Surface** | 8 tools (with `ctx_index`) | ✅ 7 streamlined tools | ✅ 7 streamlined tools |
| **Log Search Strategy** | Standard | ✅ Reverse / Tail-First | ✅ Tail-First + Stack Trace Grouping |
| **Chunking Engine** | Byte & line buckets | Byte & line buckets | ✅ **AST & Syntax-Aware Semantic Engine** |
| **Code Structure Preservation** | Partial | Partial | ✅ **15+ Languages, Classes & Methods Intact** |
| **Markdown Chunking** | Line-based | Line-based | ✅ **Heading Breadcrumbs (`# H1 > ## H2`)** |
| **Search Result Snippets** | Centered window slice | Centered window slice | ✅ **Complete Intact Method (up to 2 KB)** |
| **Search Metadata** | Score & source | Path & score | ✅ **Lines X–Y, Enclosing Scope Context** |
| **SQLite Schema** | Schema v2 | Schema v3 (`path` PK) | ✅ **Schema v4 (Unindexed Scope Metadata)** |
---

## Available MCP Tools

Once installed, Context Mode provides 7 specialized tools under `context-mode_ctx` that return clean, readable Markdown summaries for your agent:

| Tool | What It Does |
| :--- | :--- |
| **`ctx_execute`** | Runs sandboxed Node.js, Python, or PowerShell scripts to inspect files and extract answers without context dumps. |
| **`ctx_search`** | Searches pre-indexed workspace content by default, or auto-indexes files, directories, path arrays, and URLs Just-In-Time using local SQLite FTS5 BM25 + Trigram RRF. |
| **`ctx_batch`** | Runs multiple terminal commands in batch and indexes the combined output. |
| **`ctx_stats`** | Displays a formatted context savings report and token metrics. |
| **`ctx_resume`** | Returns recent indexed sources and state pointers after context compactions. |
| **`ctx_doctor`** | Checks SQLite database health, WAL mode, and platform runtimes. |
| **`ctx_purge`** | Clears stored sources and events from SQLite. |

---

## Managing the Plugin

### Enable / Disable Anytime
Open the **Google Antigravity App** &rarr; **Customizations** &rarr; **Plugins**, and toggle **Context Mode** on or off with one click.

### Adjust Cutoffs
You can adjust the file read cutoff directly in the sidecar dashboard dropdown (`2 KB`, `4 KB`, `8 KB`, `16 KB`, `32 KB`, `64 KB`, or `none`).

### Configuration File (`context-mode.json`) & Environment Variables
Context Mode supports layered JSON configuration alongside the dashboard settings and optional environment variables (precedence from lowest to highest: built-in defaults < `~/.context-mode/context-mode.json` < `<project>/.agents/context-mode.json` < environment variables < live dashboard overrides):

- **Global config (`~/.context-mode/context-mode.json`):** Automatically created with defaults on first run so you can tune cutoffs, scan depth, ignored directories, and retention limits in one place.
- **Per-project config (`.agents/context-mode.json`):** Optional project-level overrides inside any repository to customize limits, ignored folders, or default search scope for that workspace.

Supported settings and environment overrides:

| Setting (`context-mode.json`) | Environment Variable | Purpose | Default |
| :--- | :--- | :--- | :--- |
| `maxReadBytes` | `CONTEXT_MODE_MAX_READ_BYTES` | General file read cutoff in bytes (`0` disables) | `8192` (8 KB) |
| `maxLineRange` | `CONTEXT_MODE_MAX_LINE_RANGE` | Maximum line slice allowed without triggering the cutoff | Dynamic (`50`–`2000` lines) |
| `maxOutputPreviewBytes` | `CONTEXT_MODE_MAX_OUTPUT_BYTES` | Maximum inline command/batch output preview returned into context | `0.5×` read cutoff, clamped `1 KB`–`16 KB` (`4 KB` at 8 KB cutoff) |
| `sourceMaxBytes` | `CONTEXT_MODE_SOURCE_MAX_BYTES` | Separate size ceiling in bytes for programming source files (preserving code context while capping minified bundles and data dumps) | Unset (uses general cutoff) |
| `sourceExtensions` | `CONTEXT_MODE_SOURCE_EXTENSIONS` | Additional programming source file extensions (e.g. `[".json", ".yaml"]`) | Built-in source languages |
| `maxAutoIndexBytes` | `CONTEXT_MODE_MAX_AUTO_INDEX_BYTES` | Maximum file size automatically indexed (`0` disables) | `5×` read cutoff, clamped `250 KB`–`2 MB` |
| `maxScanBytes` | `CONTEXT_MODE_MAX_SCAN_BYTES` | Maximum unindexed/modified bytes per directory scan (`0` disables) | `250×` read cutoff, clamped `2 MB`–`10 MB` |
| `defaultScanDepth` | `CONTEXT_MODE_DEFAULT_SCAN_DEPTH` | Default directory scan depth (also max depth for root scans) | `2` |
| `maxSubdirScanDepth` | `CONTEXT_MODE_MAX_SUBDIR_SCAN_DEPTH` | Maximum allowed scan depth for explicit subdirectories | `5` |
| `skipDotDirectories` | `CONTEXT_MODE_SKIP_DOT_DIRECTORIES` | Skip dot-prefixed entries during scans unless explicitly targeted | `true` |
| `respectGitignore` | `CONTEXT_MODE_RESPECT_GITIGNORE` | Skip files and directories matched by `.gitignore` during scans unless explicitly targeted | `true` |
| `ignoredDirs` | — | Directory names skipped during broad scans unless explicitly targeted (e.g. `node_modules`, `dist`, `logs`, `tmp`, `vendor`) | Built-in ignore list |
| `maxDatabaseSizeMB` | `CONTEXT_MODE_MAX_DATABASE_SIZE_MB` | Maximum local SQLite database size in MB (`0` disables) | `500` |
| `maxIndexedFileAgeDays` | `CONTEXT_MODE_MAX_INDEXED_FILE_AGE_DAYS` | Retention in days for unused indexed file entries | `30` |
| `maxCommandOutputAgeDays` | `CONTEXT_MODE_MAX_COMMAND_OUTPUT_AGE_DAYS` | Retention in days for command and web outputs | `60` |
| `maxEventAgeDays` | `CONTEXT_MODE_MAX_EVENT_AGE_DAYS` | Retention in days for activity journal events | `60` |
| `defaultSearchScope` | `CONTEXT_MODE_DEFAULT_SEARCH_SCOPE` | Default scope when `path` is omitted (`worktree`, `session`, or `all`) | `"worktree"` |

### Uninstall
To remove the plugin from your system:

```bash
# Remove global plugin
npx antigravity-plugin-context-mode uninstall

# Remove per-project plugin
npx antigravity-plugin-context-mode uninstall --workspace
```

---

## License

MIT © [Phillip Webber](https://github.com/Domush)
