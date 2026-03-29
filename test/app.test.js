import assert from "node:assert/strict";
import test, { before } from "node:test";
import {
  API_PREFIX,
  FORGE_APPLICATION_BUNDLE,
  FORGE_APPLICATION_BUNDLE_VERSION,
} from "@forge/contracts";
import { buildApp } from "../src/app.js";
import { createRunQuotaStore } from "../src/services/run-quota.js";
import { createFileTaskStore } from "../src/services/task-store-file.js";
import { createSqliteTaskStore } from "../src/services/task-store-sqlite.js";
import { createUserStore } from "../src/services/user-store-file.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

before(() => {
  delete process.env.FORGE_REDIS_URL;
  process.env.FORGE_REDIS_SIDECARS = "false";
});

test("auth register login me and scoped tasks", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-test-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({ method: "GET", url: `${API_PREFIX}/health` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().executor, "stub");
    assert.equal(res.json().queue, "inline");
    assert.deepEqual(res.json().stats, { users: 0, tasks: 0, runs: 0 });
    assert.ok(Array.isArray(res.json().llmProfiles));
    assert.ok(res.json().llmProfiles.some((/** @type {*} */ p) => p.id === "stub"));
    {
      const prod = res.json().production;
      assert.ok(prod);
      assert.equal(prod.audit, false);
      assert.equal(prod.dailyRunQuota, null);
      assert.equal(prod.billing, "off");
      assert.equal(prod.vendor, "stub");
      assert.equal(prod.queueReliability, null);
      assert.equal(prod.taskStore, "file");
      assert.equal(prod.redisSidecars, false);
    }

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: {
        email: "Dev@Example.com",
        password: "secret1",
        displayName: "开发者",
      },
    });
    assert.equal(res.statusCode, 201);
    const reg = res.json();
    assert.ok(reg.token);
    assert.equal(reg.user.email, "dev@example.com");

    const token = reg.token;

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/auth/me`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().user.displayName, "开发者");
    assert.equal(res.json().user.role, "user");

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().tasks, []);
    assert.equal(res.json().nextCursor, null);

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "第一条",
        capabilityId: "content",
        kindId: "copy_variants",
        payload: { tone: "轻松" },
      },
    });
    assert.equal(res.statusCode, 201);
    const tid = res.json().task.id;

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks?capabilityId=content`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.json().tasks.length, 1);
    {
      const listed = res.json().tasks[0];
      assert.equal(listed.runCount, 0);
      assert.ok(!("runs" in listed));
    }

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks?capabilityId=soon_1`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.json().tasks.length, 0);

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks/${tid}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.json().task.title, "第一条");
    assert.ok(Array.isArray(res.json().task.runs));
    assert.equal(res.json().task.runs.length, 0);

    const prevDelay = process.env.FORGE_STUB_RUN_DELAY_MS;
    process.env.FORGE_STUB_RUN_DELAY_MS = "25";
    try {
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.statusCode, 200);
      const started = res.json().task;
      assert.equal(started.status, "running");
      assert.equal(started.runs.length, 1);
      assert.equal(started.runs[0].status, "running");

      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.statusCode, 409);
      assert.equal(res.json().error.code, "CONFLICT");

      await new Promise((r) => setTimeout(r, 180));

      res = await app.inject({
        method: "GET",
        url: `${API_PREFIX}/tasks/${tid}`,
        headers: { authorization: `Bearer ${token}` },
      });
      const finished = res.json().task;
      assert.equal(finished.status, "succeeded");
      assert.equal(finished.runs.length, 1);
      assert.equal(finished.runs[0].status, "succeeded");
      assert.ok(finished.runs[0].finishedAt);
      assert.ok(finished.runs[0].summary);

      res = await app.inject({
        method: "GET",
        url: `${API_PREFIX}/tasks?capabilityId=content`,
        headers: { authorization: `Bearer ${token}` },
      });
      const afterList = res.json().tasks[0];
      assert.equal(afterList.runCount, 1);
      assert.ok(!("runs" in afterList));

      res = await app.inject({ method: "GET", url: `${API_PREFIX}/health` });
      assert.deepEqual(res.json().stats, { users: 1, tasks: 1, runs: 1 });
    } finally {
      if (prevDelay === undefined) {
        delete process.env.FORGE_STUB_RUN_DELAY_MS;
      } else {
        process.env.FORGE_STUB_RUN_DELAY_MS = prevDelay;
      }
    }

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /tasks with Idempotency-Key returns same task on replay", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-create-idem-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "create-idem@example.com", password: "secret1", displayName: "C" },
    });
    const token = res.json().token;
    const body = {
      title: "仅一次",
      capabilityId: "content",
      kindId: "generic",
      payload: { n: 1 },
    };
    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}`, "idempotency-key": "idem-create-xyz" },
      payload: body,
    });
    assert.equal(res.statusCode, 201);
    const id = res.json().task.id;
    assert.ok(!res.json().idempotentReplay);

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}`, "idempotency-key": "idem-create-xyz" },
      payload: { ...body, title: "若重放应忽略此标题" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().idempotentReplay, true);
    assert.equal(res.json().task.id, id);
    assert.equal(res.json().task.title, "仅一次");

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.json().tasks.length, 1);

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tasks without token returns 401", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-no-auth-"));
  try {
    const app = await buildApp({ logger: false, dataDir: dir });
    const res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks`,
    });
    assert.equal(res.statusCode, 401);
    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run with Idempotency-Key replays without second run", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-idem-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "idem@example.com", password: "secret1", displayName: "I" },
    });
    const token = res.json().token;
    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "幂等测",
        capabilityId: "content",
        kindId: "generic",
        payload: { note: "x" },
      },
    });
    const tid = res.json().task.id;

    const prevDelay = process.env.FORGE_STUB_RUN_DELAY_MS;
    process.env.FORGE_STUB_RUN_DELAY_MS = "250";
    try {
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "key-replay-1",
        },
      });
      assert.equal(res.statusCode, 200);
      const runId = res.json().task.runs[0].id;

      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "key-replay-1",
        },
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().idempotentReplay, true);
      assert.equal(res.json().task.runs.length, 1);
      assert.equal(res.json().task.runs[0].id, runId);

      await new Promise((r) => setTimeout(r, 400));
    } finally {
      if (prevDelay === undefined) {
        delete process.env.FORGE_STUB_RUN_DELAY_MS;
      } else {
        process.env.FORGE_STUB_RUN_DELAY_MS = prevDelay;
      }
    }

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("daily run quota blocks second run after first completes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-quota-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const runQuota = createRunQuotaStore({
      filePath: path.join(dir, "run-quota.json"),
      dailyLimit: 1,
    });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore, runQuota });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "quota@example.com", password: "secret1", displayName: "Q" },
    });
    const token = res.json().token;
    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "配额",
        capabilityId: "content",
        kindId: "generic",
        payload: {},
      },
    });
    const tid = res.json().task.id;

    const prevDelay = process.env.FORGE_STUB_RUN_DELAY_MS;
    process.env.FORGE_STUB_RUN_DELAY_MS = "30";
    try {
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.statusCode, 200);
      await new Promise((r) => setTimeout(r, 200));
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.statusCode, 429);
      assert.equal(res.json().error.code, "QUOTA_EXCEEDED");
    } finally {
      if (prevDelay === undefined) {
        delete process.env.FORGE_STUB_RUN_DELAY_MS;
      } else {
        process.env.FORGE_STUB_RUN_DELAY_MS = prevDelay;
      }
    }

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /tasks supports limit and cursor", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-page-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "page@example.com", password: "secret1", displayName: "P" },
    });
    const token = res.json().token;
    for (let i = 0; i < 3; i++) {
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          title: `任务${i}`,
          capabilityId: "content",
          kindId: "generic",
          payload: {},
        },
      });
      assert.equal(res.statusCode, 201);
    }

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks?limit=1`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().tasks.length, 1);
    const cur = res.json().nextCursor;
    assert.ok(typeof cur === "string" && cur.length > 0);

    const firstId = res.json().tasks[0].id;
    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks?limit=1&cursor=${encodeURIComponent(cur)}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.json().tasks.length, 1);
    assert.notEqual(res.json().tasks[0].id, firstId);

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite task store creates and lists tasks", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-sqlite-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createSqliteTaskStore({
      filePath: path.join(dir, "forge.db"),
      legacyJsonPath: null,
    });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "sql@example.com", password: "secret1", displayName: "S" },
    });
    const token = res.json().token;
    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: { title: "DB 任务", capabilityId: "content", kindId: "generic", payload: { x: 1 } },
    });
    assert.equal(res.statusCode, 201);
    const tid = res.json().task.id;
    assert.ok(tid.startsWith("tsk_"));

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().tasks.length, 1);
    assert.equal(res.json().tasks[0].id, tid);

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("soon_1 req_analysis validates problemStatement and stub run returns report shape", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-req-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "req@example.com", password: "secret1", displayName: "R" },
    });
    const token = res.json().token;

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "短",
        capabilityId: "soon_1",
        kindId: "req_analysis",
        payload: {
          problemStatement: "太短",
          industryPresetId: "internet_saas",
          llmProviderId: "stub",
        },
      },
    });
    assert.equal(res.statusCode, 400);

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "缺行业",
        capabilityId: "soon_1",
        kindId: "req_analysis",
        payload: {
          problemStatement: "希望把积分规则和兑换流程做得更清楚，减少客服咨询。",
          llmProviderId: "stub",
        },
      },
    });
    assert.equal(res.statusCode, 400);

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/tasks`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: "会员积分改版",
        capabilityId: "soon_1",
        kindId: "req_analysis",
        payload: {
          industryPresetId: "ecommerce_retail",
          llmProviderId: "stub",
          problemStatement: "希望把积分规则和兑换流程做得更清楚，减少客服咨询。",
        },
      },
    });
    assert.equal(res.statusCode, 201);
    const tid = res.json().task.id;
    assert.equal(res.json().task.kindId, "req_analysis");

    const prevDelay = process.env.FORGE_STUB_RUN_DELAY_MS;
    process.env.FORGE_STUB_RUN_DELAY_MS = "25";
    try {
      res = await app.inject({
        method: "POST",
        url: `${API_PREFIX}/tasks/${tid}/run`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.statusCode, 200);
      await new Promise((r) => setTimeout(r, 120));
      res = await app.inject({
        method: "GET",
        url: `${API_PREFIX}/tasks/${tid}`,
        headers: { authorization: `Bearer ${token}` },
      });
      const runs = res.json().task.runs;
      assert.ok(Array.isArray(runs) && runs.length >= 1);
      const last = runs[runs.length - 1];
      assert.equal(last.status, "succeeded");
      const d = last.detail;
      assert.ok(d && typeof d.background === "string");
      assert.ok(Array.isArray(d.goals));
    } finally {
      if (prevDelay === undefined) {
        delete process.env.FORGE_STUB_RUN_DELAY_MS;
      } else {
        process.env.FORGE_STUB_RUN_DELAY_MS = prevDelay;
      }
    }

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applications CRUD export and import bundle", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-app-"));
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: { email: "appowner@example.com", password: "secret1", displayName: "AppOwner" },
    });
    const token = res.json().token;

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/applications`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: "积分小程序",
        description: "示例应用",
        requirements: [{ title: "登录", body: "手机号一键登录", acceptance: "收到验证码" }],
      },
    });
    assert.equal(res.statusCode, 201);
    const id = res.json().application.id;
    assert.ok(typeof id === "string" && id.length > 0);
    assert.equal(res.json().application.requirements.length, 1);

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/applications`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().applications.length, 1);

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/applications/${id}/export`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    const bundle = res.json();
    assert.equal(bundle[FORGE_APPLICATION_BUNDLE], FORGE_APPLICATION_BUNDLE_VERSION);
    assert.equal(bundle.application.name, "积分小程序");

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/applications/import`,
      headers: { authorization: `Bearer ${token}` },
      payload: { ...bundle, nameSuffix: " 副本" },
    });
    assert.equal(res.statusCode, 201);
    assert.ok(String(res.json().application.name).includes("副本"));
    assert.equal(res.json().application.requirements.length, 1);

    res = await app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/applications/${id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 204);

    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("integrations llm-profiles and admin CRUD role gate", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-admin-llm-"));
  const prevAdmin = process.env.FORGE_ADMIN_EMAILS;
  process.env.FORGE_ADMIN_EMAILS = "boss@example.com, admin2@example.com";
  try {
    const userStore = createUserStore({ filePath: path.join(dir, "users.json") });
    const taskStore = createFileTaskStore({ filePath: path.join(dir, "tasks.json") });
    const app = await buildApp({ logger: false, dataDir: dir, userStore, taskStore });

    let res = await app.inject({ method: "GET", url: `${API_PREFIX}/integrations/llm-profiles` });
    assert.equal(res.statusCode, 200);
    const items = res.json().items;
    assert.ok(Array.isArray(items));
    assert.ok(items.some((/** @type {*} */ x) => x.id === "stub"));

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: {
        email: "user@example.com",
        password: "secret1",
        displayName: "U",
      },
    });
    const userToken = res.json().token;

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/admin/llm-profiles`,
      headers: { authorization: `Bearer ${userToken}` },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, "FORBIDDEN");

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/register`,
      payload: {
        email: "boss@example.com",
        password: "secret1",
        displayName: "Boss",
      },
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().user.role, "admin");
    const adminToken = res.json().token;

    res = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/admin/llm-profiles`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.statusCode, 200);
    assert.ok(res.json().items.length >= 3);

    res = await app.inject({
      method: "POST",
      url: `${API_PREFIX}/admin/llm-profiles`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        id: "test_line",
        displayName: "单测线路",
        kind: "stub",
        sortOrder: 99,
      },
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().id, "test_line");

    res = await app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/admin/llm-profiles/test_line`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.statusCode, 204);

    await app.close();
  } finally {
    if (prevAdmin === undefined) {
      delete process.env.FORGE_ADMIN_EMAILS;
    } else {
      process.env.FORGE_ADMIN_EMAILS = prevAdmin;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
