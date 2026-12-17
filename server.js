// Slow Draw MCP server
// Remote MCP server over Streamable HTTP (stateless mode), built to run as a
// Node.js "Web App" on Hostinger Cloud hosting.
//
// - One HTTP endpoint: POST /mcp
// - Stateless: a fresh MCP server + transport is created per request, so it
//   survives Hostinger putting the app to sleep when idle (cold starts are fine).
// - Optional bearer-token auth via the MCP_API_KEY env var.

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.MCP_API_KEY || ""; // leave empty to disable auth
const SERVER_NAME = "slowdraw-mcp";
const SERVER_VERSION = "0.1.0";

// --------------------------------------------------------------------------
// Tools
// Build a fresh server instance per request (required for stateless mode).
// --------------------------------------------------------------------------
function createMcpServer() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  // 1) ping — health/sanity check so you can confirm the server is reachable.
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description: "Health check. Returns 'pong' and the current server time.",
      inputSchema: {},
    },
    async () => ({
      content: [{ type: "text", text: `pong @ ${new Date().toISOString()}` }],
    })
  );

  // 2) add — trivial demo tool, handy to confirm argument passing works.
  server.registerTool(
    "add",
    {
      title: "Add numbers",
      description: "Add two numbers and return the sum.",
      inputSchema: { a: z.number(), b: z.number() },
    },
    async ({ a, b }) => ({
      content: [{ type: "text", text: String(a + b) }],
    })
  );

  // 3) get_order_status — scaffolded for The Slow Draw's WooCommerce store.
  //    Returns mock data for now. To go live, set WOO_URL / WOO_KEY / WOO_SECRET
  //    (WooCommerce > Settings > Advanced > REST API) and uncomment the block below.
  server.registerTool(
    "get_order_status",
    {
      title: "Get order status",
      description:
        "Look up the status of a Slow Draw order by its order ID. " +
        "Demo data until WooCommerce credentials are wired in.",
      inputSchema: {
        orderId: z.string().describe("The WooCommerce order ID, e.g. '1024'"),
      },
    },
    async ({ orderId }) => {
      // --- LIVE VERSION (uncomment once env vars are set) -------------------
      // const { WOO_URL, WOO_KEY, WOO_SECRET } = process.env;
      // if (WOO_URL && WOO_KEY && WOO_SECRET) {
      //   const auth = Buffer.from(`${WOO_KEY}:${WOO_SECRET}`).toString("base64");
      //   const r = await fetch(
      //     `${WOO_URL}/wp-json/wc/v3/orders/${encodeURIComponent(orderId)}`,
      //     { headers: { Authorization: `Basic ${auth}` } }
      //   );
      //   if (!r.ok) {
      //     return {
      //       isError: true,
      //       content: [{ type: "text", text: `Order ${orderId}: not found (HTTP ${r.status}).` }],
      //     };
      //   }
      //   const o = await r.json();
      //   return {
      //     content: [{
      //       type: "text",
      //       text: `Order ${o.id}: ${o.status}. Total \u20B9${o.total}. Placed ${o.date_created}.`,
      //     }],
      //   };
      // }
      // ---------------------------------------------------------------------

      const mock = {
        id: orderId,
        status: "shipped",
        courier: "Delhivery",
        tracking: "DL" + orderId + "IN",
        total: "1770",
      };
      return {
        content: [
          {
            type: "text",
            text: [
              `Order ${mock.id}`,
              `Status:   ${mock.status}`,
              `Courier:  ${mock.courier}`,
              `Tracking: ${mock.tracking}`,
              `Total:    \u20B9${mock.total}`,
              ``,
              `(Demo data — set WOO_URL/WOO_KEY/WOO_SECRET and uncomment the live block in server.js.)`,
            ].join("\n"),
          },
        ],
      };
    }
  );

  return server;
}

// --------------------------------------------------------------------------
// HTTP app
// --------------------------------------------------------------------------
const app = express();
app.use(express.json());

// Plain landing page — useful for Hostinger / uptime checks.
app.get("/", (_req, res) => {
  res.type("text").send(`${SERVER_NAME} v${SERVER_VERSION} — MCP endpoint: POST /mcp`);
});

// Optional bearer-token auth. Disabled automatically when MCP_API_KEY is unset.
function authorized(req, res) {
  if (!API_KEY) return true;
  const header = req.headers["authorization"] || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token !== API_KEY) {
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null,
    });
    return false;
  }
  return true;
}

// The one MCP endpoint — stateless Streamable HTTP, JSON responses.
app.post("/mcp", async (req, res) => {
  if (!authorized(req, res)) return;

  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // return one JSON response instead of an SSE stream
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
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

// Stateless servers have no SSE stream (GET) and no session to delete (DELETE).
const methodNotAllowed = (_req, res) =>
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  });
app.get("/mcp", methodNotAllowed);
app.delete("/mcp", methodNotAllowed);

app.listen(PORT, () => {
  console.log(`${SERVER_NAME} v${SERVER_VERSION} listening on :${PORT}  (MCP: POST /mcp)`);
});
