# @braintrust/otel

## 3.0.0

### Patch Changes

- Updated dependencies: braintrust@4.1.0

## 2.0.0

See the [v4 migration guide](https://github.com/braintrustdata/braintrust-sdk-javascript/blob/main/docs/migration-v3-to-v4.md) for upgrade instructions.

### Major Changes

- build(sdk)!: Migrate to Vite+ and tree-shakeable ESM (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2626)
- refactor(otel)!: Decouple from OpenTelemetry SDK versions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2765)
- ref!: Reduce API to a minimum that makes sense (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2429)

### Patch Changes

- Updated dependencies: braintrust@4.0.0

## 1.1.0

### Minor Changes

- feat: support OpenTelemetry span customizers Thanks @realark! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2615)

### Patch Changes

- Updated dependencies: braintrust@3.38.0

## 1.0.2

### Patch Changes

- fix: Log an error from `setupOtelCompat()` when Braintrust span customizers are registered, since they are not yet supported with OpenTelemetry compat mode. Log once per setup attempt and continue enabling compat mode without clearing the registered customizers. Thanks @realark! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2536)
- Updated dependencies: braintrust@3.36.0

## 1.0.1

### Patch Changes

- deps: Bump deps and fix old OTEL baggage header parsing vulnerability (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2415)
- Updated dependencies: braintrust@3.30.0

## 1.0.0

This release promotes `@braintrust/otel` to semver major version 1.0.0. There are no breaking changes in this release.

### Patch Changes

- Updated dependencies: braintrust@3.29.0

## 0.3.0

### Minor Changes

- feat: Add span origin provenance metadata to Braintrust and OpenTelemetry spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2226)

### Patch Changes

- Updated dependencies: braintrust@3.24.0

## 0.2.1

### Patch Changes

- fix(otel): Transform v1 spans into v2 compatible format before exporting (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2086)

## 0.2.0

### Minor Changes

- Updated `AISpanProcessor` filtering so root spans are no longer retained by default.
- Added exported helpers for span filtering, including `isRootSpan`, and made custom filtering behavior easier to control.
