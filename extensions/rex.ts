/**
 * Rex: a real terminal in Pi Pocket, hosted by a Rex session on this machine or another.
 *
 * The shell is not this module's. It lives in a Rex terminal block, where Rex keeps it and where a person can also reach
 * it from Rex's own app. This module bridges Rex's control and data WebSockets into Pi Pocket's owner-only HTTP routes
 * and SSE stream: filtered raw VT bytes flow straight to the browser's `xterm.js` terminal, and keys, text, pastes,
 * focus, and resizes flow back to Rex.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import {
    RexCallError,
    RexClient,
    RexStream,
    RexMessageFilter,
    type RexBlock,
    type RexLayoutNode,
    type RexView,
    type RexWindow,
} from "./_rex-client.ts";
import type { Host, Web, WebRequest, WebSession } from "./_pocket.d.ts";

/** Initial or re-sync terminal state sent to the browser as base64-encoded VT bytes. */
interface Snapshot {
    seq: number;
    cols: number;
    rows: number;
    data: string;
}

/** The block creator that every shell in Rex belongs to. */
const TERMINAL_CREATOR = "com.superlogical.terminal";

/**
 * The name of the one Rex session that this module opens its shells in, on each machine.
 *
 * A session's name is how the module finds it again after a restart, and a person sees the same name in Rex: one Pi
 * Pocket session, with a window for each conversation.
 */
const POCKET_SESSION = "Pi Pocket";

/** The most terminals at once. Beyond it, a new one is refused. */
const MAX_TERMINALS = 8;

/** How long a terminal that ended stays in the list, so its page can say what happened. */
const KEEP_ENDED_MS = 15 * 60_000;

/** How long the name that a shell gives itself is kept, before Rex is asked for it again. */
const TITLE_TTL_MS = 60_000;

/** Maximum raw VT bytes retained per terminal for instant reload/re-attach snapshots. */
const MAX_REPLAY_BYTES = 512 * 1024;

/** Coalesce outgoing SSE data chunks at ~60 Hz so output bursts do not flood SSE. */
const STREAM_FLUSH_MS = 16;

/** How long a tab that said goodbye waits for another tab to come back: a reload is a goodbye and a hello. */
const TAB_GRACE_MS = 10_000;

/** How long a look at the ledger waits before it looks again: a page that reloads twice is one look's worth of work. */
const SWEEP_EVERY_MS = 60_000;

/** The file that names the sessions that this module made, under Pi Pocket's data folder. */
const MADE_FILE = "made.json";

/** One terminal: a block in a Rex session, its data stream, and its bounded VT replay buffer. */
interface Terminal {
    id: string;
    /** The Pi Pocket session that this terminal was opened from, and 0 for one that has none. */
    conversation: number;
    /** The Rex server, by the key that its host row uses. */
    hostKey: string;
    hostLabel: string;
    /** The Rex session, the window in it, and the block in that window. */
    sessionId: string;
    windowId: string;
    /** The name of the window that holds the block, which is what the bar under the terminal shows. */
    windowLabel: string;
    blockId: string;
    /** Whether this module opened the block. One that it watches was Rex's before, and stays Rex's to close. */
    owned: boolean;
    /** Whether this connection currently holds Rex size ownership (`session.own_block`) for this block. */
    claimed: boolean;
    cols: number;
    rows: number;
    createdAt: number;
    /**
     * The name that the program in the shell gives itself, for a shell that this module did not make: the name of
     * the window is the person’s own, and the shell’s own name says what runs in it.
     */
    shellTitle: string;
    alive: boolean;
    /** When the terminal ended, so that the list can let it go after a while. */
    endedAt: number | null;
    exitCode: number | null;
    signal: string | null;
    seq: number;
    client: RexClient;
    stream: RexStream | null;
    filter: RexMessageFilter | null;
    /** Bounded history of filtered VT bytes for immediate replay on reload or tab wake. */
    replay: Uint8Array[];
    replayBytes: number;
    /** Outgoing filtered VT chunks waiting for the 16ms SSE coalesce timer. */
    outChunks: Uint8Array[];
    flushTimer: ReturnType<typeof setTimeout> | null;
    /** Bytes that came before the screen was seeded: the stream starts before the initial format call finishes. */
    pending: Uint8Array[];
    /** Whether the seed has been loaded, so that live stream bytes can flow straight through. */
    seeded: boolean;
}

/** The shell in a window, which is what a terminal watches. */
interface Shell {
    windowId: string;
    blockId: string;
    /** The window's label, which is the conversation's name. */
    windowLabel: string;
    /** Whether this module opened the shell. A window that Rex already had keeps the shell that is in it. */
    owned: boolean;
}

/** A Rex session that this module watched, and the blocks that it opened in it. */
interface Watched {
    client: RexClient;
    hostKey: string;
    sessionId: string;
    blocks: string[];
}

/**
 * The window and the shell that a conversation got, which the ledger keeps so that the module finds the shell of that
 * conversation and not the shell of another one.
 */
interface Conversation {
    /** The Rex session that holds the window. */
    session: string;
    /** The window that the conversation got. */
    window: string;
    /** The shell in that window. */
    block: string;
    /** The name of the conversation, and the folder that its shell runs in. */
    title: string;
    folder: string;
    /**
     * The shells that this module opened as panes of that window, including the shell in `block` while it is still
     * owned. A pane in this list survives a reload and a module restart, as the shell in `block` does.
     */
    panes: string[];
}

/**
 * What this module made on a machine: the sessions that it opened, the blocks in them, and the window that each
 * conversation got.
 */
interface Made {
    /** The blocks that this module opened, by the Rex session that holds them. */
    blocks: Map<string, Set<string>>;
    /** The window and the shell that a conversation got, by the conversation's id. */
    conversations: Map<string, Conversation>;
}

/** What this module made, by the endpoint of the machine that holds each one. */
type Ledger = Map<string, Made>;

