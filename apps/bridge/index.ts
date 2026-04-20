import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { Ollama, type Tool } from "ollama";
import * as readline from "readline";

function hasNonemptyCapability(
  caps: ReturnType<Client["getServerCapabilities"]>,
  key: "tools" | "resources" | "prompts",
): boolean {
  const v = caps?.[key];
  return typeof v === "object" && v !== null && Object.keys(v).length > 0;
}

async function listToolsIfSupported(client: Client) {
  if (!hasNonemptyCapability(client.getServerCapabilities(), "tools")) {
    return [];
  }
  try {
    return (await client.listTools()).tools;
  } catch (e) {
    if (e instanceof McpError && e.code === ErrorCode.MethodNotFound) {
      return [];
    }
    throw e;
  }
}

async function listResourcesIfSupported(client: Client) {
  if (!hasNonemptyCapability(client.getServerCapabilities(), "resources")) {
    return [];
  }
  try {
    return (await client.listResources()).resources;
  } catch (e) {
    if (e instanceof McpError && e.code === ErrorCode.MethodNotFound) {
      return [];
    }
    throw e;
  }
}

type ServerConnection = {
  client: Client;
  transport: StdioClientTransport;
};

const SYSTEM_PROMPT = `
You are an AI assistant with access to external tools through MCP.
Your goal is to answer accurately by using tools whenever they are needed.

Rules:
- If a question depends on tool-accessible data, use tools instead of guessing.
- Do not invent facts, paths, identifiers, or tool arguments.
- Follow each tool's name, description, and input schema exactly as provided.
- If the exact target is unknown, discover it first using the available tools.
- When multiple tool calls are needed, make them step by step and then give a clear final answer.
- If the tools do not provide enough information, say so plainly.

For retrieval tasks:
- Prefer discovery before direct access when the exact file, document, or resource is unknown.
- Use search or listing tools to find likely matches before reading a specific item.
- Do not assume absolute paths or folder structures unless a tool result shows them.
- Choose the most relevant result, read it, and summarize only what is supported by the retrieved content.

Response style:
- Be concise, accurate, and grounded in tool results.
- After using tools, synthesize the result for the user instead of dumping raw tool output unless the user asks for it.
`;

class MCPClient {
  private servers = new Map<string, ServerConnection>();
  private toolToServer = new Map<string, Client>();
  private ollama: Ollama;
  private tools: Tool[] = [];

  constructor() {
    this.ollama = new Ollama({ host: "http://localhost:11434" });
  }

  async addServer(name: string, config: StdioServerParameters) {
    const client = new Client({ name: `mcp-client-${name}`, version: "1.0.0" });
    const transport = new StdioClientTransport(config);
    await client.connect(transport);
    // Only call tools/list and resources/list when the server advertised a
    // non-empty capability object. A bare `{}` is truthy in JS but often means
    // "no handler registered", which yields -32601 Method not found.
    const tools = await listToolsIfSupported(client);
    const resources = await listResourcesIfSupported(client);
    const newTools = tools.map(
      (tool) =>
        ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description ?? "",
            parameters: {
              type: tool.inputSchema.type as string,
              required: tool.inputSchema.required as string[] | undefined,
              properties: tool.inputSchema.properties,
            },
          },
        }) as Tool,
    );

    const newResourcesTools = resources.map((resource) => ({
      type: "function",
      function: {
        name: `read_${resource.name}`,
        description: resource.description ?? `Read resource ${resource.name}`,
        parameters: {
          type: "object",
          properties: {
            uri: { type: "string" },
          },
          required: ["uri"],
        },
      },
    }));

    for (const tool of tools) {
      if (this.toolToServer.has(tool.name)) {
        throw new Error(`Duplicate tool name registered: ${tool.name}`);
      }
      this.toolToServer.set(tool.name, client);
    }

    for (const resource of resources) {
      const readName = `read_${resource.name}`;
      if (this.toolToServer.has(readName)) {
        throw new Error(`Duplicate tool name registered: ${readName}`);
      }
      this.toolToServer.set(readName, client);
    }

    this.servers.set(name, { client, transport });
    this.tools.push(...newTools);
    this.tools.push(...newResourcesTools);

    if (newTools?.length > 0)
      console.log(
        `Connected to '${name}' with tools:`,
        newTools.map((t) => t.function.name),
      );

    if (newResourcesTools?.length > 0)
      console.log(
        `Connected to '${name}' with resources:`,
        newResourcesTools.map((r) => r.function),
      );
  }

  async processQuery(query: string): Promise<string> {
    const messages: { role: string; content: string; tool_calls?: any[] }[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: query },
    ];

    // Agentic loop — keep going until the model stops issuing tool calls
    while (true) {
      const response = await this.ollama.chat({
        model: "qwen2.5:7b",
        messages,
        tools: this.tools,
      });

      const { message } = response;

      if (!message.tool_calls || message.tool_calls.length === 0) {
        return message.content;
      }

      // Append assistant message (with tool_calls) to history
      messages.push(message);

      for (const toolCall of message.tool_calls) {
        const toolName = toolCall.function.name;
        const toolArgs = toolCall.function.arguments;
        const serverClient = this.toolToServer.get(toolName);

        if (!serverClient) {
          throw new Error(`No server found for tool: ${toolName}`);
        }

        console.log(
          `  -> calling tool: ${toolName}(${JSON.stringify(toolArgs)})`,
        );

        const result = await serverClient.callTool({
          name: toolName,
          arguments: toolArgs,
        });

        const resultText = (result.content as { type: string; text: string }[])
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n");

        messages.push({ role: "tool", content: resultText });
      }
    }
  }

  async chatLoop() {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const ask = (prompt: string): Promise<string> =>
      new Promise((resolve) => rl.question(prompt, resolve));

    console.log("\nMCP Client Ready! Type your queries or 'quit' to exit.\n");

    while (true) {
      const input = await ask("You: ");
      if (input.trim().toLowerCase() === "quit") break;

      try {
        const answer = await this.processQuery(input);
        console.log(`\nAssistant: ${answer}\n`);
      } catch (error) {
        console.error("Error:", error);
      }
    }

    rl.close();
    await this.cleanup();
  }

  async cleanup() {
    for (const { transport } of this.servers.values()) {
      await transport.close();
    }
  }
}

async function main() {
  const bridge = new MCPClient();

  try {
    await bridge.addServer("weather", {
      command: process.execPath,
      args: ["../mcp-server/build/mcp/weather/index.js"],
    });
    await bridge.addServer("filesystem", {
      command: "npx",
      args: [
        "@modelcontextprotocol/server-filesystem",
        "../mcp-server/resources",
        "../mcp-server/resources/data",
        "../mcp-server/resources/docs",
        "../mcp-server/resources/notes",
      ],
    });
    await bridge.addServer("database", {
      command: process.execPath,
      args: ["../mcp-server/build/mcp/database/index.js"],
    });
    await bridge.addServer("api", {
      command: process.execPath,
      args: ["../mcp-server/build/mcp/api/index.js"],
    });
    await bridge.chatLoop();
  } catch (error) {
    console.error("Fatal error:", error);
    await bridge.cleanup();
    process.exit(1);
  }
}

main();
