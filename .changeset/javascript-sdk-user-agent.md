---
"braintrust": patch
"@braintrust/otel": patch
---

feat: identify the JavaScript SDK in Braintrust HTTP requests

Braintrust REST, native trace ingestion, and configured OTLP/HTTP requests identify the installed SDK through the `X-BT-User-Agent` header.
