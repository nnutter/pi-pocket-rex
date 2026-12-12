// The sessions page: the machines that a person can reach, and the sessions under each, in the form that Rex's own
// picker uses. A machine is a heading with its own icon; a session is the row under it. The filter keeps the rows that
// match, and a machine that will not answer says so where its sessions would be.

/** A session, as a stack of layers; and a new one, as the same stack with a plus. */
export const SESSION_ICON =
    "M7.122.392a1.75 1.75 0 0 1 1.756 0l5.003 2.902c.83.481.83 1.68 0 2.162L8.878 8.358a1.75 1.75 0 0 1-1.756 0L2.119 5.456a1.251 1.251 0 0 1 0-2.162ZM8.125 1.69a.248.248 0 0 0-.25 0l-4.63 2.685 4.63 2.685a.248.248 0 0 0 .25 0l4.63-2.685ZM1.601 7.789a.75.75 0 0 1 1.025-.273l5.249 3.044a.248.248 0 0 0 .25 0l5.249-3.044a.75.75 0 0 1 .752 1.298l-5.248 3.044a1.75 1.75 0 0 1-1.756 0L1.874 8.814A.75.75 0 0 1 1.6 7.789Zm0 3.5a.75.75 0 0 1 1.025-.273l5.249 3.044a.248.248 0 0 0 .25 0l5.249-3.044a.75.75 0 0 1 .752 1.298l-5.248 3.044a1.75 1.75 0 0 1-1.756 0l-5.248-3.044a.75.75 0 0 1-.273-1.025Z";

export const NEW_SESSION_ICON =
    "M7.122.392a1.75 1.75 0 0 1 1.756 0l5.003 2.902c.83.481.83 1.68 0 2.162L8.878 8.358a1.75 1.75 0 0 1-1.756 0L2.119 5.456a1.25 1.25 0 0 1 0-2.162ZM8.125 1.69a.25.25 0 0 0-.25 0L3.244 4.375 7.875 7.06a.25.25 0 0 0 .25 0l4.63-2.685ZM1.602 7.789a.75.75 0 0 1 1.024-.272l5.249 3.044a.749.749 0 1 1-.753 1.296L1.874 8.813a.75.75 0 0 1-.272-1.024m0 3.5a.75.75 0 0 1 1.024-.272l5.249 3.044a.749.749 0 1 1-.753 1.296l-5.248-3.044a.75.75 0 0 1-.272-1.024M11.75 15.25v-2h-2a.75.75 0 0 1 0-1.5h2v-2a.75.75 0 0 1 1.5 0v2h2a.75.75 0 0 1 0 1.5h-2v2a.75.75 0 0 1-1.5 0";

/**
 * Where a surface keeps the machine that a person picked, one key for each conversation, named for the
 * conversation that made the pick. The pick belongs to the conversation that made it, so it sticks there
 * across reloads and never reaches another conversation. The page that belongs to no conversation is number
 * 0, and its key is its own: no conversation's pick reaches it, and its pick reaches no conversation.
 *
 * The old key named no conversation, so every surface shared it: whichever surface wrote last owned it, and
 * a pick made in one conversation followed the person into every other one — a window that Rex no longer held
 * replaced this conversation's own window, and the Terminal button opened what the picker had last touched
 * rather than this conversation's own terminal. It is cleared here, so that it can never be read again: each
 * surface comes back to its own window instead, and a fresh pick sticks to its own conversation again.
 */
export function targetKeyOf(pocket) {
    globalThis.localStorage?.removeItem("x.rex.target");

    const conversation = typeof pocket.conversationId === "function" ? pocket.conversationId() ?? 0 : 0;

    return `x.rex.target:${conversation}`;
}

export function chosen(pocket) {
    try {
        return JSON.parse(globalThis.localStorage?.getItem(targetKeyOf(pocket)) ?? "null");
    } catch {
        return null;
    }
}

