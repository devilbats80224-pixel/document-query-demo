"""Allowlisted local model transport; no model/browser-supplied hosts or automatic loading."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, ProxyHandler, build_opener
from local_models import NoRedirect

NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,199}\Z")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")


def _transport():
    mode = os.getenv("DEMO_LOCAL_CATALOG", "")
    if mode == "native":
        return "127.0.0.1", Path(os.getenv("OLLAMA_MODELS", str(Path.home()/".ollama/models")))
    if mode == "docker-desktop":
        return "host.docker.internal", Path("/run/demo-ollama-models")
    return None


def _json(host, port, path, data=None, *, timeout=1.0):
    try:
        req = Request(f"http://{host}:{port}{path}", json.dumps(data).encode() if data is not None else None,
                      headers={"Content-Type":"application/json"})
        with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=timeout) as reply:
            blob = reply.read(2_000_001)
        result = json.loads(blob) if len(blob) <= 2_000_000 else {}
        return result if isinstance(result, dict) else {}
    except (OSError, URLError, ValueError):
        return {}


def _rows(value, name):
    items=value.get(name)
    return [x for x in items[:128] if isinstance(x,dict)] if isinstance(items,list) else []


def _name(value):
    return isinstance(value,str) and NAME.fullmatch(value) and not value.endswith((":cloud","-cloud"))


def _ollama_disk(root):
    result=set()
    registry=root/"manifests"/"registry.ollama.ai"
    trusted_root=root.resolve()
    for entry in sorted(registry.glob("*/*/*"))[:128]:
        try:
            namespace, model, tag=entry.relative_to(registry).parts
            name=(model if namespace=="library" else namespace+"/"+model)+":"+tag
            if any(node.is_symlink() for node in (entry.parent,entry.parent.parent,registry,registry.parent)):
                continue
            if not _name(name) or entry.is_symlink() or not entry.resolve().is_relative_to(trusted_root) or entry.stat().st_size>2_000_000:
                continue
            manifest=json.loads(entry.read_text())
            layers=manifest.get("layers")
            if not isinstance(layers,list) or len(layers)>8192 or not all(isinstance(x,dict) for x in layers):
                continue
            models=[item for item in layers
                    if item.get("mediaType") in ("application/vnd.ollama.image.model","application/vnd.ollama.image.tensor")]
            blobs=[root/"blobs"/item["digest"].replace(":","-") for item in models
                   if isinstance(item.get("digest"),str) and DIGEST.fullmatch(item["digest"])]
            if models and len(models)==len(blobs) and all(x.is_file() and x.resolve().is_relative_to(trusted_root) for x in blobs):
                result.add(name)
        except (OSError,ValueError,AttributeError,TypeError):
            continue
    return result


def _chat(host, runtime, name, messages, *, probe=False, timeout=None):
    if runtime=="ollama":
        value=_json(host,11434,"/api/chat",{"model":name,"messages":messages,"stream":False,"think":False,
                    "options":{"temperature":0,"num_predict":32 if probe else 160}},timeout=timeout or (3 if probe else 25))
        item=value.get("message")
        text=item.get("content") if isinstance(item,dict) else None
    else:
        value=_json(host,1234,"/v1/chat/completions",{"model":name,"messages":messages,
                    "temperature":0,"max_tokens":8 if probe else 160},timeout=timeout or (3 if probe else 25))
        choices=_rows(value,"choices")
        item=choices[0].get("message") if choices else None
        text=item.get("content") if isinstance(item,dict) else None
    if value.get("model")!=name or not isinstance(text,str) or not text.strip():
        raise ValueError("local_model_unavailable")
    return text.strip()


def _lm_models(host):
    for item in _rows(_json(host, 1234, "/api/v1/models"), "models"):
        key = item.get("key")
        kind = {"llm": "chat", "embedding": "embedding"}.get(str(item.get("type")))
        if kind and _name(key) and item.get("format") in ("gguf", "mlx"):
            instances = [x["id"] for x in _rows(item, "loaded_instances") if _name(x.get("id"))]
            yield key, kind, instances


def discover(*, probe=True):
    scope=_transport()
    if scope is None:
        return []
    host,root=scope
    disk=_ollama_disk(root)
    tags=_json(host,11434,"/api/tags")
    listed={
        x.get("model") or x.get("name"):x for x in _rows(tags,"models")
        if _name(x.get("model") or x.get("name")) and not (x.get("remote_model") or x.get("remote_host"))
    }
    running={x.get("model") or x.get("name") for x in _rows(_json(host,11434,"/api/ps"),"models")
             if _name(x.get("model") or x.get("name"))} if isinstance(tags.get("models"),list) else set()
    def ollama(name):
        details=_json(host,11434,"/api/show",{"model":name}) if name in listed else {}
        if details.get("remote_model") or details.get("remote_host"):
            return {"id":"ollama:"+name,"label":name,"provider":"Ollama","kinds":[],"state":"unverified"}
        capabilities=details.get("capabilities")
        kinds=[kind for cap,kind in (("completion","chat"),("embedding","embedding")) if isinstance(capabilities,list) and cap in capabilities]
        state=("loaded" if kinds and name in running else "installed" if kinds else
               "offline" if "models" not in tags else "unverified")
        return {"id":"ollama:"+name,"label":name,"provider":"Ollama","kinds":kinds,"state":state}
    with ThreadPoolExecutor(max_workers=8) as pool:
        rows=list(pool.map(ollama,sorted(disk)))
    for key, kind, instances in _lm_models(host):
        for name in instances or [key]:
            rows.append({"id":"lmstudio:"+name,"label":name,"provider":"LM Studio","kinds":[kind],
                         "state":"loaded" if instances else "installed"})
    def verify(row):
        if row["state"]=="loaded" and "chat" in row["kinds"] and probe:
            runtime,name=row["id"].split(":",1)
            try:
                _chat(host,runtime,name,[{"role":"user","content":"Reply OK."}],probe=True)
                row["state"]="available"
            except ValueError:
                row["state"]="probe_failed"
        return row
    with ThreadPoolExecutor(max_workers=8) as pool:
        # Each source already bounds its input. A combined cap must not hide a provider.
        return list(pool.map(verify, rows))


def chat(selected,question):
    scope=_transport()
    if scope is None or not any(x["id"]==selected and x["state"]=="loaded" and "chat" in x["kinds"] for x in discover(probe=False)):
        raise ValueError("local_model_unavailable")
    host,_=scope
    runtime,name=selected.split(":",1)
    text=_chat(host,runtime,name,[{"role":"system","content":"用繁體中文簡短回答。沒有附件或查證工具。"},
                                 {"role":"user","content":question.strip()}])
    return text,name+"（"+("Ollama" if runtime=="ollama" else "LM Studio")+"）"


def activate(selected):
    """Cold start only a specifically requested, locally attested installed model."""
    scope=_transport()
    if scope is None or not any(x["id"]==selected and x["state"]=="installed" and "chat" in x["kinds"]
                                for x in discover(probe=False)):
        raise ValueError("local_model_unavailable")
    host,_=scope
    runtime,name=selected.split(":",1)
    requested_name = name
    if runtime == "lmstudio":
        result = _json(host, 1234, "/api/v1/models/load", {"model": name}, timeout=40)
        instance = result.get("instance_id")
        if result.get("status") != "loaded" or result.get("type") != "llm" or not _name(instance):
            raise ValueError("local_model_unavailable")
        owners = [(key, kind) for key, kind, instances in _lm_models(host) if instance in instances]
        if owners != [(name, "chat")]:
            raise ValueError("local_model_unavailable")
        name = instance
    _chat(host,runtime,name,[{"role":"user","content":"Reply OK."}],probe=True,timeout=40)
    # The activation reply is evidence only for an instance still owned by
    # the requested local model. Never replace it with a shorter probe.
    if runtime == "lmstudio":
        owners = [(key, kind) for key, kind, instances in _lm_models(host) if name in instances]
        if owners != [(requested_name, "chat")]:
            raise ValueError("local_model_unavailable")
        return {"id":"lmstudio:"+name,"label":name,"provider":"LM Studio","kinds":["chat"],"state":"available"}
    ready = [row for row in discover(probe=False)
             if row["id"]==selected and row["state"]=="loaded" and "chat" in row["kinds"]]
    if len(ready)!=1:
        raise ValueError("local_model_unavailable")
    return {**ready[0], "state":"available"}