export default function createRex(host: Host | null, web: Web) {
    const terminals = new Map<string, Terminal>();

    /**
     * The tabs of the app that have this module loaded, by the name that each one made for itself.
     *
     * A shell lives in Rex, not in a tab, so the shells that this module opened outlive the page that opened them. The
     * last tab is the one thing that says that nobody is watching, and it is then that the blocks close and the
     * sessions that they leave empty go with them.
     */
    const tabs = new Set<string>();

    /** The name that each shell gives itself, by the block that it runs in, and when Rex was last asked for it. */
    const shellTitles = new Map<string, { title: string; at: number }>();

    /** Blocks explicitly renamed via POST /rename, whose Rex block label takes precedence over shell titles. */
    const renamedBlocks = new Set<string>();

    /** The goodbye that waits for a tab to come back, while one waits. */
    let leaving: ReturnType<typeof setTimeout> | null = null;

    /**
     * The sessions that a terminal is being made in right now, by machine and session, with how many calls are making
     * one. A look at the picker steps the connection out of a session that no terminal is in, and a terminal is not in
     * the map until it is made: a session that is being made one in counts as one that this module holds.
     */
    const opening = new Map<string, number>();

    /** When the ledger was last looked at, so that a run of hellos is one look. */
    let sweptAt = 0;

    /** Pi Pocket's data folder, which a person can move with `PI_POCKET_DIR`: where a module keeps what it remembers. */
    const dataFolder = (process.env.PI_POCKET_DIR ?? "").trim() || join(homedir(), ".pi-pocket");

    /** The file of the sessions and blocks that this module made. */
    const ledgerFile = join(dataFolder, "rex", MADE_FILE);

    /**
     * The sessions that this module made, by the endpoint of the machine that holds each one, and the blocks that it
     * opened in each of them.
     *
     * Rex keeps a session that has lost its last block, and a tab that dies says no goodbye, so nothing on the Rex side
     * would ever close the session that such a tab leaves. A file is what makes the next look work after the restart
     * that lost the goodbye, and Pi Pocket's data folder is where a module's own state belongs. The blocks are in it
     * for the same reason: a terminal that this module opened is only its own while it holds it.
     */
    const ledger = readLedger();

    /** The ledger as it is on disk: empty when it is not there, or when a half-written save left what is not a ledger. */
    function readLedger(): Ledger {
        const kept: Ledger = new Map();

        try {
            const held = JSON.parse(readFileSync(ledgerFile, "utf8")) as Record<string, unknown>;

            for (const [host, made] of Object.entries(held)) {
                const machine: Made = { blocks: new Map(), conversations: new Map() };

                // The ledger of the version that kept sessions alone, whose blocks it never wrote down.
                if (Array.isArray(made)) {
                    for (const each of made) if (typeof each === "string") machine.blocks.set(each, new Set());
                }

                if (made !== null && typeof made === "object" && !Array.isArray(made)) {
                    const told = made as Record<string, unknown>;

                    if (told.blocks !== undefined || told.conversations !== undefined) {
                        // The ledger of this version: the blocks of each session, and the window of each conversation.
                        if (told.blocks !== null && typeof told.blocks === "object") {
                            for (const [sessionId, blocks] of Object.entries(told.blocks as Record<string, unknown>)) {
                                if (!Array.isArray(blocks)) continue;

                                machine.blocks.set(sessionId, new Set(blocks.filter((each) => typeof each === "string")));
                            }
                        }

                        if (told.conversations !== null && typeof told.conversations === "object") {
                            for (const [conversation, found] of Object.entries(told.conversations as Record<string, unknown>)) {
                                if (found === null || typeof found !== "object") continue;

                                const said = found as Partial<Conversation>;

                                if (typeof said.session !== "string" || typeof said.window !== "string") continue;
                                if (typeof said.block !== "string") continue;
                                if (typeof said.title !== "string" || typeof said.folder !== "string") continue;

                                const saidPanes = (said as Partial<Conversation>).panes;
                                const panes = Array.isArray(saidPanes)
                                    ? saidPanes.filter((each) => typeof each === "string")
                                    : [said.block];

                                machine.conversations.set(conversation, {
                                    session: said.session,
                                    window: said.window,
                                    block: said.block,
                                    title: said.title,
                                    folder: said.folder,
                                    panes,
                                });
                            }
                        }
                    } else {
                        // The ledger of the version that kept the blocks of each session.
                        for (const [sessionId, blocks] of Object.entries(told)) {
                            if (!Array.isArray(blocks)) continue;

                            machine.blocks.set(sessionId, new Set(blocks.filter((each) => typeof each === "string")));
                        }
                    }
                }

                if (machine.blocks.size > 0 || machine.conversations.size > 0) kept.set(host, machine);
            }
        } catch {
            // A module that remembers nothing is a module that ends nothing that it did not make, which is the safe way
            // to be wrong.
        }

        return kept;
    }

    /** Writes the ledger down, so that the next run of this module can find what this one made. */
    function saveLedger(): void {
        const held: Record<string, { blocks: Record<string, string[]>; conversations: Record<string, Conversation> }> = {};

        for (const [host, machine] of ledger) {
            const blocks: Record<string, string[]> = {};

            for (const [sessionId, list] of machine.blocks) blocks[sessionId] = [...list];

            const conversations: Record<string, Conversation> = {};

            for (const [conversation, found] of machine.conversations) conversations[conversation] = found;

            if (Object.keys(blocks).length === 0 && Object.keys(conversations).length === 0) continue;

            held[host] = { blocks, conversations };
        }

        try {
            mkdirSync(dirname(ledgerFile), { recursive: true });
            writeFileSync(ledgerFile, `${JSON.stringify(held, null, 4)}\n`);
        } catch {
            // A data folder that cannot be written is a folder whose sessions the next run cannot clean up. No terminal
            // fails for it.
        }
    }

    /** What this module made on a machine, which is made when the module needs it for the first time. */
    function machineOf(hostKey: string): Made {
        const found = ledger.get(hostKey);

        if (found !== undefined) return found;

        const fresh: Made = { blocks: new Map(), conversations: new Map() };

        ledger.set(hostKey, fresh);

        return fresh;
    }

    /** Says that this module made a session, so that a look after a restart can find it. */
    function remember(hostKey: string, sessionId: string): void {
        const blocks = machineOf(hostKey).blocks;

        if (blocks.has(sessionId)) return;

        blocks.set(sessionId, new Set());
        saveLedger();
    }

    /** Says that a session that this module made is gone. */
    function forget(hostKey: string, sessionId: string): void {
        const found = ledger.get(hostKey);

        if (found === undefined || !found.blocks.delete(sessionId)) return;

        // The windows of a session that is gone are gone with it.
        for (const [conversation, said] of found.conversations) {
            if (said.session === sessionId) found.conversations.delete(conversation);
        }

        saveLedger();
    }

    /** Says that this module opened a block, so that a look after a restart can find it again. */
    function rememberBlock(hostKey: string, sessionId: string, blockId: string): void {
        remember(hostKey, sessionId);

        const blocks = machineOf(hostKey).blocks.get(sessionId);

        if (blocks === undefined || blocks.has(blockId)) return;

        blocks.add(blockId);
        saveLedger();
    }

    /** Says that a block is no longer this module's: it closed the block, or gave it back. */
    function forgetBlock(hostKey: string, blockId: string): void {
        const found = ledger.get(hostKey);

        if (found === undefined) return;

        for (const blocks of found.blocks.values()) {
            if (!blocks.delete(blockId)) continue;

            saveLedger();

            return;
        }
    }

    /**
     * Says which window a conversation got, so that a later look finds that window and not another one.
     *
     * The name of a window is the name of its conversation, and two conversations can share a name: two worktrees of
     * one branch, or two conversations that a person gave the same title. The ledger says which window is whose.
     */
    function rememberWindow(hostKey: string, conversation: number, found: Conversation): void {
        const held = machineOf(hostKey);
        const key = String(conversation);
        const known = held.conversations.get(key);

        // The first window of a conversation is the one that a later ask comes back to. A second shell in the same
        // conversation is another window, and the first one stays the one that the conversation owns.
        if (known !== undefined && known.window !== found.window) return;

        if (
            known?.title === found.title &&
            known?.folder === found.folder &&
            known?.block === found.block &&
            samePanes(known?.panes, found.panes)
        ) {
            return;
        }

        held.conversations.set(key, found);
        saveLedger();
    }

    /** Whether two lists of panes hold the same blocks in the same order. */
    function samePanes(first: readonly string[] | undefined, second: readonly string[] | undefined): boolean {
        if (first === undefined || second === undefined) return first === second;

        return first.length === second.length && first.every((each, at) => each === second[at]);
    }

    /**
     * Says that a block is a pane of a window that a conversation owns, so that a look after a restart keeps it.
     *
     * A pane in another window has no conversation to keep it, so it stays an orphan, as the shell of a window that
     * this module opened for the picker's own row does.
     */
    function rememberPane(hostKey: string, sessionId: string, windowId: string, blockId: string): void {
        const held = ledger.get(hostKey);

        if (held === undefined) return;

        for (const found of held.conversations.values()) {
            if (found.session !== sessionId || found.window !== windowId) continue;
            if (found.panes.includes(blockId)) return;

            found.panes = [...found.panes, blockId];
            saveLedger();

            return;
        }
    }

    /**
     * Says that a pane is no longer an owned pane of its window, because it was given back.
     *
     * The primary shell of a window can be given back and still be the shell that a fresh open returns to, so this
     * does not move the primary. It only ends the claim of the sweep.
     */
    function forgetPane(hostKey: string, blockId: string): void {
        const held = ledger.get(hostKey);

        if (held === undefined) return;

        for (const found of held.conversations.values()) {
            if (!found.panes.includes(blockId)) continue;

            found.panes = found.panes.filter((each) => each !== blockId);
            saveLedger();

            return;
        }
    }

    /** The window of a conversation, by the session and window that hold it. */
    function ownerOf(hostKey: string, sessionId: string, windowId: string): Conversation | undefined {
        for (const found of ledger.get(hostKey)?.conversations.values() ?? []) {
            if (found.session === sessionId && found.window === windowId) return found;
        }

        return undefined;
    }

    /**
     * Says which pane of a conversation's window a person chose, so that a fresh open returns to that pane.
     *
     * A pane in another window is not that window's primary, whatever this conversation is: the choice of a window
     * that a person made elsewhere does not move the window that this conversation owns.
     */
    function pickPrimary(hostKey: string, conversation: number, sessionId: string, windowId: string, blockId: string): void {
        if (conversation === 0) return;

        const found = ledger.get(hostKey)?.conversations.get(String(conversation));

        if (found === undefined || found.session !== sessionId || found.window !== windowId) return;
        if (found.block === blockId) return;

        found.block = blockId;
        saveLedger();
    }

    /** Says that a conversation has no window, because the shell in it closed. */
    function forgetWindow(hostKey: string, blockId: string): void {
        const found = ledger.get(hostKey);

        if (found === undefined) return;

        for (const [conversation, said] of found.conversations) {
            if (said.block !== blockId) continue;

            found.conversations.delete(conversation);
            saveLedger();

            return;
        }
    }

    /**
     * Says that a pane of a conversation's window is gone, because a person closed it.
     *
     * The window stays the conversation's while another pane of it is still there: the next terminal of that
     * conversation comes back to the pane that is left, rather than opening a second window beside a window that a
     * person kept. The conversation gets a new window only when the closed pane was the last one that it had, since a
     * window that holds no shell of the conversation's is not a window to come back to.
     */
    function forgetClosedPane(hostKey: string, blockId: string): void {
        const found = ledger.get(hostKey);

        if (found === undefined) return;

        for (const [conversation, said] of found.conversations) {
            if (said.block !== blockId && !said.panes.includes(blockId)) continue;

            const left = said.panes.filter((each) => each !== blockId);

            if (left.length === 0) {
                found.conversations.delete(conversation);
            } else {
                said.panes = left;

                if (said.block === blockId) said.block = left[0]!;
            }

            saveLedger();

            return;
        }
    }

    /**
     * Says that a conversation has no window, because a person closed the window that held it.
     *
     * The shell of the window is not the check here: a window can hold more than one block, and the one that the
     * conversation's shell ran in is not the one that a person happened to close.
     */
    function forgetWindowOf(hostKey: string, sessionId: string, windowId: string): void {
        const found = ledger.get(hostKey);

        if (found === undefined) return;

        let gone = false;

        for (const [conversation, said] of found.conversations) {
            if (said.session !== sessionId || said.window !== windowId) continue;

            found.conversations.delete(conversation);
            gone = true;
        }

        if (gone) saveLedger();
    }

    /** The socket that a Rex server on this machine listens on, which is what `rex server status` prints. */
    function defaultSocket(): string {
        const runtime =
            process.env.XDG_RUNTIME_DIR ?? `/run/user/${typeof process.getuid === "function" ? process.getuid() : 0}`;

        return join(runtime, "rex", "server.sock");
    }

    if (typeof web.settings === "function") {
        web.settings([
            {
                name: "local",
                label: "This machine's socket",
                type: "text",
                placeholder: defaultSocket(),
                description: "The Rex server on this machine. Empty uses XDG_RUNTIME_DIR/rex/server.sock.",
            },
            {
                name: "hosts",
                label: "Other machines",
                type: "text",
                placeholder: "work = rex-work.example.ts.net",
                description:
                    "One for each line: a label, =, and a host or URL, or just the host. Empty uses the hosts that this machine's Rex server knows.",
            },
        ]);
    }

    const setting = (name: string): string => {
        const value = typeof web.setting === "function" ? web.setting(name) : undefined;

        return typeof value === "string" ? value.trim() : "";
    };

    /**
     * One server in the person's list: where to reach it, and what to call it. Rex's own picker shows the same thing, a
     * machine above the sessions that it holds, so the fields here are the ones that the picker needs to draw it.
     */
    interface RexHost {
        /** What the page and the settings call it: the endpoint, which does not change when a label does. */
        key: string;
        label: string;
        /** Rex's own name for the icon, such as `macbook` or `server.rack`. */
        icon: string;
        endpoint: string;
        local: boolean;
    }

    /** The local server's socket: the setting, or the place that a Rex server on this machine listens. */
    function localSocket(): string {
        const named = setting("local");

        if (named === "") return defaultSocket();

        return named.startsWith("unix://") ? named.slice("unix://".length) : named;
    }

    /** The hosts that the `hosts` setting names, one for each line: `label = endpoint`, or just the endpoint. */
    function configuredHosts(): RexHost[] {
        return setting("hosts")
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "" && !line.startsWith("#"))
            .map((line) => {
                const cut = line.indexOf("=");
                const endpoint = (cut < 0 ? line : line.slice(cut + 1)).trim();
                const named = cut < 0 ? "" : line.slice(0, cut).trim();

                return { key: endpoint, label: named || endpoint, icon: "globe", endpoint, local: false };
            });
    }

    /** The server on this machine, when it is running: no host list can name it, because it is the one being asked. */
    function localHost(): RexHost | null {
        const endpoint = localSocket();

        // A path is a socket that either is there or is not; a host or a URL is something to try.
        if (endpoint.startsWith("/") && !existsSync(endpoint)) return null;

        return { key: endpoint, label: hostname(), icon: "desktopcomputer", endpoint, local: true };
    }

    /** One connection for each host, kept for the life of the module so that the page does not reconnect on every look. */
    const rexByKey = new Map<string, RexClient>();
    const connecting = new Map<string, Promise<RexClient>>();

    function rexFor(host: RexHost): RexClient {
        const existing = rexByKey.get(host.key);

        if (existing !== undefined) return existing;

        const client = new RexClient({
            endpoint: host.endpoint,
            app: { name: "Pi Pocket", version: "0.1.0" },
            timeoutMs: 8_000,
        });

        client.on({ event: (event) => hear(host, event), close: () => void lostHost(host) });

        rexByKey.set(host.key, client);

        return client;
    }

    /**
     * A session's windows and the blocks in each of them.
     *
     * The connection is asked directly rather than through a method of its own, because Pi Pocket loads a drop-in
     * once and gives only that file a new address when it changes: an import beside it keeps whatever the first load
     * returned, so a method that this module's client gained after the server started would not be there to call.
     */
    async function view(client: RexClient, sessionId: string): Promise<RexView> {
        return await client.call<RexView>("session.view", { session_id: sessionId });
    }

    /** The host's connection, opened if it is not open. Two calls that arrive together share one connection. */
    async function online(host: RexHost): Promise<RexClient> {
        const client = rexFor(host);

        if (client.connected) return client;

        const started = connecting.get(host.key);

        if (started !== undefined) return started;

        const attempt = (async () => {
            try {
                await client.connect();

                return client;
            } finally {
                connecting.delete(host.key);
            }
        })();

        connecting.set(host.key, attempt);

        return attempt;
    }

    /** Forgets a host that failed, so that the next look at it starts a new connection rather than a dead one. */
    function offline(host: RexHost): void {
        const client = rexByKey.get(host.key);

        if (client === undefined) return;

        client.close();
        rexByKey.delete(host.key);
    }

    /**
     * Every server that the person can reach, in the order that Rex's picker shows them: this machine first, then the
     * hosts that it knows, then the ones that the setting names. Two entries for one endpoint are one entry.
     */
    async function hostList(): Promise<RexHost[]> {
        const hosts: RexHost[] = [];
        const seen = new Set<string>();

        const add = (host: RexHost): void => {
            if (host.endpoint === "" || seen.has(host.endpoint)) return;

            seen.add(host.endpoint);
            hosts.push(host);
        };

        const local = localHost();

        if (local !== null) {
            add(local);

            // The local server's host list is the one that Rex.app shows: read it, and fall back to the setting.
            try {
                const client = await online(local);

                for (const entry of await client.hosts()) {
                    const endpoint = entry.endpoints?.[0] ?? "";

                    add({
                        key: endpoint,
                        label: entry.label || endpoint,
                        icon: entry.icon || "globe",
                        endpoint,
                        local: false,
                    });
                }
            } catch {
                // The local server is down. The setting can still name the hosts that matter.
            }
        }

        for (const host of configuredHosts()) add(host);

        return hosts;
    }

    /** The host that a page named, by the key that its row carries. */
    async function hostOf(key: string): Promise<RexHost> {
        const hosts = await hostList();
        const found = hosts.find((host) => host.key === key);

        if (found === undefined) throw web.error(404, "No such machine. Refresh the list of machines.");

        return found;
    }

    /** The machine that a conversation's own terminal runs on: this one, because that is where Pi Pocket runs. */
    async function ownHost(): Promise<RexHost> {
        const local = localHost();

        if (local === null) {
            throw web.error(
                503,
                "This machine has no Rex server, so there is no terminal of its own. Install Rex here, or choose a session in Rex sessions.",
            );
        }

        return local;
    }

    /**
     * The one session that holds this module's terminals on a machine: the one that the person sees as Pi Pocket, made
     * the first time that a terminal is asked for.
     *
     * A session is found by its label rather than remembered in memory, so that a person who restarts Pi Pocket, or
     * opens a terminal from another tab, comes back to the session that they left instead of a second one. The session
     * that the windows of this machine's conversations are in comes first: a machine can hold more than one session
     * that carries the name, and the windows of this module are in one of them.
     */
    async function pocketSession(host: RexHost): Promise<string> {
        const client = await online(host);
        const sessions = await client.sessions();

        const held = [...(ledger.get(host.key)?.conversations.values() ?? [])]
            .map((each) => each.session)
            .find((each) => sessions.some((session) => session.session_id === each));

        if (held !== undefined) return held;

        const found = sessions.find((each) => (each.label ?? "").trim() === POCKET_SESSION);

        if (found !== undefined) return found.session_id;

        const made = await client.call<{ session_id?: string }>("session.create", { label: POCKET_SESSION });

        if (typeof made.session_id !== "string" || made.session_id === "") {
            throw web.error(502, "Rex made no session for this machine.");
        }

        remember(host.key, made.session_id);

        return made.session_id;
    }

    /**
     * A shell for one conversation, in the Pi Pocket session: the shell of the conversation's own window, or a new
     * window for it.
     *
     * The window of a conversation is the one that the ledger holds for it, so that a person who reloads the page, or
     * opens the terminal from another tab, comes back to the shell that they left. The folder of the conversation is
     * the check: a shell that runs in another folder is not the shell of this conversation, whatever the ledger says.
     */
    async function shellFor(
        request: WebRequest,
        host: RexHost,
        sessionId: string,
        conversation: number,
        fresh: boolean,
    ): Promise<Shell> {
        const client = await online(host);
        const windows = (await view(client, sessionId)).windows ?? [];
        const name = windowName(request.sessions(), conversation);
        const folder = folderOf(request.sessions(), conversation);
        const own = windowOf(host.key, conversation, folder, windows);

        // The name of a window is the name of its conversation, and a person reads both. A conversation that a person
        // renamed gives its window the new name, so that Rex shows the name that the person knows.
        if (own !== undefined) await renameWindow(client, host.key, conversation, sessionId, own, name);

        // The bar's New shell asks for another shell in the same folder, so it never comes back to the one that is
        // already there.
        if (!fresh && own !== undefined) {
            const panes = terminalPanes(own);
            const held = ledger.get(host.key)?.conversations.get(String(conversation));
            const primary = held?.block ?? "";
            const ownPane = panes.find((each) => each.block_id === primary);

            // A window that still holds the shell that a person left is the one that a reload comes back to. Rex focus
            // is not that shell: a person who focused another pane in Rex.app did not ask Pi Pocket to open that pane.
            if (ownPane !== undefined) return { windowId: own.window_id, blockId: primary, windowLabel: name, owned: true };

            if (panes.length > 0) {
                prunePanes(host.key, sessionId, own.window_id, panes);

                const first = panes[0]!;
                const blockId = (first.block_id ?? "") as string;

                // The shell that was primary is gone from Rex, so the first pane that is still there is the one that a
                // fresh open comes back to.
                if (held !== undefined) pickPrimary(host.key, conversation, sessionId, own.window_id, blockId);

                return { windowId: own.window_id, blockId, windowLabel: name, owned: mine(host.key, sessionId, blockId) };
            }
        }

        return await newShell(client, host.key, sessionId, name, folder, takenOf(windows), conversation);
    }

    /**
     * The shell that a session already holds in a window, which a person picked on the rail: the module watches it
     * rather than opening one, so the shell is Rex's, and so is the program in it.
     */
    async function shellAt(client: RexClient, hostKey: string, sessionId: string, blockId: string): Promise<Shell> {
        const windows = (await view(client, sessionId)).windows ?? [];

        for (const window of windows) {
            const block = blocksOf(window).find((each) => each.block_id === blockId);

            if (block === undefined) continue;

            if (block.creator_name !== TERMINAL_CREATOR) throw web.error(400, "That window holds no terminal.");

            // A shell that this module made is still its own, so that ending the terminal gives it back as it always has.
            return {
                windowId: window.window_id,
                blockId,
                windowLabel: (window.label ?? "").trim(),
                owned: mine(hostKey, sessionId, blockId),
            };
        }

        throw web.error(404, "Rex has no such window.");
    }

    /**
     * The name that a shell gives itself: the name that the program in it set, or the folder that it runs in when it
     * set none.
     *
     * Rex knows both. The name is the one that a program sets with the escape sequence that names a window, such as
     * an editor that says which file it has open. The folder is where the program runs, which says what the shell is
     * for when the program says nothing.
     */
    async function shellTitleOf(client: RexClient, sessionId: string, blockId: string): Promise<string> {
        const known = shellTitles.get(blockId);

        // The name that a program gives itself changes when the program says so, and the list of the sessions reads
        // again every few seconds: the name is asked for again now and then, and not on every read.
        if (known !== undefined && Date.now() - known.at < TITLE_TTL_MS) return known.title;

        const named = await client
            .call<{ title?: string }>(`${TERMINAL_CREATOR}.title`, {
                session_id: sessionId,
                block_id: blockId,
                args: {},
            })
            .then((answer) => (answer.title ?? "").trim())
            .catch(() => "");

        if (named !== "") {
            shellTitles.set(blockId, { title: named, at: Date.now() });

            return named;
        }

        const running = await client
            .call<{ foreground?: { cwd?: string } }>(`${TERMINAL_CREATOR}.process`, {
                session_id: sessionId,
                block_id: blockId,
                args: {},
            })
            .then((answer) => answer.foreground?.cwd ?? "")
            .catch(() => "");

        const folder = shortPath(running);

        shellTitles.set(blockId, { title: folder, at: Date.now() });

        return folder;
    }

    /**
     * A path that a person can read at a glance: the last three of its parts, and a mark that there were more.
     */
    function shortPath(path: string): string {
        const parts = path.split("/").filter((each) => each !== "");

        if (parts.length === 0) return path;

        const last = parts.slice(-3);

        return last.length < parts.length ? `…/${last.join("/")}` : last.join("/");
    }

    /**
     * A new window in the Pi Pocket session, with one shell in it, named after the conversation that asked for it.
     *
     * The window carries the conversation's name, so that a person looking at Rex sees which conversation each window
     * is for. The block carries the same name: Rex shows both, and a person reads them as one thing. The ledger says
     * which window is the conversation's, because two conversations can carry the same name.
     */
    async function newShell(
        client: RexClient,
        hostKey: string,
        sessionId: string,
        name: string,
        cwd: string,
        taken: ReadonlySet<string>,
        conversation = 0,
    ): Promise<Shell> {
        const label = freeName(taken, name);
        const made = await client.call<{ window_id?: string | null; block_ids?: string[] | null }>("session.new_window", {
            session_id: sessionId,
            window_label: label,
            layout: { block: { flavor: `${TERMINAL_CREATOR}.shell`, label, options: { cwd } } },
        });

        const blockId = made.block_ids?.[0] ?? "";

        if (typeof made.window_id !== "string" || made.window_id === "" || blockId === "") {
            throw web.error(502, "Rex made no terminal for that conversation.");
        }

        rememberBlock(hostKey, sessionId, blockId);

        // The window of a conversation is the first one that it got. A second shell in the same conversation is
        // another window, and the first one stays the one that the conversation comes back to.
        if (conversation !== 0) {
            rememberWindow(hostKey, conversation, {
                session: sessionId,
                window: made.window_id,
                block: blockId,
                title: name,
                folder: cwd,
                panes: [blockId],
            });
        }

        return { windowId: made.window_id, blockId, windowLabel: label, owned: true };
    }

    /**
     * The window that a conversation got, in the windows that the session holds now.
     *
     * The folder of the conversation is the check. A conversation that a person moved to another folder gets a shell in
     * that folder, and a window that Rex no longer holds is gone, so the conversation gets a new one.
     */
    function windowOf(
        hostKey: string,
        conversation: number,
        folder: string,
        windows: readonly RexWindow[],
    ): RexWindow | undefined {
        const found = ledger.get(hostKey)?.conversations.get(String(conversation));

        if (found === undefined) return undefined;

        if (found.folder !== folder) {
            forgetWindow(hostKey, found.block);

            return undefined;
        }

        const window = windows.find((each) => each.window_id === found.window);

        if (window === undefined) forgetWindow(hostKey, found.block);

        return window;
    }

    /**
     * Names the window of a conversation after the conversation again, when the conversation was renamed.
     *
     * A window that a person renamed in Rex keeps that name: the module does not know why it changed, and the
     * conversation did not.
     */
    async function renameWindow(
        client: RexClient,
        hostKey: string,
        conversation: number,
        sessionId: string,
        window: RexWindow,
        title: string,
    ): Promise<void> {
        const found = ledger.get(hostKey)?.conversations.get(String(conversation));

        if (found === undefined || found.title === title) return;

        await client
            .call("session.set_window_label", { session_id: sessionId, window_id: window.window_id, label: title })
            .catch(() => {});

        // The name of the window in the view is the name that the conversation has now.
        window.label = title;

        rememberWindow(hostKey, conversation, { ...found, title });
    }

    /** The blocks of a window, which Rex keeps in the layers that the window splits into. */
    function blocksOf(window: RexWindow): RexBlock[] {
        return (window.layers ?? []).flatMap((layer) => layer.blocks ?? []);
    }

    /** The terminal panes of a window, in the order that Rex holds them. A window can hold an editor beside a shell. */
    function terminalPanes(window: RexWindow): RexBlock[] {
        return blocksOf(window).filter(
            (each) => each.creator_name === TERMINAL_CREATOR && typeof each.block_id === "string" && each.block_id !== "",
        );
    }

    /**
     * Drops panes that Rex no longer holds in a window, so that the ledger holds only panes that are still there.
     *
     * A pane that a person closed in Rex is gone from the window, and keeping it in the ledger would keep it claimed
     * for nothing.
     */
    function prunePanes(hostKey: string, sessionId: string, windowId: string, panes: readonly RexBlock[]): void {
        const held = ownerOf(hostKey, sessionId, windowId);

        if (held === undefined) return;

        const stillThere = new Set(panes.map((each) => each.block_id ?? ""));
        const kept = held.panes.filter((each) => stillThere.has(each));

        if (kept.length === held.panes.length) return;

        held.panes = kept;
        saveLedger();
    }

    /** Whether this module made a block: the ledger still says that it holds it, and has not given it back. */
    function mine(hostKey: string, sessionId: string, blockId: string): boolean {
        return ledger.get(hostKey)?.blocks.get(sessionId)?.has(blockId) === true;
    }

    /** The names that the windows of a session already carry, which a new window's name must not repeat. */
    function takenOf(windows: readonly RexWindow[]): Set<string> {
        return new Set(windows.map((each) => (each.label ?? "").trim()));
    }

    /** The name of a conversation's window in Rex: the conversation's title, which is what a person calls it there. */
    function windowName(sessions: readonly WebSession[], conversation: number): string {
        return (sessions.find((each) => each.id === conversation)?.title ?? "").trim() || POCKET_SESSION;
    }

    /** The folder of a conversation, which is where its shell runs. */
    function folderOf(sessions: readonly WebSession[], conversation: number): string {
        return sessions.find((each) => each.id === conversation)?.cwd ?? homedir();
    }

    /**
     * A name that no window of the session carries yet: the name itself, or the number after it that is free.
     *
     * A person can ask for a second shell in one conversation, and two windows of one name would make the window that
     * a reload comes back to a guess.
     */
    function freeName(taken: ReadonlySet<string>, name: string): string {
        if (!taken.has(name)) return name;

        for (let count = 2; ; count += 1) {
            const candidate = `${name} ${count}`;

            if (!taken.has(candidate)) return candidate;
        }
    }

    /** One host, and the sessions that it holds, or why it could not be asked. */
    async function describe(host: RexHost) {
        const base = { key: host.key, label: host.label, icon: host.icon, endpoint: host.endpoint, local: host.local };

        try {
            const client = await online(host);
            const sessions = await client.sessions();
            const windows = await Promise.all(sessions.map((session) => windowsOf(client, host.key, session.session_id)));

            return {
                ...base,
                online: true,
                address: client.address,
                sessions: sessions.map((session, at) => ({
                    id: session.session_id,
                    label: session.label ?? session.session_id,
                    windows: windows[at],
                })),
            };
        } catch (error) {
            offline(host);

            return { ...base, online: false, address: "", error: error instanceof Error ? error.message : String(error), sessions: [] };
        }
    }

    /**
     * The panes of a session, each with the pane that a page can show there: what the picker lists under the session.
     *
     * One row is one terminal pane, so a window that is split shows one row for each shell in it, not one shell for
     * the window. A window with no terminal, such as one that holds only an editor, is a row with no pane, so that it
     * stays on the list without a tap.
     *
     * Rex shows a session's windows to a connection that is attached to it, so a look attaches, reads, and steps out
     * again, unless a terminal of this module is in that session and needs the connection where it is. A session that
     * Rex will not show is a session with no window: the list is worth more than the one row that failed.
     */
    async function windowsOf(
        client: RexClient,
        hostKey: string,
        sessionId: string,
    ): Promise<Array<{ id: string; label: string; block: string; panes: Array<{ block: string; label: string }> }>> {
        try {
            await client.call("session.attach", { session_id: sessionId });

            const windows = (await view(client, sessionId)).windows ?? [];
            const listed: Array<{ id: string; label: string; block: string; panes: Array<{ block: string; label: string }> }> = [];

            for (const window of windows) {
                const panes = terminalPanes(window);
                const windowLabel = (window.label ?? "").trim();

                if (panes.length === 0) {
                    listed.push({ id: window.window_id, label: windowLabel, block: "", panes: [] });
                    continue;
                }

                const paneRows: Array<{ block: string; label: string }> = [];

                for (const pane of panes) {
                    const block = pane.block_id ?? "";
                    const label = await paneTitleOf(client, hostKey, sessionId, window, pane);
                    paneRows.push({ block, label });
                }

                listed.push({
                    id: window.window_id,
                    label: windowLabel || paneRows[0]!.label,
                    block: paneRows[0]!.block,
                    panes: paneRows,
                });
            }

            if (!held(hostKey, sessionId)) await stepOut(client, sessionId);

            return listed;
        } catch {
            return [];
        }
    }

    /**
     * The label of a pane, which says what runs in it.
     *
     * A pane that this module made carries the label of its block, which a new pane gets from its window. A pane that
     * it only watches carries the name that the program in it gives itself. That is the rule that names a shell that
     * this module did not make, and it is the same rule here.
     */
    async function paneTitleOf(
        client: RexClient,
        hostKey: string,
        sessionId: string,
        window: RexWindow,
        pane: RexBlock,
    ): Promise<string> {
        const block = pane.block_id ?? "";
        const blockLabel = (pane.label ?? "").trim();
        const winLabel = (window.label ?? "").trim();

        if (mine(hostKey, sessionId, block) || renamedBlocks.has(block)) {
            if (blockLabel !== "") return blockLabel;
        } else if (
            blockLabel !== "" &&
            blockLabel !== "shell" &&
            blockLabel !== winLabel &&
            (winLabel === "" || !blockLabel.startsWith(`${winLabel} `))
        ) {
            // Preserve custom block labels set in Rex (from Pi Pocket before a reload, Rex.app, or the Rex CLI).
            return blockLabel;
        }

        if (mine(hostKey, sessionId, block)) return winLabel;

        return await shellTitleOf(client, sessionId, block);
    }

    /** One pane of a window, as the switcher strip shows it. */
    interface PaneRow {
        block: string;
        label: string;
        owned: boolean;
        primary: boolean;
    }

    /**
     * The terminal panes of one window of a session, with the label of each.
     *
     * The connection is asked directly, so the caller attaches first. A window that Rex no longer holds has no panes.
     */
    async function panesOf(
        client: RexClient,
        hostKey: string,
        sessionId: string,
        windowId: string,
    ): Promise<{ windowLabel: string; panes: PaneRow[]; layout: LayoutNode | null; zoomed: string | null }> {
        const windows = (await view(client, sessionId)).windows ?? [];
        const window = windows.find((each) => each.window_id === windowId);

        if (window === undefined) return { windowLabel: "", panes: [], layout: null, zoomed: null };

        const primary = ownerOf(hostKey, sessionId, windowId)?.block ?? "";
        const rows: PaneRow[] = [];

        for (const pane of terminalPanes(window)) {
            const block = pane.block_id ?? "";

            rows.push({
                block,
                label: await paneTitleOf(client, hostKey, sessionId, window, pane),
                owned: mine(hostKey, sessionId, block),
                primary: block === primary,
            });
        }

        const layout = layoutOfWindow(
            window,
            rows.map((each) => each.block),
        );
        const zoomed = typeof window.zoomed_block_id === "string" && window.zoomed_block_id !== "" ? window.zoomed_block_id : null;

        return { windowLabel: (window.label ?? "").trim(), panes: rows, layout, zoomed };
    }

    /**
     * A new pane in a window, to the right of the pane that is shown, in the same folder, running a shell.
     *
     * In Rex both panes show side by side. In the panel one pane shows at a time, so this only splits the window and
     * shows the new pane. The block carries a name that no other pane of the window carries, as a new window does.
     */
    async function newPaneShell(
        client: RexClient,
        hostKey: string,
        sessionId: string,
        anchor: Terminal,
        window: RexWindow,
        cwd: string,
        split: string = "right",
    ): Promise<Shell> {
        const taken = new Set(terminalPanes(window).map((each) => (each.label ?? "").trim()));
        const label = freeName(taken, (window.label ?? "").trim() || anchor.windowLabel || POCKET_SESSION);
        const vertical = split === "below" || split === "above";
        const before = split === "left" || split === "above";
        const made = await client.call<{ block_ids?: string[] | null }>("session.new_split", {
            session_id: sessionId,
            anchor_id: anchor.blockId,
            direction: vertical ? "vertical" : "horizontal",
            side: before ? "before" : "after",
            layout: { block: { flavor: `${TERMINAL_CREATOR}.shell`, label, options: { cwd } } },
            focus: true,
        });
        const blockId = made.block_ids?.[0] ?? "";

        if (blockId === "") throw web.error(502, "Rex made no terminal for that conversation.");

        rememberBlock(hostKey, sessionId, blockId);
        rememberPane(hostKey, sessionId, anchor.windowId, blockId);

        return { windowId: anchor.windowId, blockId, windowLabel: anchor.windowLabel, owned: true };
    }

    /** The terminal that a Rex block belongs to, when this module has one. */
    function terminalOf(hostKey: string, sessionId: string, blockId: string): Terminal | undefined {
        for (const terminal of terminals.values()) {
            if (terminal.hostKey === hostKey && terminal.sessionId === sessionId && terminal.blockId === blockId) return terminal;
        }

        return undefined;
    }

    /** What a Rex server says happened, as far as a terminal cares: program exit or ui.input prompts. */
    function hear(hostEntry: RexHost, event: { type: string; payload?: unknown }): void {
        if (event.type === "ui.input" || event.type === "ui_input") {
            const payload = event.payload as { prompt?: string; message?: string } | undefined;
            const prompt = payload?.prompt ?? payload?.message ?? "Rex needs input";
            if (typeof host?.notice === "function") host.notice("warning", `${hostEntry.label}: ${prompt}`);
            web.send("notice", { id: "", kind: "ui.input", message: `${hostEntry.label}: ${prompt}` });

            return;
        }

        if (event.type !== "session_event") return;

        const envelope = event.payload as { session_id?: string; event?: { type?: string; payload?: unknown } } | undefined;
        const inner = envelope?.event;

        if (inner?.type === "block_owner_changed") {
            const changed = inner.payload as { block_id?: string; owner?: string | null } | undefined;
            const terminal = terminalOf(hostEntry.key, envelope?.session_id ?? "", changed?.block_id ?? "");
            const selfId = terminal?.client.welcome?.client?.id;

            if (terminal !== undefined && selfId !== undefined && changed?.owner !== selfId) {
                terminal.claimed = false;
            }

            return;
        }

        if (inner?.type !== "block_event") return;

        const said = inner.payload as { block_id?: string; name?: string; payload?: { exit_code?: number } } | undefined;
        const terminal = terminalOf(hostEntry.key, envelope?.session_id ?? "", said?.block_id ?? "");

        if (terminal === undefined) return;

        if (said?.name === "child_exited") ended(terminal, typeof said.payload?.exit_code === "number" ? said.payload.exit_code : null);
    }

    /** Claims Rex size ownership (`mode: "take"`) and resizes the block to match this browser's viewport. */
    async function ensureClaimed(terminal: Terminal): Promise<void> {
        if (terminal.claimed || !terminal.alive) return;

        terminal.claimed = true;

        try {
            await terminal.client.call("session.own_block", {
                session_id: terminal.sessionId,
                block_ids: [terminal.blockId],
                mode: "take",
            });
            await terminal.client.call(`${TERMINAL_CREATOR}.resize`, {
                session_id: terminal.sessionId,
                block_id: terminal.blockId,
                args: { columns: terminal.cols, rows: terminal.rows },
            });
        } catch {
            terminal.claimed = false;
        }
    }

    /** Releases Rex size ownership on a watched block so Rex.app can reclaim its viewport size. */
    function releaseClaim(terminal: Terminal): void {
        if (!terminal.claimed || terminal.owned) return;

        terminal.claimed = false;
        void terminal.client
            .call("session.disown_block", { session_id: terminal.sessionId, block_ids: [terminal.blockId] })
            .catch(() => {});
    }

    /** A host's connection ended. The streams on it resume or end by themselves; the list says that it is offline. */
    async function lostHost(host: RexHost): Promise<void> {
        if (rexByKey.get(host.key) !== undefined) rexByKey.delete(host.key);
    }

    function summary(terminal: Terminal) {
        return {
            id: terminal.id,
            conversation: terminal.conversation,
            host: terminal.hostKey,
            hostLabel: terminal.hostLabel,
            session: terminal.sessionId,
            windowLabel: terminal.windowLabel,
            /** Whether this module opened the shell, or only watches the one that Rex already had. */
            owned: terminal.owned,
            /** The name that the terminal shows: the name of the window, or the name that the shell gives itself. */
            shellTitle: displayTitle(terminal),
            block: terminal.blockId,
            cols: terminal.cols,
            rows: terminal.rows,
            alive: terminal.alive,
            exitCode: terminal.exitCode,
            signal: terminal.signal,
            createdAt: terminal.createdAt,
        };
    }

    /**
     * The name that a terminal shows: the name of the window for a shell that this module made, and the name that the
     * shell gives itself for one that it did not.
     */
    function displayTitle(terminal: Terminal): string {
        return terminal.owned ? terminal.windowLabel : terminal.shellTitle;
    }

    /** The current VT replay buffer as a base64 snapshot for a page that just opened or reloaded. */
    function snapshot(terminal: Terminal): Snapshot {
        return {
            seq: terminal.seq,
            cols: terminal.cols,
            rows: terminal.rows,
            data: terminal.replay.length === 0 ? "" : Buffer.concat(terminal.replay).toString("base64"),
        };
    }

    /** Appends filtered VT bytes to the bounded in-memory replay buffer. */
    function appendReplay(terminal: Terminal, chunk: Uint8Array): void {
        if (chunk.length === 0) return;

        terminal.replay.push(chunk);
        terminal.replayBytes += chunk.length;

        while (terminal.replayBytes > MAX_REPLAY_BYTES && terminal.replay.length > 1) {
            const dropped = terminal.replay.shift()!;
            terminal.replayBytes -= dropped.length;
        }
    }

    /** Flushes any coalesced VT bytes to connected browser tabs over SSE. */
    function flushData(terminal: Terminal): void {
        if (terminal.flushTimer !== null) {
            clearTimeout(terminal.flushTimer);
            terminal.flushTimer = null;
        }

        if (terminal.outChunks.length === 0) return;

        const merged = Buffer.concat(terminal.outChunks);
        terminal.outChunks.length = 0;

        terminal.seq += 1;

        web.send("data", {
            id: terminal.id,
            seq: terminal.seq,
            data: merged.toString("base64"),
            title: displayTitle(terminal),
        });
    }

    /** Queues filtered VT bytes for ~16ms coalesced delivery over SSE. */
    function queueData(terminal: Terminal, chunk: Uint8Array): void {
        if (chunk.length === 0) return;

        terminal.outChunks.push(chunk);

        if (terminal.flushTimer === null) {
            terminal.flushTimer = setTimeout(() => flushData(terminal), STREAM_FLUSH_MS);
            terminal.flushTimer.unref?.();
        }
    }

    /** Updates a watched shell's title when the program emits an OSC 0 or OSC 2 title sequence. */
    function scanTitle(terminal: Terminal, chunk: Uint8Array): void {
        // Quick byte check for ESC ] (0x1b 0x5d) before decoding.
        let hasOsc = false;

        for (let i = 0; i < chunk.length - 1; i++) {
            if (chunk[i] === 0x1b && chunk[i + 1] === 0x5d) {
                hasOsc = true;
                break;
            }
        }

        if (!hasOsc) return;

        const text = Buffer.from(chunk).toString("utf8");
        // oxlint-disable-next-line no-control-regex -- a title is the program's bytes, escape sequences and all.
        const matches = text.matchAll(/\u001b\]([02]);([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g);
        let latest = "";

        for (const match of matches) {
            latest = (match[2] ?? "").trim();
        }

        if (latest !== "") {
            if (!terminal.owned) {
                terminal.shellTitle = latest;
                shellTitles.set(terminal.blockId, { title: latest, at: Date.now() });
            }
        }
    }

    /** Detects Rex OSC 7501 status updates (blocked, error, done) and forwards them into Pi Pocket notices. */
    function scanOsc7501(terminal: Terminal, chunk: Uint8Array): void {
        let hasOsc = false;

        for (let i = 0; i < chunk.length - 1; i++) {
            if (chunk[i] === 0x1b && chunk[i + 1] === 0x5d) {
                hasOsc = true;
                break;
            }
        }

        if (!hasOsc) return;

        const text = Buffer.from(chunk).toString("utf8");
        // oxlint-disable-next-line no-control-regex -- the status is the program's bytes, escape sequences and all.
        const matches = text.matchAll(/\u001b\]7501;([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g);

        for (const match of matches) {
            const raw = (match[1] ?? "").trim();
            if (raw === "") continue;

            const parsed = parseOsc7501(raw);
            if (parsed === null) continue;

            const { status, detail } = parsed;
            const label = displayTitle(terminal) || terminal.windowLabel || "Rex terminal";
            const summaryText = detail !== "" ? `${label}: ${detail}` : `${label}: ${status}`;

            web.send("status", { id: terminal.id, block: terminal.blockId, status, message: summaryText });

            if (status === "blocked" || status === "error" || status === "done") {
                const level = status === "error" ? "error" : status === "blocked" ? "warning" : "info";
                const conv = terminal.conversation > 0 ? terminal.conversation : undefined;
                if (typeof host?.notice === "function") host.notice(level, summaryText, conv);
            }
        }
    }

    /** Types text into the block: the same call for a key's text, a paste, and the terminal's own answers. */
    async function type(terminal: Terminal, data: string): Promise<void> {
        if (data === "") return;

        await terminal.client.call("com.superlogical.terminal.write", {
            session_id: terminal.sessionId,
            block_id: terminal.blockId,
            args: { data },
        });
    }

    /** Filters Rex's own stream framing and forwards raw VT bytes to the replay buffer and SSE stream. */
    function feed(terminal: Terminal, bytes: Uint8Array): void {
        const rest = terminal.filter === null ? bytes : terminal.filter.push(bytes);

        if (rest !== null && rest.length > 0) {
            scanTitle(terminal, rest);
            scanOsc7501(terminal, rest);
            appendReplay(terminal, rest);
            queueData(terminal, rest);
        }
    }

    /** Ends a terminal whose program exited, and says so once. */
    function ended(terminal: Terminal, code: number | null): void {
        if (!terminal.alive) return;

        flushData(terminal);

        terminal.alive = false;
        terminal.exitCode = code;
        terminal.signal = null;
        terminal.endedAt = Date.now();

        web.send("exit", { id: terminal.id, code, signal: null });
    }

    /**
     * The terminals that ended long ago, which leave the list.
     *
     * A terminal that ended stays in the list for a while, so that the page that shows the list can say what happened
     * to it. The wait starts when the terminal ends, not when it was made.
     */
    function forgetEnded(): void {
        const now = Date.now();

        for (const [id, terminal] of terminals) {
            if (terminal.endedAt === null || now - terminal.endedAt < KEEP_ENDED_MS) continue;

            terminals.delete(id);
        }
    }

    /** Refreshes a terminal's replay buffer from Rex's current formatted VT state. */
    async function seedFromRex(terminal: Terminal): Promise<void> {
        const painted = await terminal.client.call<{ content?: string }>(`${TERMINAL_CREATOR}.format`, {
            session_id: terminal.sessionId,
            block_id: terminal.blockId,
            args: { format: "vt", extra_cursor: true, extra_palette: true, extra_modes: true, max_bytes: 900_000 },
        });

        const normalized = normalizeVtSnapshot(painted.content ?? "", terminal.rows);
        const seed = Buffer.from(normalized, "utf8");
        terminal.replay = seed.length > 0 ? [seed] : [];
        terminal.replayBytes = seed.length;
    }

    /**
     * Opens a terminal: own the shell in its window, so that the size is this page's, and start streaming its VT bytes.
     *
     * The session is marked as one that this module is making a terminal in before the first await, so that a look at
     * the picker does not step the connection out of it while the terminal is being made.
     */
    async function start(
        host: RexHost,
        sessionId: string,
        shell: Shell,
        conversation: number,
        cols: number,
        rows: number,
    ): Promise<Terminal> {
        return await whileOpening(host.key, sessionId, () => makeTerminal(host, sessionId, shell, conversation, cols, rows));
    }

    /** The terminal that a page opens: the block streamed, and the map that a look at the picker reads. */
    async function makeTerminal(
        host: RexHost,
        sessionId: string,
        shell: Shell,
        conversation: number,
        cols: number,
        rows: number,
    ): Promise<Terminal> {
        const client = await online(host);
        const blockId = shell.blockId;

        // The owner's size is the terminal's size, and its colors are the terminal's colors. A shell that Rex already
        // had keeps the owner that it has, so that a page which looks at one does not take it from Rex.app.
        if (shell.owned) {
            await client.call("session.own_block", { session_id: sessionId, block_ids: [blockId], mode: "request" });
        }

        await client.call(`${TERMINAL_CREATOR}.resize`, {
            session_id: sessionId,
            block_id: blockId,
            args: { columns: cols, rows },
        });

        // A shell that this module did not make has no name of its own that the module knows: the name that the
        // program in it gives itself, or the folder that it runs in.
        const shellTitle = shell.owned ? "" : await shellTitleOf(client, sessionId, blockId);

        const terminal: Terminal = {
            id: randomUUID(),
            conversation,
            hostKey: host.key,
            hostLabel: host.label,
            sessionId,
            windowId: shell.windowId,
            windowLabel: shell.windowLabel,
            blockId,
            owned: shell.owned,
            claimed: shell.owned,
            cols,
            rows,
            createdAt: Date.now(),
            shellTitle,
            alive: true,
            endedAt: null,
            exitCode: null,
            signal: null,
            seq: 0,
            client,
            stream: null,
            filter: null,
            replay: [],
            replayBytes: 0,
            outChunks: [],
            flushTimer: null,
            pending: [],
            seeded: false,
        };

        terminals.set(terminal.id, terminal);

        // The stream starts first, so that nothing printed between the format snapshot and the connection is lost:
        // what arrives before the seed waits in `pending`.
        const stream = await RexStream.open({
            client,
            sessionId,
            blockId,
            onData: (bytes) => {
                if (!terminal.seeded) {
                    terminal.pending.push(bytes);

                    return;
                }

                feed(terminal, bytes);
            },
            onEnd: (reason) => {
                ended(terminal, null);
                web.send("notice", { id: terminal.id, kind: "stream", message: reason });
            },
        });

        terminal.stream = stream;
        terminal.filter = new RexMessageFilter(stream.welcome?.nonce ?? 0n);

        // Seed the replay buffer with the screen that is already there so the browser opens on the live state.
        await seedFromRex(terminal);

        terminal.seeded = true;

        for (const bytes of terminal.pending.splice(0)) feed(terminal, bytes);

        return terminal;
    }

    /**
     * Ends the terminals of a session that is archived: an archived session has nowhere to show a terminal, so a shell
     * that nobody can see does not keep running.
     *
     * The shell is Rex's, so ending it here closes its block rather than giving the block back, and the session that the
     * closed blocks leave empty goes with them: an archived conversation is not a place to come back to. Every shell
     * that this module made as a pane of that window goes with it, even one that no panel is open on: a pane that
     * stays would strand in the window forever.
     */
    async function close(conversation: number): Promise<void> {
        const watched = [...terminals.values()].filter((terminal) => terminal.conversation === conversation);
        const sessions = sessionsOf(watched);
        const byKey = new Map(sessions.map((each) => [`${each.hostKey}\u0000${each.sessionId}`, each]));

        // A conversation that was archived while no panel was open still owns its panes, so they close from the ledger
        // and not only from the terminals that are still open.
        for (const [hostKey] of Array.from(ledger)) {
            const found = ledger.get(hostKey)?.conversations.get(String(conversation));

            if (found === undefined) continue;

            const blocks = [found.block, ...found.panes].filter(
                (each, at, all) => all.indexOf(each) === at && mine(hostKey, found.session, each),
            );

            if (blocks.length === 0) continue;

            const key = `${hostKey}\u0000${found.session}`;
            const heldSession = byKey.get(key);

            if (heldSession !== undefined) {
                for (const block of blocks) {
                    if (!heldSession.blocks.includes(block)) heldSession.blocks.push(block);
                }

                continue;
            }

            const host = (await hostList()).find((each) => each.key === hostKey);

            if (host === undefined) continue;

            try {
                const client = await online(host);
                const session: Watched = { client, hostKey, sessionId: found.session, blocks };

                byKey.set(key, session);
            } catch {
                // A machine that cannot be asked keeps what it has: a shell that cannot be closed is left for the next
                // look, rather than forgotten.
            }
        }

        for (const terminal of watched) unwatch(terminal);

        for (const session of byKey.values()) await letGoOf(session);
    }

    /**
     * Ends a terminal, and says that it ended, because a person asked for it: the page closes the panel and says
     * nothing about it. The block goes back to Rex rather than closing, since its shell keeps running for Rex.app to
     * show.
     *
     * A block that this module did not open is another program's: it is given back to nobody, because it was never
     * this module's. A pane of a window that this module made is given back the same way, and the other panes of the
     * window stay: ending one pane does not close the window.
     */
    function end(terminal: Terminal): void {
        unwatch(terminal);

        if (!terminal.owned) return;

        forgetBlock(terminal.hostKey, terminal.blockId);
        forgetPane(terminal.hostKey, terminal.blockId);

        void terminal.client
            .call("session.disown_block", { session_id: terminal.sessionId, block_ids: [terminal.blockId] })
            .catch(() => {});
    }

    /**
     * Stops watching a terminal: the stream closes, the runner goes, and the page is told that it ended. The block in Rex
     * is another thing, and what becomes of it is the caller's to say.
     */
    function unwatch(terminal: Terminal): void {
        terminals.delete(terminal.id);

        if (terminal.flushTimer !== null) {
            clearTimeout(terminal.flushTimer);
            terminal.flushTimer = null;
        }

        terminal.outChunks.length = 0;
        terminal.stream?.close();
        terminal.stream = null;

        if (terminal.alive) {
            terminal.alive = false;
            terminal.exitCode = null;
            terminal.signal = null;

            web.send("exit", { id: terminal.id, code: null, signal: null });
        }

        releaseClaim(terminal);
    }

    /**
     * Destroys a session that holds no block, and says whether it is gone: this call destroyed it, or Rex no longer had
     * it.
     *
     * A session that cannot be asked is left alone: an empty session in Rex is better than a session that a call which
     * failed cannot tell from one that another program is using. A session that stays is one that the caller steps the
     * connection out of, so that a look at one does not leave the module among the viewers that Rex shows.
     */
    async function destroyIfEmpty(client: RexClient, sessionId: string): Promise<boolean> {
        try {
            await client.call("session.attach", { session_id: sessionId });
        } catch (error) {
            // A session that Rex no longer has is as gone as one that this call destroys.
            return error instanceof RexCallError && error.code === "session_not_found";
        }

        const left = await client
            .call<{ blocks?: Array<{ block_id?: string | null }> | null }>("session.list_blocks", { session_id: sessionId })
            .catch(() => null);

        if (left !== null && (left.blocks ?? []).length === 0) {
            try {
                await client.call("session.destroy", { session_id: sessionId });

                return true;
            } catch (error) {
                return error instanceof RexCallError && error.code === "session_not_found";
            }
        }

        return false;
    }

    /** Steps the connection out of a session that stays, so that a look at one leaves no viewer behind in Rex. */
    async function stepOut(client: RexClient, sessionId: string): Promise<void> {
        await client.call("session.detach", { session_id: sessionId }).catch(() => {});
    }

    /**
     * Ends what no tab is watching: every block that this module opened is closed, and a session that is left with no
     * block goes with it.
     *
     * Rex closes a window by itself when its last block leaves, and it keeps the session: an empty session is the one
     * thing that a tab which has gone leaves behind in Rex. A session that still holds a block is not this module's to
     * end, since that block is a program that a person started in Rex.
     */
    async function letGo(): Promise<void> {
        // The sessions are taken before the watch ends: two terminals can share a session, and it is empty only once
        // both of them have gone.
        const sessions = sessionsOf([...terminals.values()]);

        for (const terminal of Array.from(terminals.values())) unwatch(terminal);

        for (const session of sessions) await letGoOf(session);
    }

    /**
     * The sessions that terminals are in, each with the blocks that this module opened in it, by a machine and a
     * session.
     *
     * A caller closes every block of a session before it asks whether the session is empty: two terminals can share
     * one, and a look that came between their blocks would find a session that is not empty yet. A window that is
     * being let go closes its other own panes as well, even when no terminal holds them: a pane that was made and
     * left with no panel would otherwise stay in the window forever.
     */
    function sessionsOf(watched: readonly Terminal[]): Watched[] {
        const sessions = new Map<string, Watched>();

        for (const terminal of watched) {
            // A block that this module only watched is Rex's, and closing it would end a program that a person put there.
            if (!terminal.owned) continue;

            const key = `${terminal.hostKey}\u0000${terminal.sessionId}`;
            const found = sessions.get(key);

            if (found === undefined) {
                sessions.set(key, {
                    client: terminal.client,
                    hostKey: terminal.hostKey,
                    sessionId: terminal.sessionId,
                    blocks: [terminal.blockId],
                });
            } else if (!found.blocks.includes(terminal.blockId)) {
                found.blocks.push(terminal.blockId);
            }
        }

        for (const terminal of watched) {
            if (!terminal.owned) continue;

            const owner = ownerOf(terminal.hostKey, terminal.sessionId, terminal.windowId);

            if (owner === undefined) continue;

            const entry = sessions.get(`${terminal.hostKey}\u0000${terminal.sessionId}`);

            if (entry === undefined) continue;

            for (const pane of owner.panes) {
                if (entry.blocks.includes(pane) || !mine(terminal.hostKey, terminal.sessionId, pane)) continue;

                entry.blocks.push(pane);
            }
        }

        return [...sessions.values()];
    }

    /**
     * Closes the blocks that this module opened in a session, and destroys the session that they leave empty.
     *
     * One session can hold the terminals of several conversations, so the session may stay while a terminal of
     * another one is still in it. That terminal goes on calling over this connection, and a connection that stepped
     * out of the session would have every one of those calls refused.
     */
    async function letGoOf(session: Watched): Promise<void> {
        for (const blockId of session.blocks) {
            await session.client.call("block.close", { session_id: session.sessionId, block_id: blockId }).catch(() => {});
            forgetBlock(session.hostKey, blockId);
            forgetPane(session.hostKey, blockId);

            // The window of a conversation goes when its shell closes, so that the conversation gets a new one.
            forgetWindow(session.hostKey, blockId);
        }

        if (await destroyIfEmpty(session.client, session.sessionId)) {
            forget(session.hostKey, session.sessionId);

            return;
        }

        if (!held(session.hostKey, session.sessionId)) await stepOut(session.client, session.sessionId);
    }

    /**
     * Ends what a tab that died left in Rex: the blocks that this module opened and that no terminal holds any more,
     * and then the sessions that those blocks leave empty.
     *
     * A tab that goes says goodbye, and letGo ends what it was watching. A tab that dies says nothing, so the module
     * finds its own blocks again the next time that one says hello, and closes the ones that no terminal holds. What it
     * leaves alone is a block that another program opened, and a session that still holds a block: a session is empty
     * only once every block in it has closed.
     */
    async function sweep(): Promise<void> {
        let changed = false;

        for (const host of await hostList()) {
            const sessions = ledger.get(host.key)?.blocks;

            if (sessions === undefined || sessions.size === 0) continue;

            try {
                const client = await online(host);

                for (const [sessionId, blocks] of Array.from(sessions)) {
                    // A session that a terminal of this module is in is not one to clean up: the blocks in it are
                    // being watched.
                    if (held(host.key, sessionId)) continue;

                    // Rex only lets a connection that is attached to a session close a block in it, and answers a
                    // conflict otherwise. The look attaches first, so that the blocks that a dead tab left can close.
                    await client.call("session.attach", { session_id: sessionId }).catch(() => {});

                    for (const blockId of Array.from(blocks)) {
                        if (holds(host.key, blockId)) continue;

                        // A shell that a conversation owns is not an orphan: the person comes back to it, and the
                        // module finds it again by the window that the ledger holds for that conversation. This is
                        // what keeps a shell alive across a restart of Pi Pocket. A pane of that window is the same:
                        // the window still lives, so the pane that this module made is not an orphan either.
                        if (claimed(host.key, blockId)) continue;

                        if (!(await closeForGood(client, sessionId, blockId))) continue;

                        blocks.delete(blockId);
                        forgetPane(host.key, blockId);

                        // The window of a conversation goes when its shell closes, so that the conversation gets a new
                        // one the next time that it asks for a shell.
                        forgetWindow(host.key, blockId);

                        changed = true;
                    }

                    if (blocks.size === 0 && (await destroyIfEmpty(client, sessionId))) {
                        sessions.delete(sessionId);
                        changed = true;

                        continue;
                    }

                    // A session that this module does not hold is not one that it watches, so the look steps out of it.
                    await stepOut(client, sessionId);
                }
            } catch {
                // A machine that cannot be asked keeps what it has: an empty session in Rex is better than a guess about
                // a session that a person may be using.
            }
        }

        if (changed) saveLedger();
    }

    /**
     * Closes a block that this module opened, and says whether there is nothing left to try: it closed, or Rex no
     * longer has it. A block that would not close stays in the ledger, for a later look to try again.
     */
    async function closeForGood(client: RexClient, sessionId: string, blockId: string): Promise<boolean> {
        try {
            await client.call("block.close", { session_id: sessionId, block_id: blockId });

            return true;
        } catch (error) {
            return (
                error instanceof RexCallError &&
                (error.code === "not_found" || error.code === "block_not_found" || error.code === "session_not_found")
            );
        }
    }

    /** Whether this module holds a terminal of the block, whether that terminal is still running or not. */
    function holds(hostKey: string, blockId: string): boolean {
        for (const terminal of terminals.values()) {
            if (terminal.hostKey === hostKey && terminal.blockId === blockId) return true;
        }

        return false;
    }

    /** Whether a conversation owns the block: the shell of a window that the ledger holds for one, or a pane of it. */
    function claimed(hostKey: string, blockId: string): boolean {
        for (const found of ledger.get(hostKey)?.conversations.values() ?? []) {
            if (found.block === blockId || found.panes.includes(blockId)) return true;
        }

        return false;
    }

    /** Whether this module holds a terminal of the session, whether that terminal is still running or not. */
    function held(hostKey: string, sessionId: string): boolean {
        if (opening.has(`${hostKey}\u0000${sessionId}`)) return true;

        for (const terminal of terminals.values()) {
            if (terminal.hostKey === hostKey && terminal.sessionId === sessionId) return true;
        }

        return false;
    }

    /**
     * Runs one step of making a terminal in a session, while a look at the picker leaves the connection where it is.
     *
     * The steps of a terminal are several awaits long, from the attach that reads the session's windows to the call that
     * puts the terminal in the map. A look that landed between two of them would step the connection out of the session
     * under the terminal that is being made, and the next call of that terminal would find the connection gone.
     */
    async function whileOpening<T>(hostKey: string, sessionId: string, run: () => Promise<T>): Promise<T> {
        const key = `${hostKey}\u0000${sessionId}`;

        opening.set(key, (opening.get(key) ?? 0) + 1);

        try {
            return await run();
        } finally {
            const left = (opening.get(key) ?? 1) - 1;

            if (left <= 0) opening.delete(key);
            else opening.set(key, left);
        }
    }

    /** Looks at the ledger, unless it looked a moment ago: a page that reloads is a hello, not a reason to ask again. */
    function look(): void {
        if (Date.now() - sweptAt < SWEEP_EVERY_MS) return;

        sweptAt = Date.now();
        void sweep().catch(() => {});
    }

    /** Waits a moment for a tab to come back before ending what the last one was watching. */
    function waitForTab(): void {
        if (leaving !== null) clearTimeout(leaving);

        leaving = setTimeout(() => {
            leaving = null;
            void letGo();
        }, TAB_GRACE_MS);

        leaving.unref?.();
    }

    /** Ends the terminals of the sessions that this person sees as archived, for an archive that this module did not hear. */
    function closeArchived(sessions: readonly WebSession[]): void {
        for (const session of sessions) {
            if (session.archived) void close(session.id);
        }
    }

    // Pi Pocket sends this after the archive is stored. An older server sends none, and the routes' own check covers it.
    const stop = host?.on?.("session.archived", ({ conversationId, archived }) => {
        if (archived) void close(conversationId);
    });

    if (typeof stop === "function") web.onDispose(stop);

    /** The terminal that a path names, or the 404 that a page cannot tell from a route that is not there. */
    function find(request: WebRequest): Terminal {
        const terminal = terminals.get(request.params.id ?? "");

        if (terminal === undefined) throw web.error(404, "No such terminal");

        return terminal;
    }

    /** A whole number in a range, or the fallback. */
    function size(value: unknown, least: number, most: number, fallback: number): number {
        const number = Math.round(Number(value));

        return Number.isFinite(number) && number >= least && number <= most ? number : fallback;
    }

    /**
     * The session that a request names, on the machine that it names, attached for the length of `run`.
     *
     * Rex shows a session only to a connection that is attached to it. A session that no terminal of this module is
     * in gets the connection back afterwards, so that a call of the picker's leaves no viewer behind in Rex.
     */
    async function onSession<T>(
        request: WebRequest,
        run: (client: RexClient, host: RexHost, sessionId: string) => Promise<T>,
    ): Promise<T> {
        const named = String(request.body.host ?? "");
        const host = named === "" ? await ownHost() : await hostOf(named);
        const sessionId = String(request.body.session ?? "").trim();

        if (sessionId === "") throw web.error(400, "Missing session id.");

        const client = await online(host);

        await client.call("session.attach", { session_id: sessionId });

        try {
            return await run(client, host, sessionId);
        } finally {
            if (!held(host.key, sessionId)) await stepOut(client, sessionId);
        }
    }

    /**
     * A tab of the app says that it is here, and says goodbye when it goes.
     *
     * The module ends what no tab is watching when the last one goes. A reload is a goodbye and a hello, a moment
     * apart, so a hello takes back the goodbye that waits.
     */
    /** Every route and the browser module are locked to the owner: a shell is full host access. */
    const OWNER_ONLY = { access: "owner" } as const;

    web.route("POST", "tabs", (request) => {
        const tab = String(request.body.tab ?? "");

        if (tab !== "") {
            tabs.add(tab);

            if (leaving !== null) {
                clearTimeout(leaving);
                leaving = null;
            }

            // A tab that is here is the first news of a tab that died, whose sessions nothing has closed yet.
            look();
        }

        return { ok: true };
    }, OWNER_ONLY);

    web.route("POST", "tabs/gone", (request) => {
        const tab = String(request.body.tab ?? "");

        if (tab !== "" && tabs.delete(tab) && tabs.size === 0) waitForTab();

        return { ok: true };
    }, OWNER_ONLY);

    // The picker's own call: every machine, with the sessions under it, as Rex shows them.
    web.route("GET", "hosts", async () => ({ hosts: await Promise.all((await hostList()).map((host) => describe(host))) }), OWNER_ONLY);

    web.route("GET", "terminals", (request) => {
        closeArchived(request.sessions());

        // The terminals that ended long ago leave the list when it is read.
        forgetEnded();

        return {
            // Every terminal, with the session that it was opened from: the page that lists them all says whose each one
            // is, so that a person can tell the terminal beside their work from the one that a closed tab left behind.
            terminals: [...terminals.values()].map((each) => ({ ...summary(each), session: each.hostLabel })),
            max: MAX_TERMINALS,
        };
    }, OWNER_ONLY);

    // A machine that the person names, kept where Rex keeps its own list: on this machine's server, so that Rex.app
    // shows it too. Without a server here there is nothing to write it to, and the setting is the way in.
    web.route("POST", "machines", async (request) => {
        const label = String(request.body.label ?? "").trim();
        const endpoint = String(request.body.endpoint ?? "").trim();

        if (label === "" || endpoint === "") throw web.error(400, "A machine needs a name and an address.");

        const local = localHost();

        if (local === null) {
            throw web.error(
                503,
                "This machine has no Rex server to keep the list of machines. Add it in Menu → Extensions → Rex.",
            );
        }

        const client = await online(local);

        await client.call("hosts.put", {
            host: { label, endpoints: [endpoint], icon: "globe", added_from: "Pi Pocket" },
        });

        return { ok: true, label, endpoint };
    }, OWNER_ONLY);

    // Creates either a brand-new Rex session (`newSession: true`) or a new shell window in the Pi Pocket session.
    web.route("POST", "sessions", async (request) => {
        const named = String(request.body.host ?? "");
        const host = named === "" ? await ownHost() : await hostOf(named);
        const label = String(request.body.label ?? "").trim();
        const cwd = String(request.body.cwd ?? "") || homedir();
        const newSession = request.body.newSession === true;

        const client = await online(host);

        if (newSession) {
            const made = await client.call<{
                session_id?: string;
                initial_windows?: Array<{ window_id?: string; block_ids?: string[] | null }>;
            }>("session.create", {
                ...(label !== "" ? { label } : {}),
                initial_windows: [
                    {
                        layout: { block: { flavor: `${TERMINAL_CREATOR}.shell`, options: { cwd } } },
                    },
                ],
            });

            const sessionId = made.session_id ?? "";
            const firstWin = made.initial_windows?.[0];
            let windowId = firstWin?.window_id ?? "";
            let blockId = firstWin?.block_ids?.[0] ?? "";

            if (sessionId === "") throw web.error(502, "Rex created no session.");

            // Some Rex servers or fakes omit `initial_windows` from `session.create`; fall back to creating a window.
            if (blockId === "") {
                await client.call("session.attach", { session_id: sessionId });
                const shell = await newShell(client, host.key, sessionId, label === "" ? "shell" : label, cwd, new Set());
                windowId = shell.windowId;
                blockId = shell.blockId;
            }

            return { host: host.key, session: sessionId, window: windowId, block: blockId, label };
        }

        const sessionId = await pocketSession(host);

        // A session that this page is not a viewer of will not own a block for it.
        await client.call("session.attach", { session_id: sessionId });

        const windows = (await view(client, sessionId)).windows ?? [];
        const shell = await newShell(client, host.key, sessionId, label === "" ? POCKET_SESSION : label, cwd, takenOf(windows));

        return { host: host.key, session: sessionId, window: shell.windowId, block: shell.blockId, label: shell.windowLabel };
    }, OWNER_ONLY);

    /**
     * Says that Rex no longer holds what a person closed from the picker: the terminals that this module watched there
     * stop, and the ledger and the names that the list keeps for those blocks go with them.
     *
     * A window and a session take their blocks with them, so every terminal in one ends rather than only the terminal of
     * the row that was tapped. A conversation whose window a person closed gets a new one the next time that its
     * terminal opens.
     */
    function forgetClosed(
        hostKey: string,
        sessionId: string,
        kind: "session" | "window" | "pane",
        windowId: string,
        blockId: string,
    ): void {
        const closed = new Set<string>();

        for (const terminal of Array.from(terminals.values())) {
            if (terminal.hostKey !== hostKey) continue;
            if (kind === "pane" ? terminal.blockId !== blockId : terminal.sessionId !== sessionId) continue;
            if (kind === "window" && terminal.windowId !== windowId) continue;

            closed.add(terminal.blockId);
            unwatch(terminal);
        }

        const made = ledger.get(hostKey);

        if (kind === "session") {
            for (const block of made?.blocks.get(sessionId) ?? []) closed.add(block);

            forget(hostKey, sessionId);
        } else if (kind === "window") {
            for (const conversation of made?.conversations.values() ?? []) {
                if (conversation.session !== sessionId || conversation.window !== windowId) continue;

                closed.add(conversation.block);

                for (const pane of conversation.panes) closed.add(pane);
            }

            forgetWindowOf(hostKey, sessionId, windowId);
        } else {
            closed.add(blockId);
            forgetClosedPane(hostKey, blockId);
        }

        for (const block of closed) {
            forgetBlock(hostKey, block);
            forgetPane(hostKey, block);
            renamedBlocks.delete(block);
            shellTitles.delete(block);
        }
    }

    // Renames a Rex session, window, or pane (block).
    web.route("POST", "rename", async (request) => {
        const kind = String(request.body.kind ?? "").trim();
        const windowId = String(request.body.window ?? "").trim();
        const blockId = String(request.body.block ?? "").trim();
        const label = String(request.body.label ?? "").trim().slice(0, 128);

        await onSession(request, async (client, host, sessionId) => {
            if (kind === "session") {
                await client.call("session.set_label", { session_id: sessionId, label });
            } else if (kind === "window") {
                if (windowId === "") throw web.error(400, "Missing window id.");
                await client.call("session.set_window_label", { session_id: sessionId, window_id: windowId, label });

                for (const terminal of terminals.values()) {
                    if (terminal.hostKey === host.key && terminal.sessionId === sessionId && terminal.windowId === windowId) {
                        terminal.windowLabel = label || terminal.windowLabel;
                    }
                }
            } else if (kind === "pane") {
                if (blockId === "") throw web.error(400, "Missing pane block id.");
                await client.call("session.set_block_label", { session_id: sessionId, block_id: blockId, label });
                shellTitles.delete(blockId);

                if (label !== "") renamedBlocks.add(blockId);
                else renamedBlocks.delete(blockId);

                for (const terminal of terminals.values()) {
                    if (terminal.hostKey === host.key && terminal.sessionId === sessionId && terminal.blockId === blockId) {
                        if (label !== "") terminal.shellTitle = label;
                    }
                }
            } else {
                throw web.error(400, `Unknown rename kind: ${kind}`);
            }
        });

        return { ok: true, kind, label };
    }, OWNER_ONLY);

    // Closes a Rex session, window, or pane (block) that a person tapped in the picker, which ends the programs in it.
    web.route("POST", "close", async (request) => {
        const kind = String(request.body.kind ?? "").trim();
        const windowId = String(request.body.window ?? "").trim();
        const blockId = String(request.body.block ?? "").trim();

        if (kind !== "session" && kind !== "window" && kind !== "pane") throw web.error(400, `Unknown close kind: ${kind}`);
        if (kind === "window" && windowId === "") throw web.error(400, "Missing window id.");
        if (kind === "pane" && blockId === "") throw web.error(400, "Missing pane block id.");

        await onSession(request, async (client, host, sessionId) => {
            if (kind === "session") await client.call("session.destroy", { session_id: sessionId });
            else if (kind === "window") await client.call("session.close_window", { session_id: sessionId, window_id: windowId });
            else await client.call("block.close", { session_id: sessionId, block_id: blockId });

            // The terminals that this module watched there went with what it closed. The connection steps out of the
            // session afterwards, unless one of them is still in it.
            forgetClosed(host.key, sessionId, kind, windowId, blockId);
        });

        return { ok: true, kind };
    }, OWNER_ONLY);

    web.route("POST", "terminals", async (request) => {
        closeArchived(request.sessions());

        const cols = size(request.body.cols, 20, 400, 80);
        const rows = size(request.body.rows, 5, 200, 24);
        const conversation = Number(request.body.conversation) || 0;

        // A page that names a machine shows a shell on that one, which is what a person picked. A page that names none
        // is this conversation's own terminal, which runs where Pi Pocket runs.
        const named = String(request.body.host ?? "");
        // The bar's New shell: another shell where this one is, rather than the one that is already there.
        const fresh = request.body.new === true;
        // A shell that a person picked on the rail: its session, and the block of the window that they tapped. The
        // shell in it is one that Rex already had.
        const pickedSession = String(request.body.session ?? "").trim();
        const pickedBlock = String(request.body.block ?? "").trim();
        const picked = pickedSession !== "" && pickedBlock !== "";
        const host = named === "" ? await ownHost() : await hostOf(named);
        const client = await online(host);
        let sessionId = picked ? pickedSession : await pocketSession(host);
        let shell: Shell | undefined;

        // A session that this page is not a viewer of will not own a block for it, and a window is no use to a page
        // that cannot see it.
        if (picked) {
            try {
                shell = await whileOpening(host.key, sessionId, async () => {
                    await client.call("session.attach", { session_id: sessionId });

                    return await shellAt(client, host.key, sessionId, pickedBlock);
                });
            } catch {
                // The shell that the person picked is gone: the window closed, or the session went with it. The
                // terminal opens the shell of the conversation instead, and the page forgets the choice.
                shell = undefined;
            }
        }

        if (shell === undefined) {
            sessionId = await pocketSession(host);

            shell = await whileOpening(host.key, sessionId, async () => {
                await client.call("session.attach", { session_id: sessionId });

                return await shellFor(request, host, sessionId, conversation, fresh);
            });
        }

        // A pane that a person chose in the panel is the pane that a fresh open returns to, when it is a pane of the
        // conversation's own window. A choice of another window does not move that window's primary.
        if (picked && shell !== undefined) {
            pickPrimary(host.key, conversation, sessionId, shell.windowId, shell.blockId);
        }

        // One terminal for each shell: a page that reloads finds the one that it left rather than a second stream.
        const existing = [...terminals.values()].find((each) => each.alive && each.hostKey === host.key && each.blockId === shell.blockId);

        if (existing !== undefined) {
            // A window that a conversation renamed carries the new name now, and the bar under the terminal shows it.
            existing.windowLabel = shell.windowLabel;

            if (existing.cols !== cols || existing.rows !== rows) {
                existing.cols = cols;
                existing.rows = rows;
                await existing.client
                    .call(`${TERMINAL_CREATOR}.resize`, {
                        session_id: existing.sessionId,
                        block_id: existing.blockId,
                        args: { columns: cols, rows },
                    })
                    .catch(() => {});
            }

            await seedFromRex(existing).catch(() => {});

            const found = await panesOf(client, host.key, sessionId, shell.windowId).catch(() => ({
                windowLabel: existing.windowLabel,
                panes: [] as PaneRow[],
                layout: null as LayoutNode | null,
                zoomed: null as string | null,
            }));

            return {
                terminal: summary(existing),
                snapshot: snapshot(existing),
                panes: found.panes,
                layout: found.layout,
                zoomed: found.zoomed,
            };
        }

        if ([...terminals.values()].filter((each) => each.alive).length >= MAX_TERMINALS) {
            throw web.error(429, `That is ${MAX_TERMINALS} terminals at once. End one first.`);
        }

        const terminal = await start(host, sessionId, shell, conversation, cols, rows);
        const found = await panesOf(client, host.key, sessionId, shell.windowId).catch(() => ({
            windowLabel: terminal.windowLabel,
            panes: [] as PaneRow[],
            layout: null as LayoutNode | null,
            zoomed: null as string | null,
        }));

        return {
            terminal: summary(terminal),
            snapshot: snapshot(terminal),
            panes: found.panes,
            layout: found.layout,
            zoomed: found.zoomed,
        };
    }, OWNER_ONLY);

    web.route("GET", "terminals/:id", async (request) => {
        const terminal = find(request);

        if (request.query.get("fresh") === "1") {
            await seedFromRex(terminal).catch(() => {});
        }

        return { terminal: summary(terminal), snapshot: snapshot(terminal) };
    }, OWNER_ONLY);

    // The panes of a window, as the switcher strip shows them: one row for each terminal pane, in the order that Rex
    // holds them. In the panel one pane shows at a time, so the strip is the way to another pane of the same window.
    web.route("GET", "terminals/:id/panes", async (request) => {
        const terminal = find(request);

        await terminal.client.call("session.attach", { session_id: terminal.sessionId }).catch(() => {});

        const found = await panesOf(terminal.client, terminal.hostKey, terminal.sessionId, terminal.windowId);

        return {
            session: terminal.sessionId,
            window: terminal.windowId,
            windowLabel: found.windowLabel,
            panes: found.panes,
            layout: found.layout,
            zoomed: found.zoomed,
        };
    }, OWNER_ONLY);

    // A new pane to the right of the pane that is shown, in the same folder, running a shell. In Rex both panes show
    // side by side. In the panel the new pane shows, and the strip shows both.
    web.route("POST", "terminals/:id/panes", async (request) => {
        closeArchived(request.sessions());

        const anchor = find(request);

        if ([...terminals.values()].filter((each) => each.alive).length >= MAX_TERMINALS) {
            throw web.error(429, `That is ${MAX_TERMINALS} terminals at once. End one first.`);
        }

        const client = anchor.client;

        await client.call("session.attach", { session_id: anchor.sessionId });

        const windows = (await view(client, anchor.sessionId)).windows ?? [];
        const window = windows.find((each) => each.window_id === anchor.windowId);

        if (window === undefined || !terminalPanes(window).some((each) => each.block_id === anchor.blockId)) {
            throw web.error(404, "Rex has no such window.");
        }

        const folder = anchor.conversation !== 0 ? folderOf(request.sessions(), anchor.conversation) : homedir();
        const split = typeof request.body.direction === "string" ? request.body.direction : "right";
        const shell = await newPaneShell(client, anchor.hostKey, anchor.sessionId, anchor, window, folder, split);
        const host: RexHost = {
            key: anchor.hostKey,
            label: anchor.hostLabel,
            icon: "",
            endpoint: anchor.hostKey,
            local: false,
        };
        const terminal = await start(host, anchor.sessionId, shell, anchor.conversation, anchor.cols, anchor.rows);
        const found = await panesOf(client, anchor.hostKey, anchor.sessionId, anchor.windowId).catch(() => ({
            windowLabel: anchor.windowLabel,
            panes: [] as PaneRow[],
            layout: null as LayoutNode | null,
            zoomed: null as string | null,
        }));

        return {
            terminal: summary(terminal),
            snapshot: snapshot(terminal),
            panes: found.panes,
            layout: found.layout,
            zoomed: found.zoomed,
        };
    }, OWNER_ONLY);

    // Closes a split pane in Rex and returns the window's remaining panes.
    web.route("DELETE", "terminals/:id/panes/:block", async (request) => {
        const anchor = find(request);
        const blockId = String(request.params.block ?? "").trim();

        if (blockId === "") throw web.error(400, "Missing pane block id.");

        const matching = terminalOf(anchor.hostKey, anchor.sessionId, blockId);
        if (matching !== undefined) unwatch(matching);

        await anchor.client.call("block.close", { session_id: anchor.sessionId, block_id: blockId }).catch(() => {});
        forgetBlock(anchor.hostKey, blockId);
        forgetClosedPane(anchor.hostKey, blockId);

        const found = await panesOf(anchor.client, anchor.hostKey, anchor.sessionId, anchor.windowId).catch(() => ({
            windowLabel: anchor.windowLabel,
            panes: [] as PaneRow[],
            layout: null as LayoutNode | null,
            zoomed: null as string | null,
        }));

        return { ok: true, panes: found.panes, layout: found.layout, zoomed: found.zoomed };
    }, OWNER_ONLY);

    web.route("POST", "terminals/:id/input", async (request) => {
        const terminal = find(request);

        await ensureClaimed(terminal);

        if (typeof request.body.text === "string" && request.body.text !== "") await type(terminal, request.body.text);

        for (const key of Array.isArray(request.body.keys) ? (request.body.keys as unknown[]).slice(0, 32) : []) {
            await terminal.client.call("block.event", {
                session_id: terminal.sessionId,
                block_id: terminal.blockId,
                event: { type: "key", payload: rexKeyOf(key as never) },
            });
        }

        return { ok: true };
    }, OWNER_ONLY);

    web.route("POST", "terminals/:id/paste", async (request) => {
        const terminal = find(request);

        await ensureClaimed(terminal);

        await terminal.client.call("block.event", {
            session_id: terminal.sessionId,
            block_id: terminal.blockId,
            event: { type: "paste", payload: { text: String(request.body.text ?? "") } },
        });

        return { ok: true };
    }, OWNER_ONLY);

    web.route("POST", "terminals/:id/focus", async (request) => {
        const terminal = find(request);
        const inside = request.body.inside === true;

        if (inside) await ensureClaimed(terminal);

        await terminal.client.call("block.event", {
            session_id: terminal.sessionId,
            block_id: terminal.blockId,
            event: { type: "focus", payload: { action: inside ? "in" : "out" } },
        });

        return { ok: true };
    }, OWNER_ONLY);

    /** The clipboard's text, for a program that asked for it: the page read it, and this is the answer to that ask. */
    web.route("POST", "terminals/:id/clipboard", async (request) => {
        const terminal = find(request);
        const selection = typeof request.body.selection === "string" ? request.body.selection : "c";
        const text = typeof request.body.text === "string" ? request.body.text : "";

        await type(terminal, `\u001b]52;${selection};${Buffer.from(text, "utf8").toString("base64")}\u001b\\`);

        return { ok: true };
    }, OWNER_ONLY);

    web.route("POST", "terminals/:id/resize", async (request) => {
        const terminal = find(request);
        const cols = size(request.body.cols, 20, 400, terminal.cols);
        const rows = size(request.body.rows, 5, 200, terminal.rows);

        if (cols !== terminal.cols || rows !== terminal.rows) {
            terminal.cols = cols;
            terminal.rows = rows;

            await terminal.client
                .call(`${TERMINAL_CREATOR}.resize`, {
                    session_id: terminal.sessionId,
                    block_id: terminal.blockId,
                    args: { columns: cols, rows },
                })
                .catch(() => {});
        }

        return { ok: true, cols, rows };
    }, OWNER_ONLY);

    web.route("DELETE", "terminals/:id", (request) => {
        end(find(request));

        return { ok: true };
    }, OWNER_ONLY);

    if (typeof web.command === "function") {
        const activeTerminalFor = (conversationId: number): Terminal | undefined =>
            [...terminals.values()].find((t) => t.alive && t.conversation === conversationId) ??
            [...terminals.values()].find((t) => t.alive);

        web.command("rex-list", {
            description: "List reachable Rex machines, sessions, and terminal panes",
            scope: "global",
            async handler() {
                const listed = await Promise.all((await hostList()).map((h) => describe(h)));
                const lines: string[] = [];

                for (const h of listed) {
                    const err = "error" in h && typeof h.error === "string" ? h.error : "offline";
                    lines.push(`${h.label} (${h.online ? `${h.sessions.length} sessions` : err})`);

                    for (const s of h.sessions) {
                        lines.push(`  - ${s.label} [${s.id}]`);
                        for (const w of s.windows ?? []) lines.push(`      • ${w.label || w.id} (${w.block || "no terminal"})`);
                    }
                }

                return { type: "card", output: lines.length > 0 ? lines.join("\n") : "No Rex servers reachable." };
            },
        });

        web.command("rex-read", {
            description: "Read recent plain-text output from the active Rex terminal",
            scope: "global",
            async handler(_args, ctx) {
                const active = activeTerminalFor(ctx.conversationId);

                if (active === undefined) {
                    return { type: "toast", level: "info", message: "No active Rex terminal to read." };
                }

                const formatted = await active.client.call<{ content?: string }>(`${TERMINAL_CREATOR}.format`, {
                    session_id: active.sessionId,
                    block_id: active.blockId,
                    args: { format: "plain", max_bytes: 32_000 },
                });

                return { type: "card", output: (formatted.content ?? "").trim() || "(empty screen)" };
            },
        });

        web.command("rex-send", {
            description: "Send a command line to the active Rex terminal",
            args: "<command>",
            scope: "global",
            async handler(args, ctx) {
                const active = activeTerminalFor(ctx.conversationId);

                if (active === undefined) {
                    return { type: "toast", level: "info", message: "No active Rex terminal to send to." };
                }

                const text = args.trim();

                if (text === "") {
                    return { type: "toast", level: "warning", message: "Usage: /rex-send <command>" };
                }

                await type(active, `${text}\r`);

                return { type: "toast", level: "info", message: `Sent to ${displayTitle(active) || active.windowLabel}` };
            },
        });
    }

    web.client("rex", OWNER_ONLY);

    web.onDispose(() => {
        if (leaving !== null) clearTimeout(leaving);

        leaving = null;

        for (const terminal of terminals.values()) {
            if (terminal.flushTimer !== null) {
                clearTimeout(terminal.flushTimer);
                terminal.flushTimer = null;
            }

            terminal.stream?.close();
        }

        terminals.clear();

        // A Rex session keeps running without this module, so the connections only stop being watched.
        for (const client of rexByKey.values()) client.close();

        rexByKey.clear();
    });
}

/** The key names that a Rex terminal takes, as `block.event` lists them. */
const KEY_NAMES = new Set(
    (
        "unidentified backquote backslash bracket_left bracket_right comma equal minus period quote semicolon slash " +
        "intl_backslash intl_ro intl_yen alt_left alt_right backspace caps_lock context_menu control_left control_right " +
        "enter meta_left meta_right shift_left shift_right space tab convert kana_mode non_convert delete end help home " +
        "insert page_down page_up arrow_down arrow_left arrow_right arrow_up num_lock escape fn fn_lock print_screen " +
        "scroll_lock pause browser_back browser_favorites browser_forward browser_home browser_refresh browser_search " +
        "browser_stop eject launch_app_1 launch_app_2 launch_mail media_play_pause media_select media_stop " +
        "media_track_next media_track_previous power sleep audio_volume_down audio_volume_mute audio_volume_up wake_up " +
        "copy cut paste " +
        Array.from({ length: 26 }, (_, index) => `key_${String.fromCharCode(97 + index)}`).join(" ") +
        " " +
        Array.from({ length: 10 }, (_, index) => `digit_${index}`).join(" ") +
        " " +
        Array.from({ length: 10 }, (_, index) => `numpad_${index}`).join(" ") +
        " " +
        Array.from({ length: 25 }, (_, index) => `f${index + 1}`).join(" ") +
        " numpad_add numpad_backspace numpad_clear numpad_clear_entry numpad_comma numpad_decimal numpad_divide " +
        "numpad_enter numpad_equal numpad_memory_add numpad_memory_clear numpad_memory_recall numpad_memory_store " +
        "numpad_memory_subtract numpad_multiply numpad_paren_left numpad_paren_right numpad_subtract numpad_separator " +
        "numpad_up numpad_down numpad_right numpad_left numpad_begin numpad_home numpad_end numpad_insert numpad_delete " +
        "numpad_page_up numpad_page_down"
    )
        .split(" ")
        .filter((name) => name !== ""),
);

/** The key that a browser names, as Rex names it: `KeyA` is `key_a`, `PageUp` is `page_up`. */
export function rexKeyName(code: string): string {
    if (KEY_NAMES.has(code)) return code;

    // A function key keeps its number: `F1` is `f1`, not `f_1`.
    if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();

    const named = code
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/([A-Za-z])(\d)/g, "$1_$2")
        .toLowerCase();

    return KEY_NAMES.has(named) ? named : "unidentified";
}

