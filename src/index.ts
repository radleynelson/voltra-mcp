#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { VoltraClient } from "@voltras/node-sdk";
import { VoltraState, parseTrainingMode, modeName } from "./state";

const state = new VoltraState();

const server = new McpServer({
  name: "voltra-mcp",
  version: "0.1.0",
});

const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const fail = (err: unknown) => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text: err instanceof Error ? err.message : String(err),
    },
  ],
});

const unitParam = z
  .string()
  .describe('Device id of a connected Voltra, or "all" / "both" to fan out to every connected unit.');

async function fanOut<T>(
  unit: string,
  fn: (client: VoltraClient) => Promise<T>,
): Promise<Array<{ deviceId: string | null; deviceName: string | null; result: T | { error: string } }>> {
  const clients = state.resolveUnits(unit);
  return Promise.all(
    clients.map(async (client) => {
      try {
        return {
          deviceId: client.connectedDeviceId,
          deviceName: client.connectedDeviceName,
          result: await fn(client),
        };
      } catch (e) {
        return {
          deviceId: client.connectedDeviceId,
          deviceName: client.connectedDeviceName,
          result: { error: e instanceof Error ? e.message : String(e) },
        };
      }
    }),
  );
}

server.tool(
  "voltra_scan",
  "Scan for nearby Voltra devices over BLE. Returns discovered devices that you can pass to voltra_connect.",
  {
    timeoutMs: z
      .number()
      .int()
      .min(1000)
      .max(60000)
      .default(10000)
      .describe("Scan duration in milliseconds (1000–60000)."),
  },
  async ({ timeoutMs }) => {
    try {
      const devices = await state.manager.scan({ timeout: timeoutMs });
      return ok({ devices: devices.map((d) => state.describeDiscovered(d)) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_connect",
  "Connect to a Voltra device by id (from voltra_scan) or by name (e.g. 'VTR-123456'). Performs the BLE handshake and authenticates. Call once per unit you want to control.",
  {
    deviceId: z.string().optional().describe("Exact device id from voltra_scan."),
    name: z.string().optional().describe("Device name. Matched as 'contains' by default."),
    matchMode: z.enum(["exact", "contains", "startsWith"]).optional(),
    timeoutMs: z.number().int().min(1000).max(60000).default(10000),
  },
  async ({ deviceId, name, matchMode, timeoutMs }) => {
    try {
      if (!deviceId && !name) {
        throw new Error("Provide deviceId or name.");
      }
      let client: VoltraClient;
      if (deviceId) {
        const devices = await state.manager.scan({ timeout: timeoutMs });
        const target = devices.find((d) => d.id === deviceId);
        if (!target) throw new Error(`Device ${deviceId} not found in scan results.`);
        client = await state.manager.connect(target);
      } else {
        client = await state.manager.connectByName(name!, {
          timeout: timeoutMs,
          matchMode: matchMode ?? "contains",
        });
      }
      return ok({ connected: state.describeClient(client) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_disconnect",
  "Disconnect from a connected Voltra. Pass 'all' to disconnect every unit.",
  { unit: unitParam },
  async ({ unit }) => {
    try {
      if (unit === "all" || unit === "both") {
        await state.manager.disconnectAll();
        return ok({ disconnected: "all" });
      }
      const client = state.manager.getClient(unit);
      if (!client) throw new Error(`No connected device with id "${unit}".`);
      await client.disconnect();
      return ok({ disconnected: unit });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_list_connected",
  "List all currently connected Voltra units with their state (battery, settings, recording state, latest telemetry frame).",
  {},
  async () => {
    try {
      const clients = state.manager.getAllClients();
      return ok({
        count: clients.length,
        devices: clients.map((c) => state.describeClient(c)),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_get_state",
  "Get the current state of one connected unit (or all): battery, weight, mode, recording state, latest telemetry frame.",
  { unit: unitParam },
  async ({ unit }) => {
    try {
      const clients = state.resolveUnits(unit);
      return ok({ devices: clients.map((c) => state.describeClient(c)) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_set_weight",
  "Set primary weight in pounds (5–200, integer). By default refuses jumps larger than the configured delta — pass force: true to override.",
  {
    unit: unitParam,
    lbs: z.number().int().min(5).max(200),
    force: z.boolean().default(false).describe("Skip the safety delta clamp."),
  },
  async ({ unit, lbs, force }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        state.checkWeightDelta(client, lbs, force);
        await client.setWeight(lbs);
        state.recordWeight(client, lbs);
        return { weight: lbs };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_set_chains",
  "Set chains (reverse resistance — drops as you extend) in pounds (0–100).",
  {
    unit: unitParam,
    lbs: z.number().int().min(0).max(100),
  },
  async ({ unit, lbs }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        await client.setChains(lbs);
        return { chains: lbs };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_set_inverse_chains",
  "Set inverse chains (progressive resistance — grows as you extend) in pounds (0–100).",
  {
    unit: unitParam,
    lbs: z.number().int().min(0).max(100),
  },
  async ({ unit, lbs }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        await client.setInverseChains(lbs);
        return { inverseChains: lbs };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_set_eccentric",
  "Set eccentric (lowering-phase) load adjustment as a percent (-195 to +195). Negative = lighter eccentric, positive = heavier eccentric.",
  {
    unit: unitParam,
    percent: z.number().int().min(-195).max(195),
  },
  async ({ unit, percent }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        await client.setEccentric(percent);
        return { eccentric: percent };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_set_mode",
  "Set training mode. Accepts: weight, band, rowing, damper, custom, isokinetic, isometric, idle.",
  {
    unit: unitParam,
    mode: z.string().describe("Training mode name (e.g. 'weight', 'band', 'isometric')."),
  },
  async ({ unit, mode }) => {
    try {
      const parsed = parseTrainingMode(mode);
      const results = await fanOut(unit, async (client) => {
        await client.setMode(parsed);
        return { mode: parsed, name: modeName(parsed) };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_prepare",
  "Pre-engage the motor (PREPARE + SETUP). Call this between sets for low-latency start_set. Does not engage resistance until start_set.",
  { unit: unitParam },
  async ({ unit }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        await client.prepareRecording();
        state.markPrepared(client);
        return { recordingState: client.recordingState };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_start_set",
  "Engage the motor and start a set. The unit will apply the configured weight/chains/eccentric. Telemetry frames begin streaming (~11 Hz) — read with voltra_get_recent_events.",
  { unit: unitParam },
  async ({ unit }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        state.ensureCanStart(client);
        await client.startRecording();
        return { recordingState: client.recordingState };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_end_set",
  "End the current set. By default uses endSet (stays in workout mode, fast restart). Pass stopAll: true to fully disengage and exit workout mode.",
  {
    unit: unitParam,
    stopAll: z
      .boolean()
      .default(false)
      .describe("If true, fully stop recording and exit workout mode (slower to restart)."),
  },
  async ({ unit, stopAll }) => {
    try {
      const results = await fanOut(unit, async (client) => {
        if (stopAll) {
          await client.stopRecording();
        } else {
          await client.endSet();
        }
        return { recordingState: client.recordingState };
      });
      return ok({ results });
    } catch (e) {
      return fail(e);
    }
  },
);

server.tool(
  "voltra_get_recent_events",
  "Read buffered events for a device (rep boundaries, set boundaries, settings updates, battery, mode confirmations, errors). Use sinceId for incremental polling. Telemetry frames excluded by default — pass includeFrames: true to include them (~11 Hz, capped at 60 most recent).",
  {
    unit: z.string().describe("A specific connected device id (not 'all')."),
    sinceId: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Return only events with id greater than this. Use the highest id from a previous call."),
    includeFrames: z.boolean().default(false),
    limit: z.number().int().min(1).max(500).default(100),
  },
  async ({ unit, sinceId, includeFrames, limit }) => {
    try {
      if (unit === "all" || unit === "both") {
        throw new Error("voltra_get_recent_events takes a single deviceId, not 'all'.");
      }
      if (!state.manager.isConnected(unit)) {
        throw new Error(`Device ${unit} is not connected.`);
      }
      const events = state.readEvents(unit, { sinceId, includeFrames, limit });
      const lastId = events.length ? events[events.length - 1].id : (sinceId ?? 0);
      return ok({ count: events.length, lastId, events });
    } catch (e) {
      return fail(e);
    }
  },
);

async function main(): Promise<void> {
  const shutdown = async (signal: string) => {
    process.stderr.write(`\n[voltra-mcp] received ${signal}, disconnecting...\n`);
    try {
      await state.dispose();
    } catch (e) {
      process.stderr.write(`[voltra-mcp] dispose error: ${String(e)}\n`);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("[voltra-mcp] ready (stdio)\n");
}

main().catch((err) => {
  process.stderr.write(`[voltra-mcp] fatal: ${String(err)}\n`);
  process.exit(1);
});
