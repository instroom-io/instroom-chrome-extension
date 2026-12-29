# instroom.io
## Load and release

- **Load it:** `chrome://extensions` → **Load unpacked** → this folder. It connects to `instroom.io`.
- **Release it:** bump `version` in `manifest.json`, run `node build-live.mjs`, and upload `dist/instroom-extension-<version>.zip` in the Chrome Web Store Developer Dashboard.
- **Test on staging:** change `DEFAULT_APP_ORIGIN` in `background.js` to `https://staging-instroom.vercel.app`. Don't commit that change; the zip always uses `instroom.io`.

`app.instroom.io` can also connect the extension (INS-166), but the extension always calls `instroom.io`. Don't add it to `host_permissions`: Chrome can disable the extension for every user until they accept a new permission.

Each app only accepts its own extension ID, set in Vercel as `NEXT_PUBLIC_CHROME_EXTENSION_IDS`: the store ID for Production, the unpacked IDs for staging.
