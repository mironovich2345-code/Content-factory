"""Loopback-only, mock-only Social Engine."""

import os
import secrets
import time
from datetime import datetime
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from engine import MAX_BYTES, Conflict, Engine, Invalid, Missing
from provider import MockProvider


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


Name = Annotated[str, Field(min_length=1, max_length=80)]
Message = Annotated[str, Field(min_length=1, max_length=1500)]


class Client(Strict):
    name: Name


class Credentials(BaseModel):
    client_id: str
    token: str


class Account(Strict):
    platform: Literal["instagram", "youtube"]
    handle: Name


class Schedule(Strict):
    account: Name
    video: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
    caption: Message
    at: Annotated[
        str,
        Field(
            pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$"
        ),
    ]
    zone: Name
    keyword: Name
    answer: Message


class Comment(Strict):
    comment_id: Name
    text: Message
    own: bool = False


class Job(BaseModel):
    id: str
    state: Literal["scheduled", "retry", "done", "failed", "cancelled"]
    attempts: int
    remote: str | None
    zone: str | None
    due: int
    next_run: int | None
    post: str | None
    text: str


class Result(BaseModel):
    id: str
    state: str


class Reply(BaseModel):
    reply: str | None


class Metrics(BaseModel):
    views: int
    likes: int
    comments: int
    replies: int


class Identifier(BaseModel):
    id: str


Auth = Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())]


def build(path, admin, clock=time.time, provider=None):
    if (
        not admin
        or len(admin) < 32
        or not admin.isascii()
        or not admin.isprintable()
        or " " in admin
    ):
        raise ValueError("Supply a random SOCIAL_ADMIN_TOKEN of 32+ ASCII characters")
    core = Engine(path, provider or MockProvider())
    errors = {
        401: {"description": "Invalid token"},
        404: {"description": "Not found or disconnected"},
        409: {"description": "State or idempotency conflict"},
        422: {"description": "Invalid input"},
    }
    app = FastAPI(
        title="CF-V2 Social Engine • mock only",
        version="0.1.0",
        responses=errors,
        docs_url=None,
        redoc_url=None,
    )

    def tenant(auth: Auth):
        t = core.authenticate(auth.credentials)
        if not t:
            raise HTTPException(401)
        return t

    Tenant = Annotated[str, Depends(tenant)]

    async def failure(request, exc):
        status = (
            404
            if isinstance(exc, Missing)
            else 409
            if isinstance(exc, Conflict)
            else 422
        )
        return JSONResponse(
            {"detail": errors[status]["description"]}, status_code=status
        )

    for kind in (Missing, Conflict, Invalid, RequestValidationError):
        app.add_exception_handler(kind, failure)

    @app.post(
        "/clients", status_code=201, summary="Admin only. Returns a client token once"
    )
    def create(body: Client, auth: Auth, response: Response) -> Credentials:
        if not secrets.compare_digest(auth.credentials.encode(), admin.encode()):
            raise HTTPException(401)
        response.headers["Cache-Control"] = "no-store"
        return core.create(body.name)

    @app.post("/accounts", summary="Connect a synthetic account")
    def connect(body: Account, t: Tenant) -> Identifier:
        return Identifier(id=core.connect(t, body.platform, body.handle))

    @app.delete(
        "/accounts/{account}",
        status_code=204,
        summary="Disconnect and cancel pending work",
    )
    def disconnect(account: str, t: Tenant):
        core.disconnect(t, account)

    @app.post(
        "/videos",
        responses={
            413: {"description": "Over 32 MiB"},
            415: {"description": "Expected video/mp4"},
        },
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    "video/mp4": {"schema": {"type": "string", "format": "binary"}}
                },
            }
        },
    )
    async def ingest(request: Request, t: Tenant) -> Identifier:
        if request.headers.get("content-type", "").split(";")[0].lower() != "video/mp4":
            raise HTTPException(415)
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_BYTES:
                raise HTTPException(413)
            data.extend(chunk)
        return Identifier(id=await run_in_threadpool(core.ingest, t, bytes(data)))

    @app.post("/posts", summary="Schedule a post with UTC offset and IANA time zone")
    def schedule(
        body: Schedule,
        t: Tenant,
        key: Annotated[
            str, Header(alias="Idempotency-Key", pattern=r"^[a-zA-Z0-9_.:-]{1,100}$")
        ],
    ) -> Identifier:
        try:
            at = datetime.fromisoformat(body.at)
        except ValueError as e:
            raise Invalid() from e
        return Identifier(
            id=core.schedule(
                t, key, int(clock()), at=at, **body.model_dump(exclude={"at"})
            )
        )

    @app.get("/jobs/{job}")
    def status(job: str, t: Tenant) -> Job:
        row = core.status(t, job)
        if row["state"] not in ("scheduled", "retry"):
            row["next_run"] = None
        return Job(**row)

    @app.post("/mock/tick", summary="Run up to 25 due jobs of the authenticated client")
    def tick(t: Tenant) -> list[Result]:
        return core.tick(t, int(clock()))

    @app.post(
        "/mock/posts/{post}/comments",
        summary="Inject a normalized local comment, not a Zernio webhook",
    )
    def event(post: str, body: Comment, t: Tenant) -> Reply:
        return Reply(reply=core.comment(t, post, int(clock()), **body.model_dump()))

    @app.get("/posts/{post}/metrics")
    def stats(post: str, t: Tenant) -> Metrics:
        return Metrics(**core.stats(t, post))

    return app


def factory():
    return build(
        os.getenv("SOCIAL_DB", ".state/social.sqlite"), os.environ["SOCIAL_ADMIN_TOKEN"]
    )
