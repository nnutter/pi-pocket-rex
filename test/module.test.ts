/**
 * The module against a Rex server that this test writes: the block it takes, the ownership and the size that it sets,
 * the raw VT stream that it relays over SSE, and the calls that a key, a paste, and a resize make on the control
 * connection.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import createRex, { layoutOfWindow, normalizeVtSnapshot, parseOsc7501, rexKeyName, rexKeyOf } from "../extensions/rex.ts";
import { fakeRex, type FakeRex, type FakeWindow } from "./fake-rex.ts";
import { RexCallError } from "../extensions/_rex-client.ts";
import { decodeBase64, fakeWeb, type DataEvent, type FakeWeb, type SnapshotData } from "./fake-web.ts";

const root = join(import.meta.dir, "..");

/** The window that the conversation in these tests has in Pi Pocket's session: what a restart leaves in Rex. */
function here(): FakeWindow {
    return {
        window_id: "window:1",
        label: "Here",
        blocks: [{ block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" }],
    };
}

/** A shell that a person started in Rex, in a window of a session of their own: one that this module only watches. */
function theirs(): FakeWindow {
    return {
        window_id: "window:2",
        label: "Their own",
        blocks: [{ block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Their own" }],
    };
}

/** A window that a person opened in Pi Pocket's session, with a block that this module did not make. */
const editor: FakeWindow = {
    window_id: "window:9",
    label: "editor",
    blocks: [{ block_id: "block:9", creator_name: "com.superlogical.editor", label: "editor" }],
};

const made: Array<FakeWeb | FakeRex> = [];
/** The data folders that the modules in this test wrote to, each thrown away with the test that made it. */
const states: string[] = [];

afterEach(async () => {
    const all = made.splice(0);

    // The module goes first: a server that stops under a connection leaves one in a state that only it knows about.
    for (const each of all) if ("dispose" in each) await each.dispose();
    for (const each of all) if (!("dispose" in each)) each.stop();
    for (const folder of states.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function serve(options: Parameters<typeof fakeRex>[0] = {}): FakeRex {
    const server = fakeRex({
        // The session that Pi Pocket keeps on the machine, with the window of the conversation in these tests: the
        // conversation is number 7, and its title is what the window is called.
        sessions: [{ session_id: "session:1", label: "Pi Pocket" }],
        windows: { "session:1": [here()] },
        screen: "seeded\r\n",
        ...options,
    });

    made.push(server);

    return server;
}

function module(
    server: FakeRex,
    options: {
        sessions?: Array<{ id: number; cwd: string; title?: string; archived?: boolean }>;
        /**
         * What the module made before this run, as a data folder that a restart left it would hold it: the machine, and
         * then the sessions with the blocks in each, or the sessions alone that the first version of the ledger kept.
         */
        ledger?: Record<string, unknown>;
    } = {},
): FakeWeb & { state: string } {
    // A module remembers what it made in Pi Pocket's data folder, so each one here gets its own: no test reads
    // another's ledger, and none of them writes into the person's own folder.
    const state = mkdtempSync(join(tmpdir(), "rex-state-"));

    process.env.PI_POCKET_DIR = state;
    states.push(state);

    const ledger = options.ledger ?? ledgerFor(server);

    mkdirSync(join(state, "rex"), { recursive: true });
    writeFileSync(join(state, "rex", "made.json"), JSON.stringify(ledger));

    const fake = fakeWeb({
        settings: { local: server.url },
        sessions: (options.sessions ?? [{ id: 7, cwd: root }]).map((each) => ({
            ...each,
            title: each.title ?? "Here",
            archived: each.archived ?? false,
            updatedAt: 0,
        })),
    });

    createRex(fake.host as never, fake.web);
    made.push(fake);

    return Object.assign(fake, { state });
}

/**
 * The ledger that a restart left the module: the machine, the session that Pi Pocket keeps on it, the shell that the
 * conversation of these tests opened in it, and the window that holds that shell.
 */
function ledgerFor(server: FakeRex, conversation = "7"): Record<string, unknown> {
    return {
        [server.url]: {
            blocks: { "session:1": ["block:1"] },
            conversations: {
                [conversation]: {
                    session: "session:1",
                    window: "window:1",
                    block: "block:1",
                    title: "Here",
                    folder: root,
                },
            },
        },
    };
}

/**
 * The ledger that a restart left the module, with the session that Pi Pocket keeps on the machine and nothing else in
 * it: the session is the module's, and no shell of it is.
 */
function sessionLedger(server: FakeRex, sessionId = "session:1"): Record<string, unknown> {
    return { [server.url]: { blocks: { [sessionId]: [] }, conversations: {} } };
}

/**
 * The ledger that a module in this test wrote: the blocks that it opened, by the machine that holds them and the session
 * that they are in. A ledger from the version that kept sessions alone reads as sessions with no blocks, and a ledger
 * from the version that kept the blocks of each session reads as the same.
 */
function ledgerOf(state: string): Record<string, Record<string, string[]>> {
    const held = JSON.parse(readFileSync(join(state, "rex", "made.json"), "utf8")) as Record<string, unknown>;
    const kept: Record<string, Record<string, string[]>> = {};

    for (const [host, made] of Object.entries(held)) {
        const sessions: Record<string, string[]> = {};

        if (Array.isArray(made)) {
            for (const each of made) sessions[String(each)] = [];
        } else if (made !== null && typeof made === "object") {
            const told = made as Record<string, unknown>;

            if (told.blocks !== undefined && told.blocks !== null && typeof told.blocks === "object") {
                for (const [sessionId, blocks] of Object.entries(told.blocks as Record<string, unknown>)) {
                    sessions[sessionId] = Array.isArray(blocks) ? blocks.map(String) : [];
                }
            } else {
                for (const [sessionId, blocks] of Object.entries(told)) {
                    sessions[sessionId] = Array.isArray(blocks) ? blocks.map(String) : [];
                }
            }
        }

        kept[host] = sessions;
    }

    return kept;
}

/** The windows that the ledger holds for the conversations, by the machine that holds them. */
function conversationsOf(state: string): Record<
    string,
    Record<string, { session: string; window: string; block: string; title: string; folder: string; panes: string[] }>
> {
    const held = JSON.parse(readFileSync(join(state, "rex", "made.json"), "utf8")) as Record<string, unknown>;
    const kept: Record<
        string,
        Record<string, { session: string; window: string; block: string; title: string; folder: string; panes: string[] }>
    > = {};

    for (const [host, made] of Object.entries(held)) {
        if (made === null || typeof made !== "object" || Array.isArray(made)) continue;

        const told = (made as { conversations?: Record<string, unknown> }).conversations;

        if (told === undefined || told === null || typeof told !== "object") continue;

        const conversations: Record<
            string,
            { session: string; window: string; block: string; title: string; folder: string; panes: string[] }
        > = {};

        for (const [conversation, found] of Object.entries(told)) {
            if (found === null || typeof found !== "object") continue;

            const said = found as {
                session?: string;
                window?: string;
                block?: string;
                title?: string;
                folder?: string;
                panes?: unknown;
            };

            if (typeof said.session !== "string" || typeof said.window !== "string") continue;
            if (typeof said.block !== "string" || typeof said.title !== "string") continue;
            if (typeof said.folder !== "string") continue;

            conversations[conversation] = {
                session: said.session,
                window: said.window,
                block: said.block,
                title: said.title,
                folder: said.folder,
                panes: Array.isArray(said.panes) ? said.panes.map(String) : [said.block],
            };
        }

        kept[host] = conversations;
    }

    return kept;
}

interface Summary {
    id: string;
    host: string;
    session: string;
    block: string;
    cols: number;
    rows: number;
    alive: boolean;
}

async function open(fake: FakeWeb, server: FakeRex, body: Record<string, unknown> = {}) {
    return fake.call<{ terminal: Summary; snapshot: SnapshotData }>({
        method: "POST",
        path: "terminals",
        body: { host: server.url, conversation: 7, cols: 40, rows: 6, ...body },
    });
}

/** The methods that the module called, in order. */
function methods(server: FakeRex): string[] {
    return server.requests.map((each) => each.method);
}

/** Waits for a call that the module makes on its own, after the grace that it keeps. */
async function until(server: FakeRex, method: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;

    while (!methods(server).includes(method)) {
        if (Date.now() > deadline) throw new Error(`The module never called ${method}`);

        await Bun.sleep(50);
    }
}

test("takes the session's terminal block, and seeds its initial snapshot", async () => {
    const server = serve();
    const fake = module(server);

    const answer = await open(fake, server);

    expect(answer.terminal).toMatchObject({ host: server.url, session: "session:1", block: "block:1", cols: 40, rows: 6 });
    expect(methods(server)).toContain("session.attach");
    expect(methods(server)).toContain("session.own_block");
    expect(methods(server)).toContain("com.superlogical.terminal.resize");
    expect(methods(server)).toContain("com.superlogical.terminal.format");

    // The initial snapshot holds the formatted VT bytes from Rex.
    expect(decodeBase64(answer.snapshot.data)).toContain("seeded");
});

test("streams filtered VT bytes over SSE after dropping Rex's snapshot and APC framing", async () => {
    const server = serve({ screen: "" });
    const fake = module(server);

    await open(fake, server);

    // A fresh stream: the whole screen in Ghostty's format, then Rex's own message, then the program's bytes.
    server.push(new TextEncoder().encode('GHOSTSNP\u0001\u0000binary junk\u001b_rex1;7;{"type":"resize"}\u001b\\'));
    server.push(new TextEncoder().encode("from the stream\r\n"));

    const event = await fake.waitFor<DataEvent>("data", (each) => decodeBase64(each.data).includes("from the stream"));

    expect(decodeBase64(event.data)).not.toContain("GHOSTSNP");
});

test("types text, and sends keys and pastes as the events that a block takes", async () => {
    const server = serve();
    const fake = module(server);

    const { terminal } = await open(fake, server);

    server.requests.length = 0;

    await fake.call({
        method: "POST",
        path: "terminals/:id/input",
        params: { id: terminal.id },
        body: { text: "ls -la\r", keys: [{ key: "KeyC", mods: { ctrl: true }, utf8: "" }] },
    });

    expect(server.requests[0]).toMatchObject({
        method: "com.superlogical.terminal.write",
        payload: { session_id: "session:1", block_id: "block:1", args: { data: "ls -la\r" } },
    });
    expect(server.requests[1]).toMatchObject({
        method: "block.event",
        payload: {
            session_id: "session:1",
            block_id: "block:1",
            event: { type: "key", payload: { key: "key_c", mods: "ctrl", action: "press", text: "", unshifted_codepoint: 99 } },
        },
    });

    await fake.call({
        method: "POST",
        path: "terminals/:id/paste",
        params: { id: terminal.id },
        body: { text: "echo pasted\r" },
    });

    expect(server.requests.at(-1)).toMatchObject({
        method: "block.event",
        payload: { event: { type: "paste", payload: { text: "echo pasted\r" } } },
    });
});

test("retains recent VT output in the replay buffer for reloads", async () => {
    const server = serve({ screen: "" });
    const fake = module(server);

    const { terminal } = await open(fake, server);

    server.push(new TextEncoder().encode('\u001b_rex1;7;{"type":"resize"}\u001b\\'));
    server.push(new TextEncoder().encode("replay-check-line\r\n"));

    await fake.waitFor<DataEvent>("data", (each) => decodeBase64(each.data).includes("replay-check-line"));

    const current = await fake.call<{ terminal: Summary; snapshot: SnapshotData }>({
        method: "GET",
        path: "terminals/:id",
        params: { id: terminal.id },
    });

    expect(decodeBase64(current.snapshot.data)).toContain("replay-check-line");
});

test("resizes the terminal in Rex and updates the snapshot dimensions", async () => {
    const server = serve();
    const fake = module(server);

    const { terminal } = await open(fake, server);

    server.requests.length = 0;

    const answer = await fake.call<{ ok: boolean; cols: number; rows: number }>({
        method: "POST",
        path: "terminals/:id/resize",
        params: { id: terminal.id },
        body: { cols: 100, rows: 30 },
    });

    expect(answer).toEqual({ ok: true, cols: 100, rows: 30 });
    expect(server.requests.at(-1)).toMatchObject({
        method: "com.superlogical.terminal.resize",
        payload: { args: { columns: 100, rows: 30 } },
    });

    const current = await fake.call<{ terminal: Summary; snapshot: SnapshotData }>({
        method: "GET",
        path: "terminals/:id",
        params: { id: terminal.id },
    });

    expect(current.snapshot.cols).toBe(100);
    expect(current.snapshot.rows).toBe(30);
});

test("lists the terminals that it holds, with the machine that each is on", async () => {
    const server = serve();
    const fake = module(server);

    const { terminal } = await open(fake, server);

    const listing = await fake.call<{ terminals: Array<Summary & { hostLabel: string }>; max: number }>({
        method: "GET",
        path: "terminals",
    });

    expect(listing.max).toBe(8);
    expect(listing.terminals).toHaveLength(1);
    expect(listing.terminals[0]).toMatchObject({ id: terminal.id, host: server.url, alive: true });
});

test("lets a terminal that ended long ago leave the list", async () => {
    const server = serve();
    const fake = module(server);

    const { terminal } = await open(fake, server);

    // The program in the shell exits, which is what Rex says when a shell ends.
    server.pushEvent({
        type: "session_event",
        payload: {
            session_id: "session:1",
            event: {
                type: "block_event",
                payload: { block_id: terminal.block, name: "child_exited", payload: { exit_code: 0 } },
            },
        },
    });

    await Bun.sleep(100);

    const now = Date.now();

    try {
        setSystemTime(new Date(now + 60_000));

        const soon = await fake.call<{ terminals: Array<Summary> }>({ method: "GET", path: "terminals" });

        // A terminal that just ended stays in the list, so that its page can say what happened.
        expect(soon.terminals).toHaveLength(1);
        expect(soon.terminals[0]).toMatchObject({ id: terminal.id, alive: false });

        setSystemTime(new Date(now + 16 * 60_000));

        const later = await fake.call<{ terminals: Array<Summary> }>({ method: "GET", path: "terminals" });

        // And it leaves the list after a while, which the wait counts from the moment that it ended.
        expect(later.terminals).toHaveLength(0);
    } finally {
        setSystemTime(new Date(now));
    }
});

test("gives the block back when a person ends the terminal, and leaves the Rex session running", async () => {
    const server = serve();
    const fake = module(server);

    const { terminal } = await open(fake, server);

    server.requests.length = 0;

    await fake.call({ method: "DELETE", path: "terminals/:id", params: { id: terminal.id } });

    // The block is given back without waiting for it, so that a person's tap is not held by a round trip.
    await Bun.sleep(50);

    expect(server.requests.map((each) => each.method)).toContain("session.disown_block");
    expect(server.requests.map((each) => each.method)).not.toContain("session.destroy");

    await expect(fake.call({ method: "GET", path: "terminals/:id", params: { id: terminal.id } })).rejects.toMatchObject({
        status: 404,
    });
});

test("ends the terminal of a conversation that is archived, and only that conversation's", async () => {
    const server = serve();
    const fake = module(server, {
        sessions: [
            { id: 7, cwd: root },
            { id: 8, cwd: root, title: "Elsewhere" },
        ],
    });

    const first = await open(fake, server, { conversation: 7 });
    const second = await open(fake, server, { conversation: 8 });

    expect(first.terminal.id).not.toBe(second.terminal.id);
    // One session, and a window in it for each conversation.
    expect(second.terminal.session).toBe(first.terminal.session);

    fake.sessions[0]!.archived = true;
    fake.emit("session.archived", { conversationId: 7, archived: true });

    const listing = await fake.call<{ terminals: Summary[] }>({ method: "GET", path: "terminals" });

    // The archived one is gone, and the one on the conversation that is still open is there.
    expect(listing.terminals.map((each) => each.id)).toEqual([second.terminal.id]);
});

test("opens the shell of the conversation, when the shell that a person picked is gone", async () => {
    // A person picked a window on the rail, and it closed while the page was away: the window, or the session that
    // held it. The terminal then opens the shell of the conversation, and says nothing about the window that is gone.
    const server = serve({ windows: { "session:1": [here()] } });
    const fake = module(server);

    const answer = await open(fake, server, { session: "session:1", block: "block:gone" });

    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1" });

    // And no window is made for the shell that is gone: the conversation's own window is the one that answers.
    expect(methods(server)).not.toContain("session.new_window");
});

test("opens the shell of the conversation, when the session that a person picked is gone", async () => {
    // The session that held the window that the person picked went with it.
    const server = serve({ windows: { "session:1": [here()] } });
    const fake = module(server);

    const answer = await open(fake, server, { session: "session:gone", block: "block:2" });

    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1" });
});

test("names a shell that this module did not make, by the name that the program gives itself", async () => {
    // A shell that a person started in Rex: the window is the person's own, and the name that the program gives itself
    // says what runs in it.
    const server = serve({ windows: { "session:1": [here(), theirs()] }, title: "vim README.md" });
    const fake = module(server);

    const { terminal } = await open(fake, server, { session: "session:1", block: "block:2" });

    expect(terminal).toMatchObject({ shellTitle: "vim README.md", owned: false });
});

test("names a shell that this module did not make, by the folder that it runs in, when it gives no name", async () => {
    // A shell with no name of its own: the folder that it runs in says what it is for.
    const server = serve({ windows: { "session:1": [here(), theirs()] }, cwd: "/home/nnutter/worktrees/nnutter/ni/ni/ni" });
    const fake = module(server);

    const { terminal } = await open(fake, server, { session: "session:1", block: "block:2" });

    // The folder is short enough to read: the last three of its parts.
    expect(terminal).toMatchObject({ shellTitle: "…/ni/ni/ni" });
});

test("keeps the name of the conversation, for a shell that this module made", async () => {
    const server = serve({ title: "vim README.md" });
    const fake = module(server);

    const { terminal } = await open(fake, server);

    expect(terminal).toMatchObject({ shellTitle: "Here", owned: true });
});

test("shows the shell of a window that Rex already holds, without taking it from Rex", async () => {
    const server = serve({ windows: { "session:1": [here(), theirs()] } });
    const fake = module(server);

    const { terminal } = await open(fake, server, { session: "session:1", block: "block:2" });

    expect(terminal).toMatchObject({ session: "session:1", block: "block:2" });
    expect(terminal).toMatchObject({ windowLabel: "Their own" });

    // The shell is the one that was there: no second one, and no owner taken from the app that shows it.
    expect(methods(server)).not.toContain("session.new_window");
    expect(methods(server)).not.toContain("session.own_block");

    // A terminal watches it: a key reaches the block that it was already writing to, and it is the same one after.
    server.requests.length = 0;

    await fake.call({
        method: "POST",
        path: "terminals/:id/input",
        params: { id: terminal.id },
        body: { text: "echo\r" },
    });

    // Typing into a watched block claims size ownership (`mode: "take"`) and resizes it to the browser viewport
    // so full-screen TUIs stay aligned, then sends the input.
    expect(server.requests[0]).toMatchObject({
        method: "session.own_block",
        payload: { session_id: "session:1", block_ids: ["block:2"], mode: "take" },
    });
    expect(server.requests[1]).toMatchObject({
        method: "com.superlogical.terminal.resize",
        payload: { session_id: "session:1", block_id: "block:2" },
    });
    expect(server.requests[2]).toMatchObject({
        method: "com.superlogical.terminal.write",
        payload: { session_id: "session:1", block_id: "block:2" },
    });
});

test("does not take back a window that Rex held, when a person ends its terminal", async () => {
    const server = serve({ windows: { "session:1": [here(), theirs()] } });
    const fake = module(server);

    const { terminal } = await open(fake, server, { session: "session:1", block: "block:2" });

    server.requests.length = 0;

    await fake.call({ method: "DELETE", path: "terminals/:id", params: { id: terminal.id } });

    // The block was never this module's, so there is nothing to give back, and nothing to remember either.
    expect(methods(server)).not.toContain("session.disown_block");

    const remembered = existsSync(join(fake.state, "rex", "made.json")) ? ledgerOf(fake.state)[server.url] ?? {} : {};

    expect(JSON.stringify(remembered)).not.toContain("block:2");
});

test("leaves the shell of a window that Rex holds running when the conversation is archived", async () => {
    const server = serve({ windows: { "session:1": [here(), theirs()] } });
    const fake = module(server);

    await open(fake, server, { session: "session:1", block: "block:2" });

    server.requests.length = 0;

    fake.emit("session.archived", { conversationId: 7, archived: true });

    await Bun.sleep(300);

    // The window is another program's: an archived conversation stops watching it, and closes nothing in it. The
    // shell of the conversation's own window still closes, since archiving closes what this module made for it.
    expect(server.requests.find((each) => each.method === "block.close")?.payload).toMatchObject({
        session_id: "session:1",
        block_id: "block:1",
    });
    expect(server.requests.filter((each) => each.method === "block.close")).toHaveLength(1);
    expect(methods(server)).not.toContain("session.close_window");
});

test("keeps the connection in the session that a terminal of another conversation still uses", async () => {
    const server = serve();
    const fake = module(server, {
        sessions: [
            { id: 7, cwd: root },
            { id: 8, cwd: root, title: "Elsewhere" },
        ],
    });

    await open(fake, server, { conversation: 7 });
    const other = await open(fake, server, { conversation: 8 });

    server.requests.length = 0;

    fake.emit("session.archived", { conversationId: 7, archived: true });

    await until(server, "block.close");
    await Bun.sleep(300);

    // The session stays, because the other conversation's shell is in it, and so does the connection that every call
    // for that shell goes over.
    expect(methods(server)).not.toContain("session.destroy");
    expect(methods(server)).not.toContain("session.detach");

    server.requests.length = 0;

    await fake.call({
        method: "POST",
        path: "terminals/:id/input",
        params: { id: other.terminal.id },
        body: { text: "echo\r" },
    });

    expect(server.requests[0]).toMatchObject({ method: "com.superlogical.terminal.write" });
});

test("closes the shell of a session that is archived, and the session that it leaves empty", async () => {
    const server = serve();
    // The session is one that this module made, as a run that a crash ended would have written it down.
    const fake = module(server, { ledger: ledgerFor(server) });

    await open(fake, server);

    server.requests.length = 0;

    fake.emit("session.archived", { conversationId: 7, archived: true });

    await until(server, "session.destroy");

    // The block closes first: a session is empty only after the block that was in it has gone.
    expect(server.requests.find((each) => each.method === "block.close")).toMatchObject({
        payload: { session_id: "session:1", block_id: "block:1" },
    });
    expect(methods(server).indexOf("block.close")).toBeLessThan(methods(server).indexOf("session.destroy"));

    // An archived conversation leaves no session behind, and nothing for a later look to ask about.
    expect(server.requests.find((each) => each.method === "session.destroy")).toMatchObject({
        payload: { session_id: "session:1" },
    });
    expect(ledgerOf(fake.state)).toEqual({});
});

test("keeps the session that another program is still in, when the conversation is archived", async () => {
    // A person put a window of their own in Pi Pocket's session, with a program that is not this module's.
    const server = serve({ windows: { "session:1": [here(), editor] } });
    const fake = module(server, { ledger: ledgerFor(server) });

    await open(fake, server);

    server.requests.length = 0;

    fake.emit("session.archived", { conversationId: 7, archived: true });

    await until(server, "session.detach");

    // The shell that the conversation showed closes, and the program that a person started in Rex stays.
    expect(methods(server)).toContain("block.close");
    expect(methods(server)).not.toContain("session.destroy");
    expect(ledgerOf(fake.state)).toEqual({ [server.url]: { "session:1": [] } });
});

test("makes a window in the conversation's folder when the session has none for it", async () => {
    const server = serve({ windows: {} });
    const fake = module(server);

    server.requests.length = 0;

    const answer = await open(fake, server);

    const made = server.requests.find((each) => each.method === "session.new_window");

    expect(made).toBeDefined();
    // The window is named after the conversation, and its shell starts in the conversation's folder.
    expect(made!.payload).toMatchObject({
        session_id: "session:1",
        window_label: "Here",
        layout: { block: { flavor: "com.superlogical.terminal.shell", label: "Here", options: { cwd: root } } },
    });
    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:made-1", windowLabel: "Here" });
});

test("names a key the way that a Rex terminal does", () => {
    expect(rexKeyName("KeyA")).toBe("key_a");
    expect(rexKeyName("Digit0")).toBe("digit_0");
    expect(rexKeyName("ArrowUp")).toBe("arrow_up");
    expect(rexKeyName("PageDown")).toBe("page_down");
    expect(rexKeyName("F5")).toBe("f5");
    expect(rexKeyName("Escape")).toBe("escape");
    expect(rexKeyName("NumpadAdd")).toBe("numpad_add");
    expect(rexKeyName("LaunchApp1")).toBe("launch_app_1");
    expect(rexKeyName("SomethingNew")).toBe("unidentified");
});

test("sends a key with the modifiers in the order that Rex reads them", () => {
    expect(rexKeyOf({ key: "KeyN", mods: { ctrl: true, shift: true, alt: true, super: true }, utf8: "" })).toEqual({
        action: "press",
        key: "key_n",
        mods: "shift+ctrl+alt+super",
        consumed_mods: "",
        text: "",
        unshifted_codepoint: 110,
        composing: false,
    });

    expect(rexKeyOf({ key: "Enter" })).toMatchObject({ key: "enter", mods: "", unshifted_codepoint: 0 });
    expect(rexKeyOf({ key: "KeyA", utf8: "a" })).toMatchObject({ text: "a" });
});

test("makes the Pi Pocket session when the machine has none", async () => {
    const server = serve({ sessions: [], windows: {} });
    const fake = module(server, { ledger: {} });

    server.requests.length = 0;

    const answer = await fake.call<{ terminal: Summary }>({
        method: "POST",
        path: "terminals",
        body: { conversation: 7, cols: 40, rows: 6 },
    });

    const created = server.requests.find((each) => each.method === "session.create");

    expect(created).toBeDefined();
    // The session is the one that a person sees as Pi Pocket, and the conversation gets a window in it.
    expect(created!.payload).toMatchObject({ label: "Pi Pocket" });
    expect(answer.terminal).toMatchObject({ host: server.url, session: "session:made-1", block: "block:made-1" });
});

test("comes back to the window that already carries the conversation's name", async () => {
    const server = serve();
    const fake = module(server);

    server.requests.length = 0;

    const answer = await open(fake, server);

    // The session keeps the shell that it already has, so the page comes back to the one it left.
    expect(methods(server)).not.toContain("session.create");
    expect(methods(server)).not.toContain("session.new_window");
    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1", windowLabel: "Here" });
});

test("comes back to the window that the ledger holds for the conversation", async () => {
    const server = serve();
    const fake = module(server);

    server.requests.length = 0;

    const answer = await open(fake, server);

    // The ledger says which window is the conversation's, so the page comes back to that one.
    expect(methods(server)).not.toContain("session.new_window");
    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1" });
    expect(conversationsOf(fake.state)[server.url]?.["7"]).toMatchObject({
        session: "session:1",
        window: "window:1",
        block: "block:1",
    });
});

test("gives a conversation of the same name a window of its own", async () => {
    // Two conversations that a person gave the same name, in two worktrees: the name alone does not say which window
    // is whose, so the ledger does.
    const server = serve();
    const fake = module(server, {
        sessions: [
            { id: 7, cwd: root },
            { id: 8, cwd: root, title: "Here" },
        ],
    });

    await open(fake, server, { conversation: 7 });
    server.requests.length = 0;

    const answer = await open(fake, server, { conversation: 8 });

    // The second conversation does not get the shell of the first one, so it gets a window of its own.
    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
    });
    expect(answer.terminal).toMatchObject({ block: "block:made-1" });
    expect(answer.terminal.block).not.toBe("block:1");
    expect(conversationsOf(fake.state)[server.url]?.["8"]).toMatchObject({ block: "block:made-1" });
});

test("makes a window again, when Rex no longer holds the window of the conversation", async () => {
    // A person closed the window in Rex, so the ledger names a window that is not there any more.
    const server = serve({ windows: {} });
    const fake = module(server, { ledger: ledgerFor(server) });

    server.requests.length = 0;

    const answer = await open(fake, server);

    // The window is gone, so the conversation gets a new one, and the ledger names that one.
    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
        window_label: "Here",
    });
    expect(answer.terminal).toMatchObject({ block: "block:made-1" });
    expect(conversationsOf(fake.state)[server.url]?.["7"]?.window).not.toBe("window:1");
});

test("does not take the window of another conversation, that a person made in Rex", async () => {
    // A window that carries the conversation's name, but that this module did not make: a person made it in Rex.
    const server = serve();
    const fake = module(server, { ledger: { [server.url]: { blocks: {}, conversations: {} } } });

    server.requests.length = 0;

    const answer = await open(fake, server);

    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        window_label: "Here 2",
    });
    expect(answer.terminal).toMatchObject({ block: "block:made-1" });
});

test("works in the session that the windows of its conversations are in, when two carry the name", async () => {
    // Two sessions that a person sees as Pi Pocket: the module's windows are in one of them, and that one comes first.
    const server = serve({
        sessions: [
            { session_id: "session:old", label: "Pi Pocket" },
            { session_id: "session:1", label: "Pi Pocket" },
        ],
    });
    const fake = module(server, { ledger: ledgerFor(server) });

    server.requests.length = 0;

    const answer = await open(fake, server);

    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1" });
    expect(server.requests.find((each) => each.method === "session.attach")!.payload).toMatchObject({
        session_id: "session:1",
    });
});

test("makes a window again, when the conversation moved to another folder", async () => {
    // The conversation that the ledger holds a window for runs in another folder now, so the shell that it had is
    // not the shell of this conversation.
    const server = serve();
    const fake = module(server, { sessions: [{ id: 7, cwd: join(root, "elsewhere") }] });

    server.requests.length = 0;

    const answer = await open(fake, server);

    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
    });
    expect(answer.terminal).toMatchObject({ block: "block:made-1" });
    expect(conversationsOf(fake.state)[server.url]?.["7"]).toMatchObject({
        block: "block:made-1",
        folder: join(root, "elsewhere"),
    });
});

