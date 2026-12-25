import json
import secrets
import tempfile
from pathlib import Path

from api import build


def schema():
    with tempfile.TemporaryDirectory() as temp:
        return build(Path(temp) / "schema.sqlite", secrets.token_urlsafe(32)).openapi()


if __name__ == "__main__":
    Path(__file__).with_name("openapi.json").write_text(
        json.dumps(schema(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    )