/** The icons that Rex names for a host, drawn as 16 by 16 paths. Anything else gets the monitor. */
const ICONS = {
    desktopcomputer:
        "M1.75 2h12.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 14.25 13H9v1.5h2.25a.75.75 0 0 1 0 1.5H4.75a.75.75 0 0 1 0-1.5H7V13H1.75A1.75 1.75 0 0 1 0 11.25v-7.5C0 2.784.784 2 1.75 2Zm0 1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z",
    macbook:
        "M2 3.75C2 2.784 2.784 2 3.75 2h8.5c.966 0 1.75.784 1.75 1.75v6.5h.75a.75.75 0 0 1 0 1.5H1.25a.75.75 0 0 1 0-1.5H2Zm1.5 0v6.5h9V3.75a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Z",
    macstudio:
        "M1.75 4h12.5c.966 0 1.75.784 1.75 1.75v4.5A1.75 1.75 0 0 1 14.25 12H1.75A1.75 1.75 0 0 1 0 10.25v-4.5C0 4.784.784 4 1.75 4Zm0 1.5a.25.25 0 0 0-.25.25v4.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-4.5a.25.25 0 0 0-.25-.25ZM4 9.25a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 0 1.5h-.5A.75.75 0 0 1 4 9.25Z",
    "server.rack":
        "M1.75 1h12.5c.966 0 1.75.784 1.75 1.75v2.5A1.75 1.75 0 0 1 14.25 7H1.75A1.75 1.75 0 0 1 0 5.25v-2.5C0 1.784.784 1 1.75 1Zm0 1.5a.25.25 0 0 0-.25.25v2.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-2.5a.25.25 0 0 0-.25-.25ZM1.75 9h12.5c.966 0 1.75.784 1.75 1.75v2.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25v-2.5C0 9.784.784 9 1.75 9Zm0 1.5a.25.25 0 0 0-.25.25v2.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-2.5a.25.25 0 0 0-.25-.25ZM3 12.25a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 0 1.5h-.5a.75.75 0 0 1-.75-.75Z",
    globe: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM5.78 8.75a9.64 9.64 0 0 0 1.363 4.177c.255.426.542.832.857 1.215.245-.296.551-.705.857-1.215A9.64 9.64 0 0 0 10.22 8.75Zm4.44-1.5a9.64 9.64 0 0 0-1.363-4.177c-.307-.51-.612-.919-.857-1.215a9.927 9.927 0 0 0-.857 1.215A9.64 9.64 0 0 0 5.78 7.25Zm-5.944 1.5H1.543a6.507 6.507 0 0 0 4.666 5.5c-.123-.181-.24-.365-.352-.552-.715-1.192-1.437-2.874-1.581-4.948Zm-2.733-1.5h2.733c.144-2.074.866-3.756 1.58-4.948.12-.197.237-.381.353-.552a6.507 6.507 0 0 0-4.666 5.5Zm10.181 1.5c-.144 2.074-.866 3.756-1.58 4.948-.12.197-.237.381-.353.552a6.507 6.507 0 0 0 4.666-5.5Zm2.733-1.5a6.507 6.507 0 0 0-4.666-5.5c.123.181.24.365.353.552.714 1.192 1.436 2.874 1.58 4.948Z",
};

/**
 * One of this page's own icons, drawn here rather than by the app's `Icon`.
 *
 * `Icon` is a 24 by 24 stroke, and every path on this page is a 16 by 16 fill: the app's would draw one at two thirds of
 * its size, off its own corner, and as an outline.
 */
export function Mark({ pocket, path, size = 16 }) {
    return pocket.html`<svg
        class="gt-mark"
        width=${size}
        height=${size}
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
        focusable="false"
    >
        <path d=${path} />
    </svg>`;
}

/** The tick of the session that the terminal shows, as a 16 by 16 path. */
const TICK = "M13.78 4.22a.75.75 0 0 1 0 1.06l-6.5 6.5a.75.75 0 0 1-1.06 0L3.22 8.78a.75.75 0 1 1 1.06-1.06l2.47 2.47 5.97-5.97a.75.75 0 0 1 1.06 0Z";

/** The path for a host's icon: Rex's own name for it, or the monitor when this page does not know the name. */
export function iconPathOf(name) {
    return ICONS[name] ?? ICONS.desktopcomputer;
}

