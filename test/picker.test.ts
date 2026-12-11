/**
 * The sessions page's own rules: which rows a filter keeps, and which icon a machine gets. The rest of the page is
 * markup, which the browser test in `browser.test.ts` runs.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chosen, filtered, iconPathOf, targetKeyOf } from "../extensions/rex/picker.js";

interface Host {
    key: string;
    label: string;
    icon: string;
    endpoint: string;
    local: boolean;
    online: boolean;
    error?: string;
    sessions: Array<{ id: string; label: string; windows?: Array<{ id: string; label: string; block: string }> }>;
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
