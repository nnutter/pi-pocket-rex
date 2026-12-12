/**
 * The host list that the picker draws: this machine's server, the hosts that it knows, and the ones that the settings
 * name, each with the sessions under it, and a word for the one that will not answer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import createRex from "../extensions/rex.ts";
import { fakeRex, type FakeRex } from "./fake-rex.ts";
import { fakeWeb, type FakeWeb } from "./fake-web.ts";

const made: Array<FakeWeb | FakeRex> = [];
/** The data folders that the modules in this test wrote to, each thrown away with the test that made it. */
const states: string[] = [];

afterEach(async () => {
    for (const each of made.splice(0)) {
        if ("dispose" in each) await each.dispose();
        else each.stop();
    }

    for (const folder of states.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function serve(options: Parameters<typeof fakeRex>[0] = {}): FakeRex {
    const server = fakeRex(options);

    made.push(server);

    return server;
}

function module(
    settings: Record<string, string> = {},
    ledger?: Record<string, unknown>,
    sessions: Array<{ id: number; cwd: string; title?: string }> = [],
): FakeWeb & { state: string } {
    // A module remembers what it made in Pi Pocket's data folder, so a test gets a folder of its own: the tests of
    // this repository never write into the folder of the person who runs them.
    const state = mkdtempSync(join(tmpdir(), "rex-state-"));

    process.env.PI_POCKET_DIR = state;
    states.push(state);

    if (ledger !== undefined) {
        mkdirSync(join(state, "rex"), { recursive: true });
        writeFileSync(join(state, "rex", "made.json"), JSON.stringify(ledger));
    }

    const fake = fakeWeb({
        settings,
        sessions: sessions.map((each) => ({ ...each, title: each.title ?? "Here", archived: false, updatedAt: 0 })),
    });

    made.push(fake);
    createRex(fake.host as never, fake.web);

    return Object.assign(fake, { state });
}

/** What the module wrote down that it made on a machine, as the next run of it reads the file. */
function ledgerOf(
    state: string,
    host: string,
): { blocks: Record<string, string[]>; conversations: Record<string, { block: string; panes?: string[] }> } {
    try {
        const held = JSON.parse(readFileSync(join(state, "rex", "made.json"), "utf8")) as Record<string, unknown>;

        return (held[host] as { blocks: Record<string, string[]>; conversations: Record<string, { block: string }> }) ?? {
            blocks: {},
            conversations: {},
        };
    } catch {
        return { blocks: {}, conversations: {} };
    }
}

interface HostRow {
    key: string;
    label: string;
    icon: string;
    endpoint: string;
    local: boolean;
    online: boolean;
    error?: string;
    address: string;
    sessions: Array<{
        id: string;
        label: string;
        windows: Array<{ id: string; label: string; block: string; panes: Array<{ block: string; label: string }> }>;
    }>;
}

async function hosts(fake: FakeWeb): Promise<HostRow[]> {
    const body = await fake.call<{ hosts: HostRow[] }>({ method: "GET", path: "hosts" });

    return body.hosts;
}

test("lists the server on this machine, and the sessions that it holds", async () => {
    const local = serve({ sessions: [{ session_id: "session:1", label: "cosmic-brook" }] });
    const fake = module({ local: local.url });

    const rows = await hosts(fake);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ local: true, online: true, endpoint: local.url });
    expect(rows[0]!.sessions).toEqual([{ id: "session:1", label: "cosmic-brook", windows: [] }]);
});

test("lists the windows of a session, with the shell that each one holds", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:1",
                    label: "Here",
                    blocks: [{ block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" }],
                },
                {
                    // A window that a person split for an editor: no terminal, so nothing that a page can draw.
                    window_id: "window:2",
                    label: "notes",
                    blocks: [{ block_id: "block:2", creator_name: "com.superlogical.editor", label: "notes" }],
                },
            ],
        },
        title: "vim README.md",
    });
    const fake = module({ local: local.url });

    const rows = await hosts(fake);

    expect(rows[0]!.sessions).toEqual([
        {
            id: "session:1",
            label: "Pi Pocket",
            windows: [
                {
                    id: "window:1",
                    label: "Here",
                    block: "block:1",
                    panes: [{ block: "block:1", label: "vim README.md" }],
                },
                { id: "window:2", label: "notes", block: "", panes: [] },
            ],
        },
    ]);
});

