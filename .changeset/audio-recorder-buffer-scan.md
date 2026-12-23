---
"braintrust": patch
---

fix(audio): keep call recording from holding up live calls

The recorder no longer re-reads all the audio it has buffered on every frame of a call.
