import { registerInstrumentation } from "../../instrumentation/registrations/aisdk";
/* eslint-disable @typescript-eslint/no-explicit-any */

import { SpanTypeAttribute } from "../../../util";
import {
  aiSDKChannels,
  codeModeChannels,
  BRAINTRUST_WRAPPED_AI_SDK_MODEL,
  harnessAgentChannels,
  workflowAgentChannels,
} from "../../instrumentation/providers/ai-sdk-interceptors";
import type {
  ChannelSpec,
  InvocationChannel,
} from "../../instrumentation/core/interceptor-definitions";
import type { AISDKChannelContext } from "../../instrumentation/providers/ai-sdk-interceptors";
import type { AISDKRealtimeSession } from "../../vendor-sdk-types/ai-sdk-common";
import type {
  AISDK,
  AISDKAgentClass,
  AISDKAgentInstance,
  AISDKCallParams,
  AISDKEmbedFunction,
  AISDKEmbedParams,
  AISDKExtractParams,
  AISDKEvaluateParams,
  AISDKGenerateFunction,
  AISDKGenerateImageFunction,
  AISDKGenerateImageParams,
  AISDKHarnessAgentCallParams,
  AISDKHarnessAgentCreateSessionFunction,
  AISDKHarnessAgentGenerateFunction,
  AISDKHarnessAgentInstance,
  AISDKHarnessAgentStreamFunction,
  AISDKLanguageModel,
  AISDKRerankFunction,
  AISDKRerankParams,
  AISDKResult,
  AISDKStreamFunction,
  AISDKWorkflowAgentClass,
} from "../../vendor-sdk-types/ai-sdk";
import type {
  AISDKRunCodeMode,
  AISDKRunCodeModeInput,
} from "../../vendor-sdk-types/ai-sdk-code-mode";
import { currentWorkflowAgentWrapperSpan } from "./workflow-agent-context";

interface WrapAISDKOptions {
  denyOutputPaths?: string[];
}

type SpanInfo = {
  span_info?: {
    metadata?: Record<string, unknown>;
    name?: string;
    spanAttributes?: Record<string, unknown>;
  };
};

type AISDKNamespaceObject = Record<PropertyKey, unknown>;
type SupportedAISDKLanguageModel = AISDKLanguageModel & {
  doGenerate: NonNullable<AISDKLanguageModel["doGenerate"]>;
};

function wrapAISDKOperation<Params extends object, Result>(
  operation: ((params: Params) => Result) | undefined,
  channel: InvocationChannel<
    ChannelSpec<[Params], Result, AISDKChannelContext, never>
  >,
  options: WrapAISDKOptions,
  aiSDK: AISDK,
) {
  if (typeof operation !== "function") return operation;
  const target = operation;
  return function (this: unknown, allParams: Params & SpanInfo) {
    let params: Params = allParams;
    let span_info: SpanInfo["span_info"];
    if ("span_info" in allParams) {
      const { span_info: info, ...rest } = allParams;
      span_info = info;
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      params = rest as Params;
    }
    return channel.invoke(target, this, [params], {
      aiSDK,
      denyOutputPaths: options.denyOutputPaths,
      span_info,
    });
  };
}

/**
 * Detects if an object is an ES module namespace (ModuleRecord).
 *
 * ES module namespaces have immutable, non-configurable properties that cause
 * Proxy invariant violations when trying to return wrapped versions of functions.
 *
 * Detection strategy:
 * 1. Check constructor.name === 'Module' (most reliable, suggested by Stephen)
 * 2. Fallback: Check if properties are non-configurable (catches edge cases)
 *
 * @param obj - Object to check
 * @returns true if obj appears to be an ES module namespace
 */
function isModuleNamespace(obj: unknown): obj is AISDKNamespaceObject {
  if (!obj || typeof obj !== "object") {
    return false;
  }

  // Primary detection: Check if constructor is 'Module'
  // ES module namespaces have constructor.name === 'Module'
  if (obj.constructor?.name === "Module") {
    return true;
  }

  // Fallback: Check if properties are non-configurable
  // This catches cases where constructor check might not work
  try {
    const keys = Object.keys(obj);
    if (keys.length === 0) return false;

    const firstKey = keys[0];
    const descriptor = Object.getOwnPropertyDescriptor(obj, firstKey);
    // Module namespace properties are non-configurable and non-writable
    return descriptor
      ? !descriptor.configurable && !descriptor.writable
      : false;
  } catch {
    return false;
  }
}

