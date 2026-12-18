# slowdraw-mcp

A **remote MCP server** (Model Context Protocol) that exposes The Slow Draw's
analytics to any MCP client (e.g. Claude) through **one connector URL**. Speaks
**Streamable HTTP** in **stateless** mode, so it runs cleanly as a Node.js
**Web App** on Hostinger Cloud hosting.

One endpoint: `POST /mcp`.

## Tools

**Google Analytics 4**
- `ga4_overview` — sessions, users, new users, pageviews, avg engagement, bounce rate
- `ga4_top_pages` — most-viewed pages
- `ga4_traffic_sources` — sessions/users by channel (Organic, Direct, Referral…)

**Google Search Console**
- `gsc_overview` — total clicks, impressions, CTR, average position
- `gsc_top_queries` — top search queries
- `gsc_top_pages` — top landing pages from Search

**Microsoft Clarity**
- `clarity_insights` — sessions, engagement, scroll, dead/rage clicks (last 1–3 days)

**Other**
- `get_order_status` — WooCommerce order lookup (mock until WOO_* set)
- `ping`, `add` — health/demo

## Credentials (environment variables only — never committed)

| Var | For | Where to get it |
|-----|-----|-----------------|
| `MCP_API_KEY` | Guards this endpoint | Any long random string (recommended) |
| `GOOGLE_SA_KEY_B64` | GA4 + Search Console | base64 of a Google service-account JSON key |
| `GA4_PROPERTY_ID` | GA4 | Default `529231188` |
| `GSC_SITE_URL` | Search Console | Default `https://theslowdraw.com/` |
| `CLARITY_API_TOKEN` | Clarity | Clarity → Settings → Data Export |

### Google service account (one account covers GA4 + GSC)
1. Google Cloud Console → create/select a project.
2. Enable **Google Analytics Data API** and **Search Console API**.
3. IAM & Admin → Service Accounts → create one → create a **JSON key**, download it.
4. Grant it read access to each property:
   - **GA4:** Admin → Property Access Management → add the service-account email as **Viewer**.
   - **Search Console:** Settings → Users and permissions → add the service-account email (Full or Restricted).
5. Base64 the key and set it as `GOOGLE_SA_KEY_B64`:
   - Linux: `base64 -w0 service-account.json`
   - macOS: `base64 service-account.json | tr -d '\n'`

### Clarity token
Clarity → Settings → **Data Export** → generate an API token → set `CLARITY_API_TOKEN`.
Note: the export API only returns the **last 1–3 days** and allows ~**10 requests/day**.

## Run locally

```bash
npm install
npm start           # with a .env file (see .env.example)
npx @modelcontextprotocol/inspector   # connect to http://localhost:3000/mcp
```

## Deploy on Hostinger Cloud

hPanel → Web Apps → the app is already created at your temporary domain. To update:
re-upload the project zip (or redeploy from Git when enabled), set the env vars above
under the app's **Environment variables**, and redeploy.

## Add to Claude

Settings → Connectors → Add custom connector → `https://<your-domain>/mcp`.
If `MCP_API_KEY` is set, add header `Authorization: Bearer <your key>`.

> Claude connects from Anthropic's cloud — the server must be public HTTPS on port 443.
> Cold start: the first call after idle is a little slow while Hostinger wakes the app.
