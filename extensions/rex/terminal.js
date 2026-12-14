/**
 * Pi Pocket controller for one Rex terminal: bridges Pi Pocket's HTTP routes and SSE events
 * (`data`, `exit`, `notice`) to a decoupled `<rex-terminal>` Web Component.
 */
import "./rex-terminal.js";
import { targetKeyOf } from "./picker.js";

/**
 * How much of a box is in sight: the box, and the part of the window that a keyboard leaves.
 *
 * A phone's keyboard does not change the window -- it covers the lower part of it -- so a box that runs to the bottom of
 * the window reaches below what a person can see. The visual viewport is the part that is left, and a box that is as
 * tall as the two share keeps its last line above the keyboard, where the line being typed can be read.
 */
export function visibleHeight({ top, bottom }, { top: viewTop, height: viewHeight }) {
  return Math.max(0, Math.min(bottom, viewTop + viewHeight) - Math.max(top, viewTop));
}

/**
 * How tall a page is, in the box that the app gives it, when the window shows less of that box than the box is tall.
 *
 * A keyboard does not always make the window shorter: a phone's keyboard covers the lower part of the window, and so
 * does the row of keys that an Android tablet keeps under it while a hardware keyboard is on. The page is still as tall
 * as the window, and the lines behind that row are lines that a person cannot see. The visual viewport is the part
 * that is left, so a page that is as tall as the two share keeps its last line above the row. A window with no visual
 * viewport is one whose own height follows the keyboard, and whose box already does: there is nothing to add up, which
 * is what `null` says. Nor is a window that a person has zoomed into one that a keyboard covers: it shows a part of the
 * page because it is close to it, and the box is the box.
 */
export function roomHeight(box, view) {
  if (view === null || view === undefined) return null;
  if (Math.abs((view.scale ?? 1) - 1) > 0.01) return null;

  const height = visibleHeight(box, view);

  return height > 0 ? height : null;
}

/**
 * How tall a tablet's docked on-screen keyboard covers, the upper end of it with its predictive bar, by the
 * screen's orientation -- or 0 where no such allowance is the page's to make. Some windows (an iPad's, in
 * Safari and the home-screen app alike) do not shrink the visual viewport for a keyboard at all and do not
 * scroll either, so nothing measuring the viewport learns its height: that a keyboard is up is known only from
 * the focus of the terminal's field. A phone's screen is under the size cut here, and its keyboard shrinks the
 * viewport itself. No pointer query gates this: an iPad reports a fine pointer whether or not one is attached,
 * and a hardware keyboard's own bar is covered by the same allowance, which only leaves a gap above it.
 */
export function tabletKeyboardHeight({ width, height }) {
  if (Math.min(width, height) < 600) return 0;

  return height >= width ? 400 : 360;
}

/**
 * What the bar calls the terminal: the session and the window that it shows, and not the pane, whose name is the
 * program's. A window that has no name of its own falls back to the program's name in it, and a terminal that a page
 * has not opened yet is connecting rather than a terminal that cannot be named.
 */
export function whereName(state) {
  const session = (state.sessionLabel ?? "").trim();
  const window = (state.windowLabel ?? "").trim();
  const shell = (state.session ?? "").trim();
  const named = [session, window !== "" ? window : shell].filter((each) => each !== "").join(" · ");

  if (named !== "") return named;

  return state.connecting === false ? "Terminal" : "Connecting…";
}

/**
 * Whether a shell ended the way a person ends one, and so whether its panel goes without a word.
 */
export function endedQuietly(state) {
  if (typeof state.signal === "string" && state.signal !== "") return false;

  return state.exitCode === null || state.exitCode === undefined || state.exitCode >= 0;
}

/**
 * The height of the window with no keyboard over it.
 */
export function restingHeight(previous, { height, width, lastWidth, typing }) {
  if (width !== lastWidth) return height;
  if (typing) return previous;

  return previous === 0 ? height : Math.max(previous, height);
}

/**
 * Whether a keyboard made room in the window, and so whether the window says that it is there.
 *
 * It says so in two ways: it is shorter than it was with no keyboard over it, or the visual viewport is shorter than
 * the window. A keyboard that floats over the window does neither, and covers a part of it all the same.
 */
