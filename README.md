# slowdraw-mcp

A small **remote MCP server** (Model Context Protocol) you can add to Claude as a
custom connector. It speaks **Streamable HTTP** in **stateless** mode, so it runs
cleanly as a Node.js **Web App** on Hostinger Cloud hosting (which sleeps idle apps
and wakes them on the next request).

One endpoint: `POST /mcp`.

## Tools included

| Tool | What it does |
|------|--------------|
| `ping` | Health check — returns `pong` and the server time. |
| `add` | Adds two numbers (demo of argument passing). |
| `get_order_status` | Looks up an order by ID. Returns **mock data** until WooCommerce creds are set. |

The first two prove the pipeline works end to end. `get_order_status` is the real
template — swap in your WooCommerce credentials to make it live (see below).

## Run locally

```bash
npm install
npm start
# -> slowdraw-mcp v0.1.0 listening on :3000  (MCP: POST /mcp)
```

Test it with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
# connect to  http://localhost:3000/mcp  (transport: Streamable HTTP)
```

Or with curl (initialize → list tools → call one):

```bash
curl -s http://localhost:3000/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

curl -s http://localhost:3000/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"add","arguments":{"a":23,"b":19}}}'
```

## Deploy on Hostinger Cloud hosting

1. In **hPanel → Websites → Create → Web App** (Node.js).
2. Source: **Import Git repository** → pick this repo, **or** upload a `.zip`.
3. Settings:
   - **Node version:** 20 or newer
   - **Build command:** `npm install` (no build step needed)
   - **Start / entry file:** `server.js` (start command `npm start`)
4. Add environment variables (optional): `MCP_API_KEY`, and the `WOO_*` keys when you
   wire the live tool.
5. Deploy. Your URL will be something like `https://<yourdomain-or-subdomain>/mcp`.

Point a subdomain (e.g. `mcp.theslowdraw.com`) at the app so the connector URL is tidy.

## Add it to Claude

Settings → **Connectors** → **Add custom connector** → enter the full URL **including the path**:

```
https://mcp.theslowdraw.com/mcp
```

If you set `MCP_API_KEY`, add a request header in the connector:
`Authorization: Bearer <your key>`.

> Claude connects from Anthropic's cloud, so the server must be public HTTPS on the
> standard port (443). No custom ports like `:8443`.

## Make `get_order_status` live

1. In The Slow Draw: **WooCommerce → Settings → Advanced → REST API → Add key** (Read access).
2. Set `WOO_URL`, `WOO_KEY`, `WOO_SECRET` as env vars.
3. In `server.js`, uncomment the "LIVE VERSION" block inside `get_order_status`.
4. Redeploy.

## Notes

- **Cold starts:** the first call after the app has been idle is a little slow while
  Hostinger wakes it; subsequent calls are fast. A timed-out first call just needs a retry.
- **Stateless by design:** every request is self-contained, which is what makes the
  idle/wake behaviour safe.
