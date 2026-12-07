import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// React 和图标与主应用共享，工具包不会携带第二份 React。
const shared = ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react"];

export default defineConfig({
  plugins: [react()],
  build: {
    lib: {
      entry: "src/panel.tsx",
      formats: ["es"],
      fileName: () => "panel.js",
      cssFileName: "panel",
    },
    rollupOptions: {
      external: shared,
      output: {
        paths: (id) => id === "react" || id === "react-dom" || id.startsWith("react/jsx-") || id === "lucide-react"
          ? "/panel-tools/runtime.js" : id,
      },
    },
  },
});
