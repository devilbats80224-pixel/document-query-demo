"""Synthetic local model only for isolated Chromium tests."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from api_fastapi import app
import local_catalog
import local_models

local_models.available = lambda kind: kind == "chat"
local_models.chat = lambda question: "收到：" + question

fixture_models = {"FixtureOrg/gemma-fixture:v1": True, "second-fixture:v1": True, "cold-fixture:v1": False}
fixture_models.update({f"zz-fixture-{i:02}:v1": False for i in range(22)})
LM_STUDIO_FIXTURE = "studio-fixture:Q4"
_fixture_store = TemporaryDirectory(prefix="demo-model-fixture-")
root = Path(_fixture_store.name)
(root / "blobs").mkdir()
digest = "sha256:" + "a" * 64
(root / "blobs" / digest.replace(":", "-")).touch()


def fixture_manifest(name):
    base, tag = name.split(":", 1)
    namespace, model = base.split("/") if "/" in base else ("library", base)
    return root / "manifests" / "registry.ollama.ai" / namespace / model / tag


for fixture_name in fixture_models:
    record = fixture_manifest(fixture_name)
    record.parent.mkdir(parents=True)
    record.write_text(json.dumps({"layers": [
        {"digest": digest, "mediaType": "application/vnd.ollama.image.model"},
    ]}))
local_catalog._transport = lambda: ("127.0.0.1", root)

def fixture_model_http(host,port,path,data=None,*,timeout=1):
    assert host=="127.0.0.1"
    if port==1234:
        if path=="/api/v1/models":
            return {"models":[{"key":LM_STUDIO_FIXTURE,"type":"llm","format":"gguf",
                              "loaded_instances":[{"id":LM_STUDIO_FIXTURE}]}]}
        if path=="/v1/chat/completions" and data["model"]==LM_STUDIO_FIXTURE:
            content=data["messages"][-1]["content"]
            return {"model":LM_STUDIO_FIXTURE,"choices":[{"message":{"content":LM_STUDIO_FIXTURE+"："+content}}]}
        return {}
    if port!=11434:
        return {}
    if path=="/api/tags":
        return {"models":[{"name":name} for name in fixture_models if not name.startswith("zz-fixture-")]}
    if path=="/api/ps":
        return {"models":[{"name":name} for name,loaded in fixture_models.items() if loaded]}
    if path=="/api/show":
        return {"capabilities":["completion"]} if data["model"] in fixture_models else {}
    if path=="/api/chat":
        name=data["model"]
        if name not in fixture_models:
            return {}
        content=data["messages"][-1]["content"]
        fixture_models[name]=True
        return {"model":name,"message":{"content":name+"："+content}}
    return {}

local_catalog._json=fixture_model_http

@app.post("/__fixture/models/drop")
def drop_fixture_model():
    fixture_models.pop("FixtureOrg/gemma-fixture:v1",None)
    fixture_manifest("FixtureOrg/gemma-fixture:v1").unlink(missing_ok=True)
    return {"dropped":True}
