import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Pool } from "pg";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const pool = new Pool({
  host: "localhost",
  user: "admin",
  database: "IT",
  password: "admin",
});

export function registerDatabaseTools(server: McpServer) {
  server.registerTool(
    "query_db",
    {
      description: "Run a SQL query on the database",
      inputSchema: {
        query: z.string().describe("The SQL query to run"),
      },
    },
    async ({ query }) => {
      try {
        const res = await pool.query(query);

        return {
          content: [
            {
              type: "text",
              text: `Query result: ${JSON.stringify(res.rows, null, 2)}`,
            },
          ],
        };
      } catch (error: any) {
        return {
          content: [
            {
              type: "text",
              text: `Query failed: ${error.message}`,
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    "list_tables",
    {
      description: "List all tables in the database",
      inputSchema: {},
    },
    async () => {
      const res = await pool.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
        ORDER BY table_name;
      `);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(res.rows, null, 2),
          },
        ],
      };
    },
  );
}

export function createDatabaseServer() {
  const server = new McpServer({
    name: "database-mcp",
    version: "1.0.0",
  });

  registerDatabaseTools(server);
  return server;
}

const server = createDatabaseServer();

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Database MCP Server running on stdio");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("Fatal error in database MCP server main():", error);
    process.exit(1);
  });
}

export { server as DatabaseMCPServer };