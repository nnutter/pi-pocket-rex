/**
 * The sessions page's own rules: which rows a filter keeps, and which icon a machine gets. The rest of the page is
 * markup, which the browser test in `browser.test.ts` runs.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chosen, filtered, iconPathOf, showsClosed, targetKeyOf, withoutClosed } from "../extensions/rex/picker.js";

interface Host {
    key: string;
    label: string;
    icon: string;
    endpoint: string;
    local: boolean;
    online: boolean;
    error?: string;
    sessions: Array<{
        id: string;
        label: string;
        windows?: Array<{ id: string; label: string; block: string; panes?: Array<{ block: string; label: string }> }>;
    }>;
}

const work: Host = {
    key: "ws://work",
    label: "work",
    icon: "macbook",
    endpoint: "ws://work",
    local: false,
    online: true,
    sessions: [
        { id: "session:1", label: "calm-pine", windows: [{ id: "window:1", label: "build", block: "block:1" }] },
        { id: "session:2", label: "quiet-meadow" },
    ],
};

const here: Host = {
    key: "/run/rex.sock",
    label: "frame",
    icon: "desktopcomputer",
    endpoint: "/run/rex.sock",
    local: true,
    online: true,
    sessions: [{ id: "session:3", label: "cosmic-brook" }],
};

const gone: Host = {
    key: "ws://gone",
    label: "hermes",
    icon: "server.rack",
    endpoint: "ws://gone",
    local: false,
    online: false,
    error: "it did not answer",
    sessions: [],
};

const hosts: Host[] = [here, work, gone];

describe("the filter", () => {
    test("keeps everything when it is empty", () => {
        expect(filtered(hosts, "")).toHaveLength(3);
        expect(filtered(hosts, "   ")).toHaveLength(3);
    });

    test("keeps the sessions that hold the text, and the machine that holds them", () => {
        const kept = filtered(hosts, "pine");

        expect(kept).toHaveLength(1);
        expect(kept[0]!.label).toBe("work");
        expect(kept[0]!.sessions.map((session: { label: string }) => session.label)).toEqual(["calm-pine"]);
    });

    test("keeps every session of a machine whose own name holds the text", () => {
        const kept = filtered(hosts, "WORK");

        expect(kept).toHaveLength(1);
        expect(kept[0]!.sessions).toHaveLength(2);
    });

    test("keeps a machine that holds the text even when none of its sessions do", () => {
        const kept = filtered(hosts, "hermes");

        expect(kept).toHaveLength(1);
        expect(kept[0]!.online).toBe(false);
    });

    test("keeps the session that holds a window or nested pane with the text", () => {
        const kept = filtered(hosts, "build");

        expect(kept).toHaveLength(1);
        expect(kept[0]!.sessions.map((session: { label: string }) => session.label)).toEqual(["calm-pine"]);

        const withPanes = [
            {
                ...work,
                sessions: [
                    {
                        id: "session:1",
                        label: "calm-pine",
                        windows: [{ id: "window:1", label: "dev", block: "b1", panes: [{ block: "b1", label: "crush ~/Desktop" }] }],
                    },
                ],
            },
        ];
        expect(filtered(withPanes, "crush")).toHaveLength(1);
    });

    test("keeps nothing when nothing holds the text", () => {
        expect(filtered(hosts, "zzz")).toEqual([]);
    });
});

describe("the pick", () => {
    // The storage the page keeps its pick in: a fake `localStorage`, the way a browser has one. `Object.defineProperty`
    // because the page reads `globalThis.localStorage` at the time it asks.
    const store = new Map<string, string>();
    const storage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
    };

    beforeEach(() => {
        store.clear();
        Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    });

    afterEach(() => {
        Reflect.deleteProperty(globalThis, "localStorage");
    });

    /** A surface that belongs to the conversation with this number. */
    function pocket(conversation: number | null) {
        return { conversationId: () => conversation };
    }

    /** A pick: the machine that does the window's, and the window's shell in it, as the picker writes it. */
    const pick = { host: "ws://work", session: "session:2", block: "block:2" };

    /** The pick that a conversation made, written the way the page writes it. */
    function made(conversation: number | null) {
        localStorage.setItem(targetKeyOf(pocket(conversation)), JSON.stringify(pick));
    }

    test("a pick is read by the conversation that made it, and by no other", () => {
        made(7);

        expect(chosen(pocket(7))).toEqual(pick);
        expect(chosen(pocket(12))).toBeNull();
        expect(chosen(pocket(0))).toBeNull();
    });

    test("a pick in one conversation does not move another conversation's pick", () => {
        made(7);
        made(12);

        expect(chosen(pocket(7))).toEqual(pick);
        expect(chosen(pocket(12))).toEqual(pick);

        // One conversation forgets its pick, and the other's is still there.
        localStorage.removeItem(targetKeyOf(pocket(7)));

        expect(chosen(pocket(7))).toBeNull();
        expect(chosen(pocket(12))).toEqual(pick);
    });

    test("a pick is read again after a reload, because it is kept in storage and not in memory", () => {
        made(7);

        // A reload is another read of the same storage, with no surface of its own in between.
        expect(chosen(pocket(7))).toEqual(pick);
        expect(chosen(pocket(7))).toEqual(pick);
    });

    test("the page that belongs to no conversation keeps its own pick, apart from every conversation's", () => {
        made(0);
        made(7);

        expect(chosen(pocket(0))).toEqual(pick);
        expect(chosen(pocket(7))).toEqual(pick);

        localStorage.removeItem(targetKeyOf(pocket(0)));

        expect(chosen(pocket(0))).toBeNull();
        expect(chosen(pocket(7))).toEqual(pick);
    });

    test("a pick that named no conversation is dropped, and not inherited by any surface", () => {
        // The old shared key, as a surface set it before each surface had its own.
        localStorage.setItem("x.rex.target", JSON.stringify(pick));

        // No surface reads it: every surface comes back to its own window, and can pick again.
        expect(chosen(pocket(7))).toBeNull();
        expect(chosen(pocket(0))).toBeNull();
        expect(localStorage.getItem("x.rex.target")).toBeNull();
    });

    test("a surface that names no conversation keeps the number 0's pick", () => {
        made(0);

        expect(chosen({})).toEqual(pick);
        expect(chosen(pocket(null))).toEqual(pick);
    });
});

