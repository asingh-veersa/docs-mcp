import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { registerDatabaseTools } from "../mcp-server/mcp/database/index.ts";
import {registerApiTools} from '../mcp-server/mcp/api/index.ts'
import { registerWeatherTools } from "../mcp-server/mcp/weather/index.ts";
import cors from "cors";

function createCombinedServer() {
  const server = new McpServer({
    name: "personal-mcp",
    version: "1.0.0",
  });

  registerDatabaseTools(server);
  registerWeatherTools(server);
  registerApiTools(server);

  return server;
}

function isInitializeRequest(body: unknown) {
  return (
    !!body &&
    typeof body === "object" &&
    (body as { method?: unknown }).method === "initialize"
  );
}

const app = createMcpExpressApp({
  host: "0.0.0.0",
  allowedHosts: ["127.0.0.1", "localhost", "host.docker.internal"],
});
app.use(cors());
app.use(express.json());

const transports = new Map<string, StreamableHTTPServerTransport>();

async function handleMcpRequest(req: express.Request, res: express.Response) {
  const sessionIdHeader = req.headers["mcp-session-id"];
  const sessionId =
    typeof sessionIdHeader === "string" ? sessionIdHeader : undefined;

  try {
    let transport = sessionId ? transports.get(sessionId) : undefined;

    if (!transport) {
      if (sessionId || !isInitializeRequest(req.body)) {
        res.status(400).json({
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message: "Bad Request: No valid session ID provided",
          },
          id: null,
        });
        return;
      }

      const createdTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          transports.set(newSessionId, createdTransport);
        },
      });

      createdTransport.onclose = () => {
        const activeSessionId = createdTransport.sessionId;
        if (activeSessionId) {
          transports.delete(activeSessionId);
        }
      };

      const server = createCombinedServer();
      await server.connect(createdTransport);
      transport = createdTransport;
    }

    if (!transport) {
      throw new Error("Transport was not initialized.");
    }

    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("Error handling MCP request:", error);

    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal server error",
        },
        id: null,
      });
    }
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/mcp", handleMcpRequest);
app.get("/mcp", handleMcpRequest);
app.delete("/mcp", handleMcpRequest);

const port = Number(process.env.PORT ?? 4000);
const httpServer = app.listen(port, "0.0.0.0", () => {
  console.log(
    `MCP Streamable HTTP server listening on http://0.0.0.0:${port}/mcp`,
  );
});

export { app, httpServer };
