import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MIN_DEFAULT_AUTO_INDEX_BYTES = 250 * 1024; // 256,000 bytes (250 KB)
export const MAX_DEFAULT_AUTO_INDEX_BYTES = 2 * 1024 * 1024; // 2,097,152 bytes (2 MB)
export const MIN_DEFAULT_SCAN_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_DEFAULT_SCAN_BYTES = 10 * 1024 * 1024; // 10 MB
export const MIN_PREVIEW_LIMIT_BYTES = 1024; // 1 KB
export const DEFAULT_PREVIEW_LIMIT_BYTES = 4096; // 4 KB (0.5x default 8 KB cutoff)
export const MAX_PREVIEW_LIMIT_BYTES = 16384; // 16 KB max inline preview cap

export const DEFAULT_IGNORED_DIRS = Object.freeze([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
  "logs",
  "log",
  "tmp",
  "temp",
  "scratch",
  "vendor",
  "third_party",
  "third-party",
  "packages",
  "library",
  "libs",
  ".artifacts"
]);

export const DEFAULT_CONFIG = Object.freeze({
  maxReadBytes: 8192,
  maxLineRange: null,
  maxOutputPreviewBytes: null,
  sourceMaxBytes: null,
  sourceExtensions: [],
  maxAutoIndexBytes: null,
  maxScanBytes: null,
  defaultScanDepth: 2,
  maxSubdirScanDepth: 5,
  skipDotDirectories: true,
  respectGitignore: true,
  ignoredDirs: [...DEFAULT_IGNORED_DIRS],
  maxDatabaseSizeMB: 500,
  maxIndexedFileAgeDays: 30,
  maxCommandOutputAgeDays: 60,
  maxEventAgeDays: 60,
  defaultSearchScope: "worktree"
});

/** Compute default auto-index file ceiling: 5x active read cutoff, clamped to [250 KB, 2 MB] */
export function computeDefaultAutoIndexBytes(cutoffBytes) {
  const cutoff = Number.isFinite(cutoffBytes) && cutoffBytes > 0 ? cutoffBytes : 0;
  return Math.min(MAX_DEFAULT_AUTO_INDEX_BYTES, Math.max(MIN_DEFAULT_AUTO_INDEX_BYTES, cutoff * 5));
}

/** Compute default pre-index scan byte cap: 250x active read cutoff, clamped to [2 MB, 10 MB] */
export function computeDefaultScanBytes(cutoffBytes) {
  const cutoff = Number.isFinite(cutoffBytes) && cutoffBytes > 0 ? cutoffBytes : 0;
  return Math.min(MAX_DEFAULT_SCAN_BYTES, Math.max(MIN_DEFAULT_SCAN_BYTES, cutoff * 250));
}

/** Compute inline output preview cap: 0.5x active read cutoff, clamped to [1 KB, 16 KB] */
export function computePreviewLimitBytes(cutoffBytes, overrideBytes = null) {
  if (Number.isSafeInteger(overrideBytes) && overrideBytes > 0) {
    return overrideBytes;
  }
  if (!Number.isFinite(cutoffBytes) || cutoffBytes <= 0) {
    return DEFAULT_PREVIEW_LIMIT_BYTES;
  }
  return Math.min(MAX_PREVIEW_LIMIT_BYTES, Math.max(MIN_PREVIEW_LIMIT_BYTES, Math.floor(cutoffBytes / 2)));
}

function parseNonNegativeInt(val) {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "number") {
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  const trimmed = String(val).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parsePositiveInt(val) {
  const parsed = parseNonNegativeInt(val);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function parseOptionalBool(val) {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return null;
}

function normalizeExtensions(input) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().toLowerCase();
    if (!cleaned) continue;
    const ext = cleaned.startsWith(".") ? cleaned : `.${cleaned}`;
    if (ext.length > 1 && !seen.has(ext)) {
      seen.add(ext);
      out.push(ext);
    }
  }
  return out;
}

