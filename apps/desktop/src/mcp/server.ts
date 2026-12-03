import type { AgentPermissionMode } from "../shared/contracts/ai";
import type { McpConnectionProvider } from "../ai/core/agent-manager";
import type { McpServerConnectionSpec } from "../ai/core/agent-provider";
import { createConfiguredEasyLatexMcpServer, type EasyLatexMcpToolDeps } from "./tool-registry";
import { LocalMcpHttpTransport } from "./transport/local-http-transport";

/**
 * Easy LaTeX MCP Server lifecycle coordinator.
 *
 * Exposes a loopback-only authenticated Streamable HTTP MCP endpoint scoped strictly
 * to the active project workspace and session permission mode. Passed to ACP agents
 * via `session/new` `mcpServers`.
 */
export class EasyLatexMcpServer implements McpConnectionProvider {
  private readonly httpTransport: LocalMcpHttpTransport;
  private readonly routeByWorkspace = new Map<string, { routeId: string; url: string; token: string }>();

  constructor(private readonly deps: EasyLatexMcpToolDeps) {
    this.httpTransport = new LocalMcpHttpTransport((route) => {
      // Enforce workspace match so stale tokens can never operate on a different open project.
      const currentWorkspace = this.deps.project.current()?.project.workspacePath;
      if (currentWorkspace && currentWorkspace !== route.workspaceRoot) {
        throw new Error("MCP session workspace does not match the currently open project.");
      }
      const effectiveMode = this.deps.getPermissionMode
        ? this.deps.getPermissionMode()
        : route.permissionMode;
      return createConfiguredEasyLatexMcpServer(this.deps, {
        permissionMode: effectiveMode
      });
    });
  }

  async start(): Promise<void> {
    await this.httpTransport.start();
  }

  async getSessionServers(
    workspaceRoot: string,
    permissionMode: AgentPermissionMode
  ): Promise<McpServerConnectionSpec[]> {
    await this.start();
    let route = this.routeByWorkspace.get(workspaceRoot);
    if (!route) {
      route = this.httpTransport.registerSessionRoute(workspaceRoot, permissionMode);
      this.routeByWorkspace.set(workspaceRoot, route);
    } else {
      this.httpTransport.updateSessionRouteMode(route.routeId, permissionMode);
    }

    return [
      {
        name: "easy-latex",
        transport: "http",
        url: route.url,
        headers: [{ name: "Authorization", value: `Bearer ${route.token}` }]
      }
    ];
  }

  setPermissionMode(permissionMode: AgentPermissionMode): void {
    for (const route of this.routeByWorkspace.values()) {
      this.httpTransport.updateSessionRouteMode(route.routeId, permissionMode);
    }
  }

  revokeWorkspaceSessions(workspaceRoot?: string): void {
    if (!workspaceRoot) {
      this.routeByWorkspace.clear();
      this.httpTransport.revokeAllRoutes();
      return;
    }
    const route = this.routeByWorkspace.get(workspaceRoot);
    if (route) {
      this.httpTransport.revokeSessionRoute(route.routeId);
      this.routeByWorkspace.delete(workspaceRoot);
    }
  }

  async stop(): Promise<void> {
    this.routeByWorkspace.clear();
    await this.httpTransport.stop();
  }
}
