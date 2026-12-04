// Dev-only CORS proxy for running the app on web against the backend.
// The backend does not send CORS headers yet (see STATUS.md, "Needs from backend"),
// so a browser on http://localhost:8081 cannot read it directly. Phones (Expo Go) do not need this.
//
// Usage: node scripts/dev-proxy.mjs [target] [port]
//   default target http://localhost:8787, default port 8788
//   then: EXPO_PUBLIC_API_URL=http://localhost:8788 npx expo start --web
import http from "node:http";

const target = new URL(process.argv[2] ?? "http://localhost:8787");
const port = Number(process.argv[3] ?? 8788);

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept",
};

http
  .createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const up = http.request(
      { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } },
      (r) => {
        res.writeHead(r.statusCode ?? 502, { ...r.headers, ...cors });
        r.pipe(res);
      },
    );
    up.on("error", () => {
      res.writeHead(502, { "content-type": "application/json", ...cors });
      res.end(JSON.stringify({ error: { code: "proxy_unreachable", message: `Backend not reachable at ${target.origin}` } }));
    });
    req.pipe(up);
  })
  .listen(port, () => console.log(`CORS proxy on http://localhost:${port} -> ${target.origin}`));
