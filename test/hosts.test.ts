/**
 * The host list that the picker draws: this machine's server, the hosts that it knows, and the ones that the settings
 * name, each with the sessions under it, and a word for the one that will not answer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

function module(settings: Record<string, string> = {}, ledger?: Record<string, unknown>): FakeWeb {
    // A module remembers what it made in Pi Pocket's data folder, so a test gets a folder of its own: the tests of
    // this repository never write into the folder of the person who runs them.
    const state = mkdtempSync(join(tmpdir(), "rex-state-"));

    process.env.PI_POCKET_DIR = state;
    states.push(state);

    if (ledger !== undefined) {
        mkdirSync(join(state, "rex"), { recursive: true });
        writeFileSync(join(state, "rex", "made.json"), JSON.stringify(ledger));
    }

    const fake = fakeWeb({ settings });

    made.push(fake);
    createRex(fake.host as never, fake.web);

    return fake;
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
