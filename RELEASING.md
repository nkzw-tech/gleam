# Prepare a tester build

Use an Apple silicon Mac with Xcode, Node.js 26.12 or newer and Vite+. Run `vp install --frozen-lockfile` and `bash scripts/check-package.sh --ios`. This builds the npm archive, installs it in a temporary directory, checks a local report and compiles the packaged iPhone source without signing.

Share the archive from `out/` with the [tester guide](mobile/README.md). Test a fresh install on a second Mac with a different Apple Account. Confirm the phone can open a published report, send a reply to the original thread and retain its library after `gleam update`. Keep the same signing team and bundle identifier for updates.

## Publish a release

Publish every npm version with the `latest` dist-tag, including prereleases. The install command stays `npm install -g @nkzw/gleam`. For a beta, use a signed tag such as `v1.0.0-beta.2`. Dispatch Release on the tag with target `both` and publishing enabled. GitHub marks the release as a prerelease and Homebrew updates the regular Gleam cask.

**Make `nkzw-tech/gleam` public before pushing the first release tag.** Verify that `gh repo view nkzw-tech/gleam --json visibility --jq .visibility` returns `PUBLIC` before publishing.

Wait for all jobs on the main push to pass. CI tests the packaged CLI and iPhone app alongside the desktop, hosted runner and shared checks. The main push also creates the release candidates. Rerun failed jobs individually.

Run Release with publishing disabled on that commit to check the candidate archives. Release only accepts a successful main push in this repository with the same commit SHA. It reuses those immutable artifact IDs for signing, publishing and GitHub downloads. If the archives have expired after seven days, rerun the full main push workflow for that commit. Never move a published tag.

Publishing defaults to the CLI alone. Choose `cli` for npm, `desktop` for a signed and notarized GitHub release plus Homebrew, or `both` to sign first and publish both. You can run `desktop` on the same tag after an npm release without republishing the CLI.

Set up protected GitHub environments for release tags. The CLI only needs `npm-release`.

- **macos-release** needs secrets `APPLE_CERTIFICATE_BASE64` (Developer ID Application identity exported as a base64-encoded P12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID` and `APPLE_PASSWORD` (app-specific password). Set variables `APPLE_SIGNING_IDENTITY` and `APPLE_TEAM_ID`. Supply `APPLE_CERTIFICATE_CHAIN_PEM` if the signing chain needs an intermediate certificate.
- **npm-release** needs a trusted publisher for `@nkzw/gleam` on npm. Configure GitHub Actions for `nkzw-tech/gleam`, workflow `release.yml` and environment `npm-release`. Confirm the package and publisher are registered before dispatching.
- **homebrew-release** needs variable `TAP_APP_CLIENT_ID` and secret `TAP_APP_PRIVATE_KEY` for a GitHub App with write access to the contents of `nkzw-tech/homebrew-tap`.

Match the package version in `package.json` and tester instructions. Push the corresponding signed version tag, select that tag in Release and enable publishing. Verify each selected destination separately. If a later step fails after npm succeeds, recover from the signed artifacts without republishing the same npm version.

## First public release checklist

- [ ] Review the files and history for public access. Push the reviewed Gleam changes and the Homebrew tap checks before tagging. A push to Gleam’s main branch also runs the website workflow.
- [ ] **Make [nkzw-tech/gleam](https://github.com/nkzw-tech/gleam/settings) public.** Recheck the [environment rules](https://github.com/nkzw-tech/gleam/settings/environments) after changing visibility.
- [ ] **Set up npm trusted publishing** for `@nkzw/gleam`. Confirm the package record in the signed-in npm account first. Use `nkzw-tech/gleam`, `release.yml`, environment `npm-release` and direct publish permission. Verify with `npm trust list @nkzw/gleam --json`.
- [ ] Add the secrets below, run the Release dry run on the final commit and check the push workflow including desktop smoke tests.
- [ ] Push the signed version tag and run Release on that tag with target `both` and publishing enabled. Check the npm version, GitHub assets and the [tap installation run](https://github.com/nkzw-tech/homebrew-tap/actions). The workflow creates the cask from the published zip and its SHA-256. Verify `brew install --cask nkzw-tech/tap/gleam` on a clean Mac.
- [ ] Update the tester instructions in the README and site setup page with the verified install commands. Check the live homepage, setup page and guide.

### Credentials and website

Run these from the Gleam checkout when ready. Each command prompts for the secret or reads it from standard input. The signing identity, team ID, certificate chain and tap app client ID are already environment variables.

```sh
gh secret set APPLE_CERTIFICATE_BASE64 --env macos-release
gh secret set APPLE_CERTIFICATE_PASSWORD --env macos-release
gh secret set APPLE_ID --env macos-release
gh secret set APPLE_PASSWORD --env macos-release
gh secret set TAP_APP_PRIVATE_KEY --env homebrew-release
gh secret set CLOUDFLARE_ACCOUNT_ID --env production
gh secret set CLOUDFLARE_API_TOKEN --env production
```

Use the tap app’s matching PEM key and an Apple app-specific password. For Cloudflare, use the account hosting Nakazawa Tech and a token that can deploy the Worker and configure its custom domain in the nakazawa.tech zone.

When ready to publish the website, run `gh workflow run deploy-site.yml --ref main` or push main. The workflow checks Chromium and WebKit before running `vp run deploy:site`. Void deploys the `nkzw-gleam-site` Worker with the custom domain [gleam.nakazawa.tech](https://gleam.nakazawa.tech) from `site/void.config.ts`. This is separate from the private mobile relay.
