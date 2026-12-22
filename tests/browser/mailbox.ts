// Stands in for an email service in the browser tests (playwright.config.ts): it keeps each message the
// app's server posts to it, and gives a test those sent to its address, GET /?to=<address>.
import { createServer } from "node:http";

const kept: { to: string }[] = [];
createServer((request, response) => {
  if (request.method === "GET") {
    const to = new URL(request.url ?? "", "http://mailbox").searchParams.get(
      "to",
    );
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(kept.filter((message) => message.to === to)));
    return;
  }
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => (body += chunk));
  request.on("end", () => {
    kept.push(JSON.parse(body) as { to: string });
    response.end("{}");
  });
}).listen(Number(process.env["PORT"]), "127.0.0.1");
