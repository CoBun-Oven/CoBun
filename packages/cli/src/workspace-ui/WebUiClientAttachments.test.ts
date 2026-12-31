import { runInNewContext } from "node:vm";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  type BrowserAttachment,
  type OutputImageSource,
  WEB_UI_CLIENT_ATTACHMENTS_SCRIPT,
} from "./WebUiClientAttachments.js";

function fixture() {
  const calls: string[] = [];
  const warnings: string[] = [];
  const state = { ready: true, attachments: [] as BrowserAttachment[] };
  const controller = runInNewContext(
    WEB_UI_CLIENT_ATTACHMENTS_SCRIPT + "({ attachOutputImage, uploadingImages })",
    {
      state,
      copy: { attachmentLimit: "limit" },
      elements: { attachmentInput: {} },
      updateSendButtonState() {},
      showToast(message: string) {
        warnings.push(message);
      },
      async api(route: string) {
        calls.push(route);
        return { attachment: { id: "test" } };
      },
    },
  ) as {
    attachOutputImage(source: OutputImageSource): Promise<void>;
    uploadingImages(): boolean;
  };
  return { ...controller, state, calls, warnings };
}

describe("output image reservations", () => {
  const image = new File(["test"], "poster.png", { type: "image/png" });
  it("reserves once per path and releases the send lock on failure", async () => {
    const host = fixture();
    let reads = 0;
    const source = {
      path: "a/poster.png",
      current: () => true,
      async read(): Promise<File> {
        reads++;
        throw new Error("unavailable");
      },
    };
    const first = host.attachOutputImage(source);
    expect(host.uploadingImages()).toBe(true);
    await Promise.all([first, host.attachOutputImage(source)]);
    expect(reads).toBe(1);
    expect(host.warnings).toHaveLength(1);
    expect(host.uploadingImages()).toBe(false);
    await host.attachOutputImage(source);
    expect(reads).toBe(2);
  });

  it("never uploads to a draft that replaced the original during the read", async () => {
    const host = fixture();
    const original = host.state.attachments;
    const pending = host.attachOutputImage({
      path: "a/poster.png",
      current: () => true,
      read: async () => image,
    });
    host.state.attachments = [];
    expect(host.uploadingImages()).toBe(false);
    await pending;
    expect(host.calls).toEqual([]);
    expect(original).toEqual([]);
    expect(host.state.attachments).toEqual([]);
  });

  it("releases an uploaded image when its reference disappears before the response", async () => {
    const host = fixture();
    await host.attachOutputImage({
      path: "a/poster.png",
      current: () => !host.calls.length,
      read: async () => image,
    });
    expect(host.calls).toEqual(["uploadAttachment", "removeAttachment"]);
    expect(host.state.attachments).toEqual([]);
    expect(host.uploadingImages()).toBe(false);
  });

  it("counts pending reads against the four-image limit", async () => {
    const host = fixture();
    await Promise.all([1, 2, 3, 4, 5].map(id => host.attachOutputImage({
      path: id + "/poster.png",
      current: () => false,
      read: async () => image,
    })));
    expect(host.warnings).toEqual(["limit"]);
    expect(host.uploadingImages()).toBe(false);
  });
});