export function madeRoom({ height, rest, viewportHeight, innerHeight, availHeight, coarse }) {
  const dropped = rest > 0 && height < rest - 100;
  const covered = viewportHeight !== undefined && viewportHeight < innerHeight - 100;
  const cramped = coarse === true && availHeight !== undefined && innerHeight < availHeight * 0.72;

  return dropped || covered || cramped;
}

/**
 * Whether a soft keyboard has the window, and so whether the row of keys that it has not got belongs above it.
 *
 * A keyboard that floats over the window makes no room and says nothing about itself, so `screen` is the page's own
 * word for having found one: no room where a keyboard belongs, a key that only a keyboard on the screen could have
 * sent, or the geometry that Chrome on Android reports for one.
 */
export function keyboardShown({
  height,
  rest,
  viewportHeight,
  innerHeight,
  availHeight,
  coarse,
  typing,
  wasUp,
  screen = false,
}) {
  const room = madeRoom({ height, rest, viewportHeight, innerHeight, availHeight, coarse });

  return (room || screen === true) && (typing === true || wasUp === true);
}

/**
 * Which arrow key a drag points to: horizontal movement is favored over vertical by `verticalRatio`, so dragging
 * slightly off-axis along a line stays horizontal and moving up or down takes a deliberate pull.
 */
export function arrowDirection(dx, dy, verticalRatio = 1.4) {
  if (dx === 0 && dy === 0) return null;
  if (Math.abs(dx) >= Math.abs(dy) / verticalRatio) return dx > 0 ? "ArrowRight" : "ArrowLeft";

  return dy > 0 ? "ArrowDown" : "ArrowUp";
}

/**
 * The gesture behind the row's arrow-movement key: hold and drag to step the cursor one cell at a time, or drag past
 * the outer ring to repeat the arrow while held.
 *
 * A short drag steps once per `stepDistance` along the dominant axis and resets the step anchor, so reversing direction
 * steps back cleanly. Dragging at least `repeatDistance` from where the finger landed starts repeating the dominant
 * direction from that origin until the finger pulls back inside the ring or lifts. Vertical movement is scaled by
 * `verticalRatio` so moving up or down requires slightly more drag than left or right.
 */
export class ArrowPad {
  #onKey;
  #onChange;
  #stepDistance;
  #repeatDistance;
  #verticalRatio;
  #repeatInterval;
  #setInterval;
  #clearInterval;

  #active = false;
  #originX = 0;
  #originY = 0;
  #stepX = 0;
  #stepY = 0;
  #direction = null;
  #repeating = false;
  #timer = null;

  /**
   * @param {{
   *   onKey: (key: string) => void,
   *   onChange?: (state: { active: boolean, direction: string | null, repeating: boolean, offsetX: number, offsetY: number }) => void,
   *   stepDistance?: number,
   *   repeatDistance?: number,
   *   verticalRatio?: number,
   *   repeatInterval?: number,
   *   setInterval?: (fn: () => void, ms: number) => any,
   *   clearInterval?: (id: any) => void,
   * }} options
   */
  constructor({
    onKey,
    onChange,
    stepDistance = 14,
    repeatDistance = 44,
    verticalRatio = 1.4,
    repeatInterval = 75,
    setInterval,
    clearInterval,
  }) {
    this.#onKey = onKey;
    this.#onChange = onChange ?? null;
    this.#stepDistance = stepDistance;
    this.#repeatDistance = repeatDistance;
    this.#verticalRatio = verticalRatio;
    this.#repeatInterval = repeatInterval;
    this.#setInterval = setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
    this.#clearInterval = clearInterval ?? ((id) => globalThis.clearInterval(id));
  }

  start(x, y) {
    this.#stopRepeat();
    this.#active = true;
    this.#originX = x;
    this.#originY = y;
    this.#stepX = x;
    this.#stepY = y;
    this.#direction = null;
    this.#notify(0, 0);
  }

