import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AgentPermissionMode } from "../../shared/contracts/ai";

export interface McpSessionRoute {
  token: string;
  workspaceRoot: string;
  permissionMode: AgentPermissionMode;
}

const MAX_BODY_BYTES = 1024 * 1024;

function isAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer") return false;
  const supplied = Buffer.from(parts[1] ?? "", "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Loopback-only (`127.0.0.1`) Streamable HTTP MCP transport with per-session
 * cryptographic Bearer tokens and workspace/permission scoping.
 */
export class LocalMcpHttpTransport {
  private httpServer: Server | null = null;
  private port = 0;
  private readonly routes = new Map<string, McpSessionRoute>();

  constructor(
    private readonly createServerForRoute: (route: McpSessionRoute) => McpServer
  ) {}

  get isRunning(): boolean {
    return this.httpServer !== null && this.port > 0;
  }

  async start(): Promise<{ port: number }> {
    if (this.httpServer && this.port > 0) {
      return { port: this.port };
    }

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    if (!address || typeof address.port !== "number") {
      server.close();
      throw new Error("Could not bind local Easy LaTeX MCP HTTP server");
    }

    this.httpServer = server;
    this.port = address.port;
    return { port: this.port };
  }

  registerSessionRoute(workspaceRoot: string, permissionMode: AgentPermissionMode): {
    routeId: string;
    url: string;
    token: string;
  } {
    if (!this.isRunning) {
      throw new Error("Local MCP HTTP transport must be started before registering session routes");
    }
    const routeId = randomBytes(12).toString("hex");
    const token = randomBytes(24).toString("base64url");
    this.routes.set(routeId, { token, workspaceRoot, permissionMode });
    return {
      routeId,
      url: `http://127.0.0.1:${this.port}/mcp/${routeId}`,
      token
    };
  }

  revokeSessionRoute(routeId: string): void {
    this.routes.delete(routeId);
  }

  updateSessionRouteMode(routeId: string, permissionMode: AgentPermissionMode): void {
    const existing = this.routes.get(routeId);
    if (existing) {
      existing.permissionMode = permissionMode;
    }
  }

  revokeAllRoutes(): void {
    this.routes.clear();
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden origin" }));
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    const match = /^\/mcp\/([a-f0-9]{24})$/.exec(parsedUrl.pathname);
    if (!match) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unknown MCP endpoint" }));
      return;
    }

    const route = this.routes.get(match[1]!);
    if (!route) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "MCP session route expired" }));
      return;
    }

    if (!isAuthorized(req.headers.authorization, route.token)) {
      res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json", Allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : "Invalid body" }));
      return;
    }

    const mcpServer = this.createServerForRoute(route);
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true
    });

    res.once("close", () => {
      void transport.close().catch(() => undefined);
      void mcpServer.close().catch(() => undefined);
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null
        }));
      }
    }
  }

  async stop(): Promise<void> {
    this.routes.clear();
    const server = this.httpServer;
    this.httpServer = null;
    this.port = 0;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
