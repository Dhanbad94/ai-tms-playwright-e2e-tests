import { Browser, expect } from "@playwright/test";
import fs from "fs";
import path from "path";
import { TIMEOUTS } from "../../../constants";
import { getBaseUrl, getPickmeCredentials, pickmeAuthFile, PickmeRole } from "./pickme-test-data";

/**
 * Pick Me auth setup: one storage-state file per role
 * (playwright/.auth/<env>-pickme-<role>.json), shared by every worker.
 *
 * Why not tests/auth.setup.ts: that setup logs in to the ASAP org and writes
 * playwright/.auth/<env>.json. Pick Me runs in another org, so it keeps its own
 * files and never touches that one.
 *
 * A file younger than FRESH_FOR_MS is reused (staging sessions were seen to
 * lapse after ~15 min under load, so it stays well under the "remember me"
 * lifetime). One worker logs in at a time (lock file); the others wait and
 * reuse its file, so parallel workers don't log the same user in at once.
 */
const FRESH_FOR_MS = 20 * 60 * 1000;
const LOCK_STALE_MS = 3 * 60 * 1000;

const inFlight = new Map<PickmeRole, Promise<string>>();

function isFresh(file: string): boolean {
  return fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < FRESH_FOR_MS;
}

function tryLock(lock: string): boolean {
  try {
    fs.closeSync(fs.openSync(lock, "wx"));
    return true;
  } catch {
    if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
      fs.rmSync(lock, { force: true });
    }
    return false;
  }
}

async function login(browser: Browser, role: PickmeRole, file: string): Promise<void> {
  const { email, password } = getPickmeCredentials(role);
  if (!email || !password) throw new Error(`Pick Me ${role} credentials are not configured`);

  const context = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    // Same approach as tests/auth.setup.ts: staging's login page is slow to
    // reach DOMContentLoaded, so wait for the server and then the visible form.
    await page.goto(`${getBaseUrl()}/login`, { waitUntil: "commit", timeout: TIMEOUTS.NAVIGATION });
    await page.locator("#login_email").waitFor({ state: "visible", timeout: TIMEOUTS.NAVIGATION });
    await page.locator("#login_email").fill(email);
    await page.locator("#login_pass").fill(password);
    await page.getByRole("checkbox", { name: /remember me/i }).check({ timeout: 5000 }).catch(() => {});
    await page.getByRole("button", { name: "GO" }).click({ timeout: TIMEOUTS.NAVIGATION });
    await expect(page, `Pick Me ${role} login`).toHaveURL(/\/dashboard/, { timeout: TIMEOUTS.NAVIGATION });
    const tmp = `${file}.${process.pid}.tmp`;
    await context.storageState({ path: tmp });
    fs.renameSync(tmp, file);
  } finally {
    await context.close();
  }
}

async function ensure(browser: Browser, role: PickmeRole): Promise<string> {
  const file = pickmeAuthFile(role);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const deadline = Date.now() + 4 * 60 * 1000;
  while (!isFresh(file)) {
    if (tryLock(lock)) {
      try {
        if (!isFresh(file)) await login(browser, role, file);
      } finally {
        fs.rmSync(lock, { force: true });
      }
      break;
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for another worker's Pick Me ${role} login`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return file;
}

/** Path of a valid storage-state file for the role, logging in when needed. */
export function ensurePickmeAuth(browser: Browser, role: PickmeRole): Promise<string> {
  const pending = inFlight.get(role);
  if (pending) return pending;
  const next = ensure(browser, role).finally(() => inFlight.delete(role));
  inFlight.set(role, next);
  return next;
}
