#!/usr/bin/env node
/**
 * Download the latest release of the Obsidian Tasks plugin and install it into
 * the specified vault's `.obsidian/plugins/obsidian-tasks-plugin/` directory.
 *
 * We fetch the release assets from GitHub directly so a vault can be provisioned
 * for CI or a fresh clone without needing the user to click through Obsidian's
 * community-plugin browser.
 *
 * Usage:
 *   node scripts/install-tasks-into-vault.mjs <path-to-vault>
 */
import { mkdir, writeFile, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
if (args.length === 0) {
	console.error("Usage: node scripts/install-tasks-into-vault.mjs <path-to-vault>");
	process.exit(2);
}

const vaultPath = resolve(args[0].replace(/^~(?=$|\/)/, homedir()));
const vaultStat = await stat(vaultPath).catch(() => null);
if (!vaultStat?.isDirectory()) {
	console.error(`vault path is not a directory: ${vaultPath}`);
	process.exit(1);
}

const pluginDir = join(vaultPath, ".obsidian", "plugins", "obsidian-tasks-plugin");
await mkdir(pluginDir, { recursive: true });

const releaseUrl =
	"https://api.github.com/repos/obsidian-tasks-group/obsidian-tasks/releases/latest";
const headers = { "User-Agent": "obsidian-done-task-installer" };
if (process.env.GITHUB_TOKEN) {
	headers["Authorization"] = `Bearer ${process.env.GITHUB_TOKEN}`;
}

console.log("Fetching latest release metadata…");
const meta = await fetch(releaseUrl, { headers }).then((r) => {
	if (!r.ok) throw new Error(`GitHub API returned ${r.status}`);
	return r.json();
});

const wanted = new Set(["main.js", "manifest.json", "styles.css"]);
const assets = (meta.assets ?? []).filter((a) => wanted.has(a.name));
if (assets.length < 2) {
	throw new Error(
		`could not find main.js + manifest.json among release assets: ${assets
			.map((a) => a.name)
			.join(", ")}`,
	);
}

for (const asset of assets) {
	console.log(`  downloading ${asset.name}…`);
	const buf = await fetch(asset.browser_download_url, { headers }).then((r) => {
		if (!r.ok) throw new Error(`download ${asset.name}: ${r.status}`);
		return r.arrayBuffer();
	});
	await writeFile(join(pluginDir, asset.name), Buffer.from(buf));
}

console.log(`\u2713 installed obsidian-tasks-plugin (v${meta.tag_name}) into ${pluginDir}`);