test("names a window that this module made after its conversation", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:1",
                    label: "Here",
                    blocks: [{ block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" }],
                },
            ],
        },
        title: "vim README.md",
    });
    // The ledger says that the window is the conversation's, so the name of the conversation is the name of the window.
    const fake = module(
        { local: local.url },
        {
            [local.url]: {
                blocks: { "session:1": ["block:1"] },
                conversations: { "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: "/tmp" } },
            },
        },
    );

    const rows = await hosts(fake);

    expect(rows[0]!.sessions[0]!.windows).toEqual([
        { id: "window:1", label: "Here", block: "block:1", panes: [{ block: "block:1", label: "Here" }] },
    ]);
});

test("lists each pane of a window, not one shell per window", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:1",
                    label: "Here",
                    blocks: [
                        { block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" },
                        { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Here 2" },
                    ],
                },
            ],
        },
        title: "vim README.md",
    });
    const fake = module(
        { local: local.url },
        {
            [local.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": {
                        session: "session:1",
                        window: "window:1",
                        block: "block:1",
                        title: "Here",
                        folder: "/tmp",
                        panes: ["block:1", "block:2"],
                    },
                },
            },
        },
    );

    const rows = await hosts(fake);

    // One window row containing all of its panes in session > window > pane order.
    expect(rows[0]!.sessions[0]!.windows).toEqual([
        {
            id: "window:1",
            label: "Here",
            block: "block:1",
            panes: [
                { block: "block:1", label: "Here" },
                { block: "block:2", label: "Here 2" },
            ],
        },
    ]);
});

test("lists each pane of a window that this module did not make, by what runs in each", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:2",
                    label: "Their own",
                    blocks: [
                        { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Their own" },
                        { block_id: "block:3", creator_name: "com.superlogical.terminal", label: "Their own 2" },
                    ],
                },
            ],
        },
        title: "vim README.md",
    });
    const fake = module({ local: local.url });

    const rows = await hosts(fake);

    expect(rows[0]!.sessions[0]!.windows).toEqual([
        {
            id: "window:2",
            label: "Their own",
            block: "block:2",
            panes: [
                { block: "block:2", label: "vim README.md" },
                { block: "block:3", label: "vim README.md" },
            ],
        },
    ]);
});

test("adds the hosts that this machine's server knows, with their own labels and icons", async () => {
    const work = serve({ sessions: [{ session_id: "session:2", label: "calm-pine" }] });
    const local = serve({
        sessions: [{ session_id: "session:1", label: "cosmic-brook" }],
        hosts: [{ id: "host:1", label: "work", icon: "macbook", endpoints: [work.url] }],
    });
    const fake = module({ local: local.url });

    const rows = await hosts(fake);

    expect(rows.map((row) => row.label)).toEqual([expect.any(String), "work"]);
    expect(rows[1]).toMatchObject({ icon: "macbook", online: true });
    expect(rows[1]!.sessions).toEqual([{ id: "session:2", label: "calm-pine", windows: [] }]);
});

test("creates a brand-new Rex session when newSession is true", async () => {
    const local = serve({ sessions: [{ session_id: "session:1", label: "Pi Pocket" }] });
    const fake = module({ local: local.url });

    const created = await fake.call<{ host: string; session: string; window: string; block: string }>({
        method: "POST",
        path: "sessions",
        body: { newSession: true, label: "my-new-session" },
    });

    expect(created.session).not.toBe("session:1");
    expect(created.block).not.toBe("");
    expect(local.requests.some((r) => r.method === "session.create")).toBe(true);
});

test("renames a session, window, or pane via POST /rename", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:1",
                    label: "Here",
                    blocks: [{ block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" }],
                },
            ],
        },
        title: "vim README.md",
    });
    const fake = module({ local: local.url });

    await fake.call({
        method: "POST",
        path: "rename",
        body: { host: local.url, kind: "session", session: "session:1", label: "work" },
    });
    await fake.call({
        method: "POST",
        path: "rename",
        body: { host: local.url, kind: "window", session: "session:1", window: "window:1", label: "editor" },
    });
    await fake.call({
        method: "POST",
        path: "rename",
        body: { host: local.url, kind: "pane", session: "session:1", block: "block:1", label: "logs" },
    });

    expect(local.requests.find((r) => r.method === "session.set_label")?.payload).toEqual({
        session_id: "session:1",
        label: "work",
    });
    expect(local.requests.find((r) => r.method === "session.set_window_label")?.payload).toEqual({
        session_id: "session:1",
        window_id: "window:1",
        label: "editor",
    });
    expect(local.requests.find((r) => r.method === "session.set_block_label")?.payload).toEqual({
        session_id: "session:1",
        block_id: "block:1",
        label: "logs",
    });

    // Subsequent GET /hosts must return the renamed session, window, and pane labels (not the old shell title).
    const after = await hosts(fake);
    expect(after[0]!.sessions[0]).toEqual({
        id: "session:1",
        label: "work",
        windows: [
            {
                id: "window:1",
                label: "editor",
                block: "block:1",
                panes: [{ block: "block:1", label: "logs" }],
            },
        ],
    });
});

