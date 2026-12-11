import asyncio
import base64
import binascii
import ctypes
import gc
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sys
import time
from collections import OrderedDict, deque
from pathlib import Path
from typing import Any, Optional

MEME_WEB_DIR = Path(__file__).parent.resolve()

# Determine config path (same logic as meme_generator.dirs)
if sys.platform.startswith("win"):
    _config_dir = Path(os.environ.get("APPDATA", "")) / "meme_generator"
elif sys.platform == "darwin":
    _config_dir = Path.home() / "Library" / "Application Support" / "meme_generator"
else:
    _config_dir = (
        Path(os.environ.get("XDG_CONFIG_HOME", str(Path.home() / ".config")))
        / "meme_generator"
    )

_config_dir.mkdir(parents=True, exist_ok=True)
_config_file = _config_dir / "config.toml"

AUTH_USERNAME = os.environ.get("MEME_WEB_USERNAME", "nini")
AUTH_PASSWORD = os.environ.get("MEME_WEB_PASSWORD", "nini")
MEME_WEB_ENV = os.environ.get("MEME_WEB_ENV", "development").lower()
SESSION_COOKIE_NAME = "meme_web_session"
SESSION_MAX_AGE = 3 * 24 * 60 * 60
SESSION_COOKIE_SECURE = MEME_WEB_ENV == "production" or os.environ.get(
    "MEME_WEB_COOKIE_SECURE", ""
).lower() in {"1", "true", "yes"}
MAX_REQUEST_BYTES = int(os.environ.get("MEME_WEB_MAX_REQUEST_BYTES", 20 * 1024 * 1024))
MAX_GENERATION_CONCURRENCY = max(
    1, int(os.environ.get("MEME_WEB_MAX_GENERATION_CONCURRENCY", "2"))
)
MAX_PREVIEW_CONCURRENCY = max(
    1, int(os.environ.get("MEME_WEB_MAX_PREVIEW_CONCURRENCY", "2"))
)
GENERATION_QUEUE_TIMEOUT = max(
    1.0, float(os.environ.get("MEME_WEB_GENERATION_QUEUE_TIMEOUT", "30"))
)
PREVIEW_QUEUE_TIMEOUT = max(
    1.0, float(os.environ.get("MEME_WEB_PREVIEW_QUEUE_TIMEOUT", "20"))
)
PREVIEW_CACHE_DIR = Path(
    os.environ.get("MEME_WEB_PREVIEW_CACHE_DIR", str(_config_dir / "preview_cache"))
)
PREVIEW_CACHE_MAX_BYTES = max(
    16 * 1024 * 1024,
    int(os.environ.get("MEME_WEB_PREVIEW_CACHE_MAX_BYTES", str(256 * 1024 * 1024))),
)
GC_EVERY_N_GENERATIONS = max(
    1, int(os.environ.get("MEME_WEB_GC_EVERY_N_GENERATIONS", "4"))
)
logger = logging.getLogger("meme_web")


def _load_session_secret() -> str:
    configured_secret = os.environ.get("MEME_WEB_SESSION_SECRET")
    if configured_secret:
        return configured_secret

    secret_file = _config_dir / "web_session_secret"
    try:
        secret = secret_file.read_text(encoding="utf-8").strip()
        if secret:
            return secret
    except OSError:
        pass

    secret = secrets.token_urlsafe(32)
    try:
        secret_file.write_text(secret, encoding="utf-8")
        if not sys.platform.startswith("win"):
            secret_file.chmod(0o600)
    except OSError:
        # A process-local secret still protects the running instance when the
        # configuration directory is read-only.
        pass
    return secret


SESSION_SECRET = _load_session_secret()
PUBLIC_MEME_INFO_PATH = re.compile(r"^/memes/([^/]+)/info$")
PUBLIC_PREVIEW_PATH = re.compile(r"^/memes/([^/]+)/preview$")
GENERATION_PATH = re.compile(r"^/memes/([^/]+)/$")

