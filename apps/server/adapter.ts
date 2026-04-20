import express from "express";
import fetch from "node-fetch";

const app = express();
app.use(express.json());

const MCP_URL = "http://127.0.0.1:4000/mcp";
const PORT = 5000;

let sessionId: string | null = null;

async function callMcp(method: string, params: any = {}) {
  if (!sessionId) {
    const initRes = await fetch(MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: {
            name: "adapter",
            version: "1.0",
          },
        },
      }),
    });

    sessionId = initRes.headers.get("mcp-session-id");
    if (!sessionId) {
      throw new Error("Failed to initialize MCP session");
    }
  }

  // Step 2: Call actual method
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "mcp-session-id": sessionId!,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method,
      params,
    }),
  });

  const text = await res.text();

  // Extract JSON from SSE (important)
  const match = text.match(/data:\s*(\{.*\})/);
  if (!match) throw new Error("Invalid MCP response");

  return JSON.parse(match[1]);
}

// onyx friendly
app.get("/tools", async (_req, res) => {
  try {
    const result = await callMcp("tools/list");

    const tools = result.result.tools.map((t: any) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.inputSchema || {
        type: "object",
        properties: {},
      },
      strict: true,
    }));

    res.json({ tools });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/tool/:name", async (req, res) => {
  try {
    console.log('calling tool - ', req.params)
    const result = await callMcp("tools/call", {
      name: req.params.name,
      arguments: req.body,
    });

    console.log('result: ', result.result.content)

    res.json(result.result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(
    `Adapter running on http://127.0.0.1:${PORT} or https://localhost:${PORT}`,
  );
});
