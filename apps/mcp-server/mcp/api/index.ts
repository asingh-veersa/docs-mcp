import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";
import z from "zod";

export function registerApiTools(server: McpServer) {
  //   server.registerResource(
  //     "api-specs",
  //     "company://api-specs",
  //     {
  //       title: "Internal API Specifications",
  //       description: "Swagger API definitions for internal services",
  //       mimeType: "application/json",
  //     },
  //     async () => {
  //       const file = fs.readFileSync(
  //         path.join(process.cwd(), "api_specs.json"),
  //         "utf-8",
  //       );

  //       return {
  //         contents: [
  //           {
  //             uri: "company://api-specs",
  //             mimeType: "application/json",
  //             text: file,
  //           },
  //         ],
  //       };
  //     },
  //   );

  server.registerTool(
    "find_api",
    {
      description: "Find relevant API endpoints from internal API specs",
      inputSchema: {
        query: z.string().describe("The query to find relevant API endpoints"),
      },
    },
    async ({ query }) => {
      const __filename = fileURLToPath(import.meta.url);
      const __dirname = path.dirname(__filename);

      const specs = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, "../../resources/data/api_specs.json"),
          "utf-8",
        ),
      );

      console.log('spec ', specs)

      // Split the query into individual words so that partial matches work.
      // A result is included when every word appears somewhere in its haystack.
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);

      const results: { path: string; method: string; summary: string }[] = [];

      for (const group of specs) {
        for (const api of group.apis ?? []) {
          for (const op of api.operations ?? []) {
            const haystack = [api.path, op.summary, op.notes, op.nickname]
              .join(" ")
              .toLowerCase();

            if (words.every((w) => haystack.includes(w))) {
              results.push({
                path: api.path,
                method: op.httpMethod,
                summary: op.summary,
              });
            }
          }
        }
      }

      console.log("results here - ", results);

      const text =
        results.length > 0
          ? JSON.stringify(results.slice(0, 10), null, 2)
          : `No API endpoints found matching "${query}". Try searching with fewer or different keywords (e.g. "objective template" or just "template").`;

      return {
        content: [{ type: "text", text }],
      };
    },
  );
}

export function createApiServer() {
  const server = new McpServer({
    name: "api",
    version: "1.0.0",
  });

  registerApiTools(server);
  return server;
}

const server = createApiServer();

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("API MCP Server running on stdio");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("Fatal error in main():", error);
    process.exit(1);
  });
}

export { server as ApiMCPServer };
