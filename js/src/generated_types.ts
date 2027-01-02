// Auto-generated file (content hash dd7cb69ff5a5db0e) -- do not modify

import { z } from "zod/v3";

export const AclObjectType = z.union([
  z.enum([
    "organization",
    "project",
    "experiment",
    "dataset",
    "prompt",
    "prompt_session",
    "group",
    "role",
    "org_member",
    "project_log",
    "org_project",
    "org_audit_logs",
    "project_group",
    "project_group_projects",
    "ai_secret",
    "org_ai_secret",
    "org_account",
  ]),
  z.null(),
]);
export type AclObjectTypeType = z.infer<typeof AclObjectType>;
export const Permission = z.enum([
  "create",
  "read",
  "update",
  "delete",
  "create_acls",
  "read_acls",
  "update_acls",
  "delete_acls",
]);
export type PermissionType = z.infer<typeof Permission>;
export const Acl = z.object({
  id: z.string().uuid(),
  object_type: AclObjectType.and(z.string()),
  object_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  group_id: z.union([z.string(), z.null()]).optional(),
  permission: Permission.and(z.union([z.string(), z.null()])).optional(),
  restrict_object_type: AclObjectType.and(z.unknown()).optional(),
  role_id: z.union([z.string(), z.null()]).optional(),
  _object_org_id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
});
export type AclType = z.infer<typeof Acl>;
export const Agent = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  slug: z.string(),
  kind: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
});
export type AgentType = z.infer<typeof Agent>;
export const AISecret = z.object({
  id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  updated_at: z.union([z.string(), z.null()]).optional(),
  secret_updated_at: z.union([z.string(), z.null()]).optional(),
  org_id: z.string().uuid(),
  name: z.string(),
  type: z.union([z.string(), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  secret_updated_by_user_id: z.union([z.string(), z.null()]).optional(),
  preview_secret: z.union([z.string(), z.null()]).optional(),
});
export type AISecretType = z.infer<typeof AISecret>;
export const ResponseFormatJsonSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  schema: z
    .union([z.object({}).partial().passthrough(), z.string()])
    .optional(),
  strict: z.union([z.boolean(), z.null()]).optional(),
});
export type ResponseFormatJsonSchemaType = z.infer<
  typeof ResponseFormatJsonSchema
>;
export const ResponseFormatNullish = z.union([
  z.object({ type: z.literal("json_object") }),
  z.object({
    type: z.literal("json_schema"),
    json_schema: ResponseFormatJsonSchema,
  }),
  z.object({ type: z.literal("text") }),
  z.null(),
]);
export type ResponseFormatNullishType = z.infer<typeof ResponseFormatNullish>;
export const AnyModelParams = z.object({
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number(),
  max_completion_tokens: z.number().optional(),
  frequency_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
  response_format: ResponseFormatNullish.optional(),
  tool_choice: z
    .union([
      z.literal("auto"),
      z.literal("none"),
      z.literal("required"),
      z.object({
        type: z.literal("function"),
        function: z.object({ name: z.string() }),
      }),
    ])
    .optional(),
  function_call: z
    .union([
      z.literal("auto"),
      z.literal("none"),
      z.object({ name: z.string() }),
    ])
    .optional(),
  n: z.number().optional(),
  stop: z.array(z.string()).optional(),
  reasoning_effort: z
    .enum(["none", "minimal", "low", "medium", "high"])
    .optional(),
  chat_template_kwargs: z
    .object({ enable_thinking: z.boolean() })
    .partial()
    .passthrough()
    .optional(),
  verbosity: z.enum(["low", "medium", "high"]).optional(),
  service_tier: z.string().optional(),
  top_k: z.number().optional(),
  stop_sequences: z.array(z.string()).optional(),
  reasoning_enabled: z.boolean().optional(),
  reasoning_budget: z.number().optional(),
  max_tokens_to_sample: z.number().optional(),
  maxOutputTokens: z.number().optional(),
  topP: z.number().optional(),
  topK: z.number().optional(),
  use_cache: z.boolean().optional(),
  reasoning_mode: z.literal("between_tools").optional(),
});
export type AnyModelParamsType = z.infer<typeof AnyModelParams>;
export const ApiKey = z.object({
  id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  preview_name: z.string(),
  user_id: z.union([z.string(), z.null()]).optional(),
  user_email: z.union([z.string(), z.null()]).optional(),
  user_given_name: z.union([z.string(), z.null()]).optional(),
  user_family_name: z.union([z.string(), z.null()]).optional(),
  org_id: z.union([z.string(), z.null()]).optional(),
  last_used_at: z.union([z.string(), z.null()]).optional(),
  expires_at: z.union([z.string(), z.null()]).optional(),
});
export type ApiKeyType = z.infer<typeof ApiKey>;
export const TriggeredFunctionState = z.object({
  triggered_xact_id: z.string(),
  completed_xact_id: z.union([z.string(), z.null()]).optional(),
  idempotency_key: z.union([z.string(), z.null()]).optional(),
  attempts: z.number().int().gte(0).optional().default(0),
  scope: z.union([
    z.object({ type: z.literal("span") }),
    z.object({ type: z.literal("trace") }),
    z.object({ type: z.literal("group"), key: z.string(), value: z.string() }),
  ]),
});
export type TriggeredFunctionStateType = z.infer<typeof TriggeredFunctionState>;
export const AsyncScoringState = z.union([
  z.object({
    status: z.literal("enabled"),
    token: z.string(),
    function_ids: z.array(z.unknown()),
    skip_logging: z.union([z.boolean(), z.null()]).optional(),
    triggered_functions: z
      .union([z.record(TriggeredFunctionState), z.null()])
      .optional(),
    last_triggered_xact_id: z
      .union([z.string(), z.number(), z.null()])
      .optional(),
  }),
  z.object({ status: z.literal("disabled") }),
  z.null(),
  z.null(),
]);
export type AsyncScoringStateType = z.infer<typeof AsyncScoringState>;
export const AsyncScoringControl = z.union([
  z.object({
    kind: z.literal("score_update"),
    token: z.string().optional(),
    triggered_xact_id: z.string().optional(),
  }),
  z.object({ kind: z.literal("state_override"), state: AsyncScoringState }),
  z.object({ kind: z.literal("state_force_reselect") }),
  z.object({ kind: z.literal("state_enabled_force_rescore") }),
  z.object({
    kind: z.literal("trigger_functions"),
    triggered_functions: z
      .array(
        z.object({
          function_id: z.unknown().optional(),
          scope: z.union([
            z.object({ type: z.literal("span") }),
            z.object({ type: z.literal("trace") }),
          ]),
          idempotency_key: z.string().optional(),
          triggered_xact_id: z.union([z.string(), z.number()]).optional(),
        })
      )
      .min(1),
  }),
  z.object({
    kind: z.literal("complete_triggered_functions"),
    function_ids: z.array(z.unknown()).min(1),
    triggered_xact_id: z.string(),
  }),
  z.object({
    kind: z.literal("mark_attempt_failed"),
    function_ids: z.array(z.unknown()).min(1),
  }),
]);
export type AsyncScoringControlType = z.infer<typeof AsyncScoringControl>;
export const BraintrustAttachmentReference = z.object({
  type: z.literal("braintrust_attachment"),
  filename: z.string().min(1),
  content_type: z.string().min(1),
  key: z.string().min(1),
});
export type BraintrustAttachmentReferenceType = z.infer<
  typeof BraintrustAttachmentReference
>;
export const ExternalAttachmentReference = z.object({
  type: z.literal("external_attachment"),
  filename: z.string().min(1),
  content_type: z.string().min(1),
  url: z.string().min(1),
});
export type ExternalAttachmentReferenceType = z.infer<
  typeof ExternalAttachmentReference
>;
export const AttachmentReference = z.discriminatedUnion("type", [
  BraintrustAttachmentReference,
  ExternalAttachmentReference,
]);
export type AttachmentReferenceType = z.infer<typeof AttachmentReference>;
export const UploadStatus = z.enum(["uploading", "done", "error"]);
export type UploadStatusType = z.infer<typeof UploadStatus>;
export const AttachmentStatus = z.object({
  upload_status: UploadStatus,
  error_message: z.string().optional(),
});
export type AttachmentStatusType = z.infer<typeof AttachmentStatus>;
export const AutomationStatus = z.enum(["active", "paused"]);
export type AutomationStatusType = z.infer<typeof AutomationStatus>;
export const FunctionTypeEnum = z.enum([
  "llm",
  "scorer",
  "task",
  "tool",
  "custom_view",
  "preprocessor",
  "facet",
  "classifier",
  "tag",
  "parameters",
  "sandbox",
]);
export type FunctionTypeEnumType = z.infer<typeof FunctionTypeEnum>;
export const FacetPreprocessorId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
  }),
  z.object({ type: z.literal("inline"), code: z.string().min(1) }),
  z.null(),
]);
export type FacetPreprocessorIdType = z.infer<typeof FacetPreprocessorId>;
export const SavedFunctionId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
  }),
]);
export type SavedFunctionIdType = z.infer<typeof SavedFunctionId>;
export const TopicMapGenerationSettings = z.object({
  algorithm: z.enum(["hdbscan", "kmeans", "community"]),
  dimension_reduction: z.enum(["umap", "pca", "none"]),
  sample_size: z.number().int().gt(0).optional(),
  n_clusters: z.number().int().gt(0).optional(),
  min_cluster_size: z.number().int().gt(0).optional(),
  min_samples: z.number().int().gt(0).optional(),
  hierarchy_threshold: z.number().int().gt(0).optional(),
  naming_model: z.string().optional(),
});
export type TopicMapGenerationSettingsType = z.infer<
  typeof TopicMapGenerationSettings
