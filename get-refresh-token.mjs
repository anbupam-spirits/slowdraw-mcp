// get-refresh-token.mjs — one-time OAuth consent to mint a Google refresh token
// for GA4 + Search Console (read-only). No npm install needed (Node 18+).
//
// Run:
//   GOOGLE_CLIENT_ID='...' GOOGLE_CLIENT_SECRET='...' node get-refresh-token.mjs
//
// Then open the printed URL, approve, and copy the refresh token from the terminal.
// Put it into Hostinger as GOOGLE_REFRESH_TOKEN (do NOT paste it into chat).

import http from "node:http";
import { randomBytes } from "node:crypto";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET env vars first.");
  process.exit(1);
}

const PORT = 4567;
const REDIRECT = `http://localhost:${PORT}`;
const SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/webmasters.readonly",
].join(" ");
const state = randomBytes(8).toString("hex");

const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT);
  const code = url.searchParams.get("code");
  if (!code) {
    res.writeHead(400).end("No authorization code in request.");
    return;
  }
  if (url.searchParams.get("state") !== state) {
    res.writeHead(400).end("State mismatch — please re-run the script.");
    return;
  }
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT,
        grant_type: "authorization_code",
      }),
    });
    const tok = await r.json();
    if (tok.refresh_token) {
      res.writeHead(200, { "Content-Type": "text/plain" }).end(
        "Success! Your refresh token is printed in the terminal. You can close this tab."
      );
      console.log("\n==================== REFRESH TOKEN ====================\n");
      console.log(tok.refresh_token);
      console.log("\n======================================================");
      console.log("Paste this into Hostinger as GOOGLE_REFRESH_TOKEN. Keep it secret.\n");
    } else {
      res.writeHead(500).end("No refresh_token returned — see terminal.");
      console.error("\nNo refresh_token in response. Full response:\n", tok);
      console.error(
        "\nTip: if you've authorized before, revoke prior access at " +
          "https://myaccount.google.com/permissions and re-run (prompt=consent is already set)."
      );
    }
  } catch (e) {
    res.writeHead(500).end("Token exchange failed — see terminal.");
    console.error(e);
  } finally {
    setTimeout(() => server.close(() => process.exit(0)), 800);
  }
});

server.listen(PORT, () => {
  console.log("\nStep 1 — open this URL in your browser (sign in with the Google account that has access to GA4 + Search Console):\n");
  console.log(authUrl);
  console.log("\nStep 2 — click Allow. You'll be redirected back here and the refresh token prints below.\n");
});