/** The modifiers held, in the order that Rex reads them, or an empty string for none. */
function modsOf(mods: Record<string, boolean | undefined> | undefined): string {
    const held: string[] = [];

    if (mods?.shift === true) held.push("shift");
    if (mods?.ctrl === true) held.push("ctrl");
    if (mods?.alt === true) held.push("alt");
    if (mods?.super === true) held.push("super");

    return held.join("+");
}

/** The code point that a key types without shift, for the bindings that follow the keyboard's layout. */
function unshiftedOf(name: string): number {
    const letter = /^key_([a-z])$/.exec(name);

    if (letter !== null) return letter[1]!.charCodeAt(0);

    const digit = /^digit_(\d)$/.exec(name);

    return digit === null ? 0 : digit[1]!.charCodeAt(0);
}

/** A simplified split tree of terminal blocks in a window, used by the browser to render split panes. */
export type LayoutNode =
    | { type: "leaf"; block: string }
    | { type: "split"; direction: "horizontal" | "vertical"; ratio: number; before: LayoutNode; after: LayoutNode };

/** Builds a simplified split tree from a Rex window's tiled layer layout, filtering to terminal blocks. */
export function layoutOfWindow(window: RexWindow, terminalBlocks: readonly string[]): LayoutNode | null {
    const valid = new Set(terminalBlocks);

    if (valid.size === 0) return null;

    const convert = (node: RexLayoutNode | null | undefined): LayoutNode | null => {
        if (node === null || node === undefined) return null;

        if (typeof node.block_id === "string" && node.block_id !== "") {
            return valid.has(node.block_id) ? { type: "leaf", block: node.block_id } : null;
        }

        if (node.split !== null && node.split !== undefined) {
            const before = convert(node.split.before);
            const after = convert(node.split.after);

            if (before !== null && after !== null) {
                const ratio =
                    typeof node.split.ratio === "number" && node.split.ratio > 0.05 && node.split.ratio < 0.95
                        ? node.split.ratio
                        : 0.5;

                return {
                    type: "split",
                    direction: node.split.direction === "vertical" ? "vertical" : "horizontal",
                    ratio,
                    before,
                    after,
                };
            }

            return before ?? after;
        }

        return null;
    };

    const tiled = (window.layers ?? []).find((each) => each.kind === "tiled") ?? (window.layers ?? [])[0];
    const parsed = convert(tiled?.layout);

    if (parsed !== null) return parsed;

    // Fallback when a Rex server omits `layout`: place terminal blocks side by side evenly.
    let tree: LayoutNode = { type: "leaf", block: terminalBlocks[0]! };

    for (let i = 1; i < terminalBlocks.length; i++) {
        tree = {
            type: "split",
            direction: "horizontal",
            ratio: i / (i + 1),
            before: tree,
            after: { type: "leaf", block: terminalBlocks[i]! },
        };
    }

    return tree;
}

