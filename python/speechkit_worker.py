"""
Воркер синтеза речи Yandex SpeechKit через официальный SDK yandex-ai-studio-sdk.

Протокол (вызывается из Node.js, src/adapters/speechkit/pythonTransport.ts):
  * stdin  — один JSON-объект запроса;
  * stdout — один JSON-объект ответа;
  * секреты передаются ТОЛЬКО через переменные окружения
    YANDEX_SPEECHKIT_API_KEY и YANDEX_FOLDER_ID, никогда через аргументы командной строки.

Команды:
  {"cmd": "selftest"}  — проверка импорта SDK без сетевых запросов и без расходов;
  {"cmd": "synthesize", "text": ..., "voice": ..., "role": ..., "speed": ...,
   "out_path": ..., "timeout_s": ...} — платный синтез, MP3 + LUFS.
"""

from __future__ import annotations

import json
import os
import sys
import traceback


def _reply(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def _sanitize(message: str) -> str:
    key = os.environ.get("YANDEX_SPEECHKIT_API_KEY") or ""
    if key and len(key) >= 6:
        message = message.replace(key, "[REDACTED]")
    return message[:1000]


def selftest() -> dict:
    try:
        import yandex_ai_studio_sdk  # noqa: F401
        from importlib.metadata import version

        return {"ok": True, "sdk_version": version("yandex-ai-studio-sdk"), "python": sys.version.split()[0]}
    except Exception as exc:  # pragma: no cover - диагностика окружения
        return {"ok": False, "error_type": type(exc).__name__, "error": _sanitize(str(exc))}


def synthesize(req: dict) -> dict:
    api_key = os.environ.get("YANDEX_SPEECHKIT_API_KEY")
    folder_id = os.environ.get("YANDEX_FOLDER_ID")
    if not api_key or not folder_id:
        return {"ok": False, "error_type": "MissingConfig", "error": "YANDEX_SPEECHKIT_API_KEY / YANDEX_FOLDER_ID не заданы"}

    from yandex_ai_studio_sdk import AIStudio

    sdk = AIStudio(folder_id=folder_id, auth=api_key)
    tts = sdk.speechkit.text_to_speech(
        voice=req["voice"],
        role=req.get("role") or None,
        speed=float(req.get("speed", 1.0)),
        audio_format="MP3",
        loudness_normalization="LUFS",
    )
    result = tts.run(req["text"], timeout=float(req.get("timeout_s", 60)))
    data = result.data
    out_path = req["out_path"]
    tmp = out_path + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, out_path)
    return {"ok": True, "bytes": len(data), "length_ms": getattr(result, "length_ms", None), "out_path": out_path}


def main() -> int:
    try:
        # lstrip BOM: Windows PowerShell 5.1 может добавить его при передаче через конвейер.
        req = json.loads(sys.stdin.read().lstrip("\ufeff") or "{}")
        cmd = req.get("cmd")
        if cmd == "selftest":
            _reply(selftest())
        elif cmd == "synthesize":
            _reply(synthesize(req))
        else:
            _reply({"ok": False, "error_type": "BadRequest", "error": f"неизвестная команда: {cmd!r}"})
        return 0
    except Exception as exc:
        _reply(
            {
                "ok": False,
                "error_type": type(exc).__name__,
                "error": _sanitize(str(exc)),
                "trace": _sanitize(traceback.format_exc(limit=3)),
            }
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
