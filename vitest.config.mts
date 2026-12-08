import { defineConfig } from "vitest/config";

// The tests in tests/ run the TypeScript, Python and Ruby SDKs and CLIs
// against local mock servers and check that all three send the same requests
// and behave the same way. Python and Ruby cases are skipped when python3 or
// ruby is not on PATH; CI installs both, so nothing is skipped there.
export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		environment: "node",
		watch: false,
		// The tests of a file start together; slow files set their own
		// timeout or `concurrent: false`.
		sequence: { concurrent: true },
		testTimeout: 10_000,
	},
});