>;
export const TopicMapData = z.object({
  type: z.literal("topic_map"),
  source_facet: z.string(),
  source_facet_function: SavedFunctionId.and(z.unknown()).optional(),
  embedding_model: z.string(),
  bundle_key: z.string().optional(),
  report_key: z.string().optional(),
  topic_names: z.record(z.string()).optional(),
  generation_settings: TopicMapGenerationSettings.optional(),
  disable_reconciliation: z.boolean().optional(),
  reconcile_mode: z.enum(["evolve", "names_only"]).optional(),
  distance_threshold: z.number().optional(),
  btql_filter: z.string().optional(),
  automation_btql_filter: z.string().optional(),
});
export type TopicMapDataType = z.infer<typeof TopicMapData>;
export const BatchedFacetData = z.object({
  type: z.literal("batched_facet"),
  preprocessor: FacetPreprocessorId.optional(),
  facets: z.array(
    z.object({
      name: z.string(),
      prompt: z.string(),
      model: z.string().optional(),
      embedding_model: z.string().optional(),
      no_match_pattern: z.string().optional(),
    })
  ),
  topic_maps: z
    .record(
      z.array(
        z.object({
          function_name: z.string(),
          topic_map_id: z.string().optional(),
          topic_map_data: TopicMapData,
        })
      )
    )
    .optional(),
});
export type BatchedFacetDataType = z.infer<typeof BatchedFacetData>;
export const BraintrustModelParams = z
  .object({
    use_cache: z.boolean(),
    reasoning_mode: z.literal("between_tools"),
    reasoning_enabled: z.boolean(),
    reasoning_budget: z.number(),
  })
  .partial();
export type BraintrustModelParamsType = z.infer<typeof BraintrustModelParams>;
export const CallEvent = z.union([
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("text_delta"),
  }),
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("reasoning_delta"),
  }),
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("json_delta"),
  }),
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("progress"),
  }),
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("error"),
  }),
  z.object({
    id: z.string().optional(),
    data: z.string(),
    event: z.literal("console"),
  }),
  z.object({
    id: z.string().optional(),
    event: z.literal("start"),
    data: z.literal(""),
  }),
  z.object({
    id: z.string().optional(),
    event: z.literal("done"),
    data: z.literal(""),
  }),
]);
export type CallEventType = z.infer<typeof CallEvent>;
export const ChatCompletionContentPartTextWithTitle = z.object({
  text: z.string().default(""),
  type: z.literal("text"),
  cache_control: z
    .object({
      type: z.literal("ephemeral"),
      ttl: z.enum(["5m", "1h"]).optional(),
    })
    .optional(),
});
export type ChatCompletionContentPartTextWithTitleType = z.infer<
  typeof ChatCompletionContentPartTextWithTitle
>;
export const ChatCompletionContentPartImageWithTitle = z.object({
  image_url: z.object({
    url: z.string(),
    detail: z
      .union([z.literal("auto"), z.literal("low"), z.literal("high")])
      .optional(),
  }),
  type: z.literal("image_url"),
  cache_control: z
    .object({
      type: z.literal("ephemeral"),
      ttl: z.enum(["5m", "1h"]).optional(),
    })
    .optional(),
});
export type ChatCompletionContentPartImageWithTitleType = z.infer<
  typeof ChatCompletionContentPartImageWithTitle
>;
export const ChatCompletionContentPartInputAudioWithTitle = z.object({
  input_audio: z.object({ data: z.string(), format: z.enum(["wav", "mp3"]) }),
  type: z.literal("input_audio"),
  cache_control: z
    .object({
      type: z.literal("ephemeral"),
      ttl: z.enum(["5m", "1h"]).optional(),
    })
    .optional(),
});
export type ChatCompletionContentPartInputAudioWithTitleType = z.infer<
  typeof ChatCompletionContentPartInputAudioWithTitle
>;
export const ChatCompletionContentPartFileFile = z
  .object({ file_data: z.string(), filename: z.string(), file_id: z.string() })
  .partial();
export type ChatCompletionContentPartFileFileType = z.infer<
  typeof ChatCompletionContentPartFileFile
>;
export const ChatCompletionContentPartFileWithTitle = z.object({
  file: ChatCompletionContentPartFileFile,
  type: z.literal("file"),
  cache_control: z
    .object({
      type: z.literal("ephemeral"),
      ttl: z.enum(["5m", "1h"]).optional(),
    })
    .optional(),
});
export type ChatCompletionContentPartFileWithTitleType = z.infer<
  typeof ChatCompletionContentPartFileWithTitle
>;
export const ChatCompletionContentPart = z.union([
  ChatCompletionContentPartTextWithTitle,
  ChatCompletionContentPartImageWithTitle,
  ChatCompletionContentPartInputAudioWithTitle,
  ChatCompletionContentPartFileWithTitle,
]);
export type ChatCompletionContentPartType = z.infer<
  typeof ChatCompletionContentPart
>;
export const ChatCompletionContentPartText = z.object({
  text: z.string().default(""),
  type: z.literal("text"),
  cache_control: z
    .object({
      type: z.literal("ephemeral"),
      ttl: z.enum(["5m", "1h"]).optional(),
    })
    .optional(),
});
export type ChatCompletionContentPartTextType = z.infer<
  typeof ChatCompletionContentPartText
>;
export const ChatCompletionMessageToolCall = z.object({
  id: z.string(),
  function: z.object({ arguments: z.string(), name: z.string() }),
  type: z.literal("function"),
});
export type ChatCompletionMessageToolCallType = z.infer<
  typeof ChatCompletionMessageToolCall
>;
export const ChatCompletionMessageReasoning = z
  .object({ id: z.string(), content: z.string() })
  .partial();
export type ChatCompletionMessageReasoningType = z.infer<
  typeof ChatCompletionMessageReasoning
>;
export const ChatCompletionMessageParam = z.union([
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("system"),
    name: z.string().optional(),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPart)]),
    role: z.literal("user"),
    name: z.string().optional(),
  }),
  z.object({
    role: z.literal("assistant"),
    content: z
      .union([z.string(), z.array(ChatCompletionContentPartText), z.null()])
      .optional(),
    function_call: z
      .object({ arguments: z.string(), name: z.string() })
      .optional(),
    name: z.string().optional(),
    tool_calls: z.array(ChatCompletionMessageToolCall).optional(),
    reasoning: z.array(ChatCompletionMessageReasoning).optional(),
    reasoning_signature: z.string().optional(),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("tool"),
    tool_call_id: z.string().default(""),
  }),
  z.object({
    content: z.union([z.string(), z.null()]),
    name: z.string(),
    role: z.literal("function"),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("developer"),
    name: z.string().optional(),
  }),
  z.object({
    role: z.literal("model"),
    content: z.union([z.string(), z.null()]).optional(),
  }),
]);
export type ChatCompletionMessageParamType = z.infer<
  typeof ChatCompletionMessageParam
>;
export const ChatCompletionOpenAIMessageParam = z.union([
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("system"),
    name: z.string().optional(),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPart)]),
    role: z.literal("user"),
    name: z.string().optional(),
  }),
  z.object({
    role: z.literal("assistant"),
    content: z
      .union([z.string(), z.array(ChatCompletionContentPartText), z.null()])
      .optional(),
    function_call: z
      .object({ arguments: z.string(), name: z.string() })
      .optional(),
    name: z.string().optional(),
    tool_calls: z.array(ChatCompletionMessageToolCall).optional(),
    reasoning: z.array(ChatCompletionMessageReasoning).optional(),
    reasoning_signature: z.string().optional(),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("tool"),
    tool_call_id: z.string().default(""),
  }),
  z.object({
    content: z.union([z.string(), z.null()]),
    name: z.string(),
    role: z.literal("function"),
  }),
  z.object({
    content: z.union([z.string(), z.array(ChatCompletionContentPartText)]),
    role: z.literal("developer"),
    name: z.string().optional(),
  }),
]);
export type ChatCompletionOpenAIMessageParamType = z.infer<
  typeof ChatCompletionOpenAIMessageParam
