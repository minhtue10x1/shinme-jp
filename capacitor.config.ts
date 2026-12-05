import type { CapacitorConfig } from "@capacitor/cli";

const appUrl = (
  process.env.CAPACITOR_SERVER_URL || "https://shinme-jp.vercel.app/portal"
).trim();

const config: CapacitorConfig = {
  appId: "vn.shinme.lms",
  appName: "Shinme LMS",
  webDir: "capacitor-web",
  server: {
    url: appUrl,
    cleartext: appUrl.startsWith("http://"),
    allowNavigation: [
      "shinme-jp.vercel.app",
      "*.shinme-jp.vercel.app",
      "*.firebaseapp.com",
      "*.googleapis.com",
      "accounts.google.com",
      "appleid.apple.com",
    ],
  },
  android: {
    backgroundColor: "#135E36",
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    backgroundColor: "#135E36",
    contentInset: "automatic",
    preferredContentMode: "mobile",
  },
  plugins: {
    StatusBar: {
      style: "LIGHT",
      backgroundColor: "#135E36",
      overlaysWebView: false,
    },
    SplashScreen: {
      launchShowDuration: 1200,
      launchAutoHide: true,
      backgroundColor: "#135E36",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      splashFullScreen: false,
      splashImmersive: false,
    },
  },
};

export default config;