  move(x, y) {
    if (!this.#active) return;

    const ox = x - this.#originX;
    const oy = y - this.#originY;
    const soy = oy / this.#verticalRatio;
    const dist = Math.hypot(ox, soy);
    const reach = dist > 0 ? Math.min(dist, this.#repeatDistance) / this.#repeatDistance : 0;
    const offsetX = dist > 0 ? (ox / dist) * reach * 5 : 0;
    const offsetY = dist > 0 ? (soy / dist) * reach * 5 : 0;

    if (dist >= this.#repeatDistance) {
      const dir = arrowDirection(ox, oy, this.#verticalRatio);

      this.#direction = dir;
      this.#stepX = x;
      this.#stepY = y;

      if (!this.#repeating && dir !== null) {
        this.#repeating = true;
        this.#onKey(dir);
        this.#timer = this.#setInterval(() => {
          if (this.#active && this.#repeating && this.#direction !== null) {
            this.#onKey(this.#direction);
          }
        }, this.#repeatInterval);
      }

      this.#notify(offsetX, offsetY);

      return;
    }

    if (this.#repeating) {
      this.#stopRepeat();
      this.#stepX = x;
      this.#stepY = y;
      this.#direction =
        dist >= this.#stepDistance / 2 ? arrowDirection(ox, oy, this.#verticalRatio) : null;
      this.#notify(offsetX, offsetY);

      return;
    }

    const sdx = x - this.#stepX;
    const sdy = y - this.#stepY;
    const stepDist = Math.hypot(sdx, sdy / this.#verticalRatio);

    if (stepDist >= this.#stepDistance) {
      const dir = arrowDirection(sdx, sdy, this.#verticalRatio);
      const steps = Math.floor(stepDist / this.#stepDistance);

      if (dir !== null) {
        for (let i = 0; i < steps; i++) this.#onKey(dir);
        this.#direction = dir;
      }

      this.#stepX = x;
      this.#stepY = y;
    } else if (dist < this.#stepDistance / 2) {
      this.#direction = null;
    }

    this.#notify(offsetX, offsetY);
  }

  stop() {
    if (!this.#active && this.#timer === null) return;

    this.#stopRepeat();
    this.#active = false;
    this.#direction = null;
    this.#notify(0, 0);
  }

  #stopRepeat() {
    if (this.#timer !== null) {
      this.#clearInterval(this.#timer);
      this.#timer = null;
    }

    this.#repeating = false;
  }

  #notify(offsetX, offsetY) {
    this.#onChange?.({
      active: this.#active,
      direction: this.#direction,
      repeating: this.#repeating,
      offsetX,
      offsetY,
    });
  }
}

export class TerminalView {
  #pocket;
  #container;
  #onState;
  #onEnded;
  #target;
  #forgetTarget;
  #state = {};

  #el = null;
  #font = 13;
  #id = null;
  #hostKey = null;
  #sessionId = null;
  #seq = 0;
  #stashed = new Map();
  #stops = [];
  #eventStops = [];
  #keepUntil = 0;
  #grabTimer = null;
  #focusTimer = null;
  #reported = false;
  #opening = false;
  #destroyed = false;
  #flashTimer = null;
  #closeTimer = null;
  #switching = false;
  #held = null;
  #again = false;
  #waiting = [];
  #sending = false;
  #reading = false;

  #onActivate;
  #onSoftKey;
  #onKeymap;

  constructor(
    pocket,
    { container, onState, onEnded, onActivate, onSoftKey, onKeymap, target, forgetTarget },
  ) {
    this.#pocket = pocket;
    this.#container = container;
    this.#onState = onState;
    this.#onEnded = onEnded ?? null;
    this.#onActivate = onActivate ?? null;
    this.#onSoftKey = onSoftKey ?? null;
    this.#onKeymap = onKeymap ?? null;
    this.#target = target ?? (() => ({}));
    this.#forgetTarget = forgetTarget ?? (() => {});
    this.#font = Number(globalThis.localStorage?.getItem("x.rex.font")) || 13;

    this.#build();
  }

  get font() {
    return this.#font;
  }

  /** The pane that this view shows, which a page reads to tell whether a close took the shell that it shows. */
  get pane() {
    return typeof this.#state.pane === "string" ? this.#state.pane : "";
  }

  /** Whether the page has let this view go: a view that is gone has nothing to show and nothing to say. */
  get destroyed() {
    return this.#destroyed;
  }

  #publish(patch) {
    this.#state = { ...this.#state, ...patch };
    this.#onState?.(this.#state);
  }

  #build() {
    const el = document.createElement("rex-terminal");
    el.fontSize = this.#font;
    this.#container.append(el);
    this.#el = el;

    const on = (name, fn) => {
      el.addEventListener(name, fn);
      this.#stops.push(() => el.removeEventListener(name, fn));
    };

    on("rex-input", (event) => {
      const detail = event.detail ?? {};
      this.#send(detail);
      this.#publish({ armed: el.armed });
    });

    on("rex-paste", (event) => {
      const text = event.detail?.text;
      if (typeof text === "string" && text !== "") this.#send({ paste: text });
    });

    on("rex-resize", (event) => {
      const { cols, rows } = event.detail ?? {};
      if (this.#id === null || !cols || !rows) return;
      this.#pocket.api(`terminals/${this.#id}/resize`, { cols, rows }).catch(() => {});
    });

    on("rex-focus", (event) => {
      const inside = event.detail?.inside === true;
      if (inside) this.#onActivate?.();
      this.#reportFocus(inside);

      if (!inside) {
        clearTimeout(this.#grabTimer);
        // Back inside this same breath first: a focus asked for in a timer after the blur is one no keyboard
        // answers, and the keyboard is gone by then. The timer stays for a browser that ignores a focus asked
        // for during the blur itself.
        if (!this.#destroyed && Date.now() < this.#keepUntil && !el.hasFocus()) {
          el.focus();
          this.#grabTimer = setTimeout(() => {
            if (!this.#destroyed && Date.now() < this.#keepUntil && !el.hasFocus()) {
              el.focus();
            }
          }, 0);
        }
      }
    });

    on("rex-title", (event) => {
      const title = event.detail?.title;
      if (typeof title === "string" && title !== "" && !this.#state.owned) {
        this.#publish({ session: title });
      }
    });

    on("rex-armed", (event) => {
      this.#publish({ armed: event.detail?.armed ?? {} });
    });

    // A key that only a keyboard on the screen could have sent, which may be one that floats over the window and
    // leaves the window as tall as it was.
    on("rex-soft-key", () => {
      this.#onSoftKey?.();
    });

    // A Control+Shift chord completed with the row's armed modifiers: the code is the page's to answer.
    on("rex-keymap", (event) => {
      this.#onKeymap?.(event.detail ?? {});
    });

    on("rex-clipboard-write", (event) => {
      const { text, silent } = event.detail ?? {};
      if (typeof text !== "string" || text === "") return;

      if (silent) {
        void this.#writeClipboard(text);
      } else {
        void this.#copy(text);
      }
    });

    on("rex-clipboard-read", (event) => {
      void this.#answerClipboard(event.detail?.selection ?? "c");
    });

    on("rex-font-change", (event) => {
      const next = Number(event.detail?.fontSize);
      if (!Number.isFinite(next)) return;
      this.#font = next;
      globalThis.localStorage?.setItem("x.rex.font", String(next));
      this.#flash(`${next}px`);
    });

    const onShow = () => {
      if (document.visibilityState === "visible") void this.#refresh(true);
    };
    document.addEventListener("visibilitychange", onShow);
    this.#stops.push(() => document.removeEventListener("visibilitychange", onShow));
  }

