import { defineConfig, devices } from "@playwright/test";
const databasePath = process.env.CBC_E2E_DB ?? `.local/cbc-e2e-${process.pid}.sqlite`;
process.env.CBC_E2E_DB = databasePath;
export default defineConfig({
  testDir: "tests/cbc-browser", timeout: 90000, workers: 1,
  use: { baseURL: "http://127.0.0.1:8791", ...devices["Desktop Chrome"], trace: "retain-on-failure" },
  webServer: {
    command: "vite build --config frontend/website/vite.config.ts && node --import tsx backend/local/server.ts",
    env: {
      INTEGRATION_ENVIRONMENT: "test",
      INTEGRATION_PORT: "8791",
      INTEGRATION_DB: databasePath,
      INTEGRATION_ASSETS_DIR: `.local/cbc-e2e-assets-${process.pid}`,
      INTEGRATION_E2E_CLINICAL: "0",
      VITE_API_URL: "/api/v1",
    },
    url: "http://127.0.0.1:8791/healthz", timeout: 60000, reuseExistingServer: false,
  },
});