/**
 * The hosts, sessions, and windows that match a filter, as Rex filters them: a session shows when its name, the name of
 * one of its windows, or its machine's name holds the text, and a machine shows when it or any session under it does.
 */
export function filtered(hosts, query) {
    const wanted = query.trim().toLowerCase();

    if (wanted === "") return hosts;

    const holds = (text) => String(text ?? "").toLowerCase().includes(wanted);
    const holdsPane = (window) => (window.panes ?? []).some((pane) => holds(pane.label));
    const holdsWindow = (session) => (session.windows ?? []).some((window) => holds(window.label) || holdsPane(window));

    return hosts
        .map((host) => {
            const machine = holds(host.label);

            return {
                ...host,
                sessions: machine ? host.sessions : host.sessions.filter((session) => holds(session.label) || holdsWindow(session)),
                kept: machine || host.sessions.some((session) => holds(session.label) || holdsWindow(session)),
            };
        })
        .filter((host) => host.kept);
}

/** What a machine's heading says about it under its name. */
function stateOf(host) {
    if (!host.online) return host.error ?? "Not answering";

    const count = host.sessions.length;

    return count === 1 ? "1 session" : `${count} sessions`;
}

/**
 * Whether a surface's terminal shows what a close ended: the same machine and session, and the pane that closed or one
 * of the panes of a window that closed.
 */
export function showsClosed(now, closed) {
    if (now === null || now.host !== closed.host) return false;
    if (closed.kind === "session") return now.session === closed.session;

    return now.session === closed.session && (closed.blocks ?? []).includes(now.block);
}

/**
 * The hosts without the row that a close ended, as the list draws itself before the reading that follows lands.
 *
 * A session stays when its last window closes, because Rex keeps the session and the reading is what settles it. A
 * window that loses its last pane has nothing left to open, so its row stops being a tap until the reading says what
 * Rex holds there now.
 */
export function withoutClosed(hosts, closed) {
    return hosts.map((host) => {
        if (host.key !== closed.host) return host;

        if (closed.kind === "session") {
            return { ...host, sessions: host.sessions.filter((session) => session.id !== closed.session) };
        }

        return {
            ...host,
            sessions: host.sessions.map((session) => {
                if (session.id !== closed.session) return session;

                if (closed.kind === "window") {
                    return { ...session, windows: (session.windows ?? []).filter((window) => window.id !== closed.window) };
                }

                return {
                    ...session,
                    windows: (session.windows ?? []).map((window) => {
                        const left = (window.panes ?? []).filter((pane) => pane.block !== closed.block);

                        return { ...window, block: left[0]?.block ?? "", panes: left };
                    }),
                };
            }),
        };
    });
}

/** Pencil icon for inline rename of a session, window, or pane. */
const PENCIL =
    "M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm.176 4.823L9.75 4.81l-6.286 6.287a.253.253 0 0 0-.064.108l-.558 1.953 1.953-.558a.253.253 0 0 0 .108-.064Zm1.238-3.763a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354Z";

const RenameRow = ({ pocket, value, onChange, onSave, onCancel, saving }) => {
    const { html } = pocket;

    return html`<div class="gt-rename-row" onClick=${(event) => event.stopPropagation()}>
        <input
            class="gt-filter-box gt-rename-input"
            type="text"
            value=${value}
            aria-label="New name"
            autoFocus
            onInput=${(event) => onChange(event.currentTarget.value)}
            onKeyDown=${(event) => {
                if (event.key === "Enter" && !saving) onSave();
                if (event.key === "Escape") onCancel();
            }}
        />
        <button class="button small" disabled=${saving} onClick=${onSave}>${saving ? "…" : "Save"}</button>
        <button class="button small muted" disabled=${saving} onClick=${onCancel}>Cancel</button>
    </div>`;
};

/**
 * The question that a close asks first: a tap on a row is a small thing, and closing a window or a session ends every
 * program in it. The cross arms the row, and this row says what the second tap would end.
 */
