"""Synthetic local model only for isolated Chromium tests."""
from api_fastapi import app
import local_catalog
import local_models

local_models.available = lambda kind: kind == "chat"
local_models.chat = lambda question: "收到：" + question

fixture_models = {"gemma-fixture:v1": True, "second-fixture:v1": True, "cold-fixture:v1": False}
local_catalog._transport = lambda: ("127.0.0.1", None)
local_catalog._ollama_disk = lambda root: set(fixture_models)

def fixture_model_http(host,port,path,data=None,*,timeout=1):
    assert host=="127.0.0.1"
    if port!=11434:
        return {}
    if path=="/api/tags":
        return {"models":[{"name":name} for name in fixture_models]}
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
    fixture_models.pop("gemma-fixture:v1",None)
    return {"dropped":True}
