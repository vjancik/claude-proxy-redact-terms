// Local proxy between Claude Code and the API. Anything it can't make safe is refused, never forwarded.
import { redactBody, RefusedError } from "./body.ts";
import { type Config, ConfigError, ConfigSource, readPort } from "./config.ts";
import { handleToolHook } from "./hooks.ts";
import { installWarnings } from "./install.ts";
import { VERSION } from "./version.ts";

const IDLE_EXIT_MS = 12 * 60 * 60 * 1000;
const CREDENTIAL_HEADERS = new Set(["authorization", "x-api-key", "cookie", "proxy-authorization"]);

export interface Health {
  app: "claude-filter";
  version: string;
  root: string;
  configError?: string;
  warnings: string[];
  redactions: Record<string, number>;
  refused: number;
  lastRefusal?: string;
}

export function startProxy(root: string, options: { onIdle?: () => void; onShutdown?: () => void } = {}) {
  const source = new ConfigSource(root);
  const port = readPort(root);
  /** The warnings each session has already been shown. */
  const shown = new Map<string, string>();
  const redactions: Record<string, number> = {};
  let refused = 0;
  let lastRefusal: string | undefined;
  let lastUsed = Date.now();

  const refuse = (message: string) => {
    refused++;
    lastRefusal = message;
    return Response.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: `claude-filter blocked this request: ${message}` },
      },
      { status: 400 },
    );
  };

  async function forward(req: Request, url: URL, config: Config): Promise<Response> {
    const { matcher } = config;
    for (const [name, value] of req.headers) {
      if (!CREDENTIAL_HEADERS.has(name) && matcher.find(value).length)
        return refuse(`protected term in the ${name} header`);
    }
    if (matcher.find(url.pathname + url.search).length) return refuse("protected term in the request URL");

    let body: string | undefined;
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length) {
      if ((req.headers.get("content-encoding") ?? "identity") !== "identity") return refuse("compressed request body");
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        return refuse("the request body isn't JSON, so it can't be checked");
      }
      body = JSON.stringify(
        redactBody(parsed, config, (label) => {
          redactions[label] = (redactions[label] ?? 0) + 1;
        }),
      );
    }

    const headers = new Headers(req.headers);
    for (const name of ["host", "content-length", "connection", "accept-encoding"]) headers.delete(name);
    headers.set("accept-encoding", "identity");
    let response: Response;
    try {
      response = await fetch(config.upstream + url.pathname + url.search, {
        method: req.method,
        headers,
        body,
        redirect: "manual",
        signal: req.signal,
        timeout: false,
      } as RequestInit);
    } catch {
      return Response.json(
        {
          type: "error",
          error: { type: "api_error", message: `claude-filter couldn't reach ${new URL(config.upstream).host}` },
        },
        { status: 502 },
      );
    }
    const responseHeaders = new Headers(response.headers);
    for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection"])
      responseHeaders.delete(name);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  }

  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    maxRequestBodySize: 256 * 1024 * 1024,
    async fetch(req) {
      const url = new URL(req.url);
      // Stops web pages from reaching the proxy through DNS rebinding.
      if (!["127.0.0.1", "localhost"].includes(url.hostname)) return new Response("Forbidden", { status: 403 });

      if (url.pathname === "/__filter/health") {
        const health: Health = {
          app: "claude-filter",
          version: VERSION,
          root,
          warnings: [],
          redactions,
          refused,
          lastRefusal,
        };
        try {
          health.warnings = [...source.load().warnings, ...installWarnings(root, port)];
          // A session is shown its warnings once, and again when they change.
          const session = url.searchParams.get("session");
          if (session !== null) {
            const key = health.warnings.join("\n");
            if (shown.get(session) === key) health.warnings = [];
            else shown.set(session, key);
          }
        } catch (error) {
          health.configError = (error as Error).message;
        }
        return Response.json(health);
      }
      if (url.pathname === "/__filter/shutdown" && req.method === "POST" && req.headers.has("x-claude-filter")) {
        setTimeout(() => options.onShutdown?.(), 50);
        return Response.json({ ok: true });
      }

      lastUsed = Date.now();
      try {
        const config = source.load();
        if (url.pathname === "/__filter/hook")
          return Response.json(handleToolHook((await req.json()) as object, config));
        return await forward(req, url, config);
      } catch (error) {
        // Unexpected errors can quote request content, so only known messages are passed on.
        const known = error instanceof RefusedError || error instanceof ConfigError;
        return refuse(known ? error.message : `internal error (${(error as Error).name})`);
      }
    },
  });

  const idle = setInterval(() => {
    if (Date.now() - lastUsed > IDLE_EXIT_MS && server.pendingRequests === 0) options.onIdle?.();
  }, 60_000);
  idle.unref();
  return server;
}
