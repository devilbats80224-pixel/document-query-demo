"""Inventory attestation, protocol metadata, and exact generated-model identity."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import local_catalog


class CatalogBoundary(unittest.TestCase):
    def test_default_never_discovers_host_services(self):
        with patch.dict('os.environ',{"DEMO_LOCAL_CATALOG":""}), patch.object(local_catalog,"_json") as wire:
            self.assertEqual(local_catalog.discover(),[])
            with self.assertRaises(ValueError):
                local_catalog.activate("ollama:gemma:v1")
            wire.assert_not_called()

    def test_ollama_reads_every_tensor_not_only_first_128(self):
        with TemporaryDirectory() as d:
            root=Path(d)
            record=root/"manifests/registry.ollama.ai/library/gemma/v1"
            record.parent.mkdir(parents=True)
            (root/"blobs").mkdir()
            layers=[{"digest":f"sha256:{i:064x}","mediaType":"application/vnd.ollama.image.tensor"} for i in range(130)]
            record.write_text(json.dumps({"layers":layers}))
            for row in layers[:-1]:
                (root/"blobs"/row["digest"].replace(":","-")).touch()
            self.assertEqual(local_catalog._ollama_disk(root),set())
            (root/"blobs"/layers[-1]["digest"].replace(":","-")).touch()
            self.assertEqual(local_catalog._ollama_disk(root),{"gemma:v1"})

    def test_catalog_tells_loaded_from_installed_and_checks_identity(self):
        calls=[]
        def request(host,port,path,data=None,**_):
            calls.append((host,port,path,data))
            if path=="/api/tags":
                return {"models":[{"name":"loaded:v1"},{"name":"cold:v1"},{"name":"remote:v1","remote_host":"somewhere"}]}
            if path=="/api/ps":
                return {"models":[{"name":"loaded:v1"}]}
            if path=="/api/show":
                return {"capabilities":["completion"]}
            if path=="/api/chat":
                return {"model":"loaded:v1","message":{"content":"ok"}}
            return {}
        with patch.object(local_catalog,"_transport",return_value=("127.0.0.1",None)), \
             patch.object(local_catalog,"_ollama_disk",return_value={"loaded:v1","cold:v1","remote:v1"}), \
             patch.object(local_catalog,"_json",side_effect=request):
            rows={x["label"]:x["state"] for x in local_catalog.discover()}
            self.assertEqual(rows,{"loaded:v1":"available","cold:v1":"installed","remote:v1":"unverified"})
            self.assertEqual([x[3]["model"] for x in calls if x[2]=="/api/chat"],["loaded:v1"])
            self.assertEqual(local_catalog.chat("ollama:loaded:v1","fixture"),("ok","loaded:v1（Ollama）"))
            with self.assertRaises(ValueError):
                local_catalog.chat("ollama:cold:v1","fixture")
            with self.assertRaises(ValueError):
                local_catalog.activate("ollama:cold:v1")  # fixture replies with the wrong identity
            with self.assertRaises(ValueError):
                local_catalog.activate("ollama:https://arbitrary.invalid")

    def test_ollama_namespaced_manifest_is_offline_then_chat_selectable(self):
        name="MyOrg/MyModel:Q4"
        with TemporaryDirectory() as d:
            root=Path(d)
            record=root/"manifests/registry.ollama.ai/MyOrg/MyModel/Q4"
            record.parent.mkdir(parents=True)
            (root/"blobs").mkdir()
            digest="sha256:"+"a"*64
            record.write_text(json.dumps({"layers":[{"digest":digest,"mediaType":"application/vnd.ollama.image.model"}]}))
            (root/"blobs"/digest.replace(":","-")).touch()
            online=False
            calls=[]
            def wire(_host, _port, path, data=None, **_):
                if not online:
                    return {}
                if path in ("/api/tags","/api/ps"):
                    return {"models":[{"name":name},{"name":"Ghost/Absent:Q4"}]}
                if path=="/api/show":
                    self.assertEqual(data["model"],name)
                    return {"capabilities":["completion"]}
                if path=="/api/chat":
                    calls.append(data["model"])
                    return {"model":name,"message":{"content":"fixture response"}}
                return {}
            with patch.object(local_catalog,"_transport",return_value=("127.0.0.1",root)), \
                 patch.object(local_catalog,"_json",side_effect=wire):
                self.assertEqual([(x["label"],x["state"]) for x in local_catalog.discover()],[(name,"offline")])
                online=True
                self.assertEqual([(x["label"],x["state"]) for x in local_catalog.discover(probe=False)],[(name,"loaded")])
                self.assertEqual(local_catalog.chat("ollama:"+name,"test")[0],"fixture response")
                self.assertEqual(calls,[name])

    def test_ollama_inventory_does_not_hide_a_distinct_lm_studio_model(self):
        names = [f"local{i:02}:Q4" for i in range(25)]
        loaded_lm = "studio-chat:Q4"
        installed_lm = "studio-on-disk:Q4"
        probes = []
        def wire(_host, port, path, data=None, **kwargs):
            if (port, path) == (11434, "/api/tags"):
                return {"models": [{"name": n} for n in names]}
            if (port, path) == (11434, "/api/ps"):
                return {"models": []}
            if (port, path) == (11434, "/api/show"):
                return {"capabilities": ["completion"]}
            if (port, path) == (1234, "/api/v1/models"):
                return {"models": [
                    {"key":"studio-key","type":"llm","format":"gguf",
                     "loaded_instances":[{"id":loaded_lm}]},
                    {"key":installed_lm,"type":"llm","format":"gguf","loaded_instances":[]},
                ]}
            if (port, path) == (1234, "/v1/chat/completions"):
                probes.append((data["model"],kwargs["timeout"]))
                return {"model":data["model"],"choices":[{"message":{"content":"correct instance"}}]}
            raise AssertionError((port,path))
        with patch.object(local_catalog, "_transport", return_value=("127.0.0.1", None)), \
             patch.object(local_catalog, "_ollama_disk", return_value=set(names)), \
             patch.object(local_catalog, "_json", side_effect=wire):
            rows = {x["id"]:x["state"] for x in local_catalog.discover()}
            self.assertEqual(rows.get("lmstudio:"+loaded_lm), "available")
            self.assertEqual(rows.get("lmstudio:"+installed_lm), "installed")
            self.assertEqual({k for k in rows if k.startswith("ollama:")},
                             {"ollama:"+n for n in names})
            self.assertEqual(probes, [(loaded_lm,3)])
            self.assertEqual(local_catalog.chat("lmstudio:"+loaded_lm,"test")[0], "correct instance")
            self.assertEqual(probes, [(loaded_lm,3),(loaded_lm,25)])

    def test_lm_studio_manual_load_without_jit_attests_exact_instance(self):
        key, instance = "studio-local:Q4", "studio-instance:Q4"
        for outcome in ("success", "load_failed", "wrong_owner", "wrong_reply", "unloaded_after_probe"):
            with self.subTest(outcome=outcome):
                requests = []
                loaded = False

                def wire(host, port, path, data=None, **kwargs):
                    nonlocal loaded
                    self.assertEqual(host, "127.0.0.1")
                    if port == 11434:
                        return {}
                    requests.append((path, data))
                    if path == "/api/v1/models":
                        return {"models": [
                            {"key": key, "type": "llm", "format": "gguf", "loaded_instances":
                             [{"id": instance}] if loaded and outcome != "wrong_owner" else []},
                            {"key": "another-model", "type": "llm", "format": "gguf", "loaded_instances":
                             [{"id": instance}] if loaded and outcome == "wrong_owner" else []},
                        ]}
                    if path == "/api/v1/models/load":
                        self.assertEqual(data, {"model": key})
                        if outcome == "load_failed":
                            return {}
                        loaded = True
                        return {"status": "loaded", "type": "llm", "instance_id": instance}
                    if path == "/v1/chat/completions" and loaded and data["model"] == instance:
                        if outcome == "unloaded_after_probe":
                            loaded = False
                        return {"model": key if outcome == "wrong_reply" else instance,
                                "choices": [{"message": {"content": "OK"}}]}
                    return {}

                with patch.object(local_catalog, "_transport", return_value=("127.0.0.1", None)), \
                     patch.object(local_catalog, "_ollama_disk", return_value=set()), \
                     patch.object(local_catalog, "_json", side_effect=wire):
                    self.assertEqual(local_catalog.discover()[0]["state"], "installed")
                    self.assertEqual(requests, [("/api/v1/models", None)])
                    if outcome == "success":
                        self.assertEqual(local_catalog.activate("lmstudio:" + key), {
                            "id": "lmstudio:" + instance, "label": instance, "provider": "LM Studio",
                            "kinds": ["chat"], "state": "available",
                        })
                    else:
                        with self.assertRaisesRegex(ValueError, "local_model_unavailable"):
                            local_catalog.activate("lmstudio:" + key)
                    self.assertEqual([data for path, data in requests if path.endswith("/load")], [{"model": key}])
                    self.assertEqual([data["model"] for path, data in requests if path.endswith("/completions")],
                                     [instance] if outcome in ("success", "wrong_reply", "unloaded_after_probe") else [])
                    if outcome == "success":
                        self.assertEqual(local_catalog.chat("lmstudio:" + instance, "test"),
                                         ("OK", instance + "（LM Studio）"))
