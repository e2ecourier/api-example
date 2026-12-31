// Single-developer checkout demo. Do not expose this server to the Internet.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { prepare, scenarios } from "./example.mjs";

const page = readFileSync(new URL("checkout.html", import.meta.url));
export function createShop(start = prepare) {
  const quotes = new Map();
  const server = createServer(async (req, res) => {
    const host = "127.0.0.1:" + server.address().port;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const json = (status, value) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    if (req.headers.host !== host)
      return json(403, { error: "Use the local checkout address." });
    if (req.method === "GET" && req.url === "/")
      return res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(page);
    if (
      req.method !== "POST" ||
      req.headers.origin !== "http://" + host ||
      req.headers["x-demo"] !== "checkout"
    )
      return json(403, { error: "Use the local checkout page." });

    let lines = [];
    try {
      for (const [id, entry] of quotes)
        if (entry.expires <= Date.now()) quotes.delete(id);
      const [, action, value, extra] = req.url.split("/");
      if (
        extra === undefined &&
        action === "quote" &&
        scenarios.includes(value)
      ) {
        if (quotes.size >= 25)
          return json(429, { error: "Wait for an open quote to expire." });
        const quote = await start(value, process.env, fetch, (line) =>
          lines.push(line),
        );
        // Only the reference, price and safe request trace go to the browser.
        const id = randomUUID();
        quotes.set(id, {
          quote,
          lines,
          expires: Date.parse(quote.summary.expires),
        });
        return json(200, { id, summary: quote.summary, lines });
      }
      if (extra === undefined && action === "book") {
        const entry = quotes.get(value);
        if (!entry)
          return json(409, {
            error: "The quote expired. Request a new price.",
          });
        lines = entry.lines;
        // Double-clicks and page retries share a single booking and simulation.
        entry.result ??= entry.quote.book();
        return json(200, { result: await entry.result, lines });
      }
      return json(404, { error: "Unknown action." });
    } catch (error) {
      return json(502, { error: error.message, lines });
    }
  });
  return server;
}

if (import.meta.main)
  createShop().listen(8787, "127.0.0.1", () => {
    console.log(
      "Open http://127.0.0.1:8787 in your browser. Use fictional sandbox orders only.",
    );
  });
