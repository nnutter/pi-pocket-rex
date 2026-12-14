// Rex's browser module: a panel beside the conversation or a page in its place that show a Rex session's terminal, and
// the picker that says which session. `rex.ts` opens the block's stream and sends frames; `terminal.js` draws them;
// `picker.js` is the tree of machines and sessions that Rex itself shows.

/** The version of `pocket` this module was written for. */
export const pocketApi = 1;

import {
  ArrowPad,
  TerminalView,
  endedQuietly,
  keyboardShown,
  madeRoom,
  restingHeight,
  roomHeight,
  tabletKeyboardHeight,
  visibleHeight,
  whereName,
} from "./terminal.js";
import { NEW_SESSION_ICON, PickerPage, chosen, targetKeyOf } from "./picker.js";

/** A prompt, as a 24×24 stroked path like the app's own icons. */
const PROMPT = "M5 7l4 4-4 4M12 16h7";

/** The way back to the keyboard, as a 24×24 stroked path. */
const KEYBOARD = "M3 14h18M3 10h18M6 18h12M6 6h12";

/** A clipboard, as a 24×24 stroked path for the Paste key. */
const PASTE_ICON =
  "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 3.5h6a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1Z";

/** The ISO Escape symbol (⎋), as a 24×24 stroked path. */
const ESC_ICON = "M12 5a7 7 0 1 1-7 7M12 12L6 6M10 6H6v4";

/** The Tab symbol (⇥), as a 24×24 stroked path. */
const TAB_ICON = "M4 12h12M11.5 7.5L16 12l-4.5 4.5M20 6v12";

/** The Control chevron (⌃), as a 24×24 stroked path: a chevron round at its point and at its ends, with no box around it. */
const CONTROL_ICON = "M5 15.5l7-7 7 7";

const KEY_ICONS = {
  Escape: ESC_ICON,
  Tab: TAB_ICON,
};

/**
 * The keys of the row above a phone or tablet's keyboard, after Paste, in the order they stand:
 * Escape, Tab, Alt, Shift, and the shell symbols.
 * `[label, key, character?]`.
 */
const KEYS = [
  ["Esc", "Escape"],
  ["Tab", "Tab"],
  ["⌥", "Alt"],
  ["⇧", "Shift"],
  ["-", "Minus", "-"],
  ["_", "Minus", "_"],
  ["/", "Slash", "/"],
  ["~", "Backquote", "~"],
  ["|", "Backslash", "|"],
  ["`", "Backquote", "`"],
];

/** How a shell ended, as one value to compare: the code and the signal, whichever said so. */
function endedAs(state) {
  return `${state.exitCode ?? ""}:${state.signal ?? ""}`;
}

/** What to say about a shell that did not end quietly. */
function saidOf(state) {
  if (state.signal === "SIGINT") return "The shell was interrupted.";
  // The app's own end of a shell: it closes the pty, which hangs the shell up, or ends it outright.
  if (state.signal === "SIGHUP" || state.signal === "SIGTERM") return "The shell was stopped.";
  if (typeof state.signal === "string" && state.signal !== "")
    return `The shell was stopped (${state.signal}).`;

  // Rex says -1 when a program left no code of its own, which is how a signal ends one.
  if (state.exitCode === null || state.exitCode === undefined || state.exitCode < 0)
    return "The shell was stopped.";

  return `The shell ended (code ${state.exitCode}).`;
}

/**
 * Whether a soft keyboard has the window, and so whether the row of keys that it has not got belongs above it.
 *
 * A keyboard either takes a keyboard's worth of height -- the drop from the window at rest -- or covers the window
 * without changing it, which is what a phone does. The third way is for a page that opens while the keyboard is already
 * up, when there is no drop to see: a window on a touch screen that is much shorter than the screen.
 *
 * The page answers this: the row belongs above the keyboard whose keys the shell takes, and not above one that another
 * box of the app asked for.
 */
function useSoftKeyboard(pocket, diag) {
  const { useEffect, useRef, useState } = pocket;
  const [up, setUp] = useState(false);
  const resting = useRef(0);
  const wasUp = useRef(false);
  // A keyboard that the window did not make room for, such as one that floats over it: the only word for that one is
  // a key that no press came before, which the terminal says as a soft key.
  const screen = useRef(false);

  useEffect(() => {
    if (navigator.maxTouchPoints === 0) return;

    const typing = () => document.activeElement?.classList.contains("gt-input") === true;
    const coarse = () => globalThis.matchMedia("(pointer: coarse)").matches;

    const width = { current: window.innerWidth };

    /** What the window says about a keyboard: how tall it is, how tall it was, and the screen that it is in. */
    const facts = () => {
      const viewport = window.visualViewport;

      return {
        height: Math.min(window.innerHeight, viewport?.height ?? window.innerHeight),
        rest: resting.current,
        viewportHeight: viewport?.height,
        innerHeight: window.innerHeight,
        availHeight: globalThis.screen?.availHeight,
        coarse: coarse(),
      };
    };

    const check = () => {
      const at = { ...facts(), typing: typing(), wasUp: wasUp.current, screen: screen.current };
      const up = keyboardShown(at);

      if (diag) {
        diag.current.soft = {
          via: "check",
          up,
          room: madeRoom(at),
          typing: at.typing,
          wasUp: at.wasUp,
          screen: at.screen,
          rest: Math.round(at.rest),
          height: Math.round(at.height),
          viewportHeight: Math.round(at.viewportHeight ?? -1),
          innerHeight: Math.round(at.innerHeight),
          availHeight: Math.round(at.availHeight ?? -1),
          coarse: at.coarse,
        };
      }

      wasUp.current = up;
      setUp(up);
    };

    const remember = () => {
      resting.current = restingHeight(resting.current, {
        height: window.innerHeight,
        width: window.innerWidth,
        lastWidth: width.current,
        typing: typing(),
      });
      width.current = window.innerWidth;
    };

    const onResize = () => {
      remember();
      check();
    };
    /*
     * A keyboard that floats over the window makes no room in it, and a page has no other word for one before the
     * first key. So the focus of the terminal's own field is the question, and the window still being as tall as it
     * was a moment later is the answer: a keyboard that belongs under the window has made it shorter by then.
     */
    let waiting = 0;
    const onFocusIn = (event) => {
      check();

      clearTimeout(waiting);

      const field = event.target;

      if (!(field instanceof Element) || !field.classList.contains("gt-input")) return;
      if (!coarse()) return;

      waiting = setTimeout(() => {
        if (!typing() || madeRoom(facts())) return;

        screen.current = true;

        check();
      }, 350);
    };

    const onFocusOut = () =>
      setTimeout(() => {
        // A keyboard goes with the focus of the field that it was typing in, and a page that says nothing about
        // it after that says that it has gone.
        clearTimeout(waiting);
        screen.current = false;

        check();
      }, 0);

    /*
     * Chrome on Android says where the keyboard is -- a floating one is a rect of its own -- and says when it has
     * gone. It does not say which kind of keyboard it is, and neither does a press: the iPhone's glass keys arrive
     * naming their character and a code, like a keyboard under a person's hands. So a press never puts the row
     * away; when the keyboard has gone, the geometry is the word, and until then the person's tap on the bar's
     * button is.
     */
    const board = globalThis.navigator?.virtualKeyboard;
    const onGeometry = () => {
      screen.current = (board?.boundingRect?.height ?? 0) > 0 && typing();

      check();
    };

    resting.current = window.innerHeight;

    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", check);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    board?.addEventListener?.("geometrychange", onGeometry);

    return () => {
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", check);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      board?.removeEventListener?.("geometrychange", onGeometry);
    };
  }, []);

  /**
   * Brings the row up for a key that only a keyboard on the screen could have sent.
   *
   * A keyboard that floats over the window changes nothing that a page can measure, so a person who types on one has
   * said the only thing there is to say.
   */
  const raise = () => {
    screen.current = true;
    wasUp.current = true;
    if (diag)
      diag.current.soft = {
        ...diag.current.soft,
        via: "soft-key",
        up: true,
        screen: true,
        wasUp: true,
      };
    setUp(true);
  };

  return [up, raise];
}

