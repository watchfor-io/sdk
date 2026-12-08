import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	DEFAULT_MAX_RETRY_DELAY_MS,
	parseRetryAfter,
	retryDelayMs,
	WatchFor,
	WatchForError,
} from "../typescript/src/client";

/**
 * Night QA 07#41: the SDKs had no retries and no way to walk a whole list.
 * All three now take an opt-in retry count (off by default — existing
 * callers see no change) and give every cursor-paginated list a lazy
 * iterator. The rules are the same in each SDK:
 *  - 429 is retried for every method (the API refused the call before
 *    doing anything), honouring Retry-After (seconds or an HTTP date);
 *  - 5xx, timeouts and network errors only for GET/PATCH/PUT/DELETE (the
 *    API documents PATCH as idempotent), or a POST that carries an
 *    Idempotency-Key — a plain POST could run twice;
 *  - other 4xx never; a Retry-After over the cap is not waited out;
 *  - iterators fetch the next page only when the current one is used up
 *    and stop when the API says there is none.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

// ── TypeScript (in process, fake fetch) ────────────────────────────

type Reply = {
	status: number;
	body?: unknown;
	headers?: Record<string, string>;
};

function scripted(replies: Array<Reply | Error>) {
	const calls: Array<{ method: string; url: string; idem?: string }> = [];
	let i = 0;
	const fake = (async (input: URL | RequestInfo, init?: RequestInit) => {
		const headers = (init?.headers ?? {}) as Record<string, string>;
		calls.push({
			method: init?.method ?? "GET",
			url: String(input),
			idem: headers["Idempotency-Key"],
		});
		const r = replies[Math.min(i++, replies.length - 1)]!;
		if (r instanceof Error) throw r;
		return new Response(r.body === undefined ? "" : JSON.stringify(r.body), {
			status: r.status,
			headers: { "content-type": "application/json", ...r.headers },
		});
	}) as typeof fetch;
	return { calls, fetch: fake };
}

const rateLimited = (retryAfter?: string): Reply => ({
	status: 429,
	body: { error: { code: "rate_limited", message: "slow down" } },
	headers: retryAfter ? { "Retry-After": retryAfter } : {},
});
const unavailable: Reply = {
	status: 503,
	body: { error: { code: "unavailable", message: "try later" } },
};
const ok: Reply = { status: 200, body: { object: "monitor", id: "m1" } };

/** Records the waits instead of sleeping. */
class Recording extends WatchFor {
	readonly waits: number[] = [];
	protected override sleep(ms: number): Promise<void> {
		this.waits.push(ms);
		return Promise.resolve();
	}
}

