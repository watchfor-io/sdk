import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	assertSecureBaseUrl,
	WatchFor,
	WatchForError,
} from "../typescript/src/client";

/**
 * The three CLIs behave the same, checked against all three packages:
 *  - the three CLIs take the same commands and options, refuse an unknown
 *    option (the Ruby CLI ignored --status, a search and --failed and
 *    printed the unfiltered list), print the API's JSON with --json (the
 *    TypeScript CLI ignored it) and share exit codes (2 = wrong usage);
 *  - an http:// base URL is refused before the key is sent (except
 *    localhost);
 *  - the TypeScript SDK times out (30 s default, like Python and Ruby).
 * Regressions fixed in 0.26.0:
 *  - piped --json output stopped at 64 KiB in the TypeScript CLI
 *    (`watchfor --json monitor-types | wc -c` printed 65536): it called
 *    process.exit() before stdout drained into the pipe;
 *  - `monitors --limit` was refused by the TypeScript CLI (exit 2) while the
 *    Python and Ruby CLIs took it.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

/** A monitor-types answer well past the 64 KiB pipe buffer (~1.4 MB). */
const BIG_LIST = {
	object: "list",
	data: Array.from({ length: 5000 }, (_, i) => ({
		type: `type-${i}`,
		label: `Monitor type ${i} `.padEnd(240, "·"),
		target_format: "url",
	})),
	has_more: false,
};

/** Check rows as the API returns them: the deprecated prober name in
 *  `location`, the public location next to it. */
const CHECKS_WITH_LOCATIONS = {
	object: "list",
	data: [
		{
			timestamp: "2026-11-24T10:00:00.000Z",
			success: true,
			duration_ms: 120,
			location: "prober-vno-07",
			location_id: "5b0c8a52-9f7e-4c1a-8d3e-2f6a1b9c0d11",
			location_name: "Vilnius, Lithuania",
		},
		{
			timestamp: "2026-11-24T09:59:00.000Z",
			success: false,
			duration_ms: 5000,
			location: "prober-old-01",
			error: "timeout",
		},
		{
			timestamp: "2026-11-24T09:58:00.000Z",
			success: false,
			duration_ms: 310,
			location_name: "Frankfurt, Germany",
			error: "x509: certificate signed by unknown authority",
			error_code: "tls_chain_incomplete",
		},
	],
	has_more: false,
};

/** GET /v1/locations on a whole-regions plan (Free). */
const LOCATIONS_WHOLE_REGIONS = {
	object: "list",
	data: [
		{
			id: "9f31c2ab-0000-4000-8000-000000000001",
			object: "location",
			name: "Frankfurt, Germany",
			city: "Frankfurt",
			region: "Europe",
			country: "Germany",
			country_code: "DE",
			browser: false,
			capabilities: ["ipv6"],
		},
		{
			id: "9f31c2ab-0000-4000-8000-000000000002",
			object: "location",
			name: "Vilnius, Lithuania (Browser)",
			city: "Vilnius",
			region: "Europe",
			country: "Lithuania",
			country_code: "LT",
			browser: true,
			capabilities: ["chromium", "playwright"],
		},
	],
	has_more: false,
	whole_regions_only: true,
};

const seen: string[] = [];
let server: Server;
let base = "";
let tsCli = "";

beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		res.setHeader("content-type", "application/json");
		if (req.url?.startsWith("/api/v1/meta/monitor-types")) {
			res.end(JSON.stringify(BIG_LIST));
			return;
		}
		if (req.url?.startsWith("/api/v1/monitors/m-loc/checks")) {
			res.end(JSON.stringify(CHECKS_WITH_LOCATIONS));
			return;
		}
		if (req.url?.startsWith("/api/v1/locations")) {
			res.end(JSON.stringify(LOCATIONS_WHOLE_REGIONS));
			return;
		}
		res.end(
			JSON.stringify(
				req.url?.startsWith("/api/v1/summary")
					? {
							object: "summary",
							monitors: {
								total: 1,
								up: 1,
								down: 0,
								paused: 0,
								health_score: 100,
							},
							incidents: {
								firing: 0,
								firing_critical: 0,
								acknowledged: 0,
								started_24h: 0,
							},
						}
					: { object: "list", data: [], has_more: false },
			),
		);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	// The TS CLI, bundled once (it reads ../package.json for --version).
	const dir = mkdtempSync(join(tmpdir(), "wf-cli-"));
	mkdirSync(join(dir, "bin"));
	writeFileSync(join(dir, "package.json"), '{"version":"0.0.0-test"}');
	tsCli = join(dir, "bin", "cli.mjs");
	const built = spawnSync(
		join(root, "node_modules/.bin/esbuild"),
		[
			join(root, "typescript/src/cli.ts"),
			"--bundle",
			"--platform=node",
			"--format=esm",
			`--outfile=${tsCli}`,
		],
		{ encoding: "utf8" },
	);
	if (built.status !== 0) throw new Error(built.stderr);
}, 60_000);

afterAll(() => {
	server?.close();
});

type Cli = "ts" | "py" | "rb";
const clis: Cli[] = [
	"ts",
	...(python ? (["py"] as const) : []),
	...(ruby ? (["rb"] as const) : []),
];

