import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.unbound.story',
  appName: '未完',
  webDir: 'dist',
  ios: {
    contentInset: 'automatic',
    scheme: 'Unbound',
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#141311',
  },
  plugins: {
    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosIsEncryption: false,
      androidIsEncryption: false,
    },
  },
};

export default config;
