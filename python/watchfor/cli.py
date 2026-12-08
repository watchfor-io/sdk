"""`watchfor` command-line interface — a thin wrapper over the SDK.

Reads the API key from ``--api-key`` or the ``WATCHFOR_API_KEY`` env var::

    export WATCHFOR_API_KEY=wf_live_...
    watchfor summary
    watchfor monitors
    watchfor incidents --status firing
    watchfor checks <monitor_id>

An OAuth access token reaches every organization its user belongs to; pick
one with ``--organization <id>`` or ``WATCHFOR_ORGANIZATION``::

    watchfor organizations          # the ids --organization accepts
    watchfor --organization <org-id> monitors

The commands, options and exit codes are the same in the npm, PyPI and
RubyGems CLIs (0 done, 1 the API or the network failed, 2 wrong usage).
This CLI always prints the API's JSON; ``--json`` is accepted for parity.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from ._version import __version__
from .client import WatchFor, WatchForError


def _print(obj: object) -> None:
    print(json.dumps(obj, indent=2, ensure_ascii=False))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="watchfor",
        description="WatchFor uptime & infrastructure monitoring — CLI.",
    )
    parser.add_argument("--version", action="version", version=f"watchfor {__version__}")
    parser.add_argument(
        "--api-key",
        default=os.environ.get("WATCHFOR_API_KEY"),
        help="API key or OAuth access token (or set WATCHFOR_API_KEY).",
    )
    parser.add_argument(
        "--organization",
        default=os.environ.get("WATCHFOR_ORGANIZATION"),
        help=(
            "Organization id to act on, sent as X-WatchFor-Organization (or set "
            "WATCHFOR_ORGANIZATION). OAuth tokens reach every organization their "
            "user belongs to; an API key only accepts its own organization's id."
        ),
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("WATCHFOR_BASE_URL", "https://watchfor.io/api/v1"),
        help="API base URL (https only, except localhost).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print the API's JSON (this CLI's only output; accepted for parity).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("me", help="The organization and scope the credential acts with.")
    sub.add_parser(
        "organizations",
        aliases=["orgs"],
        help="Organizations the credential can act on (ids for --organization).",
    )
    sub.add_parser("summary", help="Org snapshot: status counts + active incidents.")
    sub.add_parser("plan", help="Current plan, limits and usage.")
    sub.add_parser("help", help="Show this help.")
    p_mon = sub.add_parser("monitors", help="List monitors (optional name/target search).")
    p_mon.add_argument("query", nargs="?")
    p_mon.add_argument("--limit", type=int)
    sub.add_parser("locations", help="List probe locations.")
    sub.add_parser("monitor-types", help="Catalog of monitor types.")

    p_inc = sub.add_parser("incidents", help="List incidents.")
    p_inc.add_argument("--status", choices=["firing", "acknowledged", "resolved"])
    p_inc.add_argument("--limit", type=int)

    p_checks = sub.add_parser("checks", help="Recent checks for a monitor.")
    p_checks.add_argument("monitor_id")
    p_checks.add_argument("--failed", action="store_true", help="Failed checks only.")
    p_checks.add_argument("--limit", type=int)
    p_checks.add_argument("--cursor", help="next_cursor from the previous page.")

    p_metrics = sub.add_parser("metrics", help="Prometheus text format (Pro plan and above).")
    p_metrics.add_argument("--tag")
    p_metrics.add_argument("--type")

    p_report = sub.add_parser("report", help="Org report vs the previous period.")
    p_report.add_argument("--period", choices=["7d", "30d"], default="7d")

    # Global options anywhere on the line, as the npm and Ruby CLIs take
    # them (argparse alone wants them before the command).
    rest = list(sys.argv[1:] if argv is None else argv)
    hoisted: list[str] = []
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--json":
            hoisted.append(rest.pop(i))
        elif a == "--organization" and i + 1 < len(rest):
            hoisted += [rest.pop(i), rest.pop(i)]
        elif a.startswith("--organization="):
            hoisted.append(rest.pop(i))
        else:
            i += 1
    args = parser.parse_args(hoisted + rest)

    if args.command == "help":
        parser.print_help()
        return 0
    if not args.api_key:
        parser.error("No API key. Pass --api-key or set WATCHFOR_API_KEY.")

    try:
        wf = WatchFor(
            api_key=args.api_key, base_url=args.base_url, organization=args.organization
        )
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    try:
        if args.command == "me":
            _print(wf.me())
        elif args.command in ("organizations", "orgs"):
            _print(wf.organizations.list())
        elif args.command == "summary":
            _print(wf.summary())
        elif args.command == "plan":
            _print(wf.plan())
        elif args.command == "monitors":
            _print(wf.monitors.list(q=args.query, limit=args.limit))
        elif args.command == "locations":
            _print(wf.locations())
        elif args.command == "monitor-types":
            _print(wf.monitor_types())
        elif args.command == "incidents":
            _print(wf.incidents.list(status=args.status, limit=args.limit))
        elif args.command == "checks":
            _print(
                wf.monitors.checks(
                    args.monitor_id,
                    limit=args.limit,
                    cursor=args.cursor,
                    success=False if args.failed else None,
                )
            )
        elif args.command == "report":
            _print(wf.report(period=args.period))
        elif args.command == "metrics":
            sys.stdout.write(wf.metrics(tag=args.tag, type=args.type))
        else:  # pragma: no cover - argparse enforces choices
            parser.error(f"Unknown command: {args.command}")
    except (WatchForError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
