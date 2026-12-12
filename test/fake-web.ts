/**
 * Enough of `Web` for a test: it keeps the routes and the browser module's registrations, and records what the module
 * sends to the tabs. The handlers a test calls are the module's own, with the person and sessions that it asks for.
 */
import type { Web } from "../src/_pocket.d.ts";

export interface Sent {
    event: string;
    data: unknown;
}

export interface Session {
    id: number;
    title: string;
    cwd: string;
    archived: boolean;
    updatedAt: number;
}

export interface Call {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    params?: Record<string, string>;
    query?: string;
    sessions?: Session[];
}

export interface FakeWeb {
    web: Web;
    /**
     * Enough of `Host` for a test: the events that the app sends (`host.on`), and `emit` to send one as the app does.
     */
    host: {
        on(event: string, listener: (data: never) => unknown): () => void;
        notice(level: string, message: string, conversationId?: number): void;
    };
    notices: Array<{ level: string; message: string; conversationId?: number }>;
    commands: Map<string, { scope: string; handler: (args: string, ctx: unknown) => Promise<unknown> | unknown }>;
    /** Sends an app event to the module, as Pi Pocket does after the change is stored. */
    emit(event: string, data: unknown): void;
    /** The sessions that `sessions()` gives the module: a test changes it as the app would. */
    sessions: Session[];
    sent: Sent[];
    routes: string[];
    routeAccess: Map<string, string | undefined>;
    clients: string[];
    clientAccess: Map<string, string | undefined>;
    settings: unknown[];
    get disposed(): boolean;
    dispose(): Promise<void>;
    call<T = unknown>(call: Call): Promise<T>;
    /** Waits for an event that the module sends, such as a frame with a word in it. */
    waitFor<T = unknown>(event: string, matches?: (data: T) => boolean, timeoutMs?: number): Promise<T>;
}

const PERSON = { id: "person-1", name: "Test", role: "owner" };

export function fakeWeb(options: { settings?: Record<string, string | number | boolean>; sessions?: Session[] } = {}): FakeWeb {
    const handlers = new Map<string, (request: unknown) => unknown>();
    const sent: Sent[] = [];
    const routes: string[] = [];
    const routeAccess = new Map<string, string | undefined>();
    const clients: string[] = [];
    const clientAccess = new Map<string, string | undefined>();
    const settings: unknown[] = [];
    const notices: Array<{ level: string; message: string; conversationId?: number }> = [];
    const commands = new Map<string, { scope: string; handler: (args: string, ctx: unknown) => Promise<unknown> | unknown }>();
    const dispose: Array<() => unknown> = [];
    const state: { disposed: boolean } = { disposed: false };
    const sessions: Session[] = [...(options.sessions ?? [])];
    const listeners = new Map<string, Set<(data: never) => unknown>>();
    const waiting: Array<{ event: string; matches?: (data: unknown) => boolean; resolve: (data: unknown) => void }> = [];

    const web = {
        api: 2,
        module: "rex",
        route(method: string, path: string, handle: (request: unknown) => unknown, routeOptions?: { access?: string }) {
            routes.push(`${method} ${path}`);
            routeAccess.set(`${method} ${path}`, routeOptions?.access);
            handlers.set(`${method} ${path}`, handle);

            return {
                update() {},
                remove() {
                    handlers.delete(`${method} ${path}`);
                },
            };
        },
        client(entry: string, clientOptions?: { access?: string }) {
            clients.push(entry);
            clientAccess.set(entry, clientOptions?.access);
        },
        command(name: string, spec: { scope: string; handler: (args: string, ctx: unknown) => Promise<unknown> | unknown }) {
            if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || !name.includes("-")) {
                throw new Error(
                    `web.command: ${name}: a name is up to 64 lowercase letters, digits, - and _, starting with a letter, with at least one -`,
                );
            }
            commands.set(name, spec);
        },
        settings(fields: unknown[]) {
            settings.push(...fields);
        },
        setting(name: string) {
            return options.settings?.[name];
        },
        send(event: string, data: unknown) {
            sent.push({ event, data });

            for (const listener of waiting.slice()) {
                if (listener.event !== event) continue;
                if (listener.matches !== undefined && !listener.matches(data)) continue;

                waiting.splice(waiting.indexOf(listener), 1);
                listener.resolve(data);
            }
        },
        error(status: number, message: string) {
            const error = new Error(message) as Error & { status: number };
            error.status = status;

            return error;
        },
        onDispose(run: () => unknown) {
            dispose.push(run);
        },
    } as unknown as Web;

    async function call<T>(request: Call): Promise<T> {
        const handler = handlers.get(`${request.method} ${request.path}`);

        if (handler === undefined) throw new Error(`No route ${request.method} ${request.path} in ${routes.join(", ")}`);

        return (await handler({
            method: request.method,
            params: request.params ?? {},
            query: new URLSearchParams(request.query ?? ""),
            body: request.body ?? {},
            user: PERSON,
            signal: new AbortController().signal,
            sessions: () => sessions,
        })) as T;
    }

    function waitFor<T>(event: string, matches?: (data: T) => boolean, timeoutMs = 10_000): Promise<T> {
        const already = sent.find((each) => each.event === event && (matches === undefined || matches(each.data as T)));

        if (already !== undefined) return Promise.resolve(already.data as T);

        return new Promise<T>((resolve, reject) => {
            const listener: (typeof waiting)[number] = {
                event,
                matches: matches as ((data: unknown) => boolean) | undefined,
                resolve: resolve as (data: unknown) => void,
            };

            waiting.push(listener);

            const timer = setTimeout(() => {
                const index = waiting.indexOf(listener);
                if (index >= 0) waiting.splice(index, 1);
                reject(new Error(`No ${event} in ${timeoutMs} ms`));
            }, timeoutMs);

            const done = listener.resolve;

            listener.resolve = (data: unknown) => {
                clearTimeout(timer);
                done(data);
            };
        });
    }

    const host = {
        on(event: string, listener: (data: never) => unknown) {
            const set = listeners.get(event) ?? new Set();

            set.add(listener);
            listeners.set(event, set);

            return () => set.delete(listener);
        },
        notice(level: string, message: string, conversationId?: number) {
            notices.push({ level, message, conversationId });
        },
    };

    function emit(event: string, data: unknown): void {
        for (const listener of Array.from(listeners.get(event) ?? [])) listener(data as never);
    }

    return {
        web,
        host,
        notices,
        commands,
        emit,
        sessions,
        sent,
        routes,
        routeAccess,
        clients,
        clientAccess,
        settings,
        get disposed() {
            return state.disposed;
        },
        async dispose() {
            state.disposed = true;
            for (const run of dispose.splice(0)) await run();
        },
        call,
        waitFor,
    };
}

/** A raw VT data event as the module sends it over SSE. */
export interface DataEvent {
    id: string;
    seq: number;
    data: string;
    title: string;
}

/** A terminal snapshot returned on open or re-sync. */
export interface SnapshotData {
    seq: number;
    cols: number;
    rows: number;
    data: string;
}

/** Decodes a base64 VT payload from a snapshot or data event into UTF-8 text. */
export function decodeBase64(data: string): string {
    return Buffer.from(data, "base64").toString("utf8");
}