describe("npm SDK retries", () => {
	it("are off by default: a 429 is thrown after one call", async () => {
		const s = scripted([rateLimited("1"), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch });
		const err = await wf.monitors.get("m1").catch((e) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect(err.status).toBe(429);
		expect(s.calls).toHaveLength(1);
		expect(wf.waits).toEqual([]);
	});

	it("retry a 429 after Retry-After seconds", async () => {
		const s = scripted([rateLimited("2"), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 2 });
		await expect(wf.monitors.get("m1")).resolves.toMatchObject({ id: "m1" });
		expect(s.calls).toHaveLength(2);
		expect(wf.waits).toEqual([2000]);
	});

	it("retry a 429 on a POST too (nothing ran)", async () => {
		const s = scripted([rateLimited("1"), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 1 });
		await wf.monitors.pause("m1");
		expect(s.calls.map((c) => c.method)).toEqual(["POST", "POST"]);
	});

	it("read an HTTP-date Retry-After", async () => {
		const at = new Date(Date.now() + 5_000).toUTCString();
		const s = scripted([rateLimited(at), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 1 });
		await wf.summary();
		expect(wf.waits).toHaveLength(1);
		expect(wf.waits[0]).toBeGreaterThan(3_000);
		expect(wf.waits[0]).toBeLessThanOrEqual(5_000);
	});

	it("retry a 503 on a GET with growing, jittered backoff", async () => {
		const s = scripted([unavailable, unavailable, ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 3 });
		await wf.monitors.get("m1");
		expect(s.calls).toHaveLength(3);
		expect(wf.waits).toHaveLength(2);
		expect(wf.waits[0]).toBeGreaterThanOrEqual(250);
		expect(wf.waits[0]).toBeLessThanOrEqual(500);
		expect(wf.waits[1]).toBeGreaterThanOrEqual(500);
		expect(wf.waits[1]).toBeLessThanOrEqual(1000);
	});

	it("give up after maxRetries and throw the last error", async () => {
		const s = scripted([unavailable]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 2 });
		const err = await wf.summary().catch((e) => e);
		expect(err.status).toBe(503);
		expect(s.calls).toHaveLength(3);
	});

	it("never retry a 400", async () => {
		const s = scripted([
			{ status: 400, body: { error: { code: "invalid", message: "bad" } } },
			ok,
		]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 3 });
		const err = await wf.monitors.get("m1").catch((e) => e);
		expect(err.status).toBe(400);
		expect(s.calls).toHaveLength(1);
	});

	it("never retry a POST without an Idempotency-Key after a 5xx", async () => {
		const s = scripted([unavailable, ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 3 });
		const err = await wf.monitors
			.create({ name: "x", type: "http", target: "https://example.com" })
			.catch((e) => e);
		expect(err.status).toBe(503);
		expect(s.calls).toHaveLength(1);
	});

	it("retry a POST with an Idempotency-Key, sending the same key", async () => {
		const s = scripted([unavailable, ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 3 });
		await wf.monitors.create(
			{ name: "x", type: "http", target: "https://example.com" },
			"idem-1",
		);
		expect(s.calls.map((c) => c.idem)).toEqual(["idem-1", "idem-1"]);
	});

	it("retry a PATCH after a 5xx (idempotent by the API's own docs)", async () => {
		const s = scripted([unavailable, ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 1 });
		await wf.monitors.update("m1", { name: "x" });
		expect(s.calls.map((c) => c.method)).toEqual(["PATCH", "PATCH"]);
	});

	it("retry a network error on a GET, not on a plain POST", async () => {
		const down = () => new TypeError("fetch failed");
		const get = scripted([down(), ok]);
		await new Recording({
			apiKey: "k",
			fetch: get.fetch,
			maxRetries: 1,
		}).summary();
		expect(get.calls).toHaveLength(2);

		const post = scripted([down(), ok]);
		const err = await new Recording({
			apiKey: "k",
			fetch: post.fetch,
			maxRetries: 1,
		}).monitors
			.pause("m1")
			.catch((e) => e);
		// The fetch TypeError reaches the caller as the SDK's own error (#312).
		expect(err).toBeInstanceOf(WatchForError);
		expect([err.status, err.code]).toEqual([0, "network_error"]);
		expect(post.calls).toHaveLength(1);
	});

	it("don't wait out a Retry-After longer than the cap", async () => {
		const s = scripted([rateLimited("3600"), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 3 });
		const err = await wf.summary().catch((e) => e);
		expect(err.status).toBe(429);
		expect(err.retryAfterSeconds).toBe(3600);
		expect(wf.waits).toEqual([]);
		expect(s.calls).toHaveLength(1);
	});

	it("carry over to withOrganization()", async () => {
		// withOrganization() builds a plain client: a zero wait keeps it fast.
		const s = scripted([rateLimited("0"), ok]);
		const wf = new Recording({ apiKey: "k", fetch: s.fetch, maxRetries: 1 });
		await wf.withOrganization("org-2").summary();
		expect(s.calls).toHaveLength(2);
	});

	it("refuse a negative or fractional maxRetries", () => {
		expect(() => new WatchFor({ apiKey: "k", maxRetries: -1 })).toThrow(
			/maxRetries/,
		);
		expect(() => new WatchFor({ apiKey: "k", maxRetries: 1.5 })).toThrow(
			/maxRetries/,
		);
	});
});

describe("retry helpers", () => {
	it("parse Retry-After as seconds or an HTTP date", () => {
		const now = Date.parse("2015-10-21T07:27:40Z");
		expect(parseRetryAfter("17")).toBe(17);
		expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:00 GMT", now)).toBe(20);
		expect(parseRetryAfter("Wed, 21 Oct 2015 07:00:00 GMT", now)).toBe(0);
		expect(parseRetryAfter("soon")).toBeUndefined();
		expect(parseRetryAfter(null)).toBeUndefined();
	});

	it("back off exponentially up to the cap", () => {
		const max = () => 1;
		expect(retryDelayMs(0, undefined, DEFAULT_MAX_RETRY_DELAY_MS, max)).toBe(
			500,
		);
		expect(retryDelayMs(3, undefined, DEFAULT_MAX_RETRY_DELAY_MS, max)).toBe(
			4000,
		);
		expect(retryDelayMs(20, undefined, 30_000, max)).toBe(30_000);
		expect(retryDelayMs(0, 2, 30_000)).toBe(2000);
		expect(retryDelayMs(0, 31, 30_000)).toBeNull();
	});
});