test("names the window of a conversation after the conversation again, when it was renamed", async () => {
    const server = serve();
    const fake = module(server, { sessions: [{ id: 7, cwd: root, title: "Elsewhere" }] });

    server.requests.length = 0;

    await open(fake, server);

    // The name of a window is the name of its conversation, and a person reads both.
    expect(server.requests.find((each) => each.method === "session.set_window_label")!.payload).toMatchObject({
        session_id: "session:1",
        window_id: "window:1",
        label: "Elsewhere",
    });
    expect(conversationsOf(fake.state)[server.url]?.["7"]).toMatchObject({ title: "Elsewhere" });
});

test("keeps the name that a person gave a window in Rex", async () => {
    const server = serve({ windows: { "session:1": [{ window_id: "window:1", label: "Mine", blocks: here().blocks }] } });
    const fake = module(server);

    server.requests.length = 0;

    await open(fake, server);

    // A person named the window in Rex, and the conversation did not change, so the module leaves the name alone.
    expect(methods(server)).not.toContain("session.set_window_label");
});

test("gives a conversation of another name a window of its own", async () => {
    const server = serve();
    const fake = module(server, {
        sessions: [
            { id: 7, cwd: root },
            { id: 8, cwd: root, title: "Elsewhere" },
        ],
    });

    await open(fake, server, { conversation: 7 });
    server.requests.length = 0;

    const answer = await open(fake, server, { conversation: 8 });

    // A window of another name is another conversation's, so this one gets a window that is named after itself.
    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
        window_label: "Elsewhere",
    });
    expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:made-1" });
});

