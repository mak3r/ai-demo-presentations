#!/usr/bin/env python3
"""Serve the decks locally and answer audience questions with a language model.

The decks work without this script (open them from disk or any static host): the
"Ask" box then answers from the deck's own slides and FAQ. Run this script to
add live answers from a model:

  * Claude (Anthropic API):           ASK_PROVIDER=anthropic   (default)
  * Any OpenAI-compatible server:     ASK_PROVIDER=openai
      Ollama   OPENAI_BASE_URL=http://localhost:11434/v1   ASK_MODEL=qwen3:8b
      vLLM     OPENAI_BASE_URL=http://<host>:8000/v1        ASK_MODEL=<served model>
      LM Studio, llama.cpp server, NIM, ... work the same way.

Keys stay in this process (environment or ask.env); the page never sees them.
Open http://localhost:8765/ after starting it.
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent


# ---------------------------------------------------------------- configuration
def load_env_file(path: Path) -> None:
    """KEY=value lines; values already in the environment win."""
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_env_file(HERE / "ask.env")

PROVIDER = os.environ.get("ASK_PROVIDER", "anthropic").lower()
MODEL = os.environ.get("ASK_MODEL") or ("claude-opus-5-5" if PROVIDER == "anthropic" else "")
EFFORTS = ("low", "medium", "high", "xhigh", "max")
EFFORT = os.environ.get("ASK_EFFORT", "medium")            # Claude only; the default, the page can pick per question
CONTEXT_MODE = os.environ.get("ASK_CONTEXT") or ("full" if PROVIDER == "anthropic" else "focused")
OPENAI_BASE_URL = os.environ.get("OPENAI_BASE_URL", "http://localhost:11434/v1").rstrip("/")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")
HOST = os.environ.get("ASK_HOST", "127.0.0.1")
PORT = int(os.environ.get("ASK_PORT", "8765"))
# Models that accept server-side refusal fallbacks (beta). Others run without it.
FALLBACK_MODELS = {"claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2"}
FALLBACKS = os.environ.get("ASK_FALLBACKS", "1") != "0" and MODEL in FALLBACK_MODELS

# Static files: this folder at "/", plus the brand folder at "/brand/" (the decks
# reference ../../brand/...). Nothing else on disk is reachable.
BRAND_DIR = next((p for p in (HERE / "brand", HERE.parent / "brand") if p.is_dir()), None)
BLOCKED = re.compile(r"(^|/)\.|\.(py|env|sh|pyc)$|(^|/)(ask\.env|__pycache__)(/|$)")

INSTRUCTIONS = """You answer audience questions during a live technical presentation about AI inference \
on GPUs (Kubernetes, the NVIDIA GPU Operator, Triton Inference Server, TensorRT, dynamic batching). \
The presenter and students see your answer on screen.

Ground every answer in the deck content and measured data below. Use the demo's real numbers when they \
help, and say plainly when something was not measured in the demo or is general knowledge. If the \
question is outside the topic, answer briefly and steer back.

