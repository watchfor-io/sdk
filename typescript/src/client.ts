import type { components, operations } from "./schema.js";
import { SDK_VERSION } from "./version.js";

/**
 * WatchFor API client — a thin, zero-dependency typed wrapper over
 * https://watchfor.io/api/v1 (spec: https://watchfor.io/openapi.json).
 *
 * const wf = new WatchFor({ apiKey: process.env.WATCHFOR_API_KEY! });
 * const summary = await wf.summary();
 *
 * An OAuth access token reaches every organization its user belongs to;
 * pick one with `organization` (sent as `X-WatchFor-Organization`):
 *
 * const acme = new WatchFor({ apiKey: oauthToken, organization: "<org id>" });
 * const other = acme.withOrganization("<another org id>");
 */

/** The request header that selects the organization an OAuth token acts on. */
export const ORGANIZATION_HEADER = "X-WatchFor-Organization";

export type Monitor = components["schemas"]["Monitor"];
/** Monitor + `available_metrics` and `alerting_state` — what the alerting
 *  engine sees right now (GET /monitors/{id} only). */
export type MonitorDetail = components["schemas"]["MonitorDetail"];
/** `alerting_state` of a monitor detail: alerted / recovering (n of m) /
 *  failing below the confirmation threshold (confirming n of m), or null. */
export type AlertingState = NonNullable<Monitor["alerting_state"]>;
/** Result of `monitors.bulk()` — which ids were acted on, which skipped. */
export type BulkResult = components["schemas"]["BulkResult"];
export type MonitorReset = components["schemas"]["MonitorReset"];
export type IntegrityBaseline = components["schemas"]["IntegrityBaseline"];
export type IntegrityBaselineAccept =
	components["schemas"]["IntegrityBaselineAccept"];
/** A fresh accept whose check has not landed yet (HTTP 202). */
export type IntegrityBaselineAcceptPending =
	components["schemas"]["IntegrityBaselineAcceptPending"];
/** `monitors.acceptBaseline()` on an SEO monitor: accepted (or, with
 *  `dry_run`, would accept) and held pages. */
export type SeoBaselineAccept = components["schemas"]["SeoBaselineAccept"];
/** `monitors.acceptBaseline()` — page integrity or SEO (by `object`). */
export type MonitorBaselineAccept =
	components["schemas"]["MonitorBaselineAccept"];
/** A fresh accept still waiting for its check (HTTP 202), either type. */
export type MonitorBaselineAcceptPending =
	components["schemas"]["MonitorBaselineAcceptPending"];
/** An SEO tracked element (`title`, `description`, `h1` …) — what an
 *  accept's `elements` may list. */
export type SeoTrackElement = NonNullable<
	components["schemas"]["IntegrityBaselineAcceptRequest"]["elements"]
>[number];
/** `monitors.setExpectedChangeWindow()` — a release marker on an MCP
 *  monitor: until `ends_at`, drift doesn't open an incident. */
export type ExpectedChangeWindow =
	components["schemas"]["ExpectedChangeWindow"];
/** `incidents.acceptExpectedChange()` — a drift incident recorded as an
 *  intended change. */
export type ExpectedChangeAccept =
	components["schemas"]["ExpectedChangeAccept"];
export type PlaywrightTestRunAccepted =
	components["schemas"]["PlaywrightTestRunAccepted"];
export type PlaywrightTestRun = components["schemas"]["PlaywrightTestRun"];
export type PlaywrightRun = components["schemas"]["PlaywrightRun"];
export type PlaywrightRunSummary =
	components["schemas"]["PlaywrightRunSummary"];
export type ScriptVersion = components["schemas"]["ScriptVersion"];
export type ScriptVersionSummary =
	components["schemas"]["ScriptVersionSummary"];
export type Variable = components["schemas"]["Variable"];
export type VariableDeleted = components["schemas"]["VariableDeleted"];
export type Incident = components["schemas"]["Incident"];
/** How the alerting pipeline handled an acknowledge or resolve: `queued`
 *  (stored, takes effect in order within seconds — poll `incidents.get()`),
 *  `applied` or `noop` (nothing left to do). */
export type IncidentCommand = components["schemas"]["IncidentCommand"];
/** `incidents.acknowledge()` / `resolve()`: the incident as `get()` returns
 *  it, plus `command` when the action went through the alerting pipeline's
 *  command queue. */
export type IncidentWithCommand = components["schemas"]["IncidentWithCommand"];
/** An incident's post-mortem (plan feature). */
export type Postmortem = components["schemas"]["Postmortem"];
/** `incidents.updatePostmortem()` body — omitted fields are kept. */
export type PostmortemUpdate = components["schemas"]["PostmortemUpdate"];
export type AlertRule = components["schemas"]["AlertRule"];
export type Contact = components["schemas"]["Contact"];
export type ContactGroup = components["schemas"]["ContactGroup"];
/** A notification channel as every read and write returns it: secrets are
 *  write-only and come back as "__redacted__". `warnings` is on write
 *  answers only. */
export type NotificationChannel = components["schemas"]["NotificationChannel"];
/** `notificationChannels.create()` body. `contactGroupIds` is the alert
 *  route (omitted: the organization's default contact group);
 *  `severityFilter` and `enabled` have server defaults. */
export type NotificationChannelCreate = Defaulted<
	components["schemas"]["NotificationChannelCreate"],
	"severityFilter" | "enabled"
>;
/** `notificationChannels.update()` body — `config` merges into the stored
 *  settings (a key left out keeps its value, null removes it). */
export type NotificationChannelUpdate =
	components["schemas"]["NotificationChannelUpdate"];
/** `notificationChannels.test()` — whether the test was delivered. */
export type NotificationChannelTest =
	components["schemas"]["NotificationChannelTest"];
/** A member of the organization (`members.list()`). `id` is the id
 *  on-call layers, overrides and escalation steps take. */
export type Member = components["schemas"]["Member"];
/** An on-call schedule as `onCall.get()` lists it and as every schedule
 *  read and write returns it: the definition (time zone, layers,
 *  `participant_ids`) plus who is on call now. `warnings` is on write
 *  answers only. */
export type OncallSchedule = components["schemas"]["OncallSchedule"];
/** One rotation layer of a schedule body. Its position is its index in
 *  `layers`; `participants` are member ids in rotation order;
 *  `handoffTime` defaults to "09:00". */
export type OncallLayerInput = Defaulted<
	components["schemas"]["OncallLayerInput"],
	"handoffTime"
>;
/** `onCall.schedules.create()` body; `enabled` defaults to true. */
export type OncallScheduleCreate = Omit<
	Defaulted<components["schemas"]["OncallScheduleCreate"], "enabled">,
	"layers"
> & { layers: OncallLayerInput[] };
/** `onCall.schedules.update()` body — `layers`, when sent, replaces every
 *  layer; left out, they stay. */
export type OncallScheduleUpdate = Omit<
	components["schemas"]["OncallScheduleUpdate"],
	"layers"
> & { layers?: OncallLayerInput[] };
/** `onCall.overrides.create()` body: a member covers `from` → `until`. */
export type OncallOverrideCreate =
	components["schemas"]["OncallOverrideCreate"];
export type OncallOverride = components["schemas"]["OncallOverride"];
/** Who an escalation step pages: a schedule's on-call person, one member,
 *  or a notification channel. */
export type EscalationTargetInput =
	components["schemas"]["EscalationTargetInput"];
/** One escalation step; its position is its index in `steps`. */
export type EscalationStepInput = components["schemas"]["EscalationStepInput"];
export type EscalationPolicy = components["schemas"]["EscalationPolicy"];
/** `onCall.escalationPolicies.create()` body; `repeatCount` defaults to 0. */
export type EscalationPolicyCreate = Defaulted<
	components["schemas"]["EscalationPolicyCreate"],
	"repeatCount"
>;
/** `onCall.escalationPolicies.update()` body — `steps`, when sent, replaces
 *  every step; left out, they stay. */
export type EscalationPolicyUpdate =
	components["schemas"]["EscalationPolicyUpdate"];
export type MaintenanceWindow = components["schemas"]["MaintenanceWindow"];
/** `maintenanceWindows.complete()` — the window plus when it really ended. */
export type MaintenanceWindowCompleted =
	components["schemas"]["MaintenanceWindowCompleted"];
/** `incidents.markMaintenance()` — the window that now covers the outage. */
export interface MaintenanceMarking {
	object: "maintenance_marking";
	incident_id: number;
	maintenance_window: MaintenanceWindow;
}
export type Host = components["schemas"]["Host"];
export type HostMetrics = components["schemas"]["HostMetrics"];
/** One Home Assistant install connected to WatchFor (`homes`). */
export type Home = components["schemas"]["Home"];
/** `homes.get()`: the home plus the readings of the machine Home
 *  Assistant runs on (`host`, null when none came in 24 hours). */
export type HomeDetail = components["schemas"]["HomeDetail"];
/** `homes.update()` — only the fields sent change. */
export type HomeUpdate = components["schemas"]["HomeUpdate"];
/** `homes.checks()`: what Home Assistant watches now, with its verdicts. */
export type HomeChecks = components["schemas"]["HomeChecks"];
/** `homes.alerting()`: the alerting rows and, per check, what applies. */
export type HomeAlerting = components["schemas"]["HomeAlerting"];
/** `homes.updateAlerting()` — rows to change and per-check overrides. */
export type HomeAlertingUpdate = components["schemas"]["HomeAlertingUpdate"];
/** The key of one alerting row, e.g. `safety` or `unreachable`. */
export type HomeAlertingRowKey = components["schemas"]["HomeTestAlert"]["row"];
/** `homes.testAlert()`: one result per channel. */
export type HomeTestAlertResult = components["schemas"]["HomeTestAlertResult"];
/** `homes.alertRoute()`: who a Safety problem reaches (masked). */
export type HomeAlertRoute = components["schemas"]["HomeAlertRoute"];
/** `homes.startAlertRoute()`: `ready`, or `pending` with what to open. */
export type HomeAlertRouteStarted =
	components["schemas"]["HomeAlertRouteStarted"];
/** A group of sandboxes: one kind of short-lived machine, one set of rules
 *  (`sandboxGroups`). */
export type SandboxGroup = components["schemas"]["SandboxGroup"];
/** `sandboxGroups.get()`: with what slowed its sandboxes down over the last
 *  24 hours, whether their size is right and about what they cost. */
export type SandboxGroupDetail = components["schemas"]["SandboxGroupDetail"];
/** Only `name` is needed. */
export type SandboxGroupCreate = Pick<
	components["schemas"]["SandboxGroupCreate"],
	"name"
> &
	Partial<components["schemas"]["SandboxGroupCreate"]>;
/** `sandboxGroups.create()`: the group, its first key and the code. The key
 *  is in this answer only; `key` is null after `create_key: false`. */
export type SandboxGroupCreated = components["schemas"]["SandboxGroupCreated"];
export type SandboxGroupUpdate = components["schemas"]["SandboxGroupUpdate"];
/** A key of a group, without the key itself. */
export type SandboxKey = components["schemas"]["SandboxKey"];
/** `sandboxGroups.createKey()`: the key is in this answer only. */
export type SandboxKeyCreated = components["schemas"]["SandboxKeyCreated"];
export type Sandbox = components["schemas"]["Sandbox"];
/** `sandboxes.get()`: one sandbox with its numbers, what slowed it down and
 *  what it could not reach. */
