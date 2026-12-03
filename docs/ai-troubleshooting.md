# AI editorial troubleshooting

An empty `highlights.json` does not prove that the recording has no useful clips. Check
`ai.json` first: failed chunk requests mean there were no validated candidates to rank.
The final metadata request is skipped when every chunk failed. Review remains required;
Studio never invents clips as a fallback.

## What the reported run tells us

The supplied run used `qwen3.5:4b`, prompt `2026-12-02.1`, context 8192 and temperature 0.2.
Both chunks failed JSON parsing on all three attempts. The final request had no summaries
or candidates and also failed. Candidate duration fitting was never reached.

The earlier diagnostics cannot distinguish prose, empty content, or truncated output.
The server version and raw response are unknown, so the exact server-side cause is not
confirmed. Ollama has a [reported Qwen3.5 issue with `think=false` and structured output](https://github.com/ollama/ollama/issues/14645).
This is a plausible explanation, not proof about the installed server.

## Changes in this branch

- The JSON schema is included in the system prompt as well as `format`, following
  [Ollama's structured-output guidance](https://docs.ollama.com/capabilities/structured-outputs).
  Previously the prompt named fields but did not show their nested shapes.
- `AI_THINK=false` keeps the existing behavior. `AI_THINK=true` explicitly enables
  thinking for a controlled comparison. It is passed at the top level, never in `options`.
  This may increase latency or cause request timeouts; it is not an automatic retry fallback.
- Each request records `diagnostics.done_reason` (fixed codes only), `content_chars` and
  `thinking_chars`. Problems distinguish empty content, invalid content types, malformed
  JSON, incomplete responses and the output token limit. A length-limited response is
  rejected even if its JSON happens to parse.
- Raw content and thinking are never saved in diagnostics. Thinking is never parsed as
  the answer. Pydantic and transcript validation still apply to every accepted answer.

## Answers outside the JSON constraint (2026-12-03)

A second run with prompt `2026-12-02.3` failed the same way: every request ended with
`done_reason=stop`, 1,191–1,913 content characters and no thinking, and still was "not
JSON". The model was writing a complete answer that ignored `format`, which matches the
Qwen3.5 `think=false` issue above. The provider now also accepts the JSON object when it
is wrapped in a Markdown code fence, surrounded by prose, or preceded by a `<think>` block
(which is dropped, never parsed). Each request records `diagnostics.content_shape`:
`json`, `think_tag`, `fenced`, `embedded` or `none`. The answer is still validated against
the schema and the transcript. If runs keep showing `none`, the content is not JSON at all
and the comparison below is the next step.

## Controlled comparison before changing the default model

Do not upgrade the shared Ollama, pull models, or run inference on the shared server
without the owner's approval. These steps are a proposed validation procedure, not a
production change performed by this branch.

1. Record the Ollama version and exact model tag/digest. Repeat the AI stage on the same
   transcript with the updated prompt and the current `AI_THINK=false` setting.
2. If structured output still fails, compare `AI_THINK=true` with the same model and
   transcript. Compare valid chunk answers, usable highlights, metadata, retries and
   total latency. Inspect `done_reason=length` separately from schema validation errors.
3. If both configurations fail, compare an instruction model such as
   [`qwen2.5:7b`](https://ollama.com/library/qwen2.5:7b), whose model card specifically
   describes JSON output support. Its listed weights are 4.7 GB; context and runtime
   require additional memory. Check the shared host's capacity first. This is a baseline
   candidate, not an asserted improvement in Czech editorial quality.
4. Review whether clips are self-contained and supported by the transcript. Valid JSON
   alone does not establish editorial quality. Keep the model default until this comparison
   demonstrates a better choice on representative Czech recordings.

An optional local model smoke test exists in `tests/ai/test_real_ollama.py`. It currently
accepts a safely flagged failure, so passing it alone is insufficient evidence of usable
highlights. The simulated-provider tests verify the adapter and failure handling without
contacting production Ollama.