/**
 * Makes the page as tall as the part of the window that a person can see.
 *
 * A keyboard does not change the window on every kind of it: a phone's keyboard covers the lower part of the window,
 * and so does the row of keys that an Android tablet keeps under it while a hardware keyboard is on. The lines behind
 * either are lines that a person is typing on, and cannot read. The visual viewport is the part that is left, so the
 * page is that tall, and the screen's last line sits above the keyboard or the row rather than behind it.
 *
 * The room is the box that the app gives the page, less its padding: a panel beside a conversation and a page in its
 * place are different sizes, and the keyboard covers the same height of each.
 *
 * An iPad does not shrink the visual viewport for its keyboard at all (in Safari or the home-screen app alike),
 * and does not scroll either, so the intersection is the whole box and the bottom would sit under the keyboard.
 * When the page believes a keyboard is up (the same belief that raises the row), the height it allows for comes
 * off the bottom in fit instead, measured against what the viewport already took: reported where the browser
 * reports it, and allowed for on a tablet where it reports nothing.
 */
function useVisibleRoom(pocket, root, keyboard, diag) {
  const { useEffect } = pocket;

  // The keyboard belief is a dependency, not a detail fit reads when one happens: on the iPad that reports
  // nothing, its changing is the only word that the bottom has moved.
  useEffect(() => {
    const page = root.current;
    const area = page?.parentElement ?? null;
    const view = window.visualViewport;

    // A window with no visual viewport is one whose own height follows a keyboard, and the app's box already does.
    if (page === null || area === null || view === undefined || view === null) return;

    const fit = () => {
      const style = getComputedStyle(area);
      const room = area.getBoundingClientRect();
      const top = room.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
      const bottom =
        top + area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      let height = roomHeight(
        { top, bottom },
        { top: view.offsetTop, height: view.height, scale: view.scale },
      );

      if (height === null && keyboard) {
        // roomHeight holds back from a zoomed window (scale != 1), meant for a person's pinch. But iOS zooms
        // the page itself when a small-font field -- the terminal's, at the terminal's font size -- takes focus,
        // keyboard and all: on an iPad in that state the scale is 1.15 for as long as anyone types, and holding
        // back leaves the page full height under the keyboard. With a keyboard believed up, the intersection is
        // the truth whatever the scale.
        const seen = visibleHeight({ top, bottom }, { top: view.offsetTop, height: view.height });

        height = seen > 0 ? seen : null;
      }

      const board = globalThis.navigator?.virtualKeyboard?.boundingRect?.height ?? 0;
      const measured = Math.max(0, bottom - (view.offsetTop + view.height));
      let occluded = 0;

      if (height !== null && keyboard) {
        // The allowance is in screen pixels and the page's height in layout pixels: at a scale of 1.15 the
        // keyboard that covers 400 of the screen covers 400/1.15 of the layout the page is sized in.
        occluded = Math.max(
          board,
          tabletKeyboardHeight({
            width: globalThis.screen?.width ?? 0,
            height: globalThis.screen?.height ?? 0,
          }) / (view.scale || 1),
        );
        const allowed = Math.max(0, bottom - top - Math.max(measured, occluded));

        if (allowed < height) height = allowed;
      }

      if (diag) {
        diag.current.fit = {
          top: Math.round(top),
          bottom: Math.round(bottom),
          full: Math.round(bottom - top),
          height: height === null ? null : Math.round(height),
          measured: Math.round(measured),
          board: Math.round(board),
          occluded: Math.round(occluded),
          vvHeight: Math.round(view.height),
          vvTop: Math.round(view.offsetTop),
          scale: view.scale,
        };
      }

      page.style.height = height === null ? "" : `${height}px`;
    };

    fit();
    window.addEventListener("resize", fit);
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    globalThis.navigator?.virtualKeyboard?.addEventListener?.("geometrychange", fit);

    return () => {
      window.removeEventListener("resize", fit);
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      globalThis.navigator?.virtualKeyboard?.removeEventListener?.("geometrychange", fit);
      page.style.height = "";
    };
  }, [keyboard]);
}

