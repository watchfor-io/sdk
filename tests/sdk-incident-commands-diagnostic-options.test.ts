import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type DiagnosticOptions,
	type DiagnosticSlug,
	type IncidentWithCommand,
	WatchFor,
	WatchForError,
} from "../typescript/src/client";
import type { components } from "../typescript/src/schema";

/**
 * SDKs 0.33.0, from the API description of 2026-12-07:
 *
 *  - incidents.acknowledge / resolve can answer 202 with the incident as it
 *    is now and `command.status: "queued"` (the alerting pipeline was
 *    behind), or 503 `service_unavailable` with Retry-After when the
 *    command could not be stored — nothing was done. All three SDKs take an
 *    idempotency key on both, and retry that 503 like a 429 (any method):
 *    the API promises nothing ran. A 503 without that code (a proxy, a
 *    deploy) still follows the 5xx rule: a plain POST is not sent twice.
 *  - TypeScript: `diagnostics.run()` options are typed per check from the
 *    spec's DiagnosticOptions<Slug> schemas, e.g. the ports
 *    `post-quantum-check` may probe.
 *
 * Every client runs against a local server that records what arrives.
 *
 * Incident ids pick the scenario:
 *  - 1xxx: the first call is a 503 service_unavailable (Retry-After 1),
 *          then 202 with a queued command;
 *  - 2xxx: always 503 with another code (no promise that nothing ran);
 *  - 3xxx: 200, the command applied.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

interface Hit {
	method: string;
	path: string;
	idem: string | null;
}

const hits = new Map<string, Hit[]>();
let server: Server;
let base = "";

function incident(id: number, status: string) {
	return {
		id,
		object: "incident",
		status,
		severity: "critical",
		message: "Example down",
	};
}

beforeAll(async () => {
	server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (
			status: number,
			body: unknown,
			headers: Record<string, string> = {},
		) => {
			res.writeHead(status, { "content-type": "application/json", ...headers });
			res.end(JSON.stringify(body));
		};
		req.resume();
		req.on("end", () => {
			if (url.pathname.startsWith("/api/v1/diagnostics/")) {
				return send(200, {
					object: "diagnostic_run",
					tool: "post-quantum-check",
					target: "example.com",
					success: true,
				});
			}
			const m = url.pathname.match(
				/^\/api\/v1\/incidents\/(\d+)\/(acknowledge|resolve)$/,
			);
			if (!m) {
				return send(404, { error: { code: "not_found", message: "no route" } });
			}
			const id = m[1] as string;
			const action = m[2] as "acknowledge" | "resolve";
			const seen = hits.get(id) ?? [];
			seen.push({
				method: req.method ?? "",
				path: url.pathname,
				idem: (req.headers["idempotency-key"] as string) ?? null,
			});
			hits.set(id, seen);
			const n = Number(id);
			if (n >= 1000 && n < 2000) {
				if (seen.length === 1) {
					return send(
						503,
						{
							error: {
								code: "service_unavailable",
								message: "Could not queue the acknowledgement; retry",
							},
						},
						{ "Retry-After": "1" },
					);
				}
				return send(202, {
					...incident(n, "firing"),
					command: {
						id: "3f1c2b8e-9a4d-4e7f-8c21-5b6a0d9e4f12",
						type: action,
						status: "queued",
					},
				});
			}
			if (n >= 2000 && n < 3000) {
				return send(503, {
					error: { code: "unavailable", message: "upstream down" },
				});
			}
			return send(200, {
				...incident(n, action === "resolve" ? "resolved" : "acknowledged"),
				command: {
					id: "0b7d4f2a-1c3e-4a5b-9d8e-7f6a5b4c3d21",
					type: action,
					status: "applied",
				},
			});
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
	server?.close();
});

/** Records the waits instead of sleeping. */
class Recording extends WatchFor {
	readonly waits: number[] = [];
	protected override sleep(ms: number): Promise<void> {
		this.waits.push(ms);
		return Promise.resolve();
	}
}

function run(
	cmd: string,
	args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			env: { ...process.env, LANG: "C.UTF-8" },
		});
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

const ack = (id: number, idem: string | null = null): Hit => ({
	method: "POST",
	path: `/api/v1/incidents/${id}/acknowledge`,
	idem,
});

