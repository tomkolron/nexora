import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.nexora.app',
  appName: 'Nexora',
  webDir: 'out',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    NexoraLan: {
      enabled: true,
    },
  },
};

export default config;