test("preserves custom Rex block labels across reloads", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: {
            "session:1": [
                {
                    window_id: "window:1",
                    label: "Pi Pocket",
                    blocks: [
                        { block_id: "block:1", creator_name: "com.superlogical.terminal", label: "foo" },
                        { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "shell" },
                    ],
                },
            ],
        },
        title: "vim README.md",
    });
    const fake = module({ local: local.url });

    const rows = await hosts(fake);
    expect(rows[0]!.sessions[0]!.windows[0]!.panes).toEqual([
        { block: "block:1", label: "foo" },
        { block: "block:2", label: "vim README.md" },
    ]);
});

test("adds the hosts that the settings name, with the label before the equals sign", async () => {
    const work = serve({ sessions: [{ session_id: "session:2", label: "calm-pine" }] });
    const local = serve();
    const fake = module({ local: local.url, hosts: "build = " + work.url + "\n# a comment\n \n" + local.url });

    const rows = await hosts(fake);

    expect(rows.map((row) => [row.label, row.endpoint])).toEqual([
        [expect.any(String), local.url],
        ["build", work.url],
    ]);
    expect(rows[1]!.sessions).toEqual([{ id: "session:2", label: "calm-pine", windows: [] }]);
});

test("says which host will not answer, and still lists the others", async () => {
    const work = serve({ sessions: [{ session_id: "session:2", label: "calm-pine" }] });
    const fake = module({ hosts: "gone = " + work.url + "\nbuild = ws://127.0.0.1:1" });

    const rows = await hosts(fake);
    const gone = rows.find((row) => row.label === "gone");
    const build = rows.find((row) => row.label === "build");

    expect(gone).toMatchObject({ online: true });
    expect(build).toMatchObject({ online: false, sessions: [] });
    expect(build!.error).toContain("127.0.0.1:1");
});

test("lists one row for an endpoint that both this machine's server and the settings name", async () => {
    const local = serve();
    const fake = module({ local: local.url, hosts: local.url });

    expect(await hosts(fake)).toHaveLength(1);
});

test("lists no host at all when this machine has no server and the settings name none", async () => {
    const fake = module({ local: join("/nonexistent", "rex", "server.sock") });

    expect(await hosts(fake)).toEqual([]);
});

/** One window of a session, with a shell in each of the blocks that it is given. */
function windowOf(windowId: string, label: string, blocks: string[]) {
    return {
        window_id: windowId,
        label,
        blocks: blocks.map((block) => ({ block_id: block, creator_name: "com.superlogical.terminal", label })),
    };
}

/**
 * The window and shell that a restart left the conversation of these tests, in the session that Pi Pocket keeps on
 * this machine. Its panes are the blocks that this module made in the window.
 */
function ownedWindow(server: FakeRex, panes: string[] = ["block:1"]): Record<string, unknown> {
    return {
        [server.url]: {
            blocks: { "session:1": [...panes] },
            conversations: {
                "7": {
                    session: "session:1",
                    window: "window:1",
                    block: panes[0]!,
                    title: "Here",
                    folder: homedir(),
                    panes,
                },
            },
        },
    };
}

/** The terminal that a conversation opens, in the session that Pi Pocket keeps. */
async function shell(fake: FakeWeb, host: string): Promise<{ id: string; block: string }> {
    const answer = await fake.call<{ terminal: { id: string; block: string } }>({
        method: "POST",
        path: "terminals",
        body: { host, conversation: 7, cols: 40, rows: 6 },
    });

    return answer.terminal;
}

/** The terminals that the module holds now. */
async function terminals(fake: FakeWeb): Promise<unknown[]> {
    return (await fake.call<{ terminals: unknown[] }>({ method: "GET", path: "terminals" })).terminals;
}

/** A close, as the picker sends it: the machine, what to close, and the row's own ids. */
async function close(fake: FakeWeb, host: string, what: Record<string, unknown>): Promise<void> {
    await fake.call({ method: "POST", path: "close", body: { host, ...what } });
}

