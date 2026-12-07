import * as path from "node:path";
import { parseObsidianVersions } from "wdio-obsidian-service";
import { env } from "node:process";

// wdio-obsidian-service caches Obsidian downloads here.
const cacheDir = path.resolve(".obsidian-cache");

// Test against the currently-published Obsidian (both installer & app) by default.
// Override with e.g. `OBSIDIAN_VERSIONS='1.5.11/1.5.11 latest/latest' npm run test:e2e`.
const versions = await parseObsidianVersions(
	env.OBSIDIAN_VERSIONS ?? "latest/latest",
	{ cacheDir },
);

// In CI, print the resolved versions so the workflow can key its download cache on them.
if (env.CI) {
	console.log("obsidian-cache-key:", JSON.stringify(versions));
}

export const config: WebdriverIO.Config = {
	runner: "local",
	framework: "mocha",

	specs: ["./test/e2e/**/*.e2e.ts"],

	maxInstances: Number(env.WDIO_MAX_INSTANCES ?? 1),

	capabilities: versions.map<WebdriverIO.Capabilities>(
		([appVersion, installerVersion]) => ({
			browserName: "obsidian",
			"wdio:obsidianOptions": {
				appVersion,
				installerVersion,
				// Install THIS plugin from the repo root. wdio-obsidian-service will
				// copy `main.js` + `manifest.json` (+ styles.css) into the vault's
				// plugins directory automatically.
				plugins: ["."],
				vault: "test-vault",
			},
		}),
	),

	services: ["obsidian"],
	reporters: ["obsidian"],

	mochaOpts: {
		ui: "bdd",
		timeout: 60 * 1000,
	},

	waitforInterval: 250,
	waitforTimeout: 10_000,
	logLevel: "warn",

	cacheDir,
	injectGlobals: false,
};