function run(
	cli: Cli,
	args: string[],
	env: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const [cmd, argv, extraEnv] =
		cli === "ts"
			? ["node", [tsCli, ...args], {}]
			: cli === "py"
				? [
						"python3",
						["-m", "watchfor.cli", ...args],
						{ PYTHONPATH: join(root, "python") },
					]
				: [
						"ruby",
						[
							"-I",
							join(root, "ruby/lib"),
							join(root, "ruby/exe/watchfor"),
							...args,
						],
						{},
					];
	return new Promise((resolve) => {
		const child = spawn(cmd, argv as string[], {
			env: {
				...process.env,
				WATCHFOR_API_KEY: "wf_live_test",
				WATCHFOR_BASE_URL: base,
				WATCHFOR_ORGANIZATION: "",
				...extraEnv,
				...env,
			},
		});
		let stdout = "";
		let stderr = "";
		// Decode as a stream: a multi-byte character can span two chunks.
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

async function lastRequest(cli: Cli, args: string[]) {
	seen.length = 0;
	const out = await run(cli, args);
	expect(out.code, `${cli} ${args.join(" ")}: ${out.stderr}`).toBe(0);
	return new URL(`http://x${seen.at(-1)?.split(" ")[1] ?? ""}`);
}

describe.each(clis)("%s CLI", { concurrent: false }, (cli) => {
	it("incidents --status firing --limit 5 reaches the API", async () => {
		const url = await lastRequest(cli, [
			"incidents",
			"--status",
			"firing",
			"--limit",
			"5",
		]);
		expect(url.pathname).toBe("/api/v1/incidents");
		expect(url.searchParams.get("status")).toBe("firing");
		expect(url.searchParams.get("limit")).toBe("5");
	});
	it("monitors <query> searches", async () => {
		const url = await lastRequest(cli, ["monitors", "example.com"]);
		expect(url.searchParams.get("q")).toBe("example.com");
	});
	it("monitors --limit n is taken and listed in the help", async () => {
		const url = await lastRequest(cli, [
			"monitors",
			"example.com",
			"--limit",
			"5",
		]);
		expect(url.pathname).toBe("/api/v1/monitors");
		expect(url.searchParams.get("q")).toBe("example.com");
		expect(url.searchParams.get("limit")).toBe("5");
		// The Python CLI lists each command's options under `<command> --help`.
		const help = await run(
			cli,
			cli === "py" ? ["monitors", "--help"] : ["help"],
		);
		expect(help.code).toBe(0);
		expect(help.stdout).toMatch(
			cli === "py" ? /--limit/ : /monitors \[query\] \[--limit n\]/,
		);
	});
	it("piped --json output larger than the pipe buffer arrives whole", async () => {
		const out = await run(cli, ["--json", "monitor-types"]);
		expect(out.code, out.stderr).toBe(0);
		expect(out.stdout.length).toBeGreaterThan(1_000_000);
		expect(JSON.parse(out.stdout)).toEqual(BIG_LIST);
	});
	it("checks <id> --failed asks for failed checks only", async () => {
		const url = await lastRequest(cli, ["checks", "m-1", "--failed"]);
		expect(url.pathname).toBe("/api/v1/monitors/m-1/checks");
		expect(url.searchParams.get("success")).toBe("false");
	});
	it("--json prints the API's JSON (also after the command)", async () => {
		const out = await run(cli, ["summary", "--json"]);
		expect(out.code).toBe(0);
		expect(JSON.parse(out.stdout)).toMatchObject({ object: "summary" });
	});
	it("plan, locations and monitor-types exist", async () => {
		for (const [cmd, path] of [
			["plan", "/api/v1/plan"],
			["locations", "/api/v1/locations"],
			["monitor-types", "/api/v1/meta/monitor-types"],
		] as const) {
			const url = await lastRequest(cli, ["--json", cmd]);
			expect(url.pathname).toBe(path);
		}
	});
	it("an unknown option is wrong usage (2), and nothing is sent", async () => {
		seen.length = 0;
		const out = await run(cli, ["incidents", "--bogus", "x"]);
		expect(out.code).toBe(2);
		expect(seen).toHaveLength(0);
	});
	it("an http:// base URL is refused before the key is sent", async () => {
		seen.length = 0;
		const out = await run(cli, ["summary"], {
			WATCHFOR_BASE_URL: "http://example.com",
		});
		expect(out.code).toBe(2);
		expect(out.stderr).toMatch(/https:\/\//);
	});
});

describe("TypeScript CLI readable output", () => {
	// SDK 0.34.0: on a whole-regions plan (Free) one city alone is refused,
	// so the list says to send every id of a region; --json stays the API's.
	it("locations says when the plan checks from whole regions", async () => {
		const out = await run("ts", ["locations"]);
		expect(out.code, out.stderr).toBe(0);
		const lines = out.stdout.trim().split("\n");
		expect(lines[0]).toContain("Frankfurt, Germany");
		expect(lines[0]).toContain("Europe");
		expect(lines.at(-1)).toMatch(
			/^Your plan checks from whole regions: give a monitor every id of a region/,
		);
		const json = await run("ts", ["--json", "locations"]);
		expect(JSON.parse(json.stdout)).toEqual(LOCATIONS_WHOLE_REGIONS);
	});

	// Before 0.27.0 `watchfor checks <id>` printed the prober's name
	// (`location`, deprecated in the API) where the dashboard, MCP and the
	// public tools name the location.
	it("checks <id> names the location, never the prober", async () => {
		const out = await run("ts", ["checks", "m-loc"]);
		expect(out.code, out.stderr).toBe(0);
		const [first, second] = out.stdout.trim().split("\n");
		expect(first).toContain("Vilnius, Lithuania");
		expect(first).not.toContain("prober-vno-07");
		// A row without location_name (an older API) still says where it ran.
		expect(second).toContain("prober-old-01");
	});

	// SDK 0.33.0: a failed check's stable code comes before the raw error,
	// so `watchfor checks <id> --failed | grep tls_` finds them.
	it("checks <id> shows a failure's error_code before the raw error", async () => {
		const out = await run("ts", ["checks", "m-loc"]);
		expect(out.code, out.stderr).toBe(0);
		const lines = out.stdout.trim().split("\n");
		expect(lines[2]).toContain(
			"Frankfurt, Germany  [tls_chain_incomplete] x509: certificate signed by unknown authority",
		);
		// No code, no brackets.
		expect(lines[1]).not.toContain("[");
	});
});

describe("TypeScript SDK", () => {
	it("refuses http:// except on localhost", () => {
		expect(() => assertSecureBaseUrl("http://watchfor.io")).toThrow(
			/must use https/,
		);
		expect(
			() => new WatchFor({ apiKey: "k", baseUrl: "http://watchfor.io" }),
		).toThrow(/must use https/);
		for (const ok of [
			"https://watchfor.io",
			"http://localhost:3000",
			"http://127.0.0.1:8080",
			"http://[::1]:3000",
		])
			expect(() => assertSecureBaseUrl(ok)).not.toThrow();
	});
	it("times out a stalled request instead of hanging", async () => {
		const wf = new WatchFor({
			apiKey: "k",
			timeoutMs: 50,
			fetch: ((_u: unknown, init?: RequestInit) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					);
				})) as typeof fetch,
		});
		const err = await wf.summary().catch((e: unknown) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect((err as WatchForError).code).toBe("timeout");
	});
	// SDK 0.34.0: locations() is typed, so the README's "every id of a
	// region" example needs no casts.
	it("locations() is typed: a region's ids and whole_regions_only", async () => {
		const wf = new WatchFor({
			apiKey: "k",
			fetch: (async () =>
				new Response(JSON.stringify(LOCATIONS_WHOLE_REGIONS), {
					headers: { "content-type": "application/json" },
				})) as typeof fetch,
		});
		const { data, whole_regions_only } = await wf.locations();
		const europe: string[] = data
			.filter((l) => l.region === "Europe" && !l.browser)
			.map((l) => l.id);
		expect(europe).toEqual(["9f31c2ab-0000-4000-8000-000000000001"]);
		expect(whole_regions_only).toBe(true);
	});
	it("sends a User-Agent with its version", async () => {
		let ua: string | undefined;
		const wf = new WatchFor({
			apiKey: "k",
			fetch: (async (_u: unknown, init?: RequestInit) => {
				ua = (init?.headers as Record<string, string> | undefined)?.[
					"User-Agent"
				];
				return new Response("{}", {
					headers: { "content-type": "application/json" },
				});
			}) as typeof fetch,
		});
		await wf.summary();
		expect(ua).toMatch(/^watchfor-js\/\d+\.\d+\.\d+$/);
	});
});

describe.runIf(python)("Python SDK", () => {
	it("refuses http:// except on localhost", () => {
		const out = spawnSync(
			"python3",
			[
				"-c",
				"from watchfor import WatchFor\ntry:\n  WatchFor('k', base_url='http://watchfor.io')\nexcept ValueError as e: print('refused', e)\nWatchFor('k', base_url='http://localhost:3000'); print('local ok')",
			],
			{
				encoding: "utf8",
				env: { ...process.env, PYTHONPATH: join(root, "python") },
			},
		);
		expect(out.stdout).toMatch(/refused base_url must use https/);
		expect(out.stdout).toMatch(/local ok/);
	});
});

describe.runIf(ruby)("Ruby SDK", () => {
	it("refuses http:// except on localhost", () => {
		const out = spawnSync(
			"ruby",
			[
				"-I",
				join(root, "ruby/lib"),
				"-e",
				"require 'watchfor'\nbegin\n  Watchfor::Client.new(api_key: 'k', base_url: 'http://watchfor.io')\nrescue ArgumentError => e\n  puts \"refused #{e.message}\"\nend\nWatchfor::Client.new(api_key: 'k', base_url: 'http://localhost:3000'); puts 'local ok'",
			],
			{ encoding: "utf8" },
		);
		expect(out.stdout).toMatch(/refused base_url must use https/);
		expect(out.stdout).toMatch(/local ok/);
	});
});