/** Three pages by cursor: [1,2] → c2 → [3,4] → c3 → [5]. */
function pagedFetch(opts: { hasMoreOnLast?: boolean } = {}) {
	const urls: string[] = [];
	const fake = (async (input: URL | RequestInfo) => {
		const url = new URL(String(input));
		urls.push(url.pathname + url.search);
		const cursor = url.searchParams.get("cursor");
		const page =
			cursor === null
				? { data: [{ id: 1 }, { id: 2 }], has_more: true, next_cursor: "c2" }
				: cursor === "c2"
					? { data: [{ id: 3 }, { id: 4 }], has_more: true, next_cursor: "c3" }
					: {
							data: [{ id: 5 }],
							...(opts.hasMoreOnLast === undefined ? { has_more: false } : {}),
							next_cursor: null,
						};
		return new Response(JSON.stringify({ object: "list", ...page }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	return { urls, fetch: fake };
}

describe("npm SDK list iterators", () => {
	it("walk every page and stop on the last", async () => {
		const p = pagedFetch();
		const wf = new WatchFor({ apiKey: "k", fetch: p.fetch });
		const ids: number[] = [];
		for await (const i of wf.incidents.iterate({ status: "resolved" })) {
			ids.push((i as unknown as { id: number }).id);
		}
		expect(ids).toEqual([1, 2, 3, 4, 5]);
		expect(p.urls).toEqual([
			"/api/v1/incidents?status=resolved",
			"/api/v1/incidents?status=resolved&cursor=c2",
			"/api/v1/incidents?status=resolved&cursor=c3",
		]);
	});

	it("fetch lazily: breaking early stops fetching", async () => {
		const p = pagedFetch();
		const wf = new WatchFor({ apiKey: "k", fetch: p.fetch });
		const ids: number[] = [];
		for await (const m of wf.monitors.iterate({ tag: "prod", limit: 2 })) {
			ids.push((m as unknown as { id: number }).id);
			if (ids.length === 2) break;
		}
		expect(ids).toEqual([1, 2]);
		expect(p.urls).toEqual(["/api/v1/monitors?tag=prod&limit=2"]);
	});

	it("stop on a null next_cursor even without has_more", async () => {
		const p = pagedFetch({ hasMoreOnLast: true });
		const wf = new WatchFor({ apiKey: "k", fetch: p.fetch });
		let n = 0;
		for await (const _ of wf.monitors.iterateChecks("m1", { hours: 24 })) n++;
		expect(n).toBe(5);
		expect(p.urls.at(-1)).toBe("/api/v1/monitors/m1/checks?hours=24&cursor=c3");
	});

	it("cover every cursor-paginated list", async () => {
		const p = pagedFetch();
		const wf = new WatchFor({ apiKey: "k", fetch: p.fetch });
		const walks = [
			wf.monitors.iterate(),
			wf.monitors.iterateRuns("m1", { status: "failed" }),
			wf.monitors.iterateChecks("m1"),
			wf.incidents.iterate(),
			wf.hosts.iterate(),
			wf.notificationChannels.iterate(),
			wf.maintenanceWindows.iterate({ state: "upcoming" }),
			wf.contacts.iterate(),
			wf.contactGroups.iterate(),
			wf.statusPages.iterateAnnouncements("p1"),
			wf.iterateNotifications({ status: "failed" }),
			wf.iterateActivity({ entity_type: "monitor" }),
		];
		for (const walk of walks) {
			let n = 0;
			for await (const _ of walk) n++;
			expect(n).toBe(5);
		}
		const firstPages = p.urls.filter((u) => !u.includes("cursor="));
		expect(firstPages).toEqual([
			"/api/v1/monitors",
			"/api/v1/monitors/m1/runs?status=failed",
			"/api/v1/monitors/m1/checks",
			"/api/v1/incidents",
			"/api/v1/hosts",
			"/api/v1/notification-channels",
			"/api/v1/maintenance-windows?state=upcoming",
			"/api/v1/contacts",
			"/api/v1/contact-groups",
			"/api/v1/status-pages/p1/announcements",
			"/api/v1/notifications?status=failed",
			"/api/v1/activity?entity_type=monitor",
		]);
	});
});

// ── Python and Ruby (child processes against a local scripted server) ─

/**
 * Scenario by path: the last path segment (or `monitor_id`) picks the
 * script, so every test uses a fresh id and the hit counts don't mix.
 *  - `r429-*`: 429 (Retry-After 2), then 200
 *  - `r503-*`: 503, 503, then 200
 *  - `r400-*`: always 400
 *  - `pages-*` (as ?monitor_id=): three pages by cursor
 */
const hits = new Map<string, string[]>();
let server: Server;
let base = "";

beforeAll(async () => {
	server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://x");
		const scenario =
			url.searchParams.get("monitor_id") ??
			url.pathname.split("/").find((s) => /^(r429|r503|r400)-/.test(s)) ??
			"";
		const seen = hits.get(scenario) ?? [];
		seen.push(
			`${req.method} ${url.pathname}${url.search} idem=${req.headers["idempotency-key"] ?? "-"}`,
		);
		hits.set(scenario, seen);
		const n = seen.length;
		const send = (
			status: number,
			body: unknown,
			headers: Record<string, string> = {},
		) => {
			res.writeHead(status, { "content-type": "application/json", ...headers });
			res.end(JSON.stringify(body));
		};
		const fine = { object: "monitor", id: scenario };
		if (scenario.startsWith("r429-")) {
			return n === 1
				? send(
						429,
						{ error: { code: "rate_limited", message: "slow down" } },
						{ "Retry-After": "2" },
					)
				: send(200, fine);
		}
		if (scenario.startsWith("r503-")) {
			return n <= 2
				? send(503, { error: { code: "unavailable", message: "try later" } })
				: send(200, fine);
		}
		if (scenario.startsWith("r400-")) {
			return send(400, { error: { code: "invalid", message: "bad" } });
		}
		if (scenario.startsWith("pages-")) {
			const cursor = url.searchParams.get("cursor");
			const page =
				cursor === null
					? { data: [1, 2], has_more: true, next_cursor: "c2" }
					: cursor === "c2"
						? { data: [3, 4], has_more: true, next_cursor: "c3" }
						: { data: [5], has_more: false, next_cursor: null };
			return send(200, { object: "list", ...page });
		}
		send(404, { error: { code: "not_found", message: "no scenario" } });
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
	server?.close();
});

function run(
	cmd: string,
	argv: string[],
): Promise<{ out: string; err: string }> {
	return new Promise((resolve) => {
		const child = spawn(cmd, argv, {
			env: { ...process.env, LANG: "C.UTF-8" },
		});
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.stderr.on("data", (d) => {
			err += d;
		});
		child.on("close", () => resolve({ out, err }));
	});
}

let seq = 0;
const fresh = (prefix: string) => `${prefix}-${process.pid}-${++seq}`;

const pyPrelude = (retries: number) =>
	[
		"import json, sys, itertools",
		`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
		"from watchfor.client import WatchFor, WatchForError",
		`wf = WatchFor(api_key="k", base_url=${JSON.stringify(base)}, max_retries=${retries})`,
		"sleeps = []",
		"wf._sleep = sleeps.append",
		"def attempt(fn):",
		"    try:",
		"        fn()",
		"        return {'ok': True, 'sleeps': sleeps}",
		"    except WatchForError as e:",
		"        return {'ok': False, 'status': e.status, 'retry_after': e.retry_after, 'sleeps': sleeps}",
	].join("\n");

async function py(
	retries: number,
	body: string,
): Promise<Record<string, unknown>> {
	const { out, err } = await run("python3", [
		"-I",
		"-c",
		`${pyPrelude(retries)}\n${body}`,
	]);
	expect(err).toBe("");
	return JSON.parse(out.trim());
}

describe.skipIf(!python)("Python SDK retries and iterators", () => {
	it("retries are off by default", async () => {
		const id = fresh("r429");
		const r = await py(
			0,
			`print(json.dumps(attempt(lambda: wf.monitors.get("${id}"))))`,
		);
		expect(r).toMatchObject({ ok: false, status: 429, retry_after: 2 });
		expect(hits.get(id)).toHaveLength(1);
	});

	it("retry a 429 after Retry-After", async () => {
		const id = fresh("r429");
		const r = await py(
			2,
			`print(json.dumps(attempt(lambda: wf.monitors.get("${id}"))))`,
		);
		expect(r).toMatchObject({ ok: true, sleeps: [2] });
		expect(hits.get(id)).toHaveLength(2);
	});

	it("retry a 503 on a GET with backoff", async () => {
		const id = fresh("r503");
		const r = await py(
			3,
			`print(json.dumps(attempt(lambda: wf.monitors.get("${id}"))))`,
		);
		expect(r.ok).toBe(true);
		const sleeps = r.sleeps as number[];
		expect(sleeps).toHaveLength(2);
		expect(sleeps[0]).toBeGreaterThanOrEqual(0.25);
		expect(sleeps[0]).toBeLessThanOrEqual(0.5);
		expect(sleeps[1]).toBeGreaterThanOrEqual(0.5);
		expect(sleeps[1]).toBeLessThanOrEqual(1);
	});

	it("never retry a 400", async () => {
		const id = fresh("r400");
		const r = await py(
			3,
			`print(json.dumps(attempt(lambda: wf.monitors.get("${id}"))))`,
		);
		expect(r).toMatchObject({ ok: false, status: 400, sleeps: [] });
		expect(hits.get(id)).toHaveLength(1);
	});

	it("never retry a POST without an idempotency key after a 5xx; retry one with a key", async () => {
		const plain = fresh("r503");
		const r = await py(
			3,
			`print(json.dumps(attempt(lambda: wf.monitors.pause("${plain}"))))`,
		);
		expect(r).toMatchObject({ ok: false, status: 503 });
		expect(hits.get(plain)).toHaveLength(1);

		const keyed = fresh("r503");
		const k = await py(
			3,
			`print(json.dumps(attempt(lambda: wf.status_pages.create_announcement("${keyed}", {"title": "t", "body": "b"}, idempotency_key="idem-7"))))`,
		);
		expect(k.ok).toBe(true);
		expect(hits.get(keyed)).toEqual(
			Array(3).fill(
				`POST /api/v1/status-pages/${keyed}/announcements idem=idem-7`,
			),
		);
	});

	it("iter_all walks three pages, lazily", async () => {
		const all = fresh("pages");
		const r = await run("python3", [
			"-I",
			"-c",
			`${pyPrelude(0)}\nprint(json.dumps(list(wf.incidents.iter_all(monitor_id="${all}", status="resolved"))))`,
		]);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toEqual([1, 2, 3, 4, 5]);
		expect(hits.get(all)).toEqual([
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved idem=-`,
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved&cursor=c2 idem=-`,
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved&cursor=c3 idem=-`,
		]);

		const lazy = fresh("pages");
		const l = await run("python3", [
			"-I",
			"-c",
			`${pyPrelude(0)}\nprint(json.dumps(list(itertools.islice(wf.monitors.iter_all(monitor_id="${lazy}"), 2))))`,
		]);
		expect(JSON.parse(l.out)).toEqual([1, 2]);
		expect(hits.get(lazy)).toHaveLength(1);
	});

	it("every paginated list has a generator", async () => {
		const r = await run("python3", [
			"-I",
			"-c",
			[
				`sys_path = ${JSON.stringify(join(root, "python"))}`,
				"import sys; sys.path.insert(0, sys_path)",
				"from watchfor import WatchFor",
				"wf = WatchFor(api_key='k')",
				"names = ['monitors.iter_all', 'monitors.iter_runs', 'monitors.iter_checks', 'incidents.iter_all', 'hosts.iter_all', 'notification_channels.iter_all', 'maintenance_windows.iter_all', 'contacts.iter_all', 'contact_groups.iter_all', 'status_pages.iter_announcements', 'iter_notifications', 'iter_activity']",
				"missing = [n for n in names if not callable(eval('wf.' + n))]",
				"print(missing)",
			].join("\n"),
		]);
		expect(r.err).toBe("");
		expect(r.out.trim()).toBe("[]");
	});
});