_LIBC = None
if sys.platform.startswith("linux"):
    try:
        _LIBC = ctypes.CDLL("libc.so.6")
        _LIBC.malloc_trim.argtypes = [ctypes.c_size_t]
        _LIBC.malloc_trim.restype = ctypes.c_int
    except OSError:
        _LIBC = None


def _trim_process_memory() -> None:
    """Reclaim freed PIL/Cairo/Skia buffers and return arenas to the OS."""
    gc.collect()
    if _LIBC is not None:
        try:
            _LIBC.malloc_trim(0)
        except OSError:
            pass

# Write config.toml BEFORE importing meme_generator (it loads at import time)
meme_dirs = []
for d in ["builtin", "contrib", "crazy_emoji", "meme_emoji", "tudou_meme"]:
    p = MEME_WEB_DIR / "memes" / d
    if p.exists():
        meme_dirs.append(str(p))

import toml

try:
    config_data = toml.load(_config_file)
except (OSError, toml.TomlDecodeError):
    config_data = {}

meme_config_data = config_data.setdefault("meme", {})
meme_config_data["load_builtin_memes"] = False
meme_config_data["meme_dirs"] = meme_dirs
meme_config_data.setdefault("meme_disabled_list", [])
serialized_config = toml.dumps(config_data)
try:
    existing_config = _config_file.read_text(encoding="utf-8")
except OSError:
    existing_config = ""
if existing_config != serialized_config:
    _config_file.write_text(serialized_config, encoding="utf-8")

# Now import meme_generator — triggers meme loading from config
from meme_generator import config as meme_config, get_memes
from meme_generator.app import app as core_app, register_routers
from meme_generator.log import LOGGING_CONFIG, setup_logger

from fastapi import Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

WEBAPP_DIR = MEME_WEB_DIR / "webapp"
MAX_SEARCH_LENGTH = 100
LIST_CACHE_MAX_ITEMS = 256
INFO_CACHE_MAX_ITEMS = 256
LOGIN_FAILURES_MAX_CLIENTS = 512
_list_cache: OrderedDict[tuple[str, str, int, int], dict[str, Any]] = OrderedDict()
_info_cache: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
_login_failures: dict[str, deque[float]] = {}
_generation_semaphore = asyncio.Semaphore(MAX_GENERATION_CONCURRENCY)
_preview_semaphore = asyncio.Semaphore(MAX_PREVIEW_CONCURRENCY)
_preview_locks: dict[str, asyncio.Lock] = {}
_preview_cache_index: dict[str, tuple[Path, str]] = {}
_preview_cache_bytes = 0
_gen_since_gc = 0

_MIME_TO_EXT = {
    "image/png": ".png",
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}
_EXT_TO_MIME = {ext: mime for mime, ext in _MIME_TO_EXT.items()}


def _build_meme_index() -> tuple[dict[str, Any], ...]:
    """Build a small immutable index so list/search requests do no registry work."""
    index = []
    for meme in get_memes():
        keywords = tuple(meme.keywords)
        min_images = meme.params_type.min_images
        max_images = meme.params_type.max_images
        min_texts = meme.params_type.min_texts
        max_texts = meme.params_type.max_texts
        if max_images > 0 and max_texts > 0:
            kind = "both"
        elif max_images > 0:
            kind = "image"
        elif max_texts > 0:
            kind = "text"
        else:
            kind = "other"
        payload = {
            "key": meme.key,
            "keywords": keywords,
            "min_images": min_images,
            "max_images": max_images,
            "min_texts": min_texts,
            "max_texts": max_texts,
            "kind": kind,
        }
        index.append(
            {
                "key": meme.key,
                "kind": kind,
                "search_text": " ".join((meme.key, *keywords)).casefold(),
                "payload": payload,
            }
        )
    return tuple(index)


MEME_INDEX = _build_meme_index()
MEME_KEYS = frozenset(item["key"] for item in MEME_INDEX)
MEME_INDEX_ETAG = '"meme-index-' + hashlib.sha256(
    "\n".join(item["key"] for item in MEME_INDEX).encode("utf-8")
).hexdigest()[:16] + '"'
STARTED_AT = time.time()
_request_metrics: dict[str, dict[str, float]] = {}


def _preview_cache_stem(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]


