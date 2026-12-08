import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WatchFor, WatchForError } from "../typescript/src/client";

/**
 * SDK weak spot after #312 (reg4-api): the npm SDK serialised the request
 * body inside the guard that turns a failed connection into
 * `network_error`. A body JSON can't carry (a BigInt, a circular object)
 * was reported as a network failure — and with retries on, a PATCH was
 * "retried" without ever reaching the network. It is now serialised once,
 * before the first attempt, and refused as status 0 `invalid_request`,
 * never retried — like an id refused before sending.
 *
 * The Python and Ruby SDKs serialise before their network guard already
 * (json.dumps / JSON.generate run before the retry loop), so neither can
 * report a body error as network_error.
 */

/** Records the fetches and the retry waits; every fetch answers 200. */
class Recording extends WatchFor {
	readonly waits: number[] = [];
	readonly bodies: Array<string | undefined> = [];
	constructor(maxRetries = 0) {
		const bodies: Array<string | undefined> = [];
		super({
			apiKey: "wf_live_x",
			maxRetries,
			fetch: (async (_input: URL | RequestInfo, init?: RequestInit) => {
				bodies.push(init?.body as string | undefined);
				return new Response(JSON.stringify({ object: "monitor", id: "m1" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}) as typeof fetch,
		});
		this.bodies = bodies;
	}
	protected override sleep(ms: number): Promise<void> {
		this.waits.push(ms);
		return Promise.resolve();
	}
}

describe("npm SDK request bodies", { concurrent: false }, () => {
	it("a BigInt in the body is invalid_request, nothing sent, never retried", async () => {
		const wf = new Recording(3);
		const err = await wf.monitors
			.update("m1", { config: { packetSize: 10n } })
			.catch((e: unknown) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect(err).toMatchObject({ status: 0, code: "invalid_request" });
		expect((err as Error).message).toMatch(
			/^The request body can't be sent as JSON \(.*BigInt.*\) \(PATCH \/monitors\/m1\); nothing was sent\.$/,
		);
		expect(wf.bodies).toEqual([]);
		expect(wf.waits).toEqual([]);
	});

	it("a circular body is refused the same way", async () => {
		const wf = new Recording(2);
		const config: Record<string, unknown> = {};
		config.self = config;
		const err = await wf.monitors
			.create({
				name: "Shop",
				type: "http",
				target: "https://example.com",
				config,
			})
			.catch((e: unknown) => e);
		expect(err).toMatchObject({ status: 0, code: "invalid_request" });
		// One line, whatever the runtime's own message looks like.
		expect((err as Error).message).toMatch(
			/^The request body can't be sent as JSON \([^\n]*circular[^\n]*\) \(POST \/monitors\); nothing was sent\.$/i,
		);
		expect(wf.bodies).toEqual([]);
		expect(wf.waits).toEqual([]);
	});

	it("a body that serialises is sent once, as JSON", async () => {
		const wf = new Recording(2);
		await wf.monitors.update("m1", { name: "Shop", tags: ["prod"] });
		expect(wf.bodies).toEqual(['{"name":"Shop","tags":["prod"]}']);
		expect(wf.waits).toEqual([]);
	});

	it("a request without a body sends none", async () => {
		const wf = new Recording();
		await wf.monitors.get("m1");
		expect(wf.bodies).toEqual([undefined]);
	});
});

// The other two SDKs: the same body fails before any network code runs, so
// it is the language's own error (as for any other bad argument) — never
// network_error, never a retry. Nothing listens on 127.0.0.1:9.
const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

describe.skipIf(!python)("Python SDK request bodies", () => {
	it("a circular body raises before sending, not a retried network_error", () => {
		const code = [
			"import json, sys",
			`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
			"from watchfor.client import WatchFor, WatchForError",
			'wf = WatchFor(api_key="k", base_url="http://127.0.0.1:9", max_retries=3)',
			"sleeps = []",
			"wf._sleep = sleeps.append",
			"body = {}",
			'body["self"] = body',
			"try:",
			'    wf.request("PATCH", "/monitors/m1", body=body)',
			"    out = {'raised': None}",
			"except WatchForError as e:",
			"    out = {'raised': 'WatchForError', 'code': e.code}",
			"except Exception as e:",
			"    out = {'raised': type(e).__name__}",
			"out['sleeps'] = len(sleeps)",
			"print(json.dumps(out))",
		].join("\n");
		const r = spawnSync("python3", ["-I", "-c", code], { encoding: "utf8" });
		expect(r.stderr).toBe("");
		expect(JSON.parse(r.stdout)).toEqual({ raised: "ValueError", sleeps: 0 });
	});
});

describe.skipIf(!ruby)("Ruby SDK request bodies", () => {
	it("a circular body raises before sending, not a retried network_error", () => {
		const code = [
			'require "json"',
			'require "watchfor/version"',
			'require "watchfor/client"',
			'wf = Watchfor::Client.new(api_key: "k", base_url: "http://127.0.0.1:9", max_retries: 3)',
			"SLEEPS = []",
			"def wf.sleep_for(s) = SLEEPS << s",
			"body = {}",
			'body["self"] = body',
			"out = begin",
			'  wf.request("PATCH", "/monitors/m1", body: body)',
			"  { raised: nil }",
			"rescue Watchfor::Error => e",
			'  { raised: "Watchfor::Error", code: e.code }',
			"rescue StandardError => e",
			"  { raised: e.class.name }",
			"end",
			"puts JSON.generate(out.merge(sleeps: SLEEPS.size))",
		].join("\n");
		const r = spawnSync(
			"ruby",
			["-I", join(root, "ruby/lib"), "-e", code],
			{ encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		expect(JSON.parse(r.stdout)).toEqual({
			raised: "JSON::NestingError",
			sleeps: 0,
		});
	});
});
