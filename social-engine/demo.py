"""No network sockets. Fake time crosses the scheduled instant."""

import json
import secrets
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

from fastapi.testclient import TestClient

from api import build


def sample():
    return subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=180x320:rate=12:duration=1",
            "-an",
            "-c:v",
            "libx264",
            "-movflags",
            "frag_keyframe+empty_moov",
            "-f",
            "mp4",
            "pipe:1",
        ]
    )


def run(video):
    with tempfile.TemporaryDirectory() as folder:
        now = [int(datetime.fromisoformat("2030-06-01T09:59:00+03:00").timestamp())]
        admin = secrets.token_urlsafe(32)
        with TestClient(
            build(Path(folder) / "local.sqlite", admin, clock=lambda: now[0])
        ) as http:

            def post(path, **kw):
                response = http.post(path, **kw)
                response.raise_for_status()
                return response.json()

            http.headers["Authorization"] = "Bearer " + admin
            client = post("/clients", json={"name": "Студия"})
            http.headers["Authorization"] = "Bearer " + client["token"]
            account = post(
                "/accounts", json={"platform": "instagram", "handle": "demo"}
            )["id"]
            media = post(
                "/videos", content=video, headers={"Content-Type": "video/mp4"}
            )["id"]
            data = {
                "account": account,
                "video": media,
                "caption": "Нужен пример? Напишите «Сервис».",
                "at": "2030-06-01T10:00:00+03:00",
                "zone": "Europe/Moscow",
                "keyword": "сервис",
                "answer": "Пример есть в закреплённой записи.",
            }
            job = post("/posts", json=data, headers={"Idempotency-Key": "demo-1"})["id"]
            before = post("/mock/tick")
            now[0] += 60
            post("/mock/tick")
            reply = post(
                "/mock/posts/" + job + "/comments",
                json={"comment_id": "c1", "text": "Хочу СЕРВИС!"},
            )["reply"]
            post("/mock/tick")

            def get(path):
                response = http.get(path)
                response.raise_for_status()
                return response.json()

            return {
                "provider": "mock",
                "client": client["client_id"],
                "account": account,
                "video": media,
                "scheduled": data["at"],
                "early": before,
                "post": get("/jobs/" + job),
                "comment": "c1",
                "reply": get("/jobs/" + reply),
                "stats": get("/posts/" + job + "/metrics"),
            }


if __name__ == "__main__":
    print(
        json.dumps(
            run(Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else sample()),
            ensure_ascii=False,
            indent=2,
        )
    )