export type SandboxDetail = components["schemas"]["SandboxDetail"];
export type SandboxQuery = PageQuery & {
	/** Only this group's. */
	group_id?: string;
	state?: Sandbox["state"];
	/** `true`: only those that ran out of memory, in any state. */
	out_of_memory?: true;
	/** In the id, name, template, command, provider and region. */
	q?: string;
};
export type StatusPage = components["schemas"]["StatusPage"];
/** Request bodies: fields the server defaults may be left out (the
 *  generated types mark every defaulted field as required). */
type Defaulted<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
type RawStatusPageCreate = components["schemas"]["StatusPageCreate"];
/** A status-page component as it comes back (page detail and the
 *  component endpoints). */
export type StatusPageComponent = components["schemas"]["StatusPageComponent"];
/** A new component — monitors by id or tag, or a mirrored third-party
 *  service; everything but `name` has a server default. */
export type StatusPageComponentCreate = Defaulted<
	components["schemas"]["StatusPageComponentCreate"],
	| "displayMode"
	| "publicCause"
	| "gameDetails"
	| "monitorIds"
	| "monitorTags"
	| "thirdPartyComponents"
>;
/** `statusPages.updateComponent()` body — the lists replace the stored ones. */
export type StatusPageComponentUpdate =
	components["schemas"]["StatusPageComponentUpdate"];
export type StatusPageCreate = Defaulted<
	Omit<RawStatusPageCreate, "components">,
	| "isPublic"
	| "autoPublishIncidents"
	| "dimUntrackedDays"
	| "theme"
	| "logoPosition"
> & { components?: StatusPageComponentCreate[] };
/** Partial update. `password`: a string sets it, null or "" removes it. */
export type StatusPageUpdate = components["schemas"]["StatusPageUpdate"];
/** A service a status page component can mirror (GitHub, Stripe…);
 *  `components` is filled by `thirdPartyServices.get()`. */
export type ThirdPartyService = components["schemas"]["ThirdPartyService"];
export type Announcement = components["schemas"]["Announcement"];
/** `retry` defaults on the server, so it may be left out. */
export type PlaywrightTestRunRequest = Defaulted<
	components["schemas"]["PlaywrightTestRunRequest"],
	"retry"
>;
export type AnnouncementCreate = Defaulted<
	components["schemas"]["AnnouncementCreate"],
	"status" | "severity" | "affectedComponentIds" | "affectedMonitorIds"
>;
/** `body` + `status` post an update; `title`, `severity` and the affected
 *  lists edit the notice. Send either or both. */
export type AnnouncementUpdate = components["schemas"]["AnnouncementUpdate"];
type RawMonitorCreate = components["schemas"]["MonitorCreate"];
type MonitorCreateDefaults = "schedulingStrategy" | "isPaused";
/** `monitors.create()` body. Every type but heartbeat needs a target (the
 *  spec can't say "except heartbeat", so this type does); a heartbeat's
 *  target is assigned by the server, and a clone (`cloneFromMonitorId`)
 *  takes type, target and interval from its source when they are left out. */
export type MonitorCreate =
	| (Defaulted<RawMonitorCreate, MonitorCreateDefaults> & {
			type: Exclude<RawMonitorCreate["type"], "heartbeat">;
			target: string;
	  })
	| (Defaulted<RawMonitorCreate, MonitorCreateDefaults | "target"> & {
			type: "heartbeat";
	  })
	| (Defaulted<
			RawMonitorCreate,
			MonitorCreateDefaults | "type" | "target" | "interval"
	  > & { cloneFromMonitorId: string });
/** `monitors.update()` body — send only what changes. */
export type MonitorUpdate = components["schemas"]["MonitorUpdate"];
export type AlertRuleCreate = Defaulted<
	components["schemas"]["AlertRuleCreate"],
	"severity" | "minFailedProbes"
>;
export type AlertRuleUpdate = components["schemas"]["AlertRuleUpdate"];
export type MaintenanceWindowCreate = Defaulted<
	components["schemas"]["MaintenanceWindowCreate"],
	| "timezone"
	| "recurrence"
	| "suppressAlerts"
	| "markMaintenance"
	| "excludeFromSla"
>;
export type MaintenanceWindowUpdate =
	components["schemas"]["MaintenanceWindowUpdate"];
export type ContactCreate =
	operations["createContact"]["requestBody"]["content"]["application/json"];
export type ContactUpdate = components["schemas"]["ContactUpdate"];
export type ContactGroupCreate = components["schemas"]["ContactGroupCreate"];
export type ContactGroupUpdate = components["schemas"]["ContactGroupUpdate"];
/** Uptime stats; with `series: true` also `response_time_series` and
 *  `series_bucket_seconds` (periods up to 7d). */
export type Uptime = components["schemas"]["Uptime"];
export type SuggestedThresholds = components["schemas"]["SuggestedThresholds"];
/** One bucket of `Uptime.response_time_series`. */
export type ResponseTimeBucket = NonNullable<
	Uptime["response_time_series"]
>[number];
export type Check = components["schemas"]["Check"];
export type CheckList = components["schemas"]["CheckList"];
export type CheckNowAck = components["schemas"]["CheckNowAck"];
export type Plan = components["schemas"]["Plan"];
/**
 * A probe location (`locations()`). The API sends every field; `browser`
 * marks a location that runs browser checks (Core Web Vitals, browser
 * checks, browser-mode integrity/SEO) and nothing else.
 */
export type Location = Required<components["schemas"]["Location"]>;
/**
 * `locations()`: every active public location (one page). With
 * `whole_regions_only: true` (Free) a monitor's `locations` must hold every
 * location of each region it uses, of the monitor's kind and able to run it;
 * one city alone is refused with a 403 that lists the region's ids
 * (`plan().limits.allow_city_selection` says the same).
 */
export type LocationList = Omit<
	components["schemas"]["LocationList"],
	"data"
> & { data: Location[] };
export type Summary = components["schemas"]["Summary"];
/** The credential's identity: scope + the organization it acts on. */
export type Me = components["schemas"]["Me"];
/**
 * An organization the credential can act on (`organizations.list()`):
 * `role` is the token user's membership role (null for an API key),
 * `is_default` marks the one used without `organization`, `is_current` the one
 * the request acted on.
 */
export type Organization = components["schemas"]["Organization"];
/** `batch()` results, in request order: `{ status, body }` per operation. */
export type BatchResult = components["schemas"]["BatchResult"];
/** One operation of a `batch()` call — a relative /api/v1 path. */
export interface BatchOperation {
	method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	/** Relative /api/v1 sub-path, e.g. `/monitors/{id}`. */
	path: string;
	body?: Record<string, unknown>;
}
export type IncidentStats = components["schemas"]["IncidentStats"];
export type ActivityEvent = components["schemas"]["ActivityEvent"];
export type Notification = components["schemas"]["Notification"];
export type ApiErrorBody = components["schemas"]["Error"];
/** Deletion confirmation — echoes the removed resource's id. */
export type Deleted = components["schemas"]["Deleted"];
/** Catalog of the live checks the probe fleet can run on demand. */
export type DiagnosticCatalog = components["schemas"]["DiagnosticCatalog"];
export type DiagnosticCatalogEntry =
	components["schemas"]["DiagnosticCatalogEntry"];
/** One completed diagnostic run — `success: false` is an answer, not an error. */
export type DiagnosticRun = components["schemas"]["DiagnosticRun"];
/** The `diagnose-target` bundle: a verdict plus a status per check. */
export type DiagnosticReport = components["schemas"]["DiagnosticReport"];
/**
 * A WatchFor Grade (graded checks only): the dashboard's A+…F letter, its
 * rubric id and `capped_by`, the findings that hold it down. `letter: null`
 * = not graded (we could not measure), with `not_graded_reason`.
 */
export type WatchForGrade = components["schemas"]["WatchForGrade"];
/** Which check to run — short aliases (`dns`, `port-check`, …) also work. */
export type DiagnosticSlug = components["schemas"]["DiagnosticRun"]["tool"];
/** "post-quantum-check" → "PostQuantumCheck". */
type PascalSlug<S extends string> = S extends `${infer Head}-${infer Tail}`
	? `${Capitalize<Head>}${PascalSlug<Tail>}`
	: Capitalize<S>;
/**
 * The `options` one check takes, from the spec's `DiagnosticOptions<Slug>`
 * schemas: names, enums (e.g. the ports `post-quantum-check` may probe) and
 * types. Every option has a server default, so all are optional. A slug the
 * spec doesn't list (a short alias such as `dns`) takes any options.
 */
export type DiagnosticOptions<S extends string = DiagnosticSlug> =
	S extends DiagnosticSlug
		? `DiagnosticOptions${PascalSlug<S>}` extends infer K extends
				keyof components["schemas"]
			? Partial<components["schemas"][K]>
			: Record<string, unknown>
		: Record<string, unknown>;

export interface List<T> {
	object: "list";
	data: T[];
	has_more: boolean;
	next_cursor?: string | null;
	total?: number;
}

/**
 * The API origin, whichever form was given: `https://watchfor.io`,
 * `https://watchfor.io/`, `https://watchfor.io/api/v1` and
 * `https://watchfor.io/api/v1/` all normalise to `https://watchfor.io`
 * (the client appends `/api/v1`). Exported for tests.
 */
export function normalizeBaseUrl(baseUrl?: string): string {
	const trimmed = (baseUrl?.trim() || "https://watchfor.io").replace(
		/\/+$/,
		"",
	);
	return trimmed.replace(/\/api\/v1$/i, "");
}

/** Hosts where plain http is fine: the API key never leaves the machine. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Refuse a base URL that would send the API key in cleartext. Over
 * `http://` the key went out unencrypted, the server's https redirect then
 * dropped the Authorization header and the call failed with a confusing
 * "Missing Authorization header". Only localhost may use http (a local
 * server or a test double). Same rule in the Python and Ruby SDKs.
 * Exported for tests.
 */
export function assertSecureBaseUrl(origin: string): void {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		throw new Error(
			`WatchFor: baseUrl "${origin}" is not a URL — use the origin, e.g. https://watchfor.io`,
		);
	}
	if (url.protocol === "https:") return;
	if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return;
	throw new Error(
		`WatchFor: baseUrl must use https:// (got ${url.protocol}//${url.host}) — the API key would be sent unencrypted; http:// is only allowed for localhost`,
	);
}

/** Default per-request timeout, as in the Python and Ruby SDKs. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** First retry backoff; it doubles per attempt (with jitter), up to the cap. */
export const RETRY_BASE_DELAY_MS = 500;
/** Longest single wait between retries, unless `maxRetryDelayMs` says otherwise. */
export const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;

/** Methods safe to send twice (the API docs: GET, PATCH and DELETE are
 *  idempotent by nature). A POST is retried after a 5xx or a network
 *  error only when it carries an `Idempotency-Key`. */
const IDEMPOTENT_METHODS = new Set([
	"GET",
	"HEAD",
	"PUT",
	"PATCH",
	"DELETE",
	"OPTIONS",
]);

