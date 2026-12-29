// The MCP server. It talks over stdin and stdout, with no network port.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import app from "../package.json" with { type: "json" };
import { TOOLS, instructions, runTool } from "./agent/tools.ts";
import { schemaOf } from "./arguments.ts";
import { databasePath } from "./commands.ts";
import { Db } from "./db.ts";

const db = new Db(databasePath());
const server = new Server({ name: "cilantro", version: app.version }, { capabilities: { tools: {} }, instructions });

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: TOOLS.map((c) => ({
    name: c.name,
    description: c.description,
    inputSchema: schemaOf(c.args) as Tool["inputSchema"],
    annotations: { readOnlyHint: c.kind === "read", destructiveHint: c.kind === "remove", openWorldHint: !!c.online },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  // Failures go back as text so the agent can read them and correct itself.
  try {
    const answer = await runTool(db, server.getClientVersion()?.name ?? "agent", params.name, params.arguments);
    return { content: [{ type: "text", text: JSON.stringify(answer) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
  }
});

process.stdin.on("close", () => process.exit(0));
void server.connect(new StdioServerTransport());
