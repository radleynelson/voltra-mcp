import {
  VoltraManager,
  type VoltraClient,
  type DiscoveredDevice,
  TrainingMode,
  TrainingModeNames,
} from "@voltras/node-sdk";

export type StoredEventKind =
  | "frame"
  | "repBoundary"
  | "setBoundary"
  | "modeConfirmed"
  | "settingsUpdate"
  | "batteryUpdate"
  | "connectionStateChanged"
  | "recordingStateChanged"
  | "error";

export interface StoredEvent {
  id: number;
  ts: number;
  deviceId: string;
  kind: StoredEventKind;
  data: unknown;
}

const MAX_EVENTS_PER_DEVICE = 500;
const MAX_FRAMES_PER_DEVICE = 60;

class DeviceBuffer {
  private events: StoredEvent[] = [];
  private frames: StoredEvent[] = [];
  private nextId = 1;

  push(deviceId: string, kind: StoredEventKind, data: unknown): void {
    const event: StoredEvent = {
      id: this.nextId++,
      ts: Date.now(),
      deviceId,
      kind,
      data,
    };
    if (kind === "frame") {
      this.frames.push(event);
      if (this.frames.length > MAX_FRAMES_PER_DEVICE) {
        this.frames.shift();
      }
    } else {
      this.events.push(event);
      if (this.events.length > MAX_EVENTS_PER_DEVICE) {
        this.events.shift();
      }
    }
  }

  read(opts: { sinceId?: number; includeFrames?: boolean; limit?: number }): StoredEvent[] {
    const sinceId = opts.sinceId ?? 0;
    const pool: StoredEvent[] = [...this.events];
    if (opts.includeFrames) pool.push(...this.frames);
    pool.sort((a, b) => a.id - b.id);
    const filtered = pool.filter((e) => e.id > sinceId);
    if (opts.limit && filtered.length > opts.limit) {
      return filtered.slice(filtered.length - opts.limit);
    }
    return filtered;
  }

  latestFrame(): StoredEvent | undefined {
    return this.frames[this.frames.length - 1];
  }
}

const MODE_ALIASES: Record<string, TrainingMode> = {
  idle: TrainingMode.Idle,
  weight: TrainingMode.WeightTraining,
  weighttraining: TrainingMode.WeightTraining,
  "weight-training": TrainingMode.WeightTraining,
  band: TrainingMode.ResistanceBand,
  resistanceband: TrainingMode.ResistanceBand,
  "resistance-band": TrainingMode.ResistanceBand,
  rowing: TrainingMode.Rowing,
  damper: TrainingMode.Damper,
  custom: TrainingMode.CustomCurves,
  customcurves: TrainingMode.CustomCurves,
  isokinetic: TrainingMode.Isokinetic,
  isometric: TrainingMode.Isometric,
};

export function parseTrainingMode(input: string): TrainingMode {
  const key = input.toLowerCase().replace(/\s+/g, "");
  const mode = MODE_ALIASES[key];
  if (mode === undefined) {
    const valid = Object.keys(MODE_ALIASES).filter((k) => !k.includes("-")).join(", ");
    throw new Error(`Unknown training mode "${input}". Valid: ${valid}`);
  }
  return mode;
}

export function modeName(mode: TrainingMode): string {
  return TrainingModeNames[mode] ?? `mode_${mode}`;
}

export interface SafetyConfig {
  /** Max absolute weight delta (lbs) allowed in one set_weight call. */
  maxWeightDelta: number;
  /** Refuse start_set unless the LLM has called prepare or set_weight first in this session. */
  requirePrepareBeforeStart: boolean;
}

export const DEFAULT_SAFETY: SafetyConfig = {
  maxWeightDelta: parseInt(process.env.VOLTRA_MAX_WEIGHT_DELTA ?? "25", 10),
  requirePrepareBeforeStart: process.env.VOLTRA_REQUIRE_PREPARE === "1",
};

export class VoltraState {
  readonly manager: VoltraManager;
  private buffers = new Map<string, DeviceBuffer>();
  private lastWeights = new Map<string, number>();
  private prepared = new Set<string>();
  readonly safety: SafetyConfig;

  constructor(safety: SafetyConfig = DEFAULT_SAFETY) {
    this.safety = safety;
    this.manager = VoltraManager.forNode();

    this.manager.subscribe((event) => {
      if (event.type === "deviceConnected") {
        this.attachClient(event.client, event.deviceId);
      }
      if (event.type === "deviceDisconnected") {
        this.prepared.delete(event.deviceId);
      }
    });
  }

