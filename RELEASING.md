# Releasing

`package.json` (`description`, `keywords`) is the single source for the description. Copy it to GitHub with `gh repo edit --description`, and keep the repo's topics in line with `keywords`. The Release workflow refuses to publish if GitHub's description differs.

## The first version under this name, 0.3.0

The rename has these one-time steps, in this order.

1. Rename the GitHub repo to `ExtantApe/payload-plugin-playlists`. `repository`, `homepage` and `bugs` in `package.json` already point there, and trusted publishing needs it.

   ```sh
   gh repo rename payload-plugin-playlists --repo ExtantApe/payload-plugin-watchlist
   ```

2. npm can only trust a workflow for a package that exists, so the owner publishes this version by hand. Build and test first:

   ```sh
   npm ci
   npm run typecheck
   npm test
   npm run build
   ```

   Then publish, on its own line:

   ```sh
   npm publish --ignore-scripts --access public
   ```

3. Set up trusted publishing for the new name:

   ```sh
   npm trust github @extantape/payload-plugin-playlists --repo ExtantApe/payload-plugin-playlists --file release.yml --environment npm-publish --allow-publish --yes
   ```

   A new package's trusted publisher is set with this command. It allows direct publishing and names the `npm-publish` environment. A package that is already set up keeps its current trusted publisher until the owner replaces it. npm can't edit a trusted publisher, so replacing one means revoking the old one first, then running this command.

4. The owner deprecates the old package with a pointer to the new one:

   ```sh
   npm deprecate @extantape/payload-plugin-watchlist "Renamed to @extantape/payload-plugin-playlists"
   ```

Pushing the tag `v0.3.0` afterwards makes one Release run fail at the publish step, because that version already exists. Leave it.

## Later versions

1. Bump `version` in `package.json`, set GitHub's description with `gh repo edit --description` to match `package.json`, commit as `Release x.y.z`, tag `vx.y.z`, and push the commit and the tag.
2. The Release workflow has two jobs. The build job checks that the tagged commit is on `main`, then tests, builds and packs the version. The publish job publishes the packed file straight to npm with provenance, through trusted publishing (OIDC, no stored token). No approval step follows, so tag only a release that is ready to be public.
3. Confirm it with `npm view @extantape/payload-plugin-playlists@x.y.z version`. It should print `x.y.z`.

Every release note opens with a line saying whether it is a security release and what a host must do.

Running the workflow again for a version that is already on npm fails at the publish step, because npm never overwrites a version.

The owner publishes a new package's first version by hand.

Pushing the `vX.Y.Z` tag publishes, so a session pushes it only after checks and the security review pass. Push the release commit to `main` before the tag. Sessions never run `npm publish` by hand and never handle npm sign-in or tokens. Deprecating a package is the owner's.
