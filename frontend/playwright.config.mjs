import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const baseline=process.env.DEMO_BASELINE_CHECKOUT;
if (!baseline) throw new Error('DEMO_BASELINE_CHECKOUT must point to the exact original comparison checkout');
const python=process.env.DEMO_PYTHON || 'python3';
const make=(cwd,port)=>({cwd,command:`"${python}" -B -m uvicorn api_fastapi:app --host 127.0.0.1 --port ${port}`,url:`http://127.0.0.1:${port}/health`,reuseExistingServer:false});
export default defineConfig({
  testDir:'./tests',workers:1,
  reporter:[['list'],['json',{outputFile:'test-results/report.json'}]],
  use:{browserName:'chromium',screenshot:'only-on-failure',
    ...(process.env.CHROME_BIN ? {launchOptions:{executablePath:process.env.CHROME_BIN}} : {})},
  webServer:[make(baseline,18778),make(fileURLToPath(new URL('../',import.meta.url)),18779)]
});
