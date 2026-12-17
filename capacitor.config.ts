import type { CapacitorConfig } from '@capacitor/cli'

// The phone app wraps the web app (app.html built as dist-app/index.html).
// Bluetooth goes through @capacitor-community/bluetooth-le (src/app/ble-native.ts).
const config: CapacitorConfig = {
  appId: 'com.batlabs.solesense',
  appName: 'SoleSense',
  webDir: 'dist-app',
  backgroundColor: '#040807',
  android: { allowMixedContent: false },
}
export default config
