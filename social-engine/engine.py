import hashlib
import json
import re
import secrets
import sqlite3
import subprocess
import tempfile
import unicodedata
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from provider import Permanent, Retryable, ZernioPort

MAX_BYTES = 32 * 1024 * 1024


class Invalid(ValueError):
    pass


class Missing(Exception):
    pass


class Conflict(Exception):
    pass


def uid():
    return secrets.token_hex(16)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def fingerprint(data):
    return digest(json.dumps(data, sort_keys=True, ensure_ascii=False).encode())


def normalize(s):
    return unicodedata.normalize("NFKC", s).casefold()


def instant(stamp: datetime, zone: str):
    try:
        if stamp.tzinfo is None or stamp.microsecond:
            raise Invalid()
        # Round trip via UTC rejects DST gaps and inconsistent offsets.
        local = stamp.astimezone(UTC).astimezone(ZoneInfo(zone))
        if local.utcoffset() != stamp.utcoffset():
            raise Invalid()
        return int(stamp.timestamp())
    except (ZoneInfoNotFoundError, ValueError, OverflowError, OSError) as e:
        raise Invalid() from e


def validate_mp4(data):
    if (
        len(data) > MAX_BYTES
        or data[4:8] != b"ftyp"
        or data[8:12] not in (b"isom", b"iso2", b"mp41", b"mp42", b"avc1")
    ):
        raise Invalid()
    try:
        with tempfile.TemporaryFile() as source:
            source.write(data)
            source.seek(0)
            result = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "fd",
                    "-f",
                    "mov",
                    "-count_packets",
                    "-show_entries",
                    "stream=codec_type,codec_name,width,height,nb_read_packets:stream_disposition=attached_pic",
                    "-of",
                    "json",
                    "fd:",
                ],
                stdin=source,
                capture_output=True,
                timeout=10,
                check=True,
            )
        streams = json.loads(result.stdout)["streams"]
        video = [
            v
            for v in streams
            if v["codec_type"] == "video" and not v["disposition"]["attached_pic"]
        ]
        if result.stderr or len(video) != 1:
            raise Invalid()
        v = video[0]
        if (
            v["codec_name"] != "h264"
            or int(v["nb_read_packets"]) < 1
            or not (0 < v["width"] <= 4096 and 0 < v["height"] <= 4096)
        ):
            raise Invalid()
    except (subprocess.SubprocessError, ValueError, KeyError, TypeError) as e:
        raise Invalid() from e