const CloseRow = ({ pocket, what, onClose, onCancel, closing }) => {
    const { html } = pocket;

    return html`<div class="gt-close-row" onClick=${(event) => event.stopPropagation()}>
        <span class="gt-close-ask">Close ${what}?</span>
        <button class="button small gt-close-go" disabled=${closing} onClick=${onClose}>${closing ? "…" : "Close"}</button>
        <button class="button small muted" disabled=${closing} onClick=${onCancel}>Cancel</button>
    </div>`;
};

const Machine = ({ pocket, host, onOpen, here, openSession, openWindow, renaming, onStartRename, onRenameChange, onSaveRename, onCancelRename, savingRename, closing, onStartClose, onCancelClose, onCloseNow, closingNow }) => {
    const { html } = pocket;

    const isEditing = (kind, id) =>
        renaming !== null && renaming.host === host.key && renaming.kind === kind && renaming.targetId === id;

    const isClosing = (kind, id) =>
        closing !== null && closing.host === host.key && closing.kind === kind && closing.targetId === id;

    const editBtn = (kind, targetId, payload, currentLabel) =>
        html`<button
            class="gt-edit-btn"
            title=${`Rename ${kind}`}
            aria-label=${`Rename ${kind}`}
            onClick=${(event) => {
                event.stopPropagation();
                onStartRename({ host: host.key, kind, targetId, ...payload, label: currentLabel ?? "" });
            }}
        >
            <${Mark} pocket=${pocket} path=${PENCIL} size=${12} />
        </button>`;

    const closeBtn = (kind, targetId, payload, currentLabel) =>
        html`<button
            class="gt-edit-btn gt-close-btn"
            title=${`Close ${kind}`}
            aria-label=${`Close ${kind}${currentLabel === "" ? "" : ` ${currentLabel}`}`}
            onClick=${(event) => {
                event.stopPropagation();
                onStartClose({ host: host.key, kind, targetId, ...payload, label: currentLabel ?? "" });
            }}
        >
            ×
        </button>`;

    const closeRow = (what) =>
        html`<${CloseRow}
            pocket=${pocket}
            what=${what}
            onClose=${onCloseNow}
            onCancel=${onCancelClose}
            closing=${closingNow}
        />`;

    return html`<li class="gt-machine">
        <div class="gt-machine-head">
            <span class="gt-machine-icon">
                <${Mark} pocket=${pocket} path=${iconPathOf(host.icon)} />
            </span>
            <span class="gt-session-tick" aria-hidden="true">
                ${here ? html`<${Mark} pocket=${pocket} path=${TICK} size=${14} />` : null}
            </span>
            <span class="gt-machine-name">${host.label}</span>
            ${host.local ? html`<span class="gt-machine-tag">this machine</span>` : null}
            <span class="gt-machine-state small ${host.online ? "muted" : "gt-warn"}" title=${host.endpoint}>
                ${stateOf(host)}
            </span>
        </div>
        ${host.sessions.length === 0
            ? host.online
                ? html`<div class="gt-session-line muted small">No session on this machine.</div>`
                : null
            : html`<ul class="gt-sessions">
                  ${host.sessions.map(
                      (session) => html`<li key=${session.id}>
                          ${isEditing("session", session.id)
                              ? html`<${RenameRow}
                                    pocket=${pocket}
                                    value=${renaming.label}
                                    onChange=${onRenameChange}
                                    onSave=${onSaveRename}
                                    onCancel=${onCancelRename}
                                    saving=${savingRename}
                                />`
                              : isClosing("session", session.id)
                                ? closeRow(`session "${session.label}"`)
                                : html`<div class="gt-row-wrap">
                                      <button
                                          class="gt-session ${openSession(host, session) ? "is-picked" : ""}"
                                          onClick=${() => onOpen(host)}
                                      >
                                          <span class="gt-session-tick" aria-hidden="true">
                                              ${openSession(host, session)
                                                  ? html`<${Mark} pocket=${pocket} path=${TICK} size=${14} />`
                                                  : null}
                                          </span>
                                          <span class="gt-session-name">${session.label}</span>
                                      </button>
                                      ${editBtn("session", session.id, { session: session.id }, session.label)}
                                      ${closeBtn("session", session.id, { session: session.id }, session.label)}
                                  </div>`}
                          ${(session.windows ?? []).length === 0
                              ? null
                              : html`<ul class="gt-windows">
                                    ${(session.windows ?? []).map((window) => {
                                        const panes = Array.isArray(window.panes) ? window.panes : [];
                                        const hasMultiPanes = panes.length > 0;

                                        return html`<li key=${window.id || window.block}>
                                            ${isEditing("window", window.id)
                                                ? html`<${RenameRow}
                                                      pocket=${pocket}
                                                      value=${renaming.label}
                                                      onChange=${onRenameChange}
                                                      onSave=${onSaveRename}
                                                      onCancel=${onCancelRename}
                                                      saving=${savingRename}
                                                  />`
                                                : isClosing("window", window.id)
                                                  ? closeRow(`window "${window.label === "" ? "Window" : window.label}"`)
                                                  : html`<div class="gt-row-wrap">
                                                      <button
                                                          class="gt-window ${!hasMultiPanes && openWindow(host, window) ? "is-picked" : ""}"
                                                          disabled=${window.block === ""}
                                                          title=${window.block === "" ? "This window holds no terminal" : window.id}
                                                          onClick=${() => onOpen(host, { session: session.id, block: window.block })}
                                                      >
                                                          <span class="gt-window-tick" aria-hidden="true">
                                                              ${!hasMultiPanes && openWindow(host, window)
                                                                  ? html`<${Mark} pocket=${pocket} path=${TICK} size=${12} />`
                                                                  : null}
                                                          </span>
                                                          <span class="gt-window-name">${window.label === "" ? "Window" : window.label}</span>
                                                          ${panes.length > 1
                                                              ? html`<span class="gt-window-count">${panes.length} panes</span>`
                                                              : null}
                                                      </button>
                                                      ${window.id
                                                          ? editBtn("window", window.id, { session: session.id, window: window.id }, window.label)
                                                          : null}
                                                      ${window.id
                                                          ? closeBtn(
                                                                "window",
                                                                window.id,
                                                                {
                                                                    session: session.id,
                                                                    window: window.id,
                                                                    blocks: panes.map((pane) => pane.block),
                                                                },
                                                                window.label,
                                                            )
                                                          : null}
                                                  </div>`}
                                            ${hasMultiPanes
                                                ? html`<ul class="gt-pane-rows">
                                                      ${panes.map(
                                                          (pane) => html`<li key=${pane.block}>
                                                              ${isEditing("pane", pane.block)
                                                                  ? html`<${RenameRow}
                                                                        pocket=${pocket}
                                                                        value=${renaming.label}
                                                                        onChange=${onRenameChange}
                                                                        onSave=${onSaveRename}
                                                                        onCancel=${onCancelRename}
                                                                        saving=${savingRename}
                                                                    />`
                                                                  : isClosing("pane", pane.block)
                                                                    ? closeRow(`pane "${pane.label === "" ? "Pane" : pane.label}"`)
                                                                    : html`<div class="gt-row-wrap">
                                                                          <button
                                                                              class="gt-pane-row ${openWindow(host, pane) ? "is-picked" : ""}"
                                                                              disabled=${pane.block === ""}
                                                                              title=${pane.block}
                                                                              onClick=${() =>
                                                                                  onOpen(host, { session: session.id, block: pane.block })}
                                                                          >
                                                                              <span class="gt-window-tick" aria-hidden="true">
                                                                                  ${openWindow(host, pane)
                                                                                      ? html`<${Mark} pocket=${pocket} path=${TICK} size=${12} />`
                                                                                      : null}
                                                                              </span>
                                                                              <span class="gt-window-name">${pane.label === "" ? "Pane" : pane.label}</span>
                                                                          </button>
                                                                          ${pane.block
                                                                              ? editBtn(
                                                                                    "pane",
                                                                                    pane.block,
                                                                                    { session: session.id, block: pane.block },
                                                                                    pane.label,
                                                                                )
                                                                              : null}
                                                                          ${pane.block
                                                                              ? closeBtn(
                                                                                    "pane",
                                                                                    pane.block,
                                                                                    {
                                                                                        session: session.id,
                                                                                        block: pane.block,
                                                                                        blocks: [pane.block],
                                                                                    },
                                                                                    pane.label,
                                                                                )
                                                                              : null}
                                                                      </div>`}
                                                          </li>`,
                                                      )}
                                                  </ul>`
                                                : null}
                                        </li>`;
                                    })}
                                </ul>`}
                      </li>`,
                  )}
              </ul>`}
    </li>`;
};

