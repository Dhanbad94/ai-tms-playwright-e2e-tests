import { test, expect } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";

/**
 * Phase 0: confirms the test org runs in On-Demand ASAP operation mode, the
 * precondition for every spec in this folder. Read-only (@prod).
 */
const baseUrl = getBaseUrl();

test.describe("ASAP operation mode @asap-mode @manager", () => {
  test.beforeEach(async ({ operationModePage }) => {
    await operationModePage.goto(baseUrl);
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("ASAP-MODE-001: Operation Settings has ASAP Pickup selected @smoke @manager @prod", async ({ operationModePage }) => {
    await operationModePage.verifyAsapMode();
  });

  test("ASAP-MODE-002: Manager can't switch to Future or Both pickup modes @regression @manager @prod", async ({ operationModePage }) => {
    await test.step("Future Pickup is disabled with a contact-support note", async () => {
      await expect(operationModePage.futurePickupRadio).toBeDisabled();
      await expect(operationModePage.futurePickupNote).toBeVisible();
    });
    await test.step("Both ASAP & Future Pickup is disabled with a contact-support note", async () => {
      await expect(operationModePage.bothPickupRadio).toBeDisabled();
      await expect(operationModePage.bothPickupNote).toBeVisible();
    });
    await test.step("ASAP Pickup itself is enabled and shows no note", async () => {
      await expect(operationModePage.asapPickupRadio).toBeEnabled();
      await expect(operationModePage.asapPickupCard.getByText("Please contact support")).toHaveCount(0);
    });
  });

  test("ASAP-MODE-003: Clicking a disabled pickup option changes nothing @regression @negative @manager @prod", async ({ operationModePage, appWrites }) => {
    appWrites.reset();
    for (const card of [operationModePage.futurePickupCard, operationModePage.bothPickupCard]) {
      // Click the option's text (the label wrapping the disabled radio), as a user would.
      // force: Playwright refuses to click a disabled control's label; a real user can, and the
      // browser must ignore it. That browser behaviour is what this test checks.
      await card.locator(".help-block").click({ force: true });
    }
    await operationModePage.verifyAsapMode();
    appWrites.expectNone();
  });

  test("ASAP-MODE-004: Each pickup option describes itself; ASAP is the highlighted one @regression @manager @prod", async ({ operationModePage }) => {
    await expect(operationModePage.asapPickupCard).toContainText("Riders can request for immediate pickups only");
    await expect(operationModePage.futurePickupCard).toContainText("Riders can request for scheduled pickups only");
    await expect(operationModePage.bothPickupCard).toContainText("Riders can choose between immediate or scheduled pickups");
    await expect(operationModePage.asapPickupCard).toHaveClass(/\bactive\b/);
    await expect(operationModePage.futurePickupCard).not.toHaveClass(/\bactive\b/);
    await expect(operationModePage.bothPickupCard).not.toHaveClass(/\bactive\b/);
  });

  test("ASAP-MODE-005: ASAP mode is still selected after a reload @regression @manager @prod", async ({ operationModePage }) => {
    await operationModePage.goto(baseUrl);
    await operationModePage.verifyAsapMode();
  });
});

test.describe("ASAP operation mode: signed out @asap-mode", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("ASAP-MODE-006: Signed-out users are sent to login from Settings @regression @negative @prod", async ({ page }) => {
    await page.goto(`${baseUrl}/setting#platformSetting`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/login/);
  });
});
