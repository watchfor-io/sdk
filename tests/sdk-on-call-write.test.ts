import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WatchFor } from "../typescript/src/client";
import { SDK_VERSION } from "../typescript/src/version";

/**
 * SDKs 0.32.0 — the on-call write API, the same in TypeScript, Python and
 * Ruby:
 *
 *   members.list({ email })
 *   onCall.schedules.create / get / update / delete({ force })
 *   onCall.overrides.create / delete
 *   onCall.escalationPolicies.list / get / create / update / delete({ force })
 *   contactGroups.update(id, { escalationPolicyId })
 *
 * Each client is run against a local server that records what arrives, so
 * the method, path, query string, body and Idempotency-Key are the real
 * ones. The existing `onCall.get()` must keep working next to the new
 * groups.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

const ADA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const BO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const GROUP = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";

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
	if (method === "DELETE")
		return { object: "deleted", id: "40", deleted: true };
	if (path.endsWith("/overrides")) {
		return {
			id: 46,
			object: "oncall_override",
			schedule_id: 40,
			user: { id: BO, name: "Bo", email: "bo@example.com" },
			from: "2026-12-06T18:00:00.000Z",
			until: "2026-12-07T08:00:00.000Z",
			active: false,
		};
	}
	if (path.startsWith("/api/v1/on-call/schedules")) {
		return {
			id: 40,
			object: "oncall_schedule",
			name: "Primary",
			timezone: "Europe/Vilnius",
			enabled: true,
			layers: [{ position: 0, rotation: "weekly", participant_ids: [ADA] }],
		};
	}
	if (/\/on-call\/escalation-policies\/\d+$/.test(path) || method === "POST") {
		return {
			id: 47,
			object: "escalation_policy",
			name: "Critical",
			repeat_count: 1,
			steps: [],
			contact_groups: [],
		};
	}
	if (path === `/api/v1/contact-groups/${GROUP}`) {
		return { id: GROUP, object: "contact_group", escalation_policy_id: 47 };
	}
	if (path === "/api/v1/members") {
		return {
			object: "list",
			data: [
				{
					id: ADA,
					object: "member",
					name: "Ada",
					email: "ada@example.com",
					role: "owner",
					reachable: true,
				},
			],
			has_more: false,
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

const SCHEDULE = {
	name: "Primary",
	timezone: "Europe/Vilnius",
	layers: [
		{
			rotation: "weekly" as const,
			handoffTime: "09:30",
			anchorDate: "2026-11-30",
			participants: [ADA, BO],
		},
		{
			rotation: "custom" as const,
			intervalDays: 3,
			anchorDate: "2026-12-01",
			participants: [BO],
			restrictions: { start: "18:00", end: "08:00", days: [6, 7] },
		},
	],
};
const SCHEDULE_PATCH = { name: "Primary EU", enabled: false };
const OVERRIDE = {
	userId: BO,
	from: "2026-12-06T18:00:00Z",
	until: "2026-12-07T08:00:00Z",
};
const POLICY = {
	name: "Critical",
	repeatCount: 1,
	steps: [
		{ waitMinutes: 0, targets: [{ type: "oncall" as const, scheduleId: 40 }] },
		{
			waitMinutes: 10,
			targets: [
				{ type: "user" as const, userId: ADA },
				{ type: "channel" as const, channelId: 7 },
			],
		},
	],
};
const POLICY_PATCH = {
	steps: [{ waitMinutes: 5, targets: [{ type: "user" as const, userId: BO }] }],
};

const call = (
	method: string,
	path: string,
	over: Partial<Omit<Seen, "method" | "path">> = {},
): Seen => ({
	method,
	path: `/api/v1${path}`,
	query: {},
	idempotencyKey: null,
	body: null,
	...over,
});

/** What every SDK must have sent for the same eighteen calls. */
const EXPECTED: Seen[] = [
	call("GET", "/members"),
	call("GET", "/members", { query: { email: ["ada@example.com"] } }),
	call("GET", "/on-call"),
	call("POST", "/on-call/schedules", {
		idempotencyKey: "oncall-primary",
		body: SCHEDULE,
	}),
	call("GET", "/on-call/schedules/40"),
	call("PATCH", "/on-call/schedules/40", { body: SCHEDULE_PATCH }),
	call("PATCH", "/on-call/schedules/40", {
		query: { force: ["true"] },
		body: { enabled: false },
	}),
	call("POST", "/on-call/schedules/40/overrides", {
		idempotencyKey: "cover-tonight",
		body: OVERRIDE,
	}),
	call("DELETE", "/on-call/schedules/40/overrides/46"),
	call("GET", "/on-call/escalation-policies"),
	call("POST", "/on-call/escalation-policies", {
		idempotencyKey: "policy-critical",
		body: POLICY,
	}),
	call("GET", "/on-call/escalation-policies/47"),
	call("PATCH", "/on-call/escalation-policies/47", { body: POLICY_PATCH }),
	call("PATCH", `/contact-groups/${GROUP}`, {
		body: { escalationPolicyId: 47 },
	}),
	call("DELETE", "/on-call/escalation-policies/47"),
	call("DELETE", "/on-call/escalation-policies/47", {
		query: { force: ["true"] },
	}),
	call("DELETE", "/on-call/schedules/40"),
	call("DELETE", "/on-call/schedules/40", { query: { force: ["true"] } }),
];

