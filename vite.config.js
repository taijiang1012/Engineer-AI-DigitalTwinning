import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { localApi } from "./scripts/local-api.mjs";
export default defineConfig({
  plugins: [tailwindcss(), localApi],
  build: {
    chunkSizeWarningLimit: 950,
    rollupOptions: {
      output: {
        manualChunks: {
          three: [
            "three",
            "three/addons/controls/OrbitControls.js",
            "three/addons/loaders/GLTFLoader.js",
          ],
          map: ["maplibre-gl"],
        },
      },
    },
  },
  server: { port: 4174 },
});