/** One leaf pane inside a split-pane layout tree: owns its own TerminalView for its Rex block. */
function SplitLeaf({
  pocket,
  hostKey,
  sessionId,
  block,
  label,
  focused,
  onActivate,
  onZoom,
  onClosePane,
  onLayoutChange,
  onRefresh,
  onSoftKey,
  onKeymap,
}) {
  const { html, useEffect, useRef, useState } = pocket;
  const box = useRef(null);
  const viewRef = useRef(null);
  const [leafState, setLeafState] = useState({});

  useEffect(() => {
    const view = new TerminalView(pocket, {
      container: box.current,
      onState: (next) => {
        setLeafState(next);
        if (Array.isArray(next.panes) && next.layout !== null && next.layout !== undefined) {
          onLayoutChange?.(next);
        }
      },
      onEnded: (found) => {
        // A layout that is left is the page's to draw; a window that has no pane left has closed with its last one,
        // and the page that shows it goes with it.
        if (found !== null) {
          onLayoutChange?.(found);

          return;
        }

        // The module no longer watches the pane: a person closed it, in the picker or in Rex, and the page reads the
        // window again to see what it holds.
        onRefresh?.();
      },
      onActivate: () => onActivate?.(block, view),
      onSoftKey: () => onSoftKey?.(),
      onKeymap: (detail) => onKeymap?.(detail),
      target: () => ({ host: hostKey, session: sessionId, block }),
      forgetTarget: () => {},
    });

    viewRef.current = view;
    view.open().catch(() => {});

    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [hostKey, sessionId, block]);

  // The leaf that the page shows is the one that acts for it, and a leaf that the pane beside it leaves behind takes
  // its place without a tap.
  useEffect(() => {
    if (focused) onActivate?.(block, viewRef.current);
  }, [focused]);

  const activate = () => {
    onActivate?.(block, viewRef.current);
    viewRef.current?.focus();
  };

  return html`<div class="gt-leaf ${focused ? "is-focused" : ""}" onPointerDown=${activate}>
    <div class="gt-leaf-head">
      <span class="gt-leaf-title" title=${label || leafState.session || "Pane"}>
        ${label || leafState.session || "Pane"}
      </span>
      <div class="gt-leaf-actions">
        <button
          class="gt-leaf-btn"
          title="Zoom pane (tab mode)"
          aria-label="Zoom pane"
          onClick=${(event) => {
            event.stopPropagation();
            onZoom?.(block);
          }}
        >
          ⤢
        </button>
        <button
          class="gt-leaf-btn"
          title=${`Close ${label || "pane"}`}
          aria-label=${`Close ${label || "pane"}`}
          onClick=${(event) => {
            event.stopPropagation();
            onClosePane?.(block);
          }}
        >
          ×
        </button>
      </div>
    </div>
    <div class="gt-view" ref=${box}></div>
  </div>`;
}

/** Recursively renders Rex's split tree (`horizontal` / `vertical`) with exact ratios. */
function SplitTree({
  node,
  pocket,
  hostKey,
  sessionId,
  labels,
  activeBlock,
  onActivate,
  onZoom,
  onClosePane,
  onLayoutChange,
  onRefresh,
  onSoftKey,
  onKeymap,
}) {
  const { html } = pocket;

  if (node === null || node === undefined) return null;

  if (node.type === "leaf") {
    return html`<${SplitLeaf}
      key=${`${hostKey}:${sessionId}:${node.block}`}
      pocket=${pocket}
      hostKey=${hostKey}
      sessionId=${sessionId}
      block=${node.block}
      label=${labels.get(node.block) ?? ""}
      focused=${node.block === activeBlock}
      onActivate=${onActivate}
      onZoom=${onZoom}
      onClosePane=${onClosePane}
      onLayoutChange=${onLayoutChange}
      onRefresh=${onRefresh}
      onSoftKey=${onSoftKey}
      onKeymap=${onKeymap}
    />`;
  }

  const ratio =
    typeof node.ratio === "number" && node.ratio > 0.05 && node.ratio < 0.95 ? node.ratio : 0.5;
  const dir = node.direction === "vertical" ? "vertical" : "horizontal";

  return html`<div class="gt-split gt-split--${dir}">
    <div class="gt-split-slot" style=${`flex: ${ratio} 1 0`}>
      <${SplitTree}
        node=${node.before}
        pocket=${pocket}
        hostKey=${hostKey}
        sessionId=${sessionId}
        labels=${labels}
        activeBlock=${activeBlock}
        onActivate=${onActivate}
        onZoom=${onZoom}
        onClosePane=${onClosePane}
        onLayoutChange=${onLayoutChange}
        onRefresh=${onRefresh}
        onSoftKey=${onSoftKey}
        onKeymap=${onKeymap}
      />
    </div>
    <div class="gt-split-slot" style=${`flex: ${1 - ratio} 1 0`}>
      <${SplitTree}
        node=${node.after}
        pocket=${pocket}
        hostKey=${hostKey}
        sessionId=${sessionId}
        labels=${labels}
        activeBlock=${activeBlock}
        onActivate=${onActivate}
        onZoom=${onZoom}
        onClosePane=${onClosePane}
        onLayoutChange=${onLayoutChange}
        onRefresh=${onRefresh}
        onSoftKey=${onSoftKey}
        onKeymap=${onKeymap}
      />
    </div>
  </div>`;
}

/**
 * The row's arrow-movement key: hold and drag to step the cursor one cell at a time, or drag past the outer ring to
 * repeat the arrow while held. Captures the pointer so dragging outside the button keeps moving the cursor without
 * taking focus from the terminal.
 */
function ArrowPadKey({ pocket, onPress, onKeep }) {
  const { html, useEffect, useRef, useState } = pocket;
  const [padState, setPadState] = useState({
    active: false,
    direction: null,
    repeating: false,
    offsetX: 0,
    offsetY: 0,
  });
  const pressRef = useRef(onPress);
  const keepRef = useRef(onKeep);
  const pointerRef = useRef(null);
  const padRef = useRef(null);

  pressRef.current = onPress;
  keepRef.current = onKeep;

  useEffect(() => {
    const pad = new ArrowPad({
      onKey: (key) => pressRef.current(key),
      onChange: (next) => setPadState(next),
    });

    padRef.current = pad;

    return () => {
      pad.stop();
      padRef.current = null;
    };
  }, []);

  const onPointerDown = (event) => {
    if (event.cancelable) event.preventDefault();
    keepRef.current();
    pointerRef.current = event.pointerId;

    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {}

    padRef.current?.start(event.clientX, event.clientY);
  };

  const onPointerMove = (event) => {
    if (pointerRef.current !== event.pointerId) return;
    if (event.cancelable) event.preventDefault();
    padRef.current?.move(event.clientX, event.clientY);
  };

  const finish = (event) => {
    if (pointerRef.current !== event.pointerId) return;
    if (event.cancelable) event.preventDefault();
    pointerRef.current = null;

    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {}

    padRef.current?.stop();
    keepRef.current();
  };

  const onClick = (event) => {
    if (event.cancelable) event.preventDefault();
    keepRef.current();
  };

  const dir = padState.direction;
  const nubStyle = `transform: translate(${(padState.offsetX * 0.45).toFixed(2)}px, ${(padState.offsetY * 0.45).toFixed(2)}px)`;

  return html`<button
    class="gt-key gt-round gt-pad ${padState.active ? "is-active" : ""} ${padState.repeating ? "is-repeating" : ""}"
    data-dir=${dir ?? undefined}
    aria-label="Move cursor"
    title="Hold and drag to move the cursor"
    onPointerDown=${onPointerDown}
    onTouchStart=${onClick}
    onPointerMove=${onPointerMove}
    onPointerUp=${finish}
    onPointerCancel=${finish}
    onLostPointerCapture=${finish}
    onClick=${onClick}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.6" />
      <path class="gt-pad-arrow ${dir === "ArrowUp" ? "is-lit" : ""}" d="M12 4.6 14.3 7.6H9.7Z" />
      <path
        class="gt-pad-arrow ${dir === "ArrowRight" ? "is-lit" : ""}"
        d="M19.4 12 16.4 14.3V9.7Z"
      />
      <path
        class="gt-pad-arrow ${dir === "ArrowDown" ? "is-lit" : ""}"
        d="M12 19.4 9.7 16.4h4.6Z"
      />
      <path class="gt-pad-arrow ${dir === "ArrowLeft" ? "is-lit" : ""}" d="M4.6 12 7.6 9.7v4.6Z" />
      <circle class="gt-pad-nub" cx="12" cy="12" r="2.1" style=${nubStyle} />
    </svg>
  </button>`;
}

function TerminalPage({
  pocket,
  close,
  setOpen,
  surface,
  onSwitch,
  target,
  ownTarget,
  own,
  forgetTarget,
}) {
  const { html, useEffect, useRef, useState } = pocket;

  const [state, setState] = useState({});
  const [dismissed, setDismissed] = useState(null);
  // Temporary diagnostics for the tablet keyboard fit: what the belief and the fit decided, shown on the page
  // below so a screenshot of the device carries the numbers. Goes away once the fit is proven there.
  const diagRef = useRef({ soft: {}, fit: {} });
  const [keyboard, raiseRow] = useSoftKeyboard(pocket, diagRef);
  const root = useRef(null);
  const box = useRef(null);

  useVisibleRoom(pocket, root, keyboard, diagRef);

  const made = useRef(null);
  const activeViewRef = useRef(null);
  const keyboardRef = useRef(false);
  // The page's way out, through a ref: a shell that ends asks the page that a person has now to close, and not the one
  // that the first drawing of the page was made with.
  const closeNow = useRef(close);
  // A terminal that a person opened again shows this conversation's own window until a shell is in it; from then on
  // the switcher moves it, as it moves a terminal that a page loaded with.
  const ownFirst = useRef(own === true);

  closeNow.current = close;

  const armed = state.armed ?? {};

  keyboardRef.current = keyboard;

  const panes = Array.isArray(state.panes) ? state.panes : [];
  const hasSplits = panes.length > 1 && state.layout != null && state.hostKey && state.sessionId;
  const [zoomed, setZoomed] = useState(false);
  const [activeBlock, setActiveBlock] = useState("");
  // A target that the picker chose is the page's, and it is opening now: the page shows the view that holds it rather
  // than the leaves of the split that it is leaving.
  const [switching, setSwitching] = useState(false);
  const splitMode = hasSplits && !zoomed && !switching;

  /** The view of whichever pane currently has focus (active split leaf in split mode, or the single view in zoomed/single mode). */
  const view = () => {
    const found = splitMode ? (activeViewRef.current ?? made.current) : made.current;

    // A leaf that a pane's end left behind is gone, and the view that the page keeps is the one that still acts for it.
    return found !== null && !found.destroyed ? found : made.current;
  };

  // Whether the split tree draws the window, read when a shell ends long after the drawing that made the page.
  const splitNow = useRef(false);

  splitNow.current = splitMode;

  /**
   * Opens the shell that the picker chose.
   *
   * In split mode the surface in front is one leaf of a window, and a leaf only ever opens its own block, so the tap
   * did nothing. The pick belongs to the page, so the page leaves the split and opens it in the view that holds it; the
   * split tree follows the state that the new shell publishes.
   */
  const switchToTarget = () => {
    setSwitching(true);
    setActiveBlock("");
    activeViewRef.current = null;
    void (made.current?.switchTarget() ?? Promise.resolve()).finally(() => setSwitching(false));
  };

  // A panel shows only in a session, so a terminal with no session has one surface, and no button to leave it by. The
  // button's act is the module's: it moves the terminal to the other surface, which draws the same shell.
  const other = typeof pocket.panel === "function" && pocket.conversationId() !== null;
  const switchSurface = () => onSwitch(surface);

  const restart = () => void view()?.restart();
  const newPaneRight = () => void view()?.newPane("right");
  const newPaneBelow = () => void view()?.newPane("below");
  const showPane = (block) => () => {
    setActiveBlock(block);
    void made.current?.switchPane(block);
  };

  /**
   * Closes a pane of the window and shows another one, or closes the panel when the window has no pane left.
   *
   * A pane is one of several, and its end is not the end of the terminal: the window that is left is what the panel
   * shows. A split draws each pane itself, and the page shows the pane that is left when the split is left, so the
   * view behind the split moves to it only when it is the one that a tap shows.
   */
  const closePaneAt = async (block) => {
    const anchor = made.current;

    if (!block || anchor === null) return;

    // The shell that the view shows is about to end, and that end is this page's to answer.
    const shown = anchor.pane === block;

    if (shown) anchor.hold();

    const found = await anchor.closePane(block);

    if (found === null) {
      if (shown) anchor.release();

      return;
    }

    const left = found.panes;

    if (left.length === 0) {
      closeNow.current();

      return;
    }

    // A view that is hidden does not resize the pane that a leaf draws: the split keeps it where it is, and the page
    // moves it to a pane that is left when the split is left.
    if (shown && !splitNow.current) {
      await anchor.switchPane(left[0].block);
      anchor.release();
    }

    setActiveBlock((prev) => (prev === block ? left[0].block : prev));
  };

  const closePane = (block) => () => void closePaneAt(block);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const handleActivateLeaf = (block, leafView) => {
    setActiveBlock(block);
    if (leafView) activeViewRef.current = leafView;
    if (state.hostKey && state.sessionId) {
      globalThis.localStorage?.setItem(
        targetKeyOf(pocket),
        JSON.stringify({ host: state.hostKey, session: state.sessionId, block }),
      );
    }
  };

  const handleZoomBlock = (block) => {
    if (block && state.hostKey && state.sessionId) {
      globalThis.localStorage?.setItem(
        targetKeyOf(pocket),
        JSON.stringify({ host: state.hostKey, session: state.sessionId, block }),
      );
    }
    setActiveBlock(block);
    setZoomed(true);
    void made.current?.switchTarget();
  };

  const toggleZoom = () => {
    if (zoomed) {
      setZoomed(false);
    } else {
      handleZoomBlock(activeBlock || state.pane || panes[0]?.block || "");
    }
  };

  // The bar's buttons, by key: Control+Shift+Enter zooms the shown pane (and puts it back), Control+Shift+O splits
  // it to the right, and Control+Shift+E splits it below -- held on a keyboard under the hands, or armed from
  // the row and completed by the next key, which the terminal reports here. A ref, so the listeners always act
  // on the page as it stands now, as with closeNow above.
  const shortcutNow = useRef(null);

  shortcutNow.current = (code) => {
    if (switcherOpen) return;

    if (code === "Enter" || code === "NumpadEnter") {
      if (hasSplits) toggleZoom();
    } else if (code === "KeyO") {
      newPaneRight();
    } else if (code === "KeyE") {
      newPaneBelow();
    }
  };

  useEffect(() => {
    // In capture, before the terminal's own handler: the shell never sees these keys. By code, not by character,
    // so the layout under a person's hands does not move them. A held chord repeats its press, and a press held is
    // still one press: the repeats are swallowed without acting.
    const onKey = (event) => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;

      let action = null;

      if (event.code === "Enter" || event.code === "NumpadEnter") action = "zoom";
      else if (event.code === "KeyO") action = "split-right";
      else if (event.code === "KeyE") action = "split-below";

      if (action === null) return;

      const target = event.target;
      const inTerminal =
        target === document.body ||
        (target instanceof Element && target.classList.contains("gt-input"));

      if (!inTerminal) return;

      event.preventDefault();
      event.stopPropagation();

      if (!event.repeat) shortcutNow.current?.(event.code);
    };

    document.addEventListener("keydown", onKey, true);

    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  const handleLeafLayoutChange = (next) => {
    setState((prev) => ({
      ...prev,
      panes: next.panes ?? prev.panes,
      layout: next.layout ?? prev.layout,
      zoomed: next.zoomed ?? prev.zoomed,
      flash: next.flash ?? prev.flash,
      armed: next.armed ?? prev.armed,
    }));

    const left = Array.isArray(next.panes) ? next.panes : [];

    // The window lost its last pane, and closed with it: there is nothing left for the panel to show.
    if (Array.isArray(next.panes) && next.panes.length === 0) {
      closeNow.current();

      return;
    }

    if (left.length === 0) return;

    // A pane that a leaf showed is gone, and so is the view of it: the focus moves to a pane that is still here.
    setActiveBlock((prev) => (left.some((row) => row.block === prev) ? prev : left[0].block));

    // A window that is left with one pane is no longer a split, and the view that a tap shows is the one that this
    // leaf was beside: it shows the pane that is left, so that the pane is not dropped with the split.
    const only = left.length === 1 ? left[0] : null;

    if (only !== null && made.current !== null && made.current.pane !== only.block) {
      void made.current.switchPane(only.block);
    }
  };

  useEffect(() => {
    const view = new TerminalView(pocket, {
      container: box.current,
      onState: (next) => {
        if (next.connecting === false && next.error === null) ownFirst.current = false;
        setState(next);
        setActiveBlock((prev) => {
          const pane = next.pane;

          if (pane === undefined || pane === "") return prev;

          const known = Array.isArray(next.panes) ? next.panes : [];

          if (prev === "" || known.length === 0) return pane;

          return known.some((row) => row.block === prev) ? prev : pane;
        });
        if (typeof next.zoomed === "string" && next.zoomed !== "") setZoomed(true);
      },
      onEnded: (found) => {
        const left = found === null ? [] : found.panes;

        // The window closed with its last pane, or the module no longer watches this shell: either way there is
        // nothing left for the panel to show.
        if (left.length === 0) {
          closeNow.current();

          return;
        }

        // A split draws its own panes, and a view behind it does not resize the pane that a leaf draws. The pane that
        // is left moves the view when the split is left.
        if (!splitNow.current) void made.current?.switchPane(left[0].block);
      },
      onSoftKey: () => raiseRow(),
      onKeymap: (detail) => shortcutNow.current?.(detail?.code),
      keyboardUp: () => keyboardRef.current,
      target: () => (ownFirst.current ? ownTarget() : target()),
      forgetTarget: () => forgetTarget(),
    });

    made.current = view;
    view.open().catch(() => {});

    setOpen(surface);

    return () => {
      made.current = null;
      activeViewRef.current = null;
      setOpen(null);

      // This page is the window of the shell: what a person comes back to keeps running, and the view of it goes.
      view.destroy();
    };
  }, []);

  /**
   * A key of the row, or a button of the bar, is pressed without taking the focus, so that the keyboard stays up
   * under it.
   *
   * A browser moves the focus to the button that is tapped, and a system that has the keyboard takes the keyboard
   * away with the focus. So the tap's own action is stopped, on the touch as well as on the press -- which also stops
   * the click that would have come after it -- and the keys are asked back inside the tap, the one moment when a page
   * may ask for them. WebKit moves the focus on the touch itself, which stopping the press does not reach, so the
   * touch is stopped too -- at its start on a button that stands alone, and at its end in the band that scrolls
   * sideways, where stopping its start would stop the scroll that begins on a key.
   *
   * The stopping is why the action runs on whichever of the press and the click comes first, once: a tap sends both,
   * and a key of a keyboard that a person pressed sends only the click.
   */
  const keep = (event) => {
    if (event.cancelable) event.preventDefault();
  };

  // When the last press happened, for the whole page: a click that follows a press belongs to that press, and the page
  // may well have drawn itself again between the two, which is a new handler with a new memory of its own.
  const pressedAt = useRef(0);

  const once = (run) => (event) => {
    keep(event);

    const now = Date.now();

    if (event.type === "click" && now - pressedAt.current < 700) return;
    if (event.type === "pointerdown") pressedAt.current = now;

    view()?.keepKeys();
    run();
    view()?.focus();
    setTimeout(() => view()?.focus(), 0);
  };

  /** The bar's own buttons act on the terminal too: a tap on one of them holds the keys rather than leaving them. */
  /** An octicon: a 16 by 16 drawing, in one shape or a few, that takes the button's color and the size of its letters. */
  const icon = (...shapes) =>
    html`<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      ${shapes.map((shape) => html`<path d=${shape} />`)}
    </svg>`;

  /** A 24 by 24 stroked icon for a key in the mobile accessory toolbar, its stroke `width` units wide: 1.8 unless a key needs a bolder line. */
  const keyIcon = (path, width = 1.8) =>
    html`<svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width=${width}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d=${path} />
    </svg>`;

  // The frame of a box: a square outline whose corners are rounded a little, filled the width of a line of the drawing.
  const FRAME =
    "M2.75 1h10.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.784 1.784 1 2.75 1Zm10.5 1.5H2.75a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Z";

  // A glass with a minus in it, and one with a plus: the letters' size, smaller or larger.
  const MINUS = "M4.5 6.75h6a.75.75 0 0 1 0 1.5h-6a.75.75 0 0 1 0-1.5Z";
  const GLASS_UNDER =
    "M0 7.5a7.5 7.5 0 1 1 13.307 4.747l2.473 2.473a.749.749 0 1 1-1.06 1.06l-2.473-2.473A7.5 7.5 0 0 1 0 7.5Zm7.5-6a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z";
  const OVER_PLUS =
    "M3.75 7.5a.75.75 0 0 1 .75-.75h2.25V4.5a.75.75 0 0 1 1.5 0v2.25h2.25a.75.75 0 0 1 0 1.5H8.25v2.25a.75.75 0 0 1-1.5 0V8.25H4.5a.75.75 0 0 1-.75-.75Z";
  const GLASS_OVER =
    "M7.5 0a7.5 7.5 0 0 1 5.807 12.247l2.473 2.473a.749.749 0 1 1-1.06 1.06l-2.473-2.473A7.5 7.5 0 1 1 7.5 0Zm-6 7.5a6 6 0 1 0 12 0 6 6 0 0 0-12 0Z";

  // One frame of a box, with what the surface holds: a bar down one side for the panel, a line across the top for the
  // page. The button shows the surface that a tap gives, and says it in its title.
  const PANEL = "M10.25 2.25h1.5v11.5h-1.5z";
  const PAGE = "M2.25 4.75h11.5v1.5H2.25z";
  // A window split in two: right (vertical divider) or below (horizontal divider).
  const SPLIT = "M2.25 2.25h4.5v11.5h-4.5zm7 0h4.5v11.5h-4.5z";
  const SPLIT_BELOW = "M2.25 2.25h11.5v4.5H2.25zm0 7h11.5v4.5H2.25z";
  // Zoom / unzoom icon for switching between split panes and zoomed tab mode.
  const ZOOM_IN =
    "M2 2h4.5v1.5H3.5v3H2V2Zm7.5 0H14v4.5h-1.5v-3h-3V2ZM2 9.5h1.5v3h3V14H2V9.5Zm10.5 0H14V14H9.5v-1.5h3v-3Z";
  const ZOOM_OUT =
    "M5.5 2H7v5H2V5.5h3.5V2Zm3.5 0h1.5v3.5H14V7H9V2ZM2 9h5v5H5.5v-3.5H2V9Zm7 0h5v1.5h-3.5V14H9V9Z";

  const button = (label, title, run, extra = "") => {
    // One press, one action: the press and the click that may follow it share the one guard.
    const go = once(run);

    return html`<button
      class="button gt-small ${extra}"
      title=${title}
      aria-label=${title === "" ? undefined : title}
      onPointerDown=${go}
      onMouseDown=${keep}
      onTouchStart=${keep}
      onClick=${go}
    >
      ${label}
    </button>`;
  };

  const press = (key, text) =>
    once(() => {
      view()?.press(key, text);
    });

  const arm = (name) =>
    once(() => {
      view()?.arm(name);
    });

  const pane = (row, canClose) => {
    const go = once(showPane(row.block));
    const kill = once(closePane(row.block));

    return html`<span class="gt-pane-pill ${row.block === state.pane ? "is-current" : ""}">
      <button
        class="gt-pane"
        title=${row.label}
        aria-label=${row.label}
        aria-current=${row.block === state.pane ? "true" : undefined}
        onPointerDown=${go}
        onClick=${go}
      >
        ${row.label === "" ? "Pane" : row.label}
      </button>
      ${
        canClose
          ? html`<button
              class="gt-pane-x"
              title=${`Close ${row.label || "pane"}`}
              aria-label=${`Close ${row.label || "pane"}`}
              onPointerDown=${kill}
              onClick=${kill}
            >
              ×
            </button>`
          : null
      }
    </span>`;
  };

  // The round Control of the row, which asks for nothing back.
  const ctrl = arm("ctrl");

  const isTouch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  // Whether the row shows: what a person taps in the bar stands until they tap it again, and until then the keyboard
  // that the page believes is up decides. Belief is a guess -- a floating keyboard makes no room in the window, and
  // a phone keyboard's coming and going can drop it mid-typing -- so one tap on the bar's keyboard button pins the
  // row either way, against the keyboard coming or going after it.
  const [barChoice, setBarChoice] = useState(null);
  const showAccessory = barChoice ?? keyboard;

  // The diagnostics strip's refresh: the numbers above are refs, so a tick twice a second is what re-reads them.
  const [, setDiagTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setDiagTick((tick) => tick + 1), 500);

    return () => clearInterval(id);
  }, []);

  const diagView = globalThis.window?.visualViewport;
  const diagLines = [
    `ua: ${globalThis.navigator?.userAgent ?? "?"}`,
    `inner ${globalThis.window?.innerWidth}x${globalThis.window?.innerHeight} dpr ${globalThis.window?.devicePixelRatio} screen ${globalThis.screen?.width}x${globalThis.screen?.height} availH ${globalThis.screen?.availHeight}`,
    `pointer coarse ${globalThis.window?.matchMedia?.("(pointer: coarse)").matches} fine ${globalThis.window?.matchMedia?.("(pointer: fine)").matches} anyFine ${globalThis.window?.matchMedia?.("(any-pointer: fine)").matches} anyCoarse ${globalThis.window?.matchMedia?.("(any-pointer: coarse)").matches} hover ${globalThis.window?.matchMedia?.("(hover: hover)").matches} touch ${globalThis.navigator?.maxTouchPoints}`,
    `vv ${diagView ? `${Math.round(diagView.width)}x${Math.round(diagView.height)} top ${Math.round(diagView.offsetTop)} scale ${diagView.scale}` : "none"}`,
    `vk present ${"virtualKeyboard" in (globalThis.navigator ?? {})} rectH ${globalThis.navigator?.virtualKeyboard?.boundingRect?.height} overlays ${globalThis.navigator?.virtualKeyboard?.overlaysContent}`,
    `soft ${JSON.stringify(diagRef.current.soft)}`,
    `fit ${JSON.stringify(diagRef.current.fit)}`,
    `up ${keyboard} choice ${barChoice} row ${showAccessory}`,
  ];

  const pasteClip = once(() => void view()?.pasteFromClipboard());

  const statusClass = state.connecting
    ? "is-connecting"
    : state.alive === false
      ? "is-ended"
      : "is-alive";

  // What the terminal is, under the machine's name: the session and the window that it shows, or what it is doing
  // while it has no name yet.
  const where = whereName(state);

  const pickInPlace = (host, win) => {
    globalThis.localStorage?.setItem(
      targetKeyOf(pocket),
      JSON.stringify(
        win === undefined
          ? { host: host.key }
          : { host: host.key, session: win.session, block: win.block },
      ),
    );
    setSwitcherOpen(false);
    switchToTarget();
  };

  const pickOwnInPlace = () => {
    globalThis.localStorage?.removeItem(targetKeyOf(pocket));
    setSwitcherOpen(false);
    switchToTarget();
  };

  /**
   * The rows of the sheet that the terminal shows now: the same machine and session, and the pane that closed or one of
   * the panes of a window that closed.
   */
  const showsRow = (closed) =>
    closed.host === state.hostKey &&
    closed.session === state.sessionId &&
    (closed.kind === "session" || (closed.blocks ?? []).includes(state.pane));

  /**
   * A row that a person is about to close in the sheet: when it is the row that the terminal shows, the end of its
   * shell must not close the panel under the picker.
   */
  const closingInPlace = (closed) => {
    if (showsRow(closed)) made.current?.hold();
  };

  /** A row that a person closed in the sheet: the terminal opens the target that is left in its place. */
  const closedInPlace = (closed) => {
    if (showsRow(closed)) switchToTarget();
  };

  return html`<div
    class="gt-page ${showAccessory ? "has-accessory" : ""} ${keyboard ? "has-keyboard" : ""}"
    ref=${root}
  >
    <div class="gt-bar">
      <div class="gt-actions">
        ${button(icon(NEW_SESSION_ICON), "New shell", restart, "gt-restart")}
        ${button(icon(SPLIT), "Split right", newPaneRight, "gt-pane-new")}
        ${button(icon(SPLIT_BELOW), "Split below", newPaneBelow, "gt-pane-new")}
        ${
          hasSplits
            ? button(
                icon(zoomed ? ZOOM_OUT : ZOOM_IN),
                zoomed ? "Show split panes" : "Zoom pane (tab mode)",
                toggleZoom,
                `gt-zoom ${zoomed ? "is-active" : ""}`,
              )
            : null
        }
      </div>
      <button
        class="gt-where-btn"
        title=${[state.host, where].filter(Boolean).join(" · ") || "Switch session"}
        onClick=${() => setSwitcherOpen((prev) => !prev)}
      >
        <span class="gt-status-dot ${statusClass}" aria-hidden="true"></span>
        <span class="gt-where-text">
          ${state.host ? html`<span class="gt-where-host">${state.host}</span>` : null}${
            state.host && where ? " · " : ""
          }${where}
        </span>
        <span class="gt-where-caret" aria-hidden="true">${switcherOpen ? "▴" : "▾"}</span>
      </button>
      ${state.flash ? html`<span class="gt-flash small muted">${state.flash}</span>` : null}
      <div class="gt-actions">
        ${
          isTouch
            ? button(
                html`<${pocket.Icon} path=${KEYBOARD} size=${16} />`,
                showAccessory ? "Hide key bar" : "Show key bar",
                () => setBarChoice(!showAccessory),
                `gt-kb-toggle ${showAccessory ? "is-active" : ""}`,
              )
            : null
        }
        ${
          other
            ? button(
                icon(FRAME, surface === "panel" ? PAGE : PANEL),
                surface === "panel" ? "As a page" : "As a panel",
                switchSurface,
                "gt-surface",
              )
            : null
        }
        ${button(icon(MINUS, GLASS_UNDER), "Smaller text", () => view()?.setFont(-1), "gt-font")}
        ${button(icon(OVER_PLUS, GLASS_OVER), "Larger text", () => view()?.setFont(1), "gt-font")}
      </div>
    </div>
    <pre class="gt-diag">${diagLines.join("\n")}</pre>
    ${
      panes.length > 1 && !splitMode
        ? html`<div class="gt-switcher" role="tablist" aria-label="Panes">
            ${panes.map((row) => pane(row, panes.length > 1))}
          </div>`
        : null
    }
    <div class="gt-panes">
      <div class="gt-view ${splitMode ? "gt-hidden" : ""}" ref=${box}></div>
      ${
        splitMode
          ? html`<${SplitTree}
              node=${state.layout}
              pocket=${pocket}
              hostKey=${state.hostKey}
              sessionId=${state.sessionId}
              labels=${new Map(panes.map((row) => [row.block, row.label]))}
              activeBlock=${activeBlock || state.pane}
              onActivate=${handleActivateLeaf}
              onZoom=${handleZoomBlock}
              onClosePane=${(block) => void closePaneAt(block)}
              onLayoutChange=${handleLeafLayoutChange}
              onRefresh=${() => void made.current?.refreshPanes()}
              onSoftKey=${raiseRow}
              onKeymap=${(detail) => shortcutNow.current?.(detail?.code)}
            />`
          : null
      }
      ${
        switcherOpen
          ? html`<div class="gt-sheet-backdrop" onClick=${() => setSwitcherOpen(false)}>
              <div
                class="gt-sheet"
                role="dialog"
                aria-label="Switch Rex session"
                onClick=${(event) => event.stopPropagation()}
              >
                <div class="gt-sheet-head">
                  <span class="gt-sheet-title">Switch session or pane</span>
                  <button
                    class="button gt-small"
                    aria-label="Close"
                    onClick=${() => setSwitcherOpen(false)}
                  >
                    ×
                  </button>
                </div>
                <div class="gt-sheet-body">
                  <${PickerPage}
                    pocket=${pocket}
                    onOpen=${pickInPlace}
                    onOpenOwn=${pickOwnInPlace}
                    onClosing=${closingInPlace}
                    onClosed=${closedInPlace}
                  />
                </div>
              </div>
            </div>`
          : null
      }
      ${
        state.error
          ? html`<div class="gt-note">
              <span class="error-box">${state.error}</span>
              <button class="button gt-small" onClick=${() => void view()?.open()}>
                Try again
              </button>
            </div>`
          : null
      }
      ${
        state.alive === false && !endedQuietly(state) && dismissed !== endedAs(state)
          ? html`<div class="gt-note">
              <span class="gt-note-said">${saidOf(state)}</span>
              <button class="button gt-small" onClick=${restart}>New shell</button>
              <button
                class="button gt-small gt-note-x"
                title="Put this away"
                aria-label="Put this away"
                onClick=${() => setDismissed(endedAs(state))}
              >
                ×
              </button>
            </div>`
          : null
      }
      ${state.notice ? html`<div class="gt-note muted small">${state.notice}</div>` : null}
    </div>
    ${
      showAccessory
        ? html`<div class="gt-keys" role="toolbar" aria-label="Terminal keys">
            <button
              class="gt-key gt-round ${armed.ctrl ? "gt-key-on" : ""}"
              aria-pressed=${armed.ctrl ? "true" : "false"}
              aria-label="Control"
              title="Control, for the next key"
              onPointerDown=${ctrl}
              onMouseDown=${keep}
              onTouchStart=${keep}
              onClick=${ctrl}
            >
              ${keyIcon(CONTROL_ICON, 2.5)}
            </button>
            <div class="gt-keyrow">
              <button
                class="gt-key gt-key-paste gt-key-icon"
                aria-label="Paste"
                title="Paste from clipboard"
                onPointerDown=${pasteClip}
                onMouseDown=${keep}
                onTouchEnd=${keep}
                onClick=${pasteClip}
              >
                ${keyIcon(PASTE_ICON)}
              </button>
              ${KEYS.map(([label, key, text]) => {
                const run =
                  key === "Alt" || key === "Shift" ? arm(key.toLowerCase()) : press(key, text);
                const glyph = KEY_ICONS[key];

                return html`<button
                  class="gt-key ${glyph ? "gt-key-icon" : ""} ${armed[key.toLowerCase()] && (key === "Alt" || key === "Shift") ? "gt-key-on" : ""}"
                  aria-pressed=${key === "Alt" || key === "Shift" ? (armed[key.toLowerCase()] ? "true" : "false") : undefined}
                  aria-label=${glyph ? label : undefined}
                  title=${label}
                  onPointerDown=${run}
                  onMouseDown=${keep}
                  onTouchEnd=${keep}
                  onClick=${run}
                >
                  ${glyph ? keyIcon(glyph) : label}
                </button>`;
              })}
            </div>
            <${ArrowPadKey}
              pocket=${pocket}
              onPress=${(key) => view()?.press(key)}
              onKeep=${() => {
                view()?.keepKeys();
                view()?.focus();
              }}
            />
          </div>`
        : null
    }
  </div>`;
}