/**
 * Status-0 codes of a request that got no HTTP answer (a refused, reset or
 * unresolvable connection, TLS, or a timeout): retried like a 5xx. Status 0
 * `invalid_request` (an id or a body refused before sending) is never
 * retried.
 */
const NO_RESPONSE_CODES: ReadonlySet<string> = new Set([
	"network_error",
	"timeout",
]);

/**
 * The API's own 503 (`service_unavailable`, e.g. an incident acknowledge
 * that could not be queued) promises that nothing was done, so like a 429 it
 * is safe to send again whatever the method. A 503 without that code (a
 * proxy, a deploy) promises nothing: it follows the 5xx rule.
 */
function nothingWasDone(error: WatchForError): boolean {
	return error.status === 503 && error.code === "service_unavailable";
}

/**
 * The request body as JSON text, or the reason it can't be sent. Done once,
 * before the first attempt: serialising inside the connection guard
 * reported a BigInt or circular body as `network_error` and retried it.
 */
function serializeBody(
	body: unknown,
): { ok: true; text: string } | { ok: false; reason: string } {
	try {
		const text = JSON.stringify(body);
		// A function or symbol body serialises to nothing at all.
		if (typeof text !== "string") {
			return { ok: false, reason: `a ${typeof body} has no JSON form` };
		}
		return { ok: true, text };
	} catch (error) {
		// First line only: V8 draws the circle over several lines.
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, reason: message.split("\n")[0] ?? message };
	}
}

/**
 * `Retry-After` in seconds — the header may be a number of seconds or an
 * HTTP date. Undefined when absent or unreadable. Exported for tests.
 */
export function parseRetryAfter(
	value: string | null | undefined,
	now: number = Date.now(),
): number | undefined {
	const raw = value?.trim();
	if (!raw) return undefined;
	if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
	const at = Date.parse(raw);
	if (Number.isNaN(at)) return undefined;
	return Math.max(0, (at - now) / 1000);
}

/**
 * How long to wait before retry number `attempt + 1`, or null to give up.
 * `Retry-After` wins when the API sent one (a wait longer than the cap is
 * not worth blocking on: the error is raised at once, with
 * `retryAfterSeconds`); otherwise exponential backoff with jitter — half
 * the step plus a random half. Same rule in the Python and Ruby SDKs.
 * Exported for tests.
 */
export function retryDelayMs(
	attempt: number,
	retryAfterSeconds: number | undefined,
	maxDelayMs: number,
	random: () => number = Math.random,
): number | null {
	if (retryAfterSeconds !== undefined) {
		const ms = retryAfterSeconds * 1000;
		return ms > maxDelayMs ? null : ms;
	}
	const step = Math.min(maxDelayMs, RETRY_BASE_DELAY_MS * 2 ** attempt);
	return step / 2 + random() * (step / 2);
}

/** One page of a cursor-paginated list, as every `list()` returns it. */
interface Page<T> {
	data: T[];
	has_more?: boolean;
	next_cursor?: string | null;
}

/**
 * Walk a cursor-paginated list one page at a time: the next page is
 * fetched only when the caller has consumed the current one, and the walk
 * stops when the API says there is no next page (`has_more: false` or no
 * `next_cursor`). Breaking out of the `for await` stops fetching.
 */
async function* paginate<T>(
	cursor: string | undefined,
	fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
): AsyncGenerator<T, void, undefined> {
	let next = cursor;
	for (;;) {
		const page = await fetchPage(next);
		yield* page.data ?? [];
		const following = page.next_cursor;
		// A repeated cursor would loop forever: stop instead.
		if (page.has_more === false || !following || following === next) return;
		next = following;
	}
}

/** Filters of `monitors.list()` / `monitors.iterate()`. */
export interface MonitorListQuery {
	q?: string;
	type?: string;
	status?: "up" | "degraded" | "down" | "paused" | "unknown";
	tag?: string;
	/** Only these monitors: up to 100 ids (an array, or comma-separated).
	 *  An id that is not a monitor of the organization is simply absent
	 *  from the answer. */
	ids?: string | string[];
	/** Extras for each item (an array, or comma-separated): `config` —
	 *  the monitor's settings as `monitors.get()` returns them;
	 *  `alert_rules` — an `alert_rules` array with its alert rules. With
	 *  `ids` and `limit: 100` this reads 100 monitors and their rules in
	 *  one request. */
	include?: MonitorInclude | MonitorInclude[] | (string & {});
	/** Page size, 1–100 (default 50). */
	limit?: number;
	cursor?: string;
}
/** What `monitors.list({ include })` can add to each item. */
export type MonitorInclude = "config" | "alert_rules";
/** Filters of `contactGroups.list()` / `contactGroups.iterate()`. */
export interface ContactGroupListQuery extends PageQuery {
	/** `members`: each group with its member list, as
	 *  `contactGroups.get()` returns it. */
	include?: "members";
}
/** Filters of `incidents.list()` / `incidents.iterate()`. */
export interface IncidentListQuery {
	status?: "firing" | "acknowledged" | "resolved";
	severity?: "critical" | "warning";
	monitor_id?: string;
	since?: string;
	until?: string;
	limit?: number;
	cursor?: string;
}
/** Plain paging: page size and where to start. */
export interface PageQuery {
	limit?: number;
	cursor?: string;
}
export interface HostListQuery extends PageQuery {
	status?: "online" | "stale" | "offline" | "never";
}
export interface MaintenanceWindowListQuery extends PageQuery {
	state?: "active" | "upcoming";
}
export interface CheckListQuery extends PageQuery {
	hours?: number;
	success?: boolean;
}
export interface RunListQuery extends PageQuery {
	status?: "all" | "failed" | "flaky";
}
export interface NotificationListQuery extends PageQuery {
	status?: "sent" | "failed" | "silenced";
	channel_type?: string;
	monitor_id?: string;
	incident_id?: number;
	since?: string;
	until?: string;
}
export interface ActivityListQuery extends PageQuery {
	q?: string;
	entity_type?: string;
	entity_id?: string;
	since?: string;
	until?: string;
}

/** A short, actionable message for a response that isn't API JSON. */
function notApiMessage(status: number, url: string): string {
	return `HTTP ${status} from ${url} — the response is not WatchFor API JSON. Is the base URL right? Use the origin, e.g. https://watchfor.io (WATCHFOR_BASE_URL).`;
}

/**
 * A 3xx is never followed: the request would carry the API key to whatever
 * address the answer names. The message says where it pointed.
 */
function redirectMessage(
	status: number,
	url: URL,
	location: string | null,
): string {
	let target = "";
	if (location) {
		try {
			target = ` to ${new URL(location, url).toString()}`;
		} catch {
			target = ` to ${location}`;
		}
	}
	return `HTTP ${status} redirect from ${url.toString()}${target} — not followed, so the API key is only ever sent to the base URL. Set baseUrl to the address the API answers on, e.g. https://watchfor.io (WATCHFOR_BASE_URL).`;
}

/**
 * Every failure of an SDK call: an API error response (its HTTP `status`
 * and the API's `code`; a 3xx is code `redirect`, never followed — with
 * status 0 in a browser, which hides the redirect), or
 * status `0` when no response came — code
 * `timeout`, `network_error` (DNS, refused or reset connection, TLS) or
 * `invalid_request` (an id that is empty, "." or "..", or a body that
 * can't be sent as JSON — a BigInt, a circular object — refused before
 * sending).
 */