def _init_preview_cache() -> None:
    global _preview_cache_bytes
    try:
        PREVIEW_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return

    stem_to_key = {_preview_cache_stem(key): key for key in MEME_KEYS}
    total_bytes = 0
    try:
        for entry in PREVIEW_CACHE_DIR.iterdir():
            if not entry.is_file():
                continue
            ext = entry.suffix.lower()
            mime = _EXT_TO_MIME.get(ext)
            key = stem_to_key.get(entry.stem)
            if mime and key:
                try:
                    total_bytes += entry.stat().st_size
                    _preview_cache_index[key] = (entry, mime)
                except OSError:
                    continue
    except OSError:
        return
    _preview_cache_bytes = total_bytes


def _write_preview_cache(key: str, data: bytes, media_type: str) -> None:
    global _preview_cache_bytes
    mime = media_type.split(";", 1)[0].strip().lower()
    ext = _MIME_TO_EXT.get(mime)
    if not ext or not data:
        return
    if _preview_cache_bytes + len(data) > PREVIEW_CACHE_MAX_BYTES:
        return
    try:
        PREVIEW_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        target = PREVIEW_CACHE_DIR / f"{_preview_cache_stem(key)}{ext}"
        tmp_path = PREVIEW_CACHE_DIR / f".{target.name}.{secrets.token_hex(4)}.tmp"
        tmp_path.write_bytes(data)
        os.replace(tmp_path, target)
        _preview_cache_index[key] = (target, mime)
        _preview_cache_bytes += len(data)
    except OSError:
        return


async def _read_response_body(response: Response) -> bytes:
    if hasattr(response, "body") and response.body is not None:
        return bytes(response.body)
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk)
    return b"".join(chunks)


def _metric_bucket(method: str, path: str) -> str:
    if path in {"/", "/login", "/health", "/memes/list", "/auth/login", "/auth/logout", "/auth/me"}:
        return f"{method} {path}"
    if path.startswith("/static/"):
        return f"{method} /static/*"
    if PUBLIC_PREVIEW_PATH.fullmatch(path):
        return f"{method} /memes/{{key}}/preview"
    if PUBLIC_MEME_INFO_PATH.fullmatch(path):
        return f"{method} /memes/{{key}}/info"
    if GENERATION_PATH.fullmatch(path):
        return f"{method} /memes/{{key}}/"
    return f"{method} other"


def _maybe_trim_memory(elapsed_ms: float) -> None:
    global _gen_since_gc
    _gen_since_gc += 1
    if _gen_since_gc >= GC_EVERY_N_GENERATIONS or elapsed_ms > 500:
        _gen_since_gc = 0
        _trim_process_memory()


class SelectiveGZipMiddleware:
    """Compress JSON/HTML/CSS/JS responses while skipping binary meme images."""

    def __init__(self, app_asgi, minimum_size: int = 500) -> None:
        self.app = app_asgi
        self.gzip = GZipMiddleware(app_asgi, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            path = scope.get("path", "")
            method = scope.get("method", "GET")
            if (
                PUBLIC_PREVIEW_PATH.fullmatch(path)
                or (method == "POST" and GENERATION_PATH.fullmatch(path))
            ):
                await self.app(scope, receive, send)
                return
            await self.gzip(scope, receive, send)
            return
        await self.app(scope, receive, send)


def _request_etag(request: Request) -> str:
    """Return an ETag scoped to the immutable index and requested resource."""
    scope = request.url.path
    if request.url.path == "/memes/list":
        scope += "?" + request.url.query
    elif PUBLIC_MEME_INFO_PATH.fullmatch(request.url.path):
        scope += "?" + request.url.query
    elif PUBLIC_PREVIEW_PATH.fullmatch(request.url.path):
        scope += "?" + request.url.query
    digest = hashlib.sha256(f"{MEME_INDEX_ETAG}:{scope}".encode("utf-8")).hexdigest()[:16]
    return f'"meme-{digest}"'

# Use the core FastAPI app and add our customizations to it
app = core_app

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.environ.get("MEME_WEB_CORS_ORIGINS", "").split(",")
        if origin.strip()
    ],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)


