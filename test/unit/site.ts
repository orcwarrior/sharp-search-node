/**
 * site.ts — Node port of tests/test.py's Site: a local stand-in for a public website, with the
 * same routes and the same BOT_CHECK page the Challenge tests use.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export const BOT_CHECK =
  '<form method="GET" action="/checked"><input type="hidden" name="solution"></form><script>document.cookie = "passed=1";' +
  'document.addEventListener("DOMContentLoaded", async () => { const form = document.forms[0];' +
  'form.elements.namedItem("solution").value = await (async (e) => e + e)("ab"); form.requestSubmit() })</script>';

export interface Site {
  port: number;
  close(): Promise<void>;
}

export async function startSite(): Promise<Site> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const query = url.searchParams;
    const port = (server.address() as AddressInfo).port;
    const agent = String(req.headers["user-agent"] ?? "");
    const answer = (status: number, body: Buffer = Buffer.alloc(0), kind = "text/html", location?: string): void => {
      const headers: Record<string, string> = { "content-type": kind, "content-length": String(body.length) };
      if (location) headers.location = location;
      res.writeHead(status, headers);
      res.end(body);
    };
    if (path === "/hop") answer(302, Buffer.alloc(0), "text/html", "/page");
    else if (path === "/loop") answer(302, Buffer.alloc(0), "text/html", "/loop");
    else if (path === "/away") answer(302, Buffer.alloc(0), "text/html", `http://127.0.0.2:${port}/page`);
    else if (path === "/page") answer(200, Buffer.from("<title>Arrived</title><p>Arrived</p>"));
    else if (path === "/checked") {
      const passed = query.get("solution") === "abab" && (req.headers.cookie ?? "").includes("passed=1");
      answer(200, Buffer.from(passed ? "<p>Welcome</p>" : BOT_CHECK));
    } else if (path === "/shell") {
      answer(200, Buffer.from(agent.startsWith("Slackbot") ? "<p>Welcome to the page</p>" : `<nav>${'<a href="/page">Page</a>'.repeat(10)}</nav><p>Loading...</p><script></script>`));
    } else if (path === "/splash") {
      answer(200, Buffer.from(agent.startsWith("Slackbot") ? "<p>Welcome to the page</p>" : "<p>Checking</p><script></script>"));
    } else if (path === "/anubis") {
      answer(200, Buffer.from(agent.includes("Mozilla") ? `<script id="anubis_version">"v1"</script><p>Making sure you're not a bot!</p>` : "<p>Welcome</p>"));
    } else if (path === "/previews") {
      if (agent.startsWith("Slackbot")) answer(200, Buffer.from("<p>Welcome</p>"));
      else answer(403);
    } else if (path === "/refused") {
      if (agent.includes("Safari")) answer(403);
      else answer(200);
    } else if (path === "/picture") {
      answer(200, Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    } else if (path === "/search") {
      answer(302, Buffer.alloc(0), "text/html", "/page");
    } else if (path === "/drip") {
      res.writeHead(200, { "content-type": "text/html" });
      let sent = 0;
      const timer = setInterval(() => {
        res.write("<p>Drop</p>");
        if (++sent >= 200) {
          clearInterval(timer);
          res.end();
        }
      }, 100);
      res.on("close", () => clearInterval(timer));
    } else if (path === "/cookie") {
      answer(200, Buffer.from(`<p>${req.headers.cookie ?? ""}</p>`));
    } else if (path === "/bytes") {
      answer(200, Buffer.alloc(Number(query.get("n") ?? "0"), 0x78));
    } else {
      answer(404, Buffer.from("<p>Not here</p>"));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}