export class WatchForError extends Error {
	readonly status: number;
	readonly code: string;
	readonly retryAfterSeconds?: number;
	constructor(
		status: number,
		code: string,
		message: string,
		retryAfterSeconds?: number,
	) {
		super(message);
		this.name = "WatchForError";
		this.status = status;
		this.code = code;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

/**
 * A request path with every interpolated id percent-encoded, so an id
 * holding "/", "?" or "#" can never reach another path or the query
 * string — it reaches the API as one segment and gets that endpoint's 404.
 * An id that is empty, "." or ".." would still be resolved away by URL
 * parsing; `request` refuses those before sending (`invalidIdIn`).
 */
function path(
	strings: TemplateStringsArray,
	...ids: ReadonlyArray<string | number>
): string {
	return strings.reduce(
		(out, part, i) =>
			out + part + (i < ids.length ? encodeURIComponent(String(ids[i])) : ""),
		"",
	);
}

/**
 * The first segment of an SDK path that URL parsing would drop or resolve
 * ("", ".", "..", "%2e" …): `/monitors/m/alert-rules/..` becomes
 * `/monitors/m`, so a rule delete would reach the monitor. The SDK's own
 * path literals have none, so such a segment is always an id.
 */
function invalidIdIn(requestPath: string): string | undefined {
	return requestPath
		.split("/")
		.slice(1)
		.find((s) => s === "" || /^(?:\.|%2e){1,2}$/i.test(s));
}

export interface WatchForOptions {
	/** API key (wf_live_…, dashboard Settings → API keys) or an OAuth
	 *  access token. */
	apiKey: string;
	/**
	 * Organization id to act on, sent as `X-WatchFor-Organization`. For
	 * OAuth tokens, which reach every organization their user belongs to
	 * (omitted: the user's oldest owned organization, else their oldest
	 * membership). An API key belongs to one organization: leave it unset,
	 * or set that same id — any other id is 403 `forbidden`.
	 */
	organization?: string;
	/**
	 * Override for self-hosted / testing. Default https://watchfor.io —
	 * the origin or the full API base: `https://watchfor.io` and
	 * `https://watchfor.io/api/v1` are the same (as in the Python and Ruby
	 * SDKs).
	 */
	baseUrl?: string;
	/**
	 * Per-request timeout in milliseconds (default 30 000, as the Python
	 * and Ruby SDKs). A stalled connection rejects with a WatchForError
	 * `timeout` instead of hanging forever. 0 = no timeout.
	 */
	timeoutMs?: number;
	/**
	 * Retries per call (default 0 = off, as before). A 429 is retried for
	 * every method (the API refused the call before doing anything), and so
	 * is a 503 `service_unavailable` (the API says nothing was done); a 5xx,
	 * a timeout or a network error only for GET/PATCH/PUT/DELETE, or a POST
	 * sent with an `Idempotency-Key` — a plain POST could run twice. Other 4xx
	 * are never retried. Waits follow `Retry-After` when sent, else
	 * exponential backoff with jitter from 0.5 s.
	 */
	maxRetries?: number;
	/**
	 * Longest single wait between retries in milliseconds (default 30 000).
	 * A `Retry-After` longer than this is not waited out: the error is
	 * thrown at once with `retryAfterSeconds`.
	 */
	maxRetryDelayMs?: number;
	fetch?: typeof fetch;
}

type Query = Record<string, string | number | boolean | undefined>;

/** A list query value as the API takes it: comma-separated. */
function commaList(value: string | string[] | undefined): string | undefined {
	return Array.isArray(value) ? value.join(",") : value;
}

/** Optional scoping/shape filters of `report()`; lists may be arrays or
 *  comma-separated strings. */
export interface ReportFilters {
	/** Scope to these monitors (union with `tags`). */
	monitor_ids?: string | string[];
	/** Scope to monitors carrying these tags. */
	tags?: string | string[];
	/** Subset of type-aware sections: locations, ssl, domains, cwv,
	 *  heartbeat, blacklist, mcp, hosts (omit for all). */
	sections?: string | string[];
	/** false drops the response-time block. */
	response_time?: boolean;
	/** false drops the per-monitor table. */
	monitors_table?: boolean;
	/** false drops the insights block. */
	insights?: boolean;
	/** Incident aggregates only over these states: acknowledged, resolved,
	 *  open (or all). */
	incident_status?: string | string[];
}

export class WatchFor {
	/** The organization id this client sends, or undefined (the
	 *  credential's default organization). */
	readonly organization: string | undefined;
	private readonly options: WatchForOptions;
	private readonly apiKey: string;
	private readonly base: string;
	private readonly fetchImpl: typeof fetch;
	private readonly timeoutMs: number;
	private readonly maxRetries: number;
	private readonly maxRetryDelayMs: number;

	constructor(opts: WatchForOptions) {
		if (!opts.apiKey) throw new Error("WatchFor: apiKey is required");
		this.options = opts;
		this.apiKey = opts.apiKey;
		this.organization = opts.organization?.trim() || undefined;
		this.base = normalizeBaseUrl(opts.baseUrl);
		assertSecureBaseUrl(this.base);
		this.fetchImpl = opts.fetch ?? fetch;
		this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const retries = opts.maxRetries ?? 0;
		if (!Number.isInteger(retries) || retries < 0) {
			throw new Error("WatchFor: maxRetries must be a whole number ≥ 0");
		}
		this.maxRetries = retries;
		this.maxRetryDelayMs = opts.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
	}

	/**
	 * A new client acting on another organization (same credential and
	 * settings); `null` drops the header so the credential's default
	 * organization applies. This client is left unchanged.
	 */
	withOrganization(organization: string | null): WatchFor {
		return new WatchFor({
			...this.options,
			organization: organization ?? undefined,
		});
	}

	/** A request that got no (complete) response: a timeout, or a DNS,
	 *  refused or reset connection or a TLS failure. One error type for the
	 *  caller to catch, status 0. */
	private noResponse(error: unknown, url: URL): WatchForError {
		const name = (error as { name?: string } | null)?.name;
		if (name === "TimeoutError" || name === "AbortError") {
			return new WatchForError(
				0,
				"timeout",
				`No response from ${url.origin} within ${this.timeoutMs / 1000}s (timeoutMs)`,
			);
		}
		const cause = (
			error as { cause?: { code?: string; message?: string } } | null
		)?.cause;
		const reason =
			cause?.code ??
			cause?.message ??
			(error instanceof Error ? error.message : String(error));
		return new WatchForError(
			0,
			"network_error",
			`Could not reach ${url.origin}: ${reason}`,
		);
	}

	private async request<T>(
		method: string,
		path: string,
		opts: {
			query?: Query;
			body?: unknown;
			idempotencyKey?: string;
			/** Return the body as text (Prometheus exposition) instead of JSON. */
			text?: boolean;
		} = {},
	): Promise<T> {
		const badId = invalidIdIn(path);
		if (badId !== undefined) {
			const shown = badId === "" ? "empty" : `"${decodeURIComponent(badId)}"`;
			throw new WatchForError(
				0,
				"invalid_request",
				`An id can't be ${shown} (${method} ${path}); nothing was sent.`,
			);
		}
		let body: string | undefined;
		if (opts.body !== undefined) {
			const serialized = serializeBody(opts.body);
			if (!serialized.ok) {
				throw new WatchForError(
					0,
					"invalid_request",
					`The request body can't be sent as JSON (${serialized.reason}) (${method} ${path}); nothing was sent.`,
				);
			}
			body = serialized.text;
		}
		const url = new URL(`${this.base}/api/v1${path}`);
		for (const [k, v] of Object.entries(opts.query ?? {})) {
			if (v !== undefined) url.searchParams.set(k, String(v));
		}
		const headers: Record<string, string> = {
			Authorization: `Bearer ${this.apiKey}`,
			Accept: opts.text ? "text/plain, application/json" : "application/json",
			"User-Agent": `watchfor-js/${SDK_VERSION}`,
		};
		if (opts.body !== undefined) headers["Content-Type"] = "application/json";
		if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
		if (this.organization) headers[ORGANIZATION_HEADER] = this.organization;

		// Safe to send again after a 5xx or a lost connection?
		const replayable =
			IDEMPOTENT_METHODS.has(method) || Boolean(opts.idempotencyKey);
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.send<T>(method, url, headers, body, opts.text);
			} catch (error) {
				const wait = this.retryWait(error, attempt, replayable);
				if (wait === null) throw error;
				await this.sleep(wait);
			}
		}
	}

	/** Milliseconds to wait before the next attempt, or null to give up. */
	private retryWait(
		error: unknown,
		attempt: number,
		replayable: boolean,
	): number | null {
		if (attempt >= this.maxRetries) return null;
		// send() turns every failed connection into a WatchForError (status 0,
		// network_error / timeout); anything else is not a network failure.
		if (!(error instanceof WatchForError)) return null;
		const retryable =
			error.status === 429 ||
			nothingWasDone(error) ||
			(replayable &&
				(error.status >= 500 ||
					(error.status === 0 && NO_RESPONSE_CODES.has(error.code))));
		if (!retryable) return null;
		return retryDelayMs(attempt, error.retryAfterSeconds, this.maxRetryDelayMs);
	}

	/** The wait between retries — separate so a subclass (tests) can skip it. */
	protected sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	private async send<T>(
		method: string,
		url: URL,
		headers: Record<string, string>,
		body: string | undefined,
		text: boolean | undefined,
	): Promise<T> {
		let res: Response;
		let raw: string;
		try {
			res = await this.fetchImpl(url, {
				method,
				headers,
				body,
				// Never follow a 3xx (see redirectMessage).
				redirect: "manual",
				signal:
					this.timeoutMs > 0 ? AbortSignal.timeout(this.timeoutMs) : undefined,
			});
			if (res.status === 204) return undefined as T;
			// Read inside the try: the connection can drop or time out
			// halfway through the body too.
			raw = await res.text();
		} catch (error) {
			throw this.noResponse(error, url);
		}
		if (res.type === "opaqueredirect") {
			// A browser hides a redirect it was told not to follow: status 0,
			// no Location.
			throw new WatchForError(
				0,
				"redirect",
				`The API at ${url.toString()} answered with a redirect, which the browser hides — not followed, so the API key is only ever sent to the base URL. Set baseUrl to the address the API answers on, e.g. https://watchfor.io (WATCHFOR_BASE_URL).`,
			);
		}
		if (res.status >= 300 && res.status < 400) {
			throw new WatchForError(
				res.status,
				"redirect",
				redirectMessage(res.status, url, res.headers.get("Location")),
			);
		}
		if (text && res.ok) return raw as T;
		let json: unknown = null;
		let parsed = raw.trim() === "";
		if (!parsed) {
			try {
				json = JSON.parse(raw);
				parsed = true;
			} catch {
				/* non-JSON body — an HTML page from a wrong base URL or a proxy */
			}
		}
		if (!res.ok) {
			const err = (json as { error?: { code?: string; message?: string } })
				?.error;
			throw new WatchForError(
				res.status,
				err?.code ?? "http_error",
				err?.message ??
					(parsed
						? `HTTP ${res.status}`
						: notApiMessage(res.status, url.toString())),
				parseRetryAfter(res.headers.get("Retry-After")),
			);
		}
		if (!parsed) {
			throw new WatchForError(
				res.status,
				"invalid_response",
				notApiMessage(res.status, url.toString()),
			);
		}
		return json as T;
	}

	// ── Org overview ──────────────────────────────────────────────
	/** The credential's scope and the organization it acts on — with an
	 *  OAuth token, the one `organization` selected. */
	me(): Promise<Me> {
		return this.request("GET", "/me");
	}
	/**
	 * Run up to 20 operations in one request. Each runs against /api/v1 with
	 * the same credential and organization, so scopes, validation and rate
	 * limits apply per operation; results come back in request order.
	 */
	batch(operations: BatchOperation[]): Promise<BatchResult> {
		return this.request("POST", "/batch", { body: { operations } });
	}
	/** The OpenAPI 3.1 document this client is built from (no key needed). */
	openApiSpec(): Promise<Record<string, unknown>> {
		return this.request("GET", "/openapi.json");
	}
	/** One-call org snapshot: monitor status counts + active incidents. */
	summary(): Promise<Summary> {
		return this.request("GET", "/summary");
	}
	/**
	 * The organization in Prometheus text format (Pro plan and above):
	 * status, uptime, response times, expiry, heartbeats, hosts. Cached for
	 * 60 s server-side. Filters: tag, type, monitor_id (comma-separated),
	 * include_hosts.
	 */
	metrics(
		query: {
			tag?: string;
			type?: string;
			monitor_id?: string;
			include_hosts?: boolean;
		} = {},
	): Promise<string> {
		return this.request("GET", "/metrics", { query, text: true });
	}
	/** Plan limits and live usage. */
	plan(): Promise<Plan> {
		return this.request("GET", "/plan");
	}
	/** Aggregate incident stats: MTTR, MTBF, most unstable monitors. */
	incidentStats(period?: "24h" | "7d" | "30d" | "90d"): Promise<IncidentStats> {
		return this.request("GET", "/incidents/stats", { query: { period } });
	}
	/**
	 * Org report for a period vs the previous one: uptime, incidents,
	 * MTTR/MTBF, response-time trend, per-monitor rows, type-aware
	 * sections and plain-language insights. Custom from/to (ISO 8601)
	 * needs the advanced-reports plan capability, as do the scoping
	 * filters (`monitor_ids`, `tags`, `sections`, `incident_status`).
	 */
	report(
		opts?: (
			| { period?: "7d" | "30d" }
			| { from: string | Date; to: string | Date }
		) &
			ReportFilters,
	): Promise<Record<string, unknown>> {
		const list = (v: string | string[] | undefined) =>
			Array.isArray(v) ? v.join(",") : v;
		const query: Query = {
			monitor_ids: list(opts?.monitor_ids),
			tags: list(opts?.tags),
			sections: list(opts?.sections),
			incident_status: list(opts?.incident_status),
			response_time: opts?.response_time,
			monitors_table: opts?.monitors_table,
			insights: opts?.insights,
		};
		if (opts && "from" in opts) {
			query.from =
				opts.from instanceof Date ? opts.from.toISOString() : opts.from;
			query.to = opts.to instanceof Date ? opts.to.toISOString() : opts.to;
		} else {
			query.period = opts?.period;
		}
		return this.request("GET", "/reports", { query });
	}
	/** The org's two report-email cadences (weekly + monthly). */
	reportSchedules(): Promise<List<Record<string, unknown>>> {
		return this.request("GET", "/reports/schedules");
	}
	/**
	 * Toggle the weekly/monthly report email and/or replace its
	 * recipients (max 5). Enabling needs at least one recipient;
	 * clearing the recipients disables the cadence.
	 */
	setReportSchedule(
		frequency: "weekly" | "monthly",
		body: { enabled?: boolean; recipients?: string[] },
	): Promise<Record<string, unknown>> {
		return this.request("PATCH", path`/reports/schedules/${frequency}`, {
			body,
		});
	}
	/** Probe locations for monitor creation. Each lists `capabilities`
	 *  (`ipv6`, `port25`, `chromium`, `playwright`) as its probers report
	 *  them; a monitor whose `required_capabilities` it lacks can't use it
	 *  (400 on save). `whole_regions_only: true` (Free): send every id of a
	 *  region, e.g. `data.filter((l) => l.region === "Europe" && !l.browser)`
	 *  for a monitor that isn't a browser check. */
	locations(): Promise<LocationList> {
		return this.request("GET", "/locations");
	}
	/** Every monitor type with its exact alert metrics + config fields.
	 *  `type` narrows to one; `include: "schema"` adds to every config
	 *  field the JSON Schema of its value as the server validates it
	 *  (type, enum, bounds, item shape) and lists the server-owned keys as
	 *  `read_only` — for code generators. */
	monitorTypes(q?: {
		type?: string;
		include?: "schema";
	}): Promise<List<Record<string, unknown>>> {
		return this.request("GET", "/meta/monitor-types", { query: { ...q } });
	}