test("starts a window for the picker's own row, and says where it is", async () => {
    const server = serve();
    const fake = module(server);

    server.requests.length = 0;

    const answer = await fake.call<{ host: string; session: string; window: string; block: string; label: string }>({
        method: "POST",
        path: "sessions",
        body: {},
    });

    // The picker's own row is a shell of its own in the session that Pi Pocket keeps, and the page opens on the window
    // that the row made rather than on the one that the conversation already had.
    expect(answer).toMatchObject({ host: server.url, session: "session:1", label: "Pi Pocket" });
    expect(typeof answer.block).toBe("string");
    expect(answer.block.startsWith("block:")).toBe(true);

    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
        window_label: "Pi Pocket",
        layout: {
            block: {
                flavor: "com.superlogical.terminal.shell",
                // A shell that a person starts by hand begins in their home, as Rex's own picker does.
                options: { cwd: homedir() },
            },
        },
    });
});

test("remembers the session that it made, with the shells that it opened in it", async () => {
    // A machine that ran Rex before this module: the session is the module's to make.
    const server = serve({ sessions: [], windows: {} });
    const fake = module(server, { ledger: {} });

    // The conversation's own shell, and the picker's own row: one session holds both of them.
    const own = await fake.call<{ terminal: Summary }>({
        method: "POST",
        path: "terminals",
        body: { conversation: 7, cols: 40, rows: 6 },
    });
    const picked = await fake.call<{ session: string }>({ method: "POST", path: "sessions", body: {} });

    const held = ledgerOf(fake.state)[server.url] ?? {};

    expect(Object.keys(held)).toEqual([own.terminal.session]);
    expect(picked.session).toBe(own.terminal.session);
    // The session holds both shells, so a look after a restart knows both of them.
    expect(held[own.terminal.session]).toHaveLength(2);
    expect(held[own.terminal.session]).toContain(own.terminal.block);
});

