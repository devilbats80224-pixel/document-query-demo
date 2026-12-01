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
