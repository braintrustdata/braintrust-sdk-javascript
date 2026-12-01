---
"braintrust": minor
---

feat(audio): align audio integrations with audio trace schema 3.2.0

- LiveKit sessions report `audio.schema.version` `3.2.0`.
- LiveKit realtime responses are `llm_response` task wrappers with a `livekit.llm_response` llm child that owns usage, model identity, and native usage. Their speech and tool calls link to the response, and request failures appear on both spans.
- LiveKit realtime cache and reasoning usage use the canonical `prompt_cached_tokens`, `prompt_cache_creation_tokens`, and `completion_reasoning_tokens` metrics.
- Deepgram transcription, ElevenLabs speech-to-text, and duration-billed OpenAI transcription record provider-reported metered duration in `metrics.usage_seconds`.
