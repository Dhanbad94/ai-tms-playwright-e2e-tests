import { Page, Locator, expect } from "@playwright/test";
import { SettingsBasePage } from "../ASAP/settings-base.page";
import { TIMEOUTS } from "../../constants";

const CONTACT_SUPPORT_NOTE = "Please contact support to enable this setting.";

/** Accessible names of the Pick-up Time radios. */
const PICKUP_OPTIONS = {
  asap: /^ASAP Pickup/,
  future: /^Future Pickup/,
  both: /^Both ASAP & Future Pickup/,
} as const;

/**
 * Settings > Operation Settings > Pick-up Time: the pickup mode an On-Demand
 * org runs in.
 *
 * TMSLive source: application/modules/web/views/profile/platform-setting.php
 * (radio name="pickupSetting": 0 = ASAP Pickup, 1 = Future Pickup, 2 = Both).
 * An org is in ASAP operation mode when operation_mode = ONDEMAND and
 * future_booking = 0, which checks the "ASAP Pickup" radio. For a non-admin
 * user the Future and Both options are disabled and each shows "Please contact
 * support to enable this setting", so tests here never change the mode.
 *
 * The pane is a Bootstrap tab (class "tab-pane fade"): a bare
 * /setting#platformSetting load leaves it inactive and hidden, so goto() opens
 * it through the shared settings tab navigation.
 */
export class OperationModePage extends SettingsBasePage {
  readonly operationPane: Locator;
  readonly asapPickupRadio: Locator;
  readonly futurePickupRadio: Locator;
  readonly bothPickupRadio: Locator;
  readonly futurePickupNote: Locator;
  readonly bothPickupNote: Locator;
  readonly asapPickupCard: Locator;
  readonly futurePickupCard: Locator;
  readonly bothPickupCard: Locator;

  constructor(page: Page) {
    super(page);
    // Two elements share id="platformSetting"; the tab pane is the role="tabpanel" one.
    this.operationPane = page.locator('[role="tabpanel"]#platformSetting');
    this.asapPickupRadio = this.operationPane.getByRole("radio", { name: PICKUP_OPTIONS.asap });
    this.futurePickupRadio = this.operationPane.getByRole("radio", { name: PICKUP_OPTIONS.future });
    this.bothPickupRadio = this.operationPane.getByRole("radio", { name: PICKUP_OPTIONS.both });
    this.futurePickupNote = this.pickupCard(PICKUP_OPTIONS.future).getByText(CONTACT_SUPPORT_NOTE);
    this.bothPickupNote = this.pickupCard(PICKUP_OPTIONS.both).getByText(CONTACT_SUPPORT_NOTE);
    this.asapPickupCard = this.pickupCard(PICKUP_OPTIONS.asap);
    this.futurePickupCard = this.pickupCard(PICKUP_OPTIONS.future);
    this.bothPickupCard = this.pickupCard(PICKUP_OPTIONS.both);
  }

  /**
   * The option card (div.pick-radio) that holds a pickup radio and its note.
   * The `has` locator is resolved inside each card, so it must not be rooted
   * at the pane.
   */
  private pickupCard(name: RegExp): Locator {
    return this.operationPane
      .locator(".pick-radio")
      .filter({ has: this.page.getByRole("radio", { name }) });
  }

  /** Open Settings on the Operation Settings tab, with the Pick-up Time options shown. */
  async goto(baseUrl: string): Promise<void> {
    await this.navigateToSettings(baseUrl);
    await this.clickTab("Operation Settings");
    await expect(this.asapPickupRadio).toBeVisible({ timeout: TIMEOUTS.NAVIGATION });
  }

  /** True when the org runs in ASAP operation mode (ASAP Pickup selected). */
  async isAsapMode(): Promise<boolean> {
    return this.asapPickupRadio.isChecked();
  }

  async verifyAsapMode(): Promise<void> {
    await expect(this.asapPickupRadio).toBeChecked();
    await expect(this.futurePickupRadio).not.toBeChecked();
    await expect(this.bothPickupRadio).not.toBeChecked();
  }
}
