// Slow Draw MCP server
// Remote MCP server over Streamable HTTP (stateless mode), built to run as a
// Node.js "Web App" on Hostinger Cloud hosting.
//
// Exposes The Slow Draw's analytics to any MCP client (e.g. Claude) through one
// connector URL:
//   - Google Analytics 4   (ga4_*)
//   - Google Search Console (gsc_*)
//   - Microsoft Clarity     (clarity_*)
//   - WooCommerce order lookup (get_order_status) — mock until creds are set
//
// Credentials come ONLY from environment variables (never committed):
//   MCP_API_KEY        optional bearer token guarding this endpoint
//   GOOGLE_SA_KEY_B64  base64 of a Google service-account JSON key (GA4 + GSC)
//   GA4_PROPERTY_ID    GA4 property id            (default 529231188)
//   GSC_SITE_URL       Search Console property    (default https://theslowdraw.com/)
//   CLARITY_API_TOKEN  Microsoft Clarity Data Export API token
//   WOO_URL/WOO_KEY/WOO_SECRET  WooCommerce REST API (optional)

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { google } from "googleapis";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.MCP_API_KEY || "";
const SERVER_NAME = "slowdraw-mcp";
const SERVER_VERSION = "0.3.1";

const GA4_PROPERTY_ID = process.env.GA4_PROPERTY_ID || "529231188";
const GSC_SITE_URL = process.env.GSC_SITE_URL || "https://theslowdraw.com/";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const GOOGLE_REFRESH_TOKEN = process.env.GOOGLE_REFRESH_TOKEN || "";
const CLARITY_API_TOKEN = process.env.CLARITY_API_TOKEN || "";

// --------------------------------------------------------------------------
// Google auth (OAuth 2.0 refresh token) — shared by GA4 and Search Console.
// No service-account key needed; the refresh token is minted once via consent.
// --------------------------------------------------------------------------
let _googleAuth = null;
function getGoogleAuth() {
  const missing = [
    !GOOGLE_CLIENT_ID && "GOOGLE_CLIENT_ID",
    !GOOGLE_CLIENT_SECRET && "GOOGLE_CLIENT_SECRET",
    !GOOGLE_REFRESH_TOKEN && "GOOGLE_REFRESH_TOKEN",
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`Google OAuth not configured. Missing env var(s): ${missing.join(", ")}.`);
  }
  if (!_googleAuth) {
    _googleAuth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
    _googleAuth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN });
  }
  return _googleAuth;
}
async function googleAuthClient() {
  // The OAuth2 client can be passed directly as `auth`; googleapis refreshes
  // the access token from the refresh token automatically.
  return getGoogleAuth();
}

// Wrap a tool body so thrown errors become a clean MCP error result.
async function safe(fn) {
  try {
    return await fn();
  } catch (err) {
    const msg = err?.response?.data?.error?.message || err?.message || String(err);
    return { isError: true, content: [{ type: "text", text: `Error: ${msg}` }] };
  }
}
const text = (t) => ({ content: [{ type: "text", text: t }] });

// --------------------------------------------------------------------------
// GA4 helpers
// --------------------------------------------------------------------------
async function ga4RunReport(requestBody) {
  const auth = await googleAuthClient();
  const res = await google.analyticsdata("v1beta").properties.runReport({
    auth,
    property: `properties/${GA4_PROPERTY_ID}`,
    requestBody,
  });
  return res.data;
}

// --------------------------------------------------------------------------
// Search Console helper
// --------------------------------------------------------------------------
function daysAgoISO(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}
async function gscQuery(requestBody) {
  const auth = await googleAuthClient();
  const res = await google.searchconsole("v1").searchanalytics.query({
    auth,
    siteUrl: GSC_SITE_URL,
    requestBody,
  });
  return res.data;
}