Style: plain, direct English for engineers who are new to inference. Lead with the answer. Usually \
under 200 words; use a short list or a small table only when it is clearer. Define jargon the first \
time. Use Markdown. To point at a slide, write its id in double brackets, e.g. [[knee]] or [[little]]; \
the page turns that into a clickable link. Only use ids that appear in the deck content."""


# ---------------------------------------------------------------- prompt building
def build_context(ctx: dict, focus: list[str]) -> str:
    """Deterministic text of the deck (same bytes for every question → prompt cache hits)."""
    docs = ctx.get("docs", [])
    if CONTEXT_MODE == "focused":
        keep = set(focus)
        docs = [d for d in docs if d.get("id") in keep or d.get("always")]
    parts = [f"# Deck: {ctx.get('deck', 'presentation')}"]
    for d in docs:
        parts.append(f"## [[{d.get('id')}]] {d.get('title', '')}\n{d.get('text', '')}")
    if ctx.get("data") and CONTEXT_MODE == "full":
        parts.append("## Measured data (JSON from the demo results)\n" + ctx["data"])
    return "\n\n".join(parts)


def build_messages(body: dict) -> list[dict]:
    history = [m for m in body.get("history", [])[-6:]
               if m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str) and m["content"]]
    here = body.get("current") or {}
    on_screen = f"\nWhat that slide shows right now:\n{here['text'][:4000]}\n" if here.get("text") else ""
    q = (f"(The presenter is on slide [[{here.get('id')}]] \"{here.get('title', '')}\". The question is probably "
         f"about it.){on_screen}\n\nQuestion: {body.get('question', '').strip()}")
    return history + [{"role": "user", "content": q}]


# ---------------------------------------------------------------- providers
def ask_anthropic(system: str, messages: list[dict], effort: str = EFFORT):
    import anthropic  # imported here so the OpenAI-compatible path needs no extra packages

    client = anthropic.Anthropic()  # ANTHROPIC_API_KEY, or an `ant auth login` profile
    kwargs = dict(
        model=MODEL,
        max_tokens=64000,
        system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        messages=messages,
        output_config={"effort": effort},
    )
    if FALLBACKS:
        kwargs.update(betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        stream_cm = client.beta.messages.stream(**kwargs)
    else:
        stream_cm = client.messages.stream(**kwargs)
    try:
        with stream_cm as stream:
            for text in stream.text_stream:
                yield {"t": text}
            final = stream.get_final_message()
    except anthropic.AuthenticationError:
        yield {"error": "The Anthropic API rejected the credentials. Run `ant auth login` again (or check ANTHROPIC_API_KEY) and restart."}
        return
    except TypeError as e:  # raised by the SDK when no credentials are configured at all
        if "authentication" not in str(e):
            raise
        yield {"error": "Not signed in to the Anthropic API. Run `ant auth login` (or set ANTHROPIC_API_KEY) and restart `make serve`."}
        return
    except anthropic.NotFoundError:
        yield {"error": f"Model {MODEL} not found for this account."}
        return
    except anthropic.RateLimitError:
        yield {"error": "Rate limited by the API. Try again in a moment."}
        return
    except anthropic.APIStatusError as e:
        yield {"error": f"API error {e.status_code}: {e.message}"}
        return
    except anthropic.APIConnectionError:
        yield {"error": "Cannot reach the Anthropic API (network?). The offline answers still work."}
        return
    if final.stop_reason == "refusal":
        yield {"error": "The model declined to answer this one."}
    elif final.stop_reason == "max_tokens":
        yield {"t": "\n\n_(answer cut off)_"}
    u = final.usage
    yield {"done": True, "model": final.model, "effort": effort,
           "usage": {"input": u.input_tokens, "output": u.output_tokens,
                     "cache_read": u.cache_read_input_tokens or 0, "cache_write": u.cache_creation_input_tokens or 0}}


def ask_openai_compatible(system: str, messages: list[dict]):
    """Chat Completions with streaming, as served by Ollama, vLLM, LM Studio, llama.cpp, NIM."""
    if not MODEL:
        yield {"error": "Set ASK_MODEL to a model your server has (e.g. `ollama list`)."}
        return
    req = urllib.request.Request(
        OPENAI_BASE_URL + "/chat/completions",
        data=json.dumps({"model": MODEL, "stream": True,
                         "messages": [{"role": "system", "content": system}] + messages}).encode(),
        headers={"Content-Type": "application/json",
                 **({"Authorization": f"Bearer {OPENAI_API_KEY}"} if OPENAI_API_KEY else {})},
    )
    in_think, pending = False, ""  # reasoning models (Qwen3, DeepSeek-R1) may stream <think>…</think> first
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    delta = (json.loads(data).get("choices") or [{}])[0].get("delta") or {}
                except json.JSONDecodeError:
                    continue
                pending += delta.get("content") or ""
                while pending:
                    tag = "</think>" if in_think else "<think>"
                    at = pending.find(tag)
                    if at >= 0:
                        if not in_think and at:
                            yield {"t": pending[:at]}
                        in_think, pending = not in_think, pending[at + len(tag):]
                        continue
                    # keep a possible half-received tag for the next chunk
                    keep = next((k for k in range(len(tag) - 1, 0, -1) if pending.endswith(tag[:k])), 0)
                    if not in_think and len(pending) > keep:
                        yield {"t": pending[:len(pending) - keep]}
                    pending = pending[len(pending) - keep:] if keep else ""
                    break
            if pending and not in_think:
                yield {"t": pending}
    except urllib.error.HTTPError as e:
        yield {"error": f"{OPENAI_BASE_URL} answered {e.code}: {e.read()[:300].decode('utf-8', 'replace')}"}
        return
    except (urllib.error.URLError, OSError) as e:
        yield {"error": f"Cannot reach {OPENAI_BASE_URL} ({e}). The offline answers still work."}
        return
    yield {"done": True, "model": MODEL}


# ---------------------------------------------------------------- HTTP
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(HERE), **kw)

    def log_message(self, fmt, *args):  # quieter: only API calls and errors
        if "/api/" in (self.path or "") or (args and str(args[1])[:1] in "45"):
            super().log_message(fmt, *args)

    def translate_path(self, path):
        p = path.split("?", 1)[0].split("#", 1)[0]
        if BRAND_DIR and p.startswith("/brand/"):
            return str(BRAND_DIR / urllib.request.url2pathname(p[len("/brand/"):]))
        return super().translate_path(path)

    def send_head(self):
        p = urllib.request.unquote(self.path.split("?", 1)[0])
        if BLOCKED.search(p.lstrip("/")):
            self.send_error(404)
            return None
        return super().send_head()

    def do_GET(self):
        if self.path.startswith("/api/ask/health"):
            return self.json(200, {"ok": True, "provider": PROVIDER, "model": MODEL or "(unset)",
                                   "context": CONTEXT_MODE,
                                   "effort": EFFORT if PROVIDER == "anthropic" else None, "efforts": EFFORTS})
        return super().do_GET()

    def do_POST(self):
        if not self.path.startswith("/api/ask"):
            return self.send_error(404)
        if self.headers.get("Origin") not in (None, f"http://{self.headers.get('Host')}"):
            return self.send_error(403)  # only pages served by this helper may ask
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)) or 0) or b"{}")
        except json.JSONDecodeError:
            return self.send_error(400)
        if not str(body.get("question", "")).strip():
            return self.send_error(400)
        system = INSTRUCTIONS + "\n\n" + build_context(body.get("context", {}), body.get("focus", []))
        messages = build_messages(body)
        gen = ask_anthropic if PROVIDER == "anthropic" else ask_openai_compatible
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            effort = body.get("effort") if body.get("effort") in EFFORTS else EFFORT
            events = gen(system, messages, effort) if PROVIDER == "anthropic" else gen(system, messages)
            for event in events:
                self.wfile.write((json.dumps(event) + "\n").encode())
                self.wfile.flush()
        except ImportError:
            self.wfile.write((json.dumps({"error": "The anthropic package is not installed: run `make serve` (or pip install anthropic)."}) + "\n").encode())
        except (BrokenPipeError, ConnectionResetError):
            pass  # the page stopped listening

    def json(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main():
    mimetypes.add_type("font/otf", ".otf")
    where = f"{OPENAI_BASE_URL} " if PROVIDER == "openai" else ""
    print(f"Decks:  http://{HOST}:{PORT}/", flush=True)
    print(f"Ask:    {PROVIDER} {where}model={MODEL or '(unset)'} context={CONTEXT_MODE}"
          + (f" effort={EFFORT}" + (" +fallbacks" if FALLBACKS else "") if PROVIDER == "anthropic" else ""), flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