test("closes a pane, a window, or a session with Rex's own method for each", async () => {
    const local = serve({
        sessions: [
            { session_id: "session:1", label: "one" },
            { session_id: "session:2", label: "two" },
            { session_id: "session:3", label: "three" },
        ],
        windows: {
            "session:1": [windowOf("window:1", "one", ["block:1"])],
            "session:2": [windowOf("window:2", "two", ["block:2"])],
            "session:3": [windowOf("window:3", "three", ["block:3"])],
        },
    });
    const fake = module({ local: local.url });

    await close(fake, local.url, { kind: "pane", session: "session:1", block: "block:1" });
    await close(fake, local.url, { kind: "window", session: "session:2", window: "window:2" });
    await close(fake, local.url, { kind: "session", session: "session:3" });

    expect(local.requests.find((each) => each.method === "block.close")?.payload).toEqual({
        session_id: "session:1",
        block_id: "block:1",
    });
    expect(local.requests.find((each) => each.method === "session.close_window")?.payload).toEqual({
        session_id: "session:2",
        window_id: "window:2",
    });
    expect(local.requests.find((each) => each.method === "session.destroy")?.payload).toEqual({
        session_id: "session:3",
    });

    // A window that is gone leaves its session, which Rex keeps; a session that is gone leaves nothing.
    const after = await hosts(fake);

    expect(after[0]!.sessions.map((session) => session.id)).toEqual(["session:1", "session:2"]);
    expect(after[0]!.sessions.every((session) => session.windows.length === 0)).toBe(true);
});

test("ends the terminal that a person closed, and forgets the window that it held", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: { "session:1": [windowOf("window:1", "Here", ["block:1"])] },
        screen: "seeded\r\n",
    });
    const fake = module({ local: local.url }, ownedWindow(local), [{ id: 7, cwd: homedir() }]);
    const opened = await shell(fake, local.url);

    expect(opened.block).toBe("block:1");

    local.requests.length = 0;

    await close(fake, local.url, { kind: "pane", session: "session:1", block: "block:1" });

    // The terminal goes, so that the page says that the shell ended and opens another one.
    expect(await terminals(fake)).toEqual([]);
    expect(ledgerOf(fake.state, local.url).blocks["session:1"]).not.toContain("block:1");
    expect(ledgerOf(fake.state, local.url).conversations["7"]).toBeUndefined();

    // No terminal is in the session any more, so the connection steps out of it.
    expect(local.requests.some((each) => each.method === "session.detach")).toBe(true);
});

test("ends every terminal in a window that a person closed, and the conversation's window with it", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: { "session:1": [windowOf("window:1", "Here", ["block:1", "block:2"])] },
        screen: "seeded\r\n",
    });
    const fake = module({ local: local.url }, ownedWindow(local, ["block:1", "block:2"]), [{ id: 7, cwd: homedir() }]);
    const opened = await shell(fake, local.url);

    expect(opened.block).toBe("block:1");

    await close(fake, local.url, { kind: "window", session: "session:1", window: "window:1" });

    // The shell of the pane and the other pane of the window both end, and the conversation gets a new window.
    expect(await terminals(fake)).toEqual([]);
    expect(ledgerOf(fake.state, local.url).blocks["session:1"]).toEqual([]);
    expect(ledgerOf(fake.state, local.url).conversations["7"]).toBeUndefined();
});

test("ends the terminals of a session that a person closed, and the session with them", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: { "session:1": [windowOf("window:1", "Here", ["block:1"])] },
        screen: "seeded\r\n",
    });
    const fake = module({ local: local.url }, ownedWindow(local), [{ id: 7, cwd: homedir() }]);

    await shell(fake, local.url);
    await close(fake, local.url, { kind: "session", session: "session:1" });

    expect(await terminals(fake)).toEqual([]);
    expect(await hosts(fake)).toMatchObject([{ sessions: [] }]);

    // The session and every window of it go from the ledger, so that the next terminal makes a new session.
    expect(ledgerOf(fake.state, local.url).blocks["session:1"]).toBeUndefined();
    expect(ledgerOf(fake.state, local.url).conversations).toEqual({});
});

test("refuses a close that names no row to close", async () => {
    const local = serve({
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: { "session:1": [windowOf("window:1", "Here", ["block:1"])] },
    });
    const fake = module({ local: local.url });

    await expect(close(fake, local.url, { kind: "window", session: "session:1" })).rejects.toThrow("window id");
    await expect(close(fake, local.url, { kind: "pane", session: "session:1" })).rejects.toThrow("pane block id");
    await expect(close(fake, local.url, { kind: "everything", session: "session:1" })).rejects.toThrow("Unknown close kind");
});