describe("the icon", () => {
    test("draws the machine that Rex names", () => {
        expect(iconPathOf("macbook")).not.toBe(iconPathOf("server.rack"));
        expect(iconPathOf("server.rack")).toContain("M1.75 1h12.5");
    });

    test("draws a monitor for a name that it does not know", () => {
        expect(iconPathOf("something-new")).toBe(iconPathOf("desktopcomputer"));
        expect(iconPathOf(undefined)).toBe(iconPathOf("desktopcomputer"));
    });
});

describe("the close", () => {
    /** The tree that the picker draws: a session with two windows, and a second session with no window. */
    const tree: Host[] = [
        {
            key: "ws://work",
            label: "work",
            icon: "macbook",
            endpoint: "ws://work",
            local: false,
            online: true,
            sessions: [
                {
                    id: "session:1",
                    label: "calm-pine",
                    windows: [
                        {
                            id: "window:1",
                            label: "build",
                            block: "block:1",
                            panes: [
                                { block: "block:1", label: "build" },
                                { block: "block:2", label: "logs" },
                            ],
                        },
                        { id: "window:2", label: "notes", block: "block:3", panes: [{ block: "block:3", label: "notes" }] },
                    ],
                },
                { id: "session:2", label: "quiet-meadow", windows: [] },
            ],
        },
        here,
    ];

    /** The terminal that a conversation shows: the second pane of the first window. */
    const now = { host: "ws://work", session: "session:1", block: "block:2" };

    test("says whether the terminal shows what a close ended", () => {
        // The pane itself, a window that holds it, and the whole session that it is in.
        expect(showsClosed(now, { host: "ws://work", kind: "pane", session: "session:1", blocks: ["block:2"] })).toBe(true);
        expect(
            showsClosed(now, { host: "ws://work", kind: "window", session: "session:1", window: "window:1", blocks: ["block:1", "block:2"] }),
        ).toBe(true);
        expect(showsClosed(now, { host: "ws://work", kind: "session", session: "session:1" })).toBe(true);

        // A pane of the same window, another session, another machine, and a surface with no pick.
        expect(showsClosed(now, { host: "ws://work", kind: "pane", session: "session:1", blocks: ["block:1"] })).toBe(false);
        expect(showsClosed(now, { host: "ws://work", kind: "session", session: "session:2" })).toBe(false);
        expect(showsClosed(now, { host: "ws://here", kind: "session", session: "session:1" })).toBe(false);
        expect(showsClosed(null, { host: "ws://work", kind: "session", session: "session:1" })).toBe(false);
    });

    test("drops a pane that closed, and makes the pane that is left the one to open", () => {
        const kept = withoutClosed(tree, {
            host: "ws://work",
            kind: "pane",
            session: "session:1",
            block: "block:1",
        }) as Host[];
        const window = kept[0]!.sessions[0]!.windows![0]!;

        expect(window.panes).toEqual([{ block: "block:2", label: "logs" }]);
        expect(window.block).toBe("block:2");

        // The other window, the other session, and the other machine keep what they had.
        expect(kept[0]!.sessions[0]!.windows![1]).toEqual(tree[0]!.sessions[0]!.windows![1]!);
        expect(kept[0]!.sessions[1]).toEqual(tree[0]!.sessions[1]!);
        expect(kept[1]).toEqual(tree[1]!);
    });

    test("drops a pane that closed when it was the last one, so that the window is no longer a tap", () => {
        const kept = withoutClosed(tree, {
            host: "ws://work",
            kind: "pane",
            session: "session:1",
            block: "block:3",
        }) as Host[];
        const window = kept[0]!.sessions[0]!.windows![1]!;

        expect(window.panes).toEqual([]);
        expect(window.block).toBe("");
    });

    test("drops a window that closed, and keeps the session that Rex keeps", () => {
        const kept = withoutClosed(tree, {
            host: "ws://work",
            kind: "window",
            session: "session:1",
            window: "window:1",
        }) as Host[];

        expect(kept[0]!.sessions.map((session) => session.id)).toEqual(["session:1", "session:2"]);
        expect(kept[0]!.sessions[0]!.windows!.map((window) => window.id)).toEqual(["window:2"]);
    });

    test("drops a session that closed, with every window of it", () => {
        const kept = withoutClosed(tree, { host: "ws://work", kind: "session", session: "session:1" }) as Host[];

        expect(kept[0]!.sessions.map((session) => session.id)).toEqual(["session:2"]);
        expect(kept[1]).toEqual(tree[1]!);
    });
});
