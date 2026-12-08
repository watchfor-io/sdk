import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WatchFor } from "../typescript/src/client";

/**
 * `variables.put` sends `secret` only when the caller sets it.
 *
 * The Python and Ruby SDKs used to send `secret: false` whenever it was left
 * out, so rotating a secret with only a new value asked the API to store it
 * as a plain variable (night QA 2026-11-20). Left out, the API keeps what the
 * variable already is.
 */

const root = join(__dirname, "..");

describe("TypeScript SDK variables.put", () => {
	it("sends the body as given, without adding secret", async () => {
		const bodies: string[] = [];
		const fake = (async (_input: URL | RequestInfo, init?: RequestInit) => {
			bodies.push(String(init?.body));
			return new Response(JSON.stringify({ object: "variable" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;
		const wf = new WatchFor({ apiKey: "wf_live_x", fetch: fake });
		await wf.variables.put("API_TOKEN", { value: "rotated" });
		await wf.variables.put("API_TOKEN", { value: "v", secret: true });
		expect(bodies.map((b) => JSON.parse(b))).toEqual([
			{ value: "rotated" },
			{ value: "v", secret: true },
		]);
	});
});

const EXPECTED = [
	{ value: "rotated" },
	{ value: "v", secret: true },
	{ value: "v", secret: false },
	{ secret: true },
];

const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

describe.skipIf(!python)("Python SDK variables.put", () => {
	it("omits secret unless the caller sets it", () => {
		const out = spawnSync(
			"python3",
			[
				"-I",
				"-c",
				[
					"import sys, json",
					`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
					"from watchfor.client import WatchFor",
					"wf = WatchFor(api_key='wf_live_x')",
					"sent = []",
					"wf.request = lambda method, path, **kw: sent.append(kw.get('body'))",
					"wf.variables.put('API_TOKEN', value='rotated')",
					"wf.variables.put('API_TOKEN', value='v', secret=True)",
					"wf.variables.put('API_TOKEN', value='v', secret=False)",
					"wf.variables.put('API_TOKEN', secret=True)",
					"print(json.dumps(sent))",
				].join("\n"),
			],
			{ encoding: "utf8" },
		);
		expect(out.stderr).toBe("");
		expect(JSON.parse(out.stdout)).toEqual(EXPECTED);
	});
});

describe.skipIf(!ruby)("Ruby SDK variables.put", () => {
	it("omits secret unless the caller sets it", () => {
		const out = spawnSync(
			"ruby",
			[
				"-I",
				join(root, "ruby/lib"),
				"-e",
				[
					'require "json"; require "watchfor/version"; require "watchfor/client"',
					'wf = Watchfor::Client.new(api_key: "wf_live_x")',
					"sent = []",
					"wf.define_singleton_method(:request) { |_m, _p, **kw| sent << kw[:body] }",
					'wf.variables.put("API_TOKEN", value: "rotated")',
					'wf.variables.put("API_TOKEN", value: "v", secret: true)',
					'wf.variables.put("API_TOKEN", value: "v", secret: false)',
					'wf.variables.put("API_TOKEN", secret: true)',
					"puts JSON.generate(sent)",
				].join("\n"),
			],
			{ encoding: "utf8" },
		);
		expect(out.stderr).toBe("");
		expect(JSON.parse(out.stdout)).toEqual(EXPECTED);
	});
});
