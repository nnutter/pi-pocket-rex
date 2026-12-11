/**
 * Puts the extension where Pi Pocket reads it: the module, its Rex client helper, and the zero-build browser module
 * (including pre-bundled xterm.js ES modules) in the drop-in folder.
 *
 *     bun run install-extension            # into ~/.pi-pocket
 *     bun run install-extension --dry-run  # say what it would write
 *
 * Pi Pocket watches the drop-in folder, so a version that is on loads again a moment later.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const here = import.meta.dir;
const root = join(here, "..");
const data = process.env.PI_POCKET_DATA ?? join(homedir(), ".pi-pocket");
const dropins = join(data, "extensions");
const web = join(dropins, "rex");
const dryRun = process.argv.includes("--dry-run");

/** The files that the browser module serves, in the order that they load. */
const browserModule = [
    "index.js",
    "rex-terminal.js",
    "terminal.js",
    "picker.js",
    "terminal.css",
    "xterm.js",
    "xterm-fit.js",
    "xterm-web-links.js",
    "xterm-webgl.js",
    "xterm.css",
];

function say(what: string, where: string): void {
    console.log(`${dryRun ? "would write" : "wrote"} ${what} → ${where}`);
}

function copy(from: string, to: string): void {
    if (dryRun) {
        say(from.slice(root.length + 1), to);
        return;
    }

    mkdirSync(join(to, ".."), { recursive: true });
    copyFileSync(from, to);
}

for (const file of browserModule) {
    copy(join(root, "extensions", "rex", file), join(web, file));
}

copy(join(root, "extensions", "rex.ts"), join(dropins, "rex.ts"));

// The helper beside the module: the connection to a Rex server, which the module imports and Pi Pocket does not load
// on its own, because a file that starts with `_` is a helper rather than a module.
copy(join(root, "extensions", "_rex-client.ts"), join(dropins, "_rex-client.ts"));

const strays = existsSync(web) ? readdirSync(web).filter((file) => !browserModule.includes(file)) : [];

if (strays.length > 0) {
    console.log(`\nNot removed, and not served unless it is one of ${browserModule.join(", ")}: ${strays.join(", ")}`);
}

console.log(`\nTurn it on in Menu → Extensions → Rex.`);