/**
 * Tells the module which tab this is.
 *
 * A shell lives in Rex rather than in this page, so a tab that closes leaves it running. The module ends the shells that
 * no tab is watching when the last tab goes, and to know that, it has to hear from every tab: a hello when a page loads,
 * and a goodbye when it goes. A reload is both, a moment apart, and the module waits that moment for the hello.
 */
function followTab(pocket) {
  const tab = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const base = `/api/x/${pocket.module}/tabs`;
  const headers = { "content-type": "application/json", "x-pocket": "1" };

  const say = (path, keepalive) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers,
      keepalive,
      body: JSON.stringify({ tab }),
    }).catch(() => {});

  const hello = () => void say("", false);

  // The page is going, and the request that says so has to outlive it: `keepalive` is what asks a browser to send one
  // that a page's end does not cancel, and a beacon cannot carry the `X-Pocket` header that every route of the app
  // wants. One that the browser drops leaves the shell in Rex, which is the worst that a goodbye can do.
  const goodbye = () => void say("/gone", true);

  // A page that comes back from the back and forward cache was never loaded again, so the hello that the module has is
  // the one from before it went: a page that the browser kept says that it is here again.
  const back = (event) => {
    if (event.persisted) hello();
  };

  hello();
  addEventListener("pagehide", goodbye);
  addEventListener("pageshow", back);

  pocket.onDispose(() => {
    removeEventListener("pagehide", goodbye);
    removeEventListener("pageshow", back);
  });
}