test("adds a machine to the list that Rex keeps, so that Rex.app shows it too", async () => {
    const server = serve();
    const fake = module(server);

    server.requests.length = 0;

    const answer = await fake.call<{ ok: boolean; label: string; endpoint: string }>({
        method: "POST",
        path: "machines",
        body: { label: " build ", endpoint: " build.example.ts.net " },
    });

    expect(answer).toMatchObject({ ok: true, label: "build", endpoint: "build.example.ts.net" });
    expect(server.requests[0]).toMatchObject({
        method: "hosts.put",
        payload: { host: { label: "build", endpoints: ["build.example.ts.net"], added_from: "Pi Pocket" } },
    });
});

test("asks for a machine's name and its address", async () => {
    const server = serve();
    const fake = module(server);

    await expect(fake.call({ method: "POST", path: "machines", body: { label: "build" } })).rejects.toMatchObject({
        status: 400,
    });
});

test("starts another window in the same folder when the bar asks for a new shell", async () => {
    const server = serve();
    const fake = module(server);

    const first = await open(fake, server);

    server.requests.length = 0;

    const second = await open(fake, server, { new: true });

    // The new shell is a window of its own, and its name leaves the name that a reload comes back to alone.
    expect(server.requests.find((each) => each.method === "session.new_window")!.payload).toMatchObject({
        session_id: "session:1",
        window_label: "Here 2",
    });
    expect(second.terminal.session).toBe(first.terminal.session);
    expect(second.terminal.block).not.toBe(first.terminal.block);

    // The conversation still comes back to the first window, and the second one is only in Rex.
    expect(conversationsOf(fake.state)[server.url]?.["7"]).toMatchObject({ block: first.terminal.block });
});

