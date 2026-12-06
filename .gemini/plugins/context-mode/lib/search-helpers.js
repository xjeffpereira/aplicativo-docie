import fs from "node:fs";
import path from "node:path";

export const EXTERNAL_WORKTREE = "__external__";

function uppercaseWindowsDrive(p) {
  return p.replace(/^([a-z]):\//, (_, drive) => `${drive.toUpperCase()}:/`);
}

/** Normalize a project worktree path consistently across Windows/POSIX */
export function normalizeWorktree(cwd = process.cwd()) {
  const raw = cwd && typeof cwd === "string" ? cwd : process.cwd();
  let norm = uppercaseWindowsDrive(path.resolve(raw).replace(/\\/g, "/"));
  if (norm.length > 1 && !/^[A-Za-z]:\/$/.test(norm)) {
    norm = norm.replace(/\/+$/, "");
  }
  return norm;
}

/** Resolve intuitive file path: workspace-relative when inside project, normalized absolute when outside */
export function resolveFilePath(filePath, cwd = process.cwd()) {
  if (!filePath || typeof filePath !== "string") return null;
  const normCwd = path.resolve(cwd || process.cwd());
  const absPath = path.isAbsolute(filePath) ? path.normalize(filePath) : path.resolve(normCwd, filePath);

  const rel = path.relative(normCwd, absPath);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, "/");
  }
  return uppercaseWindowsDrive(absPath.replace(/\\/g, "/"));
}

/** Check whether a resolved target path lies outside the active worktree */
export function isOutsideWorktree(filePath, cwd = process.cwd()) {
  if (!filePath || typeof filePath !== "string") return false;
  const normCwd = path.resolve(cwd || process.cwd());
  const absPath = path.isAbsolute(filePath) ? path.normalize(filePath) : path.resolve(normCwd, filePath);
  const rel = path.relative(normCwd, absPath);
  return rel.startsWith("..") || path.isAbsolute(rel);
}

/** Sanitize an input query string for safe Porter FTS5 queries */
export function sanitizeFtsQuery(query) {
  if (!query || typeof query !== "string") return "";
  const cleaned = query.trim().replace(/[\x00-\x1f]/g, " ");
  const tokens = cleaned.match(/[a-zA-Z0-9_\u0080-\uffff]+/g);
  if (!tokens || tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" ");
}

/** Sanitize query specifically for trigram index (tokens must have >= 3 chars) */
export function sanitizeTrigramQuery(query) {
  if (!query || typeof query !== "string") return "";
  const tokens = query.match(/[a-zA-Z0-9_\u0080-\uffff]{3,}/g);
  if (!tokens || tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" ");
}

/** Return true if absDir is the project root or a filesystem/drive root */
export function isRootLikeDirectory(absDir, normCwd) {
  const resolvedDir = normalizeWorktree(absDir);
  const resolvedCwd = normalizeWorktree(normCwd);
  if (resolvedDir === resolvedCwd) return true;
  const parsedRoot = normalizeWorktree(path.parse(path.resolve(absDir)).root);
  return resolvedDir === parsedRoot;
}

function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function parseGitignoreFile(gitignorePath, baseRel = "") {
  let raw = "";
  try {
    if (!fs.existsSync(gitignorePath)) return [];
    raw = fs.readFileSync(gitignorePath, "utf8");
  } catch {
    return [];
  }

  const rules = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    let negated = false;
    let pat = trimmed;
    if (pat.startsWith("!")) {
      negated = true;
      pat = pat.slice(1).trim();
    }
    if (!pat) continue;

    const dirOnly = pat.endsWith("/");
    if (dirOnly) pat = pat.slice(0, -1);

    const anchored = pat.startsWith("/");
    if (anchored) pat = pat.slice(1);
    if (!pat) continue;

    const hasSlash = pat.includes("/");
    const regexBody = globToRegExp(pat);
    const prefix = baseRel ? `${globToRegExp(baseRel)}/` : "";

    let re;
    if (anchored || hasSlash) {
      re = new RegExp(`^${prefix}${regexBody}(?:/.*)?$`);
    } else {
      re = new RegExp(`^${prefix}(?:.*/)?${regexBody}(?:/.*)?$`);
    }
    rules.push({ negated, dirOnly, re });
  }
  return rules;
}

/**
 * Scan a directory recursively up to maxDepth, respecting dot-directory, ignored-dir,
 * and .gitignore rules (explicitly passed root directory is never skipped by name).
 */
