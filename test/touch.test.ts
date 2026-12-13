/**
 * A finger on the terminal, in a real browser and against a real shell.
 *
 * `browser.test.ts` drives the page that a person uses, and it is written for the screen that the page drew before
 * xterm.js: this one names the terminal itself, so that the gesture is held to what a person sees and not to the DOM
 * under it. It covers the scrollback, the throw after the finger leaves, the tap that still gives the keys, and the
 * arrows that a program on the other screen takes in place of a scroll.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

const PORT = Number(process.env.REX_TOUCH_PORT ?? 4721);
const URL_BASE = `http://127.0.0.1:${PORT}`;
const LESS = Bun.which("less");

/** The part of a line that a test reads, and the part of the terminal that it asks. */
interface SeenLine {
  translateToString(trim?: boolean): string;
}

interface SeenTerminal {
  rows: number;
  options: { smoothScrollDuration: number };
  buffer: {
    active: {
      type: string;
      viewportY: number;
      baseY: number;
      length: number;
      getLine(y: number): SeenLine | undefined;
    };
  };
  input(data: string): void;
  scrollToBottom(): void;
}

let server: Bun.Subprocess<"ignore", "ignore", "inherit">;
let browser: Browser;

/** The Chromium on this machine: the one that Pi Pocket uses for its browser, or one of the usual names. */
function chromePath(): string {
  const named = process.env.CHROME_PATH;

  if (named !== undefined) return named;

  for (const candidate of [
    "/opt/chromium/1731015/chrome-linux/chrome",
    "/opt/chromium/1731004/chrome-linux/chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ]) {
    if (Bun.file(candidate).size > 0) return candidate;
  }

  throw new Error("No Chromium found: set CHROME_PATH to one.");
}

beforeAll(async () => {
  server = Bun.spawn(["bun", "run", join(import.meta.dir, "..", "scripts", "preview.ts")], {
    env: { ...process.env, PORT: String(PORT) },
    stdout: "ignore",
    stderr: "inherit",
  });

  const deadline = Date.now() + 20_000;

  for (;;) {
    try {
      const answer = await fetch(`${URL_BASE}/api/x/rex/terminals`);

      if (answer.ok) break;
    } catch {
      // Not up yet.
    }

    if (Date.now() > deadline) throw new Error("The preview server did not start.");
    await Bun.sleep(100);
  }

  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
}, 40_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** A phone: a narrow window, a touch screen, and the terminal that the conversation shows. */
async function openPhone(): Promise<Page> {
  const page = await browser.newPage();

  await page.setViewport({
    width: 390,
    height: 844,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  await page.goto(`${URL_BASE}/?panel=terminal`, { waitUntil: "networkidle2" });
  await page.waitForSelector(".rex-term-host .xterm");
  await settle(page, 800);

  return page;
}

function settle(page: Page, ms = 250): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What the terminal says about itself, as a test can see it. */
const state = (page: Page) =>
  page.evaluate(() => {
    const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
      .terminal;
    const buffer = term.buffer.active;

    return {
      type: buffer.type,
      viewportY: buffer.viewportY,
      baseY: buffer.baseY,
      focused: document.activeElement?.className ?? "",
      pageY: window.scrollY,
      smooth: term.options.smoothScrollDuration,
    };
  });

/** Waits until the screen of a program holds a line whose text is this one, exactly. */
async function waitForLine(page: Page, text: string): Promise<void> {
  await page.waitForFunction(
    (wanted) => {
      const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
        ?.terminal;
      const buffer = term?.buffer.active;

      if (buffer === undefined) return false;

      for (let y = 0; y < buffer.length; y += 1) {
        if ((buffer.getLine(y)?.translateToString(true) ?? "").trim() === wanted) return true;
      }

      return false;
    },
    { timeout: 15_000 },
    text,
  );
}

/** Waits until no throw is left and the terminal's own smooth scroll is back. */
async function waitForSettled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
        ?.terminal;

      return term?.options.smoothScrollDuration === 90;
    },
    { timeout: 8_000 },
  );
}

/** A command in the shell, as the keys of a keyboard send it, and the prompt at the bottom afterwards. */
async function run(page: Page, command: string): Promise<void> {
  await page.evaluate((line) => {
    const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
      .terminal;

    term.input(`${line}\n`);
    term.scrollToBottom();
  }, command);
}

/** Text to the shell without the end of a line: a key that a full-screen program wants on its own. */
async function send(page: Page, text: string): Promise<void> {
  await page.evaluate((line) => {
    const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
      .terminal;

    term.input(line);
  }, text);
}

/** A finger that travels from one height of the screen to another. */
async function drag(page: Page, fromY: number, toY: number, steps = 10): Promise<void> {
  await page.touchscreen.touchStart(200, fromY);

  for (let step = 1; step <= steps; step += 1) {
    await page.touchscreen.touchMove(200, Math.round(fromY + ((toY - fromY) * step) / steps));
  }

  await page.touchscreen.touchEnd();
}

/** The text of the rows that are in sight, from the top of the screen down. */
const visible = (page: Page, rows = 3) =>
  page.evaluate((count) => {
    const term = (document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal })
      .terminal;
    const buffer = term.buffer.active;
    const lines: string[] = [];

    for (let y = 0; y < count; y += 1) {
      lines.push((buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? "").trim());
    }

    return lines;
  }, rows);

describe("a finger on the terminal", () => {
  test("moves the scrollback, and leaves the page where it is", async () => {
    const page = await openPhone();

    await run(page, "clear; seq 1 120");
    await waitForLine(page, "120");
    await settle(page, 500);

    const before = await state(page);

    expect(before.viewportY).toBe(before.baseY);

    // A finger that travels down the screen uncovers what is above the prompt.
    await drag(page, 260, 420);
    const atEnd = await state(page);

    await waitForSettled(page);
    const after = await state(page);

    expect(atEnd.viewportY).toBeLessThan(before.baseY);
    expect(after.pageY).toBe(0);
    expect(after.focused).not.toContain("xterm-helper-textarea");
    expect(after.smooth).toBe(90);

    await page.close();
  }, 30_000);

  test("throws the view on after the finger leaves", async () => {
    const page = await openPhone();

    await run(page, "clear; seq 1 120");
    await waitForLine(page, "120");
    await settle(page, 500);

    await drag(page, 260, 380);
    const atEnd = await state(page);
    await settle(page, 500);
    const coasting = await state(page);

    expect(atEnd.viewportY).toBeLessThan(atEnd.baseY);
    expect(coasting.viewportY).toBeLessThan(atEnd.viewportY);

    await page.close();
  }, 30_000);

  test("still gives the keys to a tap", async () => {
    const page = await openPhone();

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.touchscreen.tap(200, 300);
    await settle(page, 300);

    expect((await state(page)).focused).toContain("xterm-helper-textarea");

    await page.close();
  }, 30_000);

  test.skipIf(LESS === null)(
    "sends arrows to a program on the other screen, which has no scrollback",
    async () => {
      const page = await openPhone();

      await run(page, "seq 1 200 | less");
      await page.waitForFunction(
        () => {
          const term = (
            document.querySelector("rex-terminal") as unknown as { terminal: SeenTerminal }
          )?.terminal;

          return term?.buffer.active.type === "alternate";
        },
        { timeout: 15_000 },
      );
      await settle(page, 500);

      const before = await visible(page);

      // Up the screen is the next line of a pager, which is Down.
      await drag(page, 500, 380);
      await settle(page, 600);

      const after = await visible(page);

      expect(after).not.toEqual(before);

      await send(page, "q");
      await page.close();
    },
    30_000,
  );
});
