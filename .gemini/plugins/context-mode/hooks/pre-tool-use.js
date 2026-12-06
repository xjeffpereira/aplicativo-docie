#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeDefaultAutoIndexBytes, loadConfig } from "../lib/config.js";

export const DEFAULT_MAX_READ_BYTES = 8192; // 8 KB default cutoff
export const DEFAULT_MAX_LINE_RANGE = 200; // 200 lines max un-indexed slice
const MIN_DYNAMIC_LINE_RANGE = 50;
const LINEAR_LINE_RANGE_THRESHOLD = 32768; // 32 KB
const MAX_DYNAMIC_LINE_RANGE = 2000;
const FALLBACK_MAX_AUTO_INDEX_BYTES = 250 * 1024; // 250 KB default ceiling (5x 8 KB cutoff, clamped [250 KB, 2 MB])

/** Built-in programming source code extensions (excludes data/config formats like .json/.yaml) */
export const DEFAULT_SOURCE_EXTENSIONS = new Set([
  // JavaScript / TypeScript
  ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".tsx", ".mts", ".cts",
  // Python
  ".py", ".pyw",
  // Systems / OOP
  ".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".hh", ".hxx",
  ".cs", ".csx",
  ".rs", ".go", ".java", ".kt", ".kts", ".scala", ".swift", ".rb", ".php",
  // Web UI & Stylesheets
  ".html", ".htm", ".css", ".scss", ".sass", ".less", ".vue", ".svelte",
  // Shell & SQL
  ".sh", ".bash", ".zsh", ".ps1", ".psm1", ".psd1", ".bat", ".cmd", ".sql"
]);

let storeModulePromise = null;
function loadStoreModule() {
  if (!storeModulePromise) {
    storeModulePromise = import("../lib/store.js");
  }
  return storeModulePromise;
}

function parsePositiveInt(val) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseNonNegativeInt(val) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function resolveDbPath(env = process.env) {
  if (env.CONTEXT_MODE_DB_PATH && env.CONTEXT_MODE_DB_PATH.trim()) {
    return env.CONTEXT_MODE_DB_PATH.trim();
  }
  return path.join(os.homedir(), ".context-mode", "context.db");
}

/**
 * Optional size ceiling (in bytes) for source files matching the source allowlist.
 * Returns null when unset, <= 0, or invalid so default behavior stays 100% unchanged.
 */
export function getSourceMaxBytes(env = process.env, cwd = process.cwd()) {
  const fromEnv = parsePositiveInt(env.CONTEXT_MODE_SOURCE_MAX_BYTES);
  if (fromEnv !== null) return fromEnv;
  return loadConfig({ cwd, env, createGlobalIfMissing: false }).sourceMaxBytes ?? null;
}

/**
 * Returns the active source file extension allowlist.
 * Comma-separated entries in CONTEXT_MODE_SOURCE_EXTENSIONS extend DEFAULT_SOURCE_EXTENSIONS.
 */
export function getSourceExtensions(env = process.env, cwd = process.cwd()) {
  const extensions = new Set(DEFAULT_SOURCE_EXTENSIONS);
  const cfg = loadConfig({ cwd, env, createGlobalIfMissing: false });
  for (const ext of cfg.sourceExtensions || []) {
    extensions.add(ext);
  }
  return extensions;
}

export function isSourceCodeExtension(ext, env = process.env, cwd = process.cwd()) {
  const lower = String(ext || "").trim().toLowerCase();
  if (!lower) return false;
  if (DEFAULT_SOURCE_EXTENSIONS.has(lower)) return true;
  return getSourceExtensions(env, cwd).has(lower);
}

/** Excludes minified bundles (e.g. *.min.js, *.min.css) from the source allowlist */
export function isMinifiedSourceFile(filePath) {
  return /\.min\.(js|mjs|cjs|css)$/i.test(path.basename(filePath || ""));
}

