# Qwen local gateway latency comparison

## Scenario
Check whether the newly configured Qwen behind the Home/Away local gateway responds more slowly than the previously selected Qwen. Read-only inspection; no app settings changed and no benchmark request was sent.

## Measured evidence
- `C:\Users\Mega-Mind\AppData\Roaming\KAI\run-scores.json` contains 12 `gateway/coding` task runs (21 Nov–4 Dec 2026): median total task duration 85.8 s, range 8.8–311.7 s, 11 completed. This is end-to-end agent task duration, not model response latency or time-to-first-token.
- The same file contains one run for `lmstudio/huihui-qwen3-coder-next-abliterated-mlx` on 20 Nov: 285.9 s, completed. It was a single heavy task, so this is not a matched comparison with `gateway/coding`.
- Settings at `C:\Users\Mega-Mind\AppData\Roaming\KAI\settings.json:79-122` save two Qwen3.8 model names and 131,072-token context entries, plus Home gateway `192.168.68.52:8000`, an Away relay, alias `gateway/coding`, and `experienceCapture.enabled:false`. The run-score history does not map that alias to the actual Qwen model serving each request.
- A read-only `GET http://192.168.68.52:8000/v1/models` returned HTTP 401. The host is reachable, but the model list requires gateway authentication. `/health` returned 404, so it is not a valid health route.
- KAI records total task duration at `apps/desktop/src/main/ipc.ts:1942-1957` and files the requested model under `modelOfRun` at `:1964-1970`. The model probe has a fixed 20,000-word timing prompt at `apps/desktop/src/main/model-probe.ts:136-145`, but it could not be run against the protected gateway without using the app's stored credential.
- Host classification and owned gateway URL matching are in `packages/contracts/src/model-host.ts:7-30`.

## Conclusion
The concern is plausible, but the local evidence cannot establish that the new Qwen is slower. Existing records show one old-Qwen task at 285.9 s and a mixed set of 12 `gateway/coding` tasks with an 85.8 s median; these are different tasks, dates, work levels, and possibly different backing models. They measure full task time rather than response speed. No response-level TTFT or tokens/second samples are stored, and experience capture is off.

## Next measurement
Run a matched A/B on the same gateway and hardware: select the exact old and new model IDs, use the same short prompt and a separate fixed 20k-token prefill prompt, run each 3–5 times after one warm-up, and record model ID, cold/warm state, TTFT, total generation time, output tokens, tokens/second, and success. Keep generation limits and reasoning settings equal. Use the KAI model probe through its saved credential, or authorize the gateway model list/probe in the app; do not infer the backing Qwen from the `gateway/coding` alias.

## Instrumentation update
The KAI source now records privacy-safe response metrics in future interactive run scores: the server-reported model ID when available, host/provider, first streamed model activity, first visible text from dispatch, summed API request/stream time, and reported input/output token counts. C1 Brain's report groups these medians by model and host. Prompts, responses, project names and file paths are not added to this telemetry. Old rows remain without timing fields. The effective output-token rate includes prompt processing and waiting; it is not pure decode speed.

`npm run desktop:typecheck` passed. `npm run package --workspace @kai/desktop` completed successfully. The install was deferred because KAI's local install guard found a recent conversation save and an active API recovery record; I did not pass `--force` or interrupt it. Retry `node apps/desktop/scripts/install-local.mjs --close` when the run has finished and the two-minute recent-save window has passed.
