/**
 * The arithmetic of the page against a keyboard that covers the window rather than changing it.
 *
 * The page puts this number on the screen in a browser, and `browser.test.ts` holds it there against a real shell. This
 * one keeps the arithmetic honest where a browser does not go: a box that begins above the part that a keyboard leaves,
 * and a keyboard that covers all of it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ArrowPad,
  arrowDirection,
  keyboardShown,
  madeRoom,
  roomHeight,
  tabletKeyboardHeight,
  visibleHeight,
  whereName,
} from "../extensions/rex/terminal.js";
import {
  clampFontSize,
  decodeBase64Bytes,
  isTerminalReply,
  TouchPan,
} from "../extensions/rex/rex-terminal.js";

describe("the part of a box that is in sight", () => {
  test("is the whole box when the window is not covered", () => {
    expect(visibleHeight({ top: 0, bottom: 800 }, { top: 0, height: 800 })).toBe(800);
  });

  test("ends where the keyboard begins", () => {
    expect(visibleHeight({ top: 0, bottom: 800 }, { top: 0, height: 500 })).toBe(500);
  });

  test("begins where the part that is left begins, when a box starts above it", () => {
    expect(visibleHeight({ top: 0, bottom: 800 }, { top: 200, height: 300 })).toBe(300);
  });

  test("is nothing when the keyboard covers the whole box", () => {
    expect(visibleHeight({ top: 0, bottom: 800 }, { top: 0, height: 0 })).toBe(0);
    expect(visibleHeight({ top: 900, bottom: 1000 }, { top: 0, height: 800 })).toBe(0);
  });

  test("keeps a box that fits inside the part that is left, and no more", () => {
    expect(visibleHeight({ top: 100, bottom: 300 }, { top: 0, height: 800 })).toBe(200);
  });
});

describe("the room that the window leaves the page", () => {
  test("is the whole box when the window shows all of it", () => {
    expect(roomHeight({ top: 0, bottom: 600 }, { top: 0, height: 800 })).toBe(600);
  });

  test("ends above the row of keys that a tablet keeps under the window", () => {
    // A hardware keyboard on an Android tablet leaves a row of keys there, and the window stays as tall as it was.
    expect(roomHeight({ top: 0, bottom: 600 }, { top: 0, height: 552 })).toBe(552);
  });

  test("is nothing to add up when the window has no visual viewport", () => {
    expect(roomHeight({ top: 0, bottom: 600 }, null)).toBeNull();
  });

  test("is the box again when a person has zoomed into the window", () => {
    expect(roomHeight({ top: 0, bottom: 600 }, { top: 0, height: 300, scale: 2 })).toBeNull();
  });
});

describe("a tablet keyboard that the viewport never heard of", () => {
  test("is allowed for portrait and landscape, at the upper end", () => {
    expect(tabletKeyboardHeight({ width: 820, height: 1180, fine: false })).toBe(430);
    expect(tabletKeyboardHeight({ width: 1180, height: 820, fine: false })).toBe(360);
  });

  test("is nothing on a phone, whose keyboard shrinks the viewport itself", () => {
    expect(tabletKeyboardHeight({ width: 390, height: 844, fine: false })).toBe(0);
  });

  test("is nothing with a fine pointer, whose keyboard is the shortcut bar", () => {
    expect(tabletKeyboardHeight({ width: 820, height: 1180, fine: true })).toBe(0);
  });
});

describe("the name in the bar", () => {
  test("names the session and the window that the terminal shows, and not the pane", () => {
    expect(
      whereName({
        host: "frame",
        sessionLabel: "Pi Pocket",
        windowLabel: "next@pi-pocket-rex",
        session: "Tillit",
        connecting: false,
      }),
    ).toBe("Pi Pocket · next@pi-pocket-rex");
  });

  test("names the window alone when the session is not known", () => {
    expect(
      whereName({
        host: "frame",
        windowLabel: "Their own",
        session: "vim README.md",
        connecting: false,
      }),
    ).toBe("Their own");
  });

  test("names the shell that a window without a name of its own holds", () => {
    expect(
      whereName({
        host: "frame",
        sessionLabel: "Pi Pocket",
        session: "vim README.md",
        connecting: false,
      }),
    ).toBe("Pi Pocket · vim README.md");
  });

  test("names the window or the pane that the terminal shows, when it has neither name", () => {
    expect(whereName({ host: "frame", session: "close@pi-pocket-rex", connecting: false })).toBe(
      "close@pi-pocket-rex",
    );
    expect(whereName({ host: "frame", session: "vim README.md", connecting: false })).toBe(
      "vim README.md",
    );
  });

  test("says that it is connecting until it has a name", () => {
    // A page that has not opened a terminal yet, and one whose open has not answered.
    expect(whereName({})).toBe("Connecting…");
    expect(whereName({ host: "frame", connecting: true })).toBe("Connecting…");
  });

  test("names no terminal only when an open answered with none", () => {
    expect(whereName({ host: "frame", connecting: false })).toBe("Terminal");
  });
});

describe("rex-terminal helpers", () => {
  test("filters terminal query auto-replies while passing normal input", () => {
    expect(isTerminalReply("\x1b[21;1R")).toBe(true);
    expect(isTerminalReply("\x1b[?1;2c")).toBe(true);
    expect(isTerminalReply("\x1b[>0;276;0c")).toBe(true);
    expect(isTerminalReply("\x1b[0n")).toBe(true);
    expect(isTerminalReply("\x1b]11;rgb:1414/1414/1616\x1b\\")).toBe(true);

    expect(isTerminalReply("ls -la\r")).toBe(false);
    expect(isTerminalReply("\x1b[A")).toBe(false);
    expect(isTerminalReply("\x1b[<0;12;5M")).toBe(false);
    expect(isTerminalReply("\x03")).toBe(false);
  });

  test("decodes base64 VT payloads into Uint8Array", () => {
    const bytes = decodeBase64Bytes(Buffer.from("hello\r\n", "utf8").toString("base64"));

    expect(new TextDecoder().decode(bytes)).toBe("hello\r\n");
    expect(decodeBase64Bytes("").length).toBe(0);
  });

  test("clamps font sizes into a readable mobile/desktop range", () => {
    expect(clampFontSize(4)).toBe(9);
    expect(clampFontSize(14.6)).toBe(15);
    expect(clampFontSize(40)).toBe(28);
  });
});

/**
 * The rule that draws the words a soft keyboard is still composing. xterm's own stylesheet paints them black on white,
 * whatever the theme is, and it cannot be edited here because the package copies it; the page's rule names a class more
 * than `.xterm .composition-view`, so it wins. A browser would show the result; what decides it is a stylesheet, so
 * this reads the rule.
 */
