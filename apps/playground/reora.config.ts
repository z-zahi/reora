import { defineConfig } from "reora";

export default defineConfig({
  appDir: "src/app",
  srcDir: "src",
  styles: ["styles/globals.css"],
  server: {
    port: 3000,
    trustProxyHeaders: false,
  },
  reactCompiler: {
    enabled: true,
  },
  experimental: {
    protocolVersion: 1,
  },
});
