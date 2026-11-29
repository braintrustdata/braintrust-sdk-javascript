import {
  JSONAttachment,
  Attachment,
  BraintrustState,
  BaseAttachment,
  ReadonlyAttachment,
} from "./logger/core";
import { _exportsForTestingOnly } from "./logger/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { automaticAttachmentOriginals } from "./automatic-attachments";
import { configureNode } from "./node/config";

configureNode();
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const { extractAttachments } = _exportsForTestingOnly;

describe("JSONAttachment", () => {
  it("should create an attachment from JSON data", async () => {
    const testData = {
      foo: "bar",
      nested: {
        array: [1, 2, 3],
        bool: true,
      },
    };

    const attachment = new JSONAttachment(testData);

    expect(attachment.reference.type).toBe("braintrust_attachment");
    expect(attachment.reference.filename).toBe("data.json");
    expect(attachment.reference.content_type).toBe("application/json");
    expect(attachment.reference.key).toBeDefined();

    // Verify the data can be retrieved
    const blob = await attachment.data();
    const text = await blob.text();
    const parsed = JSON.parse(text);
    expect(parsed).toEqual(testData);
  });

  it("should handle custom filename", () => {
    const attachment = new JSONAttachment(
      { test: "data" },
      { filename: "custom.json" },
    );

    expect(attachment.reference.filename).toBe("custom.json");
  });

  it("should defer to the dataset pipeline hook when installed", () => {
    const globalWithHook = globalThis as typeof globalThis & {
      __BT_DATASET_PIPELINE_DEFER_JSON_ATTACHMENT__?: (
        data: unknown,
        options?: { filename?: string; pretty?: boolean },
      ) => object;
    };
    const previous =
      globalWithHook.__BT_DATASET_PIPELINE_DEFER_JSON_ATTACHMENT__;
    try {
      globalWithHook.__BT_DATASET_PIPELINE_DEFER_JSON_ATTACHMENT__ = (
        data,
        options,
      ) => {
        const reference = {
          type: "braintrust_deferred_attachment",
          kind: "json",
          filename: options?.filename,
          content_type: "application/json",
          pretty: options?.pretty,
          data,
        };
        return { reference };
      };

      const attachment = new JSONAttachment(
        { test: "data" },
        { filename: "trace.json", pretty: true },
      );

      expect(attachment.reference).toEqual({
        type: "braintrust_deferred_attachment",
        kind: "json",
        filename: "trace.json",
        content_type: "application/json",
        pretty: true,
        data: { test: "data" },
      });
    } finally {
      globalWithHook.__BT_DATASET_PIPELINE_DEFER_JSON_ATTACHMENT__ = previous;
    }
  });

  it("should pretty print when requested", async () => {
    const testData = { a: 1, b: 2 };
    const attachment = new JSONAttachment(testData, { pretty: true });

    const blob = await attachment.data();
    const text = await blob.text();
    expect(text).toBe('{\n  "a": 1,\n  "b": 2\n}');
  });

  it("should handle large transcript scenario", () => {
    const largeTranscript = Array.from({ length: 1000 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message ${i}`,
      timestamp: Date.now() + i,
    }));

    const attachment = new JSONAttachment(largeTranscript, {
      filename: "transcript.json",
    });

    expect(attachment.reference.filename).toBe("transcript.json");
    expect(attachment.reference.content_type).toBe("application/json");
  });

  it("should handle arrays and primitives", async () => {
    const arrayData = [1, 2, 3, 4, 5];
    const attachment = new JSONAttachment(arrayData);

    const blob = await attachment.data();
    const text = await blob.text();
    expect(JSON.parse(text)).toEqual(arrayData);
  });

  it("should integrate with logger patterns", () => {
    // Example of the intended usage pattern
    const logData = {
      input: {
        type: "nameOfPrompt",
        transcript: new JSONAttachment([
          { role: "user", content: "Hello" },
          { role: "assistant", content: "Hi there!" },
        ]),
        configValue1: 123,
        configValue2: true,
      },
      output: [{ type: "text", value: "Generated response" }],
      metadata: {
        sessionId: "123",
        userId: "456",
        renderedPrompt: new JSONAttachment(
          "This is a very long prompt template...",
          { filename: "prompt.json" },
        ),
      },
    };

    // Verify the structure contains JSONAttachment instances
    expect(logData.input.transcript).toBeInstanceOf(JSONAttachment);
    expect(logData.metadata.renderedPrompt).toBeInstanceOf(JSONAttachment);
  });

  it("should handle null and undefined values", async () => {
    const testData = {
      nullValue: null,
      undefinedValue: undefined,
      nested: {
        alsoNull: null,
      },
    };

    const attachment = new JSONAttachment(testData);
    const blob = await attachment.data();
    const text = await blob.text();
    const parsed = JSON.parse(text);

    // undefined should be stripped by JSON.stringify
    expect(parsed).toEqual({
      nullValue: null,
      nested: {
        alsoNull: null,
      },
    });
  });

  it("should handle special characters and unicode", async () => {
    const testData = {
      emoji: "🚀 Hello World 🌍",
      special: "quotes \"and\" 'apostrophes'",
      unicode: "Iñtërnâtiônàlizætiøn",
      newlines: "line1\nline2\ttabbed",
    };

    const attachment = new JSONAttachment(testData);
    const blob = await attachment.data();
    const text = await blob.text();
    const parsed = JSON.parse(text);

    expect(parsed).toEqual(testData);
  });

  it("should work with extractAttachments", () => {
    const jsonAttachment = new JSONAttachment(
      { foo: "bar" },
      { filename: "test.json" },
    );

    const event = {
      input: {
        data: jsonAttachment,
      },
    };

    const attachments: BaseAttachment[] = [];
    extractAttachments(event, attachments);

    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toBe(jsonAttachment);
    expect(event.input.data).toEqual(jsonAttachment.reference);
  });

  it("should handle nested JSONAttachments in arrays", () => {
    const attachment1 = new JSONAttachment({ id: 1 });
    const attachment2 = new JSONAttachment({ id: 2 });

    const event = {
      messages: [attachment1, "text", attachment2],
    };

    const attachments: BaseAttachment[] = [];
    extractAttachments(event, attachments);

    expect(attachments).toHaveLength(2);
    expect(attachments[0]).toBe(attachment1);
    expect(attachments[1]).toBe(attachment2);
    expect(event.messages[0]).toEqual(attachment1.reference);
    expect(event.messages[1]).toBe("text");
    expect(event.messages[2]).toEqual(attachment2.reference);
  });

  it("should create unique keys for each attachment", () => {
    const attachment1 = new JSONAttachment({ test: 1 });
    const attachment2 = new JSONAttachment({ test: 2 });

    expect(attachment1.reference.key).toBeDefined();
    expect(attachment2.reference.key).toBeDefined();
    expect(attachment1.reference.key).not.toBe(attachment2.reference.key);
  });

  it("should handle empty objects and arrays", async () => {
    const emptyObject = new JSONAttachment({});
    const emptyArray = new JSONAttachment([]);

    const objectBlob = await emptyObject.data();
    const objectText = await objectBlob.text();
    expect(JSON.parse(objectText)).toEqual({});

    const arrayBlob = await emptyArray.data();
    const arrayText = await arrayBlob.text();
    expect(JSON.parse(arrayText)).toEqual([]);
  });

  it("should handle deeply nested structures", async () => {
    const deepData = {
      level1: {
        level2: {
          level3: {
            level4: {
              level5: {
                value: "deep",
              },
            },
          },
        },
      },
    };

    const attachment = new JSONAttachment(deepData);
    const blob = await attachment.data();
    const text = await blob.text();
    const parsed = JSON.parse(text);

    expect(parsed).toEqual(deepData);
  });

  it("should handle numbers including special values", async () => {
    const testData = {
      integer: 42,
      float: 3.14159,
      negative: -100,
      zero: 0,
      // Note: Infinity, -Infinity, and NaN are not valid JSON
      // and will be converted to null by JSON.stringify
    };

    const attachment = new JSONAttachment(testData);
    const blob = await attachment.data();
    const text = await blob.text();
    const parsed = JSON.parse(text);

    expect(parsed).toEqual(testData);
  });
});

describe("ReadonlyAttachment", () => {
  it("can download on a later read once the attachment is available", async () => {
    let metadataReads = 0;
    let downloads = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/apikey/login") {
        return Response.json({
          org_info: [
            { id: "org", name: "org", api_url: "https://attachments.test" },
          ],
        });
      }
      if (path === "/attachment") {
        return Response.json({
          downloadUrl: "https://storage.test/trace.txt",
          status: {
            upload_status: ++metadataReads === 1 ? "uploading" : "done",
          },
        });
      }
      if (path === "/trace.txt") {
        downloads++;
        return new Response("recorded trace");
      }
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetch);

    const state = new BraintrustState({ noExitFlush: true });
    await state.login({
      apiKey: "test-key",
      appUrl: "https://attachments.test",
      orgName: "org",
      fetch,
    });
    const attachment = new ReadonlyAttachment(
      {
        type: "braintrust_attachment",
        filename: "trace.txt",
        content_type: "text/plain",
        key: "trace.txt",
      },
      state,
    );

    const firstReads = await Promise.allSettled([
      attachment.data(),
      attachment.data(),
    ]);
    for (const read of firstReads) {
      expect(read).toMatchObject({
        status: "rejected",
        reason: expect.objectContaining({
          message: 'Expected attachment status "done", got "uploading"',
        }),
      });
    }
    expect(metadataReads).toBe(1);
    expect(downloads).toBe(0);

    const blob = await attachment.data();
    await expect(blob.text()).resolves.toBe("recorded trace");
    await expect(attachment.data()).resolves.toBe(blob);
    expect(metadataReads).toBe(2);
    expect(downloads).toBe(1);
  });
});

describe("automatic attachment transport", () => {
  it.each(["transient", "client-error", "exhausted"])(
    "handles %s uploads through the shared uploader",
    async (mode) => {
      vi.useFakeTimers();
      let uploads = 0;
      const requests: { path: string; body: unknown }[] = [];
      const fetch = vi.fn(
        async (url: string | URL | Request, options?: RequestInit) => {
          const path = new URL(String(url)).pathname;
          if (options?.method !== "PUT")
            requests.push({
              path,
              body: options?.body
                ? JSON.parse(String(options.body))
                : undefined,
            });
          if (path === "/api/apikey/login")
            return Response.json({
              org_info: [
                { id: "org", name: "org", api_url: "https://attachments.test" },
              ],
            });
          if (path === "/attachment")
            return Response.json({
              signedUrl: "https://storage.test/image",
              headers: {},
            });
          if (path === "/image") {
            uploads++;
            return new Response(null, {
              status:
                mode === "client-error"
                  ? 400
                  : mode === "exhausted" || uploads === 1
                    ? 503
                    : 200,
            });
          }
          if (path === "/attachment/status") return Response.json({});
          throw new Error(`Unexpected request ${path}`);
        },
      );
      vi.stubGlobal("fetch", fetch);
      const state = new BraintrustState({ noExitFlush: true });
      await state.login({
        apiKey: "test-key",
        appUrl: "https://attachments.test",
        orgName: "org",
        fetch,
      });
      const attachment = new Attachment({
        state,
        data: new Blob(["image"], { type: "image/png" }),
        filename: "attachment.png",
        contentType: "image/png",
      });
      automaticAttachmentOriginals.set(
        attachment,
        "data:image/png;base64,aW1hZ2U=",
      );
      const pending = attachment.upload();
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(uploads).toBe(
        mode === "transient" ? 2 : mode === "client-error" ? 1 : 9,
      );
      expect(result.upload_status).toBe(
        mode === "transient" ? "done" : "error",
      );
      expect(
        requests.find((r) => r.path === "/attachment")?.body,
      ).toMatchObject({
        key: attachment.reference.key,
        content_type: "image/png",
        filename: "attachment.png",
      });
      expect(
        requests.find((r) => r.path === "/attachment/status")?.body,
      ).toMatchObject({
        key: attachment.reference.key,
        status: { upload_status: result.upload_status },
      });
    },
  );
});