/** A window of a conversation that is split into two shell panes, with the first one as the primary. */
function splitHere(): FakeWindow {
    return {
        window_id: "window:1",
        label: "Here",
        focused_block_id: "block:1",
        blocks: [
            { block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" },
            { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Here 2" },
        ],
    };
}

/** The panes that the ledger holds for the conversations, by the machine that holds them. */
function panesOf(
    state: string,
): Record<string, Record<string, { block: string; panes: string[] }>> {
    const held = JSON.parse(readFileSync(join(state, "rex", "made.json"), "utf8")) as Record<string, unknown>;
    const kept: Record<string, Record<string, { block: string; panes: string[] }>> = {};

    for (const [host, made] of Object.entries(held)) {
        if (made === null || typeof made !== "object" || Array.isArray(made)) continue;

        const told = (made as { conversations?: Record<string, unknown> }).conversations;

        if (told === undefined || told === null || typeof told !== "object") continue;

        const found: Record<string, { block: string; panes: string[] }> = {};

        for (const [conversation, said] of Object.entries(told)) {
            if (said === null || typeof said !== "object") continue;

            const entry = said as { block?: string; panes?: unknown };

            if (typeof entry.block !== "string") continue;

            const panes = Array.isArray(entry.panes) ? entry.panes.filter((each) => typeof each === "string") : [entry.block];

            found[conversation] = { block: entry.block, panes };
        }

        kept[host] = found;
    }

    return kept;
}

describe("panes of a window", () => {
    test("makes a pane to the right of the pane that is shown, in the same folder", async () => {
        const server = serve();
        const fake = module(server);

        const { terminal } = await open(fake, server);

        server.requests.length = 0;

        const made = await fake.call<{
            terminal: Summary;
            panes: Array<{ block: string; label: string; owned: boolean; primary: boolean }>;
        }>({ method: "POST", path: "terminals/:id/panes", params: { id: terminal.id } });

        const split = server.requests.find((each) => each.method === "session.new_split");

        expect(split).toMatchObject({
            payload: {
                session_id: "session:1",
                anchor_id: "block:1",
                direction: "horizontal",
                side: "after",
                layout: { block: { flavor: "com.superlogical.terminal.shell", label: "Here 2", options: { cwd: root } } },
                focus: true,
            },
        });
        expect(made.terminal).toMatchObject({ session: "session:1", block: "block:made-1" });
        expect(made.panes).toEqual([
            { block: "block:1", label: "Here", owned: true, primary: true },
            { block: "block:made-1", label: "Here 2", owned: true, primary: false },
        ]);
        expect(panesOf(fake.state)[server.url]?.["7"]).toMatchObject({ block: "block:1", panes: ["block:1", "block:made-1"] });
    });

    test("lists the panes of a window, with the label that says what runs in each", async () => {
        const server = serve({ title: "vim README.md" });
        const fake = module(server);

        const { terminal } = await open(fake, server);

        await fake.call({ method: "POST", path: "terminals/:id/panes", params: { id: terminal.id } });

        const listed = await fake.call<{
            panes: Array<{ block: string; label: string; owned: boolean }>;
        }>({ method: "GET", path: "terminals/:id/panes", params: { id: terminal.id } });

        // A pane that this module made carries the label of its block, not the name that a program set.
        expect(listed.panes.map((each) => each.label)).toEqual(["Here", "Here 2"]);
        expect(listed.panes.map((each) => each.owned)).toEqual([true, true]);
    });

    test("lists a watched pane by the name that the program gives itself", async () => {
        const server = serve({
            windows: {
                "session:1": [
                    {
                        window_id: "window:2",
                        label: "Their own",
                        focused_block_id: "block:2",
                        blocks: [
                            { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Their own" },
                            { block_id: "block:3", creator_name: "com.superlogical.terminal", label: "Their own 2" },
                        ],
                    },
                ],
            },
            title: "vim README.md",
        });
        const fake = module(server);

        const { terminal } = await open(fake, server, { session: "session:1", block: "block:2" });

        const listed = await fake.call<{ panes: Array<{ block: string; label: string; owned: boolean }> }>({
            method: "GET",
            path: "terminals/:id/panes",
            params: { id: terminal.id },
        });

        expect(listed.panes.map((each) => each.block)).toEqual(["block:2", "block:3"]);
        expect(listed.panes.map((each) => each.label)).toEqual(["vim README.md", "vim README.md"]);
        expect(listed.panes.map((each) => each.owned)).toEqual([false, false]);
    });

    test("keeps the primary pane of a window when Rex focus moves to another pane", async () => {
        const server = serve({
            windows: {
                "session:1": [
                    {
                        window_id: "window:1",
                        label: "Here",
                        focused_block_id: "block:2",
                        blocks: [
                            { block_id: "block:1", creator_name: "com.superlogical.terminal", label: "Here" },
                            { block_id: "block:2", creator_name: "com.superlogical.terminal", label: "Here 2" },
                        ],
                    },
                ],
            },
        });
        const ledger: Record<string, unknown> = {
            [server.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: root, panes: ["block:1", "block:2"] },
                },
            },
        };
        const fake = module(server, { ledger });

        const answer = await open(fake, server);

        // A person who focused another pane in Rex.app did not ask Pi Pocket to open that pane.
        expect(answer.terminal).toMatchObject({ session: "session:1", block: "block:1" });
    });

    test("moves the primary pane when a person picks another pane in the panel", async () => {
        const server = serve({ windows: { "session:1": [splitHere()] } });
        const ledger: Record<string, unknown> = {
            [server.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: root, panes: ["block:1", "block:2"] },
                },
            },
        };
        const fake = module(server, { ledger });

        const picked = await open(fake, server, { session: "session:1", block: "block:2" });

        expect(picked.terminal).toMatchObject({ block: "block:2" });
        expect(panesOf(fake.state)[server.url]?.["7"]).toMatchObject({ block: "block:2" });

        const again = await open(fake, server);

        // A fresh open returns to the pane that was chosen, not to the pane that was first.
        expect(again.terminal).toMatchObject({ block: "block:2" });
    });

    test("does not move the primary pane when a person picks a pane of another window", async () => {
        const server = serve({ windows: { "session:1": [here(), theirs()] } });
        const fake = module(server);

        await open(fake, server);
        await open(fake, server, { session: "session:1", block: "block:2" });

        expect(panesOf(fake.state)[server.url]?.["7"]).toMatchObject({ block: "block:1" });
    });

    test("a pick opens the same window again when the terminal opens with it", async () => {
        const server = serve({ windows: { "session:1": [here(), theirs()] } });
        const fake = module(server);

        const first = await open(fake, server, { session: "session:1", block: "block:2" });
        const again = await open(fake, server, { session: "session:1", block: "block:2" });

        expect(first.terminal).toMatchObject({ block: "block:2" });
        expect(again.terminal).toMatchObject({ block: "block:2" });
    });

    test("a pick in one conversation leaves the other conversation's own window alone", async () => {
        // Two conversations in two worktrees, with the same name and folder: each has a window of its own, and
        // a pick that a browser sends for one of them must not answer for the other.
        const server = serve({ windows: { "session:1": [here(), theirs()] } });
        const fake = module(server, {
            sessions: [
                { id: 7, cwd: root },
                { id: 8, cwd: root, title: "Here" },
            ],
        });

        const own7 = await open(fake, server, { conversation: 7 });
        const own8 = await open(fake, server, { conversation: 8 });

        expect(own7.terminal).toMatchObject({ block: "block:1" });
        expect(own8.terminal.block).not.toBe("block:1");

        // The first conversation picks another window, and opens its terminal with it again.
        const picked = await open(fake, server, { conversation: 7, session: "session:1", block: "block:2" });
        const again = await open(fake, server, { conversation: 7, session: "session:1", block: "block:2" });

        expect(picked.terminal).toMatchObject({ block: "block:2" });
        expect(again.terminal).toMatchObject({ block: "block:2" });

        // The second conversation still comes back to its own window, and so does the first one without its pick.
        const still8 = await open(fake, server, { conversation: 8 });
        const still7 = await open(fake, server, { conversation: 7 });

        expect(still8.terminal).toMatchObject({ block: own8.terminal.block });
        expect(still7.terminal).toMatchObject({ block: "block:1" });
    });

    test("keeps a pane that this module made while its window lives", async () => {
        const server = serve({ windows: { "session:1": [splitHere()] } });
        const ledger: Record<string, unknown> = {
            [server.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: root, panes: ["block:1", "block:2"] },
                },
            },
        };
        const fake = module(server, { ledger });

        server.requests.length = 0;

        await fake.call({ method: "POST", path: "tabs", body: { tab: "phone" } });
        await Bun.sleep(300);

        // The window still lives, so neither pane is an orphan.
        expect(methods(server)).not.toContain("block.close");
        expect(ledgerOf(fake.state)[server.url]?.["session:1"]).toEqual(expect.arrayContaining(["block:1", "block:2"]));
    }, 30_000);

    test("ends a watched pane without closing it, and gives back an owned pane", async () => {
        const server = serve({ windows: { "session:1": [here(), theirs()] } });
        const fake = module(server);

        const watched = await open(fake, server, { session: "session:1", block: "block:2" });

        server.requests.length = 0;

        await fake.call({ method: "DELETE", path: "terminals/:id", params: { id: watched.terminal.id } });

        expect(methods(server)).not.toContain("session.disown_block");
        expect(methods(server)).not.toContain("block.close");

        const own = await open(fake, server);

        server.requests.length = 0;

        await fake.call({ method: "DELETE", path: "terminals/:id", params: { id: own.terminal.id } });
        await Bun.sleep(50);

        // An owned pane is given back as the shell of a window always has been, which leaves it in the window.
        expect(server.requests.find((each) => each.method === "session.disown_block")).toMatchObject({
            payload: { session_id: "session:1", block_ids: ["block:1"] },
        });
        expect(methods(server)).not.toContain("block.close");
        expect(JSON.stringify(ledgerOf(fake.state))).not.toContain("block:1");
        expect(panesOf(fake.state)[server.url]?.["7"]?.panes ?? []).not.toContain("block:1");
    });

    test("closes a pane that no panel is open on when the conversation is archived", async () => {
        const server = serve({ windows: { "session:1": [splitHere()] } });
        const ledger: Record<string, unknown> = {
            [server.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: root, panes: ["block:1", "block:2"] },
                },
            },
        };
        const fake = module(server, { ledger });

        await open(fake, server);

        server.requests.length = 0;

        fake.emit("session.archived", { conversationId: 7, archived: true });

        await Bun.sleep(500);

        // Both panes close, even though only one terminal was open: a pane left behind would strand in the window.
        expect(server.requests.filter((each) => each.method === "block.close").map((each) => (each.payload as { block_id?: string }).block_id)).toEqual(
            expect.arrayContaining(["block:1", "block:2"]),
        );
        expect(methods(server)).toContain("session.destroy");
    });

    test("closes a pane that no panel is open on when the last tab goes", async () => {
        const server = serve({ windows: { "session:1": [splitHere()] } });
        const ledger: Record<string, unknown> = {
            [server.url]: {
                blocks: { "session:1": ["block:1", "block:2"] },
                conversations: {
                    "7": { session: "session:1", window: "window:1", block: "block:1", title: "Here", folder: root, panes: ["block:1", "block:2"] },
                },
            },
        };
        const fake = module(server, { ledger });

        await open(fake, server);

        server.requests.length = 0;

        await fake.call({ method: "POST", path: "tabs", body: { tab: "laptop" } });
        await fake.call({ method: "POST", path: "tabs/gone", body: { tab: "laptop" } });

        await until(server, "session.destroy");
        await Bun.sleep(300);

        expect(server.requests.filter((each) => each.method === "block.close").map((each) => (each.payload as { block_id?: string }).block_id)).toEqual(
            expect.arrayContaining(["block:1", "block:2"]),
        );
    }, 30_000);
});

