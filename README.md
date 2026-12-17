# AI inference decks

Click-through decks that go with the demo repos (ai-demo-gpu-operator, ai-demo-triton).

| Deck | What it is |
|---|---|
| `inference-walkthrough/` | Act 1 → Act 2, step by step: what we expected, what happened, why, what's next. **T** switches GPU (L4 / RTX 4060). |
| `inference-concepts/` | The vocabulary (L4, ResNet-50, Triton, TensorRT, cuDNN, time-slicing, p95, the knee …) and how the terms relate. **M** opens the concept map. |

Keys: **← →** step · **N** presenter notes · **/** ask a question.

## Ask a question

Every deck has an **Ask** box (press **/**). Type a term ("knee") to jump to its slide, or a full question.

**Offline (always on).** Answers come from the deck's slides and a curated FAQ (`inference-concepts/faq.js`). This works anywhere, including opening `index.html` from disk or a static host such as GitHub Pages. No keys, no network.

**Live (when you run the helper).** A small local server serves the decks and streams an answer from a model. The model gets the deck's slides, the FAQ and the measured results as context, so answers use the demo's real numbers. Keys stay in the helper and never reach the page.

```bash
cp ask.env.example ask.env     # optional: pick provider / model
make serve                     # Claude (default); then open http://localhost:8765/
```

### Claude

Sign in once with `ant auth login` (Anthropic CLI: `brew install anthropics/tap/ant`), or set `ANTHROPIC_API_KEY` in `ask.env`. The default model is `claude-opus-5-5`. The **effort** menu in the Ask box sets how hard the model thinks, per question and with no restart: `low` for quick answers on stage, `medium` or `high` when you're studying. The browser remembers your choice, and `ASK_EFFORT` in `ask.env` sets the default. Each effort level keeps its own prompt cache, so the first question after a switch costs a little more. The deck context is prompt-cached, so follow-up questions within a few minutes cost far less. The helper also opts into the API's server-side refusal fallback (`ASK_FALLBACKS=0` turns it off).

### Your own model: Ollama, vLLM, LM Studio, NIM …

Any server with an OpenAI-compatible `/v1/chat/completions` works, and this path needs only Python's standard library:

```bash
make serve-ollama MODEL=qwen3:8b                      # Ollama on this machine
ASK_PROVIDER=openai OPENAI_BASE_URL=http://localhost:8000/v1 ASK_MODEL=Qwen/Qwen3-8B python3 ask_server.py   # vLLM
```

Local models get a **focused** context by default: the current slide plus the best-matching slides and FAQ entries, which fits small context windows. With a big enough window (e.g. `OLLAMA_CONTEXT_LENGTH=16384`), set `ASK_CONTEXT=full`. Reasoning models' `<think>…</think>` text is hidden.

This makes a nice loop for the course: the Q&A box can run on the same kind of inference server the demos teach.

## Brand assets (not in this repo)

The decks look for the SUSE logo and fonts in a `brand/` folder next to this one (`../brand/` from here). Without it they still work: the header shows a text "SUSE" and the system font is used. For the full look, download the public SUSE logo kit (https://brandfolder.com/suse/logo-kit) and the SUSE font, and arrange them like this:

```
brand/logos/SUSE Primary Logo/SUSE_Logo-hor_L_Green-White-neg_sRGB.svg
brand/font/SUSE Font/SUSE-{Light,Regular,RegularItalic,SemiBold,Bold}.otf
brand/font/SUSE monospace font/SUSEMono-{Regular,SemiBold}.otf
```

### Notes

- The helper listens on `127.0.0.1` only. It serves this folder plus the brand kit at `/brand/`, and refuses dotfiles, `*.py`, `*.env` and requests from other origins.
- `?ask=<question>` in a deck's URL opens the box and asks. Handy for links in lesson notes.
- To add the box to another deck: load `shared/ask.css` and `shared/ask.js`, then call `Ask.init({ deck, slides, faq, data, go, current })`. See the comment at the top of `shared/ask.js`.
- Numbers come from `inference-walkthrough/data.js`; rebuild it with `python3 inference-walkthrough/build-data.py` after new demo runs. It expects the demo repos (ai-demo-gpu-operator, ai-demo-triton) cloned next to this one.
