import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import guard, {
	buildAnthropicUserId,
	needsFill,
	hasBlankInstructions,
	resolveConfig,
	shouldGuardAnthropicProvider,
	summarizeLog,
} from "../index.ts";

const TMP = join(import.meta.dirname, "..", ".test-tmp");

function freshDir(name) {
	const dir = join(TMP, name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	return dir;
}

function makeCtx(provider, modelId, cwd) {
	const statuses = [];
	const widgets = [];
	const notes = [];
	return {
		ctx: {
			cwd,
			model: { provider, id: modelId },
			ui: {
				setStatus: (key, text) => statuses.push([key, text]),
				setWidget: (key, lines) => widgets.push([key, lines]),
				notify: (text, level) => notes.push([text, level]),
			},
		},
		statuses,
		widgets,
		notes,
	};
}

function makePi() {
	const handlers = new Map();
	const commands = new Map();
	return {
		pi: {
			on: (name, fn) => handlers.set(name, fn),
			registerCommand: (name, options) => commands.set(name, options),
		},
		handlers,
		commands,
	};
}

function readLog(file) {
	try {
		return readFileSync(file, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
	} catch {
		return [];
	}
}

test("版本判定只对 6.2 及以上生效", () => {
	assert.equal(needsFill("gpt-6.2-sol", [6, 2]), true);
	assert.equal(needsFill("gpt-6.2-astra", [6, 2]), true);
	assert.equal(needsFill("gpt-7-luna", [6, 2]), true);
	assert.equal(needsFill("gpt-6.1-terra", [6, 2]), false);
	assert.equal(needsFill("gpt-6-luna", [6, 2]), false);
	assert.equal(needsFill("claude-sonnet-4", [6, 2]), false);
	assert.equal(needsFill(undefined, [6, 2]), false);
});

test("空白判定与 sub2api 的 trim 语义一致", () => {
	assert.equal(hasBlankInstructions(undefined), true);
	assert.equal(hasBlankInstructions(null), true);
	assert.equal(hasBlankInstructions(""), true);
	assert.equal(hasBlankInstructions("   "), true);
	assert.equal(hasBlankInstructions("\t\n"), true);
	assert.equal(hasBlankInstructions("."), false);
	assert.equal(hasBlankInstructions("You are helpful"), false);
});

test("配置项默认关闭 instructions 拦截、默认开启 Anthropic 粘性会话，并兼容旧环境变量", () => {
	const cfg = resolveConfig({});
	assert.equal(cfg.providers.size, 0, "instructions 拦截默认关闭");
	assert.equal(cfg.anthropicProviders, "*");
	assert.equal(cfg.fill, ".");
	assert.deepEqual(cfg.minVersion, [6, 2]);
	assert.deepEqual([...resolveConfig({ PICG_FILL_PROVIDERS: "openai" }).providers], ["openai"]);
	assert.equal(resolveConfig({ PICG_FILL_PROVIDERS: "none" }).providers.size, 0);
	assert.equal(resolveConfig({ PI_TCUNI_FILL: "N/A" }).fill, "N/A");
	assert.equal(cfg.display, "both");
	assert.equal(cfg.widgetTtl, 10000);
	assert.equal(resolveConfig({ PICG_DISPLAY: "widget" }).display, "widget");
	assert.equal(resolveConfig({ PICG_DISPLAY: "乱七八糟" }).display, "both");
	assert.equal(resolveConfig({ PICG_STATUS: "off" }).display, "off");
	assert.equal(resolveConfig({ PICG_WIDGET_TTL: "0" }).widgetTtl, 0);
});

test("自定义 provider 白名单可用环境变量覆盖默认值", () => {
	const cfg = resolveConfig({ PICG_FILL_PROVIDERS: "tcuni, tcuni-luna" });
	assert.deepEqual([...cfg.providers].sort(), ["tcuni", "tcuni-luna"]);
});

test("默认不改写 instructions；显式开启后 6.2 遇到空 instructions 时补哨兵", () => {
	const dir = freshDir("fill");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = logFile;
	const { pi, handlers } = makePi();
	guard(pi);
	const hook = handlers.get("before_provider_request");
	const payload = { input: [{ role: "developer" }], model: "gpt-6.2-sol" };

	const { ctx: defaultOff } = makeCtx("openai", "gpt-6.2-sol", dir);
	assert.equal(hook({ payload }, defaultOff), undefined, "默认不应改写 instructions");

	process.env.PICG_FILL_PROVIDERS = "openai";
	const { ctx } = makeCtx("openai", "gpt-6.2-sol", dir);
	assert.equal(hook({ payload }, ctx).instructions, ".");

	const { ctx: c61 } = makeCtx("openai", "gpt-6.1-terra", dir);
	assert.equal(hook({ payload }, c61), undefined);

	const { ctx: other } = makeCtx("tcuni", "gpt-6.2-sol", dir);
	assert.equal(hook({ payload }, other), undefined, "白名单外的 provider 不应被改写");

	const { ctx: filled } = makeCtx("openai", "gpt-6.2-sol", dir);
	assert.equal(hook({ payload: { ...payload, instructions: "hi" } }, filled), undefined);

	delete process.env.PICG_FILL_PROVIDERS;
	rmSync(dir, { recursive: true, force: true });
});

test("请求与用量都写入日志，并把效果显示在 footer", () => {
	const dir = freshDir("log");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = logFile;
	process.env.PICG_FILL_PROVIDERS = "openai";
	const { pi, handlers } = makePi();
	guard(pi);
	process.env.PICG_WIDGET_TTL = "0";
	const { ctx, statuses, widgets } = makeCtx("openai", "gpt-6.2-sol", dir);

	handlers.get("before_provider_request")(
		{ payload: { input: [{ role: "developer" }, { role: "user" }] } },
		ctx,
	);
	handlers.get("message_end")(
		{
			message: {
				role: "assistant",
				usage: { input: 4839, output: 120, cacheRead: 11008, cacheWrite: 0 },
			},
		},
		ctx,
	);

	const rows = readLog(logFile);
	const request = rows.find((r) => r.kind === "request");
	const usage = rows.find((r) => r.kind === "usage");
	assert.equal(request.action, "fill");
	assert.equal(request.model, "gpt-6.2-sol");
	assert.equal(request.instructionsBefore, null);
	assert.equal(usage.input, 4839);
	assert.equal(usage.cacheRead, 11008);
	assert.match(statuses.at(-1)[1], /fill/);
	assert.match(statuses.at(-1)[1], /4\.8k/);
	assert.match(widgets.at(-1)[1][0], /guard fill/, "widget 与 footer 应显示同一行");
	delete process.env.PICG_FILL_PROVIDERS;
	delete process.env.PICG_WIDGET_TTL;
});

test("display=status 时只写 footer，display=off 时都不写", () => {
	const dir = freshDir("display");
	process.env.PICG_LOG = "off";
	process.env.PICG_FILL_PROVIDERS = "openai";
	const { pi, handlers } = makePi();
	guard(pi);
	const payload = { payload: { input: [{ role: "developer" }] } };
	const usage = { message: { role: "assistant", usage: { input: 10, output: 1, cacheRead: 0 } } };

	process.env.PICG_DISPLAY = "status";
	const onlyStatus = makeCtx("openai", "gpt-6.2-sol", dir);
	handlers.get("before_provider_request")(payload, onlyStatus.ctx);
	handlers.get("message_end")(usage, onlyStatus.ctx);
	assert.equal(onlyStatus.statuses.length, 1);
	assert.equal(onlyStatus.widgets.length, 0);

	process.env.PICG_DISPLAY = "off";
	const none = makeCtx("openai", "gpt-6.2-sol", dir);
	handlers.get("before_provider_request")(payload, none.ctx);
	handlers.get("message_end")(usage, none.ctx);
	assert.equal(none.statuses.length, 0);
	assert.equal(none.widgets.length, 0);

	delete process.env.PICG_DISPLAY;
	delete process.env.PICG_FILL_PROVIDERS;
	rmSync(dir, { recursive: true, force: true });
});

test("display=notify 改用通知展示，PICG_DEBUG 记录 UI 调用结果", () => {
	const dir = freshDir("notify");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = logFile;
	process.env.PICG_DISPLAY = "notify";
	process.env.PICG_DEBUG = "1";
	process.env.PICG_FILL_PROVIDERS = "openai";
	const { pi, handlers } = makePi();
	guard(pi);
	const { ctx, notes, statuses, widgets } = makeCtx("openai", "gpt-6.2-sol", dir);
	handlers.get("before_provider_request")({ payload: { input: [{ role: "developer" }] } }, ctx);
	handlers.get("message_end")(
		{ message: { role: "assistant", usage: { input: 2048, output: 5, cacheRead: 3328 } } },
		ctx,
	);

	assert.equal(notes.length, 1, "应通过 notify 展示一行");
	assert.match(notes[0][0], /guard fill/);
	assert.equal(statuses.length, 0);
	assert.equal(widgets.length, 0);

	const ui = readLog(logFile).find((r) => r.kind === "ui");
	assert.ok(ui, "PICG_DEBUG=1 时应写入 UI 调试记录");
	assert.equal(ui.display, "notify");
	assert.equal(ui.notify, "ok");

	delete process.env.PICG_DEBUG;
	delete process.env.PICG_DISPLAY;
	delete process.env.PICG_FILL_PROVIDERS;
	delete process.env.PICG_LOG;
	rmSync(dir, { recursive: true, force: true });
});

test("统计命令汇总 fill 与 skip 的输入差异", () => {
	const dir = freshDir("stats");
	const logFile = join(dir, "guard.jsonl");
	const rows = [
		{ kind: "request", action: "fill", model: "gpt-6.2-sol" },
		{ kind: "usage", action: "fill", input: 4839, cacheRead: 11008 },
		{ kind: "request", action: "skip-version", model: "gpt-6.1-terra" },
		{ kind: "usage", action: "skip-version", input: 10247, cacheRead: 7040 },
	];
	writeFileSync(logFile, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
	process.env.PICG_LOG = logFile;

	const summary = summarizeLog(readLog(logFile));
	assert.match(summary, /已拦截注入（fill）：1 次/);
	assert.match(summary, /版本未达阈值（skip-version）：1 次/);
	assert.match(summary, /输入均值 4\.8k/);
	assert.match(summary, /输入均值 10\.2k/);

	rmSync(dir, { recursive: true, force: true });
});

test("统计命令把命中率拆成有缓存与首轮两组，避免单轮请求拉低均值", () => {
	const dir = freshDir("stats-split");
	const logFile = join(dir, "guard.jsonl");
	const rows = [
		...Array.from({ length: 4 }, () => ({ kind: "usage", action: "fill", input: 5376, cacheRead: 0 })),
		{ kind: "usage", action: "fill", input: 2048, cacheRead: 3328 },
	];
	writeFileSync(logFile, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

	const summary = summarizeLog(readLog(logFile));
	assert.match(summary, /共 0 次请求|共 \d+ 次请求/);
	assert.match(summary, /已拦截注入（fill）：0 次，输入均值 4\.7k/);
	assert.match(summary, /有缓存可读：1 次，命中率 62%/);
	assert.match(summary, /首轮无缓存：4 次/);

	rmSync(dir, { recursive: true, force: true });
});

test("关闭日志时既不写文件也不报错", () => {
	const dir = freshDir("off");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = "off";
	const { pi, handlers } = makePi();
	guard(pi);
	const { ctx } = makeCtx("openai", "gpt-6.2-sol", dir);
	handlers.get("before_provider_request")({ payload: { input: [] } }, ctx);
	handlers.get("message_end")(
		{ message: { role: "assistant", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } } },
		ctx,
	);
	assert.deepEqual(readLog(logFile), []);
	rmSync(dir, { recursive: true, force: true });
	delete process.env.PICG_LOG;
});

test("命令输出可直接看到启用效果，并能清空日志", async () => {
	const dir = freshDir("cmd");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = logFile;
	const { pi, commands } = makePi();
	guard(pi);
	const { ctx, notes } = makeCtx("openai", "gpt-6.2-sol", dir);
	writeFileSync(
		logFile,
		[
			{ kind: "request", action: "fill", model: "gpt-6.2-sol" },
			{ kind: "usage", action: "fill", input: 4839, cacheRead: 11008 },
		]
			.map((r) => JSON.stringify(r))
			.join("\n") + "\n",
	);

	const command = commands.get("instructions-guard");
	assert.ok(command, "应注册 /instructions-guard 命令");
	await command.handler("", ctx);
	assert.match(notes.at(-1)[0], /共 1 次请求/);
	assert.match(notes.at(-1)[0], new RegExp(logFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

	await command.handler("clear", ctx);
	assert.match(notes.at(-1)[0], /已清空/);
	assert.equal(readFileSync(logFile, "utf8"), "");
	assert.deepEqual(readLog(logFile), []);
	rmSync(dir, { recursive: true, force: true });
	delete process.env.PICG_LOG;
});

test("Anthropic user_id 构造兼容 sub2api 旧正则与 JSON 回退格式", () => {
	const dev = "a".repeat(64);
	const uuid = "01a2452c-6b75-75ec-8ec5-5af0040e87c3";
	const legacy = buildAnthropicUserId(uuid, dev);
	assert.match(legacy, /^user_[a-fA-F0-9]{64}_account_[a-fA-F0-9-]*_session_[a-fA-F0-9-]{36}$/);
	assert.equal(legacy, `user_${dev}_account__session_${uuid}`);

	const nonUuid = buildAnthropicUserId("custom-session-1", dev);
	assert.deepEqual(JSON.parse(nonUuid), {
		device_id: dev,
		account_uuid: "",
		session_id: "custom-session-1",
	});

	assert.equal(buildAnthropicUserId(undefined, dev), undefined);
	assert.equal(buildAnthropicUserId("   ", dev), undefined);
});

test("Anthropic provider 配置支持默认通配、none 关闭与逗号白名单", () => {
	const def = resolveConfig({});
	assert.equal(def.anthropicProviders, "*");
	assert.match(def.anthropicDeviceId, /^[a-f0-9]{64}$/);
	assert.equal(shouldGuardAnthropicProvider("tcuni-claude", def.anthropicProviders), true);

	const disabled = resolveConfig({ PICG_ANTHROPIC_PROVIDERS: "none" });
	assert.equal(shouldGuardAnthropicProvider("tcuni-claude", disabled.anthropicProviders), false);

	const allow = resolveConfig({ PICG_ANTHROPIC_PROVIDERS: "tcuni-claude, anthropic" });
	assert.equal(shouldGuardAnthropicProvider("tcuni-claude", allow.anthropicProviders), true);
	assert.equal(shouldGuardAnthropicProvider("other-claude", allow.anthropicProviders), false);
});

test("Anthropic Messages 注入稳定 metadata.user_id，不覆盖已有 user_id，且跳过非目标请求", () => {
	const dir = freshDir("anthropic-sticky");
	const logFile = join(dir, "guard.jsonl");
	process.env.PICG_LOG = logFile;
	process.env.PICG_WIDGET_TTL = "0";
	const { pi, handlers } = makePi();
	guard(pi);
	const hook = handlers.get("before_provider_request");
	const onEnd = handlers.get("message_end");

	const sid = "01a2452c-6b75-75ec-8ec5-5af0040e87c3";
	const { ctx, statuses } = makeCtx("tcuni-claude", "claude-sonnet-5-5", dir);
	ctx.model.api = "anthropic-messages";
	ctx.sessionManager = { getSessionId: () => sid };

	// tool_result 轮与插入 user 文本轮应注入完全一致的 metadata.user_id，并保留既有 metadata 键
	const r1 = hook({ payload: { messages: [{ role: "user", content: [{ type: "tool_result" }] }], metadata: { trace: "t1" } } }, ctx);
	const r2 = hook({ payload: { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] } }, ctx);
	assert.ok(r1?.metadata?.user_id);
	assert.equal(r1.metadata.trace, "t1");
	assert.equal(r1.metadata.user_id, r2.metadata.user_id);
	assert.match(r1.metadata.user_id, new RegExp(`_session_${sid}$`));

	onEnd({ message: { role: "assistant", usage: { input: 4, output: 100, cacheRead: 170000, cacheWrite: 2000 } } }, ctx);
	assert.match(statuses.at(-1)[1], /^guard sticky · in 4 · cache 170\.0k \(99%\)$/);

	// 已有 user_id 不被覆盖
	const kept = hook({ payload: { messages: [{ role: "user", content: "hi" }], metadata: { user_id: "existing-user" } } }, ctx);
	assert.equal(kept, undefined);

	// 缺少 sessionId 或非 anthropic-messages 或 PICG_ANTHROPIC_PROVIDERS=none 均跳过
	const noSess = makeCtx("tcuni-claude", "claude-sonnet-5-5", dir).ctx;
	noSess.model.api = "anthropic-messages";
	assert.equal(hook({ payload: { messages: [] } }, noSess), undefined);

	const otherApi = makeCtx("tcuni-claude", "claude-sonnet-5-5", dir).ctx;
	otherApi.model.api = "openai-completions";
	otherApi.sessionManager = { getSessionId: () => sid };
	assert.equal(hook({ payload: { messages: [] } }, otherApi), undefined);

	process.env.PICG_ANTHROPIC_PROVIDERS = "none";
	assert.equal(hook({ payload: { messages: [] } }, ctx), undefined);

	const summary = summarizeLog(readLog(logFile));
	assert.match(summary, /已注入粘性会话（anthropic-sticky）：2 次/);
	assert.match(summary, /已有 user_id（anthropic-kept）：1 次/);

	delete process.env.PICG_ANTHROPIC_PROVIDERS;
	delete process.env.PICG_LOG;
	delete process.env.PICG_WIDGET_TTL;
	rmSync(dir, { recursive: true, force: true });
});