// --------------------------------------------------------------------------
// Clarity helper (Data Export API — GET, Bearer token, max 3 days)
// --------------------------------------------------------------------------
async function clarityInsights(numOfDays, dimensions) {
  if (!CLARITY_API_TOKEN) {
    throw new Error(
      "Clarity not configured. Set CLARITY_API_TOKEN (Clarity > Settings > Data Export) in the environment."
    );
  }
  const url = new URL("https://www.clarity.ms/export-data/api/v1/project-live-insights");
  url.searchParams.set("numOfDays", String(numOfDays));
  (dimensions || []).forEach((d, i) => {
    if (d) url.searchParams.set(`dimension${i + 1}`, d);
  });
  const r = await fetch(url, { headers: { Authorization: `Bearer ${CLARITY_API_TOKEN}` } });
  const body = await r.text();
  if (!r.ok) {
    throw new Error(`Clarity API returned HTTP ${r.status}. ${body.slice(0, 300)}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

// --------------------------------------------------------------------------
// Build the MCP server (fresh per request — required for stateless mode)
// --------------------------------------------------------------------------
function createMcpServer() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  // ---- Health / demo ----
  server.registerTool(
    "ping",
    { title: "Ping", description: "Health check. Returns 'pong' and the server time.", inputSchema: {} },
    async () => text(`pong @ ${new Date().toISOString()}`)
  );

  server.registerTool(
    "add",
    { title: "Add numbers", description: "Add two numbers.", inputSchema: { a: z.number(), b: z.number() } },
    async ({ a, b }) => text(String(a + b))
  );

  // TEMPORARY read-only diagnostic: lists directory ENTRY NAMES only (no file
  // contents) to map what this sandboxed app can reach. Removed once the scoped
  // file tools are designed.
  server.registerTool(
    "fs_probe",
    {
      title: "Filesystem probe (diagnostic)",
      description: "Read-only: lists directory entry names/types/sizes (no file contents). Diagnostic only.",
      inputSchema: {
        path: z.string().optional().describe("Absolute path to list; defaults to the app's working directory"),
      },
    },
    async ({ path }) =>
      safe(async () => {
        const target = path && path.length ? path : process.cwd();
        const header = `cwd=${process.cwd()}\nhome=${os.homedir()}\ntarget=${target}\n`;
        let dirents;
        try {
          dirents = fs.readdirSync(target, { withFileTypes: true });
        } catch (e) {
          return text(`${header}ERROR: ${e.code || ""} ${e.message}`);
        }
        const lines = dirents.slice(0, 300).map((d) => {
          const kind = d.isDirectory() ? "d" : d.isSymbolicLink() ? "l" : "f";
          let size = "";
          if (d.isFile()) {
            try {
              size = ` (${fs.statSync(nodePath.join(target, d.name)).size}b)`;
            } catch {
              size = "";
            }
          }
          return `${kind} ${d.name}${size}`;
        });
        return text(`${header}entries (${dirents.length}, showing ${lines.length}):\n` + lines.join("\n"));
      })
  );

  // ======================= GOOGLE ANALYTICS 4 =======================
  server.registerTool(
    "ga4_overview",
    {
      title: "GA4 traffic overview",
      description:
        "Google Analytics 4 totals for The Slow Draw: sessions, users, new users, pageviews, avg engagement. " +
        "Dates accept GA4 relative values (e.g. '7daysAgo', 'yesterday', 'today') or 'YYYY-MM-DD'.",
      inputSchema: {
        start_date: z.string().default("7daysAgo").describe("Start date, e.g. '28daysAgo' or '2026-11-01'"),
        end_date: z.string().default("yesterday").describe("End date, e.g. 'yesterday' or '2026-11-30'"),
      },
    },
    async ({ start_date, end_date }) =>
      safe(async () => {
        const d = await ga4RunReport({
          dateRanges: [{ startDate: start_date, endDate: end_date }],
          metrics: [
            { name: "sessions" },
            { name: "totalUsers" },
            { name: "newUsers" },
            { name: "screenPageViews" },
            { name: "averageSessionDuration" },
            { name: "bounceRate" },
          ],
        });
        const v = d.rows?.[0]?.metricValues?.map((m) => m.value) || [];
        const sec = Math.round(Number(v[4] || 0));
        return text(
          `GA4 overview for The Slow Draw (${start_date} -> ${end_date}):\n` +
            `Sessions: ${v[0] ?? "-"}\nTotal users: ${v[1] ?? "-"}\nNew users: ${v[2] ?? "-"}\n` +
            `Pageviews: ${v[3] ?? "-"}\nAvg session duration: ${sec}s\n` +
            `Bounce rate: ${v[5] ? (Number(v[5]) * 100).toFixed(1) + "%" : "-"}`
        );
      })
  );

  server.registerTool(
    "ga4_top_pages",
    {
      title: "GA4 top pages",
      description: "Most-viewed pages on The Slow Draw in GA4, by pageviews.",
      inputSchema: {
        start_date: z.string().default("28daysAgo"),
        end_date: z.string().default("yesterday"),
        limit: z.number().int().min(1).max(50).default(10),
      },
    },
    async ({ start_date, end_date, limit }) =>
      safe(async () => {
        const d = await ga4RunReport({
          dateRanges: [{ startDate: start_date, endDate: end_date }],
          dimensions: [{ name: "pagePath" }],
          metrics: [{ name: "screenPageViews" }, { name: "sessions" }],
          orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
          limit,
        });
        const lines = (d.rows || []).map(
          (r) => `${r.dimensionValues[0].value} — ${r.metricValues[0].value} views, ${r.metricValues[1].value} sessions`
        );
        return text(
          `GA4 top pages (${start_date} -> ${end_date}):\n` + (lines.join("\n") || "No data.")
        );
      })
  );

  server.registerTool(
    "ga4_traffic_sources",
    {
      title: "GA4 traffic sources",
      description: "Sessions and users by default channel group (Organic, Direct, Referral, etc.) in GA4.",
      inputSchema: {
        start_date: z.string().default("28daysAgo"),
        end_date: z.string().default("yesterday"),
        limit: z.number().int().min(1).max(50).default(10),
      },
    },
    async ({ start_date, end_date, limit }) =>
      safe(async () => {
        const d = await ga4RunReport({
          dateRanges: [{ startDate: start_date, endDate: end_date }],
          dimensions: [{ name: "sessionDefaultChannelGroup" }],
          metrics: [{ name: "sessions" }, { name: "totalUsers" }],
          orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
          limit,
        });
        const lines = (d.rows || []).map(
          (r) => `${r.dimensionValues[0].value} — ${r.metricValues[0].value} sessions, ${r.metricValues[1].value} users`
        );
        return text(
          `GA4 traffic by channel (${start_date} -> ${end_date}):\n` + (lines.join("\n") || "No data.")
        );
      })
  );

  // ======================= SEARCH CONSOLE =======================
  server.registerTool(
    "gsc_overview",
    {
      title: "Search Console overview",
      description: "Total Google Search clicks, impressions, CTR and average position for The Slow Draw.",
      inputSchema: { days: z.number().int().min(1).max(480).default(28) },
    },
    async ({ days }) =>
      safe(async () => {
        const d = await gscQuery({ startDate: daysAgoISO(days), endDate: daysAgoISO(1), dimensions: [] });
        const row = d.rows?.[0];
        if (!row) return text(`Search Console: no data for the last ${days} days.`);
        return text(
          `Search Console overview for The Slow Draw (last ${days} days):\n` +
            `Clicks: ${row.clicks}\nImpressions: ${row.impressions}\n` +
            `CTR: ${(row.ctr * 100).toFixed(1)}%\nAvg position: ${row.position.toFixed(1)}`
        );
      })
  );

  server.registerTool(
    "gsc_top_queries",
    {
      title: "Search Console top queries",
      description: "Top Google Search queries bringing people to The Slow Draw (clicks, impressions, CTR, position).",
      inputSchema: {
        days: z.number().int().min(1).max(480).default(28),
        limit: z.number().int().min(1).max(100).default(10),
      },
    },
    async ({ days, limit }) =>
      safe(async () => {
        const d = await gscQuery({
          startDate: daysAgoISO(days),
          endDate: daysAgoISO(1),
          dimensions: ["query"],
          rowLimit: limit,
        });
        const lines = (d.rows || []).map(
          (r) =>
            `"${r.keys[0]}" — ${r.clicks} clicks, ${r.impressions} impr, ${(r.ctr * 100).toFixed(1)}% CTR, pos ${r.position.toFixed(1)}`
        );
        return text(`Search Console top queries (last ${days} days):\n` + (lines.join("\n") || "No data."));
      })
  );

  server.registerTool(
    "gsc_top_pages",
    {
      title: "Search Console top pages",
      description: "Top landing pages from Google Search for The Slow Draw.",
      inputSchema: {
        days: z.number().int().min(1).max(480).default(28),
        limit: z.number().int().min(1).max(100).default(10),
      },
    },
    async ({ days, limit }) =>
      safe(async () => {
        const d = await gscQuery({
          startDate: daysAgoISO(days),
          endDate: daysAgoISO(1),
          dimensions: ["page"],
          rowLimit: limit,
        });
        const lines = (d.rows || []).map(
          (r) => `${r.keys[0]} — ${r.clicks} clicks, ${r.impressions} impr, pos ${r.position.toFixed(1)}`
        );
        return text(`Search Console top pages (last ${days} days):\n` + (lines.join("\n") || "No data."));
      })
  );

  // ======================= MICROSOFT CLARITY =======================
  server.registerTool(
    "clarity_insights",
    {
      title: "Clarity insights",
      description:
        "Microsoft Clarity behaviour insights for The Slow Draw (sessions, engagement, scroll, dead/rage clicks, etc.). " +
        "Note: Clarity's export API only covers the last 1-3 days and allows ~10 requests per day.",
      inputSchema: {
        num_days: z.number().int().min(1).max(3).default(3).describe("Days back (1-3 only)"),
        dimension: z
          .enum(["Browser", "Device", "Country", "OS", "Source", "Medium", "Campaign", "Channel", "URL"])
          .optional()
          .describe("Optional breakdown dimension"),
      },
    },
    async ({ num_days, dimension }) =>
      safe(async () => {
        const data = await clarityInsights(num_days, dimension ? [dimension] : []);
        const metrics = Array.isArray(data) ? data : [];
        if (!metrics.length) return text(`Clarity: no data returned for the last ${num_days} day(s).`);
        const parts = metrics.map((m) => {
          const rows = (m.information || []).slice(0, 10).map((info) => JSON.stringify(info));
          return `# ${m.metricName}\n${rows.join("\n")}`;
        });
        return text(
          `Clarity insights for The Slow Draw (last ${num_days} day(s)${dimension ? ", by " + dimension : ""}):\n\n` +
            parts.join("\n\n")
        );
      })
  );

  // ======================= WOOCOMMERCE (mock) =======================
  server.registerTool(
    "get_order_status",
    {
      title: "Get order status",
      description: "Look up a Slow Draw order by ID. Demo data until WooCommerce credentials are set.",
      inputSchema: { orderId: z.string().describe("WooCommerce order ID, e.g. '1024'") },
    },
    async ({ orderId }) => {
      const { WOO_URL, WOO_KEY, WOO_SECRET } = process.env;
      if (WOO_URL && WOO_KEY && WOO_SECRET) {
        return safe(async () => {
          const auth = Buffer.from(`${WOO_KEY}:${WOO_SECRET}`).toString("base64");
          const r = await fetch(`${WOO_URL}/wp-json/wc/v3/orders/${encodeURIComponent(orderId)}`, {
            headers: { Authorization: `Basic ${auth}` },
          });
          if (!r.ok) return { isError: true, content: [{ type: "text", text: `Order ${orderId}: not found (HTTP ${r.status}).` }] };
          const o = await r.json();
          return text(`Order ${o.id}: ${o.status}. Total \u20B9${o.total}. Placed ${o.date_created}.`);
        });
      }
      return text(
        `Order ${orderId}\nStatus:   shipped\nCourier:  Delhivery\nTracking: DL${orderId}IN\nTotal:    \u20B91770\n\n` +
          `(Demo data — set WOO_URL/WOO_KEY/WOO_SECRET to return live orders.)`
      );
    }
  );

  return server;
}

// --------------------------------------------------------------------------
// HTTP app
// --------------------------------------------------------------------------
const app = express();
app.use(express.json());

app.get("/", (_req, res) => {
  res.type("text").send(`${SERVER_NAME} v${SERVER_VERSION} — MCP endpoint: POST /mcp`);
});

function authorized(req, res) {
  if (!API_KEY) return true;
  const header = req.headers["authorization"] || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token !== API_KEY) {
    res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
    return false;
  }
  return true;
}

app.post("/mcp", async (req, res) => {
  if (!authorized(req, res)) return;
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP request error:", err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
});

const methodNotAllowed = (_req, res) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
app.get("/mcp", methodNotAllowed);
app.delete("/mcp", methodNotAllowed);

app.listen(PORT, () => {
  console.log(`${SERVER_NAME} v${SERVER_VERSION} listening on :${PORT}  (MCP: POST /mcp)`);
});