const rbPrelude = (retries: number) =>
	[
		'require "json"',
		'require "watchfor/version"',
		'require "watchfor/client"',
		`WF = Watchfor::Client.new(api_key: "k", base_url: ${JSON.stringify(base)}, max_retries: ${retries})`,
		"SLEEPS = []",
		"def WF.sleep_for(s) = SLEEPS << s",
		"def attempt",
		"  yield",
		"  { ok: true, sleeps: SLEEPS }",
		"rescue Watchfor::Error => e",
		"  { ok: false, status: e.status, retry_after: e.retry_after, sleeps: SLEEPS }",
		"end",
	].join("\n");

async function rb(
	retries: number,
	body: string,
): Promise<Record<string, unknown>> {
	const { out, err } = await run("ruby", [
		"-I",
		join(root, "ruby/lib"),
		"-e",
		`${rbPrelude(retries)}\n${body}`,
	]);
	expect(err).toBe("");
	return JSON.parse(out.trim());
}

describe.skipIf(!ruby)("Ruby SDK retries and iterators", () => {
	it("retries are off by default", async () => {
		const id = fresh("r429");
		const r = await rb(
			0,
			`puts JSON.generate(attempt { WF.monitors.get("${id}") })`,
		);
		expect(r).toMatchObject({ ok: false, status: 429, retry_after: 2 });
		expect(hits.get(id)).toHaveLength(1);
	});

	it("retry a 429 after Retry-After", async () => {
		const id = fresh("r429");
		const r = await rb(
			2,
			`puts JSON.generate(attempt { WF.monitors.get("${id}") })`,
		);
		expect(r).toMatchObject({ ok: true, sleeps: [2] });
		expect(hits.get(id)).toHaveLength(2);
	});

	it("retry a 503 on a GET with backoff", async () => {
		const id = fresh("r503");
		const r = await rb(
			3,
			`puts JSON.generate(attempt { WF.monitors.get("${id}") })`,
		);
		expect(r.ok).toBe(true);
		const sleeps = r.sleeps as number[];
		expect(sleeps).toHaveLength(2);
		expect(sleeps[0]).toBeGreaterThanOrEqual(0.25);
		expect(sleeps[0]).toBeLessThanOrEqual(0.5);
		expect(sleeps[1]).toBeGreaterThanOrEqual(0.5);
		expect(sleeps[1]).toBeLessThanOrEqual(1);
	});

	it("never retry a 400", async () => {
		const id = fresh("r400");
		const r = await rb(
			3,
			`puts JSON.generate(attempt { WF.monitors.get("${id}") })`,
		);
		expect(r).toMatchObject({ ok: false, status: 400, sleeps: [] });
		expect(hits.get(id)).toHaveLength(1);
	});

	it("never retry a POST without an idempotency key after a 5xx; retry one with a key", async () => {
		const plain = fresh("r503");
		const r = await rb(
			3,
			`puts JSON.generate(attempt { WF.monitors.pause("${plain}") })`,
		);
		expect(r).toMatchObject({ ok: false, status: 503 });
		expect(hits.get(plain)).toHaveLength(1);

		const keyed = fresh("r503");
		const k = await rb(
			3,
			`puts JSON.generate(attempt { WF.status_pages.create_announcement("${keyed}", { title: "t", body: "b" }, idempotency_key: "idem-7") })`,
		);
		expect(k.ok).toBe(true);
		expect(hits.get(keyed)).toEqual(
			Array(3).fill(
				`POST /api/v1/status-pages/${keyed}/announcements idem=idem-7`,
			),
		);
	});

	it("each_item walks three pages, lazily", async () => {
		const all = fresh("pages");
		const r = await rb(
			0,
			`puts JSON.generate(WF.incidents.each_item(monitor_id: "${all}", status: "resolved").to_a)`,
		);
		expect(r).toEqual([1, 2, 3, 4, 5]);
		expect(hits.get(all)).toEqual([
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved idem=-`,
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved&cursor=c2 idem=-`,
			`GET /api/v1/incidents?monitor_id=${all}&status=resolved&cursor=c3 idem=-`,
		]);

		const lazy = fresh("pages");
		const l = await rb(
			0,
			`puts JSON.generate(WF.monitors.each_item(monitor_id: "${lazy}").first(2))`,
		);
		expect(l).toEqual([1, 2]);
		expect(hits.get(lazy)).toHaveLength(1);
	});

	it("every paginated list has an each_ method", async () => {
		const r = await rb(
			0,
			[
				"names = [[WF.monitors, :each_item], [WF.monitors, :each_run], [WF.monitors, :each_check], [WF.incidents, :each_item], [WF.hosts, :each_item], [WF.notification_channels, :each_item], [WF.maintenance_windows, :each_item], [WF.contacts, :each_item], [WF.contact_groups, :each_item], [WF.status_pages, :each_announcement], [WF, :each_notification], [WF, :each_activity]]",
				"puts JSON.generate(names.reject { |o, m| o.respond_to?(m) }.map(&:last))",
			].join("\n"),
		);
		expect(r).toEqual([]);
	});
});