function compositionRule(): string {
  const css = readFileSync(
    join(import.meta.dir, "..", "extensions", "rex", "terminal.css"),
    "utf8",
  );

  return /\.rex-term-inner\s+\.xterm\s+\.composition-view\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
}

describe("the room that a keyboard makes in the window", () => {
  const window = {
    height: 900,
    rest: 900,
    viewportHeight: 900,
    innerHeight: 900,
    availHeight: 1000,
    coarse: true,
  };

  test("is none while the window is as tall as it was", () => {
    // A keyboard that floats over the window is this: nothing about the window says that it is there.
    expect(madeRoom(window)).toBe(false);
  });

  test("is what a keyboard took from the window's own height", () => {
    expect(madeRoom({ ...window, height: 700 })).toBe(true);
  });

  test("is what a visual viewport leaves", () => {
    expect(madeRoom({ ...window, viewportHeight: 500 })).toBe(true);
  });
});

describe("the row of keys that a soft keyboard has not got", () => {
  // A window that no keyboard has changed: 900 tall, and the screen above it says the same.
  const window = {
    height: 900,
    rest: 900,
    viewportHeight: 900,
    innerHeight: 900,
    availHeight: 1000,
    coarse: true,
    typing: true,
    wasUp: false,
  };

  test("belongs above a keyboard that floats over a window it did not change", () => {
    expect(keyboardShown({ ...window, screen: true })).toBe(true);
  });

  test("belongs above a keyboard that made the window shorter", () => {
    expect(keyboardShown({ ...window, height: 700, rest: 900 })).toBe(true);
    expect(keyboardShown({ ...window, viewportHeight: 500 })).toBe(true);
  });

  test("stays away for a hardware keyboard, which changes nothing and sends presses", () => {
    expect(keyboardShown({ ...window, screen: false })).toBe(false);
  });

  test("stays away from a field that is not the terminal's", () => {
    expect(keyboardShown({ ...window, screen: true, typing: false })).toBe(false);
  });
});