def _urlsafe_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _urlsafe_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def _create_session_token() -> str:
    payload = json.dumps(
        {
            "sub": AUTH_USERNAME,
            "exp": int(time.time()) + SESSION_MAX_AGE,
        },
        separators=(",", ":"),
    ).encode("utf-8")
    encoded_payload = _urlsafe_encode(payload)
    signature = hmac.new(
        SESSION_SECRET.encode("utf-8"),
        encoded_payload.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{encoded_payload}.{_urlsafe_encode(signature)}"


def _get_session_user(request: Request) -> Optional[str]:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    try:
        encoded_payload, encoded_signature = token.split(".", 1)
        expected_signature = hmac.new(
            SESSION_SECRET.encode("utf-8"),
            encoded_payload.encode("ascii"),
            hashlib.sha256,
        ).digest()
        actual_signature = _urlsafe_decode(encoded_signature)
        if not hmac.compare_digest(actual_signature, expected_signature):
            return None
        payload = json.loads(_urlsafe_decode(encoded_payload))
        if payload.get("sub") != AUTH_USERNAME:
            return None
        if int(payload.get("exp", 0)) <= int(time.time()):
            return None
        return payload["sub"]
    except (
        ValueError,
        TypeError,
        KeyError,
        json.JSONDecodeError,
        UnicodeError,
        binascii.Error,
    ):
        return None


@app.middleware("http")
async def require_login(request: Request, call_next):
    started = time.perf_counter()
    path = request.url.path
    public_path = path in {
        "/",
        "/login",
        "/favicon.ico",
        "/auth/login",
        "/auth/logout",
        "/auth/me",
        "/health",
    }
    public_asset = path.startswith("/static/")
    preview_match = (
        PUBLIC_PREVIEW_PATH.fullmatch(path) if request.method == "GET" else None
    )
    info_match = (
        PUBLIC_MEME_INFO_PATH.fullmatch(path) if request.method == "GET" else None
    )
    public_preview = preview_match is not None
    public_meme_list = request.method == "GET" and path == "/memes/list"
    public_meme_info = info_match is not None
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            request_size = int(content_length)
        except ValueError:
            request_size = 0
        if request_size > MAX_REQUEST_BYTES:
            return JSONResponse(
                status_code=413,
                content={"detail": "上传内容超过大小限制"},
                headers={"Cache-Control": "no-store"},
            )

    if not (
        public_path
        or public_asset
        or public_preview
        or public_meme_list
        or public_meme_info
        or _get_session_user(request)
    ):
        return JSONResponse(
            status_code=401,
            content={"detail": "请先登录"},
            headers={"Cache-Control": "no-store"},
        )

    cacheable_get = public_meme_list or public_meme_info or public_preview
    request_etag = _request_etag(request) if cacheable_get else None
    if public_preview:
        cache_control = "public, max-age=86400, stale-while-revalidate=604800"
    elif public_meme_info:
        cache_control = "public, max-age=300, stale-while-revalidate=3600"
    elif public_meme_list:
        cache_control = "public, max-age=60, stale-while-revalidate=300"
    elif public_asset:
        cache_control = "public, max-age=3600"
    else:
        cache_control = "no-store"

    if request_etag and request.headers.get("if-none-match") == request_etag:
        return Response(
            status_code=304,
            headers={
                "ETag": request_etag,
                "Cache-Control": cache_control,
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "SAMEORIGIN",
                "Referrer-Policy": "same-origin",
            },
        )

    is_generation = (
        request.method == "POST" and GENERATION_PATH.fullmatch(path) is not None
    )
    rendered_image = False

    if public_meme_info and info_match:
        meme_key = info_match.group(1)
        cached_info = _info_cache.get(meme_key)
        if cached_info is not None:
            _info_cache.move_to_end(meme_key)
            response = Response(
                content=cached_info[0], status_code=200, media_type=cached_info[1]
            )
        else:
            response = await call_next(request)
            if response.status_code == 200 and meme_key in MEME_KEYS:
                body = await _read_response_body(response)
                media_type = response.headers.get("content-type", "application/json")
                if len(_info_cache) >= INFO_CACHE_MAX_ITEMS:
                    _info_cache.popitem(last=False)
                _info_cache[meme_key] = (body, media_type)
                response = Response(
                    content=body, status_code=200, media_type=media_type
                )
    elif public_preview and preview_match:
        meme_key = preview_match.group(1)
        cached_preview = _preview_cache_index.get(meme_key)
        if cached_preview and cached_preview[0].exists():
            response = FileResponse(str(cached_preview[0]), media_type=cached_preview[1])
        elif meme_key in MEME_KEYS:
            key_lock = _preview_locks.setdefault(meme_key, asyncio.Lock())
            async with key_lock:
                cached_preview = _preview_cache_index.get(meme_key)
                if cached_preview and cached_preview[0].exists():
                    response = FileResponse(
                        str(cached_preview[0]), media_type=cached_preview[1]
                    )
                else:
                    try:
                        await asyncio.wait_for(
                            _preview_semaphore.acquire(), timeout=PREVIEW_QUEUE_TIMEOUT
                        )
                    except asyncio.TimeoutError:
                        return JSONResponse(
                            status_code=503,
                            content={"detail": "预览生成繁忙，请稍后重试"},
                            headers={"Retry-After": "2", "Cache-Control": "no-store"},
                        )
                    try:
                        response = await call_next(request)
                        rendered_image = True
                        if response.status_code == 200:
                            body = await _read_response_body(response)
                            media_type = response.headers.get(
                                "content-type", "image/png"
                            )
                            _write_preview_cache(meme_key, body, media_type)
                            response = Response(
                                content=body, status_code=200, media_type=media_type
                            )
                    finally:
                        _preview_semaphore.release()
            if not key_lock.locked():
                _preview_locks.pop(meme_key, None)
        else:
            response = await call_next(request)
    elif is_generation:
        try:
            await asyncio.wait_for(
                _generation_semaphore.acquire(), timeout=GENERATION_QUEUE_TIMEOUT
            )
        except asyncio.TimeoutError:
            return JSONResponse(
                status_code=429,
                content={"detail": "生成任务较多，请稍后重试"},
                headers={"Retry-After": "5", "Cache-Control": "no-store"},
            )
        try:
            response = await call_next(request)
            rendered_image = True
        finally:
            _generation_semaphore.release()
    else:
        response = await call_next(request)

    elapsed_ms = (time.perf_counter() - started) * 1000
    if rendered_image:
        _maybe_trim_memory(elapsed_ms)

    bucket = _metric_bucket(request.method, path)
    metric = _request_metrics.setdefault(
        bucket, {"count": 0, "errors": 0, "total_ms": 0, "max_ms": 0}
    )
    metric["count"] += 1
    metric["total_ms"] += elapsed_ms
    metric["max_ms"] = max(metric["max_ms"], elapsed_ms)
    if response.status_code >= 500:
        metric["errors"] += 1
    response.headers["X-Response-Time-Ms"] = f"{elapsed_ms:.1f}"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "same-origin"
    if request_etag and response.status_code == 200:
        response.headers["ETag"] = request_etag
    if response.status_code == 200 or public_asset:
        response.headers["Cache-Control"] = cache_control
    else:
        response.headers["Cache-Control"] = "no-store"
    if elapsed_ms > 1000:
        logger.warning("slow request path=%s status=%s duration_ms=%.1f", path, response.status_code, elapsed_ms)
    return response


app.add_middleware(SelectiveGZipMiddleware, minimum_size=500)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


@app.get("/", response_class=HTMLResponse)
async def root(request: Request):
    if not _get_session_user(request):
        return RedirectResponse(url="/login", status_code=302)
    return FileResponse(str(WEBAPP_DIR / "index.html"))


@app.get("/login", response_class=HTMLResponse)
async def login_page(request: Request):
    if _get_session_user(request):
        return RedirectResponse(url="/", status_code=302)
    return FileResponse(str(WEBAPP_DIR / "login.html"))


@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)


