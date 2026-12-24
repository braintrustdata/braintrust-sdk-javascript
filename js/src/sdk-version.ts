declare const __BRAINTRUST_SDK_VERSION__: string;

export const SDK_VERSION =
  typeof __BRAINTRUST_SDK_VERSION__ !== "undefined"
    ? __BRAINTRUST_SDK_VERSION__
    : "0.0.0";