function normalizeDirNames(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  const seen = new Set();
  for (const item of input) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().toLowerCase();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

/** Resolve global context-mode.json path (colocated with DB when custom dbPath or CONTEXT_MODE_DB_PATH is set) */
export function resolveGlobalConfigPath(env = process.env, dbPath = null) {
  if (env.CONTEXT_MODE_CONFIG_PATH && env.CONTEXT_MODE_CONFIG_PATH.trim()) {
    return path.resolve(env.CONTEXT_MODE_CONFIG_PATH.trim());
  }
  if (dbPath && typeof dbPath === "string" && dbPath.trim()) {
    return path.join(path.dirname(path.resolve(dbPath.trim())), "context-mode.json");
  }
  if (env.CONTEXT_MODE_DB_PATH && env.CONTEXT_MODE_DB_PATH.trim()) {
    return path.join(path.dirname(path.resolve(env.CONTEXT_MODE_DB_PATH.trim())), "context-mode.json");
  }
  return path.join(os.homedir(), ".context-mode", "context-mode.json");
}

/** Resolve per-project .agents/context-mode.json path */
export function resolveProjectConfigPath(cwd = process.cwd()) {
  if (!cwd || typeof cwd !== "string") return null;
  return path.join(path.resolve(cwd), ".agents", "context-mode.json");
}

function readJsonObject(filePath) {
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore malformed or unreadable optional config files
  }
  return null;
}

/** Create global context-mode.json with documented defaults if it does not yet exist */
export function ensureGlobalConfigFile(globalPath) {
  if (!globalPath) return false;
  try {
    if (fs.existsSync(globalPath)) return true;
    fs.mkdirSync(path.dirname(globalPath), { recursive: true });
    fs.writeFileSync(globalPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n", {
      encoding: "utf8",
      flag: "wx"
    });
    return true;
  } catch {
    return fs.existsSync(globalPath);
  }
}

function applyConfigLayer(target, layer) {
  if (!layer || typeof layer !== "object") return;

  const nonNegIntFields = [
    "maxReadBytes",
    "maxAutoIndexBytes",
    "maxScanBytes",
    "defaultScanDepth",
    "maxSubdirScanDepth",
    "maxDatabaseSizeMB",
    "maxIndexedFileAgeDays",
    "maxCommandOutputAgeDays",
    "maxEventAgeDays"
  ];
  for (const field of nonNegIntFields) {
    if (Object.hasOwn(layer, field)) {
      if (layer[field] === null) {
        target[field] = null;
      } else {
        const parsed = parseNonNegativeInt(layer[field]);
        if (parsed !== null) target[field] = parsed;
      }
    }
  }

  for (const posField of ["maxLineRange", "maxOutputPreviewBytes", "sourceMaxBytes"]) {
    if (Object.hasOwn(layer, posField)) {
      if (layer[posField] === null) {
        target[posField] = null;
      } else {
        const parsed = parsePositiveInt(layer[posField]);
        if (parsed !== null) target[posField] = parsed;
      }
    }
  }

  for (const boolField of ["skipDotDirectories", "respectGitignore"]) {
    if (Object.hasOwn(layer, boolField)) {
      const b = parseOptionalBool(layer[boolField]);
      if (b !== null) target[boolField] = b;
    }
  }

  if (Object.hasOwn(layer, "sourceExtensions")) {
    target.sourceExtensions = normalizeExtensions(layer.sourceExtensions);
  }

  if (Object.hasOwn(layer, "ignoredDirs")) {
    const dirs = normalizeDirNames(layer.ignoredDirs);
    if (dirs !== null) target.ignoredDirs = dirs;
  }

  if (Object.hasOwn(layer, "defaultSearchScope") && typeof layer.defaultSearchScope === "string") {
    const s = layer.defaultSearchScope.trim().toLowerCase();
    if (s === "worktree" || s === "session" || s === "all") {
      target.defaultSearchScope = s;
    }
  }
}

/**
 * Load effective configuration following precedence:
 * built-in defaults < global context-mode.json < per-project .agents/context-mode.json < environment variables.
 */
