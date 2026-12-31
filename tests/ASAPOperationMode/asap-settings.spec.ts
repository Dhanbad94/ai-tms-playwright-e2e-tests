import { test, expect } from "./fixtures/asap-fixtures";
import { getBaseUrl } from "./fixtures/asap-test-data";
import { ASAP_SETTINGS_TABS, AsapSettingsPage, NON_ASAP_TABS, WEEK_DAYS } from "../../pages/ASAPOperationMode";

/**
 * Phase 6: Settings as an org in ASAP Pickup mode sees it, read-only.
 * Which tabs ASAP shows and hides, Operation Settings, Operation Hours,
 * Service Area Schedule, Rider App request fields and the Driver App tutorial.
 * (Mode selection itself is Phase 0, ASAP-MODE-; Escalations, WhatsApp,
 * Organization and User Management have their own specs in tests/ASAPSettings.)
 *
 * Writes: NONE, enforced. Many Settings controls save on click (Operation
 * Hours "Run 24/7" saves the moment it is clicked), so every test aborts any
 * write the page tries (AsapSettingsPage.blockWrites) and fails if there was
 * one. The only POST allowed is a read (Stop_Schedule/updateDayWiseStopSchedule).
 */
const baseUrl = getBaseUrl();
const env = (process.env.ENV || "staging").toLowerCase();

/**
 * Off staging, the app can be a version behind (preprod, 2026-12-31): there the
 * tests check what that version shows. Staging is always held to the current
 * one, and so is any environment once the newer version reaches it.
 */
async function onOlderBuild(settings: AsapSettingsPage): Promise<boolean> {
  if (env === "staging" || !(await settings.isOlderBuild())) return false;
  test.info().annotations.push({ type: "older build", description: `${env} runs the app version before ASAP auto-assign` });
  return true;
}