@app.post("/auth/login")
async def login(request: Request, credentials: LoginRequest):
    client_key = request.client.host if request.client else "unknown"
    now = time.time()
    if len(_login_failures) > LOGIN_FAILURES_MAX_CLIENTS:
        expired_keys = [
            key
            for key, queue in _login_failures.items()
            if not queue or now - queue[-1] > 60
        ]
        for key in expired_keys:
            _login_failures.pop(key, None)
        while len(_login_failures) > LOGIN_FAILURES_MAX_CLIENTS:
            _login_failures.pop(next(iter(_login_failures)))
    failures = _login_failures.setdefault(client_key, deque())
    while failures and now - failures[0] > 60:
        failures.popleft()
    if len(failures) >= 10:
        return JSONResponse(
            status_code=429,
            content={"detail": "登录尝试过于频繁，请稍后重试"},
            headers={"Retry-After": "60", "Cache-Control": "no-store"},
        )
    username_matches = secrets.compare_digest(credentials.username, AUTH_USERNAME)
    password_matches = secrets.compare_digest(credentials.password, AUTH_PASSWORD)
    if not (username_matches and password_matches):
        failures.append(now)
        return JSONResponse(status_code=401, content={"detail": "账号或密码错误"})
    _login_failures.pop(client_key, None)

    response = JSONResponse({"authenticated": True})
    response.set_cookie(
        SESSION_COOKIE_NAME,
        _create_session_token(),
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=SESSION_COOKIE_SECURE,
        path="/",
    )
    return response


