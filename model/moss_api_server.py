# -*- coding: utf-8 -*-
"""
MOSS-Transcribe-Diarize  OpenAI 兼容 API 服务
================================================
让 AI带你看视频（或任何 OpenAI 兼容客户端）调用本地 MOSS 模型：
  转写 + 说话人分离 + 时间戳 一次性完成。

启动：python moss_api_server.py --port 8000
模型：./moss-model（ModelScope 下载），或 --model 指定 HF ID / 本地路径
AI带你看视频设置：baseURL = http://127.0.0.1:8000/v1 ，apiKey 留空即可
"""
import argparse
import logging
import os
import re
import sys
import tempfile
import time
import traceback

sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
logging.basicConfig(
    filename=os.path.join(_SCRIPT_DIR, "moss_server.log"),
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="MOSS-Transcribe-Diarize (OpenAI-compatible)")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

MODEL_ID = os.path.join(_SCRIPT_DIR, "moss-model")   # 模型权重在脚本同目录
MAX_TOKENS = 5120
_model = None
_processor = None

# 加载进度（供前端轮询显示百分比）
_progress = {"percent": 0, "msg": "正在启动…"}


def _set_progress(percent, msg):
    _progress["percent"] = percent
    _progress["msg"] = msg


def _log(msg):
    print(msg, flush=True)
    logging.info(msg)


def _fake_progress(end_p):
    """主模型加载期间，缓慢递增进度，让前端看到数字持续变化"""
    p = _progress["percent"]
    while p < end_p and _model is None:
        time.sleep(0.4)
        p += 1
        _progress["percent"] = p


def _load_model():
    global _model, _processor
    if _model is not None:
        return
    _set_progress(5, "正在导入 AI 引擎…")
    from transformers import AutoModelForCausalLM, AutoProcessor
    from moss_transcribe_diarize.inference_utils import resolve_device

    _set_progress(10, "正在检测计算设备…")
    device = resolve_device("auto")
    _log(f"[MOSS] 设备: {device} · 加载模型: {MODEL_ID}")

    _set_progress(15, "正在加载语音模型，首次约 20~40 秒…")
    import threading
    threading.Thread(target=_fake_progress, args=(85,), daemon=True).start()
    _model = AutoModelForCausalLM.from_pretrained(
        MODEL_ID, trust_remote_code=True, dtype="auto"
    ).to(device)

    _set_progress(90, "正在加载处理器…")
    _processor = AutoProcessor.from_pretrained(MODEL_ID, trust_remote_code=True)

    _set_progress(100, "模型就绪")
    _log("[MOSS] 模型就绪 ✅")


def _parse_segments(text):
    """解析紧凑格式: [start][Sxx]speech[end] ... 为结构化分段"""
    pat = re.compile(r"\[(\d+\.?\d*)\]\s*\[?(S\d{2,3})\]?\s*(.*?)\s*\[(\d+\.?\d*)\]", re.S)
    segs = []
    for m in pat.finditer(text):
        start, spk, content, end = m.group(1), m.group(2), m.group(3), m.group(4)
        if not content:
            continue
        segs.append({
            "start": float(start),
            "end": float(end),
            "text": f"[{spk}]{content}" if spk else content,
        })
    if not segs and text.strip():
        segs.append({"start": 0.0, "end": 0.0, "text": text.strip()})
    return segs


@app.get("/health")
def health():
    """健康检查：模型是否已加载就绪"""
    return {"ready": _model is not None, "progress": _progress}


@app.get("/progress")
def progress():
    """加载进度：前端启动页轮询此接口显示百分比"""
    return _progress


@app.post("/v1/audio/transcriptions")
def transcribe(
    file: UploadFile = File(...),
    model: str = Form(None),
    response_format: str = Form("json"),
    language: str = Form(None),
    max_new_tokens: int = Form(MAX_TOKENS),
    temperature: float = Form(0.0),
):
    _log(f"[MOSS] 收到转写请求: {file.filename} ({response_format})")
    try:
        _load_model()
    except Exception as e:
        _log(f"[MOSS] 模型加载失败: {e}\n{traceback.format_exc()}")
        raise HTTPException(status_code=500, detail=f"模型加载失败: {e}")

    ext = os.path.splitext(file.filename or "audio.wav")[1] or ".wav"
    fd, tmp = tempfile.mkstemp(suffix=ext)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(file.file.read())   # 同步端点，直接读文件

        from moss_transcribe_diarize.inference_utils import (
            build_transcription_messages,
            generate_transcription,
        )

        messages = build_transcription_messages(tmp)
        t0 = time.time()
        result = generate_transcription(
            _model, _processor, messages,
            max_new_tokens=max_new_tokens,
            do_sample=False,
        )
        text = result.get("text") if isinstance(result, dict) else str(result)
        _log(f"[MOSS] 完成，耗时 {time.time() - t0:.1f}s · 转写 {len(text)} 字符")
    except Exception as e:
        _log(f"[MOSS] 转写失败: {e}\n{traceback.format_exc()}")
        raise HTTPException(status_code=500, detail=f"转写失败: {e}")
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
        # 释放显存碎片，避免长时间运行后 OOM
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    if response_format == "text":
        return {"text": text}
    if response_format == "verbose_json":
        return {"text": text, "segments": _parse_segments(text)}
    return {"text": text}


if __name__ == "__main__":
    import uvicorn
    import threading

    ap = argparse.ArgumentParser(description="MOSS 转写+说话人分离 OpenAI 兼容服务")
    ap.add_argument("--model", default=MODEL_ID, help="模型 ID 或本地路径")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--max-tokens", type=int, default=MAX_TOKENS,
                    help="生成最大 token 数，长音频建议 16384+")
    args = ap.parse_args()
    MODEL_ID = args.model
    MAX_TOKENS = args.max_tokens

    # 先启动 HTTP 服务（让前端能轮询 /progress），模型在后台线程加载
    def _load_in_background():
        try:
            _load_model()
        except Exception as e:
            _log(f"[MOSS] 模型加载失败: {e}\n{traceback.format_exc()}")
            _set_progress(100, f"模型加载失败：{e}")

    threading.Thread(target=_load_in_background, daemon=True).start()
    uvicorn.run(app, host=args.host, port=args.port)
