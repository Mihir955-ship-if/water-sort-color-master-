interface WaterSortCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  server: {
    androidScheme: string;
  };
  plugins: Record<string, Record<string, unknown>>;
}

const config: WaterSortCapacitorConfig = {
  appId: 'com.water.sort.colormaster',
  appName: 'Water Sort – Color Master',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1800,
      launchAutoHide: true,
      backgroundColor: '#060d1f',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#060d1f',
    },
    AdMob: {
      // Development App ID mirrors AndroidManifest.xml com.google.android.gms.ads.APPLICATION_ID
      appId: 'ca-app-pub-7103808736101367~3796027621',
      initializeForTesting: true,
    },
  },
};

export default config;
