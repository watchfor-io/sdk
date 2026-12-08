import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WatchFor, WatchForError } from "../typescript/src/client";

/**
 * A 3xx answer is never followed, in any of the three SDKs. Following one
 * repeats the request at whatever address the answer names, and a client
 * that copies its headers (Python's urllib does) hands the API key to that
 * address — another host, or plain http. The SDKs raise the error instead,
 * with code `redirect`, the status, where the answer pointed and what to set
 * the base URL to; a 3xx is not retried.
 *
 * The base URL answers every call with a redirect to a second server on
 * another origin; that server must never see a request.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

type Hit = { method: string; path: string; authorization: string | null };

let redirecting: Server;
let elsewhere: Server;
let base = "";
let target = "";
const atBase: Hit[] = [];
const atTarget: Hit[] = [];

/** GET answers 301 (a moved site), POST 307 (method-preserving). */
const STATUS: Record<string, number> = { GET: 301, POST: 307 };

function hit(req: {
	method?: string;
	url?: string;
	headers: Record<string, unknown>;
}): Hit {
	return {
		method: req.method ?? "",
		path: new URL(req.url ?? "/", "http://x").pathname,
		authorization: (req.headers.authorization as string | undefined) ?? null,
	};
}

beforeAll(async () => {
	elsewhere = createServer((req, res) => {
		atTarget.push(hit(req));
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ ok: true }));
	});
	await new Promise<void>((r) => elsewhere.listen(0, "127.0.0.1", r));
	target = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;

	redirecting = createServer((req, res) => {
		atBase.push(hit(req));
		req.resume();
		req.on("end", () => {
			const path = new URL(req.url ?? "/", "http://x").pathname;
			res.writeHead(STATUS[req.method ?? "GET"] ?? 302, {
				Location: `${target}${path}`,
				"content-type": "text/html",
			});
			res.end("<html>Moved</html>");
		});
	});
	await new Promise<void>((r) => redirecting.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`;
});

afterAll(() => {
	redirecting?.close();
	elsewhere?.close();
});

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

const MONITOR = {
	name: "example.com",
	type: "http",
	target: "https://example.com",
	interval: 300,
	locations: ["loc-1"],
};

/** What each SDK must report for the two calls, and what must arrive where. */
function expectRefused(
	errors: { status: number; code: string; message: string }[],
) {
	expect(errors.map((e) => [e.status, e.code])).toEqual([
		[301, "redirect"],
		[307, "redirect"],
	]);
	expect(errors[0]?.message).toContain(`${target}/api/v1/summary`);
	expect(errors[1]?.message).toContain(`${target}/api/v1/monitors`);
	for (const e of errors) {
		expect(e.message).toMatch(/not followed/);
		expect(e.message).toMatch(/base[_ ]?url/i);
		expect(e.message).not.toContain("wf_live_");
	}
	// One request each at the base URL — no retry, although retries are on
	// and the POST carries an idempotency key — and nothing anywhere else.
	expect(atBase.map((h) => `${h.method} ${h.path}`)).toEqual([
		"GET /api/v1/summary",
		"POST /api/v1/monitors",
	]);
	expect(atTarget).toEqual([]);
}

describe("redirects are never followed", { concurrent: false }, () => {
	it("the second server is reachable (so 'nothing arrived' means something)", async () => {
		atTarget.length = 0;
		const res = await fetch(`${target}/ping`);
		expect(res.status).toBe(200);
		expect(atTarget).toHaveLength(1);
		atTarget.length = 0;
	});

	it("TypeScript", async () => {
		atBase.length = 0;
		atTarget.length = 0;
		const wf = new WatchFor({
			apiKey: "wf_live_x",
			baseUrl: base,
			maxRetries: 3,
		});
		const errors: WatchForError[] = [];
		for (const call of [
			() => wf.summary(),
			() => wf.monitors.create(MONITOR as never, "redirect-test"),
		]) {
			try {
				await call();
				throw new Error("expected a WatchForError");
			} catch (e) {
				expect(e).toBeInstanceOf(WatchForError);
				errors.push(e as WatchForError);
			}
		}
		expectRefused(errors);
	});

	it.skipIf(!python)("Python", async () => {
		atBase.length = 0;
		atTarget.length = 0;
		const out = await run("python3", [
			"-I",
			"-c",
			[
				"import sys, json",
				`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
				"from watchfor.client import WatchFor, WatchForError",
				`wf = WatchFor(api_key='wf_live_x', base_url=${JSON.stringify(base)}, max_retries=3)`,
				"wf._sleep = lambda s: None",
				`monitor = json.loads(${JSON.stringify(JSON.stringify(MONITOR))})`,
				"out = []",
				"for call in (lambda: wf.summary(), lambda: wf.monitors.create(monitor, idempotency_key='redirect-test')):",
				"    try:",
				"        call()",
				"        out.append({'status': -1, 'code': 'no error', 'message': ''})",
				"    except WatchForError as e:",
				"        out.append({'status': e.status, 'code': e.code, 'message': str(e)})",
				"print(json.dumps(out))",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expectRefused(JSON.parse(out.stdout));
	});

	it.skipIf(!ruby)("Ruby", async () => {
		atBase.length = 0;
		atTarget.length = 0;
		const out = await run("ruby", [
			"-I",
			join(root, "ruby/lib"),
			"-e",
			[
				'require "json"; require "watchfor"',
				`wf = Watchfor::Client.new(api_key: "wf_live_x", base_url: ${JSON.stringify(base)}, max_retries: 3)`,
				"def wf.sleep_for(_seconds) = nil",
				`monitor = JSON.parse(${JSON.stringify(JSON.stringify(MONITOR))})`,
				'out = [-> { wf.summary }, -> { wf.monitors.create(monitor, idempotency_key: "redirect-test") }].map do |call|',
				"  call.call",
				'  { status: -1, code: "no error", message: "" }',
				"rescue Watchfor::Error => e",
				"  { status: e.status, code: e.code, message: e.message }",
				"end",
				"puts JSON.generate(out)",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expectRefused(JSON.parse(out.stdout));
	});
});

describe("redirects in a browser", () => {
	// A browser hides a redirect that fetch was told not to follow: the
	// response is "opaqueredirect" with status 0 and no Location.
	it("TypeScript reports it as code redirect, status 0", async () => {
		let init: RequestInit | undefined;
		const fake = (async (_url: URL, i?: RequestInit) => {
			init = i;
			return {
				type: "opaqueredirect",
				status: 0,
				ok: false,
				headers: new Headers(),
				text: async () => "",
			} as unknown as Response;
		}) as typeof fetch;
		const wf = new WatchFor({
			apiKey: "wf_live_x",
			fetch: fake,
			maxRetries: 3,
		});
		const err = await wf.summary().catch((e: unknown) => e);
		expect(init?.redirect).toBe("manual");
		expect(err).toBeInstanceOf(WatchForError);
		const e = err as WatchForError;
		expect([e.status, e.code]).toEqual([0, "redirect"]);
		expect(e.message).toMatch(
			/redirect, which the browser hides — not followed/,
		);
		expect(e.message).toMatch(/baseUrl/);
	});
});

describe.skipIf(!python)("Python proxy settings", () => {
	// The opener that refuses redirects is built per request, so proxy
	// variables set after the import (and after the client) still apply.
	let proxy: Server;
	const proxied: string[] = [];
	beforeAll(async () => {
		proxy = createServer((req, res) => {
			proxied.push(req.url ?? "");
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify({ via: "proxy" }));
		});
		await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
	});
	afterAll(() => {
		proxy?.close();
	});

	it("are read when the call is made", async () => {
		const port = (proxy.address() as AddressInfo).port;
		const out = await run("python3", [
			"-I",
			"-c",
			[
				"import os, sys, json",
				"for k in ('http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY', 'all_proxy', 'ALL_PROXY'):",
				"    os.environ.pop(k, None)",
				`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
				"from watchfor.client import WatchFor",
				// Port 1: nothing listens there; only the proxy can answer.
				"wf = WatchFor(api_key='wf_live_x', base_url='http://localhost:1')",
				`os.environ['http_proxy'] = 'http://127.0.0.1:${port}'`,
				"print(json.dumps(wf.summary()))",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(out.code).toBe(0);
		expect(JSON.parse(out.stdout)).toEqual({ via: "proxy" });
		expect(proxied).toEqual(["http://localhost:1/api/v1/summary"]);
	});
});
