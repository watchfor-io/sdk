import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SandboxGroupCreated, WatchFor } from "../typescript/src/client";

/**
 * SDKs 0.36.0 and 0.37.0 (getKey): groups of sandboxes, their keys and single sandboxes, the
 * same in TypeScript, Python and Ruby. Each client runs against a local
 * server that records what arrives, so the method, path, query string and
 * body are the real ones.
 */

const root = join(__dirname, "..");
const python = spawnSync("python3", ["--version"]).status === 0;
const ruby = spawnSync("ruby", ["--version"]).status === 0;

const GROUP = "0b0f6a41-0000-4000-8000-000000000013";
const SANDBOX = "0b0f6a41-0000-4000-8000-000000000042";
/** Made up: the shape of a key, never one that works. */
const KEY_ID = "abcdefghijkl";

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
	if (method === "DELETE") return { object: "deleted", deleted: true };
	if (path.endsWith("/keys"))
		return method === "GET"
			? { object: "list", data: [{ id: KEY_ID }], has_more: false }
			: { object: "sandbox_key", id: KEY_ID, key: "shown once" };
	if (path.startsWith("/api/v1/sandboxes/"))
		return { object: "sandbox", id: SANDBOX, name: "build-42" };
	if (method === "POST")
		return { object: "sandbox_group", id: GROUP, name: "Coding agents" };
	return { object: "sandbox_group", id: GROUP, name: "Coding agents" };
}

