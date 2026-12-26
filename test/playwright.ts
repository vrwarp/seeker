/**
 * A browser for the tests that need one.
 *
 * Playwright is not a dependency of this project. Where it cannot be loaded, those tests are skipped, unless
 * SEEKER_BROWSER_TESTS=1 says that they must run, as it does in CI.
 */

import { createRequire } from 'node:module';

// The few parts of Playwright used here, described by hand: its own types are not installed with the project.
export interface Locator {
  click(): Promise<void>;
  press(key: string): Promise<void>;
  fill(value: string): Promise<void>;
  check(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  textContent(): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  getAttribute(name: string): Promise<string | null>;
  count(): Promise<number>;
  isVisible(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  first(): Locator;
  locator(selector: string): Locator;
  nth(index: number): Locator;
}
export interface Download {
  suggestedFilename(): string;
  path(): Promise<string>;
}
export interface Page {
  goto(url: string): Promise<unknown>;
  evaluate<T>(script: string): Promise<T>;
  locator(selector: string): Locator;
  title(): Promise<string>;
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  on(event: 'request', listener: (request: { url(): string }) => void): void;
  on(
    event: 'requestfailed',
    listener: (request: { url(): string; failure(): { errorText: string } | null }) => void,
  ): void;
  on(event: 'response', listener: (response: { url(): string; status(): number }) => void): void;
  waitForEvent(event: 'download'): Promise<Download>;
  keyboard: { press(key: string): Promise<void> };
  close(): Promise<void>;
}
export interface Browser {
  newPage(options?: {
    viewport?: { width: number; height: number };
    deviceScaleFactor?: number;
  }): Promise<Page>;
  close(): Promise<void>;
}
export interface Playwright {
  chromium: { launch(): Promise<Browser> };
}

/** Playwright, or null where there is none and a browser was not asked for. */
export async function loadPlaywright(): Promise<Playwright | null> {
  const name = 'playwright';
  try {
    const loaded = (await import(/* @vite-ignore */ name)) as Partial<Playwright> & { default?: Playwright };
    return loaded.chromium ? (loaded as Playwright) : (loaded.default ?? null);
  } catch {
    // A copy installed for the whole machine is found through NODE_PATH, which only `require` follows.
    try {
      return createRequire(import.meta.url)(name) as Playwright;
    } catch (error) {
      // Where the browser tests are meant to run, a broken installation must not pass for a green build.
      if (process.env.SEEKER_BROWSER_TESTS === '1') throw error;
      return null;
    }
  }
}