/**
 * Wraps Vercel AI SDK methods with Braintrust tracing.
 *
 * For code-mode without a loader hook, wrap the code-mode namespace and call
 * `wrapAISDK(codeMode).experimental_runCodeMode(...)`. Factory-created tools
 * call runCodeMode internally and require auto-instrumentation.
 *
 * @param ai - The AI SDK namespace (e.g., import * as ai from "ai")
 * @returns AI SDK with Braintrust tracing.
 *
 * @example
 * ```typescript
 * import { wrapAISDK } from "braintrust";
 * import * as ai from "ai";
 *
 * const { generateText, streamText, generateObject, streamObject, Agent } = wrapAISDK(ai);
 *
 * const result = await generateText({
 *   model: openai("gpt-4"),
 *   prompt: "Hello world"
 * });
 *
 * const agent = new Agent({ model: openai("gpt-4") });
 * const agentResult = await agent.generate({ prompt: "Hello from agent" });
 * ```
 */
export function wrapAISDK<T>(aiSDK: T, options: WrapAISDKOptions = {}): T {
  registerInstrumentation();
  // Handle null/undefined early - can't create Proxy with non-objects
  if (!aiSDK || typeof aiSDK !== "object") {
    return aiSDK;
  }

  if (isSupportedLanguageModel(aiSDK)) {
    return wrapLanguageModel(aiSDK, options) as T;
  }

  const typedAISDK = aiSDK as unknown as AISDK;

  // Handle ES module namespaces (ModuleRecords) that have non-configurable properties.
  // These cause Proxy invariant violations because we return wrapped functions instead
  // of the original values. Using prototype chain preserves all properties (enumerable
  // and non-enumerable) while avoiding invariants since the target has no own properties.
  // See: https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1259
  const target: AISDKNamespaceObject = isModuleNamespace(aiSDK)
    ? Object.setPrototypeOf({}, aiSDK)
    : (aiSDK as unknown as AISDKNamespaceObject);

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return new Proxy(target, {
    get(target, prop, receiver) {
      const original = Reflect.get(target, prop, receiver);
      switch (prop) {
        case "experimental_runCodeMode":
          return typeof original === "function"
            ? function (this: unknown, input: AISDKRunCodeModeInput) {
                return codeModeChannels.run.invoke(
                  original as AISDKRunCodeMode,
                  this,
                  [input],
                  {},
                );
              }
            : original;
        case "experimental_extract": {
          const extract = typedAISDK.experimental_extract;
          return typeof extract === "function"
            ? function (
                this: unknown,
                allParams: AISDKExtractParams & SpanInfo,
              ) {
                const { span_info, ...params } = allParams;
                return aiSDKChannels.extract.invoke(
                  extract,
                  this,
                  ["span_info" in allParams ? params : allParams],
                  { denyOutputPaths: options.denyOutputPaths, span_info },
                );
              }
            : original;
        }
        case "experimental_decide":
        case "experimental_evaluate": {
          const evaluate = typedAISDK[prop];
          return typeof evaluate === "function"
            ? function (
                this: unknown,
                allParams: AISDKEvaluateParams & SpanInfo,
              ) {
                const { span_info, ...params } = allParams;
                return aiSDKChannels.evaluate.invoke(
                  evaluate,
                  this,
                  ["span_info" in allParams ? params : allParams],
                  {
                    denyOutputPaths: options.denyOutputPaths,
                    span_info,
                  },
                );
              }
            : original;
        }
        case "experimental_generateVideo":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.generateVideo,
            options,
            typedAISDK,
          );
        case "experimental_streamSpeech":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.streamSpeech,
            options,
            typedAISDK,
          );
        case "streamTranscription":
        case "experimental_streamTranscribe":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.streamTranscription,
            options,
            typedAISDK,
          );
        case "streamSpeechTranslation":
        case "experimental_streamTranslate":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.streamSpeechTranslation,
            options,
            typedAISDK,
          );
        case "experimental_streamTextLowMemory":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.streamTextLowMemory,
            options,
            typedAISDK,
          );
        case "generateSpeech":
        case "experimental_generateSpeech":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.generateSpeech,
            options,
            typedAISDK,
          );
        case "transcribe":
        case "experimental_transcribe":
          return wrapAISDKOperation(
            typedAISDK[prop],
            aiSDKChannels.transcribe,
            options,
            typedAISDK,
          );
        case "generateText":
          return wrapGenerateText(typedAISDK.generateText, options, typedAISDK);
        case "generateImage":
        case "experimental_generateImage":
          return typeof original === "function"
            ? wrapGenerateImage(
                original as AISDKGenerateImageFunction,
                options,
                typedAISDK,
              )
            : original;
        case "streamText":
          return wrapStreamText(typedAISDK.streamText, options, typedAISDK);
        case "generateObject":
          return wrapGenerateObject(
            typedAISDK.generateObject,
            options,
            typedAISDK,
          );
        case "streamObject":
          return wrapStreamObject(typedAISDK.streamObject, options, typedAISDK);
        case "embed":
          return wrapEmbed(typedAISDK.embed, options, typedAISDK);
        case "embedMany":
          return wrapEmbedMany(typedAISDK.embedMany, options, typedAISDK);
        case "rerank":
          return typedAISDK.rerank
            ? wrapRerank(typedAISDK.rerank, options, typedAISDK)
            : typedAISDK.rerank;
        case "experimental_createSteering": {
          const create = typedAISDK.experimental_createSteering;
          if (!create) return original;
          return function (this: unknown) {
            const steering = create.call(this);
            for (const name of ["steer", "queue"] as const) {
              const method = steering[name];
              steering[name] = function (...args) {
                return aiSDKChannels[name].invoke(method, this, args, {});
              };
            }
            return steering;
          };
        }
        case "Experimental_AbstractRealtimeSession":
          if (typeof original !== "function") return original;
          return new Proxy(original, {
            construct(target, args, newTarget) {
              const session = Reflect.construct(
                target,
                args,
                newTarget,
              ) as AISDKRealtimeSession;
              const { connect, disconnect } = session;
              Object.defineProperties(session, {
                connect: {
                  configurable: true,
                  writable: true,
                  value: function (
                    this: AISDKRealtimeSession,
                    ...connectArgs: Parameters<typeof connect>
                  ) {
                    return aiSDKChannels.realtimeConnect.invoke(
                      connect,
                      this,
                      connectArgs,
                      options.denyOutputPaths
                        ? { denyOutputPaths: options.denyOutputPaths }
                        : {},
                    );
                  },
                },
                disconnect: {
                  configurable: true,
                  writable: true,
                  value: function (this: AISDKRealtimeSession) {
                    return aiSDKChannels.realtimeDisconnect.invoke(
                      disconnect,
                      this,
                      [],
                      {},
                    );
                  },
                },
              });
              return session;
            },
          });
        case "Agent":
        case "Experimental_Agent":
        case "ToolLoopAgent":
        case "WorkflowAgent":
          return original ? wrapAgentClass(original, options) : original;
      }
      return original;
    },
  }) as T;
}

