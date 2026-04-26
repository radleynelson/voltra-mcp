// Stub for react-native-ble-plx — voltra-mcp never instantiates NativeBLEAdapter on Node,
// but @voltras/node-sdk's CJS index eagerly require()s the native module at top-level.
// This stub exists only to satisfy that resolution. Calling anything throws.
"use strict";

function notImplemented() {
  throw new Error(
    "react-native-ble-plx is stubbed in voltra-mcp — do not use NativeBLEAdapter from Node."
  );
}

class BleManager {
  constructor() { notImplemented(); }
}

module.exports = {
  BleManager,
  Device: class {},
  Characteristic: class {},
  Service: class {},
  State: { Unknown: "Unknown", PoweredOn: "PoweredOn", PoweredOff: "PoweredOff" },
  ScanMode: {},
  ConnectionPriority: {},
};