>;
export const ChatCompletionTool = z.object({
  function: z.object({
    name: z.string(),
    description: z.string().optional(),
    parameters: z.object({}).partial().passthrough().optional(),
  }),
  type: z.literal("function"),
});
export type ChatCompletionToolType = z.infer<typeof ChatCompletionTool>;
export const CodeBundle = z.object({
  runtime_context: z.object({
    runtime: z.enum(["node", "python", "browser", "quickjs"]),
    version: z.string(),
  }),
  location: z.union([
    z.object({
      type: z.literal("experiment"),
      eval_name: z.string(),
      position: z.union([
        z.object({ type: z.literal("task") }),
        z.object({ type: z.literal("scorer"), index: z.number().int().gte(0) }),
        z.object({
          type: z.literal("classifier"),
          index: z.number().int().gte(0),
        }),
      ]),
    }),
    z.object({ type: z.literal("function"), index: z.number().int().gte(0) }),
    z.object({
      type: z.literal("sandbox"),
      sandbox_spec: z.union([
        z.object({ provider: z.literal("modal"), snapshot_ref: z.string() }),
        z.object({ provider: z.literal("lambda") }),
      ]),
      entrypoints: z.array(z.string()).optional(),
      eval_name: z.string(),
      parameters: z.object({}).partial().passthrough().optional(),
      evaluator_definition: z.unknown().optional(),
    }),
  ]),
  bundle_id: z.union([z.string(), z.null()]).optional(),
  preview: z.union([z.string(), z.null()]).optional(),
});
export type CodeBundleType = z.infer<typeof CodeBundle>;
export const Dataset = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  user_id: z.union([z.string(), z.null()]).optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  url_slug: z.string(),
});
export type DatasetType = z.infer<typeof Dataset>;
export const ObjectReferenceNullish = z.union([
  z.object({
    object_type: z.enum([
      "project_logs",
      "experiment",
      "dataset",
      "prompt",
      "function",
      "prompt_session",
    ]),
    object_id: z.string().uuid(),
    id: z.string(),
    _xact_id: z.union([z.string(), z.null()]).optional(),
    created: z.union([z.string(), z.null()]).optional(),
  }),
  z.null(),
]);
export type ObjectReferenceNullishType = z.infer<typeof ObjectReferenceNullish>;
export const DatasetEvent = z.object({
  id: z.string(),
  _xact_id: z.string(),
  created: z.string().datetime({ offset: true }),
  _pagination_key: z.union([z.string(), z.null()]).optional(),
  project_id: z.string().uuid(),
  dataset_id: z.string().uuid(),
  input: z.unknown().optional(),
  expected: z.unknown().optional(),
  metadata: z
    .union([
      z
        .object({
          model: z.union([z.string(), z.null()]),
          requested_service_tier: z.union([z.string(), z.null()]),
          served_service_tier: z.union([z.string(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  span_id: z.string(),
  root_span_id: z.string(),
  is_root: z.union([z.boolean(), z.null()]).optional(),
  origin: ObjectReferenceNullish.optional(),
  comments: z.union([z.array(z.unknown()), z.null()]).optional(),
  audit_data: z.union([z.array(z.unknown()), z.null()]).optional(),
  facets: z
    .union([z.record(z.union([z.string(), z.null()])), z.null()])
    .optional(),
  classifications: z
    .union([
      z.record(
        z.array(
          z.object({
            id: z.string(),
            label: z.string().optional(),
            confidence: z.union([z.number(), z.null()]).optional(),
            metadata: z
              .union([z.object({}).partial().passthrough(), z.null()])
              .optional(),
            source: SavedFunctionId.and(
              z.union([
                z.object({
                  type: z.literal("function"),
                  id: z.string(),
                  version: z.string().optional(),
                }),
                z.object({
                  type: z.literal("global"),
                  name: z.string(),
                  function_type: FunctionTypeEnum.optional().default("scorer"),
                }),
                z.null(),
              ])
            ).optional(),
          })
        )
      ),
      z.null(),
    ])
    .optional(),
});
export type DatasetEventType = z.infer<typeof DatasetEvent>;
export const DatasetSnapshot = z.object({
  id: z.string().uuid(),
  dataset_id: z.string().uuid(),
  name: z.string(),
  description: z.union([z.string(), z.null()]),
  xact_id: z.string(),
  created: z.union([z.string(), z.null()]),
});
export type DatasetSnapshotType = z.infer<typeof DatasetSnapshot>;
export const EnvVar = z.object({
  id: z.string().uuid(),
  object_type: z.enum(["organization", "project", "function", "mcp_server"]),
  object_id: z.string().uuid(),
  name: z.string(),
  created: z.union([z.string(), z.null()]).optional(),
  secret_updated_at: z.union([z.string(), z.null()]).optional(),
  secret_updated_by_user_id: z.union([z.string(), z.null()]).optional(),
  used: z.union([z.string(), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  preview_secret: z.union([z.string(), z.null()]).optional(),
  secret_type: z.union([z.string(), z.null()]).optional(),
  secret_category: z
    .enum([
      "env_var",
      "ai_provider",
      "sandbox_provider",
      "world_service",
      "automation_integration",
    ])
    .optional()
    .default("env_var"),
});
export type EnvVarType = z.infer<typeof EnvVar>;
export const RepoInfo = z.union([
  z
    .object({
      commit: z.union([z.string(), z.null()]),
      branch: z.union([z.string(), z.null()]),
      tag: z.union([z.string(), z.null()]),
      dirty: z.union([z.boolean(), z.null()]),
      author_name: z.union([z.string(), z.null()]),
      author_email: z.union([z.string(), z.null()]),
      commit_message: z.union([z.string(), z.null()]),
      commit_time: z.union([z.string(), z.null()]),
      git_diff: z.union([z.string(), z.null()]),
    })
    .partial(),
  z.null(),
]);
export type RepoInfoType = z.infer<typeof RepoInfo>;
export const Experiment = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  repo_info: RepoInfo.optional(),
  commit: z.union([z.string(), z.null()]).optional(),
  base_exp_id: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  dataset_id: z.union([z.string(), z.null()]).optional(),
  dataset_version: z.union([z.string(), z.null()]).optional(),
  internal_metadata: z
    .union([
      z
        .object({
          dataset_filter: z.union([
            z.object({}).partial().passthrough(),
            z.null(),
          ]),
          remote_eval_parameters: z.union([
            z.object({}).partial().passthrough(),
            z.null(),
          ]),
          remote_eval_parameters_project_id: z.union([z.string(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  parameters_id: z.union([z.string(), z.null()]).optional(),
  parameters_version: z.union([z.string(), z.null()]).optional(),
  public: z.boolean(),
  user_id: z.union([z.string(), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
});
export type ExperimentType = z.infer<typeof Experiment>;
export const SpanType = z.union([
  z.enum([
    "llm",
    "score",
    "function",
    "eval",
    "task",
    "tool",
    "automation",
    "facet",
    "preprocessor",
    "classifier",
    "review",
    "decision",
    "question",
    "log",
  ]),
  z.null(),
]);
export type SpanTypeType = z.infer<typeof SpanType>;
export const SpanAttributes = z.union([
  z
    .object({
      name: z.union([z.string(), z.null()]),
      type: SpanType,
      purpose: z.union([z.literal("scorer"), z.null()]),
      log_level: z.union([
        z.enum(["trace", "debug", "info", "warn", "error", "fatal"]),
        z.null(),
      ]),
    })
    .partial()
    .passthrough(),
  z.null(),
]);
export type SpanAttributesType = z.infer<typeof SpanAttributes>;
export const ExperimentEvent = z.object({
  id: z.string(),
  _xact_id: z.string(),
  created: z.string().datetime({ offset: true }),
  _pagination_key: z.union([z.string(), z.null()]).optional(),
  project_id: z.string().uuid(),
  experiment_id: z.string().uuid(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  expected: z.unknown().optional(),
  error: z.unknown().optional(),
  scores: z
    .union([z.record(z.union([z.number(), z.null()])), z.null()])
    .optional(),
  metadata: z
    .union([
      z
        .object({
          model: z.union([z.string(), z.null()]),
          requested_service_tier: z.union([z.string(), z.null()]),
          served_service_tier: z.union([z.string(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  metrics: z.union([z.record(z.number()), z.null()]).optional(),
  context: z
    .union([
      z
        .object({
          caller_functionname: z.union([z.string(), z.null()]),
          caller_filename: z.union([z.string(), z.null()]),
          caller_lineno: z.union([z.number(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  span_id: z.string(),
  span_parents: z.union([z.array(z.string()), z.null()]).optional(),
  root_span_id: z.string(),
  span_attributes: SpanAttributes.optional(),
  is_root: z.union([z.boolean(), z.null()]).optional(),
  origin: ObjectReferenceNullish.optional(),
  comments: z.union([z.array(z.unknown()), z.null()]).optional(),
  audit_data: z.union([z.array(z.unknown()), z.null()]).optional(),
  facets: z
    .union([z.record(z.union([z.string(), z.null()])), z.null()])
    .optional(),
  classifications: z
    .union([
      z.record(
        z.array(
          z.object({
            id: z.string(),
            label: z.string().optional(),
            confidence: z.union([z.number(), z.null()]).optional(),
            metadata: z
              .union([z.object({}).partial().passthrough(), z.null()])
              .optional(),
            source: SavedFunctionId.and(
              z.union([
                z.object({
                  type: z.literal("function"),
                  id: z.string(),
                  version: z.string().optional(),
                }),
                z.object({
                  type: z.literal("global"),
                  name: z.string(),
                  function_type: FunctionTypeEnum.optional().default("scorer"),
                }),
                z.null(),
              ])
            ).optional(),
          })
        )
      ),
      z.null(),
    ])
    .optional(),
});
export type ExperimentEventType = z.infer<typeof ExperimentEvent>;
export const ExtendedSavedFunctionId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
  }),
  z.object({
    type: z.literal("slug"),
    project_id: z.string(),
    slug: z.string(),
  }),
]);
export type ExtendedSavedFunctionIdType = z.infer<
  typeof ExtendedSavedFunctionId
>;
export const FacetData = z.object({
  type: z.literal("facet"),
  preprocessor: FacetPreprocessorId.optional(),
  prompt: z.string(),
  model: z.string().optional(),
  embedding_model: z.string().optional(),
  no_match_pattern: z.string().optional(),
});
export type FacetDataType = z.infer<typeof FacetData>;
export const PromptBlockDataNullish = z.union([
  z.object({
    type: z.literal("chat"),
    messages: z.array(ChatCompletionMessageParam),
    tools: z.string().optional(),
  }),
  z.object({ type: z.literal("completion"), content: z.string() }),
  z.object({
    type: z.literal("model_request"),
    model: z.string(),
    request: z.object({}).partial().passthrough(),
  }),
  z.object({
    type: z.literal("decisions"),
    input: z.union([
      z.string(),
      z.array(
        z.object({
          role: z.enum(["system", "developer", "user", "assistant"]),
          content: z.union([
            z.string(),
            z.array(ChatCompletionContentPartText),
          ]),
        })
      ),
    ]),
    questions: z.array(
      z
        .object({ name: z.string().optional(), instructions: z.string() })
        .and(
          z.union([
            z.object({ type: z.literal("predicate") }),
            z.object({
              type: z.literal("choice"),
              choices: z.array(
                z.object({
                  value: z.union([z.string(), z.boolean()]),
                  description: z.string().optional(),
                })
              ),
            }),
            z.object({
              type: z.literal("score"),
              levels: z.array(
                z.object({
                  label: z.string(),
                  description: z.string().optional(),
                })
              ),
            }),
          ])
        )
    ),
  }),
  z.null(),
]);
export type PromptBlockDataNullishType = z.infer<typeof PromptBlockDataNullish>;
export const ModelParams = z.union([
  z
    .object({
      use_cache: z.boolean(),
      reasoning_mode: z.literal("between_tools"),
      reasoning_enabled: z.boolean(),
      reasoning_budget: z.number(),
      temperature: z.number(),
      top_p: z.number(),
      max_tokens: z.number(),
      max_completion_tokens: z.number(),
      frequency_penalty: z.number(),
      presence_penalty: z.number(),
      response_format: ResponseFormatNullish,
      tool_choice: z.union([
        z.literal("auto"),
        z.literal("none"),
        z.literal("required"),
        z.object({
          type: z.literal("function"),
          function: z.object({ name: z.string() }),
        }),
      ]),
      function_call: z.union([
        z.literal("auto"),
        z.literal("none"),
        z.object({ name: z.string() }),
      ]),
      n: z.number(),
      stop: z.array(z.string()),
      reasoning_effort: z.enum(["none", "minimal", "low", "medium", "high"]),
      chat_template_kwargs: z
        .object({ enable_thinking: z.boolean() })
        .partial()
        .passthrough(),
      verbosity: z.enum(["low", "medium", "high"]),
      service_tier: z.string(),
    })
    .partial()
    .passthrough(),
  z
    .object({
      use_cache: z.boolean().optional(),
      reasoning_mode: z.literal("between_tools").optional(),
      reasoning_enabled: z.boolean().optional(),
      reasoning_budget: z.number().optional(),
      max_tokens: z.number(),
      temperature: z.number(),
      top_p: z.number().optional(),
      top_k: z.number().optional(),
      stop_sequences: z.array(z.string()).optional(),
      max_tokens_to_sample: z.number().optional(),
    })
    .passthrough(),
  z
    .object({
      use_cache: z.boolean(),
      reasoning_mode: z.literal("between_tools"),
      reasoning_enabled: z.boolean(),
      reasoning_budget: z.number(),
      temperature: z.number(),
      maxOutputTokens: z.number(),
      topP: z.number(),
      topK: z.number(),
    })
    .partial()
    .passthrough(),
  z
    .object({
      use_cache: z.boolean(),
      reasoning_mode: z.literal("between_tools"),
      reasoning_enabled: z.boolean(),
      reasoning_budget: z.number(),
      temperature: z.number(),
      topK: z.number(),
    })
    .partial()
    .passthrough(),
  z
    .object({
      use_cache: z.boolean(),
      reasoning_mode: z.literal("between_tools"),
      reasoning_enabled: z.boolean(),
      reasoning_budget: z.number(),
    })
    .partial()
    .passthrough(),
]);
export type ModelParamsType = z.infer<typeof ModelParams>;
export const PromptOptionsNullish = z.union([
  z
    .object({
      model: z.string(),
      params: ModelParams,
      position: z.string(),
      endpoint_name: z.union([z.string(), z.null()]),
    })
    .partial(),
  z.null(),
]);
export type PromptOptionsNullishType = z.infer<typeof PromptOptionsNullish>;
export const PromptParserNullish = z.union([
  z.object({
    type: z.literal("llm_classifier"),
    use_cot: z.boolean(),
    threshold: z.number().gte(0).lte(1).optional(),
    choice_scores: z.record(z.number().gte(0).lte(1)).optional(),
    choice: z.array(z.string()).optional(),
    allow_no_match: z.boolean().optional(),
    allow_skip: z.boolean().optional(),
  }),
  z.null(),
]);
export type PromptParserNullishType = z.infer<typeof PromptParserNullish>;
export const PreprocessorId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: z.literal("preprocessor").optional().default("preprocessor"),
  }),
  z.object({ type: z.literal("inline"), code: z.string().min(1) }),
  z.null(),
]);
export type PreprocessorIdType = z.infer<typeof PreprocessorId>;
export const PromptDataNullish = z.union([
  z
    .object({
      prompt: PromptBlockDataNullish,
      options: PromptOptionsNullish,
      parser: PromptParserNullish,
      preprocessor: PreprocessorId,
      tool_functions: z.union([z.array(SavedFunctionId), z.null()]),
      template_format: z.union([
        z.enum(["mustache", "nunjucks", "none"]),
        z.null(),
      ]),
      mcp: z.union([
        z.record(
          z.union([
            z.object({
              type: z.literal("id"),
              id: z.string().uuid(),
              is_disabled: z.boolean().optional(),
              enabled_tools: z
                .union([z.array(z.string()), z.null()])
                .optional(),
            }),
            z.object({
              type: z.literal("url"),
              url: z.string(),
              is_disabled: z.boolean().optional(),
              enabled_tools: z
                .union([z.array(z.string()), z.null()])
                .optional(),
            }),
          ])
        ),
        z.null(),
      ]),
      origin: z.union([
        z
          .object({
            prompt_id: z.string(),
            project_id: z.string(),
            prompt_version: z.string(),
          })
          .partial(),
        z.null(),
      ]),
    })
    .partial(),
  z.null(),
]);
export type PromptDataNullishType = z.infer<typeof PromptDataNullish>;
export const FunctionTypeEnumNullish = z.union([
  z.enum([
    "llm",
    "scorer",
    "task",
    "tool",
    "custom_view",
    "preprocessor",
    "facet",
    "classifier",
    "tag",
    "parameters",
    "sandbox",
  ]),
  z.null(),
]);
export type FunctionTypeEnumNullishType = z.infer<
  typeof FunctionTypeEnumNullish
>;
export const FunctionIdRef = z.object({}).partial().passthrough();
export type FunctionIdRefType = z.infer<typeof FunctionIdRef>;
export const PromptBlockData = z.union([
  z.object({
    type: z.literal("chat"),
    messages: z.array(ChatCompletionMessageParam),
    tools: z.string().optional(),
  }),
  z.object({ type: z.literal("completion"), content: z.string() }),
  z.object({
    type: z.literal("model_request"),
    model: z.string(),
    request: z.object({}).partial().passthrough(),
  }),
  z.object({
    type: z.literal("decisions"),
    input: z.union([
      z.string(),
      z.array(
        z.object({
          role: z.enum(["system", "developer", "user", "assistant"]),
          content: z.union([
            z.string(),
            z.array(ChatCompletionContentPartText),
          ]),
        })
      ),
    ]),
    questions: z.array(
      z
        .object({ name: z.string().optional(), instructions: z.string() })
        .and(
          z.union([
            z.object({ type: z.literal("predicate") }),
            z.object({
              type: z.literal("choice"),
              choices: z.array(
                z.object({
                  value: z.union([z.string(), z.boolean()]),
                  description: z.string().optional(),
                })
              ),
            }),
            z.object({
              type: z.literal("score"),
              levels: z.array(
                z.object({
                  label: z.string(),
                  description: z.string().optional(),
                })
              ),
            }),
          ])
        )
    ),
  }),
]);
export type PromptBlockDataType = z.infer<typeof PromptBlockData>;
export const GraphNode = z.union([
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("function"),
    function: FunctionIdRef,
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("input"),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("output"),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("literal"),
    value: z.unknown().optional(),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("btql"),
    expr: z.string(),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("gate"),
    condition: z.union([z.string(), z.null()]).optional(),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("aggregator"),
  }),
  z.object({
    description: z.union([z.string(), z.null()]).optional(),
    position: z
      .union([z.object({ x: z.number(), y: z.number() }), z.null()])
      .optional(),
    type: z.literal("prompt_template"),
    prompt: PromptBlockData,
  }),
]);
export type GraphNodeType = z.infer<typeof GraphNode>;
export const GraphEdge = z.object({
  source: z.object({ node: z.string().max(1024), variable: z.string() }),
  target: z.object({ node: z.string().max(1024), variable: z.string() }),
  purpose: z.enum(["control", "data", "messages"]),
});
export type GraphEdgeType = z.infer<typeof GraphEdge>;
export const GraphData = z.object({
  type: z.literal("graph"),
  nodes: z.record(GraphNode),
  edges: z.record(GraphEdge),
});
export type GraphDataType = z.infer<typeof GraphData>;
export const FunctionData = z.union([
  z.object({ type: z.literal("prompt") }),
  z.object({
    type: z.literal("code"),
    data: z.union([
      z.object({ type: z.literal("bundle") }).and(CodeBundle),
      z.object({
        type: z.literal("inline"),
        runtime_context: z.object({
          runtime: z.enum(["node", "python", "browser", "quickjs"]),
          version: z.string(),
          sdk_major_version: z.union([z.literal(3), z.literal(4)]).optional(),
        }),
        code: z.string(),
        code_hash: z.string().optional(),
      }),
    ]),
  }),
  GraphData,
  z.object({
    type: z.literal("remote_eval"),
    endpoint: z.string(),
    eval_name: z.string(),
    parameters: z.object({}).partial().passthrough(),
    parameters_version: z.union([z.string(), z.null()]).optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
    config: z
      .union([z.object({}).partial().passthrough(), z.null()])
      .optional(),
  }),
  FacetData,
  BatchedFacetData,
  z.object({
    type: z.literal("parameters"),
    data: z.object({}).partial().passthrough(),
    __schema: z.object({
      type: z.literal("object"),
      properties: z.record(z.object({}).partial().passthrough()),
      required: z.array(z.string()).optional(),
      additionalProperties: z.boolean().optional(),
    }),
  }),
  TopicMapData.and(z.unknown()),
  z.object({
    type: z.literal("conversation"),
    config: z.union([
      z.object({
        initiator: z
          .enum(["agent", "simulated_user"])
          .optional()
          .default("agent"),
        timeout_seconds: z
          .number()
          .int()
          .gte(15)
          .lte(3600)
          .optional()
          .default(600),
        modality: z.literal("voice").optional().default("voice"),
        agent: z.union([
          z.object({
            type: z.literal("livekit"),
            server_url: z.string().min(1),
            agent_name: z.string().min(1),
          }),
          z.object({
            type: z.literal("websocket"),
            authentication: z.enum(["none", "basic"]).optional(),
            credentials_secret: z.string().min(1).optional(),
            server_url: z.string().min(1),
          }),
          z.object({
            type: z.literal("phone"),
            phone_number: z.string().regex(/^\+[1-9]\d{7,14}$/),
          }),
          z.object({
            type: z.literal("sip"),
            uri: z.string().regex(/^sips?:[^\s]+$/),
          }),
        ]),
      }),
      z.object({
        initiator: z
          .enum(["agent", "simulated_user"])
          .optional()
          .default("agent"),
        timeout_seconds: z
          .number()
          .int()
          .gte(15)
          .lte(3600)
          .optional()
          .default(600),
        modality: z.literal("text"),
        agent: z.union([
          z.object({
            type: z.literal("livekit"),
            server_url: z.string().min(1),
            agent_name: z.string().min(1),
          }),
          z.object({
            type: z.literal("acp"),
            command: z.string().min(1),
            args: z.array(z.string()).optional().default([]),
            cwd: z.string().regex(/^(?:[\/]|[A-Za-z]:[\\\/]|\\\\)/),
            permissions: z.literal("deny").optional().default("deny"),
          }),
        ]),
      }),
    ]),
  }),
  z.object({
    type: z.literal("turn"),
    config: z.object({
      agent: z
        .object({
          id: z.string().uuid(),
          slug: z.string().min(1),
          model: z.object({
            harness: z.enum(["codex", "pi", "claude-code"]),
            model: z.string().min(1),
            endpointName: z.string().min(1).optional(),
            serviceTier: z.enum(["default", "priority"]).optional(),
            reasoningEffort: z
              .enum([
                "none",
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
              ])
              .optional(),
          }),
        })
        .partial(),
    }),
  }),
]);
export type FunctionDataType = z.infer<typeof FunctionData>;
export const Function = z.object({
  id: z.string().uuid(),
  _xact_id: z.string(),
  project_id: z.string().uuid(),
  log_id: z.literal("p"),
  org_id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  prompt_data: PromptDataNullish.optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  function_type: FunctionTypeEnumNullish.optional(),
  function_data: FunctionData,
  origin: z
    .union([
      z.object({
        object_type: AclObjectType.and(z.string()),
        object_id: z.string().uuid(),
        internal: z.union([z.boolean(), z.null()]).optional(),
      }),
      z.null(),
    ])
    .optional(),
  function_schema: z
    .union([
      z.object({ parameters: z.unknown(), returns: z.unknown() }).partial(),
      z.null(),
    ])
    .optional(),
});
export type FunctionType = z.infer<typeof Function>;
export const FunctionFormat = z.enum([
  "llm",
  "code",
  "global",
  "graph",
  "topic_map",
  "conversation",
  "turn",
]);
export type FunctionFormatType = z.infer<typeof FunctionFormat>;
export const PromptData = z
  .object({
    prompt: PromptBlockDataNullish,
    options: PromptOptionsNullish,
    parser: PromptParserNullish,
    preprocessor: PreprocessorId,
    tool_functions: z.union([z.array(SavedFunctionId), z.null()]),
    template_format: z.union([
      z.enum(["mustache", "nunjucks", "none"]),
      z.null(),
    ]),
    mcp: z.union([
      z.record(
        z.union([
          z.object({
            type: z.literal("id"),
            id: z.string().uuid(),
            is_disabled: z.boolean().optional(),
            enabled_tools: z.union([z.array(z.string()), z.null()]).optional(),
          }),
          z.object({
            type: z.literal("url"),
            url: z.string(),
            is_disabled: z.boolean().optional(),
            enabled_tools: z.union([z.array(z.string()), z.null()]).optional(),
          }),
        ])
      ),
      z.null(),
    ]),
    origin: z.union([
      z
        .object({
          prompt_id: z.string(),
          project_id: z.string(),
          prompt_version: z.string(),
        })
        .partial(),
      z.null(),
    ]),
  })
  .partial();
export type PromptDataType = z.infer<typeof PromptData>;
export const FunctionId = z.union([
  z.object({ function_id: z.string(), version: z.string().optional() }),
  z.object({
    project_name: z.string(),
    slug: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    global_function: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
  }),
  z.object({
    prompt_session_id: z.string(),
    prompt_session_function_id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    inline_context: z.object({
      runtime: z.enum(["node", "python", "browser", "quickjs"]),
      version: z.string(),
      sdk_major_version: z.union([z.literal(3), z.literal(4)]).optional(),
    }),
    code: z.string(),
    function_type: FunctionTypeEnum.and(z.unknown()).optional(),
    name: z.union([z.string(), z.null()]).optional(),
  }),
  z.object({
    inline_prompt: PromptData.optional(),
    inline_function: z.object({}).partial().passthrough(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
    name: z.union([z.string(), z.null()]).optional(),
  }),
  z.object({
    inline_prompt: PromptData,
    function_type: FunctionTypeEnum.optional().default("scorer"),
    name: z.union([z.string(), z.null()]).optional(),
  }),
]);
export type FunctionIdType = z.infer<typeof FunctionId>;
export const FunctionObjectType = z.enum([
  "prompt",
  "tool",
  "scorer",
  "task",
  "workflow",
  "custom_view",
  "preprocessor",
  "facet",
  "classifier",
  "parameters",
  "sandbox",
]);
export type FunctionObjectTypeType = z.infer<typeof FunctionObjectType>;
export const FunctionOutputType = z.enum([
  "completion",
  "score",
  "facet",
  "classification",
  "any",
]);
export type FunctionOutputTypeType = z.infer<typeof FunctionOutputType>;
export const GitMetadataSettings = z.object({
  collect: z.enum(["all", "none", "some"]),
  fields: z
    .array(
      z.enum([
        "commit",
        "branch",
        "tag",
        "dirty",
        "author_name",
        "author_email",
        "commit_message",
        "commit_time",
        "git_diff",
      ])
    )
    .optional(),
});
export type GitMetadataSettingsType = z.infer<typeof GitMetadataSettings>;
export const Group = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  member_users: z.union([z.array(z.string().uuid()), z.null()]).optional(),
  member_groups: z.union([z.array(z.string().uuid()), z.null()]).optional(),
});
export type GroupType = z.infer<typeof Group>;
export const GroupScope = z.object({
  type: z.literal("group"),
  group_by: z.string(),
  interval_seconds: z.number().gte(1).optional(),
  max_traces: z.number().int().gte(1).lte(64).optional(),
  placement: z.enum(["first", "each"]),
  idle_seconds: z.number().optional(),
});
export type GroupScopeType = z.infer<typeof GroupScope>;
export const IfExists = z.enum(["error", "ignore", "replace"]);
export type IfExistsType = z.infer<typeof IfExists>;
export const ImageRenderingMode = z.union([
  z.enum(["auto", "click_to_load", "blocked"]),
  z.null(),
]);
export type ImageRenderingModeType = z.infer<typeof ImageRenderingMode>;
export const InvokeParent = z.union([
  z.object({
    object_type: z.enum(["project_logs", "experiment", "playground_logs"]),
    object_id: z.string(),
    row_ids: z
      .union([
        z.object({
          id: z.string(),
          span_id: z.string(),
          root_span_id: z.string(),
        }),
        z.null(),
      ])
      .optional(),
    propagated_event: z
      .union([z.object({}).partial().passthrough(), z.null()])
      .optional(),
  }),
  z.string(),
]);
export type InvokeParentType = z.infer<typeof InvokeParent>;
export const StreamingMode = z.union([
  z.enum(["auto", "parallel", "json", "text"]),
  z.null(),
]);
export type StreamingModeType = z.infer<typeof StreamingMode>;
export const InvokeFunction = FunctionId.and(
  z
    .object({
      request_source: z.string(),
      input: z.unknown(),
      input_is_row: z.boolean(),
      expected: z.unknown(),
      metadata: z.union([z.object({}).partial().passthrough(), z.null()]),
      tags: z.union([z.array(z.string()), z.null()]),
      messages: z.array(ChatCompletionMessageParam),
      parent: InvokeParent,
      stream: z.union([z.boolean(), z.null()]),
      mode: StreamingMode,
      strict: z.union([z.boolean(), z.null()]),
      mcp_auth: z.record(z.object({ oauth_token: z.string() }).partial()),
      overrides: z.union([z.object({}).partial().passthrough(), z.null()]),
      endpoint_name: z.union([z.string(), z.null()]),
    })
    .partial()
);
export type InvokeFunctionType = z.infer<typeof InvokeFunction>;
export const MCPServer = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  url: z.string(),
});
export type MCPServerType = z.infer<typeof MCPServer>;
export const MessageRole = z.enum([
  "system",
  "user",
  "assistant",
  "function",
  "tool",
  "model",
  "developer",
]);
export type MessageRoleType = z.infer<typeof MessageRole>;
export const NamedScore = z.object({
  name: z.string(),
  score: z.union([z.number(), z.boolean(), z.null()]).optional(),
  metadata: z.object({}).partial().passthrough().optional(),
});
export type NamedScoreType = z.infer<typeof NamedScore>;
export const NullableSavedFunctionId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: FunctionTypeEnum.optional().default("scorer"),
  }),
  z.null(),
]);
export type NullableSavedFunctionIdType = z.infer<
  typeof NullableSavedFunctionId
>;
export const ObjectReference = z.object({
  object_type: z.enum([
    "project_logs",
    "experiment",
    "dataset",
    "prompt",
    "function",
    "prompt_session",
  ]),
  object_id: z.string().uuid(),
  id: z.string(),
  _xact_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
});
export type ObjectReferenceType = z.infer<typeof ObjectReference>;
export const SpanScope = z.object({ type: z.literal("span") });
export type SpanScopeType = z.infer<typeof SpanScope>;
export const TraceScope = z.object({
  type: z.literal("trace"),
  idle_seconds: z.number().optional(),
});
export type TraceScopeType = z.infer<typeof TraceScope>;
export const OnlineScoreConfig = z.union([
  z.object({
    status: AutomationStatus.optional(),
    service_tier: z.enum(["standard", "flex"]).optional(),
    sampling_rate: z.number().gte(0).lte(1),
    scorers: z.array(SavedFunctionId),
    btql_filter: z.union([z.string(), z.null()]).optional(),
    apply_to_root_span: z.union([z.boolean(), z.null()]).optional(),
    apply_to_span_names: z.union([z.array(z.string()), z.null()]).optional(),
    skip_logging: z.union([z.boolean(), z.null()]).optional(),
    scope: z.union([SpanScope, TraceScope, GroupScope, z.null()]).optional(),
  }),
  z.null(),
]);
export type OnlineScoreConfigType = z.infer<typeof OnlineScoreConfig>;
export const Organization = z.object({
  id: z.string().uuid(),
  name: z.string(),
  api_url: z.union([z.string(), z.null()]).optional(),
  is_universal_api: z.union([z.boolean(), z.null()]).optional(),
  is_dataplane_private: z.union([z.boolean(), z.null()]).optional(),
  proxy_url: z.union([z.string(), z.null()]).optional(),
  realtime_url: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  archived_at: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  image_rendering_mode: ImageRenderingMode.optional(),
});
export type OrganizationType = z.infer<typeof Organization>;
export const RetentionObjectType = z.enum([
  "project_logs",
  "experiment",
  "dataset",
]);
export type RetentionObjectTypeType = z.infer<typeof RetentionObjectType>;
export const OrgAutomation = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  config: z.object({
    event_type: z.literal("retention"),
    object_type: RetentionObjectType,
    retention_days: z.number().int().gte(0),
  }),
});
export type OrgAutomationType = z.infer<typeof OrgAutomation>;
export const ProjectSettings = z.union([
  z
    .object({
      comparison_key: z.union([z.string(), z.null()]),
      baseline_experiment_id: z.union([z.string(), z.null()]),
      spanFieldOrder: z.union([
        z.array(
          z.object({
            object_type: z.string(),
            column_id: z.string(),
            position: z.string(),
            layout: z
              .union([z.literal("full"), z.literal("two_column"), z.null()])
              .optional(),
          })
        ),
        z.null(),
      ]),
      remote_eval_sources: z.union([
        z.array(
          z.object({
            url: z.string(),
            name: z.union([z.string(), z.null()]).optional(),
            description: z.union([z.string(), z.null()]).optional(),
          })
        ),
        z.null(),
      ]),
      disable_realtime_queries: z.union([z.boolean(), z.null()]),
      monitor_charts_use_metrics_start: z.union([z.boolean(), z.null()]),
      coding_agent_insights_dashboard: z.union([z.boolean(), z.null()]),
      blind_reviews: z.union([z.boolean(), z.null()]),
      require_all_human_review_scores: z.union([z.boolean(), z.null()]),
      user_id_fields: z.union([
        z.array(z.array(z.string().min(1).max(256)).min(2).max(32)),
        z.null(),
      ]),
      pattern_alert_mention: z.union([
        z.object({
          workspace_id: z.string().min(1),
          mention_user_id: z.string().regex(/^[UW][A-Z0-9]+$/),
          mention_handle: z.string().max(80).optional(),
          mention_prompt: z
            .string()
            .max(2000)
            .regex(/\{\{pattern\}\}/)
            .optional(),
        }),
        z.null(),
      ]),
      pattern_alert_destinations: z.union([
        z.array(
          z.union([
            z.object({
              type: z.literal("webhook"),
              url: z.string(),
              headers: z
                .array(
                  z.union([
                    z.object({
                      name: z
                        .string()
                        .min(1)
                        .max(256)
                        .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                      value: z
                        .string()
                        .max(8192)
                        .regex(/^[\t\x20-\x7e\x80-\xff]*$/),
                    }),
                    z.object({
                      name: z
                        .string()
                        .min(1)
                        .max(256)
                        .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                      secret_name: z.string().uuid(),
                    }),
                  ])
                )
                .max(20)
                .optional(),
              formatting_prompt: z.string().min(1).max(10000).optional(),
            }),
            z.object({
              type: z.literal("slack"),
              workspace_id: z.string(),
              channel: z.string(),
              message_template: z.string().optional(),
              formatting_prompt: z.string().min(1).max(10000).optional(),
            }),
            z.object({
              type: z.literal("pagerduty"),
              routing_key_secret_name: z.string().uuid(),
              severity: z.enum(["critical", "error", "warning", "info"]),
              formatting_prompt: z.string().min(1).max(10000).optional(),
            }),
          ])
        ),
        z.null(),
      ]),
      alert_routing_rule_ids: z.union([
        z.array(z.string().min(1).max(64)),
        z.null(),
      ]),
      pattern_alert_min_severity: z.union([
        z.enum(["high", "medium", "low"]),
        z.null(),
      ]),
      pattern_alert_informational: z.union([z.boolean(), z.null()]),
      pattern_auto_investigate_min_severity: z.union([
        z.enum(["high", "medium", "low"]),
        z.null(),
      ]),
      pattern_sources: z.union([
        z.array(
          z.object({
            type: z.string().min(1).max(64),
            mcp_server_id: z.string().uuid(),
            disabled: z.boolean().optional(),
            instructions: z.union([z.string(), z.null()]).optional(),
          })
        ),
        z.null(),
      ]),
      pattern_custom_context: z
        .array(
          z.object({
            name: z.string().min(1).max(200),
            filter: z.string().max(10000).optional(),
            instruction: z.string().min(1).max(10000),
          })
        )
        .max(50),
      pattern_excluded_categories: z.union([
        z.array(z.string().min(1).max(64)),
        z.null(),
      ]),
      session_id_fields: z.union([
        z.array(z.array(z.string().min(1).max(256)).min(2).max(32)),
        z.null(),
      ]),
      default_preprocessor: NullableSavedFunctionId,
    })
    .partial(),
  z.null(),
]);
export type ProjectSettingsType = z.infer<typeof ProjectSettings>;
export const Project = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  user_id: z.union([z.string(), z.null()]).optional(),
  settings: ProjectSettings.optional(),
});
export type ProjectType = z.infer<typeof Project>;
export const SavedPreprocessorId = z.union([
  z.object({
    type: z.literal("function"),
    id: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.literal("global"),
    name: z.string(),
    function_type: z.literal("preprocessor").optional().default("preprocessor"),
  }),
]);
export type SavedPreprocessorIdType = z.infer<typeof SavedPreprocessorId>;
export const WindowedAutomationConfig = z.object({
  event_type: z.literal("windowed"),
  product_origin: z
    .union([
      z.enum(["patterns", "dashboard", "digest", "pattern_alerts"]),
      z.null(),
    ])
    .optional(),
  status: AutomationStatus.optional(),
  continuous: z.boolean().optional(),
  threshold: z
    .object({
      calculation: z.object({
        type: z.literal("btql"),
        btql_query: z.string().min(1),
        output: z.object({
          type: z.literal("scalar"),
          value_column: z.string().min(1),
        }),
      }),
      policy: z.object({
        condition: z.object({
          type: z.literal("threshold"),
          operator: z.enum(["lt", "lte", "gt", "gte", "eq", "neq"]),
          threshold: z.number(),
        }),
        pending_seconds: z.number().int().gte(0).lte(2592000),
        no_data_behavior: z.enum(["keep_last", "resolve", "alert"]),
        renotify_interval_seconds: z.union([z.number(), z.null()]).optional(),
        notify_on_recovery: z.boolean().optional().default(true),
      }),
    })
    .optional(),
  slack_threading: z.boolean().optional(),
  window: z.object({
    window_seconds: z.number().int().gte(1).lte(2592000),
    schedule: z.union([
      z.object({
        type: z.literal("interval"),
        evaluation_interval_seconds: z.number().int().gte(1).lte(2592000),
      }),
      z.object({
        type: z.literal("cron"),
        cron_expression: z.string().min(1),
        timezone: z.union([z.string(), z.null()]).optional(),
      }),
    ]),
    evaluation_delay_seconds: z.number().int().gte(0).lte(2592000),
  }),
  loop: z
    .object({
      prompt: z.string().min(1).max(10000),
      digest: z
        .object({ writing_style: z.enum(["compact", "detailed"]) })
        .optional(),
      include_trigger_input: z.boolean().optional().default(false),
      agent_slug: z.string().min(1),
      auto_approve_tools: z.array(z.string().min(1)).optional().default([]),
      harness: z
        .enum(["native", "codex", "pi", "claude-code", "custom-command"])
        .optional(),
      model: z.string().min(1).optional(),
      endpoint_name: z.string().min(1).optional(),
      reasoning_effort: z
        .enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
        .optional(),
      target: z
        .object({ type: z.literal("dashboard"), id: z.literal("overview") })
        .optional(),
    })
    .optional(),
  patterns: z
    .object({
      preprocessor: SavedPreprocessorId,
      log_classifier_spans: z.boolean(),
      classification: z.object({ daily_target_usd: z.number().gte(0) }),
    })
    .partial()
    .optional(),
  actions: z
    .array(
      z.union([
        z.object({
          type: z.literal("webhook"),
          url: z.string(),
          headers: z
            .array(
              z.union([
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  value: z
                    .string()
                    .max(8192)
                    .regex(/^[\t\x20-\x7e\x80-\xff]*$/),
                }),
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  secret_name: z.string().uuid(),
                }),
              ])
            )
            .max(20)
            .optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("slack"),
          workspace_id: z.string(),
          channel: z.string(),
          message_template: z.string().optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("pagerduty"),
          routing_key_secret_name: z.string().uuid(),
          severity: z.enum(["critical", "error", "warning", "info"]),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
      ])
    )
    .max(20)
    .optional()
    .default([]),
});
export type WindowedAutomationConfigType = z.infer<
  typeof WindowedAutomationConfig
>;
export const TopicAutomationFacetModel = z.union([
  z.enum([
    "brain-facet-latest",
    "brain-facet-1",
    "brain-facet-2",
    "brain-facet-3",
  ]),
  z.null(),
]);
export type TopicAutomationFacetModelType = z.infer<
  typeof TopicAutomationFacetModel
>;
export const TopicMapFunctionAutomation = z.object({
  function: SavedFunctionId.and(z.unknown()),
  btql_filter: z.union([z.string(), z.null()]).optional(),
});
export type TopicMapFunctionAutomationType = z.infer<
  typeof TopicMapFunctionAutomation
>;
export const TopicAutomationDataScope = z.union([
  z.object({ type: z.literal("project_logs") }),
  z.object({ type: z.literal("project_experiments") }),
  z.object({ type: z.literal("experiment"), experiment_id: z.string() }),
  z.null(),
]);
export type TopicAutomationDataScopeType = z.infer<
  typeof TopicAutomationDataScope
>;
export const TopicAutomationConfig = z.object({
  event_type: z.literal("topic"),
  status: AutomationStatus.optional(),
  sampling_rate: z.number().gte(0).lte(1),
  facet_model: TopicAutomationFacetModel.optional(),
  facet_functions: z.array(SavedFunctionId),
  topic_map_functions: z.array(TopicMapFunctionAutomation),
  scope: z.union([SpanScope, TraceScope, GroupScope, z.null()]).optional(),
  data_scope: TopicAutomationDataScope.optional(),
  btql_filter: z.union([z.string(), z.null()]).optional(),
  rerun_seconds: z.union([z.number(), z.null()]).optional(),
  relabel_overlap_seconds: z.union([z.number(), z.null()]).optional(),
  backfill_time_range: z
    .union([
      z.string(),
      z.object({ from: z.string(), to: z.string() }),
      z.null(),
    ])
    .optional(),
});
export type TopicAutomationConfigType = z.infer<typeof TopicAutomationConfig>;
export const TopicDigestAutomationConfig = z.object({
  event_type: z.literal("topic_digest"),
  status: AutomationStatus.optional(),
  window_seconds: z
    .number()
    .int()
    .gte(3600)
    .lte(2592000)
    .optional()
    .default(86400),
  scheduled_time_minutes_utc: z.number().int().gte(0).lte(1439),
  action: z.object({
    type: z.literal("slack"),
    workspace_id: z.string(),
    channel: z.string(),
    message_template: z.string().optional(),
    formatting_prompt: z.string().min(1).max(10000).optional(),
  }),
  topic_map_function_ids: z.array(z.string()).max(10).optional(),
});
export type TopicDigestAutomationConfigType = z.infer<
  typeof TopicDigestAutomationConfig
>;
export const ProjectAutomation = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  config: z.union([
    z.object({
      event_type: z.literal("logs"),
      status: AutomationStatus.optional(),
      btql_filter: z.string(),
      interval_seconds: z.number().gte(1).lte(2592000),
      action: z.union([
        z.object({
          type: z.literal("webhook"),
          url: z.string(),
          headers: z
            .array(
              z.union([
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  value: z
                    .string()
                    .max(8192)
                    .regex(/^[\t\x20-\x7e\x80-\xff]*$/),
                }),
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  secret_name: z.string().uuid(),
                }),
              ])
            )
            .max(20)
            .optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("slack"),
          workspace_id: z.string(),
          channel: z.string(),
          message_template: z.string().optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("pagerduty"),
          routing_key_secret_name: z.string().uuid(),
          severity: z.enum(["critical", "error", "warning", "info"]),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
      ]),
    }),
    z.object({
      event_type: z.literal("btql_export"),
      status: AutomationStatus.optional(),
      export_definition: z.union([
        z.object({ type: z.literal("log_traces") }),
        z.object({ type: z.literal("log_spans") }),
        z.object({ type: z.literal("btql_query"), btql_query: z.string() }),
      ]),
      scope: z.union([SpanScope, TraceScope, GroupScope, z.null()]).optional(),
      export_path: z.string(),
      format: z.enum(["jsonl", "parquet"]),
      interval_seconds: z.number().gte(1).lte(2592000),
      credentials: z.union([
        z.object({
          type: z.literal("aws_iam"),
          role_arn: z.string(),
          external_id: z.string(),
        }),
        z.object({
          type: z.literal("gcp_service_account"),
          service_account_email: z.string(),
          credential_name: z.string().min(1).optional(),
        }),
      ]),
      batch_size: z.union([z.number(), z.null()]).optional(),
    }),
    z.object({
      event_type: z.literal("async_query"),
      status: AutomationStatus.optional(),
      created_by_user_id: z.string().uuid(),
      object_type: z.enum([
        "project_logs",
        "experiment",
        "dataset",
        "playground_logs",
      ]),
      object_id: z.string(),
      query: z.string(),
      format: z.literal("jsonl"),
      batch_size: z.union([z.number(), z.null()]).optional(),
    }),
    z.object({
      event_type: z.literal("retention"),
      object_type: RetentionObjectType,
      retention_days: z.number().int().gte(0),
    }),
    z.object({
      event_type: z.literal("environment_update"),
      status: AutomationStatus.optional(),
      environment_filter: z.array(z.string()).optional(),
      action: z.union([
        z.object({
          type: z.literal("webhook"),
          url: z.string(),
          headers: z
            .array(
              z.union([
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  value: z
                    .string()
                    .max(8192)
                    .regex(/^[\t\x20-\x7e\x80-\xff]*$/),
                }),
                z.object({
                  name: z
                    .string()
                    .min(1)
                    .max(256)
                    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
                  secret_name: z.string().uuid(),
                }),
              ])
            )
            .max(20)
            .optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("slack"),
          workspace_id: z.string(),
          channel: z.string(),
          message_template: z.string().optional(),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
        z.object({
          type: z.literal("pagerduty"),
          routing_key_secret_name: z.string().uuid(),
          severity: z.enum(["critical", "error", "warning", "info"]),
          formatting_prompt: z.string().min(1).max(10000).optional(),
        }),
      ]),
    }),
    WindowedAutomationConfig,
    TopicAutomationConfig,
    TopicDigestAutomationConfig,
  ]),
  runtime_block: z.object({ reason: z.string(), model: z.string() }).optional(),
});
export type ProjectAutomationType = z.infer<typeof ProjectAutomation>;
export const ProjectGroup = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  member_projects: z.array(z.string().uuid()),
});
export type ProjectGroupType = z.infer<typeof ProjectGroup>;
export const ProjectLogsEvent = z.object({
  id: z.string(),
  _xact_id: z.string(),
  _pagination_key: z.union([z.string(), z.null()]).optional(),
  created: z.string().datetime({ offset: true }),
  org_id: z.string().uuid(),
  project_id: z.string().uuid(),
  log_id: z.literal("g"),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  expected: z.unknown().optional(),
  error: z.unknown().optional(),
  scores: z
    .union([z.record(z.union([z.number(), z.null()])), z.null()])
    .optional(),
  metadata: z
    .union([
      z
        .object({
          model: z.union([z.string(), z.null()]),
          requested_service_tier: z.union([z.string(), z.null()]),
          served_service_tier: z.union([z.string(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  metrics: z.union([z.record(z.number()), z.null()]).optional(),
  context: z
    .union([
      z
        .object({
          caller_functionname: z.union([z.string(), z.null()]),
          caller_filename: z.union([z.string(), z.null()]),
          caller_lineno: z.union([z.number(), z.null()]),
        })
        .partial()
        .passthrough(),
      z.null(),
    ])
    .optional(),
  span_id: z.string(),
  span_parents: z.union([z.array(z.string()), z.null()]).optional(),
  root_span_id: z.string(),
  is_root: z.union([z.boolean(), z.null()]).optional(),
  span_attributes: SpanAttributes.optional(),
  origin: ObjectReferenceNullish.optional(),
  comments: z.union([z.array(z.unknown()), z.null()]).optional(),
  audit_data: z.union([z.array(z.unknown()), z.null()]).optional(),
  _async_scoring_state: z.unknown().optional(),
  facets: z
    .union([z.record(z.union([z.string(), z.null()])), z.null()])
    .optional(),
  classifications: z
    .union([
      z.record(
        z.array(
          z.object({
            id: z.string(),
            label: z.string().optional(),
            confidence: z.union([z.number(), z.null()]).optional(),
            metadata: z
              .union([z.object({}).partial().passthrough(), z.null()])
              .optional(),
            source: SavedFunctionId.and(
              z.union([
                z.object({
                  type: z.literal("function"),
                  id: z.string(),
                  version: z.string().optional(),
                }),
                z.object({
                  type: z.literal("global"),
                  name: z.string(),
                  function_type: FunctionTypeEnum.optional().default("scorer"),
                }),
                z.null(),
              ])
            ).optional(),
          })
        )
      ),
      z.null(),
    ])
    .optional(),
});
export type ProjectLogsEventType = z.infer<typeof ProjectLogsEvent>;
export const ProjectScoreType = z.enum([
  "slider",
  "categorical",
  "weighted",
  "minimum",
  "maximum",
  "online",
  "free-form",
]);
export type ProjectScoreTypeType = z.infer<typeof ProjectScoreType>;
export const ProjectScoreCategory = z.object({
  name: z.string(),
  value: z.number(),
});
export type ProjectScoreCategoryType = z.infer<typeof ProjectScoreCategory>;
export const ProjectScoreCategories = z.union([
  z.array(ProjectScoreCategory),
  z.record(z.number()),
  z.array(z.string()),
  z.null(),
]);
export type ProjectScoreCategoriesType = z.infer<typeof ProjectScoreCategories>;
export const ProjectScoreCondition = z.union([
  z.object({
    when: z
      .object({
        clauses: z.union([z.array(z.string()), z.null()]),
        subspan_clauses: z.union([z.array(z.string()), z.null()]),
        trace_clauses: z.union([z.array(z.string()), z.null()]),
      })
      .partial(),
    behavior: z.literal("hidden").optional().default("hidden"),
  }),
  z.null(),
]);
export type ProjectScoreConditionType = z.infer<typeof ProjectScoreCondition>;
export const ProjectScoreConfig = z.union([
  z
    .object({
      multi_select: z.union([z.boolean(), z.null()]),
      destination: z.union([z.string(), z.null()]),
      visibility: z.union([
        z
          .object({
            users: z.union([z.array(z.string()), z.null()]),
            groups: z.union([z.array(z.string()), z.null()]),
          })
          .partial(),
        z.null(),
      ]),
      online: OnlineScoreConfig,
      condition: ProjectScoreCondition,
      object_types: z.union([
        z.array(z.enum(["project_logs", "dataset", "experiment"])),
        z.null(),
      ]),
    })
    .partial(),
  z.null(),
]);
export type ProjectScoreConfigType = z.infer<typeof ProjectScoreConfig>;
export const ProjectScore = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  score_type: ProjectScoreType,
  categories: ProjectScoreCategories.optional(),
  config: ProjectScoreConfig.optional(),
  position: z.union([z.string(), z.null()]).optional(),
});
export type ProjectScoreType = z.infer<typeof ProjectScore>;
export const ProjectTag = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  color: z.union([z.string(), z.null()]).optional(),
  position: z.union([z.string(), z.null()]).optional(),
});
export type ProjectTagType = z.infer<typeof ProjectTag>;
export const Prompt = z.object({
  id: z.string().uuid(),
  _xact_id: z.string(),
  project_id: z.string().uuid(),
  log_id: z.literal("p"),
  org_id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  prompt_data: PromptDataNullish.optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
  metadata: z
    .union([z.object({}).partial().passthrough(), z.null()])
    .optional(),
  function_type: FunctionTypeEnumNullish.optional(),
});
export type PromptType = z.infer<typeof Prompt>;
export const PromptOptions = z
  .object({
    model: z.string(),
    params: ModelParams,
    position: z.string(),
    endpoint_name: z.union([z.string(), z.null()]),
  })
  .partial();
export type PromptOptionsType = z.infer<typeof PromptOptions>;
export const PromptSessionEvent = z.object({
  id: z.string(),
  _xact_id: z.string(),
  created: z.string().datetime({ offset: true }),
  _pagination_key: z.union([z.string(), z.null()]).optional(),
  project_id: z.string().uuid(),
  prompt_session_id: z.string().uuid(),
  prompt_session_data: z.unknown().optional(),
  prompt_data: z.unknown().optional(),
  function_data: z.unknown().optional(),
  function_type: FunctionTypeEnumNullish.optional(),
  object_data: z.unknown().optional(),
  completion: z.unknown().optional(),
  tags: z.union([z.array(z.string()), z.null()]).optional(),
});
export type PromptSessionEventType = z.infer<typeof PromptSessionEvent>;
export const QuickFilterRef = z.object({
  type: z.literal("quick_filter"),
  id: z.string().uuid(),
});
export type QuickFilterRefType = z.infer<typeof QuickFilterRef>;
export const ResponseFormat = z.union([
  z.object({ type: z.literal("json_object") }),
  z.object({
    type: z.literal("json_schema"),
    json_schema: ResponseFormatJsonSchema,
  }),
  z.object({ type: z.literal("text") }),
]);
export type ResponseFormatType = z.infer<typeof ResponseFormat>;
export const Role = z.object({
  id: z.string().uuid(),
  org_id: z.union([z.string(), z.null()]).optional(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  member_permissions: z
    .union([
      z.array(
        z.object({
          permission: Permission,
          restrict_object_type: AclObjectType.optional(),
        })
      ),
      z.null(),
    ])
    .optional(),
  member_roles: z.union([z.array(z.string().uuid()), z.null()]).optional(),
});
export type RoleType = z.infer<typeof Role>;
export const RunEval = z.object({
  project_id: z.string(),
  data: z.union([
    z.object({
      dataset_id: z.string(),
      dataset_version: z.union([z.string(), z.null()]).optional(),
      dataset_environment: z.union([z.string(), z.null()]).optional(),
      _internal_btql: z
        .union([z.object({}).partial().passthrough(), z.null()])
        .optional(),
    }),
    z.object({
      project_name: z.string(),
      dataset_name: z.string(),
      dataset_version: z.union([z.string(), z.null()]).optional(),
      dataset_environment: z.union([z.string(), z.null()]).optional(),
      _internal_btql: z
        .union([z.object({}).partial().passthrough(), z.null()])
        .optional(),
    }),
    z.object({
      data: z.array(z.unknown()),
      source_dataset_id: z.string().optional(),
    }),
    z.object({ experiment_name: z.string() }),
  ]),
  name: z.string().optional(),
  parameters: z.object({}).partial().passthrough().optional(),
  task: FunctionId.and(z.unknown()),
  scores: z.array(FunctionId),
  experiment_name: z.string().optional(),
  metadata: z.object({}).partial().passthrough().optional(),
  parent: InvokeParent.and(z.unknown()).optional(),
  stream: z.boolean().optional(),
  trial_count: z.union([z.number(), z.null()]).optional(),
  is_public: z.union([z.boolean(), z.null()]).optional(),
  timeout: z.union([z.number(), z.null()]).optional(),
  max_concurrency: z.union([z.number(), z.null()]).optional().default(10),
  base_experiment_name: z.union([z.string(), z.null()]).optional(),
  base_experiment_id: z.union([z.string(), z.null()]).optional(),
  git_metadata_settings: GitMetadataSettings.and(
    z.union([z.object({}).partial(), z.null()])
  ).optional(),
  repo_info: RepoInfo.and(z.unknown()).optional(),
  strict: z.union([z.boolean(), z.null()]).optional(),
  stop_token: z.union([z.string(), z.null()]).optional(),
  extra_messages: z.string().optional(),
  tags: z.array(z.string()).optional(),
  mcp_auth: z
    .record(z.object({ oauth_token: z.string() }).partial())
    .optional(),
  endpoint_name: z.union([z.string(), z.null()]).optional(),
});
export type RunEvalType = z.infer<typeof RunEval>;
export const ScoreObject = z.object({
  name: z.string().optional(),
  score: z.union([z.number(), z.boolean(), z.null()]),
  metadata: z.object({}).partial().passthrough().optional(),
});
export type ScoreObjectType = z.infer<typeof ScoreObject>;
export const ScoreResult = z.union([
  ScoreObject,
  NamedScore,
  z.union([z.number(), z.boolean()]),
  z.array(NamedScore),
  z.null(),
]);
export type ScoreResultType = z.infer<typeof ScoreResult>;
export const ServiceToken = z.object({
  id: z.string().uuid(),
  created: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  preview_name: z.string(),
  service_account_id: z.union([z.string(), z.null()]).optional(),
  service_account_email: z.union([z.string(), z.null()]).optional(),
  service_account_name: z.union([z.string(), z.null()]).optional(),
  org_id: z.union([z.string(), z.null()]).optional(),
  last_used_at: z.union([z.string(), z.null()]).optional(),
  expires_at: z.union([z.string(), z.null()]).optional(),
});
export type ServiceTokenType = z.infer<typeof ServiceToken>;
export const SpanIFrame = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  user_id: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  url: z.string(),
  post_message: z.union([z.boolean(), z.null()]).optional(),
});
export type SpanIFrameType = z.infer<typeof SpanIFrame>;
export const SSEConsoleEventData = z.object({
  stream: z.enum(["stderr", "stdout"]),
  message: z.string(),
});
export type SSEConsoleEventDataType = z.infer<typeof SSEConsoleEventData>;
export const SSEProgressEventData = z.object({
  id: z.string(),
  object_type: FunctionObjectType,
  origin: ObjectReferenceNullish.and(z.unknown()).optional(),
  format: FunctionFormat,
  output_type: FunctionOutputType,
  name: z.string(),
  event: z.enum([
    "reasoning_delta",
    "text_delta",
    "json_delta",
    "error",
    "console",
    "start",
    "done",
    "progress",
  ]),
  data: z.string(),
});
export type SSEProgressEventDataType = z.infer<typeof SSEProgressEventData>;
export const ToolFunctionDefinition = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string(),
    description: z.string().optional(),
    parameters: z.object({}).partial().passthrough().optional(),
    strict: z.union([z.boolean(), z.null()]).optional(),
  }),
});
export type ToolFunctionDefinitionType = z.infer<typeof ToolFunctionDefinition>;
export const User = z.object({
  id: z.string().uuid(),
  given_name: z.union([z.string(), z.null()]).optional(),
  family_name: z.union([z.string(), z.null()]).optional(),
  email: z.union([z.string(), z.null()]).optional(),
  avatar_url: z.union([z.string(), z.null()]).optional(),
  created: z.union([z.string(), z.null()]).optional(),
});
export type UserType = z.infer<typeof User>;
export const ViewDataSearch = z.union([
  z
    .object({
      filter: z.union([z.array(z.unknown()), z.null()]),
      tag: z.union([z.array(z.unknown()), z.null()]),
      match: z.union([z.array(z.unknown()), z.null()]),
      sort: z.union([z.array(z.unknown()), z.null()]),
    })
    .partial(),
  z.null(),
]);
export type ViewDataSearchType = z.infer<typeof ViewDataSearch>;
export const ViewControl = QuickFilterRef;
export type ViewControlType = z.infer<typeof ViewControl>;
export const ViewData = z.union([
  z
    .object({
      search: ViewDataSearch,
      custom_charts: z.unknown(),
      controls: z.union([z.array(ViewControl), z.null()]),
    })
    .partial(),
  z.null(),
]);
export type ViewDataType = z.infer<typeof ViewData>;
export const ViewOptions = z.union([
  z.object({
    viewType: z.literal("monitor"),
    options: z
      .object({
        filterScope: z.enum(["span", "trace"]),
        spanType: z.union([z.enum(["range", "frame"]), z.null()]),
        rangeValue: z.union([z.string(), z.null()]),
        frameStart: z.union([z.string(), z.null()]),
        frameEnd: z.union([z.string(), z.null()]),
        targetInterval: z.union([
          z.enum(["day", "week"]),
          z.number(),
          z.null(),
        ]),
        tzUTC: z.union([z.boolean(), z.null()]),
        chartVisibility: z.union([z.record(z.boolean()), z.null()]),
        projectId: z.union([z.string(), z.null()]),
        type: z.union([z.enum(["project", "experiment"]), z.null()]),
        groupBy: z.union([z.string(), z.null()]),
      })
      .partial(),
    freezeColumns: z.union([z.boolean(), z.null()]).optional(),
  }),
  z
    .object({
      columnVisibility: z.union([z.record(z.boolean()), z.null()]),
      columnOrder: z.union([z.array(z.string()), z.null()]),
      columnSizing: z.union([z.record(z.number()), z.null()]),
      grouping: z.union([z.string(), z.null()]),
      rowHeight: z.union([z.string(), z.null()]),
      tallGroupRows: z.union([z.boolean(), z.null()]),
      layout: z.union([z.string(), z.null()]),
      topicMapReportKey: z.union([z.string(), z.null()]),
      chartHeight: z.union([z.number(), z.null()]),
      excludedMeasures: z.union([
        z.array(
          z.object({
            type: z.enum(["none", "score", "metric", "metadata"]),
            value: z.string(),
          })
        ),
        z.null(),
      ]),
      yMetric: z.union([
        z.object({
          type: z.enum(["none", "score", "metric", "metadata"]),
          value: z.string(),
        }),
        z.null(),
      ]),
      xAxis: z.union([
        z.object({
          type: z.enum(["none", "score", "metric", "metadata"]),
          value: z.string(),
        }),
        z.null(),
      ]),
      symbolGrouping: z.union([
        z.object({
          type: z.enum(["none", "score", "metric", "metadata"]),
          value: z.string(),
        }),
        z.null(),
      ]),
      pointSizeMetric: z.union([
        z.object({
          type: z.enum(["none", "score", "metric", "metadata"]),
          value: z.string(),
        }),
        z.null(),
      ]),
      xAxisAggregation: z.union([z.string(), z.null()]),
      chartAnnotations: z.union([
        z.array(z.object({ id: z.string(), text: z.string() })),
        z.null(),
      ]),
      timeRangeFilter: z.union([
        z.string(),
        z.object({ from: z.string(), to: z.string() }),
        z.null(),
      ]),
      queryShape: z.union([
        z.enum(["traces", "spans", "sessions", "logs", "topics"]),
        z.null(),
      ]),
      cluster: z.union([z.string(), z.null()]),
      freezeColumns: z.union([z.boolean(), z.null()]),
    })
    .partial(),
  z.null(),
]);
export type ViewOptionsType = z.infer<typeof ViewOptions>;
export const View = z.object({
  id: z.string().uuid(),
  object_type: AclObjectType.and(z.string()),
  object_id: z.string().uuid(),
  view_type: z.enum([
    "projects",
    "experiments",
    "experiment",
    "playgrounds",
    "playground",
    "datasets",
    "dataset",
    "prompts",
    "parameters",
    "tools",
    "scorers",
    "classifiers",
    "logs",
    "patterns",
    "monitor",
    "for_review_project_log",
    "for_review_experiments",
    "for_review_datasets",
  ]),
  name: z.string(),
  description: z.union([z.string(), z.null()]).optional(),
  starred: z.boolean().optional(),
  created: z.union([z.string(), z.null()]).optional(),
  updated_at: z.union([z.string(), z.null()]).optional(),
  view_data: ViewData.optional(),
  options: ViewOptions.optional(),
  user_id: z.union([z.string(), z.null()]).optional(),
  deleted_at: z.union([z.string(), z.null()]).optional(),
});
export type ViewType = z.infer<typeof View>;