/**
 * The page: every machine that the module can reach, and the sessions under each. It reads again every few seconds,
 * because a session that a person opens on their laptop should show on their phone without a reload.
 *
 * A row under a machine says what Rex holds there. A tap on any of them opens this conversation's own terminal on that
 * machine, since the terminal that Pi Pocket shows is always the one in the Pi Pocket session.
 */
export function PickerPage({ pocket, onOpen, onOpenOwn, onClosing, onClosed }) {
    const { html, useEffect, useRef, useState } = pocket;

    const [listing, setListing] = useState(null);
    const [error, setError] = useState(null);
    const [query, setQuery] = useState("");
    const [creating, setCreating] = useState(false);
    const [creatingSession, setCreatingSession] = useState(false);
    const [sessionName, setSessionName] = useState("");
    const [adding, setAdding] = useState(false);
    const [name, setName] = useState("");
    const [address, setAddress] = useState("");
    const [saving, setSaving] = useState(false);
    const [renaming, setRenaming] = useState(null);
    const [savingRename, setSavingRename] = useState(false);
    const [closing, setClosing] = useState(null);
    const [closingNow, setClosingNow] = useState(false);
    // The page draws itself again after each reading, and a reading that lands after the page went must not do that.
    const showing = useRef(true);

    const read = async () => {
        try {
            const answer = await pocket.api("hosts");

            if (!showing.current) return;

            setListing(answer.hosts ?? []);
            setError(null);
        } catch (failure) {
            if (showing.current) setError(failure.message);
        }
    };

    useEffect(() => {
        showing.current = true;
        void read();

        const timer = setInterval(() => void read(), 5000);

        return () => {
            showing.current = false;
            clearInterval(timer);
        };
    }, []);

    // Starts a brand-new Rex session with an initial shell window.
    const createSession = async () => {
        setCreating(true);

        try {
            const made = await pocket.api(
                "sessions",
                { newSession: true, label: sessionName.trim() },
                { method: "POST" },
            );

            setCreatingSession(false);
            setSessionName("");
            setError(null);
            onOpen({ key: made.host }, { session: made.session, block: made.block });
        } catch (failure) {
            setError(failure.message);
        } finally {
            setCreating(false);
        }
    };

    // Rex's own picker ends with a row that starts a session, and this one starts a shell in the Pi Pocket session on
    // the machine that Pi Pocket runs on: the one a person is already using.
    const create = async () => {
        setCreating(true);

        try {
            const made = await pocket.api("sessions", {}, { method: "POST" });

            setError(null);
            onOpen({ key: made.host }, { session: made.session, block: made.block });
        } catch (failure) {
            setError(failure.message);
        } finally {
            setCreating(false);
        }
    };

    /**
     * Ends the row that a person armed. A surface that shows it hears first, so that the end of the shell that it shows
     * does not close the surface under the picker, and hears again when the row is gone.
     */
    const closeNow = async () => {
        if (closing === null) return;
        setClosingNow(true);

        try {
            const target = closing;

            onClosing?.(target);

            await pocket.api(
                "close",
                {
                    host: target.host,
                    kind: target.kind,
                    session: target.session,
                    window: target.window,
                    block: target.block,
                },
                { method: "POST" },
            );

            setClosing(null);
            setError(null);
            setListing((prev) => (prev === null ? null : withoutClosed(prev, target)));

            // The pick of a terminal that showed what was closed is the closed row: it goes, so that the terminal
            // opens this conversation's own window instead of a shell that Rex no longer has.
            if (showsClosed(chosen(pocket), target)) globalThis.localStorage?.removeItem(targetKeyOf(pocket));

            onClosed?.(target);

            await read();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setClosingNow(false);
        }
    };

    const saveRename = async () => {
        if (renaming === null) return;
        setSavingRename(true);

        try {
            await pocket.api(
                "rename",
                {
                    host: renaming.host,
                    kind: renaming.kind,
                    session: renaming.session,
                    window: renaming.window,
                    block: renaming.block,
                    label: renaming.label,
                },
                { method: "POST" },
            );

            const target = renaming;
            setRenaming(null);
            setError(null);

            // Optimistically update the displayed name right away before the fresh GET /hosts lands.
            setListing((prev) =>
                prev === null
                    ? null
                    : prev.map((host) => {
                          if (host.key !== target.host) return host;

                          return {
                              ...host,
                              sessions: host.sessions.map((session) => {
                                  if (session.id !== target.session) return session;
                                  if (target.kind === "session") return { ...session, label: target.label || session.label };

                                  return {
                                      ...session,
                                      windows: (session.windows ?? []).map((win) => {
                                          if (target.kind === "window" && win.id === target.window) {
                                              return { ...win, label: target.label || win.label };
                                          }
                                          if (target.kind === "pane") {
                                              return {
                                                  ...win,
                                                  panes: (win.panes ?? []).map((p) =>
                                                      p.block === target.block ? { ...p, label: target.label || p.label } : p,
                                                  ),
                                              };
                                          }

                                          return win;
                                      }),
                                  };
                              }),
                          };
                      }),
            );

            await read();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSavingRename(false);
        }
    };

    // The other row that Rex's picker has: a machine that is not in any list yet, written where Rex keeps its own.
    const add = async () => {
        setSaving(true);

        try {
            await pocket.api("machines", { label: name, endpoint: address }, { method: "POST" });

            setAdding(false);
            setName("");
            setAddress("");
            setError(null);
            await read();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    };

    // What the terminal shows now: the machine, and the window of it when a person picked one rather than leaving the
    // terminal on this conversation's own. A tick says which one a person already has open.
    const now = chosen(pocket);
    const mine = typeof pocket.conversationId === "function" ? pocket.conversationId() : null;
    const here = (host) => now !== null && now.host === host.key;
    const openSession = (host, session) => now !== null && now.host === host.key && now.session === session.id && !now.block;
    const openWindow = (host, window) =>
        now !== null && now.host === host.key && typeof now.block === "string" && now.block !== "" && now.block === window.block;

    const hosted = filtered(listing ?? [], query);
    const machines = hosted.length;
    const sessions = hosted.reduce((total, host) => total + host.sessions.length, 0);

    return html`<div class="gt-list">
        <div class="gt-filter">
            <${Mark}
                pocket=${pocket}
                path="M0 7.5a7.5 7.5 0 1 1 13.307 4.747l2.473 2.473a.749.749 0 1 1-1.06 1.06l-2.473-2.473A7.5 7.5 0 0 1 0 7.5Zm7.5-6a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z"
            />
            <input
                class="gt-filter-box"
                type="search"
                placeholder="Filter…"
                value=${query}
                onInput=${(event) => setQuery(event.currentTarget.value)}
            />
        </div>
        <div class="gt-list-head">
            <span class="small muted">
                ${machines === 0 ? "No machine" : machines === 1 ? "1 machine" : `${machines} machines`}, ${sessions === 1
                    ? "1 session"
                    : `${sessions} sessions`}
            </span>
            <button class="button small" onClick=${() => void read()}>Refresh</button>
        </div>
        ${error ? html`<div class="error-box">${error}</div>` : null}
        ${listing === null && error === null ? html`<${pocket.Loader} />` : null}
        ${mine !== null
            ? html`<ul class="gt-list-rows gt-own">
                  <li>
                      <button class="gt-session ${now === null ? "is-picked" : ""}" onClick=${() => onOpenOwn()}>
                          <span class="gt-session-tick" aria-hidden="true">
                              ${now === null ? html`<${Mark} pocket=${pocket} path=${TICK} size=${14} />` : null}
                          </span>
                          <span class="gt-session-name">This conversation's own terminal</span>
                      </button>
                  </li>
              </ul>`
            : null}
        ${listing !== null && listing.length === 0
            ? html`<p class="muted small">
                  No Rex server answered. Install Rex on this machine, or name a machine in Menu → Extensions → Rex.
              </p>`
            : null}
        ${listing !== null && listing.length > 0 && hosted.length === 0
            ? html`<p class="muted small">No machine or session has that name.</p>`
            : null}
        <ul class="gt-list-rows">
            ${hosted.map(
                (host) => html`<${Machine}
                    key=${host.key}
                    pocket=${pocket}
                    host=${host}
                    onOpen=${onOpen}
                    here=${here(host)}
                    openSession=${openSession}
                    openWindow=${openWindow}
                    renaming=${renaming}
                    onStartRename=${(next) => {
                        setClosing(null);
                        setRenaming(next);
                    }}
                    onRenameChange=${(value) => setRenaming((prev) => (prev ? { ...prev, label: value } : null))}
                    onSaveRename=${() => void saveRename()}
                    onCancelRename=${() => setRenaming(null)}
                    savingRename=${savingRename}
                    closing=${closing}
                    onStartClose=${(next) => {
                        setRenaming(null);
                        setClosing(next);
                    }}
                    onCancelClose=${() => setClosing(null)}
                    onCloseNow=${() => void closeNow()}
                    closingNow=${closingNow}
                />`,
            )}
        </ul>
        <div class="gt-picker-foot">
            ${creatingSession
                ? html`<div class="gt-add">
                      <input
                          class="gt-filter-box gt-add-name"
                          type="text"
                          placeholder="Session name (optional)"
                          aria-label="Session name"
                          value=${sessionName}
                          onInput=${(event) => setSessionName(event.currentTarget.value)}
                          onKeyDown=${(event) => {
                              if (event.key === "Enter" && !creating) void createSession();
                          }}
                      />
                      <div class="gt-add-actions">
                          <button
                              class="button small muted"
                              disabled=${creating}
                              onClick=${() => {
                                  setCreatingSession(false);
                                  setSessionName("");
                              }}
                          >
                              Cancel
                          </button>
                          <button class="button small" disabled=${creating} onClick=${createSession}>
                              ${creating ? "Creating…" : "Create session"}
                          </button>
                      </div>
                  </div>`
                : adding
                  ? html`<div class="gt-add">
                        <input
                            class="gt-filter-box gt-add-name"
                            type="text"
                            placeholder="Name"
                            aria-label="Name"
                            value=${name}
                            onInput=${(event) => setName(event.currentTarget.value)}
                        />
                        <input
                            class="gt-filter-box gt-add-host"
                            type="text"
                            placeholder="host or URL"
                            aria-label="Host or URL"
                            value=${address}
                            onInput=${(event) => setAddress(event.currentTarget.value)}
                        />
                        <div class="gt-add-actions">
                            <button class="button small muted" disabled=${saving} onClick=${() => setAdding(false)}>
                                Cancel
                            </button>
                            <button
                                class="button small"
                                disabled=${saving || name.trim() === "" || address.trim() === ""}
                                onClick=${add}
                            >
                                ${saving ? "Adding…" : "Add"}
                            </button>
                        </div>
                    </div>`
                  : html`<button class="gt-session gt-new" disabled=${creating} onClick=${() => setCreatingSession(true)}>
                            <${Mark} pocket=${pocket} path=${NEW_SESSION_ICON} />
                            <span class="gt-session-name">New session…</span>
                        </button>
                        <button class="gt-session gt-new" disabled=${creating} onClick=${create}>
                            <${Mark} pocket=${pocket} path=${SESSION_ICON} />
                            <span class="gt-session-name">${creating ? "Starting…" : "New shell"}</span>
                        </button>
                        <button class="gt-session gt-new" onClick=${() => setAdding(true)}>
                            <${Mark} pocket=${pocket} path=${iconPathOf("globe")} />
                            <span class="gt-session-name">Add machine…</span>
                        </button>`}
        </div>
    </div>`;
}