export function loadConfig({ cwd = process.cwd(), env = process.env, dbPath = null, createGlobalIfMissing = false } = {}) {
  const effective = {
    ...DEFAULT_CONFIG,
    sourceExtensions: [...DEFAULT_CONFIG.sourceExtensions],
    ignoredDirs: [...DEFAULT_CONFIG.ignoredDirs]
  };

  const globalPath = resolveGlobalConfigPath(env, dbPath);
  if (createGlobalIfMissing) {
    ensureGlobalConfigFile(globalPath);
  }
  const globalLayer = readJsonObject(globalPath);
  applyConfigLayer(effective, globalLayer);

  const projectPath = resolveProjectConfigPath(cwd);
  const projectLayer = readJsonObject(projectPath);
  applyConfigLayer(effective, projectLayer);

  // Environment variable overrides (highest static precedence before SQLite session/dashboard overrides)
  const envIntMappings = [
    ["CONTEXT_MODE_MAX_READ_BYTES", "maxReadBytes"],
    ["CONTEXT_MODE_MAX_AUTO_INDEX_BYTES", "maxAutoIndexBytes"],
    ["CONTEXT_MODE_MAX_SCAN_BYTES", "maxScanBytes"],
    ["CONTEXT_MODE_MAX_DATABASE_SIZE_MB", "maxDatabaseSizeMB"],
    ["CONTEXT_MODE_MAX_INDEXED_FILE_AGE_DAYS", "maxIndexedFileAgeDays"],
    ["CONTEXT_MODE_MAX_COMMAND_OUTPUT_AGE_DAYS", "maxCommandOutputAgeDays"],
    ["CONTEXT_MODE_MAX_EVENT_AGE_DAYS", "maxEventAgeDays"],
    ["CONTEXT_MODE_DEFAULT_SCAN_DEPTH", "defaultScanDepth"],
    ["CONTEXT_MODE_MAX_SUBDIR_SCAN_DEPTH", "maxSubdirScanDepth"]
  ];
  for (const [envKey, prop] of envIntMappings) {
    const parsed = parseNonNegativeInt(env[envKey]);
    if (parsed !== null) {
      effective[prop] = parsed;
    }
  }

  const envPreviewCap = parsePositiveInt(env.CONTEXT_MODE_MAX_OUTPUT_BYTES);
  if (envPreviewCap !== null) effective.maxOutputPreviewBytes = envPreviewCap;

  const envLineRange = parsePositiveInt(env.CONTEXT_MODE_MAX_LINE_RANGE);
  if (envLineRange !== null) effective.maxLineRange = envLineRange;

  const envSourceMax = parsePositiveInt(env.CONTEXT_MODE_SOURCE_MAX_BYTES);
  if (envSourceMax !== null) effective.sourceMaxBytes = envSourceMax;

  if (env.CONTEXT_MODE_SOURCE_EXTENSIONS) {
    const merged = new Set([...effective.sourceExtensions, ...normalizeExtensions(env.CONTEXT_MODE_SOURCE_EXTENSIONS)]);
    effective.sourceExtensions = Array.from(merged);
  }

  const envSkipDot = parseOptionalBool(env.CONTEXT_MODE_SKIP_DOT_DIRECTORIES);
  if (envSkipDot !== null) effective.skipDotDirectories = envSkipDot;

  const envRespectGitignore = parseOptionalBool(env.CONTEXT_MODE_RESPECT_GITIGNORE);
  if (envRespectGitignore !== null) effective.respectGitignore = envRespectGitignore;

  if (env.CONTEXT_MODE_DEFAULT_SEARCH_SCOPE) {
    const s = String(env.CONTEXT_MODE_DEFAULT_SEARCH_SCOPE).trim().toLowerCase();
    if (s === "worktree" || s === "session" || s === "all") {
      effective.defaultSearchScope = s;
    }
  }

  return {
    ...effective,
    _sources: {
      globalPath,
      projectPath,
      globalLoaded: Boolean(globalLayer),
      projectLoaded: Boolean(projectLayer)
    }
  };
}
