#!/usr/bin/env node
/**
 * Manual QA driver: run the moveDoneTasks transform against every note in the
 * test-vault and print the before/after diff so a human (or CI) can eyeball the
 * behavior without spinning up the full Obsidian binary.
 *
 * This exercises the SAME pure function the plugin invokes at runtime, so a
 * green run here is strong evidence that the plugin will Do The Right Thing
 * inside Obsidian.
 */
import { readFile, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Compile-on-the-fly using tsx so we can import the TS source directly.
// We assume `tsx` is installed as a dev dependency.
const { moveDoneTasks } = await import(
	pathToFileURL(resolve("src/mover.ts")).href
).catch(async () => {
	// Fallback: import the compiled main.js is a bundle, not the pure module.
	// So we exec tsx to run this script instead if direct TS import failed.
	console.error("Direct .ts import failed. Re-run with: npx tsx scripts/qa-transform.mjs");
	process.exit(3);
});

const vault = resolve("test-vault");
const files = (await readdir(vault))
	.filter((f) => f.endsWith(".md") && f !== "README.md")
	.sort();

let anyChanged = false;
for (const f of files) {
	const full = join(vault, f);
	const before = await readFile(full, "utf8");
	const { changed, content, movedBlockCount } = moveDoneTasks(before);
	console.log(`\n=== ${f} ===`);
	const fmMatch = before.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	const optedIn = fmMatch ? /(^|\n)done-task\s*:\s*["']?true["']?\s*(\r?\n|$)/i.test(fmMatch[1]) : false;
	console.log(`opt-in (done-task: true in FRONTMATTER): ${optedIn}`);
	console.log(`changed: ${changed}   movedBlocks: ${movedBlockCount}`);
	if (changed) {
		anyChanged = true;
		console.log("--- BEFORE ---");
		console.log(before);
		console.log("--- AFTER ---");
		console.log(content);
	}
}

if (!anyChanged) console.log("\nNo files would be modified (all already-quiescent or no-op).");