class Engine:
    def __init__(self, path, provider: ZernioPort):
        self.path = Path(path)
        self.provider = provider
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.db() as db:
            db.executescript(Path(__file__).with_name("schema.sql").read_text())

    @contextmanager
    def db(self, write=False):
        db = sqlite3.connect(self.path, timeout=10)
        try:
            db.row_factory = sqlite3.Row
            db.execute("pragma foreign_keys=on")
            if write:
                db.execute("BEGIN IMMEDIATE")
            with db:
                yield db
        finally:
            db.close()

    def create(self, name):
        tenant, token = uid(), secrets.token_urlsafe(32)
        with self.db(True) as db:
            db.execute(
                "insert into clients values(?,?,?)",
                (tenant, name, digest(token.encode())),
            )
        return {"client_id": tenant, "token": token}

    def authenticate(self, token):
        with self.db() as db:
            row = db.execute(
                "select id from clients where digest=?", (digest(token.encode()),)
            ).fetchone()
            return row[0] if row else None

    def connect(self, t, platform, handle):
        with self.db(True) as db:
            row = db.execute(
                "select id from accounts where tenant=? and platform=? and handle=? and active=1",
                (t, platform, handle),
            ).fetchone()
            if row:
                return row[0]
            a = uid()
            remote = self.provider.connect(t, platform, handle, a)
            db.execute(
                "insert into accounts(tenant,id,platform,handle,remote) values(?,?,?,?,?)",
                (t, a, platform, handle, remote),
            )
            return a

    @staticmethod
    def account(db, t, a):
        row = db.execute(
            "select remote from accounts where tenant=? and id=? and active=1", (t, a)
        ).fetchone()
        if not row:
            raise Missing()
        return row[0]

    def disconnect(self, t, a):
        with self.db(True) as db:
            remote = self.account(db, t, a)
            self.provider.disconnect(t, remote, "disconnect-" + a)
            db.execute("update accounts set active=0 where tenant=? and id=?", (t, a))
            db.execute(
                "update jobs set state='cancelled' where tenant=? and account=? and state in ('scheduled','retry')",
                (t, a),
            )

    def ingest(self, t, data):
        validate_mp4(data)
        v = digest(data)
        with self.db(True) as db:
            db.execute("insert or ignore into videos values(?,?,?)", (t, v, data))
        return v

    def schedule(self, t, key, now, account, video, caption, at, zone, keyword, answer):
        due = instant(at, zone)
        rule = normalize(keyword)
        if not re.fullmatch(r"\w{1,64}", rule):
            raise Invalid()
        signature = fingerprint([account, video, caption, due, zone, rule, answer])
        with self.db(True) as db:
            old = db.execute(
                "select id,fingerprint from jobs where tenant=? and idem=?",
                (t, "post:" + key),
            ).fetchone()
            if old:
                if old["fingerprint"] != signature:
                    raise Conflict()
                return old["id"]
            if due <= now:
                raise Invalid()
            self.account(db, t, account)
            if not db.execute(
                "select 1 from videos where tenant=? and id=?", (t, video)
            ).fetchone():
                raise Missing()
            job = uid()
            db.execute(
                """insert into jobs(tenant,id,account,video,text,keyword,answer,idem,fingerprint,zone,due,next_run,state)
                values(?,?,?,?,?,?,?,?,?,?,?,?,'scheduled')""",
                (
                    t,
                    job,
                    account,
                    video,
                    caption,
                    rule,
                    answer,
                    "post:" + key,
                    signature,
                    zone,
                    due,
                    due,
                ),
            )
            return job

    def tick(self, t, now):
        # The mock is local and synchronous. Bound work per tick and serialize claims.
        processed = []
        for _ in range(25):
            with self.db(True) as db:
                job = db.execute(
                    """select * from jobs where tenant=? and state in ('scheduled','retry')
                    and next_run<=? order by next_run,id limit 1""",
                    (t, now),
                ).fetchone()
                if not job:
                    break
                j = job["id"]
                account = self.account(db, t, job["account"])
                attempt = job["attempts"] + 1
                state, remote, next_run = "done", None, now
                try:
                    if job["post"]:
                        parent = self.published(db, t, job["post"])
                        remote = self.provider.reply(
                            t, account, parent["remote"], job["source"], job["text"], j
                        )
                    else:
                        blob = db.execute(
                            "select data from videos where tenant=? and id=?",
                            (t, job["video"]),
                        ).fetchone()[0]
                        remote = self.provider.publish(t, account, blob, job["text"], j)
                except Retryable:
                    state = "retry" if attempt < 3 else "failed"
                    next_run = now + 30 * 2 ** (attempt - 1)
                except Permanent:
                    state = "failed"
                db.execute(
                    "update jobs set state=?,attempts=?,remote=?,next_run=? where tenant=? and id=?",
                    (state, attempt, remote, next_run, t, j),
                )
                processed.append({"id": j, "state": state})
        return processed

    @staticmethod
    def published(db, t, post):
        row = db.execute(
            "select * from jobs where tenant=? and id=? and video is not null",
            (t, post),
        ).fetchone()
        if not row:
            raise Missing()
        if row["state"] != "done":
            raise Conflict()
        return row

    def comment(self, t, post, now, comment_id, text, own):
        signature = fingerprint([text, own])
        with self.db(True) as db:
            p = self.published(db, t, post)
            self.account(db, t, p["account"])
            old = db.execute(
                "select * from events where tenant=? and post=? and source=?",
                (t, post, comment_id),
            ).fetchone()
            if old:
                if old["fingerprint"] != signature:
                    raise Conflict()
                return old["reply"]
            reply = None
            if not own and p["keyword"] in re.findall(r"\w+", normalize(text)):
                reply = uid()
                db.execute(
                    """insert into jobs(tenant,id,account,post,source,text,idem,fingerprint,due,next_run,state)
                 values(?,?,?,?,?,?,?,?,?,?,'scheduled')""",
                    (
                        t,
                        reply,
                        p["account"],
                        post,
                        comment_id,
                        p["answer"],
                        "reply:" + post + ":" + comment_id,
                        signature,
                        now,
                        now,
                    ),
                )
            db.execute(
                "insert into events values(?,?,?,?,?)",
                (t, post, comment_id, signature, reply),
            )
            return reply

    def status(self, t, j):
        with self.db() as db:
            row = db.execute(
                "select id,state,attempts,remote,zone,due,next_run,post,text from jobs where tenant=? and id=?",
                (t, j),
            ).fetchone()
            if not row:
                raise Missing()
            return dict(row)

    def stats(self, t, post):
        with self.db() as db:
            p = self.published(db, t, post)
            remote = self.account(db, t, p["account"])
            counts = db.execute(
                """select count(*) as comments,count(j.remote) as replies from events e
                left join jobs j on j.tenant=e.tenant and j.id=e.reply where e.tenant=? and e.post=?""",
                (t, post),
            ).fetchone()
            return dict(**self.provider.metrics(t, remote, p["remote"]), **counts)