function isSupportedLanguageModel(
  value: unknown,
): value is SupportedAISDKLanguageModel {
  if (!value || typeof value !== "object") {
    return false;
  }
  const model = value as AISDKLanguageModel;
  return (
    ["v2", "v3", "v4"].includes(model.specificationVersion ?? "") &&
    typeof model.doGenerate === "function"
  );
}

function wrapLanguageModel(
  model: SupportedAISDKLanguageModel,
  options: WrapAISDKOptions,
): AISDKLanguageModel {
  if (model[BRAINTRUST_WRAPPED_AI_SDK_MODEL]) {
    return model;
  }

  const wrapped = Object.create(
    Object.getPrototypeOf(model),
    Object.getOwnPropertyDescriptors(model),
  ) as AISDKLanguageModel;
  Object.defineProperty(wrapped, BRAINTRUST_WRAPPED_AI_SDK_MODEL, {
    configurable: false,
    enumerable: false,
    value: true,
  });

  const doGenerate = model.doGenerate;
  wrapped.doGenerate = (params: AISDKCallParams) =>
    aiSDKChannels.modelGenerate.invoke(doGenerate, model, [params], {
      model,
      ...(options.denyOutputPaths
        ? { denyOutputPaths: options.denyOutputPaths }
        : {}),
    }) as Promise<AISDKResult>;

  if (typeof model.doStream === "function") {
    const doStream = model.doStream;
    wrapped.doStream = (params: AISDKCallParams) =>
      aiSDKChannels.modelStream.invoke(doStream, model, [params], {
        model,
        ...(options.denyOutputPaths
          ? { denyOutputPaths: options.denyOutputPaths }
          : {}),
      }) as ReturnType<NonNullable<AISDKLanguageModel["doStream"]>>;
  }

  return wrapped;
}

