import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WatchFor } from "../typescript/src/client";

/**
 * SDKs 0.31.0 — the notification-channel write API and the bulk read, the
 * same in TypeScript, Python and Ruby:
 *
 *   notificationChannels.create / update / delete / test
 *   monitors.list({ ids, include })      contactGroups.list({ include })
 *
 * Each client is run against a local server that records what arrives, so
 * the method, path, body, Idempotency-Key and query string are the real
 * ones. A list (`ids`, `include`) must travel as ONE comma-separated value:
 * the API reads `ids=a,b`, never `ids=a&ids=b` or a language's own
 * rendering of a list.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

const GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";

interface Seen {
	method: string;
	path: string;
	query: Record<string, string[]>;
	idempotencyKey: string | null;
	body: unknown;
}

const seen: Seen[] = [];
let server: Server;
let base = "";

function answer(method: string, path: string): unknown {
	if (path.endsWith("/test")) {
		return {
			object: "notification_channel_test",
			channel_id: 12,
			severity: "warning",
			ok: true,
			error: null,
		};
	}
	if (method === "DELETE")
		return { object: "deleted", id: "12", deleted: true };
	if (path.startsWith("/api/v1/notification-channels")) {
		return {
			object: "notification_channel",
			id: 12,
			name: "Platform Slack",
			type: "slack",
			config: { webhook_url: "__redacted__" },
			contact_group_ids: [GROUP],
		};
	}
	return { object: "list", data: [], has_more: false, next_cursor: null };
}

beforeAll(async () => {
	server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			const url = new URL(req.url ?? "/", "http://localhost");
			const query: Record<string, string[]> = {};
			for (const key of new Set(url.searchParams.keys())) {
				query[key] = url.searchParams.getAll(key);
			}
			const text = Buffer.concat(chunks).toString("utf8");
			seen.push({
				method: req.method ?? "",
				path: url.pathname,
				query,
				idempotencyKey: (req.headers["idempotency-key"] as string) ?? null,
				body: text ? JSON.parse(text) : null,
			});
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(answer(req.method ?? "", url.pathname)));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
	server?.close();
});

/** Run a script without blocking the event loop the server lives on. */
function run(
	cmd: string,
	args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, { env: { ...process.env } });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d: Buffer) => {
			stdout += d.toString();
		});
		child.stderr.on("data", (d: Buffer) => {
			stderr += d.toString();
		});
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

const CREATE_BODY = {
	name: "Platform Slack",
	type: "slack" as const,
	config: { webhook_url: "https://hooks.slack.com/services/T0/B0/x" },
	contactGroupIds: [GROUP],
};

/** What every SDK must have sent for the same eight calls. */
const EXPECTED: Seen[] = [
	{
		method: "POST",
		path: "/api/v1/notification-channels",
		query: {},
		idempotencyKey: "platform-slack",
		body: CREATE_BODY,
	},
	{
		method: "PATCH",
		path: "/api/v1/notification-channels/12",
		query: {},
		idempotencyKey: null,
		body: { name: "Platform Slack (ops)", isDefault: true },
	},
	{
		method: "POST",
		path: "/api/v1/notification-channels/12/test",
		query: {},
		idempotencyKey: "test-1",
		body: { severity: "critical" },
	},
	{
		method: "POST",
		path: "/api/v1/notification-channels/12/test",
		query: {},
		idempotencyKey: null,
		body: null,
	},
	{
		method: "DELETE",
		path: "/api/v1/notification-channels/12",
		query: {},
		idempotencyKey: null,
		body: null,
	},
	{
		method: "DELETE",
		path: "/api/v1/notification-channels/12",
		query: { force: ["true"] },
		idempotencyKey: null,
		body: null,
	},
	{
		method: "GET",
		path: "/api/v1/monitors",
		query: {
			ids: [`${M1},${M2}`],
			include: ["config,alert_rules"],
			limit: ["100"],
		},
		idempotencyKey: null,
		body: null,
	},
	{
		method: "GET",
		path: "/api/v1/monitors",
		query: { ids: [`${M1},${M2}`], include: ["alert_rules"] },
		idempotencyKey: null,
		body: null,
	},
	{
		method: "GET",
		path: "/api/v1/contact-groups",
		query: { include: ["members"] },
		idempotencyKey: null,
		body: null,
	},
];

