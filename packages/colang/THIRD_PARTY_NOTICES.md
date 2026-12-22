# Third-Party Notices

## NVIDIA NeMo Guardrails — Colang language (Apache-2.0)

This package is a pruned TypeScript/Bun reimplementation of a small deterministic
subset of the Colang language. Its grammar and semantics are derived from the
upstream Colang 2.x language and documentation in
[`NVIDIA-NeMo/Guardrails`](https://github.com/NVIDIA-NeMo/Guardrails), which is
licensed under the Apache License, Version 2.0:

- Upstream repository: `NVIDIA-NeMo/Guardrails`
- Reference commits: `develop` `7b101d48becbc26fcd3c43a886200bc418e8a09c`,
  `main` `036b11dee8659431e85c0a5b9b2a0ec22dca2301` (v0.25.0)
- Copyright: Copyright (c) NVIDIA CORPORATION & AFFILIATES. All rights reserved.
- License: Apache-2.0 (full text in `LICENSE`; upstream `LICENSE.md` carries the
  same SPDX identifier)

### Upstream files consulted and adapted (syntax/semantics only)

- `nemoguardrails/colang/v2_x/lang/grammar/colang.lark`
- `nemoguardrails/colang/v2_x/lang/colang_ast.py`
- `nemoguardrails/colang/v2_x/lang/parser.py`, `transformer.py`, `expansion.py`
- `nemoguardrails/colang/v2_x/runtime/statemachine.py`, `runtime.py`, `flows.py`,
  `eval.py`, `serialization.py`, `errors.py`
- `nemoguardrails/colang/v2_x/library/*.co`
- `docs/configure-rails/colang/colang-2/language-reference/*.mdx`
- `CHANGELOG-Colang.md`

The TypeScript source in `packages/colang/src/` is written for the Moore Colang v0
profile; it is not a line-by-line port and contains no Python code.

### Pruned upstream scope (~98% of NVIDIA-NeMo/Guardrails excluded)

The following upstream areas are intentionally excluded from this package:

- `nemoguardrails/colang/v1_0/**` — Colang 1.0 grammar, parsers and runtime
- `nemoguardrails/colang/v2_x/runtime/**` — Python state-machine runtime
- `nemoguardrails/colang/v2_x/lang/*.py` — Python parser/transformer/expansion
- `nemoguardrails/colang/v2_x/library/{llm,avatars,attention,passthrough,timing}.co`
- `nemoguardrails/{actions,actions_server,cli,decisions,embeddings,eval,evaluate,guardrails,http,integrations,kb,library,llm,logging,manifests,rails,registry.py,server,streaming.py,telemetry.py,testing,tracing}/**`
- `crates/**`, `pyproject.toml`, `uv.lock`, `requirements*.txt`, `Cargo.toml`,
  `Dockerfile`, `vscode_extension/**`
- Python `@action` definitions, LLM/NLD generation (`...`), embeddings/vector stores
  (`torch`, `annoy`, `spacy`, `huggingface`), and any binary or model-weight file

### Dependency and execution policy

- `packages/colang/package.json` declares `dependencies: {}` (zero runtime dependencies).
- The compiler is pure, synchronous, zero-FS and browser-safe: no `eval`,
  `new Function`, VM, subprocess, network, or filesystem access in `src/`.
- Reachable transitions are deterministic on `(from, event)` and emitted `.sm v0`
  JSON is validated for forbidden keys, URL/UNC/device-path values, and resource caps.