function isHarnessAgentInstance(
  instance: AISDKAgentInstance,
): instance is AISDKAgentInstance & AISDKHarnessAgentInstance {
  try {
    const visited = new Set<object>();
    let prototype: object | null = Object.getPrototypeOf(instance);

    while (prototype !== null && !visited.has(prototype)) {
      visited.add(prototype);
      const constructor = Object.getOwnPropertyDescriptor(
        prototype,
        "constructor",
      )?.value;
      const constructorName =
        typeof constructor === "function"
          ? Object.getOwnPropertyDescriptor(constructor, "name")?.value
          : undefined;
      if (constructorName === "HarnessAgent") {
        return true;
      }
      prototype = Object.getPrototypeOf(prototype);
    }
  } catch {
    // Treat custom or revoked proxies as regular agents. Instrumentation must
    // not prevent construction when their prototype cannot be inspected.
  }

  return false;
}

export const wrapAgentClass = (
  AgentClass: any,
  options: WrapAISDKOptions = {},
): any => {
  registerInstrumentation();
  const typedAgentClass = AgentClass as
    | AISDKAgentClass
    | AISDKWorkflowAgentClass;

  return new Proxy(typedAgentClass, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(
        target,
        args,
        newTarget,
      ) as AISDKAgentInstance;
      const harnessAgent = isHarnessAgentInstance(instance) ? instance : null;
      return new Proxy(instance, {
        get(instanceTarget, prop, instanceReceiver) {
          const original = Reflect.get(instanceTarget, prop, instanceTarget);

          if (harnessAgent && typeof original === "function") {
            switch (prop) {
              case "experimental_steer": {
                const steer = harnessAgent.experimental_steer!;
                return (...args: Parameters<typeof steer>) =>
                  harnessAgentChannels.steer.invoke(
                    steer,
                    harnessAgent,
                    args,
                    {},
                  );
              }
              case "createSession":
                return wrapHarnessAgentCreateSession(
                  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
                  original as AISDKHarnessAgentCreateSessionFunction,
                  harnessAgent,
                );
              case "generate":
                return wrapHarnessAgentGenerate(
                  original as AISDKHarnessAgentGenerateFunction,
                  harnessAgent,
                  harnessAgentChannels.generate,
                  "HarnessAgent.generate",
                  options,
                );
              case "stream":
                return wrapHarnessAgentStream(
                  original as AISDKHarnessAgentStreamFunction,
                  harnessAgent,
                  harnessAgentChannels.stream,
                  "HarnessAgent.stream",
                  options,
                );
              case "continueGenerate":
                return wrapHarnessAgentGenerate(
                  original as AISDKHarnessAgentGenerateFunction,
                  harnessAgent,
                  harnessAgentChannels.continueGenerate,
                  "HarnessAgent.continueGenerate",
                  options,
                );
              case "continueStream":
                return wrapHarnessAgentStream(
                  original as AISDKHarnessAgentStreamFunction,
                  harnessAgent,
                  harnessAgentChannels.continueStream,
                  "HarnessAgent.continueStream",
                  options,
                );
            }
          }

          if (prop === "generate" && typeof original === "function") {
            if (instanceTarget.constructor.name === "WorkflowAgent") {
              const generate = original.bind(instanceTarget);
              return (params: AISDKCallParams) =>
                workflowAgentChannels.generate.invoke(
                  generate,
                  instanceTarget,
                  [params],
                  { denyOutputPaths: options.denyOutputPaths },
                );
            }
            return wrapAgentGenerate(original, instanceTarget, options);
          }

          if (prop === "stream" && typeof original === "function") {
            return wrapAgentStream(original, instanceTarget, options);
          }

          // Bind methods to the actual instance to preserve private field access
          if (typeof original === "function") {
            return original.bind(instanceTarget);
          }

          return original;
        },
      });
    },
  }) as any;
};

