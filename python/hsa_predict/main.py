"""Application FastAPI — à lancer sur 127.0.0.1 uniquement (jamais exposée publiquement) :

    uvicorn hsa_predict.main:app --host 127.0.0.1 --port 8000
"""
import asyncio
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from . import config
from .api import Api

api = Api()


async def _maintenance_loop():
    ticks = 0
    while True:
        try:
            await run_in_threadpool(api.db.purge)          # suppression > 90 jours
            if ticks % 24 == 0:
                await run_in_threadpool(api.db.backup)     # sauvegarde SQLite quotidienne
        except Exception as e:  # la maintenance ne doit jamais faire tomber l'API
            print("maintenance error:", type(e).__name__, flush=True)
        ticks += 1
        await asyncio.sleep(3600)


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(_maintenance_loop())
    yield
    task.cancel()


app = FastAPI(title="HSA PREDICT engine", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.api_route("/{full_path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def dispatch(full_path: str, request: Request):
    body = None
    raw = await request.body()
    if raw:
        try:
            body = json.loads(raw)
        except ValueError:
            return JSONResponse({"ok": False, "error": {"code": "invalid_json", "details": []}}, status_code=400)
    status, payload = await run_in_threadpool(
        api.handle, request.method, "/" + full_path, dict(request.query_params), body, dict(request.headers))
    return JSONResponse(payload, status_code=status)