export function scanDirectoryCandidates(
  absDir,
  {
    maxDepth = 2,
    skipDotDirectories = true,
    respectGitignore = true,
    gitignoreRoot = null,
    ignoredDirs = [],
    exemptExtensions = [],
    maxFileBytes = 0
  } = {}
) {
  const ignoredSet = new Set((ignoredDirs || []).map((d) => String(d).toLowerCase()));
  const exemptSet = new Set((exemptExtensions || []).map((e) => String(e).toLowerCase()));
  const candidates = [];
  const skippedDirs = [];
  const skippedDotOrIgnored = [];

  const rootForGitignore = gitignoreRoot ? path.resolve(gitignoreRoot) : path.resolve(absDir);
  const absResolved = path.resolve(absDir);
  const absRelFromGitRoot = path.relative(rootForGitignore, absResolved).replace(/\\/g, "/");
  const isInsideGitRoot = !absRelFromGitRoot.startsWith("..") && !path.isAbsolute(absRelFromGitRoot);

  // Pre-load root .gitignore rules, dropping directory rules that already match the explicitly targeted absDir
  let rootRules = [];
  if (respectGitignore && isInsideGitRoot) {
    rootRules = parseGitignoreFile(path.join(rootForGitignore, ".gitignore"), "");
    if (absRelFromGitRoot && absRelFromGitRoot !== ".") {
      rootRules = rootRules.filter((r) => !( !r.negated && r.re.test(absRelFromGitRoot) ));
    }
  }

  const isGitIgnored = (rules, relFromGitRoot, isDir) => {
    if (!respectGitignore || rules.length === 0) return false;
    let ignored = false;
    for (const r of rules) {
      if (r.dirOnly && !isDir) continue;
      if (r.re.test(relFromGitRoot)) {
        ignored = !r.negated;
      }
    }
    return ignored;
  };

  const scan = (dir, depth = 0, activeRules = rootRules) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    let dirRules = activeRules;
    if (respectGitignore && isInsideGitRoot && path.resolve(dir) !== rootForGitignore) {
      const dirRel = path.relative(rootForGitignore, dir).replace(/\\/g, "/");
      const localRules = parseGitignoreFile(path.join(dir, ".gitignore"), dirRel === "." ? "" : dirRel);
      if (localRules.length > 0) {
        dirRules = [...activeRules, ...localRules];
      }
    }

    for (const ent of entries) {
      const lowerName = ent.name.toLowerCase();
      const full = path.join(dir, ent.name);
      const relFromScan = path.relative(absDir, full).replace(/\\/g, "/") || ent.name;
      const relFromGitRoot = isInsideGitRoot ? (path.relative(rootForGitignore, full).replace(/\\/g, "/") || ent.name) : relFromScan;

      if (ent.isDirectory()) {
        if (
          (skipDotDirectories && ent.name.startsWith(".")) ||
          ignoredSet.has(lowerName) ||
          isGitIgnored(dirRules, relFromGitRoot, true)
        ) {
          skippedDotOrIgnored.push(relFromScan);
          continue;
        }
        if (depth >= maxDepth) {
          skippedDirs.push(relFromScan);
          continue;
        }
        scan(full, depth + 1, dirRules);
      } else if (ent.isFile()) {
        if (skipDotDirectories && ent.name.startsWith(".")) {
          continue;
        }
        if (ent.name !== ".gitignore" && isGitIgnored(dirRules, relFromGitRoot, false)) {
          continue;
        }
        const ext = path.extname(ent.name).toLowerCase();
        if (exemptSet.has(ext)) {
          continue;
        }
        try {
          const fStat = fs.statSync(full);
          if (maxFileBytes > 0 && fStat.size > maxFileBytes) {
            continue;
          }
          const topSubdir = relFromScan.includes("/") ? relFromScan.split("/")[0] : ".";
          candidates.push({
            fullPath: full,
            size: fStat.size,
            mtime: Math.round(fStat.mtimeMs),
            topSubdir
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  };

  scan(absDir, 0, rootRules);
  return { candidates, skippedDirs, skippedDotOrIgnored };
}

/**
 * Build a unified SQL WHERE fragment and bind parameters shared identically
 * between Porter (`chunks`) and Trigram (`chunks_tri`) FTS5 queries.
 */
export function buildSearchFilterClause({ indexedTargets = [], scope = "worktree", sessionId = null, worktree = null }) {
  const normWt = worktree ? normalizeWorktree(worktree) : null;

  if (indexedTargets.length > 0) {
    const branches = [];
    const params = [];

    for (const target of indexedTargets) {
      if (!target) continue;
      const targetWt = target.worktree || (target.isExternal ? EXTERNAL_WORKTREE : normWt);

      if (target.isUrl) {
        if (targetWt) {
          branches.push("(worktree = ? AND path = ?)");
          params.push(targetWt, target.path);
        } else {
          branches.push("path = ?");
          params.push(target.path);
        }
      } else if (target.isDir) {
        if (target.path === "" && !target.isExternal) {
          if (targetWt) {
            branches.push("(worktree = ? AND path NOT LIKE '%://%' AND path NOT LIKE '/%' AND path NOT LIKE '_:/%')");
            params.push(targetWt);
          } else {
            branches.push("(path NOT LIKE '%://%' AND path NOT LIKE '/%' AND path NOT LIKE '_:/%')");
          }
        } else if (targetWt) {
          branches.push("(worktree = ? AND path LIKE ?)");
          params.push(targetWt, `${target.path}%`);
        } else {
          branches.push("path LIKE ?");
          params.push(`${target.path}%`);
        }
      } else if (targetWt) {
        branches.push("(worktree = ? AND path = ?)");
        params.push(targetWt, target.path);
      } else {
        branches.push("path = ?");
        params.push(target.path);
      }
    }

    if (branches.length === 0) {
      return { clause: "", params: [] };
    }
    return {
      clause: branches.length === 1 ? ` AND ${branches[0]}` : ` AND (${branches.join(" OR ")})`,
      params
    };
  }

  // Pathless search scoping
  if (scope === "all") {
    return { clause: "", params: [] };
  }

  if (scope === "session") {
    if (sessionId && normWt) {
      return { clause: " AND session_id = ? AND worktree = ?", params: [sessionId, normWt] };
    }
    if (sessionId) {
      return { clause: " AND session_id = ?", params: [sessionId] };
    }
  }

  // Default: "worktree"
  if (normWt) {
    return { clause: " AND worktree = ?", params: [normWt] };
  }
  return { clause: "", params: [] };
}
