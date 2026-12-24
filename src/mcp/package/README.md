# no-mans-folly-mcp

A local MCP server for [No-man's folly](https://no-mans-folly.com/), a free diagramming tool.
It lets AI clients on your device read and edit the diagram that is open in your browser. Diagram data goes directly between the browser and this server.

Node.js 22 or later is required.

```sh
claude mcp add no-mans-folly -- npx -y no-mans-folly-mcp
```

See the [setup guide](https://doc.no-mans-folly.com/mcp) for other clients and how to connect the app.

## Environment variables

- `FOLLY_MCP_PORT`: Port the app connects to. `47291` by default.
- `FOLLY_MCP_EXPORT_DIR`: Directory for exported SVG files. `~/.no-mans-folly-mcp/exports` by default.
- `FOLLY_MCP_TOKEN_FILE`: File keeping the pairing token. `~/.no-mans-folly-mcp/token` by default. Delete it to renew the token.
- `FOLLY_MCP_ORIGINS`: Comma separated origins that can connect to this server. `https://no-mans-folly.com,http://localhost:5173` by default.

## License

GNU Affero General Public License, Version 3. See `THIRD_PARTY_LICENSES.md` for bundled packages.
