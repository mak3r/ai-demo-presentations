PY ?= python3
VENV := .venv
MODEL ?= qwen3:8b
OLLAMA_URL ?= http://localhost:11434/v1

.PHONY: help serve serve-ollama venv
help: ## list targets
	@grep -E '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

venv: $(VENV)/.ok
$(VENV)/.ok: requirements.txt
	$(PY) -m venv $(VENV)
	$(VENV)/bin/pip install -q -r requirements.txt
	touch $@

serve: venv ## serve the decks with live answers (settings in ask.env; default Claude)
	$(VENV)/bin/python ask_server.py

serve-ollama: ## serve with a local Ollama model (MODEL=qwen3:8b), no packages needed
	ASK_PROVIDER=openai OPENAI_BASE_URL=$(OLLAMA_URL) ASK_MODEL=$(MODEL) $(PY) ask_server.py