/**
 * Normalizes VT output from `com.superlogical.terminal.format` so cursor placement stays aligned
 * even when Rex's viewport has more rows than the browser's `xterm.js` viewport.
 *
 * Rex's VT formatter pads the viewport with trailing empty `\r\n` lines up to Rex's row count and
 * appends an absolute `CSI <row>;<col>H` cursor position at the end. Writing those trailing empty
 * lines into a shorter browser viewport scrolls the prompt into scrollback and strands the cursor
 * rows below it. Stripping trailing empty rows and positioning the cursor relative to the last
 * content line keeps the cursor on the exact line across any viewport height.
 */
export function normalizeVtSnapshot(content: string, targetRows = 0): string {
    // oxlint-disable-next-line no-control-regex -- a snapshot is escape sequences, so the cursor's is one too.
    const cup = /\u001b\[(\d+);(\d+)H$/.exec(content);

    if (cup === null) return content;

    const cupRow = Number(cup[1]);
    const cupCol = Number(cup[2]);
    const body = content.slice(0, cup.index);
    // oxlint-disable-next-line no-control-regex -- the alternate screen is asked for by one of these sequences.
    const altScreen = /\u001b\[\?(?:47|1047|1049)h/.test(body);
    const lines = body.split("\r\n");

    let trailingEmpty = 0;

    for (let i = lines.length - 1; i >= 0; i--) {
        // oxlint-disable-next-line no-control-regex -- the reset that a screen dump ends its colors with.
        const plain = lines[i]!.replace(/\u001b\[0?m/g, "");
        if (plain === "") trailingEmpty++;
        else break;
    }

    if (!altScreen && trailingEmpty === 0) return content;

    const nonEmptyCount = lines.length - trailingEmpty;

    if (nonEmptyCount === 0) {
        return `\u001b[${cupRow};${cupCol}H`;
    }

    const keepCount = cupRow > nonEmptyCount && cupRow <= lines.length ? cupRow : nonEmptyCount;
    const trimmed = lines.slice(0, keepCount);
    // Alt screen never has scrollback, so `lines.length` is always Rex's exact viewport height and
    // `keepCount - cupRow` is always the exact relative distance up to the cursor row.
    const canMoveUp = altScreen || (targetRows > 0 && lines.length <= targetRows);
    const up = canMoveUp && cupRow < keepCount ? keepCount - cupRow : 0;
    const move = `${up > 0 ? `\u001b[${up}A` : ""}\u001b[${cupCol}G`;

    return `${trimmed.join("\r\n")}${move}`;
}

/** Parses an OSC 7501 payload (`status=blocked;msg=...`, `done`, or JSON) into a normalized status + detail. */
export function parseOsc7501(raw: string): { status: string; detail: string } | null {
    const trimmed = raw.trim();
    if (trimmed === "") return null;

    if (trimmed.startsWith("{")) {
        try {
            const obj = JSON.parse(trimmed) as { status?: string; state?: string; message?: string; detail?: string };
            const status = String(obj.status ?? obj.state ?? "").toLowerCase();
            if (status === "") return null;

            return { status, detail: String(obj.message ?? obj.detail ?? "") };
        } catch {
            return null;
        }
    }

    const parts = trimmed.split(";").map((each) => each.trim()).filter(Boolean);
    let status = "";
    let detail = "";

    for (const part of parts) {
        const eq = part.indexOf("=");
        if (eq < 0) {
            if (status === "") status = part.toLowerCase();
            else if (detail === "") detail = part;
        } else {
            const key = part.slice(0, eq).trim().toLowerCase();
            const val = part.slice(eq + 1).trim();
            if (key === "status" || key === "state") status = val.toLowerCase();
            else if (key === "message" || key === "msg" || key === "detail") detail = val;
        }
    }

    return status === "" ? null : { status, detail };
}

/** A keydown, as the key event that a Rex terminal takes. */
export function rexKeyOf(event: { key?: string; mods?: Record<string, boolean>; utf8?: string }): Record<string, unknown> {
    const name = rexKeyName(String(event.key ?? ""));
    const text = typeof event.utf8 === "string" ? event.utf8 : "";

    return {
        action: "press",
        key: name,
        mods: modsOf(event.mods),
        // A browser does not say which modifiers the layout spent on a character, and Rex accepts an empty list.
        consumed_mods: "",
        text,
        unshifted_codepoint: unshiftedOf(name),
        composing: false,
    };
}