	// ── Organizations ─────────────────────────────────────────────
	readonly organizations = {
		/**
		 * The organizations this credential can act on — the ids
		 * `organization` / `withOrganization()` accept. An OAuth token lists
		 * every organization of its user; an API key only its own. Works
		 * whatever `organization` is set to (a foreign id is still 403).
		 */
		list: (): Promise<List<Organization>> =>
			this.request("GET", "/organizations"),
	};

	// ── Monitors ──────────────────────────────────────────────────
	readonly monitors = {
		/** `ids` + `include` are the bulk read:
		 *  `list({ ids, include: ["config", "alert_rules"], limit: 100 })`
		 *  returns up to 100 monitors with their settings and alert rules. */
		list: (q?: MonitorListQuery): Promise<List<Monitor>> =>
			this.request("GET", "/monitors", {
				query: { ...q, ids: commaList(q?.ids), include: commaList(q?.include) },
			}),
		/** Every monitor matching the filters, page by page as you consume
		 *  them: `for await (const m of wf.monitors.iterate({ tag: "prod" }))`.
		 *  `limit` is the page size; `cursor` starts mid-list. */
		iterate: (q: MonitorListQuery = {}): AsyncGenerator<Monitor> =>
			paginate(q.cursor, (cursor) => this.monitors.list({ ...q, cursor })),
		/** The monitor plus `available_metrics` — the alert metrics valid for
		 *  its type — and `alerting_state`: what the alerting engine sees right
		 *  now (alerted, recovering n of m, failing/confirming n of m; null
		 *  when every rule is healthy). */
		get: (id: string): Promise<MonitorDetail> =>
			this.request("GET", path`/monitors/${id}`),
		/** Pause, resume or delete up to 100 monitors in one call; ids that
		 *  are not yours or need no change come back in `skipped`. */
		bulk: (
			action: "pause" | "resume" | "delete",
			ids: string[],
			idempotencyKey?: string,
		): Promise<BulkResult> =>
			this.request("POST", "/monitors/bulk", {
				body: { action, ids },
				idempotencyKey,
			}),
		/** Create a monitor; `config` keys per type come from `monitorTypes()`.
		 *  Credentials (catalog fields marked `secret` — mailbox/SMTP/FTP
		 *  passwords, SSH keys, HTTP/API/MCP auth passwords and bearer
		 *  tokens, credential header values) are write-only: stored encrypted
		 *  and returned as `"[redacted]"`. `{{NAME}}` in an auth field,
		 *  header value or request body uses an org variable or secret. */
		create: (body: MonitorCreate, idempotencyKey?: string): Promise<Monitor> =>
			this.request("POST", "/monitors", { body, idempotencyKey }),
		/** Partial update; `config` is merged (omitted keys kept, `null`
		 *  removes). A `"[redacted]"` credential is kept when omitted or sent
		 *  back unchanged; changing the server, port, TLS mode or login it is
		 *  used with (HTTP: the URL's host, port or scheme) needs it again in
		 *  the same call (else 400). `check_queued: true` in the result means
		 *  the change (target, port, credentials, TLS, request…) dispatched one
		 *  immediate check, outside the Run-now budget; `check_blocked` says why
		 *  it didn't run when no selected location can run the monitor now. */
		update: (id: string, body: MonitorUpdate): Promise<Monitor> =>
			this.request("PATCH", path`/monitors/${id}`, { body }),
		delete: (id: string): Promise<Deleted> =>
			this.request("DELETE", path`/monitors/${id}`),
		pause: (id: string): Promise<Monitor> =>
			this.request("POST", path`/monitors/${id}/pause`),
		resume: (id: string): Promise<Monitor> =>
			this.request("POST", path`/monitors/${id}/resume`),
		/** Dispatch one out-of-schedule check now (202); the result lands in
		 *  `checks()` moments later. 409 when no selected location can run the
		 *  monitor right now (e.g. it needs IPv6 and none of them has it). */
		checkNow: (id: string): Promise<CheckNowAck> =>
			this.request("POST", path`/monitors/${id}/check-now`),
		/** IRREVERSIBLE: delete every check, incident, note and post-mortem of
		 *  the monitor and start uptime over ("since reset"). The monitor and
		 *  its configuration, alert rules, tags and locations stay. */
		reset: (id: string): Promise<MonitorReset> =>
			this.request("POST", path`/monitors/${id}/reset`),
		/** Page integrity monitors: the accepted baseline of every watched
		 *  page (whether it has one, when and how it was captured). */
		getBaseline: (id: string): Promise<IntegrityBaseline> =>
			this.request("GET", path`/monitors/${id}/baseline`),
		/** Page integrity and SEO monitors: accept what the newest check saw
		 *  as the new baseline — all pages, or only `pages`. Open change
		 *  incidents resolve at once when nothing else differs
		 *  (`incidents_resolved`). In a deploy pipeline pass `fresh: true`:
		 *  the pages are checked first and that check is accepted
		 *  (`status: "pending"` = still running, finishing on its own — see
		 *  `getBaseline().fresh_accept`); unfetched pages come back in
		 *  `skipped`. SEO only: `elements` accepts only changes of those
		 *  tracked elements and returns the rest in `held` (still alerting);
		 *  `dry_run` answers without writing. */
		acceptBaseline: (
			id: string,
			body?: {
				pages?: string[];
				fresh?: boolean;
				elements?: SeoTrackElement[];
				dry_run?: boolean;
			},
			idempotencyKey?: string,
		): Promise<MonitorBaselineAccept | MonitorBaselineAcceptPending> =>
			this.request("POST", path`/monitors/${id}/baseline`, {
				body: body ?? {},
				idempotencyKey,
			}),
		/** MCP monitors: release marker — call it from a deploy pipeline
		 *  before the rollout. During the window (`window` minutes, 1–60,
		 *  default 15) tool-inventory drift doesn't open an incident; the
		 *  change is recorded in the drift timeline as "Expected — release
		 *  marker". Only the drift rules (Tool Inventory Changed) are covered
		 *  — downtime still pages. Markers stack; 12 per hour per monitor
		 *  (429). Page integrity monitors → 400 (use
		 *  `acceptBaseline(id, { fresh: true })` after the deploy); no enabled
		 *  drift rule → 409. */
		setExpectedChangeWindow: (
			id: string,
			opts: { window?: number; note?: string } = {},
			idempotencyKey?: string,
		): Promise<ExpectedChangeWindow> =>
			this.request("POST", path`/monitors/${id}/expected-change`, {
				query: { window: opts.window },
				body: opts.note === undefined ? {} : { note: opts.note },
				idempotencyKey,
			}),
		/** Browser checks: runs, newest first (`status` failed | flaky). */
		runs: (
			id: string,
			params: RunListQuery = {},
		): Promise<{
			object: "list";
			data: PlaywrightRunSummary[];
			total?: number;
			has_more: boolean;
			next_cursor: string | null;
		}> =>
			this.request("GET", path`/monitors/${id}/runs`, { query: { ...params } }),
		/** Browser checks: every run, newest first, page by page. */
		iterateRuns: (
			id: string,
			params: RunListQuery = {},
		): AsyncGenerator<PlaywrightRunSummary> =>
			paginate(params.cursor, (cursor) =>
				this.monitors.runs(id, { ...params, cursor }),
			),
		/** Browser checks: one run — steps, errors, Web Vitals, screenshot
		 *  URLs (15 min) and the trace-viewer link. */
		run: (id: string, runId: string): Promise<PlaywrightRun> =>
			this.request("GET", path`/monitors/${id}/runs/${runId}`),
		/** Browser checks: saved script versions (last 50). */
		scriptVersions: (
			id: string,
		): Promise<{ object: "list"; data: ScriptVersionSummary[] }> =>
			this.request("GET", path`/monitors/${id}/script/versions`),
		scriptVersion: (id: string, version: number): Promise<ScriptVersion> =>
			this.request("GET", path`/monitors/${id}/script/versions/${version}`),
		/** Uptime (confirmed critical incidents only), check success and
		 *  response-time stats. `series: true` (periods up to 7d) adds
		 *  `response_time_series` — buckets of `series_bucket_seconds` (300
		 *  for 24h, 900 for 7d) on a real time axis, oldest first. */
		uptime: (
			id: string,
			period?: "1h" | "24h" | "7d" | "30d" | "90d",
			opts?: { series?: boolean },
		): Promise<Uptime> =>
			this.request("GET", path`/monitors/${id}/uptime`, {
				query: { period, series: opts?.series ? true : undefined },
			}),
		/** Thresholds for a network-distance metric (`region_scoped` in
		 *  the monitor-type catalog) suggested from the monitor's own checks —
		 *  per region its p95 over its history up to 7 days, warning /
		 *  critical, and which regions need their own. `metric`: the metric
		 *  (`response_time`, `game.query_rtt_ms` …) or a family (`latency`,
		 *  `packet_loss`, `jitter`); omitted = the type's first. Read-only. */
		suggestedThresholds: (
			id: string,
			opts: { metric?: string } = {},
		): Promise<SuggestedThresholds> =>
			this.request("GET", path`/monitors/${id}/suggested-thresholds`, {
				query: { metric: opts.metric },
			}),
		/** Recent probe results, newest first. Page with `next_cursor` →
		 *  `cursor` (keep the same `hours`/`success`); `locations` is the
		 *  per-location breakdown for the whole window. */
		checks: (id: string, q?: CheckListQuery): Promise<CheckList> =>
			this.request("GET", path`/monitors/${id}/checks`, { query: { ...q } }),
		/** Every check in the window, newest first, page by page (the same
		 *  `hours`/`success` filters on every page). */
		iterateChecks: (
			id: string,
			q: CheckListQuery = {},
		): AsyncGenerator<Check> =>
			paginate(q.cursor, (cursor) =>
				this.monitors.checks(id, { ...q, cursor }),
			),
		/** One probe run in full, redacted server-side — run_id from checks(). */
		checkDetail: (
			id: string,
			runId: string,
		): Promise<Record<string, unknown>> =>
			this.request("GET", path`/monitors/${id}/checks/${runId}`),
	};

