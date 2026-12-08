import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The three SDKs must agree on their version, and each must state it once.
 *
 * This exists because 0.7.1 went out broken. The Python package kept its
 * version in two places — `pyproject.toml` and `watchfor/_version.py` — and
 * only the first was bumped, so PyPI served a package labelled 0.7.1 whose
 * every request identified itself as `watchfor-python/0.7.0`. Nothing
 * failed, nothing warned, and it would have gone unnoticed indefinitely
 * because the number `pip` shows was correct.
 *
 * A registry version can never be re-uploaded, so the only defence is
 * catching it before publish. That is what this is.
 */

const root = join(__dirname, "..");

function npmVersion(): string {
	const pkg = JSON.parse(
		readFileSync(join(root, "typescript/package.json"), "utf8"),
	) as { version: string };
	return pkg.version;
}

function pythonVersion(): string {
	const src = readFileSync(join(root, "python/watchfor/_version.py"), "utf8");
	const m = src.match(/__version__\s*=\s*"([^"]+)"/);
	if (!m) throw new Error("python/watchfor/_version.py has no __version__");
	return m[1] as string;
}

function rubyVersion(): string {
	const src = readFileSync(
		join(root, "ruby/lib/watchfor/version.rb"),
		"utf8",
	);
	const m = src.match(/VERSION\s*=\s*"([^"]+)"/);
	if (!m) throw new Error("ruby/lib/watchfor/version.rb has no VERSION");
	return m[1] as string;
}

describe("SDK versions", () => {
	it("are identical across npm, PyPI and RubyGems", () => {
		const versions = {
			npm: npmVersion(),
			python: pythonVersion(),
			ruby: rubyVersion(),
		};
		const distinct = new Set(Object.values(versions));
		expect(
			distinct.size,
			`SDK versions disagree: ${JSON.stringify(versions)}`,
		).toBe(1);
	});

	it("the npm SDK's User-Agent version matches package.json", () => {
		const src = readFileSync(join(root, "typescript/src/version.ts"), "utf8");
		expect(src.match(/SDK_VERSION = "([^"]+)"/)?.[1]).toBe(npmVersion());
	});

	it("look like semver", () => {
		for (const v of [npmVersion(), pythonVersion(), rubyVersion()]) {
			expect(v).toMatch(/^\d+\.\d+\.\d+$/);
		}
	});

	// The specific 0.7.1 failure: a second, hand-maintained copy of the
	// version inside pyproject.toml. setuptools now reads the module
	// attribute instead, and a literal `version = "..."` reappearing under
	// [project] would mean someone reintroduced the drift.
	it("keep the Python version in exactly one place", () => {
		const toml = readFileSync(join(root, "python/pyproject.toml"), "utf8");
		const projectSection = toml.slice(
			toml.indexOf("[project]"),
			toml.indexOf("[project.urls]"),
		);
		expect(
			/^version\s*=\s*"/m.test(projectSection),
			"pyproject.toml declares a literal version again — it must stay dynamic so _version.py is the only source",
		).toBe(false);
		expect(toml).toContain('attr = "watchfor._version.__version__"');
	});

	// Ruby already does the right thing (the gemspec reads version.rb); this
	// pins it so a future edit cannot quietly hard-code a number instead.
	it("keep the Ruby version in exactly one place", () => {
		const gemspec = readFileSync(
			join(root, "ruby/watchfor.gemspec"),
			"utf8",
		);
		expect(gemspec).toContain("spec.version = Watchfor::VERSION");
		expect(/spec\.version\s*=\s*"/.test(gemspec)).toBe(false);
	});
});
