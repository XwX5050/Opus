import type { Page } from "@playwright/test";

type Preference = "no-preference" | "reduce";

/** Hosted macOS may request reduced transparency independently of motion.
 * Pin the visual branch under test without changing the machine's settings.
 * Playwright exposes contrast and motion directly, but transparency needs CDP. */
export async function setVisualMedia(
  page: Page,
  { transparency = "no-preference", motion = "no-preference" }: {
    transparency?: Preference;
    motion?: Preference;
  } = {},
) {
  if (page.context().browser()?.browserType().name() !== "chromium") return;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-transparency", value: transparency },
      { name: "prefers-reduced-motion", value: motion },
      { name: "prefers-contrast", value: "no-preference" },
      { name: "forced-colors", value: "none" },
    ],
  });
}