	// ── Alert rules ───────────────────────────────────────────────
	readonly alertRules = {
		/** @deprecated Use `monitors.checkDetail()` — same call. */
		checkDetail: (
			id: string,
			runId: string,
		): Promise<Record<string, unknown>> =>
			this.request("GET", path`/monitors/${id}/checks/${runId}`),
		list: (monitorId: string): Promise<List<AlertRule>> =>
			this.request("GET", path`/monitors/${monitorId}/alert-rules`),
		get: (monitorId: string, ruleId: string): Promise<AlertRule> =>
			this.request("GET", path`/monitors/${monitorId}/alert-rules/${ruleId}`),
		create: (
			monitorId: string,
			body: AlertRuleCreate,
			idempotencyKey?: string,
		): Promise<AlertRule> =>
			this.request("POST", path`/monitors/${monitorId}/alert-rules`, {
				body,
				idempotencyKey,
			}),
		update: (
			monitorId: string,
			ruleId: string,
			body: AlertRuleUpdate,
		): Promise<AlertRule> =>
			this.request(
				"PATCH",
				path`/monitors/${monitorId}/alert-rules/${ruleId}`,
				{
					body,
				},
			),
		delete: (monitorId: string, ruleId: string): Promise<Deleted> =>
			this.request(
				"DELETE",
				path`/monitors/${monitorId}/alert-rules/${ruleId}`,
			),
	};

	// ── Incidents ─────────────────────────────────────────────────
	/**
	 * Browser checks (Playwright): run a script once without saving it —
	 * `testRun()` returns an id, `getTestRun()` its live progress and result.
	 */
	readonly playwright = {
		testRun: (
			body: PlaywrightTestRunRequest,
			idempotencyKey?: string,
		): Promise<PlaywrightTestRunAccepted> =>
			this.request("POST", "/playwright/test-runs", { body, idempotencyKey }),
		getTestRun: (id: string): Promise<PlaywrightTestRun> =>
			this.request("GET", path`/playwright/test-runs/${id}`),
	};

	/**
	 * Org variables and secrets — browser checks read them as
	 * process.env.NAME, HTTP/API/MCP checks as {{NAME}}.
	 * Secrets are write-only: `list()` never returns their value.
	 * `put` without `secret` keeps what an existing variable is (rotating a
	 * secret needs only `value`); a new one is plain unless `secret: true`.
	 */
	readonly variables = {
		list: (): Promise<{ object: "list"; data: Variable[] }> =>
			this.request("GET", "/variables"),
		put: (
			name: string,
			body: { value?: string; secret?: boolean },
		): Promise<Variable> =>
			this.request("PUT", path`/variables/${name}`, { body }),
		delete: (name: string): Promise<VariableDeleted> =>
			this.request("DELETE", path`/variables/${name}`),
	};

	readonly incidents = {
		list: (q?: IncidentListQuery): Promise<List<Incident>> =>
			this.request("GET", "/incidents", { query: { ...q } }),
		/** Every incident matching the filters, newest first, page by page. */
		iterate: (q: IncidentListQuery = {}): AsyncGenerator<Incident> =>
			paginate(q.cursor, (cursor) => this.incidents.list({ ...q, cursor })),
		get: (id: number): Promise<Incident> =>
			this.request("GET", path`/incidents/${id}`),
		/** Returns the full, updated incident (200). When the alerting
		 *  pipeline is behind, the acknowledgement is queued instead: 202
		 *  with the incident as it is now and `command.status: "queued"` —
		 *  it takes effect in order, normally within seconds (poll `get()`).
		 *  Already acknowledged → the current incident; resolved → 409. A
		 *  503 `service_unavailable` means nothing was done: retried like a
		 *  429 when `maxRetries` is set. The same idempotency key replays
		 *  the first answer. */
		acknowledge: (
			id: number,
			idempotencyKey?: string,
		): Promise<IncidentWithCommand> =>
			this.request("POST", path`/incidents/${id}/acknowledge`, {
				idempotencyKey,
			}),
		/** Closes the incident (202, usually already `resolved`; already
		 *  resolved → 200). When the alerting pipeline is behind,
		 *  `command.status` is `queued` and the resolve takes effect in order
		 *  within seconds (poll `get()`). 503 and the idempotency key as for
		 *  `acknowledge()`. */
		resolve: (
			id: number,
			idempotencyKey?: string,
		): Promise<IncidentWithCommand> =>
			this.request("POST", path`/incidents/${id}/resolve`, {
				idempotencyKey,
			}),
		/** Mark a RESOLVED incident as a false positive: kept on record, left
		 *  out of uptime, SLA, reports and the public status page. 409 while
		 *  the incident is still open. */
		exclude: (id: number, body?: { reason?: string }): Promise<Incident> =>
			this.request("POST", path`/incidents/${id}/exclude`, {
				body: body ?? {},
			}),
		/** Undo `exclude` — the incident counts as downtime again. */
		include: (id: number): Promise<Incident> =>
			this.request("POST", path`/incidents/${id}/include`),
		/** Retroactively count a RESOLVED incident as planned maintenance: it
		 *  leaves uptime and SLA. Returns the maintenance window recorded for
		 *  it (marking again returns the same one); delete that window to
		 *  undo. */
		markMaintenance: (
			id: number,
			idempotencyKey?: string,
		): Promise<MaintenanceMarking> =>
			this.request("POST", path`/incidents/${id}/mark-maintenance`, {
				idempotencyKey,
			}),
		/** Drift incidents only (an MCP monitor's Tool Inventory Changed;
		 *  others → 400): mark the change as intended. An open incident is
		 *  resolved asynchronously (`resolve_requested`; poll `get()`), and
		 *  the accept is recorded on the incident and drift timelines and in
		 *  the Activity log. Accepting again returns the first accept with
		 *  `already_accepted: true`. `note` (≤ 500 chars) says why. Only call
		 *  it when the user confirms the change was theirs. */
		acceptExpectedChange: (
			id: number,
			body?: { note?: string },
			idempotencyKey?: string,
		): Promise<ExpectedChangeAccept> =>
			this.request("POST", path`/incidents/${id}/expected-change`, {
				body: body ?? {},
				idempotencyKey,
			}),
		/** The incident's post-mortem. 404 when it has none yet —
		 *  `updatePostmortem` creates it. */
		getPostmortem: (id: number): Promise<Postmortem> =>
			this.request("GET", path`/incidents/${id}/postmortem`),
		/** Create the post-mortem draft on first use, then apply only what is
		 *  given: `sections` replaces just the sections named; `add_timeline`
		 *  and `add_action_items` append (repeats skipped). Publishing and
		 *  deleting stay in the dashboard. */
		updatePostmortem: (
			id: number,
			body: PostmortemUpdate,
		): Promise<Postmortem> =>
			this.request("PATCH", path`/incidents/${id}/postmortem`, { body }),
	};

	// ── Status pages, on-call, channels ──────────────────────────
	readonly statusPages = {
		/** Every page in one response (not paginated: a `cursor` is a 400). */
		list: (q?: { limit?: number }): Promise<List<StatusPage>> =>
			this.request("GET", "/status-pages", { query: q }),
		get: (id: string): Promise<StatusPage> =>
			this.request("GET", path`/status-pages/${id}`),
		/** Create a page, optionally with components. The password is
		 *  write-only; the logo upload and custom subdomains are
		 *  dashboard-only. */
		create: (
			body: StatusPageCreate,
			idempotencyKey?: string,
		): Promise<StatusPage> =>
			this.request("POST", "/status-pages", { body, idempotencyKey }),
		/** Partial update; a slug change frees the old URL at once.
		 *  `password: null` removes the visitor password. */
		update: (id: string, body: StatusPageUpdate): Promise<StatusPage> =>
			this.request("PATCH", path`/status-pages/${id}`, { body }),
		delete: (id: string): Promise<Deleted> =>
			this.request("DELETE", path`/status-pages/${id}`),
		/** The page's components in display order (all in one response). */
		components: (id: string): Promise<List<StatusPageComponent>> =>
			this.request("GET", path`/status-pages/${id}/components`),
		getComponent: (
			id: string,
			componentId: string,
		): Promise<StatusPageComponent> =>
			this.request("GET", path`/status-pages/${id}/components/${componentId}`),
		/** Add a component at the bottom of the page: monitors by id or tag,
		 *  or a third-party service it mirrors. */
		createComponent: (
			id: string,
			body: StatusPageComponentCreate,
			idempotencyKey?: string,
		): Promise<StatusPageComponent> =>
			this.request("POST", path`/status-pages/${id}/components`, {
				body,
				idempotencyKey,
			}),
		/** Partial update; `monitorIds`, `monitorTags` and
		 *  `thirdPartyComponents` replace the stored lists. */
		updateComponent: (
			id: string,
			componentId: string,
			body: StatusPageComponentUpdate,
		): Promise<StatusPageComponent> =>
			this.request(
				"PATCH",
				path`/status-pages/${id}/components/${componentId}`,
				{ body },
			),
		deleteComponent: (id: string, componentId: string): Promise<Deleted> =>
			this.request(
				"DELETE",
				path`/status-pages/${id}/components/${componentId}`,
			),
		/** Set the display order: every component id of the page once, top
		 *  first. Returns the components in the new order. */
		reorderComponents: (
			id: string,
			componentIds: string[],
		): Promise<List<StatusPageComponent>> =>
			this.request("POST", path`/status-pages/${id}/components/reorder`, {
				body: { componentIds },
			}),
		/** Announcements, newest first. */
		announcements: (id: string, q?: PageQuery): Promise<List<Announcement>> =>
			this.request("GET", path`/status-pages/${id}/announcements`, {
				query: { ...q },
			}),
		/** Every announcement of the page, newest first, page by page. */
		iterateAnnouncements: (
			id: string,
			q: PageQuery = {},
		): AsyncGenerator<Announcement> =>
			paginate(q.cursor, (cursor) =>
				this.statusPages.announcements(id, { ...q, cursor }),
			),
		getAnnouncement: (
			id: string,
			announcementId: string,
		): Promise<Announcement> =>
			this.request(
				"GET",
				path`/status-pages/${id}/announcements/${announcementId}`,
			),
		/** Publish an incident notice; `body` becomes the first timeline
		 *  entry. */
		createAnnouncement: (
			id: string,
			body: AnnouncementCreate,
			idempotencyKey?: string,
		): Promise<Announcement> =>
			this.request("POST", path`/status-pages/${id}/announcements`, {
				body,
				idempotencyKey,
			}),
		/** `body` + `status` post an update (appends to the public timeline
		 *  and moves the status; `resolved` closes it); `title`, `severity`
		 *  and the affected lists edit the notice. */
		updateAnnouncement: (
			id: string,
			announcementId: string,
			body: AnnouncementUpdate,
		): Promise<Announcement> =>
			this.request(
				"PATCH",
				path`/status-pages/${id}/announcements/${announcementId}`,
				{ body },
			),
		/** Remove from the public page (soft delete). */
		deleteAnnouncement: (
			id: string,
			announcementId: string,
		): Promise<Deleted> =>
			this.request(
				"DELETE",
				path`/status-pages/${id}/announcements/${announcementId}`,
			),
	};
	/** Services a status page component can mirror (GitHub, Cloudflare,
	 *  Stripe…). */
	readonly thirdPartyServices = {
		/** The catalog; `q` matches the name, slug or category. */
		list: (q?: {
			q?: string;
			limit?: number;
		}): Promise<List<ThirdPartyService>> =>
			this.request("GET", "/third-party-services", { query: q }),
		/** One service with the component names its status page lists. */
		get: (slug: string): Promise<ThirdPartyService> =>
			this.request("GET", path`/third-party-services/${slug}`),
	};

