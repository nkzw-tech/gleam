# Gleam website

Run `vp run dev:site` from the repository root. The header and sidebar open threads in one workspace. Share a thread using its hash, such as `/#guide` or `/#setup`. The original `/guide` and `/setup` routes render the corresponding thread on the server and normalize the URL after hydration. The Hakuba interactions run locally in the browser with fixed data and never connect to an agent or a relay.

Run `vp run build:site`, then `vp run --filter @nkzw/gleam-site preview --port 4617` and run `node site/test.mjs chromium` and `node site/test.mjs webkit` against that preview. Install the browsers with `vp exec playwright install chromium webkit` if needed.

The site workflow checks pull requests and deploys from main to https://gleam.nakazawa.tech using Void. Configure the GitHub production environment with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for the nkzw-gleam-site Worker and its custom domain.

Keep the two films as separate, on-demand MP4 files in public. Use web encodes under the Cloudflare asset limit and keep the masters outside the repository.