describe("the words a keyboard is still composing", () => {
  test("are drawn in the terminal's own colors, not xterm's black on white", () => {
    const rule = compositionRule();

    expect(rule).toContain("background: var(--bg)");
    expect(rule).toContain("color: var(--text)");
  });
});

describe("the arrow-movement key", () => {
  function makePad() {
    const keys: string[] = [];
    const states: Array<{ active: boolean; direction: string | null; repeating: boolean }> = [];
    let tick: (() => void) | null = null;
    let cleared = 0;

    const pad = new ArrowPad({
      onKey: (key: string) => keys.push(key),
      onChange: (state: { active: boolean; direction: string | null; repeating: boolean }) =>
        states.push(state),
      setInterval: (fn: () => void) => {
        tick = fn;

        return 1;
      },
      clearInterval: () => {
        tick = null;
        cleared++;
      },
    });

    return { pad, keys, states, fire: () => tick?.(), cleared: () => cleared };
  }

  test("picks the arrow on the favored axis, requiring a stronger vertical pull", () => {
    expect(arrowDirection(0, 0)).toBeNull();
    expect(arrowDirection(10, 4)).toBe("ArrowRight");
    expect(arrowDirection(-10, -4)).toBe("ArrowLeft");
    expect(arrowDirection(10, 12)).toBe("ArrowRight");
    expect(arrowDirection(3, -12)).toBe("ArrowUp");
    expect(arrowDirection(-3, 12)).toBe("ArrowDown");
  });

  test("ignores a small tremor within the deadzone", () => {
    const { pad, keys } = makePad();

    pad.start(100, 100);
    pad.move(105, 104);
    pad.move(96, 98);
    pad.stop();

    expect(keys).toEqual([]);
  });

  test("steps one arrow per threshold and reverses cleanly", () => {
    const { pad, keys } = makePad();

    pad.start(100, 100);
    pad.move(115, 100);
    pad.move(130, 100);
    pad.move(115, 100);
    pad.move(115, 79);
    pad.move(115, 100);
    pad.stop();

    expect(keys).toEqual(["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"]);
  });

  test("requires more drag to step or repeat vertically than horizontally", () => {
    const { pad, keys, fire } = makePad();

    pad.start(100, 100);
    // 15px steps horizontally, but does not step vertically yet.
    pad.move(100, 85);
    expect(keys).toEqual([]);

    // 20px crosses the vertical step threshold.
    pad.move(100, 80);
    expect(keys).toEqual(["ArrowUp"]);

    // 50px repeats horizontally, but stays in single-step mode vertically.
    pad.move(100, 50);
    fire();
    expect(keys).toEqual(["ArrowUp", "ArrowUp"]);

    // 65px crosses the vertical repeat ring.
    pad.move(100, 35);
    fire();
    pad.stop();
    expect(keys).toEqual(["ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp"]);
  });

  test("repeats while held past the outer ring and switches direction on the fly", () => {
    const { pad, keys, states, fire } = makePad();

    pad.start(100, 100);
    pad.move(150, 100);
    fire();
    fire();
    pad.move(100, 35);
    fire();
    pad.stop();
    fire();

    expect(keys).toEqual(["ArrowRight", "ArrowRight", "ArrowRight", "ArrowUp"]);
    expect(states.at(-1)).toMatchObject({ active: false, direction: null, repeating: false });
  });

  test("stops repeating when the finger pulls back inside the ring", () => {
    const { pad, keys, fire, cleared } = makePad();

    pad.start(100, 100);
    pad.move(150, 100);
    fire();
    pad.move(120, 100);
    fire();
    pad.move(105, 100);
    pad.stop();

    expect(keys).toEqual(["ArrowRight", "ArrowRight", "ArrowLeft"]);
    expect(cleared()).toBe(1);
  });

  test("ignores moves after stop", () => {
    const { pad, keys } = makePad();

    pad.start(100, 100);
    pad.stop();
    pad.move(160, 100);

    expect(keys).toEqual([]);
  });
});