/** Two pages: the iterators must follow next_cursor. */
function page(cursor: string | null): unknown {
	return cursor
		? {
				object: "list",
				data: [{ id: "b" }],
				has_more: false,
				next_cursor: null,
			}
		: {
				object: "list",
				data: [{ id: "a" }],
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
			res.setHeader("content-type", "application/json");
			res.end(
				JSON.stringify(
					req.method === "GET" && /(groups|sandboxes)$/.test(url.pathname)
						? page(url.searchParams.get("cursor"))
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

const NEW = { name: "Coding agents", provider: "e2b" as const };

const call = (
	method: string,
	path: string,
	over: Partial<Pick<Seen, "query" | "body" | "idempotencyKey">> = {},
): Seen => ({
	method,
	path: `/api/v1${path}`,
	query: {},
	idempotencyKey: null,
	body: null,
	...over,
});
const group = `/sandbox-groups/${GROUP}`;

/** What every SDK must have sent for the same calls. */
const EXPECTED: Seen[] = [
	call("GET", "/sandbox-groups", { query: { limit: ["1"] } }),
	call("GET", "/sandbox-groups", { query: { limit: ["1"], cursor: ["p2"] } }),
	call("POST", "/sandbox-groups", { body: NEW, idempotencyKey: "once" }),
	call("GET", group),
	call("PATCH", group, { body: { name: "Agents" } }),
	call("PATCH", group, { body: { paused: true } }),
	call("PATCH", group, { body: { paused: false } }),
	call("GET", `${group}/keys`),
	call("POST", `${group}/keys`, { body: { name: "Backend" } }),
	call("GET", `${group}/keys/${KEY_ID}`),
	call("DELETE", `${group}/keys/${KEY_ID}`),
	call("GET", "/sandboxes", {
		query: { group_id: [GROUP], out_of_memory: ["true"], limit: ["1"] },
	}),
	call("GET", "/sandboxes", {
		query: {
			group_id: [GROUP],
			out_of_memory: ["true"],
			limit: ["1"],
			cursor: ["p2"],
		},
	}),
	call("GET", `/sandboxes/${SANDBOX}`),
	call("DELETE", group),
];

describe("SDK: sandboxes", { concurrent: false }, () => {
	it("TypeScript sends the documented requests", async () => {
		seen.length = 0;
		const wf = new WatchFor({ apiKey: "wf_live_x", baseUrl: base });
		const ids: string[] = [];
		for await (const g of wf.sandboxGroups.iterate({ limit: 1 }))
			ids.push(g.id);
		const made: SandboxGroupCreated = await wf.sandboxGroups.create(
			NEW,
			"once",
		);
		expect(made).toBeTruthy();
		expect((await wf.sandboxGroups.get(GROUP)).name).toBe("Coding agents");
		await wf.sandboxGroups.update(GROUP, { name: "Agents" });
		await wf.sandboxGroups.pause(GROUP);
		await wf.sandboxGroups.resume(GROUP);
		expect((await wf.sandboxGroups.keys(GROUP)).data[0]?.id).toBe(KEY_ID);
		await wf.sandboxGroups.createKey(GROUP, { name: "Backend" });
		await wf.sandboxGroups.getKey(GROUP, KEY_ID);
		await wf.sandboxGroups.revokeKey(GROUP, KEY_ID);
		for await (const s of wf.sandboxes.iterate({
			group_id: GROUP,
			out_of_memory: true,
			limit: 1,
		}))
			ids.push(s.id);
		expect((await wf.sandboxes.get(SANDBOX)).name).toBe("build-42");
		await wf.sandboxGroups.delete(GROUP);
		expect(ids).toEqual(["a", "b", "a", "b"]);
		expect(seen).toEqual(EXPECTED);
	});

	it.skipIf(!python)("Python sends the same", async () => {
		seen.length = 0;
		const code = `
import sys
sys.path.insert(0, ${JSON.stringify(join(root, "python"))})
from watchfor import WatchFor
wf = WatchFor("wf_live_x", base_url=${JSON.stringify(base)})
G = ${JSON.stringify(GROUP)}
assert [g["id"] for g in wf.sandbox_groups.iter_all(limit=1)] == ["a", "b"]
wf.sandbox_groups.create({"name": "Coding agents", "provider": "e2b"}, idempotency_key="once")
assert wf.sandbox_groups.get(G)["name"] == "Coding agents"
wf.sandbox_groups.update(G, {"name": "Agents"})
wf.sandbox_groups.pause(G)
wf.sandbox_groups.resume(G)
assert wf.sandbox_groups.keys(G)["data"][0]["id"] == ${JSON.stringify(KEY_ID)}
wf.sandbox_groups.create_key(G, {"name": "Backend"})
wf.sandbox_groups.get_key(G, ${JSON.stringify(KEY_ID)})
wf.sandbox_groups.revoke_key(G, ${JSON.stringify(KEY_ID)})
assert [s["id"] for s in wf.sandboxes.iter_all(group_id=G, out_of_memory=True, limit=1)] == ["a", "b"]
assert wf.sandboxes.get(${JSON.stringify(SANDBOX)})["name"] == "build-42"
wf.sandbox_groups.delete(G)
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
require "watchfor"
wf = Watchfor::Client.new(api_key: "wf_live_x", base_url: ${JSON.stringify(base)})
g = ${JSON.stringify(GROUP)}
ids = []
wf.sandbox_groups.each_item(limit: 1) { |x| ids << x["id"] }
wf.sandbox_groups.create({ name: "Coding agents", provider: "e2b" }, idempotency_key: "once")
raise "name" unless wf.sandbox_groups.get(g)["name"] == "Coding agents"
wf.sandbox_groups.update(g, { name: "Agents" })
wf.sandbox_groups.pause(g)
wf.sandbox_groups.resume(g)
raise "keys" unless wf.sandbox_groups.keys(g)["data"][0]["id"] == ${JSON.stringify(KEY_ID)}
wf.sandbox_groups.create_key(g, { name: "Backend" })
wf.sandbox_groups.get_key(g, ${JSON.stringify(KEY_ID)})
wf.sandbox_groups.revoke_key(g, ${JSON.stringify(KEY_ID)})
wf.sandboxes.each_item(group_id: g, out_of_memory: true, limit: 1) { |x| ids << x["id"] }
raise ids.inspect unless ids == %w[a b a b]
raise "one" unless wf.sandboxes.get(${JSON.stringify(SANDBOX)})["name"] == "build-42"
wf.sandbox_groups.delete(g)
puts "ok"
`;
		const r = await run("ruby", ["-I", join(root, "ruby/lib"), "-e", code]);
		expect(r.stderr).toBe("");
		expect(r.stdout.trim()).toBe("ok");
		expect(seen).toEqual(EXPECTED);
	});
});