describe("SDK 0.32.0: on-call writes", { concurrent: false }, () => {
	// On-call writes arrived in 0.32.0; later releases keep them. The three
	// versions agreeing is tests/sdk-versions.test.ts's job.
	it("the three SDKs are on 0.32.0 or later", () => {
		const atLeast = (v: string) => {
			const [major = 0, minor = 0] = v.split(".").map(Number);
			return major > 0 || minor >= 32;
		};
		expect(atLeast(SDK_VERSION), SDK_VERSION).toBe(true);
		const pkg = JSON.parse(readFileSync(join(root, "typescript/package.json"), "utf8"))
			.version as string;
		expect(atLeast(pkg), pkg).toBe(true);
		const py = readFileSync(join(root, "python/watchfor/_version.py"), "utf8");
		const rb = readFileSync(
			join(root, "ruby/lib/watchfor/version.rb"),
			"utf8",
		);
		for (const src of [py, rb]) {
			const v = src.match(/"(\d+\.\d+\.\d+)"/)?.[1] ?? "0.0.0";
			expect(atLeast(v), v).toBe(true);
		}
	});

	it("TypeScript sends the documented requests", async () => {
		seen.length = 0;
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		await wf.members.list();
		const found = await wf.members.list({ email: "ada@example.com" });
		// Typed from the spec: a member id is a string, a schedule id a number.
		const memberId: string | undefined = found.data[0]?.id;
		expect(memberId).toBe(ADA);
		await wf.onCall.get();
		const schedule = await wf.onCall.schedules.create(
			SCHEDULE,
			"oncall-primary",
		);
		const scheduleId: number | undefined = schedule.id;
		expect(scheduleId).toBe(40);
		expect(schedule.layers?.[0]?.participant_ids).toEqual([ADA]);
		await wf.onCall.schedules.get(40);
		await wf.onCall.schedules.update(40, SCHEDULE_PATCH);
		await wf.onCall.schedules.update(40, { enabled: false }, { force: true });
		const override = await wf.onCall.overrides.create(
			40,
			OVERRIDE,
			"cover-tonight",
		);
		expect(override.user.id).toBe(BO);
		await wf.onCall.overrides.delete(40, override.id);
		await wf.onCall.escalationPolicies.list();
		const policy = await wf.onCall.escalationPolicies.create(
			POLICY,
			"policy-critical",
		);
		expect(policy.repeat_count).toBe(1);
		await wf.onCall.escalationPolicies.get(policy.id);
		await wf.onCall.escalationPolicies.update(policy.id, POLICY_PATCH);
		const group = await wf.contactGroups.update(GROUP, {
			escalationPolicyId: policy.id,
		});
		expect(group.escalation_policy_id).toBe(47);
		await wf.onCall.escalationPolicies.delete(47);
		await wf.onCall.escalationPolicies.delete(47, { force: true });
		await wf.onCall.schedules.delete(40);
		const deleted = await wf.onCall.schedules.delete(40, { force: true });
		expect(deleted.deleted).toBe(true);
		expect(seen).toEqual(EXPECTED);
	});

	it("the TypeScript bodies take the server's defaults as optional", () => {
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		// Compile-time: no handoffTime, enabled or repeatCount needed; null
		// detaches a contact group's policy.
		const create: Parameters<typeof wf.onCall.schedules.create>[0] = {
			name: "Minimal",
			timezone: "UTC",
			layers: [
				{ rotation: "daily", anchorDate: "2026-12-06", participants: [ADA] },
			],
		};
		const policy: Parameters<typeof wf.onCall.escalationPolicies.create>[0] = {
			name: "Minimal",
			steps: [{ waitMinutes: 0, targets: [{ type: "user", userId: ADA }] }],
		};
		const detach: Parameters<typeof wf.contactGroups.update>[1] = {
			escalationPolicyId: null,
		};
		expect([create.layers.length, policy.steps.length, detach]).toEqual([
			1,
			1,
			{ escalationPolicyId: null },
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
				`load = lambda text: json.loads(text)`,
				"wf.members.list()",
				"found = wf.members.list(email='ada@example.com')",
				`assert found['data'][0]['id'] == '${ADA}', found`,
				"wf.on_call.get()",
				`schedule = wf.on_call.schedules.create(load(${JSON.stringify(JSON.stringify(SCHEDULE))}), idempotency_key='oncall-primary')`,
				"assert schedule['id'] == 40, schedule",
				"wf.on_call.schedules.get(40)",
				`wf.on_call.schedules.update(40, load(${JSON.stringify(JSON.stringify(SCHEDULE_PATCH))}))`,
				"wf.on_call.schedules.update(40, {'enabled': False}, force=True)",
				`override = wf.on_call.overrides.create(40, load(${JSON.stringify(JSON.stringify(OVERRIDE))}), idempotency_key='cover-tonight')`,
				"wf.on_call.overrides.delete(40, override['id'])",
				"wf.on_call.escalation_policies.list()",
				`policy = wf.on_call.escalation_policies.create(load(${JSON.stringify(JSON.stringify(POLICY))}), idempotency_key='policy-critical')`,
				"wf.on_call.escalation_policies.get(policy['id'])",
				`wf.on_call.escalation_policies.update(policy['id'], load(${JSON.stringify(JSON.stringify(POLICY_PATCH))}))`,
				`wf.contact_groups.update('${GROUP}', {'escalationPolicyId': policy['id']})`,
				"wf.on_call.escalation_policies.delete(47)",
				"wf.on_call.escalation_policies.delete(47, force=True)",
				"wf.on_call.schedules.delete(40)",
				"wf.on_call.schedules.delete(40, force=True)",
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
				"wf.members.list",
				'found = wf.members.list(email: "ada@example.com")',
				`raise found.inspect unless found["data"][0]["id"] == "${ADA}"`,
				"wf.on_call.get",
				`schedule = wf.on_call.schedules.create(JSON.parse(${JSON.stringify(JSON.stringify(SCHEDULE))}), idempotency_key: "oncall-primary")`,
				'raise schedule.inspect unless schedule["id"] == 40',
				"wf.on_call.schedules.get(40)",
				`wf.on_call.schedules.update(40, JSON.parse(${JSON.stringify(JSON.stringify(SCHEDULE_PATCH))}))`,
				"wf.on_call.schedules.update(40, { enabled: false }, force: true)",
				`override = wf.on_call.overrides.create(40, JSON.parse(${JSON.stringify(JSON.stringify(OVERRIDE))}), idempotency_key: "cover-tonight")`,
				'wf.on_call.overrides.delete(40, override["id"])',
				"wf.on_call.escalation_policies.list",
				`policy = wf.on_call.escalation_policies.create(JSON.parse(${JSON.stringify(JSON.stringify(POLICY))}), idempotency_key: "policy-critical")`,
				'wf.on_call.escalation_policies.get(policy["id"])',
				`wf.on_call.escalation_policies.update(policy["id"], JSON.parse(${JSON.stringify(JSON.stringify(POLICY_PATCH))}))`,
				`wf.contact_groups.update("${GROUP}", { escalationPolicyId: policy["id"] })`,
				"wf.on_call.escalation_policies.delete(47)",
				"wf.on_call.escalation_policies.delete(47, force: true)",
				"wf.on_call.schedules.delete(40)",
				"wf.on_call.schedules.delete(40, force: true)",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expect(seen).toEqual(EXPECTED);
	});

	it("the three READMEs show on-call as code", () => {
		const ts = readFileSync(join(root, "typescript/README.md"), "utf8");
		const py = readFileSync(join(root, "python/README.md"), "utf8");
		const rb = readFileSync(join(root, "ruby/README.md"), "utf8");
		expect(ts).toContain('wf.members.list({ email: "ada@example.com" })');
		expect(ts).toContain("wf.onCall.schedules.create(");
		expect(ts).toContain("wf.onCall.escalationPolicies.create(");
		expect(ts).toContain("escalationPolicyId: policy.id");
		for (const readme of [py, rb]) {
			expect(readme).toContain("wf.members.list(email");
			expect(readme).toContain("wf.on_call.schedules.create(");
			expect(readme).toContain("wf.on_call.escalation_policies.create(");
			expect(readme).toMatch(/escalationPolicyId/);
		}
		for (const readme of [ts, py, rb]) {
			expect(readme).not.toMatch(/workspace/i);
		}
	});
});
