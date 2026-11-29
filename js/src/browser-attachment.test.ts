import { expect, test, vi } from "vite-plus/test";
import { ReadonlyAttachment } from "./browser/index";

test("browser attachments encode binary data without Node Buffer", async () => {
  const attachment = new ReadonlyAttachment({
    type: "braintrust_attachment",
    filename: "trace.bin",
    content_type: "application/octet-stream",
    key: "trace.bin",
  });
  const blob = new Blob([new Uint8Array([0x00, 0x80, 0xff, 0x40])]);
  vi.spyOn(attachment, "data").mockResolvedValue(blob);

  vi.stubGlobal("Buffer", undefined);
  try {
    await expect(attachment.asBase64Url()).resolves.toBe(
      "data:application/octet-stream;base64,AID/QA==",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
