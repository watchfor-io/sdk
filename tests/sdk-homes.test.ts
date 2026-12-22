import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HomeDetail, WatchFor } from "../typescript/src/client";

/**
 * SDKs 0.35.0 — Homes, the same in TypeScript, Python and Ruby. Each client
 * runs against a local server that records what arrives, so the method,
 * path, query string and body are the real ones.
 *
 * Registering a home (POST /homes) and its list of checks
 * (PUT /homes/{id}/checks) are Home Assistant's: the SDKs leave them out on
 * purpose, and a test here keeps it so.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

const HOME = "0b0f6a41-0000-4000-8000-000000000001";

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
	if (path === `/api/v1/homes/${HOME}/checks`)
		return { checks: [{ key: "leak", status: "problem" }] };
	if (path.endsWith("/alerting")) return { rows: [], checks: [] };
	if (path.endsWith("/test-alert")) return { results: [] };
	if (path.endsWith("/alert-route"))
		return method === "GET"
			? { recipients: [], nobody_told: true }
			: { kind: "telegram", status: "pending", link: "https://t.me/x" };
	return { object: "home", id: HOME, name: "Lake house", status: "up" };
}

/** Two pages of homes: the iterators must follow next_cursor. */
function homesPage(cursor: string | null): unknown {
	return cursor
		? {
				object: "list",
				data: [{ id: "h2" }],
				has_more: false,
				next_cursor: null,
			}
		: {
				object: "list",
				data: [{ id: "h1" }],
				has_more: true,
				next_cursor: "p2",
			};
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
			// As the API answers a delete: 204, no body.
			if (req.method === "DELETE") {
				res.statusCode = 204;
				res.end();
				return;
			}
			res.setHeader("content-type", "application/json");
			res.end(
				JSON.stringify(
					url.pathname === "/api/v1/homes"
						? homesPage(url.searchParams.get("cursor"))
						: answer(req.method ?? "", url.pathname),
				),
			);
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

const SETTINGS = {
	name: "Lake house",
	silence_seconds: 600,
	quiet_start: "23:00",
	quiet_end: null,
};
const ALERTING = {
	rows: [{ row_key: "devices_offline" as const, urgency: "digest" as const }],
	overrides: [
		{ key: "leak", urgency: "critical" as const },
		{ key: "backup", clear: true as const },
	],
};

const call = (
	method: string,
	path: string,
	over: Partial<Pick<Seen, "query" | "body">> = {},
): Seen => ({
	method,
	path: `/api/v1${path}`,
	query: {},
	idempotencyKey: null,
	body: null,
	...over,
});
const home = `/homes/${HOME}`;

/** What every SDK must have sent for the same calls. */
const EXPECTED: Seen[] = [
	call("GET", "/homes", { query: { limit: ["1"] } }),
	call("GET", "/homes", { query: { limit: ["1"], cursor: ["p2"] } }),
	call("GET", home),
	call("GET", `${home}/checks`),
	call("PATCH", home, { body: SETTINGS }),
	call("GET", `${home}/alerting`),
	call("PATCH", `${home}/alerting`, { body: ALERTING }),
	call("POST", `${home}/test-alert`, { body: { row: "safety" } }),
	call("GET", `${home}/alert-route`),
	call("POST", `${home}/alert-route`, { body: { kind: "telegram" } }),
	call("POST", `${home}/pause`, { body: { reason: "user" } }),
	call("POST", `${home}/resume`, { body: { reason: "user" } }),
	call("DELETE", home),
];

describe("SDK 0.35.0: homes", { concurrent: false }, () => {
	it("TypeScript sends the documented requests", async () => {
		seen.length = 0;
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		const ids: string[] = [];
		for await (const h of wf.homes.iterate({ limit: 1 })) ids.push(h.id);
		expect(ids).toEqual(["h1", "h2"]);
		// Typed from the spec: `host` only on one home, a check has a status.
		const detail: HomeDetail = await wf.homes.get(HOME);
		expect(detail.name).toBe("Lake house");
		const { checks } = await wf.homes.checks(HOME);
		expect(checks[0]?.status).toBe("problem");
		await wf.homes.update(HOME, SETTINGS);
		await wf.homes.alerting(HOME);
		await wf.homes.updateAlerting(HOME, ALERTING);
		await wf.homes.testAlert(HOME, "safety");
		expect((await wf.homes.alertRoute(HOME)).nobody_told).toBe(true);
		await wf.homes.startAlertRoute(HOME, "telegram");
		await wf.homes.pause(HOME);
		await wf.homes.resume(HOME);
		expect(await wf.homes.delete(HOME)).toBeUndefined();
		expect(seen).toEqual(EXPECTED);
	});

	it.skipIf(!python)("Python sends the same", async () => {
		seen.length = 0;
		const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(root, "python"))})
from watchfor import WatchFor
wf = WatchFor("wf_live_x", base_url=${JSON.stringify(base)})
H = ${JSON.stringify(HOME)}
assert [h["id"] for h in wf.homes.iter_all(limit=1)] == ["h1", "h2"]
assert wf.homes.get(H)["name"] == "Lake house"
assert wf.homes.checks(H)["checks"][0]["status"] == "problem"
wf.homes.update(H, json.loads(${JSON.stringify(JSON.stringify(SETTINGS))}))
wf.homes.alerting(H)
wf.homes.update_alerting(H, json.loads(${JSON.stringify(JSON.stringify(ALERTING))}))
wf.homes.test_alert(H, "safety")
assert wf.homes.alert_route(H)["nobody_told"] is True
wf.homes.start_alert_route(H, "telegram")
wf.homes.pause(H)
wf.homes.resume(H)
wf.homes.delete(H)
assert not hasattr(wf.homes, "create") and not hasattr(wf.homes, "replace_checks")
print("ok")
`;
		const r = await run("python3", ["-c", code]);
		expect(r.stderr).toBe("");
		expect(r.stdout.trim()).toBe("ok");
		expect(seen).toEqual(EXPECTED);
	});

	it.skipIf(!ruby)("Ruby sends the same", async () => {
		seen.length = 0;
		const code = `
require "json"
require "watchfor"
wf = Watchfor::Client.new(api_key: "wf_live_x", base_url: ${JSON.stringify(base)})
h = ${JSON.stringify(HOME)}
ids = []
wf.homes.each_item(limit: 1) { |x| ids << x["id"] }
raise ids.inspect unless ids == %w[h1 h2]
raise "name" unless wf.homes.get(h)["name"] == "Lake house"
raise "checks" unless wf.homes.checks(h)["checks"][0]["status"] == "problem"
wf.homes.update(h, JSON.parse('${JSON.stringify(SETTINGS)}'))
wf.homes.alerting(h)
wf.homes.update_alerting(h, JSON.parse('${JSON.stringify(ALERTING)}'))
wf.homes.test_alert(h, "safety")
raise "route" unless wf.homes.alert_route(h)["nobody_told"] == true
wf.homes.start_alert_route(h, "telegram")
wf.homes.pause(h)
wf.homes.resume(h)
wf.homes.delete(h)
raise "create" if wf.homes.respond_to?(:create)
puts "ok"
`;
		const r = await run("ruby", ["-I", join(root, "ruby/lib"), "-e", code]);
		expect(r.stderr).toBe("");
		expect(r.stdout.trim()).toBe("ok");
		expect(seen).toEqual(EXPECTED);
	});

	it("registering a home and its list of checks stay Home Assistant's", () => {
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		expect(Object.keys(wf.homes)).not.toContain("create");
		expect(Object.keys(wf.homes)).not.toContain("replaceChecks");
	});
});