/** Resolves the effective byte cutoff for a file, honoring sourceMaxBytes for non-minified source files */
export function resolveEffectiveMaxReadBytes({ maxReadBytes, absPath, ext, env = process.env, cwd = process.cwd() }) {
  if (maxReadBytes === 0) return 0;
  const sourceMaxBytes = getSourceMaxBytes(env, cwd);
  if (sourceMaxBytes !== null && isSourceCodeExtension(ext, env, cwd) && !isMinifiedSourceFile(absPath)) {
    return Math.max(maxReadBytes, sourceMaxBytes);
  }
  return maxReadBytes;
}

async function withStore(existingStore, fn) {
  if (existingStore) {
    return await fn(existingStore);
  }
  const { ContextModeStore } = await loadStoreModule();
  const store = new ContextModeStore();
  try {
    return await fn(store);
  } finally {
    store.close();
  }
}

/**
 * @param {string|null} [sessionId=null]
 * @param {object|null} [existingStore=null]
 * @returns {Promise<number>}
 */
export async function getMaxAutoIndexBytes(sessionId = null, existingStore = null, cwd = process.cwd()) {
  try {
    return await withStore(existingStore, (store) => store.getMaxAutoIndexBytes(sessionId, cwd));
  } catch {
    const cfg = loadConfig({ cwd, env: process.env, createGlobalIfMissing: false });
    if (cfg.maxAutoIndexBytes !== null && cfg.maxAutoIndexBytes !== undefined) {
      return cfg.maxAutoIndexBytes;
    }
    return computeDefaultAutoIndexBytes(cfg.maxReadBytes);
  }
}

async function isProtectionPaused(sessionId = null, existingStore = null) {
  try {
    return await withStore(existingStore, (store) => store.isPaused(sessionId));
  } catch {
    return false;
  }
}

/**
 * @param {string|null} [sessionId=null]
 * @param {object|null} [existingStore=null]
 * @returns {Promise<number>}
 */
export async function getMaxReadBytes(sessionId = null, existingStore = null, cwd = process.cwd()) {
  try {
    return await withStore(existingStore, (store) => store.getCutoff(sessionId, cwd));
  } catch {
    return loadConfig({ cwd, env: process.env, createGlobalIfMissing: false }).maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  }
}

/**
 * @param {string|null} [sessionId=null]
 * @param {object|null} [existingStore=null]
 * @returns {Promise<string[]>}
 */
export async function getExemptExtensions(sessionId = null, existingStore = null) {
  try {
    return await withStore(existingStore, (store) => store.getExemptExtensions(sessionId));
  } catch {
    return Array.from(BINARY_EXTENSIONS);
  }
}

/**
 * @param {string|null} [sessionId=null]
 * @param {object|null} [existingStore=null]
 * @returns {Promise<string>}
 */
export async function getActiveExemptSummary(sessionId = null, existingStore = null) {
  try {
    return await withStore(existingStore, (store) => store.getExemptSummary(sessionId));
  } catch {
    return "prompt attachments in .user_uploaded/";
  }
}