  private buffer(deviceId: string): DeviceBuffer {
    let b = this.buffers.get(deviceId);
    if (!b) {
      b = new DeviceBuffer();
      this.buffers.set(deviceId, b);
    }
    return b;
  }

  private attachClient(client: VoltraClient, deviceId: string): void {
    const buf = this.buffer(deviceId);
    client.subscribe((event) => {
      switch (event.type) {
        case "frame":
          buf.push(deviceId, "frame", event.frame);
          break;
        case "repBoundary":
          buf.push(deviceId, "repBoundary", {});
          break;
        case "setBoundary":
          buf.push(deviceId, "setBoundary", {});
          break;
        case "modeConfirmed":
          buf.push(deviceId, "modeConfirmed", { mode: event.mode, name: modeName(event.mode) });
          break;
        case "settingsUpdate":
          buf.push(deviceId, "settingsUpdate", event.settings);
          break;
        case "batteryUpdate":
          buf.push(deviceId, "batteryUpdate", { battery: event.battery });
          break;
        case "connectionStateChanged":
          buf.push(deviceId, "connectionStateChanged", { state: event.state });
          break;
        case "recordingStateChanged":
          buf.push(deviceId, "recordingStateChanged", { state: event.state });
          break;
        case "error":
          buf.push(deviceId, "error", { message: event.error.message });
          break;
      }
    });
  }

  resolveUnits(unit: string): VoltraClient[] {
    if (unit === "all" || unit === "both") {
      const clients = this.manager.getAllClients();
      if (clients.length === 0) throw new Error("No connected Voltra devices.");
      return clients;
    }
    const client = this.manager.getClient(unit);
    if (!client) {
      const ids = this.manager.connectedDeviceIds.join(", ") || "(none)";
      throw new Error(`No connected device with id "${unit}". Connected: ${ids}`);
    }
    return [client];
  }

  checkWeightDelta(client: VoltraClient, target: number, force: boolean): void {
    if (force) return;
    const id = client.connectedDeviceId;
    if (!id) return;
    const last = this.lastWeights.get(id) ?? client.settings.weight ?? null;
    if (last == null) return;
    const delta = Math.abs(target - last);
    if (delta > this.safety.maxWeightDelta) {
      throw new Error(
        `Refusing to jump from ${last} lb to ${target} lb (delta ${delta} > limit ${this.safety.maxWeightDelta} lb). ` +
          `Ramp in smaller steps, or pass force: true to override.`,
      );
    }
  }

  recordWeight(client: VoltraClient, lbs: number): void {
    const id = client.connectedDeviceId;
    if (id) this.lastWeights.set(id, lbs);
  }

  markPrepared(client: VoltraClient): void {
    const id = client.connectedDeviceId;
    if (id) this.prepared.add(id);
  }

  ensureCanStart(client: VoltraClient): void {
    if (!this.safety.requirePrepareBeforeStart) return;
    const id = client.connectedDeviceId;
    if (!id) return;
    if (!this.prepared.has(id)) {
      throw new Error(
        `Refusing to start_set: device ${id} has not been prepared. Call voltra_prepare first, ` +
          `or set VOLTRA_REQUIRE_PREPARE=0 to disable this check.`,
      );
    }
  }

  describeClient(client: VoltraClient) {
    return {
      deviceId: client.connectedDeviceId,
      deviceName: client.connectedDeviceName,
      connectionState: client.connectionState,
      isConnected: client.isConnected,
      isReconnecting: client.isReconnecting,
      recordingState: client.recordingState,
      isRecording: client.isRecording,
      settings: {
        ...client.settings,
        modeName: client.settings.mode != null ? modeName(client.settings.mode as TrainingMode) : null,
      },
      latestFrame: client.connectedDeviceId
        ? this.buffer(client.connectedDeviceId).latestFrame()?.data ?? null
        : null,
    };
  }

  describeDiscovered(d: DiscoveredDevice) {
    return { id: d.id, name: d.name, rssi: (d as { rssi?: number }).rssi ?? null };
  }

  readEvents(deviceId: string, opts: { sinceId?: number; includeFrames?: boolean; limit?: number }) {
    return this.buffer(deviceId).read(opts);
  }

  async dispose(): Promise<void> {
    try {
      await this.manager.disconnectAll();
    } finally {
      this.manager.dispose();
    }
  }
}
