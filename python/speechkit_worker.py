"""
Воркер синтеза речи Yandex SpeechKit (API v3) через официальный SDK yandex-ai-studio-sdk.

Протокол (вызывается из Node.js, src/adapters/speechkit/pythonTransport.ts):
  * stdin  — один JSON-объект запроса;
  * stdout — один JSON-объект ответа;
  * секреты передаются ТОЛЬКО через переменные окружения
    YANDEX_SPEECHKIT_API_KEY и YANDEX_FOLDER_ID, никогда через аргументы командной строки.

Команды:
  {"cmd": "selftest"}       — импорт SDK, без сети и без расходов;
  {"cmd": "build_request", ...} — собрать gRPC-запрос средствами SDK и вернуть его БЕЗ отправки
                               (проверка model/voice/role/формата без оплаты);
  {"cmd": "synthesize", "text", "model", "voice", "role", "speed", "out_path", "timeout_s"}
                             — ПЛАТНЫЙ синтез, MP3 + LUFS.

Модель передаётся явно (livetts). Подстановки другой модели или голоса нет: при отказе API
воркер возвращает ошибку как есть и не повторяет запрос.
"""

from __future__ import annotations

import json
import os
import sys
import traceback

# Модели, которые не принимают подсказку скорости (speed): для них она не передаётся вовсе.
MODELS_WITHOUT_SPEED = {"livetts"}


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


def _validate(req: dict) -> str | None:
    model = (req.get("model") or "").strip()
    if not model:
        return "модель не указана (ожидается, например, livetts); запрос не отправлен"
    if not (req.get("voice") or "").strip():
        return "голос не указан; запрос не отправлен"
    speed = float(req.get("speed", 1.0))
    if model in MODELS_WITHOUT_SPEED and abs(speed - 1.0) > 1e-9:
        return f"модель {model} не поддерживает изменение скорости (speed={speed}); запрос не отправлен"
    return None


def _make_tts(sdk, req: dict):
    model = req["model"].strip()
    speed = None if model in MODELS_WITHOUT_SPEED else float(req.get("speed", 1.0))
    return sdk.speechkit.text_to_speech(
        model=model,
        voice=req["voice"],
        role=req.get("role") or None,
        speed=speed,
        audio_format="MP3",
        loudness_normalization="LUFS",
    )


def build_request(req: dict) -> dict:
    """Собирает UtteranceSynthesisRequest настоящим кодом SDK и перехватывает его до сети."""
    problem = _validate(req)
    if problem:
        return {"ok": False, "error_type": "InvalidRequest", "error": problem}

    import asyncio
    from contextlib import asynccontextmanager

    from google.protobuf.json_format import MessageToDict
    from yandex_ai_studio_sdk import AsyncAIStudio

    captured: dict = {}

    class _AnyStub:  # любой метод сервиса — заглушка; реальный вызов перехватывает fake_stream
        def __getattr__(self, _name):
            return None

    @asynccontextmanager
    async def fake_stub(*_args, **_kwargs):
        yield _AnyStub()

    async def fake_stream(_method, request, **_kwargs):
        captured["request"] = request
        if False:  # pragma: no cover - делает функцию асинхронным генератором
            yield None

    async def run() -> None:
        sdk = AsyncAIStudio(folder_id="dry-run-folder", auth="dry-run-key")
        sdk._client.get_service_stub = fake_stub  # type: ignore[method-assign]
        sdk._client.call_service_stream = fake_stream  # type: ignore[method-assign]
        tts = _make_tts(sdk, req)
        try:
            await tts.run(req.get("text") or "проверка")
        except Exception:
            pass  # пустой ответ без аудио ожидаем: важен только перехваченный запрос

    asyncio.run(run())
    if "request" not in captured:
        return {"ok": False, "error_type": "BuildFailed", "error": "SDK не сформировал запрос"}
    return {
        "ok": True,
        "request": MessageToDict(captured["request"], preserving_proto_field_name=True),
    }


def synthesize(req: dict) -> dict:
    problem = _validate(req)
    if problem:
        return {"ok": False, "error_type": "InvalidRequest", "error": problem}
    api_key = os.environ.get("YANDEX_SPEECHKIT_API_KEY")
    folder_id = os.environ.get("YANDEX_FOLDER_ID")
    if not api_key or not folder_id:
        return {"ok": False, "error_type": "MissingConfig", "error": "YANDEX_SPEECHKIT_API_KEY / YANDEX_FOLDER_ID не заданы"}

    from yandex_ai_studio_sdk import AIStudio

    sdk = AIStudio(folder_id=folder_id, auth=api_key)
    tts = _make_tts(sdk, req)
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
        req = json.loads(sys.stdin.read().lstrip("﻿") or "{}")
        cmd = req.get("cmd")
        if cmd == "selftest":
            _reply(selftest())
        elif cmd == "build_request":
            _reply(build_request(req))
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
