import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { executeCode, runProcess } from "./executor.js";
import { computePreviewLimitBytes } from "./config.js";
import { SNIPPET_MAX_BYTES, resolveFilePath } from "./store.js";

/** Fetch URL text content */
function fetchUrlText(urlStr, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    try {
      const parsed = new URL(urlStr);
      const client = parsed.protocol === "https:" ? https : http;
      const req = client.get(parsed, { timeout: timeoutMs }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return fetchUrlText(res.headers.location, timeoutMs).then(resolve, reject);
        }
        if (res.statusCode && res.statusCode >= 400) {
          return reject(new Error(`HTTP ${res.statusCode} ${res.statusMessage}`));
        }
        const chunks = [];
        let total = 0;
        res.on("data", (c) => {
          total += c.byteLength;
          if (total <= 10 * 1024 * 1024) {
            chunks.push(c);
          }
        });
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      });
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Request timed out"));
      });
    } catch (e) {
      reject(e);
    }
  });
}

/** Render helper for ASCII bar chart */
function renderBar(ratio, width = 28) {
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)));
  const empty = width - filled;
  return `[${"=".repeat(filled)}${" ".repeat(empty)}]`;
}

/** Format size nicely */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Build tools registry bound to store and active context */
export function createTools({
  store,
  getCwd = () => process.cwd(),
  getSessionId = () => "ephemeral",
  hasHostSessionId = () => true
}) {
  return {
    // 1. ctx_execute
    async ctx_execute({ language = "shell", code = "", file = "", args = [], intent = "" } = {}) {
      const startTime = Date.now();
      const cwd = getCwd();
      const sessionId = getSessionId();

      const result = await executeCode({
        language,
        code,
        file,
        args,
        cwd
      });

      const elapsedMs = Date.now() - startTime;
      const fullOutput = (result.stdout ? result.stdout : "") + (result.stderr ? "\n" + result.stderr : "");
      const fullBytes = Buffer.byteLength(fullOutput, "utf8");

      let outputPath = null;
      if (fullBytes > 0) {
        outputPath = file ? `${file}.output.log` : `ctx_execute_${Date.now()}.log`;
        const indexed = store.indexContent({
          sessionId,
          worktree: cwd,
          agent: "antigravity",
          kind: "execution",
          label: intent || `${language} script (${elapsedMs}ms)`,
          path: outputPath,
          content: fullOutput
        });
        outputPath = indexed.path;
      }

      const cutoffBytes = store.getCutoff(sessionId, cwd);
      const cfg = store.getConfig(cwd);
      const previewCapBytes = computePreviewLimitBytes(cutoffBytes, cfg.maxOutputPreviewBytes);

      let returnedText = fullOutput;
      let truncated = false;
      if (fullBytes > previewCapBytes) {
        returnedText = fullOutput.slice(0, previewCapBytes);
        truncated = true;
      }

      const returnedBytes = Buffer.byteLength(returnedText, "utf8");

      store.recordEvent({
        sessionId,
        worktree: cwd,
        agent: "antigravity",
        kind: "execution",
        tool: "ctx_execute",
        key: language,
        path: file || outputPath || null,
        ok: result.ok ? 1 : 0,
        exitCode: result.exitCode,
        bytes: fullBytes,
        body: returnedText,
        sandboxBytes: fullBytes,
        returnedBytes
      });

      let responseText = returnedText;
      if (truncated) {
        responseText += `\n\n... [${formatBytes(fullBytes - returnedBytes)} truncated to protect context window; full output indexed into ${outputPath}. Use ctx_search(queries: [...], path: "${outputPath}") to query it]`;
      }

      return {
        ok: result.ok,
        exitCode: result.exitCode,
        elapsedMs,
        language,
        intent: intent || null,
        path: outputPath,
        rawBytes: fullBytes,
        returnedBytes,
        output: responseText
      };
    },

    // 2. ctx_batch
    async ctx_batch({ commands = [], queries = [] } = {}) {
      const cwd = getCwd();
      const sessionId = getSessionId();
      const cmdList = Array.isArray(commands) ? commands : [commands];
      const outputs = [];
      let totalRawBytes = 0;

      for (const cmd of cmdList) {
        if (!cmd) continue;
        const res = await executeCode({ language: "shell", code: cmd, cwd });
        const text = `=== Command: ${cmd} (exit: ${res.exitCode}) ===\n${res.stdout || ""}${res.stderr ? "\n[stderr]\n" + res.stderr : ""}\n`;
        totalRawBytes += Buffer.byteLength(text, "utf8");
        outputs.push(text);
      }

      const combined = outputs.join("\n");
      const batchPath = `ctx_batch_${Date.now()}.log`;
      const indexed = store.indexContent({
        sessionId,
        worktree: cwd,
        agent: "antigravity",
        kind: "batch",
        label: `batch: ${cmdList.length} commands`,
        path: batchPath,
        content: combined
      });

      const cutoffBytes = store.getCutoff(sessionId, cwd);
      const cfg = store.getConfig(cwd);
      const previewCapBytes = computePreviewLimitBytes(cutoffBytes, cfg.maxOutputPreviewBytes);
      let returnedContent = "";
      if (queries && queries.length > 0) {
        const searchRes = store.search({
          queries,
          path: indexed.path,
          worktree: cwd,
          sessionId,
          limit: 10
        });
        returnedContent = searchRes.hits.map((h) => `[ord ${h.ord}] ${h.snippet}`).join("\n\n---\n\n");
      } else {
        returnedContent = combined.slice(0, previewCapBytes);
        if (totalRawBytes > previewCapBytes) {
          returnedContent += `\n\n... [truncated. Use ctx_search(queries: [...], path: "${indexed.path}") to search full batch output]`;
        }
      }

      const returnedBytes = Buffer.byteLength(returnedContent, "utf8");
      store.recordEvent({
        sessionId,
        worktree: cwd,
        agent: "antigravity",
        kind: "batch",
        tool: "ctx_batch",
        ok: 1,
        bytes: totalRawBytes,
        body: returnedContent,
        sandboxBytes: totalRawBytes,
        returnedBytes
      });

      return {
        commandsRun: cmdList.length,
        path: indexed.path,
        rawBytes: totalRawBytes,
        returnedBytes,
        content: returnedContent
      };
    },

    // 3. ctx_search (Just-In-Time auto-indexing for files, directories, arrays, and URLs)
    async ctx_search({ queries = [], path: targetPath = null, depth = null, scope = null, limit = 5, offset = 0, reverse = false } = {}) {
      const cwd = getCwd();
      const sessionId = getSessionId();
      const targetList = Array.isArray(targetPath)
        ? targetPath.filter((p) => typeof p === "string" && p.trim().length > 0)
        : targetPath
          ? [targetPath]
          : [];

      for (const item of targetList) {
        if (/^https?:\/\//i.test(item)) {
          try {
            const rawText = await fetchUrlText(item);
            store.indexContent({
              sessionId,
              worktree: cwd,
              agent: "antigravity",
              kind: "web",
              label: item,
              path: item,
              content: rawText
            });
          } catch (err) {
            throw new Error(`Failed to fetch URL for search: ${err.message}`);
          }
        }
      }

      const effectivePath = targetList.length === 0 ? null : Array.isArray(targetPath) ? targetList : targetList[0];

      const res = store.search({
        queries,
        path: effectivePath,
        depth,
        sessionId,
        worktree: cwd,
        scope,
        limit,
        offset,
        reverse: Boolean(reverse)
      });

      const returnedBytes = Buffer.byteLength(JSON.stringify(res), "utf8");
      const eventPath = Array.isArray(res.path) ? res.path.join(", ") : (res.path || (Array.isArray(effectivePath) ? effectivePath.join(", ") : effectivePath));
      store.recordEvent({
        sessionId,
        worktree: cwd,
        agent: "antigravity",
        kind: "search",
        tool: "ctx_search",
        path: eventPath,
        ok: 1,
        bytes: returnedBytes,
        body: `ctx_search: ${res.returned} hits`,
        sandboxBytes: 0,
        returnedBytes
      });

      const response = {
        queries,
        path: res.path,
        scope: res.scope,
        reverse: Boolean(reverse),
        totalMatches: res.totalMatches,
        returned: res.returned,
        offset: res.offset,
        hits: res.hits
      };
      if (res.skippedDirs && res.skippedDirs.length > 0) {
        response.skippedDirs = res.skippedDirs;
      }
      return response;
    },

    // 5. ctx_resume
    async ctx_resume({ seq = null } = {}) {
      const sessionId = getSessionId();
      if (seq !== null && seq !== undefined) {
        const ev = store.getEventBySeq(seq);
        if (!ev) throw new Error(`Event sequence #${seq} not found`);
        return { event: ev };
      }

      const state = store.getResumeState(sessionId, 5);
      const stats = store.getStats(sessionId);

      return {
        sessionId,
        stats: {
          calls: stats.calls,
          savedBytes: formatBytes(stats.keptOutBytes),
          savingsPercent: `${stats.savingsPercent}%`,
          tokensSaved: stats.tokensKeptOut
        },
        recentSources: state.recentSources,
        recentEvents: state.recentEvents
      };
    },

    // 6. ctx_stats
    async ctx_stats({ reset = false } = {}) {
      const cwd = getCwd();
      const sessionId = getSessionId();
      if (reset) {
        store.purge({ scope: "session", sessionId, worktree: cwd });
      }

      const s = store.getStats(sessionId, { worktree: cwd });
      const cfg = store.getConfig(cwd);
      const cutoffBytes = store.getCutoff(sessionId, cwd);
      const cutoffStr = cutoffBytes === 0 ? "Disabled (unlimited)" : `${formatBytes(cutoffBytes)} (${cutoffBytes.toLocaleString()} bytes)`;
      const autoIndexBytes = store.getMaxAutoIndexBytes(sessionId, cwd);
      const autoIndexStr = autoIndexBytes === 0 ? "Disabled (off)" : `${formatBytes(autoIndexBytes)} (${autoIndexBytes.toLocaleString()} bytes)`;
      const maxScanBytes = store.getMaxScanBytes(cwd);
      const maxScanStr = maxScanBytes === 0 ? "Disabled (unlimited)" : `${formatBytes(maxScanBytes)} (${maxScanBytes.toLocaleString()} bytes)`;
      const previewLimitBytes = computePreviewLimitBytes(cutoffBytes, cfg.maxOutputPreviewBytes);
      const previewLimitStr = `${formatBytes(previewLimitBytes)} (${previewLimitBytes.toLocaleString()} bytes)`;
      const dbSizeBytes = store.getDatabaseSizeBytes();
      const dbLimitStr = cfg.maxDatabaseSizeMB > 0 ? `${cfg.maxDatabaseSizeMB} MB` : "Unlimited";
      const exemptCats = store.getExemptCategories(sessionId);
      const exemptExts = store.getExemptExtensions(sessionId);
      const customExts = store.getCustomExemptExtensions(sessionId);

      const report = [
        "────────────────────────────────────────────────────────────────────────────────",
        ` Antigravity context-mode stats [session: ${sessionId}]`,
        "────────────────────────────────────────────────────────────────────────────────",
        `  Total Operations:      ${s.calls}`,
        `  Raw Data Handled:      ${formatBytes(s.totalRawBytes)}`,
        `  Data Fed into LLM:     ${formatBytes(s.totalReturnedBytes)}`,
        `  Tokens Kept Out:       ~${s.tokensKeptOut.toLocaleString()} tokens (${formatBytes(s.keptOutBytes)})`,
        `  Reduction Rate:        ${s.savingsPercent}% saved`,
        "",
        `  Active Read Cutoff:    ${cutoffStr} (tool read cutoff, NOT LLM context window)`,
        `  Preview Limit:         ${previewLimitStr} (ctx_execute / ctx_batch inline cap)`,
        `  Auto-Index Ceiling:    ${autoIndexStr} (per-file indexing limit)`,
        `  Directory Scan Cap:    ${maxScanStr} (depth ${cfg.defaultScanDepth}/${cfg.maxSubdirScanDepth}, .gitignore: ${cfg.respectGitignore ? "on" : "off"})`,
        `  Database Size:         ${formatBytes(dbSizeBytes)} / ${dbLimitStr} (TTL: ${cfg.maxIndexedFileAgeDays}d files, ${cfg.maxCommandOutputAgeDays}d outputs)`,
        `  Exempt Categories:     ${exemptCats.join(", ")}`,
        `  Exempt Extensions:     ${exemptExts.length} extensions (e.g. .png, .pdf, .docx, .zip; never blocked)`,
        ...(customExts.length > 0 ? [`  Custom Exemptions:     ${customExts.join(", ")}`] : []),
        "",
        `  Without context-mode   ${renderBar(1.0)}  ${formatBytes(s.totalRawBytes)}`,
        `  With context-mode      ${renderBar(s.totalRawBytes > 0 ? s.totalReturnedBytes / s.totalRawBytes : 0)}  ${formatBytes(s.totalReturnedBytes)}`,
        "────────────────────────────────────────────────────────────────────────────────"
      ].join("\n");

      return {
        stats: {
          ...s,
          activeCutoffBytes: cutoffBytes,
          activeCutoffFormatted: cutoffStr,
          previewLimitBytes,
          previewLimitFormatted: previewLimitStr,
          maxAutoIndexBytes: autoIndexBytes,
          maxAutoIndexFormatted: autoIndexStr,
          maxScanBytes,
          maxScanFormatted: maxScanStr,
          dbSizeBytes,
          maxDatabaseSizeMB: cfg.maxDatabaseSizeMB,
          maxIndexedFileAgeDays: cfg.maxIndexedFileAgeDays,
          maxCommandOutputAgeDays: cfg.maxCommandOutputAgeDays,
          respectGitignore: cfg.respectGitignore,
          configSources: cfg._sources,
          exemptCategories: exemptCats,
          exemptExtensions: exemptExts,
          customExemptExtensions: customExts
        },
        report
      };
    },

    // 7. ctx_doctor
    async ctx_doctor() {
      const cwd = getCwd();
      const sessionId = getSessionId();
      const hostSession = hasHostSessionId();
      const doc = store.doctor();
      const cfg = store.getConfig(cwd);
      const cutoffBytes = store.getCutoff(sessionId, cwd);
      const exemptCats = store.getExemptCategories(sessionId);
      const exemptExts = store.getExemptExtensions(sessionId);

      return {
        doctor: {
          ...doc,
          sessionId,
          hasHostSessionId: hostSession,
          sessionWarning: hostSession
            ? null
            : "Host did not supply a session/conversation ID; using an isolated per-process ephemeral session ID.",
          configSources: cfg._sources,
          maxDatabaseSizeMB: cfg.maxDatabaseSizeMB,
          maxIndexedFileAgeDays: cfg.maxIndexedFileAgeDays,
          maxCommandOutputAgeDays: cfg.maxCommandOutputAgeDays,
          activeCutoffBytes: cutoffBytes,
          activeCutoffFormatted: cutoffBytes === 0 ? "Disabled (unlimited)" : `${formatBytes(cutoffBytes)} (${cutoffBytes.toLocaleString()} bytes)`,
          exemptCategories: exemptCats,
          exemptExtensionsCount: exemptExts.length
        },
        runtimes: {
          node: process.version,
          platform: process.platform,
          arch: process.arch
        }
      };
    },

    // 8. ctx_purge
    async ctx_purge({ scope = "session" } = {}) {
      const sessionId = getSessionId();
      const cwd = getCwd();
      return store.purge({ scope, sessionId, worktree: cwd });
    }
  };
}
