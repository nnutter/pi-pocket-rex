/**
 * Bundles `@xterm/xterm` and its addons into zero-build browser ES modules under `extensions/rex/`,
 * enforcing Pi Pocket's 512 KiB per-file gallery limit.
 *
 *     bun run scripts/vendor-xterm.ts
 */
import { copyFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const outDir = join(root, "extensions", "rex");
const MAX_FILE_BYTES = 512 * 1024;

interface BundleSpec {
    name: string;
    entry: string;
}

const bundles: BundleSpec[] = [
    {
        name: "xterm.js",
        entry: join(root, "node_modules", "@xterm", "xterm", "lib", "xterm.mjs"),
    },
    {
        name: "xterm-fit.js",
        entry: join(root, "node_modules", "@xterm", "addon-fit", "lib", "addon-fit.mjs"),
    },
    {
        name: "xterm-web-links.js",
        entry: join(root, "node_modules", "@xterm", "addon-web-links", "lib", "addon-web-links.mjs"),
    },
    {
        name: "xterm-webgl.js",
        entry: join(root, "node_modules", "@xterm", "addon-webgl", "lib", "addon-webgl.mjs"),
    },
];

let totalBytes = 0;

for (const bundle of bundles) {
    const result = await Bun.build({
        entrypoints: [bundle.entry],
        outdir: outDir,
        naming: bundle.name,
        target: "browser",
        format: "esm",
        minify: true,
    });

    if (!result.success) {
        for (const log of result.logs) console.error(log);
        process.exit(1);
    }

    const outPath = join(outDir, bundle.name);
    const size = statSync(outPath).size;
    totalBytes += size;

    if (size > MAX_FILE_BYTES) {
        console.error(`${bundle.name} is ${size} bytes, exceeding the ${MAX_FILE_BYTES} byte limit`);
        process.exit(1);
    }

    console.log(`bundled ${bundle.name}: ${(size / 1024).toFixed(1)} KiB`);
}

const cssSource = join(root, "node_modules", "@xterm", "xterm", "css", "xterm.css");
const cssTarget = join(outDir, "xterm.css");
copyFileSync(cssSource, cssTarget);
const cssSize = statSync(cssTarget).size;
totalBytes += cssSize;
console.log(`copied xterm.css: ${(cssSize / 1024).toFixed(1)} KiB`);
console.log(`total vendored xterm assets: ${(totalBytes / 1024).toFixed(1)} KiB`);
