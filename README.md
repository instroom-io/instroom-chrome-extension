# instroom.io
## Staging vs live

- **Staging (this folder):** load it in `chrome://extensions` → **Load unpacked**. It connects to `staging-instroom.vercel.app` (and `localhost:3000`).
- **Live (Chrome Web Store):** run `node build-live.mjs`. It writes `dist/live/` and `dist/instroom-extension-<version>.zip`, which connect to `instroom.io` only. Bump `version` in `manifest.json` first, then upload the zip in the Chrome Web Store Developer Dashboard.

Each app only accepts its own extension ID, set in Vercel as `NEXT_PUBLIC_CHROME_EXTENSION_IDS`: the store ID for Production, the unpacked IDs for staging.
