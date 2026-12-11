#!/usr/bin/env node
import { createRequire } from "node:module";
import { WatchFor, WatchForError } from "./client.js";

/** The package version (dist/cli.js and src/cli.ts both sit next to
 *  ../package.json, which npm always ships). */
const VERSION = (
	createRequire(import.meta.url)("../package.json") as { version: string }
).version;

/**
 * `watchfor` CLI — quick terminal access to the monitoring API.
 *
 *   export WATCHFOR_API_KEY=wf_live_...
 *   watchfor summary
 *   watchfor incidents --status firing
 *   watchfor monitors [search] [--limit n]
 *   watchfor checks <monitor-id> --failed
 *   watchfor organizations                       (ids for --organization)
 *   watchfor --organization <org-id> monitors   (OAuth tokens)
 */

const HELP = `watchfor — WatchFor monitoring CLI (https://watchfor.io)

Usage:
  watchfor [--organization <id>] [--json] <command> [options]

Commands (the same in the npm, PyPI and RubyGems CLIs):
  me                               Which organization and scope the credential acts with
  organizations | orgs             Organizations the credential can act on (ids for --organization)
  summary                          Org snapshot: what's up/down right now
  plan                             Plan, limits and usage
  monitors [query] [--limit n]     List monitors (optional name/target search)
  locations                        Probe locations (ids for creating monitors)
  monitor-types                    Monitor types, their targets, config and alert metrics
  incidents [--status s] [--limit n]
                                   List incidents (firing|acknowledged|resolved)
  checks <monitor-id> [--failed] [--cursor c] [--limit n]
                                   Recent probe results for one monitor
                                   (prints the next_cursor for older pages)
  report [--period 7d|30d]         Org report vs the previous period
  metrics [--tag t] [--type t]     Prometheus text format (Pro plan and above)
  help                             This text
  --version                        Print the CLI/SDK version

Global options:
  --organization <id>  Organization to act on (X-WatchFor-Organization). OAuth
                       tokens reach every organization their user belongs to;
                       an API key only accepts its own organization's id.
  --json               Print the API's JSON (the same output in all three CLIs).
                       Without it this CLI prints a short readable summary.

Exit codes: 0 done · 1 the API or the network failed · 2 wrong usage (unknown
command or option, missing argument, no API key).

Environment:
  WATCHFOR_API_KEY       API key (dashboard → Settings → API keys) or an OAuth access token
  WATCHFOR_ORGANIZATION  Default for --organization
  WATCHFOR_BASE_URL      Override (default https://watchfor.io; the origin or …/api/v1;
                         https only, except localhost)
`;

/** Per command: options that take a value, and switches. */
const COMMANDS: Record<
	string,
	{
		values?: string[];
		switches?: string[];
		positional?: "optional" | "required";
	}
> = {
	me: {},
	organizations: {},
	orgs: {},
	summary: {},
	plan: {},
	monitors: { values: ["limit"], positional: "optional" },
	locations: {},
	"monitor-types": {},
	incidents: { values: ["status", "limit"] },
	checks: {
		values: ["cursor", "limit"],
		switches: ["failed"],
		positional: "required",
	},
	report: { values: ["period"] },
	metrics: { values: ["tag", "type"] },
};

export class UsageError extends Error {}

/** argv after the command → positional + options, refusing unknown ones
 *  (an ignored filter printed the unfiltered list as if it were filtered). */
export function parseCommandArgs(
	cmd: string,
	args: string[],
): {
	positional?: string;
	values: Record<string, string>;
	switches: Set<string>;
} {
	const spec = COMMANDS[cmd];
	if (!spec) throw new UsageError(`Unknown command: ${cmd}`);
	const values: Record<string, string> = {};
	const switches = new Set<string>();
	const positionals: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i] as string;
		if (!a.startsWith("--")) {
			positionals.push(a);
			continue;
		}
		const [name, inline] = a.slice(2).split(/=(.*)/s, 2) as [
			string,
			string | undefined,
		];
		if (spec.values?.includes(name)) {
			const v = inline ?? args[++i];
			if (v === undefined || v.startsWith("--"))
				throw new UsageError(`--${name} needs a value`);
			values[name] = v;
		} else if (spec.switches?.includes(name)) {
			switches.add(name);
		} else {
			const known = [
				...(spec.values ?? []).map((v) => `--${v} <value>`),
				...(spec.switches ?? []).map((v) => `--${v}`),
			];
			throw new UsageError(
				`Unknown option --${name} for "${cmd}"${known.length ? ` (it takes ${known.join(", ")})` : " (it takes no options)"}`,
			);
		}
	}
	if (positionals.length > 1 || (positionals.length === 1 && !spec.positional))
		throw new UsageError(`Unexpected argument: ${positionals.at(-1)}`);
	if (spec.positional === "required" && positionals.length === 0)
		throw new UsageError(`Usage: watchfor ${cmd} <monitor-id>`);
	if (
		values.status &&
		!["firing", "acknowledged", "resolved"].includes(values.status)
	)
		throw new UsageError(
			`--status must be firing, acknowledged or resolved (got "${values.status}")`,
		);
	if (values.period && !["7d", "30d"].includes(values.period))
		throw new UsageError(`--period must be 7d or 30d (got "${values.period}")`);
	if (values.limit && !/^[1-9]\d*$/.test(values.limit))
		throw new UsageError(
			`--limit must be a whole number (got "${values.limit}")`,
		);
	return { positional: positionals[0], values, switches };
}

