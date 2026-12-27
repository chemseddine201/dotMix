/* global process */
/**
 * `skip` value for suites that need a real Chromium-based browser.
 *
 * Without a browser such a suite is skipped with `reason`, unless MIX_REQUIRE_BROWSER=1 is set (as CI does):
 * then the missing browser is an error, so a critical browser suite can never pass CI by being skipped.
 */
export function browserSkip(installedPath, reason) {
  if (installedPath) return false;
  if (process.env.MIX_REQUIRE_BROWSER === "1") {
    throw new Error(`MIX_REQUIRE_BROWSER=1 but no Chromium-based browser was found (${reason}); install one or set MIX_BROWSER_PATH`);
  }
  return reason;
}
