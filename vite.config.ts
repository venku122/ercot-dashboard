import { defineConfig, loadEnv } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

import { chartDefinitions } from "./frontend/src/dashboard/chart-config";
import { headroomChart, seriesGapSeconds } from "./frontend/src/dashboard/homepage-model";
import {
  dashboardViewDefinitions,
  dashboardViewForGroup,
} from "./frontend/src/dashboard/information-architecture";

function socialCatalog() {
  const supply = chartDefinitions.find((chart) => chart.id === "supply-demand")!;
  const prc = chartDefinitions
    .find((chart) => chart.id === "capacity-headroom")!
    .series.find((series) => series.id === "prc")!;
  const overview = {
    ...headroomChart,
    series: [
      {
        ...headroomChart.series[0]!,
        derive: { operation: "subtract" as const, from: ["available-capacity", "demand"] },
      },
      { ...prc, ...headroomChart.series[1]! },
      ...supply.series
        .filter((s) => ["available-capacity", "demand"].includes(s.id))
        .map((s) => ({ ...s, inputOnly: true })),
    ],
  };
  return JSON.stringify({
    views: Object.fromEntries(dashboardViewDefinitions.map((view) => [view.id, view])),
    charts: Object.fromEntries(
      [...chartDefinitions, overview].map((chart) => [
        chart.id,
        {
          title: chart.title,
          unit: chart.unit,
          description: chart.description,
          view: chart === overview ? "overview" : dashboardViewForGroup(chart.group),
          series: chart.series.map((series) => ({
            ...series,
            gap: seriesGapSeconds(chart.id, series),
          })),
        },
      ]),
    ),
  });
}

export default defineConfig(({ mode }) => ({
  root: "frontend",
  publicDir: "public",
  plugins: [
    tailwindcss(),
    react(),
    {
      name: "compressed-chunks",
      // Separate immutable URLs from older uncompressed edge entries.
      augmentChunkHash: () => "gzip-v1",
      generateBundle: {
        order: "post",
        async handler(_, bundle) {
          for (const file of Object.values(bundle)) {
            if (file.type !== "chunk" || file.code.length < 1024) continue;
            const stream = new Blob([file.code])
              .stream()
              .pipeThrough(new CompressionStream("gzip"));
            this.emitFile({
              type: "asset",
              fileName: file.fileName + ".gz",
              source: new Uint8Array(await new Response(stream).arrayBuffer()),
            });
          }
        },
      },
    },
    {
      name: "social-catalog",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "social-catalog.json", source: socialCatalog() });
      },
    },
  ],
  build: {
    outDir: "../ercot-receiver/web",
    emptyOutDir: true,
  },
  server: {
    allowedHosts: true,
    proxy: {
      "/share/": { target: loadEnv(mode, ".")["VITE_API_PROXY_TARGET"] ?? "http://127.0.0.1:8080" },
      "/api": {
        target: loadEnv(mode, ".")["VITE_API_PROXY_TARGET"] ?? "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
}));
