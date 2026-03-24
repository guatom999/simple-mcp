import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import pg from "pg";

const { Pool } = pg;

const DATABASE_URL =
  process.env.DATABASE_URL ||
  "localhost:5432/simple_mcp?user=postgres&password=postgres";

const PORT = Number(process.env.PORT ?? 3000);
const MCP_PATH = "/mcp";

// PostgreSQL pool
const pool = new Pool({
  connectionString: DATABASE_URL,
});

// สร้าง MCP server instance ใหม่ต่อ request
function createProductsServer() {
  const server = new McpServer({
    name: "simple-postgres-mcp",
    version: "1.0.0",
  });

  // 1) ดึงสินค้าทั้งหมด
  server.registerTool(
    "get_all_products",
    {
      title: "Get all products",
      description: "ดึงรายการสินค้าทั้งหมดจากตาราง products",
      inputSchema: {},
    },
    async () => {
      try {
        const result = await pool.query(
          "SELECT id, name, price FROM products ORDER BY id",
        );

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result.rows, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    },
  );

  // 2) ดึงสินค้าที่ราคาเกิน minPrice
  server.registerTool(
    "expensive_products",
    {
      title: "Get expensive products",
      description: "ดึงสินค้าที่มีราคามากกว่าค่าที่กำหนด",
      inputSchema: {
        minPrice: z.number().describe("ราคาขั้นต่ำ"),
      },
    },
    async ({ minPrice }) => {
      try {
        const result = await pool.query(
          "SELECT id, name, price FROM products WHERE price > $1 ORDER BY price DESC",
          [minPrice],
        );

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result.rows, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    },
  );

  // 3) ราคาเฉลี่ยของสินค้าทั้งหมด
  server.registerTool(
    "average_price",
    {
      title: "Get average price",
      description: "หาราคาเฉลี่ยของสินค้าทั้งหมด",
      inputSchema: {},
    },
    async () => {
      try {
        const result = await pool.query(
          "SELECT AVG(price)::numeric(10,2) AS average_price FROM products",
        );

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result.rows[0], null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    },
  );

  return server;
}

// helper สำหรับ CORS
function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, mcp-session-id");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

const httpServer = createServer(async (req, res) => {
  try {
    if (!req.url) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Missing URL");
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);

    // health check
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("Products MCP server is running");
      return;
    }

    // CORS preflight
    if (req.method === "OPTIONS" && url.pathname === MCP_PATH) {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // MCP endpoint
    const allowedMethods = new Set(["GET", "POST", "DELETE"]);
    if (
      url.pathname === MCP_PATH &&
      req.method &&
      allowedMethods.has(req.method)
    ) {
      setCorsHeaders(res);

      const server = createProductsServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless mode แบบง่าย
      });

      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res);
      } catch (error) {
        console.error("Error handling MCP request:", error);

        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("Internal server error");
        }
      }

      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not Found");
  } catch (error) {
    console.error("Fatal request error:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("Internal server error");
    }
  }
});

httpServer.listen(PORT, () => {
  console.log(`MCP server listening on http://localhost:${PORT}${MCP_PATH}`);
});

process.on("SIGINT", async () => {
  console.log("\nShutting down...");
  await pool.end().catch(() => {});
  httpServer.close(() => process.exit(0));
});

process.on("SIGTERM", async () => {
  console.log("\nShutting down...");
  await pool.end().catch(() => {});
  httpServer.close(() => process.exit(0));
});
