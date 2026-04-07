import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { Ollama, type Tool } from "ollama";
import * as readline from "readline";

type ServerConnection = {
  client: Client;
  transport: StdioClientTransport;
};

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
    const { tools } = await client.listTools();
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

    for (const tool of tools) {
      if (this.toolToServer.has(tool.name)) {
        throw new Error(`Duplicate tool name registered: ${tool.name}`);
      }
      this.toolToServer.set(tool.name, client);
    }

    this.servers.set(name, { client, transport });
    this.tools.push(...newTools);

    console.log(
      `Connected to '${name}' with tools:`,
      newTools.map((t) => t.function.name),
    );
  }

  async processQuery(query: string): Promise<string> {
    const messages: { role: string; content: string; tool_calls?: any[] }[] = [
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
      args: ["../mcp-server/build/index.js"],
    });
    await bridge.addServer("filesystem", {
      command: "npx",
      args: ["@modelcontextprotocol/server-filesystem", "../mcp-server/resources"],
    });
    await bridge.chatLoop();
  } catch (error) {
    console.error("Fatal error:", error);
    await bridge.cleanup();
    process.exit(1);
  }
}

main();