test.describe("ASAP settings (read-only) @asap-mode @manager", () => {
  let writes: () => string[];

  test.beforeEach(async ({ asapSettingsPage: settings }) => {
    test.slow();
    writes = await settings.blockWrites();
    await settings.goto(baseUrl);
  });

  test.afterEach(async () => {
    expect(writes(), "writes the page tried (all aborted)").toEqual([]);
  });

  // ------------------------------------------------------------------ positive

  test("ASAP-SET-001: The menu shows the ASAP tabs in order, Operation Hours / Service Area Schedule / Escalations included @smoke @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    const names = await settings.menuNames();
    // Admin, API Access and Pricing appear only for admin logins / payment orgs: compare the rest
    const core = names.filter((n) => (ASAP_SETTINGS_TABS as readonly string[]).includes(n));
    expect(core).toEqual([...ASAP_SETTINGS_TABS]);
  });

  test("ASAP-SET-002: Operation Settings: ASAP Pickup, shared rides, one choice per group, a positive shuttle capacity @regression @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    await settings.open("Operation Settings");
    await expect(settings.operationPane).toBeVisible();

    await test.step("Pick-up Time: ASAP Pickup is the selected option", async () => {
      expect(await settings.checkedOption(settings.pickupGroup)).toBe("ASAP Pickup");
    });
    await test.step("every radio group has exactly one choice", async () => {
      for (const [label, group] of [
        ["Pick-up Time", settings.pickupGroup],
        ["Pick-up Stops", settings.locationGroup],
        ["Ride Sharing", settings.sharingGroup],
        ["Driver Assignment", settings.driverAssignment],
      ] as const) {
        const checked = await group.evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).checked).length);
        expect(checked, `${label}: one option selected`).toBe(1);
      }
    });
    await test.step("Ride Sharing is Shared Rides (Private needs support)", async () => {
      expect(await settings.checkedOption(settings.sharingGroup)).toBe("Shared Rides");
    });
    await test.step("Maximum riders per shuttle is a positive whole number", async () => {
      await expect(settings.capacityInput).toBeVisible();
      expect(await settings.capacityInput.inputValue()).toMatch(/^[1-9]\d*$/);
    });
  });

  test("ASAP-SET-003: Operation Hours shows one mode; Custom lists the seven days in order with a service each @regression @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    await settings.open("Operation Hours");
    await expect(settings.hoursPane.getByRole("heading", { name: "Operation Hours" })).toBeVisible();
    const checked = await settings.hoursModes.evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).checked).map((e) => e.id));
    expect(checked, "exactly one of Run 24/7 / Custom Hours").toHaveLength(1);

    if (checked[0] === "running") {
      await expect(settings.customBox, "Run 24/7 hides the day list").toBeHidden();
      return;
    }
    await expect(settings.customBox).toBeVisible();
    const days = await settings.days();
    expect(days.map((d) => d.day)).toEqual([...WEEK_DAYS]);
    for (const d of days) {
      expect(d.service, `${d.day} service`).toMatch(/^(Run 24 hr|Custom|No Service)$/);
      // From/To can be edited only for Custom days
      expect(d.fromDisabled, `${d.day}: From/To editable only when Custom`).toBe(d.service !== "Custom");
    }
  });

  test("ASAP-SET-004: Service Area Schedule explains itself and offers Create or lists schedules @regression @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    await settings.open("Service Area Schedule");
    const pane = settings.serviceAreaPane;
    // The older version has no intro line under the heading
    if (!(await onOlderBuild(settings))) {
      await expect(pane.getByText("Set the days and hours when shuttles serve each service area.")).toBeVisible();
    }
    await expect(pane.getByRole("link", { name: "Learn more" })).toBeVisible();
    const empty = pane.getByRole("heading", { name: "Create your First Service Area Schedule" });
    if (await empty.isVisible()) {
      await expect(pane.locator("#sasBtnCreate")).toBeVisible();
      await expect(pane.locator("#sasBtnCreate")).toBeEnabled();
    } else {
      await expect(pane.locator("#sasBtnCreate, .sas-btn-create").first()).toBeVisible();
    }
  });

  test("ASAP-SET-005: Rider App request fields: name, phone and rider count required; ADA, note and room are options @regression @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    await settings.open("Rider App");
    await expect(settings.riderPane.getByRole("heading", { name: "Ride Request Field Settings" })).toBeVisible();
    const fields = (await settings.requestFields.allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
    // The older version still offers Flight Number to ASAP orgs
    const flight = (await onOlderBuild(settings)) ? ["Flight Number"] : [];
    expect(fields).toEqual(["Rider Name", "Phone Number", "Numbers of Riders", "Special Assistance", "Note to Driver", ...flight, "Room Number"]);

    for (const required of ["Rider Name", "Phone Number", "Numbers of Riders"]) {
      const row = settings.requestFields.filter({ hasText: required }).locator("xpath=..");
      await expect(row.getByText("Required", { exact: true }), `${required} is required`).toBeVisible();
    }
    for (const [field, toggle] of [["Special Assistance", "#ada"], ["Note to Driver", "#note_driver"], ["Room Number", "#room_no"]] as const) {
      await expect(settings.riderPane.locator(toggle), `${field} has an on/off toggle`).toHaveCount(1);
    }
  });

  test("ASAP-SET-006: Driver App 'Watch Tutorial' plays the ASAP driver tutorial @regression @manager @prod", async ({
    asapSettingsPage: settings,
    page,
  }) => {
    await settings.open("Driver App");
    await expect(settings.tutorialButton).toBeVisible();
    await settings.tutorialButton.click();
    // .first(): the page has two players while watch-tutorial.js loads twice (ASAP-SET-042)
    await expect(settings.tutorialPlayer.first(), "one ASAP video: the player opens directly, no list").toBeVisible();
    await expect(settings.tutorialVideo.first(), "ASAP-only orgs get the ASAP Rides tutorial (watch-tutorial.js)").toHaveAttribute("src", /Driver_App_Tutorial_1_ASAP\.mp4$/);
    await expect(settings.tutorialVideo.first()).toHaveAttribute("poster", /DriverAppASAP\.png$/);
  });

  // ------------------------------------------------------------------ negative

  test("ASAP-SET-020: Future-only and Fixed Route tabs are not in the menu and not on the page, even by URL @regression @negative @manager @prod", async ({
    asapSettingsPage: settings,
    page,
  }) => {
    const names = await settings.menuNames();
    for (const tab of NON_ASAP_TABS) {
      expect(names, `${tab.name} (${tab.why})`).not.toContain(tab.name);
      await expect(page.locator(tab.pane), `${tab.name} pane`).toBeHidden();
    }
    for (const tab of NON_ASAP_TABS) {
      await test.step(`opening /setting${tab.pane} shows no ${tab.name}`, async () => {
        await settings.goto(baseUrl, tab.pane);
        await expect(page.locator(tab.pane)).toBeHidden();
        // the page still works: the menu is there and the default tab can be opened
        await settings.open("Organization");
        await expect(page.getByRole("heading", { name: "Organization Settings" })).toBeVisible();
      });
    }
  });

  test("ASAP-SET-021: Options ASAP can't use are disabled and clicking them changes nothing; Automatic Driver Assignment is offered @regression @negative @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    await settings.open("Operation Settings");
    const pane = settings.operationPane;
    const before = await pane.locator("input[type=radio], input[type=checkbox]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked));

    await test.step("Future Pickup and Both are disabled and point to support", async () => {
      const disabled = settings.pickupGroup.and(pane.locator("[disabled]"));
      await expect(disabled).toHaveCount(2);
      await expect(pane.getByText("Please contact support to enable this setting.")).toHaveCount(2);
    });
    await test.step("Automatic Driver Assignment is offered for ASAP (since 2026-12-15); never clicked: it saves on click", async () => {
      if (await onOlderBuild(settings)) {
        await expect(settings.autoAssignToggle, "older version: not offered yet").toBeDisabled();
        await expect(settings.autoAssignToggle).not.toBeChecked();
        await expect(settings.autoAssignNote).toBeVisible();
        return;
      }
      await expect(settings.autoAssignToggle).toBeEnabled();
      // Kept off in the test org: on, it would auto-assign the rider suite's requests
      await expect(settings.autoAssignToggle).not.toBeChecked();
      await expect(settings.autoAssignAsapText).toBeVisible();
      await expect(settings.autoAssignNote).toBeHidden();
    });
    await test.step("Private Rides is disabled", async () => {
      await expect(settings.sharingGroup.and(pane.locator("[disabled]"))).toHaveCount(1);
    });
    await test.step("clicking the disabled options changes nothing", async () => {
      for (const input of await pane.locator("input[disabled][type=radio], input[disabled][type=checkbox]").all()) {
        await input.click({ force: true }).catch(() => {});
      }
      const after = await pane.locator("input[type=radio], input[type=checkbox]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked));
      expect(after).toEqual(before);
    });
  });

  test("ASAP-SET-022: Rider App offers no Flight Number field (Future Booking only) @regression @negative @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    test.skip(await onOlderBuild(settings), `${env} runs the older app version, which still offers Flight Number (ASAP-SET-005 checks it)`);
    await settings.open("Rider App");
    await expect(settings.riderPane.getByRole("heading", { name: "Ride Request Field Settings" })).toBeVisible();
    await expect(settings.requestFields.filter({ hasText: /Flight/i })).toHaveCount(0);
  });

  // ------------------------------------------------------------------ edge

  test("ASAP-SET-040: Opening an ASAP-only tab by its URL hash lands on it @regression @edge @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    for (const [hash, pane] of [
      ["#hours-of-operation", settings.hoursPane],
      ["#settings_service_area_schedule", settings.serviceAreaPane],
    ] as const) {
      await test.step(hash, async () => {
        await settings.goto(baseUrl, hash);
        await expect(pane).toBeVisible();
      });
    }
  });

  test("ASAP-SET-041: Each Operation Settings radio group belongs to one setting @regression @edge @manager @prod", async ({
    asapSettingsPage: settings,
  }) => {
    test.fail(
      true,
      "Known bug (2026-12-07): platform-setting.php:628, the disabled 'Dynamic Fleet-Based Capacity' radio uses " +
        "name=\"driverSetting\", the Driver Assignment group's name. When this passes, delete this test.fail line."
    );
    await settings.open("Operation Settings");
    // Driver Assignment has two choices (Operator Assignment Only / Driver Self-Assignment)
    const group = settings.operationPane.locator("input[type=radio][name=driverSetting]");
    await expect(settings.driverAssignment).toHaveCount(2);
    await expect(group, "radios named driverSetting: only the two Driver Assignment choices").toHaveCount(2);
  });

  test("ASAP-SET-042: Watch Tutorial opens exactly one player, and one Close closes it @regression @edge @manager @prod", async ({
    asapSettingsPage: settings,
    page,
  }) => {
    test.fail(
      true,
      "Known bug (2026-12-15, roadmap 749eb0cf): watch-tutorial.js loads twice on Settings (setting.php and the included " +
        "driver_settings.php), so two players open stacked. When this passes, delete this test.fail line."
    );
    await settings.open("Driver App");
    await expect(page.locator("#tutorialPlayerModal"), "the player is on the page once").toHaveCount(1);
    await settings.tutorialButton.click();
    await expect(settings.tutorialPlayer).toHaveCount(1);
    await settings.tutorialPlayer.locator("[data-close-player]").click();
    await expect(settings.tutorialPlayer, "no player left open").toHaveCount(0);
  });
});