/**
 * The last tab of the app: the shells that it watched are the ones that no tab is watching any more.
 *
 * Rex keeps a session that has lost its last block, so a shell that outlives the page that opened it keeps a session in
 * Rex that nothing will ever close. A tab says that it is here, and says goodbye when it goes, and the module ends what
 * the last one left after a moment that a reload's hello can still take back.
 */
describe("the tabs of the app", () => {
    /** The module's grace for a tab that comes back, which these tests wait out: it is the promise that they hold. */
    const GRACE = 10_000;

    const said = (fake: FakeWeb, path: string, body: Record<string, unknown> = {}) =>
        fake.call({ method: "POST", path, body });

    test(
        "ends the blocks of the last tab that goes, and the sessions that they leave empty",
        async () => {
            // Two machines: one session holds only the block that this module opened, and one holds a block that a
            // person started in Rex beside it.
            const alone = serve();
            const shared = serve({ windows: { "session:1": [here(), editor] } });
            // Each remembers the session that it watched, as a run that a crash ended would.
            const mine = module(alone, { ledger: ledgerFor(alone) });
            const theirs = module(shared, { ledger: ledgerFor(shared) });

            await open(mine, alone);
            await open(theirs, shared);

            alone.requests.length = 0;
            shared.requests.length = 0;

            await said(mine, "tabs", { tab: "laptop" });
            await said(mine, "tabs/gone", { tab: "laptop" });

            // The page reloads: its hello comes a moment after its goodbye, and the shells are not the price of a
            // reload.
            await said(mine, "tabs", { tab: "laptop" });
            await Bun.sleep(GRACE + 300);

            expect(methods(alone)).not.toContain("block.close");

            await said(mine, "tabs/gone", { tab: "laptop" });
            await said(theirs, "tabs", { tab: "phone" });
            await said(theirs, "tabs/gone", { tab: "phone" });

            await until(alone, "session.destroy");
            await until(shared, "block.close");

            // The block closes first: the session is only empty after that, and destroying it earlier would close the
            // blocks of another program too.
            expect(methods(alone)).toContain("block.close");
            expect(methods(alone).indexOf("block.close")).toBeLessThan(methods(alone).indexOf("session.destroy"));
            expect(alone.requests.find((each) => each.method === "session.destroy")).toMatchObject({
                payload: { session_id: "session:1" },
            });

            // The session that another block still lives in stays, and the block that this module opened closes.
            await Bun.sleep(300);

            expect(methods(shared)).toContain("block.close");
            expect(methods(shared)).not.toContain("session.destroy");

            // The ledger is done with the session that it closed, and it keeps the one that stayed.
            expect(ledgerOf(mine.state)).toEqual({});
            expect(ledgerOf(theirs.state)).toEqual({ [shared.url]: { "session:1": [] } });
        },
        GRACE + 30_000,
    );

    test("keeps the shells while a tab is here, whatever the others do", async () => {
        const server = serve();
        const fake = module(server);

        await open(fake, server);
        server.requests.length = 0;

        await said(fake, "tabs", { tab: "laptop" });
        await said(fake, "tabs", { tab: "phone" });
        await said(fake, "tabs/gone", { tab: "phone" });

        // The tab that is left is enough: nothing waits to end what it is watching.
        await Bun.sleep(300);

        expect(methods(server)).not.toContain("block.close");
    }, 30_000);

    /**
     * A tab that dies says no goodbye, so the session that it left with no block in it stays in Rex until something
     * looks for it. The next tab that says hello is that look, and it ends only what this module made.
     */
    test("ends the session that a tab which died left empty, when the next tab says hello", async () => {
        const server = serve({ windows: {} });
        const fake = module(server, { ledger: sessionLedger(server) });

        server.requests.length = 0;

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "session.destroy");

        expect(server.requests.find((each) => each.method === "session.destroy")).toMatchObject({
            payload: { session_id: "session:1" },
        });
        expect(ledgerOf(fake.state)).toEqual({});
    }, 30_000);

    test("closes the block that a tab which died left, and keeps the session that holds another block", async () => {
        const server = serve({ windows: { "session:1": [here(), editor] } });
        // The shell of a tab that died: the ledger knows the block, and no terminal holds it any more.
        const fake = module(server, { ledger: { [server.url]: { blocks: { "session:1": ["block:1"] }, conversations: {} } } });

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "block.close");

        expect(server.requests.find((each) => each.method === "block.close")).toMatchObject({
            payload: { session_id: "session:1", block_id: "block:1" },
        });

        // The editor that a person started is not this module's to close, and it keeps the session.
        await Bun.sleep(300);

        expect(methods(server)).not.toContain("session.destroy");
        expect(ledgerOf(fake.state)).toEqual({ [server.url]: { "session:1": [] } });
    }, 30_000);

    test("attaches to the session before it closes a block in it", async () => {
        const server = serve({ windows: { "session:1": [here(), editor] } });
        const fake = module(server, { ledger: { [server.url]: { blocks: { "session:1": ["block:1"] }, conversations: {} } } });

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "block.close");

        // Rex refuses to close a block in a session that the connection is not attached to, so the look attaches
        // first. A block that the look cannot close stays in the ledger, and the shell of a dead tab stays in Rex.
        const attach = server.requests.findIndex((each) => each.method === "session.attach");
        const close = server.requests.findIndex((each) => each.method === "block.close");

        expect(attach).toBeGreaterThanOrEqual(0);
        expect(close).toBeGreaterThan(attach);
        expect(ledgerOf(fake.state)).toEqual({ [server.url]: { "session:1": [] } });
    }, 30_000);

    test("keeps the shell of a conversation that a tab died with, so that the person comes back to it", async () => {
        // The shell of a conversation that a tab was watching: the ledger holds the window of the conversation, and
        // the person comes back to that shell rather than to a new one.
        const server = serve();
        const fake = module(server, { ledger: ledgerFor(server) });

        await said(fake, "tabs", { tab: "phone" });
        await Bun.sleep(300);

        // The shell of a conversation is not an orphan, so the look leaves it alone.
        expect(methods(server)).not.toContain("block.close");
        expect(ledgerOf(fake.state)[server.url]?.["session:1"]).toEqual(["block:1"]);
    }, 30_000);

    test("keeps the block that a terminal of this module holds", async () => {
        const server = serve();
        const fake = module(server, { ledger: sessionLedger(server) });

        await open(fake, server);
        server.requests.length = 0;

        await said(fake, "tabs", { tab: "phone" });
        await Bun.sleep(300);

        // The tab that is here is watching that block, so the look after the ledger leaves it alone.
        expect(methods(server)).not.toContain("block.close");
    }, 30_000);

    test("keeps a block that Rex would not close, so that a later look can try again", async () => {
        const server = serve({
            blocks: [{ block_id: "block:1", creator_name: "com.superlogical.terminal" }],
            answer: (method) => {
                if (method === "block.close") throw new RexCallError("conflict", "The block is busy", 409);

                return undefined;
            },
        });
        const fake = module(server, { ledger: { [server.url]: { blocks: { "session:1": ["block:1"] }, conversations: {} } } });

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "block.close");
        await Bun.sleep(300);

        // A block that stays open stays in the ledger: the next look after the restart knows where to start.
        expect(ledgerOf(fake.state)).toEqual({ [server.url]: { "session:1": ["block:1"] } });
    }, 30_000);

    test("leaves a session that still holds a block", async () => {
        const server = serve();
        const fake = module(server, { ledger: sessionLedger(server) });

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "session.detach");

        expect(methods(server)).not.toContain("session.destroy");
        expect(ledgerOf(fake.state)).toEqual({ [server.url]: { "session:1": [] } });
    }, 30_000);

    test("leaves an empty session that it did not make", async () => {
        const server = serve({ blocks: [] });
        const fake = module(server, { ledger: {} });

        await said(fake, "tabs", { tab: "phone" });
        await Bun.sleep(300);

        // Nothing in the ledger is nothing to look at, so not even the session that a person made is asked about.
        expect(methods(server)).not.toContain("session.attach");
        expect(methods(server)).not.toContain("session.destroy");
    }, 30_000);

    test("forgets a session that Rex no longer has", async () => {
        const server = serve({ sessions: [] });
        const fake = module(server, { ledger: sessionLedger(server, "session:gone") });

        await said(fake, "tabs", { tab: "phone" });
        await Bun.sleep(300);

        expect(methods(server)).not.toContain("session.destroy");
        expect(ledgerOf(fake.state)).toEqual({});
    }, 30_000);

    test("leaves the session that a terminal of its own is in", async () => {
        const server = serve();
        const fake = module(server, { ledger: ledgerFor(server) });

        await open(fake, server);
        server.requests.length = 0;

        await said(fake, "tabs", { tab: "phone" });
        await Bun.sleep(300);

        // The terminal is in it, so the session is this module's to keep, whatever the ledger says.
        expect(methods(server)).not.toContain("session.attach");
        expect(methods(server)).not.toContain("session.detach");
    }, 30_000);

    test("looks at the ledger once, however many tabs say hello", async () => {
        const server = serve();
        const fake = module(server, { ledger: sessionLedger(server) });

        await said(fake, "tabs", { tab: "phone" });
        await until(server, "session.detach");

        server.requests.length = 0;
        await said(fake, "tabs", { tab: "laptop" });
        await Bun.sleep(300);

        expect(methods(server)).not.toContain("session.attach");
    }, 30_000);
});