describe("TypeScript: incident commands", () => {
	it("a queued acknowledgement comes back typed, with its command", async () => {
		const wf = new Recording({ apiKey: "k", baseUrl: base, maxRetries: 2 });
		const answer: IncidentWithCommand = await wf.incidents.acknowledge(
			1001,
			"ack-1001",
		);
		expect(answer.status).toBe("firing");
		expect(answer.command?.status).toBe("queued");
		expect(answer.command?.type).toBe("acknowledge");
		// The 503 promised nothing ran: retried after Retry-After, same key.
		expect(wf.waits).toEqual([1000]);
		expect(hits.get("1001")).toEqual([
			ack(1001, "ack-1001"),
			ack(1001, "ack-1001"),
		]);
	});

	it("retries service_unavailable on a POST without a key too", async () => {
		const wf = new Recording({ apiKey: "k", baseUrl: base, maxRetries: 1 });
		const answer = await wf.incidents.resolve(1002);
		expect(answer.command?.status).toBe("queued");
		expect(hits.get("1002")).toHaveLength(2);
	});

	it("never sends a plain POST twice after another 503", async () => {
		const wf = new Recording({ apiKey: "k", baseUrl: base, maxRetries: 3 });
		const err = await wf.incidents.acknowledge(2001).catch((e) => e);
		expect(err).toBeInstanceOf(WatchForError);
		expect([err.status, err.code]).toEqual([503, "unavailable"]);
		expect(hits.get("2001")).toHaveLength(1);
	});

	it("retries are still off by default", async () => {
		const wf = new Recording({ apiKey: "k", baseUrl: base });
		const err = await wf.incidents.acknowledge(1003).catch((e) => e);
		expect([err.status, err.code, err.retryAfterSeconds]).toEqual([
			503,
			"service_unavailable",
			1,
		]);
		expect(hits.get("1003")).toHaveLength(1);
	});

	it("an applied resolve sends no key unless given one", async () => {
		const wf = new WatchFor({ apiKey: "k", baseUrl: base });
		const answer = await wf.incidents.resolve(3001);
		expect([answer.status, answer.command?.status]).toEqual([
			"resolved",
			"applied",
		]);
		expect(hits.get("3001")?.[0]?.idem).toBeNull();
	});
});

/** "post-quantum-check" → "PostQuantumCheck", as the spec names schemas. */
type Pascal<S extends string> = S extends `${infer H}-${infer T}`
	? `${Capitalize<H>}${Pascal<T>}`
	: Capitalize<S>;
/** Slugs whose options schema is missing from the spec — must be none. */
type Unmapped = {
	[S in DiagnosticSlug]: `DiagnosticOptions${Pascal<S>}` extends keyof components["schemas"]
		? never
		: S;
}[DiagnosticSlug];

describe("TypeScript: diagnostic options typed per check", () => {
	it("every check in the spec has its options schema", () => {
		// Compile-time: `npm run typecheck` fails when a slug is unmapped.
		const allMapped: [Unmapped] extends [never] ? true : false = true;
		expect(allMapped).toBe(true);
	});

	it("takes the ports post-quantum-check may probe, and only those", async () => {
		const pq: DiagnosticOptions<"post-quantum-check"> = {
			services: ["https", "ssh"],
			httpsPort: 8443,
			sshPort: 2222,
		};
		const wrongPort: DiagnosticOptions<"post-quantum-check"> = {
			// @ts-expect-error 8080 is not a port the check may probe
			httpsPort: 8080,
		};
		// Options with a server default may be left out.
		const cwv: DiagnosticOptions<"cwv-check"> = {};
		// A short alias is not in the spec: any options.
		const alias: DiagnosticOptions<"dns"> = { recordType: "MX" };
		expect([wrongPort.httpsPort, cwv, alias.recordType]).toEqual([
			8080,
			{},
			"MX",
		]);

		const wf = new WatchFor({ apiKey: "k", baseUrl: base });
		const result = await wf.diagnostics.run("post-quantum-check", {
			target: "example.com",
			options: pq,
		});
		expect(result.success).toBe(true);
		await wf.diagnostics.run("post-quantum-check", {
			target: "example.com",
			// @ts-expect-error a typo in an option name is caught
			options: { httpPort: 443 },
		});
		// A slug held in a plain string keeps the loose options.
		const slug: string = "port-checker";
		await wf.diagnostics.run(slug, {
			target: "example.com",
			options: { port: 443, anything: true },
		});
	});
});

