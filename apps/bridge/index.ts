import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { Ollama, type Tool } from "ollama";
import * as readline from "readline";

class MCPClient {
  private servers: 
  private mcp: Client;
  private ollama: Ollama;
  private transport: StdioClientTransport | null = null;
  private tools: Tool[] = [];

  constructor() {
    this.ollama = new Ollama({ host: "http://localhost:11434" });
    this.mcp = new Client({ name: "mcp-client-cli", version: "1.0.0" });
  }

  async connectToServer(
    serverScriptPath: string,
    config?: StdioServerParameters,
  ) {
    const isJs = serverScriptPath.endsWith(".js");
    const isPy = serverScriptPath.endsWith(".py");
    // if (!isJs && !isPy) {
    //   throw new Error("Server script must be a .js or .py file");
    // }

    this.transport = new StdioClientTransport({
      ...config,
      command: config?.command
        ? config.command
        : isPy
          ? "python3"
          : process.execPath,
      args: config?.args ?? [serverScriptPath],
    });
    await this.mcp.connect(this.transport);

    const { tools } = await this.mcp.listTools();
    this.tools = tools.map(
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

    console.log(
      "Connected to server with tools:",
      this.tools.map((t) => t.function.name),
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

        console.log(
          `  -> calling tool: ${toolName}(${JSON.stringify(toolArgs)})`,
        );

        const result = await this.mcp.callTool({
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
    if (this.transport) {
      await this.transport.close();
    }
  }
}

async function main() {
  const serverPath = "../mcp-server/build/index.js";
  const weatherClient = new MCPClient();
  const fsClient = new MCPClient();

  try {
    await weatherClient.connectToServer(serverPath);
    await fsClient.connectToServer("", {
      command: "npx",
      args: [
        "@modelcontextprotocol/server-filesystem",
        "../mcp-server/resources",
      ],
    });
    await weatherClient.chatLoop();
    await fsClient.chatLoop();
  } catch (error) {
    console.error("Fatal error:", error);
    await weatherClient.cleanup();
    await fsClient.cleanup();
    process.exit(1);
  }
}

main();
