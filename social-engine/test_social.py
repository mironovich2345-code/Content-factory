import json
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from openapi_spec_validator import validate

import api
import demo
from engine import Invalid, instant
from provider import MockProvider


class Social(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.video = demo.sample()

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.db = Path(root.name) / "db"
        self.now = 1893456000
        self.provider = MockProvider()
        self.admin = secrets.token_urlsafe(32)
        self.http = TestClient(
            api.build(self.db, self.admin, lambda: self.now, self.provider)
        )
        self.addCleanup(self.http.close)
        self.auth = self.client()
        self.account = self.connect()
        self.body = {
            "account": self.account,
            "video": self.upload().json()["id"],
            "caption": "caption",
            "at": "2030-01-01T00:01:00Z",
            "zone": "UTC",
            "keyword": "код",
            "answer": "ответ",
        }

    def client(self):
        res = self.http.post(
            "/clients",
            headers={"Authorization": "Bearer " + self.admin},
            json={"name": "test"},
        )
        self.assertEqual(res.headers["cache-control"], "no-store")
        return {"Authorization": "Bearer " + res.json()["token"]}

    def connect(self):
        return self.http.post(
            "/accounts",
            headers=self.auth,
            json={"platform": "youtube", "handle": "demo"},
        ).json()["id"]

    def upload(self, data=None):
        return self.http.post(
            "/videos",
            headers={**self.auth, "Content-Type": "video/mp4"},
            content=self.video if data is None else data,
        )

    def post(self, **changes):
        return self.http.post(
            "/posts",
            headers={**self.auth, "Idempotency-Key": "k"},
            json={**self.body, **changes},
        )

    def tick(self):
        return self.http.post("/mock/tick", headers=self.auth).json()

    def due(self):
        self.job = self.post().json()["id"]
        self.now += 60
        return self.job

    def comment(self, text="Код!", id="c", own=False):
        return self.http.post(
            f"/mock/posts/{self.job}/comments",
            headers=self.auth,
            json={"comment_id": id, "text": text, "own": own},
        )

    def status(self, id):
        return self.http.get("/jobs/" + id, headers=self.auth)

    def test_demo(self):
        with patch("socket.socket.connect", side_effect=AssertionError):
            res = demo.run(self.video)
        self.assertEqual(res["early"], [])
        self.assertEqual(res["post"]["state"], "done")
        self.assertEqual(res["reply"]["state"], "done")
        self.assertEqual(
            res["stats"], {"views": 120, "likes": 9, "comments": 1, "replies": 1}
        )

    def test_auth(self):
        self.assertEqual(self.http.post("/mock/tick").status_code, 401)
        self.assertEqual(
            self.http.post(
                "/clients", headers=self.auth, json={"name": "x"}
            ).status_code,
            401,
        )
        self.assertNotIn(
            self.auth["Authorization"].split()[1].encode(), self.db.read_bytes()
        )

    def test_isolation(self):
        job = self.due()
        self.auth = self.client()
        self.assertEqual(self.status(job).status_code, 404)
        self.assertEqual(self.tick(), [])
        self.assertEqual(self.comment().status_code, 404)
        self.assertEqual(
            self.http.delete(
                "/accounts/" + self.account, headers=self.auth
            ).status_code,
            404,
        )
        self.body["at"] = "2030-01-01T00:03:00Z"
        self.assertEqual(self.post().status_code, 404)
        self.body["account"] = self.connect()
        self.assertEqual(self.post().status_code, 404)
        self.upload()
        self.assertEqual(self.post().status_code, 200)

    def test_video(self):
        self.assertEqual(self.upload(b"0123ftypisom").status_code, 422)
        self.assertEqual(self.upload().json()["id"], self.body["video"])
        with patch.object(api, "MAX_BYTES", 10):
            self.assertEqual(self.upload().status_code, 413)
        self.assertEqual(
            self.http.post("/videos", headers=self.auth, content=b"xx").status_code, 415
        )

    def test_dst(self):
        def local(s):
            return instant(datetime.fromisoformat(s), "America/New_York")

        with self.assertRaises(Invalid):
            local("2030-03-10T02:15:00-05:00")
        self.assertEqual(
            local("2030-11-03T01:15:00-05:00") - local("2030-11-03T01:15:00-04:00"),
            3600,
        )
        for data in [
            {"zone": "Europe/Moscow"},
            {"zone": "../UTC"},
            {"at": "2030-01-01T00:01:00"},
            {"at": "2030-01-01T00:00:00Z"},
        ]:
            self.assertEqual(self.post(**data).status_code, 422)

    def test_replay(self):
        self.assertEqual(self.account, self.connect())
        j = self.due()
        self.assertEqual(self.post().json()["id"], j)
        self.assertEqual(self.post(caption="changed").status_code, 409)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: self.tick(), range(4)))
        self.assertEqual(sum(map(len, results)), 1)
        self.assertEqual(self.status(j).json()["attempts"], 1)

    def test_lost_ack(self):
        j = self.due()
        self.provider.lose_ack = True
        self.assertEqual(self.tick()[0]["state"], "retry")
        self.now += 29
        self.assertEqual(self.tick(), [])
        self.now += 1
        self.assertEqual(self.tick()[0]["state"], "done")
        self.assertEqual(len(self.provider.effects), 1)
        self.assertEqual(self.status(j).json()["attempts"], 2)

    def test_exhaustion(self):
        self.due()
        self.provider.failures = 3
        for step, state in [(0, "retry"), (30, "retry"), (60, "failed")]:
            self.now += step
            self.assertEqual(self.tick()[0]["state"], state)
        self.now += 3600
        self.assertEqual(self.tick(), [])

    def test_comments(self):
        self.due()
        self.assertEqual(self.comment().status_code, 409)
        self.tick()
        self.assertIsNone(self.comment("штрихкод", "a").json()["reply"])
        self.assertIsNone(self.comment("код", "b", True).json()["reply"])
        j = self.comment().json()["reply"]
        self.assertEqual(self.comment().json()["reply"], j)
        self.assertEqual(self.comment("other").status_code, 409)
        self.assertEqual(self.tick(), [{"id": j, "state": "done"}])

    def test_disconnect(self):
        job = self.due()
        self.http.delete(
            "/accounts/" + self.account, headers=self.auth
        ).raise_for_status()
        self.assertEqual(self.status(job).json()["state"], "cancelled")
        self.assertEqual(self.tick(), [])
        self.assertNotEqual(self.account, self.connect())

    def test_cancel_reply(self):
        self.due()
        self.tick()
        j = self.comment().json()["reply"]
        self.http.delete(
            "/accounts/" + self.account, headers=self.auth
        ).raise_for_status()
        self.assertEqual(self.status(j).json()["state"], "cancelled")
        self.assertEqual(self.comment().status_code, 404)

    def test_restart(self):
        job = self.due()
        with TestClient(api.build(self.db, self.admin, lambda: self.now)) as other:
            self.assertEqual(
                other.post("/mock/tick", headers=self.auth).json(),
                [{"id": job, "state": "done"}],
            )

    def test_contract(self):
        doc = self.http.app.openapi()
        validate(doc)
        self.assertEqual(doc, json.loads(Path("openapi.json").read_text()))