describe("access control", () => {
    test("locks every route and the browser module explicitly to owner", () => {
        const server = serve();
        const fake = module(server);

        expect(fake.routes.length).toBeGreaterThan(0);

        for (const route of fake.routes) {
            expect(fake.routeAccess.get(route)).toBe("owner");
        }

        expect(fake.clients).toEqual(["rex"]);
        expect(fake.clientAccess.get("rex")).toBe("owner");
    });

    test("supports split below and closing a split pane via DELETE", async () => {
        const server = serve();
        const fake = module(server);
        const first = await open(fake, server);

        server.requests.length = 0;

        const split = await fake.call<{ terminal: Summary; panes: Array<{ block: string }> }>({
            method: "POST",
            path: "terminals/:id/panes",
            params: { id: first.terminal.id },
            body: { direction: "below" },
        });

        const createCall = server.requests.find((each) => each.method === "session.new_split");
        expect(createCall?.payload).toMatchObject({ direction: "vertical", side: "after" });
        expect(split.panes.length).toBeGreaterThanOrEqual(2);

        server.requests.length = 0;

        const closed = await fake.call<{ ok: boolean; panes: Array<{ block: string }> }>({
            method: "DELETE",
            path: "terminals/:id/panes/:block",
            params: { id: first.terminal.id, block: split.terminal.block },
        });

        expect(closed.ok).toBe(true);
        expect(methods(server)).toContain("block.close");
    });

    test("keeps the window of a conversation when one pane of it closes", async () => {
        const server = serve({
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
        });
        const fake = module(server, {
            ledger: {
                [server.url]: {
                    blocks: { "session:1": ["block:1", "block:2"] },
                    conversations: {
                        "7": {
                            session: "session:1",
                            window: "window:1",
                            block: "block:1",
                            title: "Here",
                            folder: root,
                            panes: ["block:1", "block:2"],
                        },
                    },
                },
            },
        });
        const first = await open(fake, server);

        expect(first.terminal.block).toBe("block:1");

        await fake.call({
            method: "DELETE",
            path: "terminals/:id/panes/:block",
            params: { id: first.terminal.id, block: "block:1" },
        });

        // The pane that is left is the pane that the conversation comes back to, in the window that it already had.
        expect(conversationsOf(fake.state)[server.url]?.["7"]).toMatchObject({ block: "block:2", panes: ["block:2"] });

        server.requests.length = 0;

        const second = await open(fake, server);

        expect(second.terminal).toMatchObject({ block: "block:2", session: "session:1" });
        expect(methods(server)).not.toContain("session.new_window");
    }, 30_000);

    test("forwards OSC 7501 blocked/error/done status into Pi Pocket notices and /rex command works", async () => {
        expect(parseOsc7501("status=blocked;msg=Needs password")).toEqual({ status: "blocked", detail: "Needs password" });
        expect(parseOsc7501('{"status":"done","message":"Build finished"}')).toEqual({ status: "done", detail: "Build finished" });

        const server = serve({ screen: "hello from rex" });
        const fake = module(server);
        await open(fake, server);

        server.push(new TextEncoder().encode('\u001b_rex1;7;{"type":"resize"}\u001b\\'));
        server.push(new TextEncoder().encode("\u001b]7501;status=blocked;msg=Waiting for sudo\u0007"));

        await fake.waitFor("status", (each: { status?: string }) => each.status === "blocked");
        expect(fake.notices.some((n) => n.level === "warning" && n.message.includes("Waiting for sudo"))).toBe(true);

        const listCmd = fake.commands.get("rex-list");
        const readCmd = fake.commands.get("rex-read");
        const sendCmd = fake.commands.get("rex-send");
        expect(listCmd?.scope).toBe("global");
        expect(readCmd?.scope).toBe("global");
        expect(sendCmd?.scope).toBe("global");

        const listed = (await listCmd?.handler("", { conversationId: 7 })) as { type: string; output: string };
        expect(listed.type).toBe("card");
        expect(listed.output).toContain("Pi Pocket");

        const read = (await readCmd?.handler("", { conversationId: 7 })) as { type: string; output: string };
        expect(read.type).toBe("card");
        expect(read.output).toContain("hello from rex");

        server.requests.length = 0;
        const sent = (await sendCmd?.handler("echo hi", { conversationId: 7 })) as { type: string };
        expect(sent.type).toBe("toast");
        expect(server.requests.at(-1)).toMatchObject({
            method: "com.superlogical.terminal.write",
            payload: { args: { data: "echo hi\r" } },
        });
    });

    test("normalizes trailing empty rows in VT snapshots so the cursor stays on the prompt", () => {
        // Fresh prompt on row 1 in a 63-row Rex viewport rendered into a shorter 40-row browser viewport.
        const fresh = `prompt > ${"\r\n".repeat(62)}\u001b[1;10H`;
        expect(normalizeVtSnapshot(fresh, 40)).toBe("prompt > \u001b[10G");

        // Scrollback + cleared screen: prompt on line 101 followed by 62 blank rows and CUP row 1.
        const cleared = `${Array.from({ length: 100 }, (_, i) => `old ${i}`).join("\r\n")}\r\nprompt > ${"\r\n".repeat(62)}\u001b[1;10H`;
        const normCleared = normalizeVtSnapshot(cleared, 40);
        expect(normCleared.endsWith("prompt > \u001b[10G")).toBe(true);
        expect(normCleared.split("\r\n").length).toBe(101);

        // Multi-line content where cursor is 1 row above the bottom line within targetRows.
        const multi = `line 1\r\nline 2\r\nstatus${"\r\n".repeat(20)}\u001b[2;7H`;
        expect(normalizeVtSnapshot(multi, 24)).toBe("line 1\r\nline 2\r\nstatus\u001b[1A\u001b[7G");

        // Alt-screen TUI (e.g. crush) in a 63-row Rex viewport rendered into a 45-row browser:
        // cursor at row 58, col 6 (4 rows above last non-empty row 62) must move up 4 rows.
        const crushLines = Array.from({ length: 62 }, (_, i) => (i === 57 ? " !  Go crazy" : `row ${i + 1}`));
        const crush = `\u001b[?1049h${crushLines.join("\r\n")}\r\n\u001b[58;6H`;
        const normCrush = normalizeVtSnapshot(crush, 45);
        expect(normCrush.endsWith("row 62\u001b[4A\u001b[6G")).toBe(true);

        // No trailing empty rows on normal screen: pass through unchanged.
        const full = "row 1\r\nrow 2\u001b[2;6H";
        expect(normalizeVtSnapshot(full, 24)).toBe(full);
    });

    test("extracts Rex split layout tree and falls back cleanly when absent", () => {
        const tree = layoutOfWindow(
            {
                window_id: "w1",
                layers: [
                    {
                        kind: "tiled",
                        layout: {
                            split: {
                                direction: "horizontal",
                                ratio: 0.4,
                                before: { block_id: "b1" },
                                after: {
                                    split: {
                                        direction: "vertical",
                                        ratio: 0.6,
                                        before: { block_id: "b2" },
                                        after: { block_id: "b3" },
                                    },
                                },
                            },
                        },
                    },
                ],
            },
            ["b1", "b2", "b3"],
        );

        expect(tree).toEqual({
            type: "split",
            direction: "horizontal",
            ratio: 0.4,
            before: { type: "leaf", block: "b1" },
            after: {
                type: "split",
                direction: "vertical",
                ratio: 0.6,
                before: { type: "leaf", block: "b2" },
                after: { type: "leaf", block: "b3" },
            },
        });

        const fallback = layoutOfWindow({ window_id: "w2", layers: [] }, ["b1", "b2"]);
        expect(fallback).toEqual({
            type: "split",
            direction: "horizontal",
            ratio: 0.5,
            before: { type: "leaf", block: "b1" },
            after: { type: "leaf", block: "b2" },
        });
    });
});
