---
name: xunlei-auto-login
description: >-
  Re-authenticate Xunlei Pan (pan.xunlei.com) inside the exact same persistent
  Chrome browser instance used by openpick-xunlei via CDP, using credentials
  from .env. Use when openpick-xunlei detects an expired login session or asks
  agy to assist with Xunlei login recovery.
---

# Xunlei Auto Login (Same-Browser CDP Recovery)

Use this skill whenever `openpick-xunlei` (`scripts/xunlei-browser-sync.ts`) detects that the Xunlei Pan login session has expired and invokes `agy` to recover authentication.

## Strict Safety & Browser-Identity Rules

1. **MUST use the exact same Chrome instance as the upload task**:
   - Connect strictly via CDP to `XUNLEI_CDP_URL` (default `http://127.0.0.1:9229`, profile `XUNLEI_PROFILE_DIR`, default `~/.config/openpick/xunlei-chrome-profile`).
   - **NEVER** use Antigravity's built-in `browser` subagent, Playwright's temporary browser, or launch a separate Chrome profile. Cookies and login state written to any other browser will NOT be visible to `openpick-xunlei`.
   - **NEVER** close or kill the target Chrome browser when finished; `openpick-xunlei` immediately reattaches to it.
2. **NEVER leak credentials**:
   - Read `XUNLEI_LOGIN_PHONE` and `XUNLEI_LOGIN_PASSWORD` strictly from `.env` via `bun --env-file=.env`.
   - Never print the password in terminal output, logs, or replies.
3. **NEVER solve or bypass CAPTCHAs / anti-bot challenges**:
   - If Xunlei presents a slider, puzzle, image CAPTCHA, SMS verification, or security challenge, **do not** attempt to automate, solve, or bypass it.
   - Leave the visible Chrome window open in front so the user can complete it directly, wait until the timeout expires, and exit non-zero if authentication does not complete in time.

## Steps

1. Run the same-browser CDP login helper script (passes `--strict-existing` so it fails fast instead of spawning a mismatched browser):

   ```bash
   bun --env-file=.env .agents/skills/xunlei-auto-login/scripts/login-same-browser.ts --strict-existing --timeout-ms=540000
   ```

2. If the script exits with `0`, confirm the same browser is logged in by checking:

   ```bash
   bun --env-file=.env .agents/skills/xunlei-auto-login/scripts/login-same-browser.ts --strict-existing --verify-only
   ```

   Then reply concisely confirming Xunlei Pan is logged in on the target CDP browser.

3. If the script fails because the Xunlei login page DOM changed (not because of a CAPTCHA or bad password):
   - Inspect the live DOM/frames on the **same** CDP browser (never prints secrets):

     ```bash
     bun --env-file=.env .agents/skills/xunlei-auto-login/scripts/login-same-browser.ts --strict-existing --inspect
     ```

   - Update selectors in [login-same-browser.ts](./scripts/login-same-browser.ts) only if needed to match the current Xunlei login form, re-run Step 1, and verify with Step 2.
   - If a CAPTCHA / SMS / security challenge blocks login and is not completed before timeout, stop and report clearly that login could not be completed so `openpick-xunlei` exits cleanly with code `78` without affecting `openpick-worker`.