  press(key, text) {
    this.#el?.pressKey(key, text);
    this.#publish({ armed: this.#el?.armed ?? {} });
  }

  arm(name) {
    if (this.#el === null) return;
    const armed = this.#el.toggleArm(name);
    this.#publish({ armed });
  }

  setFont(delta) {
    if (this.#el === null) return;
    this.#el.setFontSize(this.#font + delta);
    this.#font = this.#el.fontSize;
    globalThis.localStorage?.setItem("x.rex.font", String(this.#font));
    this.#flash(`${this.#font}px`);
  }

  async pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text !== "") {
        this.#send({ paste: text });
        this.#flash(`Pasted ${text.length} chars`);
      }
    } catch {
      this.#flash("Clipboard access blocked");
    }
  }

  blur() {
    this.#keepUntil = 0;
    clearTimeout(this.#grabTimer);
    this.#el?.blur();
  }

  keepKeys() {
    this.#keepUntil = Date.now() + 800;
  }

  focus() {
    this.#el?.focus();
  }

  bell() {
    this.#el?.bell();
  }

  #reportFocus(inside) {
    if (this.#id === null || this.#destroyed) return;

    clearTimeout(this.#focusTimer);
    // Report focus-in immediately so Rex claims size ownership and resizes TUIs before the first keystroke;
    // debounce focus-out slightly so tapping a toolbar key does not flicker focus.
    const delay = inside ? 0 : 250;
    this.#focusTimer = setTimeout(() => {
      if (inside === this.#reported) return;
      this.#reported = inside;
      this.#pocket.api(`terminals/${this.#id}/focus`, { inside }).catch(() => {});
    }, delay);
  }

  async #copy(text) {
    const ok = await this.#writeClipboard(text);
    this.#flash(ok ? `Copied ${text.length} chars` : "Could not copy");
  }

  async #writeClipboard(text) {
    const written = await Promise.race([
      navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      ),
      new Promise((resolve) => setTimeout(() => resolve(false), 1200)),
    ]);

