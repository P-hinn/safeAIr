"""Private desktop runtime. Only the supervising app receives the endpoint."""

import asyncio
import faulthandler
import json
import os
import secrets
import socket
import sys
import threading
from contextlib import AsyncExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT / "modules"), str(ROOT / "packages")]


def supervise_parent():
    # On Windows, a blocking CRT read on stdin can deadlock libraries which
    # inspect that same descriptor during import. Wait on our parent process
    # itself, as multiprocessing does. On macOS, use the app's private pipe.
    try:
        if sys.platform == "win32":
            import _winapi

            parent = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, os.getppid())
            try:
                _winapi.WaitForSingleObject(parent, _winapi.INFINITE)
            finally:
                _winapi.CloseHandle(parent)
            return
        while os.read(0, 1):
            pass
    finally:
        os._exit(0)


def local_connections_only(event, args):
    # Ensure an upstream library never fetches a model, telemetry or a
    # domain list when the app is running without configured cloud accounts.
    if event == "socket.connect":
        address = args[1]
        if isinstance(address, tuple) and address[0] != "127.0.0.1":
            raise PermissionError("Nur lokale Verbindungen sind aktiviert.")
    if event == "socket.getaddrinfo" and args[0] not in ("127.0.0.1", b"127.0.0.1", None):
        raise PermissionError("Keine externe Namensauflösung im lokalen Betrieb.")


def tools_catalog():
    """The desktop version contains the inventory, no external scan runners."""
    from fastapi import FastAPI

    app = FastAPI()

    @app.get("/health")
    async def health():
        return {"service": "redteam-service", "status": "ok"}

    @app.get("/v1/tools")
    async def tools():
        return {"tools": [
            {"name": name.lower(), "title": name, "status": "not_installed",
             "detail": "Externe Prüfläufe sind in der Desktop-Version deaktiviert."}
            for name in ("Promptfoo", "Garak")
        ]}

    @app.get("/v1/scans")
    async def scans():
        return {"scans": []}

    @app.get("/v1/presets")
    async def presets():
        return {"presets": []}

    return app


async def run():
    # No public or fixed ports. Reserve the port before sharing any addresses.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        key = secrets.token_hex(32)
        address = f"http://127.0.0.1:{port}/{key}"
        for name in ("pii", "guardrails", "moderation"):
            os.environ[name.upper() + "_SERVICE_URL"] = f"{address}/{name}"

        print("startup: services", file=sys.stderr, flush=True)
        import uvicorn
        from fastapi.responses import Response
        from guardrails import main as guardrails
        from moderation import main as moderation
        from orchestrator import main as orchestrator
        from pii import main as pii

        import assistant

        print("startup: assistant", file=sys.stderr, flush=True)
        assistant.install(orchestrator.app)
        services = {
            "pii": pii.app, "guardrails": guardrails.app, "moderation": moderation.app,
            "orchestrator": orchestrator.app, "redteam": tools_catalog(),
        }
        for service in services.values():
            service.router.redirect_slashes = False

        async def route(scope, receive, send):
            # Strip the private prefix before a request can reach application
            # code, validation errors or redirects. Never log the private URL.
            parts = scope["path"].split("/", 3)
            if (len(parts) != 4 or parts[2] not in services
                    or not secrets.compare_digest(parts[1].encode(), key.encode())
                    or any(name == b"origin" for name, _ in scope["headers"])):
                await Response(status_code=404)(scope, receive, send)
                return
            path = "/" + parts[3]
            await services[parts[2]]({**scope, "path": path, "raw_path": path.encode()}, receive, send)

        class Server(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets)
                if self.started:
                    faulthandler.cancel_dump_traceback_later()
                    print(json.dumps({"address": address}), flush=True)

        async with AsyncExitStack() as stack:
            print("startup: language models", file=sys.stderr, flush=True)
            await stack.enter_async_context(pii.lifespan(pii.app))
            print("startup: database", file=sys.stderr, flush=True)
            await stack.enter_async_context(orchestrator.lifespan(orchestrator.app))
            print("startup: listener", file=sys.stderr, flush=True)
            config = uvicorn.Config(route, lifespan="off", access_log=False, log_config=None,
                                    proxy_headers=False, ws="none", server_header=False)
            await Server(config).serve(sockets=[listener])


if __name__ == "__main__":
    print("startup: interpreter", file=sys.stderr, flush=True)
    if "--test-startup" in sys.argv:
        faulthandler.dump_traceback_later(45)
    if not os.environ.get("OPENAI_API_KEY") and not os.environ.get("ANTHROPIC_API_KEY"):
        sys.addaudithook(local_connections_only)
    threading.Thread(target=supervise_parent, daemon=True).start()
    asyncio.run(run())