export default function setup(pocket) {
  const { html } = pocket;

  // Which surface shows the terminal, or `null` when it is away: the one key that opens it is the one that puts it
  // away, wherever it is.
  let openOn = null;
  const setOpen = (where) => {
    openOn = where;
  };

  // A terminal belongs to the session that it works in, so it docks beside that session's conversation where the
  // Browser and Files panels dock, and takes a tile in the places. It opens as a page of its own too, where it is the
  // whole of the place of the conversation, and a button of its bar moves it from one to the other. A panel came in
  // 0.19.0: an older app gets the page and a button on the rail, with nothing to switch to.
  const canPanel = typeof pocket.panel === "function";
  // When the terminal last moved between its surfaces, so that one tap moves it one time.
  let switchedAt = 0;

  /**
   * Whether this tab has shown the terminal since the page loaded, and whether the shell in it is moving to the other
   * surface rather than the terminal opening again. A page that loads comes back to the shell that the switcher last
   * showed; a terminal that a person opens again after closing it shows this conversation's own window.
   */
  let shown = false;
  let moving = false;

  /** Moves the terminal to its other surface, unless it moved a moment ago. */
  const switchSurface = (surface) => {
    const now = Date.now();

    if (now - switchedAt < 400) return;

    switchedAt = now;
    moving = true;

    if (surface === "panel") {
      // The panel goes first: a page shows with the panel still set behind it, and the panel comes back when the
      // page closes.
      pocket.closePanel();
      pocket.openPage("terminal");
    } else {
      // A panel closes the page itself, on its way in.
      pocket.openPanel("terminal");
    }
  };

  /**
   * The machine that the terminal shows, kept where a reload finds it: the picker chooses it, and the terminal page
   * opens on that machine. Which session and window it shows is the module's to say.
   */
  /** What the terminal page adds to its call: the machine and, when a person picked one, the window's shell there. */
  const targetOf = () => {
    const found = chosen(pocket);

    if (found === null) return {};

    return found.block
      ? { host: found.host, session: found.session, block: found.block }
      : { host: found.host };
  };

  /**
   * What a terminal that a person opens again shows: this conversation's own window, in the Pi Pocket session on the
   * machine that the pick names. A shell that a person visited is not a place to come back to, but the machine that
   * they work on is, and a fresh page load comes back to the shell itself.
   */
  const ownTargetOf = () => {
    const found = chosen(pocket);

    return found !== null && typeof found.host === "string" && found.host !== ""
      ? { host: found.host }
      : {};
  };

  /** A row of the picker: a machine, or a window in one, which becomes what the terminal shows. */
  const open = (host, window) => {
    globalThis.localStorage?.setItem(
      targetKeyOf(pocket),
      JSON.stringify(
        window === undefined
          ? { host: host.key }
          : { host: host.key, session: window.session, block: window.block },
      ),
    );

    if (canPanel && pocket.conversationId() !== null) pocket.openPanel("terminal");
    else pocket.openPage("terminal");
  };

  /** Back to the terminal that belongs to this conversation, on the machine that Pi Pocket runs on. */
  const openOwn = () => {
    globalThis.localStorage?.removeItem(targetKeyOf(pocket));

    if (canPanel && pocket.conversationId() !== null) pocket.openPanel("terminal");
    else pocket.openPage("terminal");
  };

  /** Forgets the window that a person picked, when Rex no longer holds it. */
  const forgetChosen = () => {
    globalThis.localStorage?.removeItem(targetKeyOf(pocket));
  };

  /** The terminal, on the surface that it is given: `pocket.page` and `pocket.panel` both take the fields that it has. */
  const Terminal = ({ close, surface }) => {
    // The first terminal of a page load comes back to where it was; one that a person opens again, after the panel
    // closed, is this conversation's own window. The bar's surface button moves the same shell rather than opening
    // one, so that comes back to where it was too.
    const [keep] = pocket.useState(() => {
      const reuse = !shown || moving;

      shown = true;
      moving = false;

      return reuse;
    });

    return html`<${TerminalPage}
      pocket=${pocket}
      close=${close}
      setOpen=${setOpen}
      surface=${surface}
      onSwitch=${switchSurface}
      target=${targetOf}
      ownTarget=${ownTargetOf}
      own=${!keep}
      forgetTarget=${forgetChosen}
    />`;
  };
  const AsPanel = ({ close }) => html`<${Terminal} close=${close} surface="panel" />`;
  const AsPage = ({ close }) => html`<${Terminal} close=${close} surface="page" />`;

  pocket.style("xterm.css");
  pocket.style("terminal.css");

  if (canPanel) {
    pocket.panel({
      id: "terminal",
      title: "Terminal",
      component: AsPanel,
      iconPath: PROMPT,
      wide: true,
    });
  }

  // Esc belongs to the terminal: it leaves an editor's insert mode, and it is half of what a shell reads.
  pocket.page({
    id: "terminal",
    title: "Terminal",
    component: AsPage,
    escape: false,
    swipe: false,
  });

  if (canPanel) {
    pocket.launcher({
      id: "terminal",
      label: "Terminal",
      detail: "a shell in this session's folder",
      iconPath: PROMPT,
      panel: "terminal",
    });
  } else {
    pocket.rail({ id: "terminal", title: "Terminal", iconPath: PROMPT, page: "terminal" });
    pocket.launcher({
      id: "terminal",
      label: "Terminal",
      detail: "a shell in this session's folder",
      iconPath: PROMPT,
      page: "terminal",
    });
  }

  // Every machine that Rex can reach, with the sessions under each: the same form as Rex's own picker, so that a
  // person finds their work on their phone the way that they find it on their laptop. A tap opens this conversation's
  // terminal on that machine.
  function Sessions() {
    return html`<${PickerPage} pocket=${pocket} onOpen=${open} onOpenOwn=${openOwn} />`;
  }

  pocket.page({ id: "sessions", title: "Rex", component: Sessions });
  pocket.rail({ id: "sessions", title: "Rex", iconPath: PROMPT, page: "sessions" });
  pocket.launcher({
    id: "sessions",
    label: "Rex",
    detail: "every machine that Rex can reach, and the sessions under each",
    iconPath: PROMPT,
    page: "sessions",
  });

  // A terminal that opens and closes on one key is a terminal that is beside the work rather than in the way.
  const onKey = (event) => {
    const mod = event.ctrlKey || event.metaKey;

    if (!mod || event.shiftKey || event.altKey || event.code !== "Backquote") return;

    event.preventDefault();
    event.stopPropagation();

    if (openOn === null) {
      // Where it opens: beside the conversation, or as a page when there is no session to be beside.
      if (canPanel && pocket.conversationId() !== null) pocket.openPanel("terminal");
      else pocket.openPage("terminal");
    } else {
      // Whichever surface it is on: a page that the panel did not open is closed by its own call.
      pocket.closePanel();
      pocket.closePage();
    }
  };

  document.addEventListener("keydown", onKey, true);
  pocket.onDispose(() => document.removeEventListener("keydown", onKey, true));

  // The tabs of the app say that they are here, so that the shells of the last one that goes do not keep a window
  // alive in Rex.
  followTab(pocket);
}
