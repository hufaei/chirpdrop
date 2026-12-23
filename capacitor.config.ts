import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.chirpdrop.mobile',
  appName: 'ChirpDrop',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
