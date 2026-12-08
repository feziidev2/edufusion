/**
 * The account menu in the top bar.
 *
 * Clicking the avatar shows who is signed in and offers the way out: the
 * "Log out" item clears the session cookie and lands on the login screen.
 *
 * Run: node --test tests/users/account-menu.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { baseURL, sessionCookie } from "./helpers.mjs";

test("the avatar opens the account menu and logs the user out", { timeout: 90_000 }, async () => {
  const health = await fetch(`${baseURL}/login`).catch(() => null);
  assert.ok(health && health.ok, "the EduFusion development server must be running for the account menu test");

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // The session comes from the API: the browser only has to open the page.
    await context.addCookies([await sessionCookie("admin@edufusion.edu", "password123")]);

    await page.goto(`${baseURL}/dashboard`, { waitUntil: "domcontentloaded" });

    // Wait for React to hydrate: before that a click lands on the server
    // markup and no handler is attached yet.
    await page.waitForFunction(() => {
      const button = document.querySelector(".top-user-button");
      return Boolean(button && Object.keys(button).some((key) => key.startsWith("__reactProps")));
    }, undefined, { timeout: 30_000 });

    // The avatar carries the initials of the signed-in account.
    await page.waitForSelector(".top-user-button");
    const button = await page.locator(".top-user-button").innerText();
    assert.match(button, /Admin User/, "the top bar must name the signed-in account");
    assert.match(button, /Administrator/, "the top bar must show the signed-in role");

    await page.click(".top-user-button");
    await page.waitForSelector(".user-menu");
    const menu = await page.locator(".user-menu").innerText();
    assert.match(menu, /admin@edufusion\.edu/, "the account menu must show who is signed in");
    assert.match(menu, /Log out/, "the account menu must offer the way out");

    // The menu closes when the user clicks somewhere else.
    await page.click(".search-field input");
    await page.waitForSelector(".user-menu", { state: "detached" });

    await page.click(".top-user-button");
    await page.click(".user-menu-item");
    await page.waitForURL((url) => url.pathname === "/login", { timeout: 30_000 });

    const me = await page.evaluate(async () => {
      const response = await fetch("/api/auth/me", { cache: "no-store" });
      return response.status;
    });
    assert.equal(me, 401, "the session must be gone after logging out");
  } finally {
    await browser.close();
  }
});
