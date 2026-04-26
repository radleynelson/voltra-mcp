# voltra-mcp

MCP server that wraps [`@voltras/node-sdk`](https://www.npmjs.com/package/@voltras/node-sdk) so an LLM can scan, connect to, and control Beyond Power Voltra units over BLE.

> **Status:** v0.1 — single-process Node MCP server, stdio transport. Requires Node 20+ and a Mac (or Pi) with Bluetooth, near the Voltra unit.

## Install

```bash
npm install
npm run build
```

First run on macOS will trigger a Bluetooth permission prompt for the terminal/Node binary — grant it.

## Run standalone (smoke test)

```bash
npm run dev
```

The server speaks MCP over stdio. To exercise it manually you'd normally use a client (Claude Desktop, the MCP inspector, or your own).

## Connect from Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "voltra": {
      "command": "node",
      "args": ["/Users/rad_nelson/Desktop/code/voltra_mcp/dist/index.js"]
    }
  }
}
```

Restart Claude Desktop. The Voltra tools will appear.

## Tools

All "set" tools accept `unit: "<deviceId>" | "all"` and fan out across connected units (twin mode).

| Tool | Purpose |
|---|---|
| `voltra_scan` | Discover nearby Voltras over BLE |
| `voltra_connect` | Connect by deviceId or name (e.g. `VTR-123456`) |
| `voltra_disconnect` | Disconnect a unit (or `all`) |
| `voltra_list_connected` | All currently connected units + state |
| `voltra_get_state` | Battery, weight, mode, recording state, latest frame |
| `voltra_set_weight` | Primary weight, 5–200 lb (delta-clamped, see safety) |
| `voltra_set_chains` | Reverse resistance (drops as you extend), 0–100 lb |
| `voltra_set_inverse_chains` | Progressive resistance, 0–100 lb |
| `voltra_set_eccentric` | Eccentric load adjustment, -195 to +195 % |
| `voltra_set_mode` | `weight` \| `band` \| `damper` \| `rowing` \| `isokinetic` \| `isometric` \| `custom` \| `idle` |
| `voltra_prepare` | Pre-engage motor for low-latency start |
| `voltra_start_set` | Engage motor and begin set |
| `voltra_end_set` | End set (stays in workout mode by default; `stopAll: true` exits) |
| `voltra_get_recent_events` | Poll buffered events (reps, sets, battery, settings, frames) |

## Safety

The Voltra is a motor-driven resistance device. The SDK and firmware enforce some bounds, but the MCP server adds:

- **Weight delta clamp.** `voltra_set_weight` refuses jumps larger than `VOLTRA_MAX_WEIGHT_DELTA` (default `25` lb). Pass `force: true` to override. The LLM should ramp large jumps in steps.
- **Optional prepare-before-start.** Set `VOLTRA_REQUIRE_PREPARE=1` to require `voltra_prepare` before `voltra_start_set`.
- **BLE drop = unload.** If the connection dies mid-set, the device disengages on its own.

Things this MCP does **not** do (yet):
- Dead-man / heartbeat timer (auto-unload if LLM goes silent).
- Authorization prompts before motor engagement.
- Per-set time limits.

If you let an LLM autonomously drive this during a workout, keep the `force` override off and use a conservative `VOLTRA_MAX_WEIGHT_DELTA`.

## Twin mode

Pair both units once via the official Beyond+ app. Once paired, you can:
- Connect to both from this MCP (`voltra_scan` then two `voltra_connect` calls), and pass `unit: "all"` to fan out.
- Or rely on on-device sync and only connect to one.

How twin mode actually synchronizes setpoints between units at the BLE layer is not yet documented in any reverse-engineered prior art. If you find that fan-out from this MCP causes desync, file an issue with capture logs.

## Telemetry

`voltra_get_recent_events` returns a buffered list of events:

- `frame` — telemetry frame (position, velocity, force, phase). ~11 Hz during recording. Excluded by default; pass `includeFrames: true` to include the most recent ~60.
- `repBoundary`, `setBoundary` — device-detected rep/set completion.
- `modeConfirmed`, `settingsUpdate`, `batteryUpdate` — device → app state sync.
- `connectionStateChanged`, `recordingStateChanged`, `error` — lifecycle.

Use `sinceId` for incremental polling — pass back the `lastId` from the previous response.

## Env vars

| Var | Default | Notes |
|---|---|---|
| `VOLTRA_MAX_WEIGHT_DELTA` | `25` | Lbs of allowed change per `set_weight` call before `force: true` is required |
| `VOLTRA_REQUIRE_PREPARE` | `0` | Set to `1` to require `voltra_prepare` before `voltra_start_set` |

## Acknowledgements

- [`@voltras/node-sdk`](https://github.com/HJewkes/voltra-node-sdk) by Henry Jewkes — the protocol implementation this server wraps.
- [Beyond-Power-Voltra-Android](https://github.com/dylanmaniatakes/Beyond-Power-Voltra-Android) by dylanmaniatakes — protocol notes and parameter map.