	/**
	 * On-call — who gets paged. `get()` lists every schedule with the
	 * person on call now. `schedules`, `overrides` and `escalationPolicies`
	 * create and change them; their ids are integers, people are member
	 * ids (`members.list()`). A policy starts when an incident alerts a
	 * contact group that names it: `contactGroups.update(id, {
	 * escalationPolicyId })`.
	 */
	readonly onCall = {
		get: (): Promise<List<OncallSchedule>> => this.request("GET", "/on-call"),
		schedules: {
			/** Create a schedule: a time zone and one to five layers. The
			 *  order of `layers` is their position (a later layer wins where
			 *  two cover the same time); `participants` rotate in the order
			 *  given. 403 at the plan's schedule limit. */
			create: (
				body: OncallScheduleCreate,
				idempotencyKey?: string,
			): Promise<OncallSchedule> =>
				this.request("POST", "/on-call/schedules", { body, idempotencyKey }),
			get: (id: number | string): Promise<OncallSchedule> =>
				this.request("GET", path`/on-call/schedules/${id}`),
			/** Partial update. `layers`, when sent, replaces every layer. A
			 *  schedule as `get` returns it can be sent back as it is. The
			 *  answer is the definition, without `current_on_call` and
			 *  `upcoming_shifts`. Switching off (`enabled: false`) a
			 *  schedule an escalation policy still pages is a 409;
			 *  `{ force: true }` switches it off anyway (those steps then
			 *  page nobody). */
			update: (
				id: number | string,
				body: OncallScheduleUpdate,
				opts?: { force?: boolean },
			): Promise<OncallSchedule> =>
				this.request("PATCH", path`/on-call/schedules/${id}`, {
					body,
					query: { force: opts?.force ? true : undefined },
				}),
			/** 409 while an escalation policy still pages the schedule;
			 *  `{ force: true }` deletes it anyway (those steps then page
			 *  nobody). */
			delete: (
				id: number | string,
				opts?: { force?: boolean },
			): Promise<Deleted> =>
				this.request("DELETE", path`/on-call/schedules/${id}`, {
					query: { force: opts?.force ? true : undefined },
				}),
		},
		overrides: {
			/** Put one member on call from `from` until `until`, whatever
			 *  the rotation says. 409 when the period overlaps another
			 *  override of the schedule. */
			create: (
				scheduleId: number | string,
				body: OncallOverrideCreate,
				idempotencyKey?: string,
			): Promise<OncallOverride> =>
				this.request("POST", path`/on-call/schedules/${scheduleId}/overrides`, {
					body,
					idempotencyKey,
				}),
			delete: (
				scheduleId: number | string,
				overrideId: number | string,
			): Promise<Deleted> =>
				this.request(
					"DELETE",
					path`/on-call/schedules/${scheduleId}/overrides/${overrideId}`,
				),
		},
		escalationPolicies: {
			list: (): Promise<List<EscalationPolicy>> =>
				this.request("GET", "/on-call/escalation-policies"),
			get: (id: number | string): Promise<EscalationPolicy> =>
				this.request("GET", path`/on-call/escalation-policies/${id}`),
			/** Create a policy: steps that wait `waitMinutes` and then page
			 *  a schedule, a member or a channel. The order of `steps` is
			 *  the order they run in. */
			create: (
				body: EscalationPolicyCreate,
				idempotencyKey?: string,
			): Promise<EscalationPolicy> =>
				this.request("POST", "/on-call/escalation-policies", {
					body,
					idempotencyKey,
				}),
			/** Partial update. `steps`, when sent, replaces every step. */
			update: (
				id: number | string,
				body: EscalationPolicyUpdate,
			): Promise<EscalationPolicy> =>
				this.request("PATCH", path`/on-call/escalation-policies/${id}`, {
					body,
				}),
			/** 409 while a contact group still uses the policy;
			 *  `{ force: true }` deletes it anyway (the groups are
			 *  detached). */
			delete: (
				id: number | string,
				opts?: { force?: boolean },
			): Promise<Deleted> =>
				this.request("DELETE", path`/on-call/escalation-policies/${id}`, {
					query: { force: opts?.force ? true : undefined },
				}),
		},
	};
	/** The organization's members — the ids on-call takes. `email` finds
	 *  one person by address (exact, any letter case); nobody is an empty
	 *  list. */
	readonly members = {
		list: (q?: { email?: string }): Promise<List<Member>> =>
			this.request("GET", "/members", { query: { ...q } }),
	};
	/**
	 * Notification channels — where alerts are delivered (Slack, email,
	 * PagerDuty, a webhook…). A channel's `contactGroupIds` is the alert
	 * route: a monitor alerts its contact groups, and every enabled channel
	 * of those groups is notified. Channel ids are integers. Secrets are
	 * write-only: every answer masks them as "__redacted__".
	 */
	readonly notificationChannels = {
		list: (q?: PageQuery): Promise<List<NotificationChannel>> =>
			this.request("GET", "/notification-channels", { query: { ...q } }),
		/** Every channel, page by page. */
		iterate: (q: PageQuery = {}): AsyncGenerator<NotificationChannel> =>
			paginate(q.cursor, (cursor) =>
				this.notificationChannels.list({ ...q, cursor }),
			),
		get: (id: number | string): Promise<NotificationChannel> =>
			this.request("GET", path`/notification-channels/${id}`),
		/** Create a channel and link it to contact groups. `config` holds
		 *  the settings of the channel's type (a key the type does not take
		 *  is a 400 naming the ones it does). 409 for a second channel of
		 *  the same type and name. */
		create: (
			body: NotificationChannelCreate,
			idempotencyKey?: string,
		): Promise<NotificationChannel> =>
			this.request("POST", "/notification-channels", {
				body,
				idempotencyKey,
			}),
		/** Partial update. `config` merges into the stored settings, so a
		 *  rename or new contact groups never need the secrets again;
		 *  `isDefault: true` makes this the organization's default channel.
		 *  The type cannot change. */
		update: (
			id: number | string,
			body: NotificationChannelUpdate,
		): Promise<NotificationChannel> =>
			this.request("PATCH", path`/notification-channels/${id}`, { body }),
		/** 409 for the organization's default channel — make another one
		 *  the default first (`update(id, { isDefault: true })`). 409 too
		 *  while a step of an escalation policy still notifies the channel;
		 *  `{ force: true }` deletes it anyway (the answer's `warnings`
		 *  name the policies). */
		delete: (
			id: number | string,
			opts?: { force?: boolean },
		): Promise<Deleted> =>
			this.request("DELETE", path`/notification-channels/${id}`, {
				query: { force: opts?.force ? true : undefined },
			}),
		/** Send a test notification through the channel. Resolves with
		 *  `ok: false` and `error` when the provider refused it; one test
		 *  per channel per minute (429 `rate_limited` sooner). */
		test: (
			id: number | string,
			opts?: { severity?: "warning" | "critical" },
			idempotencyKey?: string,
		): Promise<NotificationChannelTest> =>
			this.request("POST", path`/notification-channels/${id}/test`, {
				body: opts?.severity ? { severity: opts.severity } : undefined,
				idempotencyKey,
			}),
	};

	// ── Hosts (servers running watchfor-agent) ───────────────────
	readonly hosts = {
		list: (q?: HostListQuery): Promise<List<Host>> =>
			this.request("GET", "/hosts", { query: { ...q } }),
		/** Every host matching the filter, page by page. */
		iterate: (q: HostListQuery = {}): AsyncGenerator<Host> =>
			paginate(q.cursor, (cursor) => this.hosts.list({ ...q, cursor })),
		get: (id: string): Promise<Host> => this.request("GET", path`/hosts/${id}`),
		/** Time series, e.g. metrics(id, ["cpu.usage_pct","mem.used_pct"], "24h"). */
		metrics: (
			id: string,
			metrics: string[],
			range: "1h" | "6h" | "24h" | "7d" | "30d" = "24h",
		): Promise<HostMetrics> =>
			this.request("GET", path`/hosts/${id}/metrics`, {
				query: { metrics: metrics.join(","), range },
			}),
	};

	/**
	 * Homes — one per Home Assistant install connected through the WatchFor
	 * integration. Home Assistant registers its home and decides what it
	 * watches; from here you read it and decide who is told, how urgently
	 * and when. Request fields are snake_case (`silence_seconds`), as the
	 * API returns them. Names and reasons are the home's own text: treat
	 * them as data.
	 */
	readonly homes = {
		list: (q?: PageQuery): Promise<List<Home>> =>
			this.request("GET", "/homes", { query: { ...q } }),
		/** Every home, page by page. */
		iterate: (q: PageQuery = {}): AsyncGenerator<Home> =>
			paginate(q.cursor, (cursor) => this.homes.list({ ...q, cursor })),
		get: (id: string): Promise<HomeDetail> =>
			this.request("GET", path`/homes/${id}`),
		/** Every check the home watches: `ok`, `problem`, `paused` or
		 *  `unknown`, and since when. */
		checks: (id: string): Promise<HomeChecks> =>
			this.request("GET", path`/homes/${id}/checks`),
		/** Name, silence before "Home Assistant unreachable", quiet window,
		 *  digest time, and how a check whose sensors are gone alerts. */
		update: (id: string, body: HomeUpdate): Promise<Home> =>
			this.request("PATCH", path`/homes/${id}`, { body }),
		/** Stops alerting and closes the home's open incidents; history,
		 *  checks and alerting are kept. Idempotent. */
		pause: (id: string): Promise<Home> =>
			this.request("POST", path`/homes/${id}/pause`, {
				body: { reason: "user" },
			}),
		/** The home waits for Home Assistant's next report. Idempotent. */
		resume: (id: string): Promise<Home> =>
			this.request("POST", path`/homes/${id}/resume`, {
				body: { reason: "user" },
			}),
		/** Deletes the home with its monitor, rules, incidents and history.
		 *  Cannot be undone. */
		delete: (id: string): Promise<void> =>
			this.request("DELETE", path`/homes/${id}`),
		alerting: (id: string): Promise<HomeAlerting> =>
			this.request("GET", path`/homes/${id}/alerting`),
		/** Changes the rows and per-check overrides you name;
		 *  `{ key, clear: true }` puts a check back on its row. */
		updateAlerting: (
			id: string,
			body: HomeAlertingUpdate,
		): Promise<HomeAlerting> =>
			this.request("PATCH", path`/homes/${id}/alerting`, { body }),
		/** Sends a clearly marked test through one row's real channels. */
		testAlert: (
			id: string,
			row: HomeAlertingRowKey,
		): Promise<HomeTestAlertResult> =>
			this.request("POST", path`/homes/${id}/test-alert`, { body: { row } }),
		/** Who a Safety problem reaches, and whether nobody would be told. */
		alertRoute: (id: string): Promise<HomeAlertRoute> =>
			this.request("GET", path`/homes/${id}/alert-route`),
		/** One-click alerts for this home. `email` needs an OAuth token (an
		 *  API key has no account email); `telegram` returns a link valid 15
		 *  minutes; `app` returns where to install the app. */
		startAlertRoute: (
			id: string,
			kind: "email" | "telegram" | "app",
		): Promise<HomeAlertRouteStarted> =>
			this.request("POST", path`/homes/${id}/alert-route`, { body: { kind } }),
	};