const wrapHarnessAgentCreateSession = (
  createSession: AISDKHarnessAgentCreateSessionFunction,
  instance: AISDKHarnessAgentInstance,
) => {
  const wrapper = function (
    params?: Parameters<AISDKHarnessAgentCreateSessionFunction>[0],
  ) {
    return harnessAgentChannels.createSession.invoke(
      createSession,
      instance,
      params === undefined ? [] : [params],
      {},
    );
  };
  Object.defineProperty(wrapper, "name", {
    value: "HarnessAgent.createSession",
    writable: false,
  });
  return wrapper;
};

const wrapHarnessAgentGenerate = (
  generate: AISDKHarnessAgentGenerateFunction,
  instance: AISDKHarnessAgentInstance,
  channel:
    | typeof harnessAgentChannels.generate
    | typeof harnessAgentChannels.continueGenerate,
  name: string,
  options: WrapAISDKOptions,
) =>
  makeGenerateTextWrapper(
    channel,
    name,
    generate.bind(instance),
    {
      self: instance,
      spanType: SpanTypeAttribute.TASK,
    },
    options,
  );

const wrapHarnessAgentStream = (
  stream: AISDKHarnessAgentStreamFunction,
  instance: AISDKHarnessAgentInstance,
  channel:
    | typeof harnessAgentChannels.stream
    | typeof harnessAgentChannels.continueStream,
  name: string,
  options: WrapAISDKOptions,
) =>
  makeStreamWrapper(
    channel,
    name,
    stream.bind(instance),
    {
      self: instance,
      spanType: SpanTypeAttribute.TASK,
    },
    options,
  );

const wrapAgentGenerate = (
  generate: AISDKGenerateFunction,
  instance: AISDKAgentInstance,
  options: WrapAISDKOptions = {},
) => {
  const defaultName = `${instance.constructor.name}.generate`;
  return async (params: AISDKCallParams & SpanInfo) =>
    makeGenerateTextWrapper(
      generateChannelForAgent(instance.constructor.name),
      defaultName,
      generate.bind(instance),
      {
        self: instance,
        spanType: SpanTypeAttribute.FUNCTION,
      },
      options,
    )({ ...instance.settings, ...params });
};

function generateChannelForAgent(agentName: string) {
  if (agentName === "ToolLoopAgent") {
    return aiSDKChannels.toolLoopAgentGenerate;
  }

  return aiSDKChannels.agentGenerate;
}

const wrapAgentStream = (
  stream: AISDKStreamFunction,
  instance: AISDKAgentInstance,
  options: WrapAISDKOptions = {},
) => {
  const defaultName = `${instance.constructor.name}.stream`;
  return (params: AISDKCallParams & SpanInfo) => {
    const workflowAgent = instance.constructor.name === "WorkflowAgent";

    if (workflowAgent && currentWorkflowAgentWrapperSpan()) {
      const { span_info: _spanInfo, ...cleanParams } = params;
      return stream.call(instance, { ...instance.settings, ...cleanParams });
    }

    const trace = () =>
      makeStreamWrapper(
        streamChannelForAgent(instance.constructor.name),
        defaultName,
        stream.bind(instance),
        {
          self: instance,
          spanType: SpanTypeAttribute.FUNCTION,
        },
        options,
      )({ ...instance.settings, ...params });

    return trace();
  };
};

function streamChannelForAgent(agentName: string) {
  if (agentName === "ToolLoopAgent") {
    return aiSDKChannels.toolLoopAgentStream;
  }

  if (agentName === "WorkflowAgent") {
    return workflowAgentChannels.stream;
  }

  return aiSDKChannels.agentStream;
}