@app.get("/auth/me")
async def auth_me(request: Request):
    user = _get_session_user(request)
    if not user:
        return JSONResponse(status_code=401, content={"authenticated": False})
    return {"authenticated": True}


@app.post("/auth/logout")
async def logout():
    response = JSONResponse({"authenticated": False})
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return response


@app.get("/health", include_in_schema=False)
async def health():
    return {
        "status": "ok",
        "memes_loaded": len(MEME_INDEX),
        "cached_previews": len(_preview_cache_index),
        "uptime_seconds": round(time.time() - STARTED_AT, 1),
        "requests": sum(int(item["count"]) for item in _request_metrics.values()),
    }


@app.get("/memes/list")
async def list_memes(
    search: str = Query("", max_length=MAX_SEARCH_LENGTH, description="搜索关键词"),
    kind: str = Query("", max_length=16, description="类型筛选: image/text/both"),
    page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=100),
):
    q = search.casefold().strip()
    normalized_kind = kind.casefold().strip()
    if normalized_kind not in {"", "image", "text", "both"}:
        normalized_kind = ""
    cache_key = (q, normalized_kind, page, page_size)
    cached = _list_cache.get(cache_key)
    if cached is not None:
        _list_cache.move_to_end(cache_key)
        return cached

    memes = [
        item["payload"]
        for item in MEME_INDEX
        if (not normalized_kind or item["kind"] == normalized_kind)
        and (not q or q in item["search_text"])
    ]
    total = len(memes)
    start = (page - 1) * page_size
    items = memes[start : start + page_size]

    result = {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": items,
    }
    if len(_list_cache) >= LIST_CACHE_MAX_ITEMS:
        _list_cache.popitem(last=False)
    _list_cache[cache_key] = result
    return result


def init():
    setup_logger()
    if AUTH_USERNAME == "nini" or AUTH_PASSWORD == "nini":
        message = "默认登录凭据仍在使用，请设置 MEME_WEB_USERNAME 和 MEME_WEB_PASSWORD"
        if MEME_WEB_ENV == "production":
            raise RuntimeError(message)
        logger.warning(message)
    _init_preview_cache()
    register_routers()
    app.mount("/static", StaticFiles(directory=str(WEBAPP_DIR)), name="static")

    meme_count = len(MEME_INDEX)
    logger.info("loaded_memes=%s cached_previews=%s", meme_count, len(_preview_cache_index))
    logger.info("web_ui=http://%s:%s/", meme_config.server.host, meme_config.server.port)


init()

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=meme_config.server.host,
        port=meme_config.server.port,
        log_config=LOGGING_CONFIG,
        reload=False,
    )