describe.skipIf(!python)("Python: incident commands", () => {
	it("idempotency_key, the queued command and the service_unavailable retry", async () => {
		const out = await run("python3", [
			"-I",
			"-c",
			[
				"import json, sys",
				`sys.path.insert(0, ${JSON.stringify(join(root, "python"))})`,
				"from watchfor.client import WatchFor, WatchForError",
				`wf = WatchFor(api_key="k", base_url=${JSON.stringify(base)}, max_retries=2)`,
				"sleeps = []",
				"wf._sleep = sleeps.append",
				'a = wf.incidents.acknowledge(1101, idempotency_key="ack-1101")',
				"r = wf.incidents.resolve(1102)",
				"try:",
				"    wf.incidents.acknowledge(2101)",
				"    other = None",
				"except WatchForError as e:",
				"    other = [e.status, e.code]",
				`plain = WatchFor(api_key="k", base_url=${JSON.stringify(base)})`,
				"try:",
				"    plain.incidents.acknowledge(1103)",
				"    off = None",
				"except WatchForError as e:",
				"    off = [e.status, e.code, e.retry_after]",
				"print(json.dumps({'ack': a['command'], 'resolve': r['command']['status'], 'sleeps': sleeps, 'other': other, 'off': off}))",
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(JSON.parse(out.stdout.trim())).toEqual({
			ack: {
				id: "3f1c2b8e-9a4d-4e7f-8c21-5b6a0d9e4f12",
				type: "acknowledge",
				status: "queued",
			},
			resolve: "queued",
			sleeps: [1, 1],
			other: [503, "unavailable"],
			off: [503, "service_unavailable", 1],
		});
		expect(hits.get("1101")).toEqual([
			ack(1101, "ack-1101"),
			ack(1101, "ack-1101"),
		]);
		expect(hits.get("1102")).toHaveLength(2);
		expect(hits.get("2101")).toHaveLength(1);
		expect(hits.get("1103")).toHaveLength(1);
	});
});

describe.skipIf(!ruby)("Ruby: incident commands", () => {
	it("idempotency_key:, the queued command and the service_unavailable retry", async () => {
		const out = await run("ruby", [
			"-I",
			join(root, "ruby/lib"),
			"-e",
			[
				'require "json"; require "watchfor"',
				`wf = Watchfor::Client.new(api_key: "k", base_url: ${JSON.stringify(base)}, max_retries: 2)`,
				"SLEEPS = []",
				"def wf.sleep_for(s) = SLEEPS << s",
				'a = wf.incidents.acknowledge(1201, idempotency_key: "ack-1201")',
				"r = wf.incidents.resolve(1202)",
				"other = begin",
				"  wf.incidents.acknowledge(2201)",
				"  nil",
				"rescue Watchfor::Error => e",
				"  [e.status, e.code]",
				"end",
				`plain = Watchfor::Client.new(api_key: "k", base_url: ${JSON.stringify(base)})`,
				"off = begin",
				"  plain.incidents.acknowledge(1203)",
				"  nil",
				"rescue Watchfor::Error => e",
				"  [e.status, e.code, e.retry_after]",
				"end",
				'puts JSON.generate({ ack: a["command"], resolve: r["command"]["status"], sleeps: SLEEPS, other: other, off: off })',
			].join("\n"),
		]);
		expect(out.stderr).toBe("");
		expect(JSON.parse(out.stdout.trim())).toEqual({
			ack: {
				id: "3f1c2b8e-9a4d-4e7f-8c21-5b6a0d9e4f12",
				type: "acknowledge",
				status: "queued",
			},
			resolve: "queued",
			sleeps: [1, 1],
			other: [503, "unavailable"],
			off: [503, "service_unavailable", 1],
		});
		expect(hits.get("1201")).toEqual([
			ack(1201, "ack-1201"),
			ack(1201, "ack-1201"),
		]);
		expect(hits.get("1202")).toHaveLength(2);
		expect(hits.get("2201")).toHaveLength(1);
		expect(hits.get("1203")).toHaveLength(1);
	});
});

describe("READMEs", () => {
	it("all three explain the queued acknowledgement and the 503 retry", () => {
		for (const dir of ["typescript", "python", "ruby"]) {
			const readme = readFileSync(join(root, dir, "README.md"), "utf8");
			expect(readme, dir).toContain("service_unavailable");
			expect(readme, dir).toMatch(/queued/);
			expect(readme, dir).toContain("post-quantum-check");
			expect(readme, dir).toContain("error_code");
		}
	});
});
