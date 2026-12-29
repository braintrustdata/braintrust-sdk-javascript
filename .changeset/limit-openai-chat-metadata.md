---
"braintrust": patch
---

fix(openai): limit chat completion request metadata to known fields

OpenAI Chat Completions traces capture recognized request settings and omit extra top-level fields and the free-form request metadata map.
