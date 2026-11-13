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
import threading
import time
import traceback

# Windows 控制台默认 GBK，日志里的中文/符号会让 print 直接抛 UnicodeEncodeError
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    except (AttributeError, ValueError):
        pass

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
logging.basicConfig(
    filename=os.path.join(_SCRIPT_DIR, "moss_server.log"),
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    encoding="utf-8",
)

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse

app = FastAPI(title="MOSS-Transcribe-Diarize (OpenAI-compatible)")
# 只绑回环，且唯一的调用方是本机 Node 代理（服务端 fetch 不带 Origin）。
# 原先 allow_origins=["*"] 等于允许本机任意网页直接触发 GPU 推理，这里收敛到本机页面来源。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:3210", "http://localhost:3210"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

MODEL_ID = os.path.join(_SCRIPT_DIR, "moss-model")   # 模型权重在脚本同目录
MAX_TOKENS = 5120
_model = None
_processor = None

# ---------- 加载进度 ----------
# 每个阶段只在"真的做完了"才跳到下一个锚点；锚点之间按已耗时/预期耗时插值，
# 且封顶 0.92，所以数字会一直爬但永远不会提前谎报阶段完成。
#   (锚点, 本段上限, 预期秒数, 文案)
_PHASES = {
    "starting":  (0,  8,  6.0, "正在启动模型服务…"),
    "importing": (8,  26, 15.0, "正在导入 AI 引擎…"),
    "device":    (26, 32, 5.0, "正在检测计算设备…"),
    "weights":   (32, 88, 50.0, "正在加载语音模型权重…"),
    "processor": (88, 96, 6.0, "正在加载音频处理器…"),
}

_state = {
    "phase": "starting", "msg": _PHASES["starting"][3],
    "base": 0, "ceiling": 8, "expect": 6.0, "t_start": time.time(),
    "ready": False, "failed": False, "error": "",
    # degraded：模型已加载，但最近一次推理失败。接口还活着，却不能如实交付转写结果。
    "degraded": False, "fail_count": 0, "last_fail_at": 0.0, "last_ok_at": 0.0,
}


def _set_phase(key):
    base, ceiling, expect, msg = _PHASES[key]
    _state.update(phase=key, base=base, ceiling=ceiling, expect=expect,
                  msg=msg, t_start=time.time())


def _mark_ready():
    _state.update(phase="ready", base=100, ceiling=100, expect=0.0,
                  msg="模型就绪", ready=True, failed=False, error="", t_start=time.time())


def _mark_failed(exc):
    # 不写 percent=100：失败和成功必须是两个可区分的状态
    _state.update(phase="failed", msg="模型加载失败", failed=True,
                  error=str(exc).strip()[:300] or exc.__class__.__name__)


def _mark_degraded(exc):
    """推理失败时回写状态。

    历史上这里只写日志再抛 500，_state 仍停在 ready=True：状态灯显示「模型就绪」，
    但每次转写都在失败，这就是「接口活着、转写 500」的假死现象。"""
    detail = str(exc).strip()[:300] or exc.__class__.__name__
    _state.update(degraded=True, error=detail,
                  msg="模型推理异常（最近一次转写失败）",
                  fail_count=_state.get("fail_count", 0) + 1,
                  last_fail_at=time.time())


def _mark_healthy():
    """一次成功推理即可自愈；累计失败次数保留，便于事后排查。"""
    if not _state["degraded"]:
        return
    _state.update(degraded=False, error="", msg="模型就绪", last_ok_at=time.time())


def _snapshot():
    """对外进度快照：只暴露前端需要的字段，percent 单调不回退。
    ready 表示「当前真的能转写」，不是「模型对象被加载过」。"""
    if _state["ready"]:
        percent = 100
    elif _state["failed"]:
        percent = _state["base"]
    else:
        base, ceiling, expect = _state["base"], _state["ceiling"], _state["expect"]
        frac = 0.92 if expect <= 0 else min(0.92, (time.time() - _state["t_start"]) / expect)
        percent = int(min(ceiling, base + (ceiling - base) * frac))
    healthy = bool(_state["ready"] and not _state["failed"] and not _state["degraded"])
    return {"percent": percent, "phase": _state["phase"], "msg": _state["msg"],
            "ready": healthy, "failed": _state["failed"], "error": _state["error"],
            "degraded": _state["degraded"], "fail_count": _state["fail_count"],
            "last_fail_at": _state["last_fail_at"]}


def _log(msg):
    # 日志本身绝不能成为压垮加载线程的原因（历史上 ✅ 就是这样把线程打崩的）
    try:
        print(msg, flush=True)
    except Exception:
        try:
            print(str(msg).encode("ascii", "replace").decode("ascii"), flush=True)
        except Exception:
            pass
    try:
        logging.info(msg)
    except Exception:
        pass


_load_lock = threading.Lock()


def _load_model():
    global _model, _processor
    with _load_lock:
        if _model is not None and _processor is not None:
            return
        _state.update(failed=False, error="")
        _set_phase("importing")
        from transformers import AutoModelForCausalLM, AutoProcessor
        from moss_transcribe_diarize.inference_utils import resolve_device

        _set_phase("device")
        device = resolve_device("auto")
        _log(f"[MOSS] 设备: {device} · 加载模型: {MODEL_ID}")

        _set_phase("weights")
        _model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID, trust_remote_code=True, dtype="auto"
        ).to(device)

        _set_phase("processor")
        _processor = AutoProcessor.from_pretrained(MODEL_ID, trust_remote_code=True)

        _mark_ready()
        _log("[MOSS] 模型就绪")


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
    """健康检查：ready = 现在可以转写；推理失败后 degraded=True，不再谎报就绪。"""
    snap = _snapshot()
    return {"ready": snap["ready"], "degraded": snap["degraded"],
            "failed": snap["failed"], "error": snap["error"],
            "progress": {"percent": snap["percent"], "msg": snap["msg"]}}


@app.get("/health/plain")
def health_plain():
    """给 START.bat 用的纯文本状态，省得批处理拿 findstr 去猜 JSON 里的 true/false。"""
    if _state["failed"]:
        return PlainTextResponse("FAILED")
    if _state["degraded"]:
        return PlainTextResponse("DEGRADED")
    if _state["ready"]:
        return PlainTextResponse("READY")
    return PlainTextResponse("LOADING")


@app.get("/progress")
def progress():
    """加载进度：ready / failed 让前端能区分「加载完成」和「加载失败」"""
    return _snapshot()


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
        _mark_failed(e)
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
        _mark_healthy()
    except Exception as e:
        _log(f"[MOSS] 转写失败: {e}\n{traceback.format_exc()}")
        _mark_degraded(e)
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
        except BaseException as e:
            _log(f"[MOSS] 模型加载失败: {e}\n{traceback.format_exc()}")
            _mark_failed(e)

    threading.Thread(target=_load_in_background, daemon=True).start()
    uvicorn.run(app, host=args.host, port=args.port)
