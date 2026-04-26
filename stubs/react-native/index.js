// Stub for react-native — same rationale as the react-native-ble-plx stub.
"use strict";

module.exports = {
  Platform: { OS: "node", select: (obj) => obj.default ?? obj.ios ?? obj.android },
  PermissionsAndroid: {
    PERMISSIONS: {},
    RESULTS: { GRANTED: "granted", DENIED: "denied", NEVER_ASK_AGAIN: "never_ask_again" },
    request: async () => "granted",
    requestMultiple: async () => ({}),
    check: async () => true,
  },
  NativeModules: {},
  NativeEventEmitter: class { addListener() { return { remove() {} }; } removeAllListeners() {} },
};