describe("SDK 0.31.0: channel writes and the bulk read", {
	concurrent: false,
}, () => {
	it("TypeScript sends the documented requests", async () => {
		seen.length = 0;
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		const created = await wf.notificationChannels.create(
			CREATE_BODY,
			"platform-slack",
		);
		// Typed from the spec: the id is a number, the secret comes back masked.
		const id: number | undefined = created.id;
		expect(id).toBe(12);
		expect(created.config?.webhook_url).toBe("__redacted__");
		expect(created.contact_group_ids).toEqual([GROUP]);
		await wf.notificationChannels.update(12, {
			name: "Platform Slack (ops)",
			isDefault: true,
		});
		const sent = await wf.notificationChannels.test(
			12,
			{ severity: "critical" },
			"test-1",
		);
		expect(sent.ok).toBe(true);
		await wf.notificationChannels.test(12);
		const deleted = await wf.notificationChannels.delete(12);
		expect(deleted.deleted).toBe(true);
		await wf.notificationChannels.delete(12, { force: true });
		await wf.monitors.list({
			ids: [M1, M2],
			include: ["config", "alert_rules"],
			limit: 100,
		});
		await wf.monitors.list({ ids: `${M1},${M2}`, include: "alert_rules" });
		await wf.contactGroups.list({ include: "members" });
		expect(seen).toEqual(EXPECTED);
	});

	it("the TypeScript iterator keeps ids and include on every page", async () => {
		seen.length = 0;
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		for await (const _ of wf.monitors.iterate({
			ids: [M1, M2],
			include: ["config"],
		})) {
			// The server answers one empty page.
		}
		expect(seen.map((s) => s.query)).toEqual([
			{ ids: [`${M1},${M2}`], include: ["config"] },
		]);
	});

	it.skipIf(!python)("Python sends the same requests", async () => {
		seen.length = 0;
		const out = await run("python3", [
			"-I",
			"-c",
			[
				"import sys, json",
				`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
				"from watchfor.client import WatchFor",
				`wf = WatchFor(api_key='wf_live_x', base_url=${JSON.stringify(base)})`,
				`body = json.loads(${JSON.stringify(JSON.stringify(CREATE_BODY))})`,
				"created = wf.notification_channels.create(body, idempotency_key='platform-slack')",
				"assert created['id'] == 12, created",
				"wf.notification_channels.update(12, {'name': 'Platform Slack (ops)', 'isDefault': True})",
				"sent = wf.notification_channels.test(12, severity='critical', idempotency_key='test-1')",
				"assert sent['ok'] is True, sent",
				"wf.notification_channels.test(12)",
				"wf.notification_channels.delete(12)",
				"wf.notification_channels.delete(12, force=True)",
				`wf.monitors.list(ids=['${M1}', '${M2}'], include=['config', 'alert_rules'], limit=100)`,
				`wf.monitors.list(ids='${M1},${M2}', include='alert_rules')`,
				"wf.contact_groups.list(include='members')",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expect(seen).toEqual(EXPECTED);
	});

	it.skipIf(!ruby)("Ruby sends the same requests", async () => {
		seen.length = 0;
		const out = await run("ruby", [
			"-I",
			join(root, "ruby/lib"),
			"-e",
			[
				'require "json"; require "watchfor"',
				`wf = Watchfor::Client.new(api_key: "wf_live_x", base_url: ${JSON.stringify(base)})`,
				`body = JSON.parse(${JSON.stringify(JSON.stringify(CREATE_BODY))})`,
				'created = wf.notification_channels.create(body, idempotency_key: "platform-slack")',
				'raise created.inspect unless created["id"] == 12',
				'wf.notification_channels.update(12, { name: "Platform Slack (ops)", isDefault: true })',
				'sent = wf.notification_channels.test(12, severity: "critical", idempotency_key: "test-1")',
				'raise sent.inspect unless sent["ok"] == true',
				"wf.notification_channels.test(12)",
				"wf.notification_channels.delete(12)",
				"wf.notification_channels.delete(12, force: true)",
				`wf.monitors.list(ids: ["${M1}", "${M2}"], include: %w[config alert_rules], limit: 100)`,
				`wf.monitors.list(ids: "${M1},${M2}", include: "alert_rules")`,
				'wf.contact_groups.list(include: "members")',
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expect(seen).toEqual(EXPECTED);
	});

	it("the three READMEs show the alert route and the bulk read", () => {
		const ts = readFileSync(join(root, "typescript/README.md"), "utf8");
		const py = readFileSync(join(root, "python/README.md"), "utf8");
		const rb = readFileSync(join(root, "ruby/README.md"), "utf8");
		expect(ts).toContain("wf.notificationChannels.create(");
		expect(ts).toContain("wf.notificationChannels.test(");
		expect(ts).toContain('include: ["config", "alert_rules"]');
		for (const readme of [py, rb]) {
			expect(readme).toContain("wf.notification_channels.create(");
			expect(readme).toContain("wf.notification_channels.test(");
			expect(readme).toMatch(/alert_rules/);
		}
		for (const readme of [ts, py, rb]) {
			expect(readme).not.toMatch(/workspace/i);
		}
	});
});
