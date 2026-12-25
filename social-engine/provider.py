"""Internal port. IDs and metrics here are normalized CF values, not Zernio payloads."""

from dataclasses import dataclass, field
from typing import Protocol


class Retryable(Exception):
    """Only a confirmed no-op, or a request safe to replay with the same key."""


class Permanent(Exception):
    pass


class ZernioPort(Protocol):
    def connect(self, tenant: str, platform: str, handle: str, key: str) -> str: ...
    def disconnect(self, tenant: str, account: str, key: str) -> None: ...
    def publish(
        self, tenant: str, account: str, video: bytes, caption: str, key: str
    ) -> str: ...
    def reply(
        self, tenant: str, account: str, post: str, comment: str, text: str, key: str
    ) -> str: ...
    def metrics(self, tenant: str, account: str, post: str) -> dict[str, int]: ...


@dataclass
class MockProvider:
    failures: int = 0
    lose_ack: bool = False
    effects: dict = field(default_factory=dict)

    def connect(self, tenant, platform, handle, key):
        return "mock-account-" + key

    def disconnect(self, tenant, account, key):
        pass

    def _perform(self, tenant, key, kind):
        if self.failures:
            self.failures -= 1
            raise Retryable()
        result = self.effects.setdefault((tenant, key), "mock-" + kind + "-" + key)
        if self.lose_ack:
            self.lose_ack = False
            raise Retryable()
        return result

    def publish(self, tenant, account, video, caption, key):
        if not video:
            raise Permanent()
        return self._perform(tenant, key, "post")

    def reply(self, tenant, account, post, comment, text, key):
        return self._perform(tenant, key, "reply")

    def metrics(self, tenant, account, post):
        return {"views": 120, "likes": 9}