    if (written) return true;

    try {
      const holder = document.createElement("textarea");
      holder.value = text;
      holder.setAttribute("readonly", "true");
      holder.style.position = "fixed";
      holder.style.opacity = "0";
      document.body.append(holder);
      holder.select();
      const ok = document.execCommand("copy");
      holder.remove();

      return ok;
    } catch {
      return false;
    }
  }

  async #answerClipboard(selection) {
    let text = "";

    try {
      text = await navigator.clipboard.readText();
    } catch {
      this.#flash("Could not read clipboard");
    }

    if (this.#id === null) return;
    await this.#pocket.api(`terminals/${this.#id}/clipboard`, { selection, text }).catch(() => {});
  }

  #flash(message) {
    clearTimeout(this.#flashTimer);
    this.#publish({ flash: message });
    this.#flashTimer = setTimeout(() => {
      this.#flashTimer = null;
      this.#publish({ flash: null });
    }, 2000);
  }

  #send(body) {
    if (this.#id === null || this.#destroyed) return;

    const last = this.#waiting.at(-1);

    if (body.text !== undefined && last?.text !== undefined) last.text += body.text;
    else this.#waiting.push({ ...body });

    void this.#flush();
  }

  async #flush() {
    if (this.#sending) return;
    this.#sending = true;

    try {
      for (let body = this.#waiting.shift(); body !== undefined; body = this.#waiting.shift()) {
        const path = body.paste === undefined ? "input" : "paste";
        const sent = body.paste === undefined ? body : { text: body.paste };

        await this.#pocket.api(`terminals/${this.#id}/${path}`, sent).catch(() => {});
      }
    } finally {
      this.#sending = false;
    }
  }

  async open(asNew = false) {
    if (this.#opening) return;

    this.#opening = true;
    this.#publish({ error: null, connecting: true });

    if (this.#eventStops.length === 0) {
      this.#eventStops.push(
        this.#pocket.on("data", ({ id, seq, data, title }) => {
          if (this.#id === null || id !== this.#id) {
            const list = this.#stashed.get(id) ?? [];
            list.push({ seq, data });
            if (list.length > 64) list.shift();
            this.#stashed.set(id, list);

            return;
          }

          if (typeof seq === "number" && seq <= this.#seq) return;
          if (typeof seq === "number") this.#seq = seq;

          this.#el?.writeBase64(data);

          if (typeof title === "string" && title !== "" && title !== this.#state.session) {
            this.#publish({ session: title });
          }
        }),
        this.#pocket.on("exit", ({ id, code, signal }) => {
          if (id !== this.#id) return;

          this.#publish({ alive: false, exitCode: code, signal });

          if (endedQuietly({ exitCode: code, signal })) this.#closeSoon(id);
        }),
        this.#pocket.on("notice", ({ id, kind, message }) => {
          if (id !== "" && id !== this.#id) return;

          if (kind === "bell") {
            this.bell();

            return;
          }

          this.#publish({ notice: message });
        }),
        this.#pocket.on("status", ({ id, status, message }) => {
          if (id !== this.#id) return;
          if (status === "blocked" || status === "error" || status === "done") {
            this.#flash(message || status);
          }
        }),
      );
    }

    try {
      const asked = this.#target();
      const fit = this.#el?.fit(false) ?? { cols: 80, rows: 24 };

      const answer = await this.#pocket.api(
        "terminals",
        {
          ...asked,
          conversation: this.#pocket.conversationId() ?? undefined,
          ...(asNew ? { new: true } : {}),
          ...fit,
        },
        { method: "POST" },
      );

      if (
        typeof asked.block === "string" &&
        asked.block !== "" &&
        answer.terminal.block !== asked.block
      ) {
        this.#forgetTarget();
      }

      if (this.#destroyed) {
        void this.#pocket
          .api(`terminals/${answer.terminal.id}`, undefined, { method: "DELETE" })
          .catch(() => {});

        return;
      }

      this.#adopt(answer);
    } catch (error) {
      if (!this.#destroyed) this.#publish({ error: error.message, connecting: false });
    } finally {
      this.#opening = false;

      // A switch that landed while this open was reading the pick is the open that comes after it.
      if (this.#again) {
        this.#again = false;
        await this.switchTarget();
      }
    }
  }

  #adopt(answer) {
    this.#id = answer.terminal.id;
    this.#hostKey = answer.terminal.host ?? null;
    this.#sessionId = answer.terminal.session ?? null;
    this.#seq = answer.snapshot?.seq ?? 0;
    this.#held = null;

    this.#publish({
      id: this.#id,
      host: answer.terminal.hostLabel ?? "",
      hostKey: this.#hostKey ?? "",
      sessionId: this.#sessionId ?? "",
      // The names that the bar shows: the session's, the window's, and, for a window that has none, the shell's own.
      session: answer.terminal.shellTitle ?? "",
      sessionLabel: answer.terminal.sessionLabel ?? "",
      windowLabel: answer.terminal.windowLabel ?? "",
      pane: answer.terminal.block ?? "",
      panes: Array.isArray(answer.panes) ? answer.panes : [],
      layout: answer.layout ?? null,
      zoomed: answer.zoomed ?? null,
      owned: answer.terminal.owned === true,
      alive: answer.terminal.alive !== false,
      exitCode: answer.terminal.exitCode ?? null,
      signal: answer.terminal.signal ?? null,
      connecting: false,
      error: null,
      notice: null,
    });

    // Fit to the current container dimensions before writing the snapshot so xterm does not
    // reflow or shift cursor rows on the next animation frame.
    this.#el?.fit(false);
    this.#el?.resetAndWriteBase64(answer.snapshot?.data ?? "");

    const stashed = this.#stashed.get(this.#id);
    this.#stashed.delete(this.#id);

    if (stashed) {
      for (const item of stashed) {
        if (typeof item.seq === "number" && item.seq <= this.#seq) continue;
        if (typeof item.seq === "number") this.#seq = item.seq;
        this.#el?.writeBase64(item.data);
      }
    }

    requestAnimationFrame(() => this.#el?.fit(true));
  }

  /**
   * Says that the shell that it showed ended by itself, unless the page has moved to another shell in the meantime, or
   * a person asked for that end: a shell that a person closed in the picker ends too, and the page opens what is left
   * instead.
   *
   * A pane is one of a window's, so it is the window that says whether anything is left: the page is told what the
   * window holds now, and shows another pane of it rather than closing the panel that holds them all.
   */
  #closeSoon(id) {
    clearTimeout(this.#closeTimer);

    this.#closeTimer = setTimeout(() => {
      this.#closeTimer = null;

      if (this.#destroyed || this.#switching || this.#held === id || this.#id !== id) return;

      void this.#settle(id);
    }, 250);
  }

  async #settle(id) {
    const found = await this.#windowPanes();

    if (this.#destroyed || this.#id !== id) return;

    this.#onEnded?.(found);
  }

  /**
   * The panes that the window of this shell holds now, or `null` when the module no longer watches the terminal: a
   * terminal that a person ended is not one that can say what is left of its window.
   */
  async #windowPanes() {
    if (this.#id === null) return null;

    try {
      const answer = await this.#pocket.api(`terminals/${this.#id}/panes`);

      return {
        windowLabel: answer.windowLabel ?? "",
        panes: Array.isArray(answer.panes) ? answer.panes : [],
        layout: answer.layout ?? null,
        zoomed: answer.zoomed ?? null,
      };
    } catch {
      return null;
    }
  }

  /**
   * The panes that the window holds now, published for the page that draws them.
   *
   * A pane that another program closed is one that this view was told nothing about: the page reads the window again,
   * so that a leaf of a pane that is gone does not stay in the drawing of it.
   */
  async refreshPanes() {
    if (this.#id === null || this.#opening || this.#destroyed) return null;

    const found = await this.#windowPanes();

    if (found === null || this.#destroyed) return null;

    this.#publish(found);

    return found;
  }

  async #refresh(fresh = false) {
    if (this.#id === null || this.#reading || this.#destroyed) return;
    this.#reading = true;

    try {
      const path = fresh ? `terminals/${this.#id}?fresh=1` : `terminals/${this.#id}`;
      const answer = await this.#pocket.api(path);

      if (this.#destroyed || answer.terminal?.id !== this.#id) return;

      this.#seq = answer.snapshot?.seq ?? this.#seq;
      // Fit to the current container dimensions before writing the snapshot so xterm does not
      // reflow or shift cursor rows on the next animation frame.
      this.#el?.fit(false);
      this.#el?.resetAndWriteBase64(answer.snapshot?.data ?? "");
    } catch {
      // Keep showing what we have if offline; next visibility change will retry.
    } finally {
      this.#reading = false;
    }
  }

  async restart() {
    if (this.#id !== null) {
      void this.#pocket
        .api(`terminals/${this.#id}`, undefined, { method: "DELETE" })
        .catch(() => {});
      this.#id = null;
    }

    await this.open(true);
  }

  async newPane(direction = "right") {
    if (this.#id === null || this.#opening || this.#destroyed) return;

    this.#opening = true;
    this.#publish({ error: null });

    try {
      const answer = await this.#pocket.api(
        `terminals/${this.#id}/panes`,
        { direction },
        { method: "POST" },
      );

      if (this.#destroyed) return;

      if (this.#hostKey !== null && this.#sessionId !== null && answer.terminal?.block) {
        globalThis.localStorage?.setItem(
          targetKeyOf(this.#pocket),
          JSON.stringify({
            host: this.#hostKey,
            session: this.#sessionId,
            block: answer.terminal.block,
          }),
        );
      }

      this.#adopt(answer);
    } catch (error) {
      if (!this.#destroyed) this.#publish({ error: error.message });
    } finally {
      this.#opening = false;
    }
  }

  async switchPane(block) {
    if (!block || this.#destroyed) return;

    // The pick is written before an open that is in flight reads it, so that the open that comes after it shows the
    // pane that was asked for.
    if (this.#hostKey !== null && this.#sessionId !== null) {
      globalThis.localStorage?.setItem(
        targetKeyOf(this.#pocket),
        JSON.stringify({ host: this.#hostKey, session: this.#sessionId, block }),
      );
    }

    if (this.#opening) {
      this.#again = true;

      return;
    }

    if (block === this.#state.pane) return;

    await this.open(false);
  }

  /**
   * Closes a pane of the window and says what the window holds now, or `null` when the pane did not close.
   *
   * A pane is one of a window's, and closing one is not closing the window: the page decides what to show next from
   * what is left, and closes the panel only when nothing is.
   */
  async closePane(block) {
    if (!block || this.#id === null || this.#opening || this.#destroyed) return null;

    try {
      const answer = await this.#pocket.api(
        `terminals/${this.#id}/panes/${encodeURIComponent(block)}`,
        undefined,
        {
          method: "DELETE",
        },
      );

      if (this.#destroyed) return null;

      const found = {
        panes: Array.isArray(answer.panes) ? answer.panes : [],
        layout: answer.layout ?? null,
        zoomed: answer.zoomed ?? null,
      };

      // The pane that this view showed may be the one that closed, and a view that still says that it shows it would
      // answer for a shell that is gone.
      this.#publish(found);

      return found;
    } catch (error) {
      if (!this.#destroyed) this.#publish({ error: error.message });

      return null;
    }
  }

  /**
   * Says that the shell that is shown is about to end because a person asked for it, so that its end does not close
   * the panel under the picker. The page that asked opens another shell in its place.
   */
  hold() {
    this.#held = this.#id;
    clearTimeout(this.#closeTimer);
    this.#closeTimer = null;
  }

  /** Says that the end that a view was told to hold is over: the next end of the shell shown is read again. */
  release() {
    this.#held = null;
  }

  /** Re-opens on whatever target is now stored in localStorage (used by the in-place quick switcher). */
  async switchTarget() {
    if (this.#destroyed) return;

    // A shell that the picker closed has already ended, and that end must not close the panel under the picker: the
    // page moves to the target that is left.
    clearTimeout(this.#closeTimer);
    this.#closeTimer = null;

    // An open that is in flight read the pick when it started, so a switch that lands during it comes after it.
    if (this.#opening) {
      this.#again = true;

      return;
    }

    this.#switching = true;

    try {
      await this.open(false);
    } finally {
      this.#switching = false;
    }
  }

  destroy() {
    this.#destroyed = true;
    clearTimeout(this.#grabTimer);
    clearTimeout(this.#focusTimer);
    clearTimeout(this.#flashTimer);
    clearTimeout(this.#closeTimer);

    for (const stop of this.#eventStops.splice(0)) stop();
    for (const stop of this.#stops.splice(0)) stop();

    this.#el?.remove();
    this.#el = null;
  }
}
