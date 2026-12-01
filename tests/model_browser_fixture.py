"""Synthetic local model only for isolated Chromium tests."""
from api_fastapi import app
import local_models

local_models.available = lambda kind: kind == "chat"
local_models.chat = lambda question: "收到：" + question
