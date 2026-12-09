# @braintrust/temporal

## 3.0.0

### Patch Changes

- Updated dependencies: braintrust@4.1.0

## 2.0.0

See the [v4 migration guide](https://github.com/braintrustdata/braintrust-sdk-javascript/blob/main/docs/migration-v3-to-v4.md) for upgrade instructions.

### Major Changes

- build(sdk)!: Migrate to Vite+ and tree-shakeable ESM (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2626)

### Patch Changes

- ref!: Reduce API to a minimum that makes sense (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2429)
- Updated dependencies: braintrust@4.0.0

## 1.1.0

### Minor Changes

- feat: Bump support for temporal (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2748)

### Patch Changes

- Updated dependencies: braintrust@3.44.0

## 1.0.1

### Patch Changes

- fix: Add span provenance for temporal and openai agents sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2518)
- Updated dependencies: braintrust@3.36.0

## 1.0.0

This release promotes `@braintrust/temporal` to semver major version 1.0.0. There are no breaking changes in this release.

### Patch Changes

- Updated dependencies: braintrust@3.29.0

## 0.1.1

### Patch Changes

- Improved Temporal integration support for ESM projects.
- Fixed merging behavior for existing `WorkflowClientInterceptors` so Braintrust interceptors compose correctly with older client configurations.
- Added expanded example coverage, including ESM and AI SDK plugin usage examples.