describe("a finger on the screen", () => {
  /** A pan of a view whose lines are 16 pixels tall. */
  const pan = () => {
    const touch = new TouchPan();

    touch.line = 16;

    return touch;
  };

  test("moves the view a line for each line that the finger travels", () => {
    const touch = pan();

    touch.start(200, 0);

    // Up the screen is the newer part of the scrollback, which is a view that scrolls down.
    expect(touch.move(184, 16)).toBe(1);
    expect(touch.move(200, 32)).toBe(-1);
  });

  test("keeps the part of a line that is left over for the next move", () => {
    const touch = pan();

    touch.start(200, 0);

    expect(touch.move(184, 16)).toBe(1);
    expect(touch.move(176, 32)).toBe(0);
    expect(touch.move(168, 48)).toBe(1);
  });

  test("is not a drag until the finger has travelled far enough to be one", () => {
    const touch = pan();

    touch.start(200, 0);

    expect(touch.move(204, 16)).toBe(0);
    expect(touch.move(207, 32)).toBe(0);
    expect(touch.moving).toBe(false);

    expect(touch.move(208, 48)).toBe(0);
    expect(touch.moving).toBe(true);
  });

  test("follows the height of a line when the font changes", () => {
    const touch = pan();

    touch.line = 32;
    touch.start(200, 0);

    expect(touch.move(168, 16)).toBe(1);
  });

  test("keeps the view where it is when the finger stops", () => {
    const touch = pan();

    touch.start(200, 0);
    touch.move(184, 200);
    touch.end(400);

    expect(touch.throwing).toBe(false);
    expect(touch.coast(416)).toBe(0);
  });

  test("throws the view on at the speed that the finger left at", () => {
    const touch = pan();

    touch.start(100, 0);
    touch.move(90, 10);
    touch.move(80, 20);
    touch.end(20);

    expect(touch.throwing).toBe(true);

    // A pixel a millisecond for the 16 milliseconds of a frame is a line of a 16-pixel view.
    expect(touch.coast(36)).toBe(1);
    expect(touch.throwing).toBe(true);
  });

  test("coasts to a stop, and no further than its speed is worth", () => {
    const touch = pan();

    touch.start(100, 0);
    touch.move(90, 10);
    touch.move(80, 20);
    touch.end(20);

    let lines = 0;
    let now = 20;

    while (touch.throwing) {
      now += 16;
      lines += touch.coast(now);
    }

    // 1 pixel a millisecond for the 325 milliseconds of a throw is about 20 lines of 16 pixels.
    expect(lines).toBeGreaterThan(14);
    expect(lines).toBeLessThan(21);
  });

  test("takes the view from a throw when a finger comes down again", () => {
    const touch = pan();

    touch.start(100, 0);
    touch.move(80, 10);
    touch.end(10);
    expect(touch.throwing).toBe(true);

    touch.start(300, 20);

    expect(touch.throwing).toBe(false);
    expect(touch.move(316, 36)).toBe(0);
    expect(touch.move(332, 52)).toBe(-1);
  });

  test("stops where it is when a second finger makes the gesture a pinch", () => {
    const touch = pan();

    touch.start(100, 0);
    touch.move(80, 10);
    touch.cancel();

    expect(touch.moving).toBe(false);
    expect(touch.throwing).toBe(false);
  });
});
