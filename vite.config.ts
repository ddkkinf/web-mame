import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { localMamePlugin } from "./server/local-mame-plugin";

export default defineConfig({
  base: "./",
  plugins: [
    preact(),
    localMamePlugin(),
    viteStaticCopy({
      targets: [
        {
          src: "static/*",
          dest: "static",
        },
      ],
    }),
  ],
  define: {
    APP_VERSION: JSON.stringify(process.env.npm_package_version),
  },
});
