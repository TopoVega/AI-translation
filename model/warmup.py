"""warmup: 下载并加载 MOSS 模型，验证 GPU 推理可用性"""
import os
import sys
import time

sys.stdout.reconfigure(line_buffering=True)
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

MODEL = os.environ.get("MOSS_MODEL", "./moss-model")
t0 = time.time()
print(f"[warmup] 开始加载模型: {MODEL}", flush=True)

from transformers import AutoModelForCausalLM, AutoProcessor
from moss_transcribe_diarize.inference_utils import resolve_device

device = resolve_device("auto")
print(f"[warmup] 设备: {device}", flush=True)

model = AutoModelForCausalLM.from_pretrained(
    MODEL,
    trust_remote_code=True, dtype="auto",
).to(device)
processor = AutoProcessor.from_pretrained(
    MODEL, trust_remote_code=True,
)
print(f"[warmup] 模型加载成功，耗时 {time.time()-t0:.1f}s", flush=True)
print(f"[warmup] 参数量: {sum(p.numel() for p in model.parameters())/1e6:.0f}M", flush=True)

import torch
if torch.cuda.is_available():
    print(f"[warmup] GPU 显存占用: {torch.cuda.memory_allocated()/1024**3:.2f} GB / {torch.cuda.get_device_properties(0).total_memory/1024**3:.1f} GB", flush=True)

print("[warmup] OK - 模型就绪", flush=True)