/** Removes a global `--name <value>` / `--name=<value>` from argv, wherever
 *  it appears, and returns its value. */
function takeGlobal(argv: string[], name: string): string | undefined {
	let value: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === `--${name}`) {
			value = argv[i + 1] ?? "";
			argv.splice(i, 2);
			i--;
		} else if (a.startsWith(`--${name}=`)) {
			value = a.slice(name.length + 3);
			argv.splice(i, 1);
			i--;
		}
	}
	return value;
}

/** Removes a global switch from argv; true when it was there. */
function takeSwitch(argv: string[], name: string): boolean {
	const i = argv.indexOf(`--${name}`);
	if (i === -1) return false;
	argv.splice(i, 1);
	return true;
}

/** --json: the API's JSON, as the Python and Ruby CLIs print it. */
const print = (v: unknown): number => {
	console.log(JSON.stringify(v, null, 2));
	return 0;
};

async function main(): Promise<number> {
	const argv = process.argv.slice(2);
	const organizationFlag = takeGlobal(argv, "organization");
	const json = takeSwitch(argv, "json");
	const [cmd, ...args] = argv;
	if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
		process.stdout.write(HELP);
		return 0;
	}
	if (cmd === "--version" || cmd === "-v" || cmd === "version") {
		console.log(`watchfor ${VERSION}`);
		return 0;
	}
	let parsed: ReturnType<typeof parseCommandArgs>;
	try {
		parsed = parseCommandArgs(cmd, args);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		console.error(`${error.message}\n`);
		process.stderr.write(HELP);
		return 2;
	}
	const { positional, values, switches } = parsed;
	const limit = values.limit ? Number(values.limit) : undefined;
	const apiKey = process.env.WATCHFOR_API_KEY;
	if (!apiKey) {
		console.error(
			"WATCHFOR_API_KEY is not set. Create a key in the dashboard (Settings → API keys).",
		);
		return 2;
	}
	const organization =
		organizationFlag ?? process.env.WATCHFOR_ORGANIZATION ?? undefined;
	if (organizationFlag !== undefined && !organizationFlag.trim()) {
		console.error("--organization needs an organization id");
		return 2;
	}
	let wf: WatchFor;
	try {
		wf = new WatchFor({
			apiKey,
			organization,
			baseUrl: process.env.WATCHFOR_BASE_URL,
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	}

	switch (cmd) {
		case "me": {
			const me = await wf.me();
			if (json) return print(me);
			const org = me.organization;
			console.log(
				`organization: ${org ? `${org.name} (${org.id})` : "none"} · scope ${me.scope ?? "?"}`,
			);
			return 0;
		}
		case "organizations":
		case "orgs": {
			const res = await wf.organizations.list();
			if (json) return print(res);
			for (const o of res.data) {
				const marks = [
					o.is_current ? "current" : "",
					o.is_default ? "default" : "",
				]
					.filter(Boolean)
					.join(", ");
				console.log(
					`${o.id}  ${String(o.role ?? "api key").padEnd(7)} ${String(o.plan).padEnd(10)} ${o.name}${marks ? `  (${marks})` : ""}`,
				);
			}
			if (res.data.length === 0) console.log("(no organizations)");
			return 0;
		}
		case "summary": {
			const s = await wf.summary();
			if (json) return print(s);
			const m = s.monitors as Record<string, number>;
			const i = s.incidents as Record<string, number>;
			console.log(
				`monitors: ${m.total} total · ${m.up} up · ${m.degraded ?? 0} degraded · ${m.down} down · ${m.paused} paused · health ${m.health_score}%`,
			);
			console.log(
				`incidents: ${i.firing} firing (${i.firing_critical} critical) · ${i.acknowledged} acknowledged · ${i.started_24h} started in 24h`,
			);
			return 0;
		}
		case "plan": {
			const p = (await wf.plan()) as {
				plan?: { name?: string } | string;
				usage?: Record<string, unknown>;
			};
			if (json) return print(p);
			const name = typeof p.plan === "string" ? p.plan : p.plan?.name;
			console.log(`plan: ${name ?? "?"}`);
			for (const [k, v] of Object.entries(p.usage ?? {})) {
				console.log(`  ${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
			}
			return 0;
		}
		case "locations": {
			const res = await wf.locations();
			if (json) return print(res);
			for (const l of res.data) {
				console.log(`${l.id}  ${String(l.region ?? "").padEnd(14)} ${l.name}`);
			}
			// Free: one city alone is refused (403), so say how to pick.
			if (res.whole_regions_only) {
				console.log(
					"\nYour plan checks from whole regions: give a monitor every id of a region (browser locations only for browser checks).",
				);
			}
			return 0;
		}
		case "monitor-types": {
			const res = (await wf.monitorTypes()) as unknown as {
				data: { type: string; label?: string; target_format?: string }[];
			};
			if (json) return print(res);
			for (const t of res.data) {
				console.log(
					`${String(t.type).padEnd(16)} ${t.label ?? ""}  (${t.target_format ?? ""})`,
				);
			}
			return 0;
		}
		case "metrics": {
			process.stdout.write(
				await wf.metrics({
					...(values.tag ? { tag: values.tag } : {}),
					...(values.type ? { type: values.type } : {}),
				}),
			);
			return 0;
		}
		case "report": {
			const period = (values.period ?? "7d") as "7d" | "30d";
			const r = (await wf.report({ period })) as {
				meta?: { period?: { label?: string } };
				summary?: Record<
					string,
					{ current?: number; previous?: number | null } | null
				>;
				insights?: { tone?: string; text?: string }[];
			};
			if (json) return print(r);
			const sm = r.summary ?? {};
			const up = sm.uptimePct?.current;
			const inc = sm.incidents?.current;
			console.log(
				`report ${r.meta?.period?.label ?? period}: uptime ${up !== undefined ? `${up.toFixed(2)}%` : "n/a"} · ${inc ?? 0} incidents`,
			);
			for (const insight of r.insights ?? []) {
				console.log(`  [${insight.tone}] ${insight.text}`);
			}
			return 0;
		}
		case "incidents": {
			const status = values.status as
				| "firing"
				| "acknowledged"
				| "resolved"
				| undefined;
			const res = await wf.incidents.list({ status, limit: limit ?? 25 });
			if (json) return print(res);
			for (const inc of res.data) {
				const r = inc as Record<string, unknown>;
				const mon = (r.monitor as { name?: string } | null)?.name ?? "?";
				console.log(
					`#${r.id}  ${String(r.status).padEnd(12)} ${String(r.severity).padEnd(8)} ${mon}  ${r.message ?? ""}`,
				);
			}
			if (res.data.length === 0) console.log("(no incidents)");
			return 0;
		}
		case "monitors": {
			const res = await wf.monitors.list({ q: positional, limit: limit ?? 50 });
			if (json) return print(res);
			for (const m of res.data) {
				const r = m as Record<string, unknown>;
				console.log(
					`${String(r.status).padEnd(8)} ${String(r.type).padEnd(10)} ${r.name}  ${r.target}`,
				);
			}
			if (res.data.length === 0) console.log("(no monitors)");
			return 0;
		}
		case "checks": {
			const res = await wf.monitors.checks(positional as string, {
				success: switches.has("failed") ? false : undefined,
				limit: limit ?? 25,
				cursor: values.cursor,
			});
			if (json) return print(res);
			for (const c of res.data) {
				const r = c as Record<string, unknown>;
				// The location's name ("Vilnius, Lithuania"); `location` is the
				// deprecated prober name, a fallback for rows that lack one.
				// A failure's stable code (tls_chain_incomplete, bot_blocked…)
				// goes before the raw message, so failures can be grepped.
				const code = r.error_code ? `[${r.error_code}] ` : "";
				console.log(
					`${r.timestamp}  ${r.success ? "ok  " : "FAIL"}  ${String(r.duration_ms).padStart(6)}ms  ${r.location_name ?? r.location ?? ""}  ${code}${r.error ?? ""}`,
				);
			}
			if (res.data.length === 0) console.log("(no checks in window)");
			if (res.next_cursor) console.log(`older: --cursor ${res.next_cursor}`);
			return 0;
		}
		default:
			console.error(`Unknown command: ${cmd}\n`);
			process.stderr.write(HELP);
			return 2;
	}
}

/** Sets the exit code and lets Node end on its own once stdout and stderr
 *  have drained. `process.exit()` right after a large write cut piped output
 *  at the 64 KiB pipe buffer (`watchfor --json monitor-types | wc -c` printed
 *  65536); a file or a terminal got everything because those writes are
 *  synchronous. Nothing else holds the process open: the request timeout
 *  (AbortSignal.timeout) is unref'd and fetch's idle keep-alive sockets do
 *  not keep Node alive. */
function finish(code: number): void {
	process.exitCode = code;
}

main()
	.then(finish)
	.catch((err) => {
		if (err instanceof WatchForError) {
			console.error(`Error ${err.status} (${err.code}): ${err.message}`);
			if (err.retryAfterSeconds) {
				console.error(`Retry after ${err.retryAfterSeconds}s`);
			}
		} else {
			console.error(err instanceof Error ? err.message : String(err));
		}
		finish(1);
	});