const makeGenerateTextWrapper = (
  channel:
    | typeof aiSDKChannels.generateText
    | typeof aiSDKChannels.generateObject
    | typeof aiSDKChannels.agentGenerate
    | typeof harnessAgentChannels.generate
    | typeof harnessAgentChannels.continueGenerate
    | typeof aiSDKChannels.toolLoopAgentGenerate,
  name: string,
  generateText: AISDKGenerateFunction | AISDKHarnessAgentGenerateFunction,
  contextOptions: {
    aiSDK?: AISDK;
    self?: unknown;
    spanType?: SpanTypeAttribute;
  } = {},
  options: WrapAISDKOptions = {},
) => {
  const wrapper = async function (
    allParams: (AISDKCallParams | AISDKHarnessAgentCallParams) & SpanInfo,
  ) {
    const { span_info, ...params } = allParams;
    const tracedParams = { ...params };

    return channel.invoke(
      generateText,
      contextOptions.self,
      [tracedParams],
      createAISDKChannelContext(tracedParams, {
        aiSDK: contextOptions.aiSDK,
        denyOutputPaths: options.denyOutputPaths,
        self: contextOptions.self,
        span_info: mergeSpanInfo(span_info, {
          name,
          spanType: contextOptions.spanType,
        }),
      }),
    );
  };
  Object.defineProperty(wrapper, "name", { value: name, writable: false });
  return wrapper;
};

const wrapGenerateText = (
  generateText: AISDKGenerateFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeGenerateTextWrapper(
    aiSDKChannels.generateText,
    "generateText",
    generateText,
    { aiSDK },
    options,
  );
};

const wrapGenerateObject = (
  generateObject: AISDKGenerateFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeGenerateTextWrapper(
    aiSDKChannels.generateObject,
    "generateObject",
    generateObject,
    { aiSDK },
    options,
  );
};

const wrapGenerateImage = (
  generateImage: AISDKGenerateImageFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeGenerateImageWrapper(generateImage, { aiSDK }, options);
};

const makeGenerateImageWrapper = (
  generateImage: AISDKGenerateImageFunction,
  contextOptions: {
    aiSDK?: AISDK;
    self?: unknown;
    spanType?: SpanTypeAttribute;
  } = {},
  options: WrapAISDKOptions = {},
) => {
  const wrapper = async function (
    allParams: AISDKGenerateImageParams & SpanInfo,
  ) {
    const { span_info, ...params } = allParams;
    const tracedParams = { ...params };

    return aiSDKChannels.generateImage.invoke(
      generateImage,
      contextOptions.self,
      [tracedParams],
      createAISDKChannelContext(tracedParams, {
        aiSDK: contextOptions.aiSDK,
        denyOutputPaths: options.denyOutputPaths,
        self: contextOptions.self,
        span_info: mergeSpanInfo(span_info, {
          name: "generateImage",
          spanType: contextOptions.spanType,
        }),
      }),
    );
  };
  Object.defineProperty(wrapper, "name", {
    value: "generateImage",
    writable: false,
  });
  return wrapper;
};

const makeEmbedWrapper = (
  channel: typeof aiSDKChannels.embed | typeof aiSDKChannels.embedMany,
  name: string,
  embed: AISDKEmbedFunction,
  contextOptions: {
    aiSDK?: AISDK;
    self?: unknown;
    spanType?: SpanTypeAttribute;
  } = {},
  options: WrapAISDKOptions = {},
) => {
  const wrapper = async function (allParams: AISDKEmbedParams & SpanInfo) {
    const { span_info, ...params } = allParams;
    const tracedParams = { ...params };

    return channel.invoke(
      embed,
      contextOptions.self,
      [tracedParams],
      createAISDKChannelContext(tracedParams, {
        aiSDK: contextOptions.aiSDK,
        denyOutputPaths: options.denyOutputPaths,
        self: contextOptions.self,
        span_info: mergeSpanInfo(span_info, {
          name,
          spanType: contextOptions.spanType,
        }),
      }),
    );
  };
  Object.defineProperty(wrapper, "name", { value: name, writable: false });
  return wrapper;
};

const wrapEmbed = (
  embed: AISDKEmbedFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeEmbedWrapper(
    aiSDKChannels.embed,
    "embed",
    embed,
    { aiSDK },
    options,
  );
};

const wrapEmbedMany = (
  embedMany: AISDKEmbedFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeEmbedWrapper(
    aiSDKChannels.embedMany,
    "embedMany",
    embedMany,
    { aiSDK },
    options,
  );
};

