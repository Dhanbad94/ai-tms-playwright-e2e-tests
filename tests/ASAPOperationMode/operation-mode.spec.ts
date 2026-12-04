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
  });
});