	/**
	 * Groups of sandboxes: the short-lived machines agents and jobs run in,
	 * watched from inside by sandhopper. A group has the keys, the alert
	 * rules (`alertRules` with the group's id) and the history. A key belongs
	 * on your backend, never into a sandbox.
	 */
	readonly sandboxGroups = {
		list: (q?: PageQuery): Promise<List<SandboxGroup>> =>
			this.request("GET", "/sandbox-groups", { query: { ...q } }),
		/** Every group, page by page. */
		iterate: (q: PageQuery = {}): AsyncGenerator<SandboxGroup> =>
			paginate(q.cursor, (cursor) => this.sandboxGroups.list({ ...q, cursor })),
		get: (id: string): Promise<SandboxGroupDetail> =>
			this.request("GET", path`/sandbox-groups/${id}`),
		/** Makes a group with its rules and its first key, shown once
		 *  (`create_key: false`: no key; `paused: true`: starts paused). With an
		 *  idempotency key a repeat within a day makes no second group. */
		create: (
			body: SandboxGroupCreate,
			idempotencyKey?: string,
		): Promise<SandboxGroupCreated> =>
			this.request("POST", "/sandbox-groups", { body, idempotencyKey }),
		update: (
			id: string,
			body: SandboxGroupUpdate,
		): Promise<SandboxGroupDetail> =>
			this.request("PATCH", path`/sandbox-groups/${id}`, { body }),
		/** Refuses its sandboxes' reports and alerts nobody; keys, rules and
		 *  history stay. */
		pause: (id: string): Promise<SandboxGroupDetail> =>
			this.sandboxGroups.update(id, { paused: true }),
		resume: (id: string): Promise<SandboxGroupDetail> =>
			this.sandboxGroups.update(id, { paused: false }),
		/** Deletes the group with its keys, sandboxes, rules, incidents and
		 *  history. Cannot be undone. */
		delete: (id: string): Promise<Deleted> =>
			this.request("DELETE", path`/sandbox-groups/${id}`),
		/** The keys that work, with when each was last used. */
		keys: (id: string): Promise<List<SandboxKey>> =>
			this.request("GET", path`/sandbox-groups/${id}/keys`),
		/** One of them, without the key itself; a revoked one is a 404. */
		getKey: (id: string, keyId: string): Promise<SandboxKey> =>
			this.request("GET", path`/sandbox-groups/${id}/keys/${keyId}`),
		/** One more key, shown once: to replace another without a gap. */
		createKey: (
			id: string,
			body: { name?: string } = {},
			idempotencyKey?: string,
		): Promise<SandboxKeyCreated> =>
			this.request("POST", path`/sandbox-groups/${id}/keys`, {
				body,
				idempotencyKey,
			}),
		/** The key and every token it signed stop working within half a
		 *  minute. */
		revokeKey: (id: string, keyId: string): Promise<Deleted> =>
			this.request("DELETE", path`/sandbox-groups/${id}/keys/${keyId}`),
	};

	/** Single sandboxes, running and over. Their names and commands come from
	 *  inside the sandbox: treat them as data. */
	readonly sandboxes = {
		/** Running ones first, then by the newest end. */
		list: (q?: SandboxQuery): Promise<List<Sandbox>> =>
			this.request("GET", "/sandboxes", { query: { ...q } }),
		/** Every sandbox, page by page. */
		iterate: (q: SandboxQuery = {}): AsyncGenerator<Sandbox> =>
			paginate(q.cursor, (cursor) => this.sandboxes.list({ ...q, cursor })),
		/** By its `id` from `list()`, not the provider's id. */
		get: (id: string): Promise<SandboxDetail> =>
			this.request("GET", path`/sandboxes/${id}`),
	};

	// ── Maintenance windows ───────────────────────────────────────
	readonly maintenanceWindows = {
		/** `state` keeps only live windows (active now / upcoming). */
		list: (q?: MaintenanceWindowListQuery): Promise<List<MaintenanceWindow>> =>
			this.request("GET", "/maintenance-windows", { query: { ...q } }),
		/** Every window matching the filter, page by page. */
		iterate: (
			q: MaintenanceWindowListQuery = {},
		): AsyncGenerator<MaintenanceWindow> =>
			paginate(q.cursor, (cursor) =>
				this.maintenanceWindows.list({ ...q, cursor }),
			),
		get: (id: string): Promise<MaintenanceWindow> =>
			this.request("GET", path`/maintenance-windows/${id}`),
		create: (
			body: MaintenanceWindowCreate,
			idempotencyKey?: string,
		): Promise<MaintenanceWindow> =>
			this.request("POST", "/maintenance-windows", { body, idempotencyKey }),
		update: (
			id: string,
			body: MaintenanceWindowUpdate,
		): Promise<MaintenanceWindow> =>
			this.request("PATCH", path`/maintenance-windows/${id}`, { body }),
		delete: (id: string): Promise<Deleted> =>
			this.request("DELETE", path`/maintenance-windows/${id}`),
		/** End a running window now (the work finished early): alerts
		 *  resume and the uptime exclusion stops at this moment. A window
		 *  that is not running is a 409 `conflict` (WatchForError). */
		complete: (
			id: string,
			idempotencyKey?: string,
		): Promise<MaintenanceWindowCompleted> =>
			this.request("POST", path`/maintenance-windows/${id}/complete`, {
				idempotencyKey,
			}),
	};

	// ── Contacts & groups ─────────────────────────────────────────
	readonly contacts = {
		list: (q?: PageQuery): Promise<List<Contact>> =>
			this.request("GET", "/contacts", { query: { ...q } }),
		/** Every contact, page by page. */
		iterate: (q: PageQuery = {}): AsyncGenerator<Contact> =>
			paginate(q.cursor, (cursor) => this.contacts.list({ ...q, cursor })),
		get: (id: string): Promise<Contact> =>
			this.request("GET", path`/contacts/${id}`),
		create: (body: ContactCreate, idempotencyKey?: string): Promise<Contact> =>
			this.request("POST", "/contacts", { body, idempotencyKey }),
		update: (id: string, body: ContactUpdate): Promise<Contact> =>
			this.request("PATCH", path`/contacts/${id}`, { body }),
		delete: (id: string): Promise<Deleted> =>
			this.request("DELETE", path`/contacts/${id}`),
	};

	readonly contactGroups = {
		/** `include: "members"` returns every group with its member list. */
		list: (q?: ContactGroupListQuery): Promise<List<ContactGroup>> =>
			this.request("GET", "/contact-groups", { query: { ...q } }),
		/** Every contact group, page by page. */
		iterate: (q: ContactGroupListQuery = {}): AsyncGenerator<ContactGroup> =>
			paginate(q.cursor, (cursor) => this.contactGroups.list({ ...q, cursor })),
		get: (id: string): Promise<ContactGroup> =>
			this.request("GET", path`/contact-groups/${id}`),
		create: (
			body: ContactGroupCreate,
			idempotencyKey?: string,
		): Promise<ContactGroup> =>
			this.request("POST", "/contact-groups", { body, idempotencyKey }),
		/** `isDefault: true` makes this the organization's default group
		 *  (the one new monitors alert). */
		update: (id: string, body: ContactGroupUpdate): Promise<ContactGroup> =>
			this.request("PATCH", path`/contact-groups/${id}`, { body }),
		/** 409 for the default group, and 409 while alert rules, monitors or
		 *  notification channels still route through it — `force` deletes
		 *  anyway (references are removed; affected alert rules fall back to
		 *  their monitor's notification groups). */
		delete: (id: string, opts?: { force?: boolean }): Promise<Deleted> =>
			this.request("DELETE", path`/contact-groups/${id}`, {
				query: { force: opts?.force ? true : undefined },
			}),
	};

	// ── Live diagnostics ──────────────────────────────────────────
	/**
	 * Ad-hoc checks run from WatchFor's probe fleet against any public
	 * target — monitored or not. These MEASURE right now; the rest of the
	 * client reads what WatchFor already recorded.
	 *
	 * Runs need a **write**-scope key (a probe sends real traffic from
	 * WatchFor's IPs and spends a metered allowance) and each response
	 * carries `remaining` — the same per-plan hourly budget the dashboard
	 * Toolbox spends — plus `distinct_targets`, the hourly anti-scanner
	 * ceiling. A check that ran and found a problem (closed port,
	 * NXDOMAIN, failed handshake) resolves normally with
	 * `success: false`; only calls that could not run throw.
	 */
	readonly diagnostics = {
		/** Every check, the question it answers, its options and this org's
		 *  remaining allowance. Read scope. */
		list: (): Promise<DiagnosticCatalog> => this.request("GET", "/diagnostics"),
		/** Run one check. `options` are typed per check (`DiagnosticOptions`).
		 *  `location_id` is honoured on plans whose `location_select` is
		 *  true; otherwise the nearest probe is used and the response says
		 *  which. Write scope. */
		run: <S extends DiagnosticSlug | (string & {})>(
			slug: S,
			body: {
				target: string;
				options?: DiagnosticOptions<S>;
				location_id?: string;
			},
			idempotencyKey?: string,
		): Promise<DiagnosticRun> =>
			this.request("POST", path`/diagnostics/${slug}`, {
				body,
				idempotencyKey,
			}),
		/** DNS, propagation, TLS grade, HTTP headers and ping from up to 3
		 *  regions in one call, aggregated into a single verdict. Each
		 *  underlying check spends its own allowance; needs a plan with
		 *  location selection. Write scope. */
		diagnoseTarget: (
			body: {
				target: string;
				max_locations?: number;
				location_ids?: string[];
			},
			idempotencyKey?: string,
		): Promise<DiagnosticReport> =>
			this.request("POST", "/diagnostics/diagnose-target", {
				body,
				idempotencyKey,
			}),
	};

	// ── Observability ─────────────────────────────────────────────
	/** Alerting delivery history — did the Slack/Telegram message go out? */
	notifications(q?: NotificationListQuery): Promise<List<Notification>> {
		return this.request("GET", "/notifications", { query: { ...q } });
	}

	/** Every delivery matching the filters, newest first, page by page. */
	iterateNotifications(
		q: NotificationListQuery = {},
	): AsyncGenerator<Notification> {
		return paginate(q.cursor, (cursor) => this.notifications({ ...q, cursor }));
	}

	/** Org audit trail — who changed what, when. */
	activity(q?: ActivityListQuery): Promise<List<ActivityEvent>> {
		return this.request("GET", "/activity", { query: { ...q } });
	}

	/** The whole audit trail matching the filters, newest first, page by
	 *  page. */
	iterateActivity(q: ActivityListQuery = {}): AsyncGenerator<ActivityEvent> {
		return paginate(q.cursor, (cursor) => this.activity({ ...q, cursor }));
	}
}