const makeRerankWrapper = (
  rerank: AISDKRerankFunction,
  contextOptions: {
    aiSDK?: AISDK;
    self?: unknown;
    spanType?: SpanTypeAttribute;
  } = {},
  options: WrapAISDKOptions = {},
) => {
  const wrapper = async function (allParams: AISDKRerankParams & SpanInfo) {
    const { span_info, ...params } = allParams;
    const tracedParams = { ...params };

    return aiSDKChannels.rerank.invoke(
      rerank,
      contextOptions.self,
      [tracedParams],
      createAISDKChannelContext(tracedParams, {
        aiSDK: contextOptions.aiSDK,
        denyOutputPaths: options.denyOutputPaths,
        self: contextOptions.self,
        span_info: mergeSpanInfo(span_info, {
          name: "rerank",
          spanType: contextOptions.spanType,
        }),
      }),
    );
  };
  Object.defineProperty(wrapper, "name", { value: "rerank", writable: false });
  return wrapper;
};

const wrapRerank = (
  rerank: AISDKRerankFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeRerankWrapper(rerank, { aiSDK }, options);
};

const makeStreamWrapper = (
  channel:
    | typeof aiSDKChannels.streamText
    | typeof aiSDKChannels.streamObject
    | typeof aiSDKChannels.agentStream
    | typeof harnessAgentChannels.stream
    | typeof harnessAgentChannels.continueStream
    | typeof aiSDKChannels.toolLoopAgentStream
    | typeof workflowAgentChannels.stream,
  name: string,
  streamText: AISDKStreamFunction | AISDKHarnessAgentStreamFunction,
  contextOptions: {
    aiSDK?: AISDK;
    self?: unknown;
    spanType?: SpanTypeAttribute;
  } = {},
  options: WrapAISDKOptions = {},
) => {
  const wrapper = function (
    allParams: (AISDKCallParams | AISDKHarnessAgentCallParams) & SpanInfo,
  ) {
    const { span_info, ...params } = allParams;
    const tracedParams = { ...params };
    const context = createAISDKChannelContext(tracedParams, {
      aiSDK: contextOptions.aiSDK,
      denyOutputPaths: options.denyOutputPaths,
      self: contextOptions.self,
      span_info: mergeSpanInfo(span_info, {
        name,
        spanType: contextOptions.spanType,
      }),
    });

    return channel.invoke(
      streamText,
      contextOptions.self,
      [tracedParams],
      context,
    );
  };
  Object.defineProperty(wrapper, "name", { value: name, writable: false });
  return wrapper;
};

const wrapStreamText = (
  streamText: AISDKStreamFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeStreamWrapper(
    aiSDKChannels.streamText,
    "streamText",
    streamText,
    { aiSDK },
    options,
  );
};

const wrapStreamObject = (
  streamObject: AISDKStreamFunction,
  options: WrapAISDKOptions = {},
  aiSDK?: AISDK,
) => {
  return makeStreamWrapper(
    aiSDKChannels.streamObject,
    "streamObject",
    streamObject,
    { aiSDK },
    options,
  );
};

function mergeSpanInfo(
  spanInfo: SpanInfo["span_info"] | undefined,
  defaults: {
    name?: string;
    spanType?: SpanTypeAttribute;
  },
): SpanInfo["span_info"] | undefined {
  if (
    defaults.name === undefined &&
    defaults.spanType === undefined &&
    spanInfo === undefined
  ) {
    return undefined;
  }

  return {
    ...spanInfo,
    ...(spanInfo?.name ? {} : defaults.name ? { name: defaults.name } : {}),
    ...(defaults.spanType !== undefined || spanInfo?.spanAttributes
      ? {
          spanAttributes: {
            ...(defaults.spanType !== undefined
              ? { type: defaults.spanType }
              : {}),
            ...(spanInfo?.spanAttributes ?? {}),
          },
        }
      : {}),
  };
}

function createAISDKChannelContext<TParams extends Record<string, unknown>>(
  params: TParams,
  context: {
    aiSDK?: AISDK;
    denyOutputPaths?: string[];
    self?: unknown;
    span_info?: SpanInfo["span_info"];
  } = {},
) {
  return {
    arguments: [params] as [TParams],
    ...(context.aiSDK ? { aiSDK: context.aiSDK } : {}),
    ...(context.denyOutputPaths
      ? { denyOutputPaths: context.denyOutputPaths }
      : {}),
    ...(context.self !== undefined ? { self: context.self } : {}),
    ...(context.span_info ? { span_info: context.span_info } : {}),
  };
}
