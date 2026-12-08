import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeBaseUrl, WatchFor, WatchForError } from "../typescript/src/client";

/**
 * One WATCHFOR_BASE_URL works for all three SDKs: the origin and the full
 * `/api/v1` base are the same thing everywhere. A non-JSON answer (an HTML
 * page from a wrong base URL or a proxy) raises a short, actionable error
 * instead of dumping the page or returning null.
 */

const root = join(__dirname, "..");

function client(
	baseUrl: string | undefined,
	respond: () => Response = () =>
		new Response('{"object":"summary"}', {
			status: 200,
			headers: { "content-type": "application/json" },
		}),
) {
	const urls: string[] = [];
	const wf = new WatchFor({
		apiKey: "wf_live_x",
		baseUrl,
		fetch: (async (input: URL | RequestInfo) => {
			urls.push(String(input));
			return respond();
		}) as typeof fetch,
	});
	return { wf, urls };
}

describe("npm SDK base URL", () => {
	it.each([
		[undefined, "https://watchfor.io"],
		["https://watchfor.io", "https://watchfor.io"],
		["https://watchfor.io/", "https://watchfor.io"],
		["https://watchfor.io/api/v1", "https://watchfor.io"],
		["https://watchfor.io/api/v1/", "https://watchfor.io"],
		["http://localhost:3000/api/v1", "http://localhost:3000"],
	])("%s → %s", (input, origin) => {
		expect(normalizeBaseUrl(input)).toBe(origin);
	});

	it("never doubles /api/v1 when given the full base", async () => {
		const { wf, urls } = client("http://localhost:3000/api/v1");
		await wf.summary();
		expect(urls[0]).toBe("http://localhost:3000/api/v1/summary");
	});
});

describe("npm SDK non-JSON responses", () => {
	const html = () =>
		new Response("<!DOCTYPE html><html><body>Not found</body></html>", {
			status: 404,
			headers: { "content-type": "text/html" },
		});

	it("an HTML error page becomes a short message pointing at the base URL", async () => {
		const { wf } = client("https://example.com", html);
		const err = await wf.summary().catch((e) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect(err.code).toBe("http_error");
		expect(err.message).toContain("base URL");
		expect(err.message).not.toContain("<!DOCTYPE");
	});

	it("an HTML 200 is an invalid_response error, not a silent null", async () => {
		const { wf } = client(
			"https://example.com",
			() =>
				new Response("<html>hi</html>", {
					status: 200,
					headers: { "content-type": "text/html" },
				}),
		);
		const err = await wf.summary().catch((e) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect(err.code).toBe("invalid_response");
	});

	it("an API error keeps its code, message and Retry-After", async () => {
		const { wf } = client(
			undefined,
			() =>
				new Response(
					JSON.stringify({
						error: { code: "rate_limited", message: "slow down" },
					}),
					{ status: 429, headers: { "Retry-After": "17" } },
				),
		);
		const err = await wf.summary().catch((e) => e);
		expect(err.code).toBe("rate_limited");
		expect(err.message).toBe("slow down");
		expect(err.retryAfterSeconds).toBe(17);
	});
});

const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

describe.skipIf(!python)("Python SDK base URL", () => {
	it("accepts the origin and the full base alike", () => {
		const out = spawnSync(
			"python3",
			[
				"-I",
				"-c",
				[
					"import sys",
					`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
					"from watchfor.client import normalize_base_url as n",
					"print('|'.join(n(x) for x in [None, 'https://watchfor.io', 'https://watchfor.io/', 'https://watchfor.io/api/v1', 'https://watchfor.io/api/v1/']))",
				].join("\n"),
			],
			{ encoding: "utf8" },
		);
		expect(out.stderr).toBe("");
		expect(out.stdout.trim().split("|")).toEqual(
			Array(5).fill("https://watchfor.io/api/v1"),
		);
	});
});

describe.skipIf(!ruby)("Ruby SDK base URL", () => {
	it("accepts the origin and the full base alike", () => {
		const out = spawnSync(
			"ruby",
			[
				"-I",
				join(root, "ruby/lib"),
				"-e",
				'require "watchfor/version"; require "watchfor/client"; puts [nil, "https://watchfor.io", "https://watchfor.io/", "https://watchfor.io/api/v1", "https://watchfor.io/api/v1/"].map { |x| Watchfor.normalize_base_url(x) }.join("|")',
			],
			{ encoding: "utf8" },
		);
		expect(out.stderr).toBe("");
		expect(out.stdout.trim().split("|")).toEqual(
			Array(5).fill("https://watchfor.io/api/v1"),
		);
	});
});
