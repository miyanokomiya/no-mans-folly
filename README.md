# No-man's folly

No-man's folly is a free diagramming tool. This is a tool for people who love diagramming within.

Links

- Application: https://no-mans-folly.com/
- Documentation: https://doc.no-mans-folly.com/ ([Repository](https://github.com/miyanokomiya/no-mans-folly-doc))

## License

This repository is licensed under the GNU Affero General Public License, Version 3. Individual files may have a different, but compatible license.

The content you create with this tool is yours and we make no copyright claim on it. However, you still need to follow certain license when you use external assets provided by thrid parties.

## External icons

External icon are managed in below repository. They aren't under the license of this repository.
https://github.com/miyanokomiya/no-mans-folly-assets

## Development

### Coding standards

- There're some no-restricted-paths rules declared in `.eslintrc.json`.
- `useXXX` can be used only when the function is related to React Hooks.
  - Place them into `src/hooks` or near by related components.
- `newXXX` can be used only when the function isn't related to React Hooks but is composable.
  - Place them into `src/composables`.
- `state` may refer to the state pattern outside React components.
- React related packages are available only in `src/components`, `src/hooks` and `src/contexts`.
  - Feature driven directories should have similar structure as well.

#### State pattern

Operations in the canvas should be managed via state pattern.
All state transition and handling should be shynchronous. Use `defineAsyncState` to make a state that handles something asynchronously.

### Browser tests

Browser tests in `e2e` run against the production build with [Playwright](https://playwright.dev/).

```sh
pnpm playwright install chromium # Only for the first time
pnpm test:e2e
```

### Fake Google Drive and rooms

`pnpm dev:fake` runs the app with fake Google Drive and realtime rooms, so that neither a Google account nor the API server is necessary.

- Open `/__fake__/` of the dev server to go offline, make requests fail or slow, sign out, and copy or delete folders.
- Open a private window to use two browsers. They share files and rooms.
- Files are kept in memory until the dev server stops.

Browser tests use the same ones via `e2e/support/fakeServices.ts`.
They are in `fakes`, and never included in builds. The app doesn't know about them, because they replace Google's scripts and respond to requests to Google and `API_HOST`.
`fakes/drive.ts` supports only what the app uses in Drive API. Extend it when the app starts using something else.
`fakes/room.ts` has to behave in the same way as the server in https://github.com/miyanokomiya/no-mans-folly-workers.

They can't tell whether the app works with the actual sign-in, permissions, folder picker and rate limits of Google.

### React Compiler

[React Compiler](https://react.dev/learn/react-compiler) is prepared but turned off. Set `REACT_COMPILER=on` to try it.

```sh
REACT_COMPILER=on pnpm dev
REACT_COMPILER=on pnpm test run
REACT_COMPILER=on pnpm test:e2e
```

### Data persistence via Indexed DB

Diagram data can be saved and restored via Indexed DB without opening a workspace. Add `indexeddb=1` to URL query to turn on this functionality.  
Asset files aren't kept in Indexed DB, so they are available until leaving the page.  
This functionality is never intended for production environment.

### Show debug information

`debug` attribute in `UserSetting` is used as a flag to show debug information in the app. Check "Debug mode" in the "Setting" panel to turn on this value.  
You can turn on this flag in other than develop environment by directly modifying `UserSetting` saved in `localStorage`.

Debug information list

- Current state name at the top right of the canvas

### Local MCP server (experimental)

`src/mcp` is an MCP server that runs on the user's device. The app connects to it via `ws://127.0.0.1` as if it were a peer of the realtime feature, so diagram data doesn't go through the API server.
AI clients can list and read sheets, view them as images, and add, update and delete shapes, connectors and boards in them. Sheets don't have to be open except for exporting them as SVG.
Changes made by AI have their own undo history: `src/composables/realtime/localMcpUndo.ts`.

1. Run `pnpm build:mcp`. It creates an npm package in `dist-mcp`.
2. Register it to an AI client. e.g. `claude mcp add no-mans-folly -- node /path/to/no-mans-folly/dist-mcp/server.mjs`
3. Ask the AI client for the connection status of No-man's folly. It shows the port and the token.
4. Open the "AI" tab in the app, and enter them into "Advanced: local MCP server".

See `src/mcp/package/README.md` for environment variables.

`pnpm pack:mcp` creates a tarball to try the package without publishing it. e.g. `npx -y --package=/path/to/no-mans-folly-mcp-0.1.0.tgz no-mans-folly-mcp`

#### Release the MCP server

1. Raise the version in `src/mcp/package/package.json` in the pull request that changes the server, and merge it to `main`.
2. Run the "Publish MCP server" workflow on `main` from the "Actions" tab. It stops if the version is already on npm.
3. Approve the "publish" job once the tests and the build pass. The package is published to npm after that.

The workflow relies on the following settings.

- GitHub: the environment `npm` has a required reviewer, and allows only `main` to be deployed.
- npm: the package trusts the workflow `publish-mcp.yml` with the environment `npm`, and allows it to run `npm publish`. No token is stored in the repository.

### Remote MCP

AI clients can reach the app via the relay in `remote-mcp` of https://github.com/miyanokomiya/no-mans-folly-workers.
`REMOTE_MCP_HOST` is the URL of the relay. It's `http://localhost:8788/` by default in development. This feature is hidden in production builds unless it's set. See `remote-mcp/README.md` there.

The tools in `src/mcp/mcpServer.ts` are shared by the local MCP server and the remote one, which runs in the tab (`src/mcp/remoteServer.ts`).
The relay has a copy of `src/mcp/remoteTools.json`. When a test fails because the tools were changed, run `pnpm vitest run src/mcp/remoteServer.spec.ts -u`, then update the relay as well.

### Terminology hint

Terminologies are defined in `src/utils/terminology.ts`.  
`<AppText>` creates hints for terminologies when the text contains `[[KEYWORD]]` format.

Some modifiers are available to adjust key text.

- `(l)`: make key text lowercase.

### Feature flags

Add feature flags in `src/composables/featureFlags.ts` if necessary.

### Deployment

`main` branch is automatically deployed to the production.  
Set `API_HOST` when building the app. Without it, the build shows a warning, and Google Drive and realtime rooms don't work.
