/**
 * @file Tests for the first-user-message session descriptor. Covers:
 *   - TranscriptCache surfacing the first user prompt as `firstUserMessage`.
 *   - The hook ingestor filling a placeholder session name + main-agent
 *     name/task from the UserPromptSubmit prompt (live) and from the
 *     transcript's first user message (backfill).
 *   - Precedence: a transcript title (ai-title / custom-title) wins over the
 *     raw first-user-message descriptor.
 *   - The descriptor path never clears an in-flight tool (current_tool).
 * Uses Node's built-in test runner with temp CLAUDE_HOME / DASHBOARD_DATA_DIR.
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");

const STAMP = `sess-desc-${Date.now()}-${process.pid}`;
const TMP = path.join(os.tmpdir(), STAMP);
const CLAUDE_HOME = path.join(TMP, "home");
const DATA_DIR = path.join(TMP, "data");
const TEST_DB = path.join(TMP, "dashboard.db");
process.env.DASHBOARD_DB_PATH = TEST_DB;
process.env.CLAUDE_HOME = CLAUDE_HOME;
process.env.DASHBOARD_DATA_DIR = DATA_DIR;

const { createApp, startServer } = require("../index");
const { db, stmts } = require("../db");
const TranscriptCache = require("../lib/transcript-cache");

const enc = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-");
const PROJECTS = path.join(CLAUDE_HOME, "projects");

function jsonl(lines) {
  return lines.map((o) => JSON.stringify(o)).join("\n") + "\n";
}

function writeTranscript(cwd, sessionId, lines) {
  const p = path.join(PROJECTS, enc(cwd), `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, jsonl(lines));
  return p;
}

function req(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const payload = body ? JSON.stringify(body) : null;
    const r = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => {
          let parsed;
          try {
            parsed = JSON.parse(b || "{}");
          } catch {
            parsed = b;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

let server;
let BASE;

before(async () => {
  const app = createApp();
  server = await startServer(app, 0);
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  if (server) server.close();
  if (db) db.close();
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function getMain(sessionId) {
  return db
    .prepare("SELECT * FROM agents WHERE session_id = ? AND type = 'main' LIMIT 1")
    .get(sessionId);
}

describe("TranscriptCache — first user message", () => {
  it("captures the first user prompt text and ignores later ones", () => {
    const cwd = "/tmp/cam-desc-cache";
    const sid = "desc-cache";
    const p = writeTranscript(cwd, sid, [
      { type: "user", message: { role: "user", content: "first prompt wins" } },
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
      },
      { type: "user", message: { role: "user", content: "second prompt ignored" } },
    ]);
    const r = new TranscriptCache().extract(p);
    assert.equal(r.firstUserMessage, "first prompt wins");
  });

  it("extracts text from array-shaped content and skips tool_result blocks", () => {
    const cwd = "/tmp/cam-desc-array";
    const sid = "desc-array";
    const p = writeTranscript(cwd, sid, [
      {
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", content: "some tool output" },
            { type: "text", text: "actual human question" },
          ],
        },
      },
    ]);
    const r = new TranscriptCache().extract(p);
    assert.equal(r.firstUserMessage, "actual human question");
  });
});

describe("hook ingestor — session descriptor", () => {
  it("fills a placeholder session + main agent from the UserPromptSubmit prompt", async () => {
    const cwd = "/tmp/cam-desc-prompt";
    const sid = "d1111111-2222-3333-4444-555555555555";
    const res = await req("POST", "/api/hooks/event", {
      hook_type: "UserPromptSubmit",
      data: { session_id: sid, cwd, prompt: "Refactor the auth module" },
    });
    assert.equal(res.status, 200);
    assert.equal(stmts.getSession.get(sid).name, "Refactor the auth module");
    const main = getMain(sid);
    assert.equal(main.name, "Main Agent — Refactor the auth module");
    assert.equal(main.task, "Refactor the auth module");
  });

  it("backfills the descriptor from the transcript's first user message", async () => {
    const cwd = "/tmp/cam-desc-backfill";
    const sid = "d2222222-3333-4444-5555-666666666666";
    const tpath = writeTranscript(cwd, sid, [
      { type: "user", message: { role: "user", content: "Investigate the flaky test" } },
    ]);
    await req("POST", "/api/hooks/event", {
      hook_type: "Stop",
      data: { session_id: sid, cwd, transcript_path: tpath },
    });
    assert.equal(stmts.getSession.get(sid).name, "Investigate the flaky test");
  });

  it("lets a transcript ai-title take precedence over the descriptor", async () => {
    const cwd = "/tmp/cam-desc-precedence";
    const sid = "d3333333-4444-5555-6666-777777777777";
    const tpath = writeTranscript(cwd, sid, [
      { type: "user", message: { role: "user", content: "hello" } },
      { type: "ai-title", aiTitle: "Fix the login bug", sessionId: sid },
    ]);
    await req("POST", "/api/hooks/event", {
      hook_type: "Stop",
      data: { session_id: sid, cwd, transcript_path: tpath },
    });
    assert.equal(stmts.getSession.get(sid).name, "Fix the login bug");
  });

  it("does not clear an in-flight tool when applying a descriptor", async () => {
    const cwd = "/tmp/cam-desc-tool";
    const sid = "d4444444-5555-6666-7777-888888888888";
    const tpath = writeTranscript(cwd, sid, [
      { type: "user", message: { role: "user", content: "run the build" } },
    ]);
    await req("POST", "/api/hooks/event", {
      hook_type: "PreToolUse",
      data: { session_id: sid, cwd, transcript_path: tpath, tool_name: "Bash" },
    });
    const main = getMain(sid);
    assert.equal(main.status, "working");
    assert.equal(main.current_tool, "Bash", "in-flight tool must survive descriptor application");
    assert.equal(stmts.getSession.get(sid).name, "run the build");
  });
});
