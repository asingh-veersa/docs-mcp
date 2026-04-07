import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import axios from "axios";

// ---- MCP CLIENT ----
const client = new Client({
  transport: {
    type: "http",
    url: "http://0.0.0.0:8000", // adjust if needed
  },
});

// ---- LLM (OLLAMA) ----
async function askLLM(prompt) {
  const res = await axios.post("http://localhost:11434/api/generate", {
    model: "qwen:7b",
    prompt,
    stream: false,
    options: { temperature: 0 },
  });

  return res.data.response;
}

// ---- MAIN LOOP ----
async function run(userInput) {
  // 1. Discover tools
  const tools = await client.listTools();

  // 2. Ask LLM what to do
  const prompt = `
You are an AI agent.

Available tools:
${tools.map((t) => `- ${t.name}`).join("\n")}

Respond ONLY in JSON:
{
  "tool": "tool_name",
  "arguments": {}
}

User: ${userInput}
`;

  const response = await askLLM(prompt);

  console.log("LLM:", response);

  let parsed;
  try {
    parsed = JSON.parse(response);
  } catch {
    console.log("Failed to parse JSON");
    return;
  }

  // 3. Call MCP tool
  const result = await client.callTool(parsed);

  console.log("TOOL RESULT:", result);

  // 4. Final answer
  const final = await askLLM(`
User asked: ${userInput}
Tool result: ${JSON.stringify(result)}

Give final answer.
`);

  console.log("FINAL:", final);
}

// ---- TEST ----
run("list files in workspace");
