# Original document Demo: local inference runtime discovery

Scope: original Agent and Models trial forms; no production cutover. Qwen and
the existing cloud behavior are retained. The catalog describes available
chat, embedding-only, installed/not loaded, offline, and failed probes.
Only proven chat models are selectable in the trial. Newly detected
embedding models are listed but not wired into retrieval defaults in this
revision; existing Qwen Embedding/character retrieval remains unchanged.

Native Mac: start an **isolated** FastAPI preview with
`DEMO_LOCAL_CATALOG=native` (Ollama library defaults to
`~/.ollama/models`; set the conventional `OLLAMA_MODELS` path if necessary).
The service reads the two fixed addresses 127.0.0.1:11434 (Ollama) and
127.0.0.1:1234 (LM Studio) only. Nothing starts an Ollama or LM Studio service.
Refresh does not activate installed-but-unloaded models. For an attested
installed chat model, press **載入並測試** explicitly; only after the same
model returns a synthetic reply does it become selectable. It can use
significant RAM and take time, particularly for a large cold model.
Send always calls the exact selected model; there is no fallback.

Docker: model discovery is disabled by default. There are no mounts, tokens
or host access added to the default image. The operator may explicitly set
`DEMO_LOCAL_CATALOG=docker-desktop` with a read-only Ollama model store mounted
at `/run/demo-ollama-models` and deliberately provide access to the host service
through the fixed Desktop DNS name. A service bound on Mac loopback only may
remain unreachable from that container. Prefer the independent native
preview instead of changing the host service binding. Existing Qwen bridge
setup, permissions and token mount are not changed. Cloud mode does not
expose the catalog or its activation endpoint.

Protocol references:
[Ollama model details](https://docs.ollama.com/api-reference/show-model-details),
[Ollama running models](https://docs.ollama.com/api/ps),
[LM Studio models](https://lmstudio.ai/docs/developer/rest/list).
The catalog checks Ollama local manifest/blob custody without reading model
weights, then verifies capabilities with /api/show rather than assuming
/api/tags has them. No caller supplies any destination host/API key.

### Catalog coverage across both providers

基於 Document Query Demo #12 的 `bf5d0939c7e3d56352535d35a2ccfb7611b39225`。先前 Ollama 與合併後清單各有 24 筆截斷，足量的 Ollama 本機項目會把 LM Studio 的已載入模型排除。這次只去掉這兩個截斷，兩個來源原本的輸入邊界、8 個並行探測、連線端點限制、原模型名稱核對與不自動載入都不變。

隔離回歸以 25 個 Ollama 磁碟項目和 LM Studio 模型覆蓋清單、核對已載入與未載入、按明確選擇向原模型送出請求。未使用任何實際模型、憑證、Vercel 或部署入口。本機隔離測試不代表這個候選已通過 GitHub Actions 或已換上正式版。

### LM Studio manual activation with JIT disabled

The **載入並測試** button calls LM Studio's
[explicit model-load API](https://lmstudio.ai/docs/developer/rest/load),
rechecks that the returned instance belongs to the chosen installed model,
then probes that instance before refreshing the catalog. This does not
require [JIT loading](https://lmstudio.ai/docs/developer/core/headless#just-in-time-jit-model-loading-for-rest-endpoints)
or any change to LM Studio settings. A failed or mismatched load is not
accepted. Refresh alone never invokes the load API. Ollama is unchanged.

Regression coverage includes failed load, wrong instance ownership, wrong
inference identity, and Chromium clicking through a simulated JIT-off
service. No real LM Studio model is loaded by these checks.