export function getMaxLineRange(maxReadBytes = DEFAULT_MAX_READ_BYTES, cwd = process.cwd()) {
  const cfg = loadConfig({ cwd, env: process.env, createGlobalIfMissing: false });
  if (cfg.maxLineRange !== null && cfg.maxLineRange !== undefined) {
    return cfg.maxLineRange;
  }
  if (maxReadBytes === 0) return 0;
  if (maxReadBytes <= LINEAR_LINE_RANGE_THRESHOLD) {
    return Math.max(MIN_DYNAMIC_LINE_RANGE, Math.round(maxReadBytes / 40));
  }
  const base = Math.round(LINEAR_LINE_RANGE_THRESHOLD / 40);
  const extra = Math.round(Math.sqrt(maxReadBytes - LINEAR_LINE_RANGE_THRESHOLD) * 1.5);
  return Math.min(MAX_DYNAMIC_LINE_RANGE, base + extra);
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(2)} MB`;
}

export function cleanStringArg(val) {
  if (val === undefined || val === null) return "";
  let str = String(val).trim();
  while (
    (str.startsWith('"') && str.endsWith('"') && str.length >= 2) ||
    (str.startsWith("'") && str.endsWith("'") && str.length >= 2)
  ) {
    str = str.slice(1, -1).trim();
  }
  return str;
}

export function cleanFilePath(val) {
  let p = cleanStringArg(val);
  if (!p) return "";
  // Strip file URI prefix
  if (p.startsWith("file:///")) {
    p = p.slice(8);
  } else if (p.startsWith("file://")) {
    p = p.slice(7);
  }
  try {
    p = decodeURIComponent(p);
  } catch {}
  // Strip trailing line anchor (e.g. #L1-L20)
  p = p.replace(/#L\d+(-L\d+)?$/i, "");
  // Normalize Windows slashes
  return path.normalize(p.trim());
}

export function parseLineArg(val) {
  if (val === undefined || val === null) return null;
  const str = cleanStringArg(val);
  if (!str || str.toLowerCase() === "null" || str.toLowerCase() === "undefined") {
    return null;
  }
  const parsed = parseInt(str, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

const KNOWN_TEXT_EXTENSIONS = new Set([
  // Markdown & Documentation
  ".md", ".markdown", ".mdown", ".mkd", ".rst", ".adoc",
  // Code
  ".cs", ".csx",
  ".js", ".jsx", ".mjs", ".cjs",
  ".ts", ".tsx", ".mts", ".cts",
  ".py", ".pyw",
  ".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".hh",
  ".rs", ".go", ".java", ".kt", ".kts", ".scala",
  ".rb", ".php", ".sh", ".bash", ".ps1", ".psm1", ".psd1",
  ".bat", ".cmd",
  // Web & Config
  ".html", ".htm", ".xhtml", ".css", ".scss", ".sass", ".less",
  ".json", ".jsonc", ".json5",
  ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
  ".sql", ".graphql", ".gql",
  ".diff", ".patch", ".txt", ".text", ".log", ".csv", ".tsv"
]);

const BINARY_EXTENSIONS = new Set([
  // Documents & Office
  ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt",
  // Images
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tiff", ".tif",
  // Audio & Video
  ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac", ".mp4", ".webm", ".mkv", ".avi", ".mov",
  // Archives & Executables
  ".zip", ".tar", ".gz", ".7z", ".rar", ".exe", ".dll", ".so", ".dylib", ".bin",
  // 3D & Models
  ".blend", ".fbx", ".obj", ".gltf", ".glb", ".wasm"
]);

function isUserAttachedFile(filePath, absPath) {
  const normalized = (absPath || filePath || "").replace(/\\/g, "/");
  return (
    normalized.includes("/.user_uploaded/") ||
    normalized.includes("/user_uploaded/") ||
    normalized.includes("/.system_generated/uploads/")
  );
}

function isBinaryFile(absPath, ext) {
  const lowerExt = (ext || "").toLowerCase();
  if (KNOWN_TEXT_EXTENSIONS.has(lowerExt)) {
    return false;
  }
  if (BINARY_EXTENSIONS.has(lowerExt)) {
    return true;
  }
  try {
    const fd = fs.openSync(absPath, "r");
    const buf = Buffer.alloc(512);
    const bytesRead = fs.readSync(fd, buf, 0, 512, 0);
    fs.closeSync(fd);
    if (bytesRead === 0) return false;

    // Check for UTF-16 LE BOM (FF FE) or BE BOM (FE FF)
    if (bytesRead >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
      return false; // Text file with UTF-16 BOM
    }
    // Check for UTF-8 BOM (EF BB BF)
    if (bytesRead >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      return false;
    }

    // Check for PDF magic header (%PDF)
    if (bytesRead >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
      return true;
    }

    // Check for null bytes indicating binary content
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
  } catch {
    // ignore inspection error
  }
  return false;
}

export function resolveSharedSessionId(payload = {}) {
  const explicit =
    payload.rootConversationId ||
    payload.root_conversation_id ||
    payload.parentConversationId ||
    payload.parent_conversation_id ||
    process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID ||
    process.env.ANTIGRAVITY_PARENT_CONVERSATION_ID ||
    process.env.ANTIGRAVITY_CONVERSATION_ID ||
    payload.conversationId ||
    payload.conversation_id ||
    payload.sessionId ||
    payload.session_id;
  if (explicit && String(explicit).trim().length > 0) {
    return String(explicit).trim();
  }
  const wt = path.resolve(payload.cwd || process.cwd());
  const hash = crypto.createHash("sha1").update(wt).digest("hex").slice(0, 12);
  return `unscoped:${hash}`;
}

export function resolveAgentName(payload = {}) {
  return (
    payload.agent ||
    payload.agentName ||
    payload.agent_name ||
    payload.agentType ||
    payload.agent_type ||
    payload.role ||
    (payload.subagent ? "subagent" : "antigravity")
  );
}

async function recordInterception({ sessionId, agent, cwd, toolName, path: targetPath, size, reason, store = null }) {
  try {
    await withStore(store, (activeStore) => {
      activeStore.recordEvent({
        sessionId: sessionId || resolveSharedSessionId({ cwd }),
        worktree: cwd || process.cwd(),
        agent: agent || "antigravity",
        kind: "interception",
        tool: toolName,
        key: "blocked",
        path: targetPath || null,
        ok: 0,
        exitCode: 1,
        bytes: size || 0,
        body: reason,
        sandboxBytes: size || 0,
        returnedBytes: 0
      });
    });
  } catch {
    // Non-blocking: database recording failure must never crash the hook
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      resolve(data);
    });
  });
}

// Kept for backward compatibility
export const UNBOUNDED_COMMAND_PATTERNS = [
  /^\s*(cat|type|Get-Content|gc)\b/i,
  /^\s*git\s+log\b/i,
  /^\s*(curl|wget)\b/i
];

/**
 * Splits a command string on unquoted shell separators (; && || newline) so chained commands
 * like `cd dir && cat huge.log` are inspected segment-by-segment.
 */
function splitShellSegments(commandLine) {
  const segments = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < commandLine.length; i++) {
    const ch = commandLine[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < commandLine.length) {
        current += ch + commandLine[++i];
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if ((ch === "&" && commandLine[i + 1] === "&") || (ch === "|" && commandLine[i + 1] === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function stripQuotedStrings(segment) {
  return segment.replace(/(["'])(?:\\.|(?!\1).)*\1/g, " ");
}

const BOUNDED_PIPE_LIMITER_RE =
  /\|\s*(?:head\b|more\b|(?:Select-Object|select)\s+(?:-[a-zA-Z]+\s+)*(?:-First|-Last)\s+\d+)/i;

function isSafeCommandSegment(segment) {
  if (!segment) return true;
  const unquoted = stripQuotedStrings(segment);

  if (/^\s*git\s+log\b/i.test(segment)) {
    return (
      /(?:^|\s)(?:-n\s+\d+|-\d+\b|--max-count(?:=|\s)\d+)/i.test(segment) ||
      BOUNDED_PIPE_LIMITER_RE.test(segment)
    );
  }

  if (/^\s*(?:[^\s;|&]*[/\\])?(curl(\.exe)?|wget(\.exe)?)\b/i.test(segment)) {
    const writesToFile = /(?:^|\s)(?:-o\s+|-O\b|--output(?:=|\s)|>)/i.test(unquoted);
    return writesToFile || BOUNDED_PIPE_LIMITER_RE.test(segment);
  }

  if (/^\s*(?:[^\s;|&]*[/\\])?(cat|type|Get-Content|gc)(\.exe)?\b/i.test(segment)) {
    return (
      /(-Head|-TotalCount|-First|-Tail)\s+\d+/i.test(segment) ||
      BOUNDED_PIPE_LIMITER_RE.test(segment) ||
      /\|\s*(?:Out-Null|Set-Content|Out-File)\b/i.test(segment) ||
      /(?:^|\s)>\s*[^>]/i.test(unquoted)
    );
  }

  return true;
}

/**
 * Returns true if a run_command string is guaranteed safe without consulting SQLite:
 * either it does not invoke a watched dump command, or every segment carries an explicit limiter/sink.
 */
function isSafeUnwatchedCommand(commandLine) {
  if (!commandLine || typeof commandLine !== "string") {
    return true;
  }
  const cleanCmd = cleanStringArg(commandLine);
  if (!cleanCmd) {
    return true;
  }

  return splitShellSegments(cleanCmd).every(isSafeCommandSegment);
}

/**
 * Zero-SQLite fast-path check executed before dynamically importing lib/store.js.
 * Returns true ONLY when the tool call is provably guaranteed to be allowed under
 * every valid SQLite/Dashboard configuration (including lower 2 KB / 4 KB cutoffs).
 */
export function tryFastPathAllow(payload, env = process.env) {
  const toolCall = payload?.toolCall || {};
  const toolName = toolCall.name || "";
  const args = toolCall.args || {};
  const cwd = payload?.cwd || process.cwd();

  if (toolName !== "read_file" && toolName !== "view_file" && toolName !== "run_command") {
    return true;
  }

  if (toolName === "run_command") {
    const rawCommandLine = args.CommandLine || args.commandLine || args.command || "";
    return isSafeUnwatchedCommand(rawCommandLine);
  }

  // read_file / view_file fast-path
  const rawFilePath = args.Path || args.path || args.filePath || "";
  const filePath = cleanFilePath(rawFilePath);
  if (!filePath) {
    return true;
  }

  const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);

  // User prompt attachments always bypass cutoff
  if (isUserAttachedFile(rawFilePath, absPath)) {
    return true;
  }

  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    // Non-existent or unreadable file: allow tool to report its own error
    return true;
  }

  if (!stat.isFile() || stat.size === 0) {
    return true;
  }

  const ext = path.extname(absPath).toLowerCase();

  // Known or content-detected binary files always bypass cutoff
  if (isBinaryFile(absPath, ext)) {
    return true;
  }

  const cfg = loadConfig({ cwd, env, createGlobalIfMissing: false });

  // Tight line slice: getMaxLineRange(cutoff) is always >= 50 unless maxLineRange overrides it
  const startLine = parseLineArg(args.StartLine ?? args.startLine) ?? 1;
  const endLine = parseLineArg(args.EndLine ?? args.endLine);
  if (endLine !== null) {
    const minPossibleLineRange = cfg.maxLineRange ?? MIN_DYNAMIC_LINE_RANGE;
    if ((endLine - startLine) <= minPossibleLineRange) {
      return true;
    }
  }

  // Configurable source file allowlist: effective limit is at least sourceMaxBytes (excluding minified bundles)
  const sourceMaxBytes = getSourceMaxBytes(env, cwd);
  if (
    sourceMaxBytes !== null &&
    isSourceCodeExtension(ext, env, cwd) &&
    !isMinifiedSourceFile(absPath) &&
    stat.size <= sourceMaxBytes
  ) {
    return true;
  }

  // If the SQLite DB does not exist yet, there cannot be any DB cutoff overrides
  if (!fs.existsSync(resolveDbPath(env))) {
    const fallbackCutoff = cfg.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
    if (fallbackCutoff === 0 || stat.size <= fallbackCutoff) {
      return true;
    }
  }

  return false;
}

/**
 * Dynamically inspects shell commands against active SQLite cutoff and user exemptions
 * without relying on a static hardcoded file extension whitelist.
 * @returns {Promise<{shouldDeny: boolean, reason?: string, size?: number, targetPath?: string}>}
 */
export async function inspectCommand({ commandLine, cwd, sessionId, store = null }) {
  if (isSafeUnwatchedCommand(commandLine)) {
    return { shouldDeny: false };
  }

  const cleanCmd = cleanStringArg(commandLine);
  const { ContextModeStore, resolveFilePath } = await loadStoreModule();
  const ownsStore = !store;
  let activeStore = store;
  if (ownsStore) {
    try {
      activeStore = new ContextModeStore();
    } catch {
      activeStore = null;
    }
  }

  try {
    const maxReadBytes = await getMaxReadBytes(sessionId, activeStore, cwd);
    const maxLineRange = getMaxLineRange(maxReadBytes, cwd);
    const exemptExtensions = await getExemptExtensions(sessionId, activeStore);

    for (const seg of splitShellSegments(cleanCmd)) {
      if (isSafeCommandSegment(seg)) {
        continue;
      }

      // 1. Git log without count limiter
      if (/^\s*git\s+log\b/i.test(seg)) {
        return {
          shouldDeny: true,
          reason:
            `[context-mode protection] 'git log' without a count limiter risks dumping thousands of commits into context. ` +
            `Please specify a count (e.g. 'git log -n 10') or run inside 'ctx_execute'.`,
          size: 32768,
          targetPath: "git log"
        };
      }

      // 2. Direct curl / wget to stdout without file destination or limiter
      if (/^\s*(?:[^\s;|&]*[/\\])?(curl(\.exe)?|wget(\.exe)?)\b/i.test(seg)) {
        // Allow if downloading a file with an exempt extension (e.g. images, media, office docs)
        const urlMatch = seg.match(/https?:\/\/[^\s"']+/i);
        if (urlMatch) {
          try {
            const parsedUrl = new URL(urlMatch[0]);
            const ext = path.extname(parsedUrl.pathname).toLowerCase();
            if (ext && exemptExtensions.includes(ext)) {
              continue;
            }
          } catch {}
        }

        return {
          shouldDeny: true,
          reason:
            `[context-mode protection] Direct curl/wget download to stdout risks flooding the context window. ` +
            `Please use 'ctx_execute', save to disk ('-o <file>'), or limit output (e.g. '| head -n <lines>').`,
          size: 32768,
          targetPath: urlMatch ? urlMatch[0] : seg
        };
      }

      // 3. Raw file dump utilities (cat, type, Get-Content, gc)
      const printMatch = seg.match(/^\s*(?:[^\s;|&]*[/\\])?(cat|type|Get-Content|gc)(\.exe)?\b/i);
      if (printMatch) {
        // Extract target argument
        const argMatch = seg.match(/(?:[^\s;|&]*[/\\])?(?:cat|type|Get-Content|gc)(?:\.exe)?(?:\s+(?:-Path|-LiteralPath))?\s+["']?([^"'\r\n;|]+)["']?/i);
        const rawTarget = argMatch && argMatch[1] ? argMatch[1].trim() : "";

        // Wildcard dump (e.g. cat *.log, Get-Content *)
        if (rawTarget.includes("*") || rawTarget.includes("?")) {
          return {
            shouldDeny: true,
            reason:
              `[context-mode protection] Wildcard file dump ('${rawTarget}') risks flooding the context window. ` +
              `Please use 'ctx_execute' or limit output to only the needed lines (<= ${maxLineRange} lines, e.g. '| Select-Object -First <lines>').`,
            size: 32768,
            targetPath: rawTarget
          };
        }

        if (rawTarget) {
          const cleanTarget = cleanFilePath(rawTarget);
          const absPath = path.isAbsolute(cleanTarget) ? cleanTarget : path.resolve(cwd, cleanTarget);

          try {
            if (fs.existsSync(absPath)) {
              const ext = path.extname(absPath).toLowerCase();
              // Dynamic exemption check from SQLite/Dashboard configuration
              if (ext && exemptExtensions.includes(ext)) {
                continue;
              }

              const stat = fs.statSync(absPath);
              const effectiveMaxReadBytes = resolveEffectiveMaxReadBytes({ maxReadBytes, absPath, ext });
              const effectiveMaxLineRange = getMaxLineRange(effectiveMaxReadBytes);

              // Dynamic cutoff check against active setting (including CONTEXT_MODE_SOURCE_MAX_BYTES)
              if (effectiveMaxReadBytes > 0 && stat.size > effectiveMaxReadBytes) {
                const maxAutoIndexBytes = await getMaxAutoIndexBytes(sessionId, activeStore);
                const targetPath = resolveFilePath(absPath, cwd) || cleanTarget;

                let isAutoIndexed = false;
                if (maxAutoIndexBytes > 0 && stat.size <= maxAutoIndexBytes && activeStore) {
                  try {
                    const content = fs.readFileSync(absPath, "utf8");
                    activeStore.indexContent({
                      sessionId,
                      worktree: cwd,
                      agent: "antigravity",
                      kind: "file",
                      label: targetPath,
                      path: targetPath,
                      content,
                      mtime: Math.round(stat.mtimeMs)
                    });
                    isAutoIndexed = true;
                  } catch {}
                }

                let reason = "";
                if (isAutoIndexed) {
                  reason =
                    `[context-mode protection: auto-indexed] Command attempts an un-paged dump of '${cleanTarget}' (${formatBytes(stat.size)}), ` +
                    `exceeding the active ${formatBytes(effectiveMaxReadBytes)} context limit. ` +
                    `The file has been automatically indexed into Context Mode. ` +
                    `Query it with 'ctx_search(queries: [...], path: "${targetPath}")' or limit output to only needed lines (<= ${effectiveMaxLineRange} lines, e.g. -Head <lines> or '| Select-Object -First <lines>').`;
                } else {
                  reason =
                    `[context-mode protection] Command attempts an un-paged dump of '${cleanTarget}' (${formatBytes(stat.size)}), ` +
                    `exceeding the active ${formatBytes(effectiveMaxReadBytes)} context limit. ` +
                    `Please use 'ctx_execute' or limit output to only needed lines (<= ${effectiveMaxLineRange} lines, e.g. -Head <lines> or '| Select-Object -First <lines>').`;
                }

                return {
                  shouldDeny: true,
                  reason,
                  size: stat.size,
                  targetPath
                };
              }

              // File is small and within cutoff
              continue;
            }
          } catch {}

          // If file doesn't exist on disk or path cannot be resolved, block unpaged dump defensively
          return {
            shouldDeny: true,
            reason:
              `[context-mode protection] Command matches an un-paged file dump ('${rawTarget}') that could flood the context window. ` +
              `Please use 'ctx_execute' or limit output to only needed lines (<= ${maxLineRange} lines, e.g. '| Select-Object -First <lines>' or '| head -n <lines>').`,
            size: 32768,
            targetPath: cleanTarget || rawTarget
          };
        }
      }
    }

    return { shouldDeny: false };
  } finally {
    if (ownsStore && activeStore) {
      try {
        activeStore.close();
      } catch {}
    }
  }
}

async function main() {
  const rawInput = await readStdin();
  if (!rawInput.trim()) {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
    return;
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
    return;
  }

  // Fast-path: exit immediately without loading lib/store.js, lib/chunker.js, or node:sqlite
  if (tryFastPathAllow(payload)) {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
    return;
  }

  const toolCall = payload.toolCall || {};
  const toolName = toolCall.name || "";
  const args = toolCall.args || {};
  const cwd = payload.cwd || process.cwd();
  const sessionId = resolveSharedSessionId(payload);
  const agentName = resolveAgentName(payload);

  const { ContextModeStore, resolveFilePath } = await loadStoreModule();
  let store = null;
  try {
    store = new ContextModeStore({ cwd });
  } catch {
    store = null;
  }

  try {
    // If Context Mode protection is paused, allow all tool calls through without interception
    if (await isProtectionPaused(sessionId, store)) {
      process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
      return;
    }

    // 1. Guard read_file / view_file
    if (toolName === "read_file" || toolName === "view_file") {
      const rawFilePath = args.Path || args.path || args.filePath || "";
      const filePath = cleanFilePath(rawFilePath);
      const startLine = parseLineArg(args.StartLine ?? args.startLine) ?? 1;
      const endLine = parseLineArg(args.EndLine ?? args.endLine);
      const maxReadBytes = await getMaxReadBytes(sessionId, store, cwd);

      if (filePath) {
        const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
        try {
          if (fs.existsSync(absPath)) {
            const ext = path.extname(absPath).toLowerCase();
            const isUserAttachment = isUserAttachedFile(rawFilePath, absPath);
            const exemptExtensions = await getExemptExtensions(sessionId, store);
            const isExemptExt = exemptExtensions.includes(ext);
            const isBinary = isBinaryFile(absPath, ext);

            // Prompt attachments (drag-and-drop / user-uploaded), exempt extensions, or binary files bypass cutoff
            if (isUserAttachment || isExemptExt || isBinary) {
              process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
              return;
            }

            const stat = fs.statSync(absPath);
            const effectiveMaxReadBytes = resolveEffectiveMaxReadBytes({ maxReadBytes, absPath, ext, cwd });
            const effectiveMaxLineRange = getMaxLineRange(effectiveMaxReadBytes, cwd);

            const isLargeFile = effectiveMaxReadBytes > 0 && stat.size > effectiveMaxReadBytes;
            const isWideRange =
              effectiveMaxLineRange > 0 &&
              (endLine === null || (endLine - startLine) > effectiveMaxLineRange);

            if (isLargeFile && isWideRange) {
              const lineInstruction =
                effectiveMaxLineRange > 0
                  ? ` or read only the needed lines with StartLine/EndLine (<= ${effectiveMaxLineRange} lines).`
                  : "";
              const maxAutoIndexBytes = await getMaxAutoIndexBytes(sessionId, store, cwd);
              const targetPath = resolveFilePath(absPath, cwd) || filePath;

              let isAutoIndexed = false;
              if (maxAutoIndexBytes > 0 && stat.size <= maxAutoIndexBytes && store) {
                try {
                  const content = fs.readFileSync(absPath, "utf8");
                  store.indexContent({
                    sessionId,
                    worktree: cwd,
                    agent: agentName,
                    kind: "file",
                    label: targetPath,
                    path: targetPath,
                    content,
                    mtime: Math.round(stat.mtimeMs)
                  });
                  isAutoIndexed = true;
                } catch {}
              }

              let reason = "";
              if (isAutoIndexed) {
                reason =
                  `[context-mode protection: auto-indexed] File '${targetPath}' (${formatBytes(stat.size)}) ` +
                  `exceeded the active ${formatBytes(effectiveMaxReadBytes)} context limit. ` +
                  `The file has been automatically indexed into Context Mode. ` +
                  `Query it immediately using 'ctx_search(queries: [...], path: "${targetPath}")'${lineInstruction}`;
              } else {
                const ceilingNote = maxAutoIndexBytes > 0 && stat.size > maxAutoIndexBytes
                  ? ` and the ${formatBytes(maxAutoIndexBytes)} auto-indexing ceiling`
                  : "";
                reason =
                  `[context-mode protection] File is ${formatBytes(stat.size)}, exceeding the active ${formatBytes(effectiveMaxReadBytes)} context limit${ceilingNote}. ` +
                  `Please use 'ctx_execute'${lineInstruction}`;
              }

              // Record interception event in SQLite store so dashboard telemetry updates immediately
              await recordInterception({
                sessionId,
                agent: agentName,
                cwd,
                toolName,
                path: targetPath,
                size: stat.size,
                reason,
                store
              });

              process.stdout.write(
                JSON.stringify({
                  decision: "deny",
                  reason
                }) + "\n"
              );
              return;
            }
          }
        } catch {
          // ignore stat error, allow tool to report error
        }
      }
    }

    // 2. Guard run_command
    if (toolName === "run_command") {
      const rawCommandLine = args.CommandLine || args.commandLine || args.command || "";
      const inspection = await inspectCommand({
        commandLine: rawCommandLine,
        cwd,
        sessionId,
        store
      });

      if (inspection.shouldDeny) {
        await recordInterception({
          sessionId,
          agent: agentName,
          cwd,
          toolName,
          path: inspection.targetPath || cleanStringArg(rawCommandLine),
          size: inspection.size || 32768,
          reason: inspection.reason,
          store
        });

        process.stdout.write(
          JSON.stringify({
            decision: "deny",
            reason: inspection.reason
          }) + "\n"
        );
        return;
      }
    }

    // Default allow
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
  } finally {
    if (store) {
      try {
        store.close();
      } catch {}
    }
  }
}

const isMain = Boolean(
  process.argv[1] &&
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase() ===
      path.resolve(process.argv[1]).toLowerCase()
);

if (isMain) {
  main().catch(() => {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
    process.exit(0);
  });
}
