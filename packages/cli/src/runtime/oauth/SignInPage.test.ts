import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { it } from "../../../../../scripts/testing/support.mjs";
import { startSignInPage } from "./SignInPage.js";
import { SignInError } from "./SignInError.js";
import type { SignInProvider } from "./SignInMarks.js";

async function render(provider: SignInProvider, desktop: boolean, failure?: SignInError) {
  const server = createServer((_, res) => {
    const finish = startSignInPage(res, "zh", provider, desktop);
    finish(failure);
    finish();
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(
      "http://127.0.0.1:" + address.port + "/auth/callback?code=private-value",
    );
    const policy = response.headers.get("content-security-policy");
    assert.match(policy ?? "", /default-src 'none'/);
    const html = await response.text();
    assert.doesNotMatch(html, /private-value|关闭此页|<link|(?:src|srcset|href)="https?:/);
    const nonce = html.match(/<style nonce="([^"]+)"/)?.[1];
    assert.ok(nonce && policy?.includes("'nonce-" + nonce + "'"));
    assert.ok(html.includes('<script nonce="' + nonce + '">history.replaceState'));
    return html;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

it("pairs each provider with the bun and keeps the desktop return link free of callback data", async () => {
  const appIcon = readFileSync(new URL("./marks/cobun.png", import.meta.url));
  const bundle = readFileSync(
    new URL("../../../../../native/cobun-desktop/CoBun.icns", import.meta.url),
  );
  assert.ok(bundle.includes(appIcon));
  const files = { ChatGPT: "openai", "Hugging Face": "huggingface", OpenRouter: "openrouter" };
  for (const provider of ["ChatGPT", "Hugging Face", "OpenRouter"] as const) {
    const html = await render(provider, true);
    assert.ok(html.includes(`aria-label="${provider} 授权成功"`));
    assert.doesNotMatch(html, /已连接/);
    assert.ok(html.includes("<h1>小面包出炉了，趁热开聊吧</h1>"));
    assert.match(html, /prefers-reduced-motion/);
    assert.match(html, /prefers-color-scheme: dark/);
    assert.equal(html.match(/cobun:\/\//g)?.length, 1);
    assert.ok(
      html.includes(
        '咦，咋还没动静，<a href="cobun://oauth/return" aria-label="返回 CoBun">点点我吧',
      ),
    );
    assert.doesNotMatch(html, /setTimeout|return\.waiting|text-decoration:\s*underline/);
    assert.ok(html.includes("data:image/png;base64," + appIcon.toString("base64")));
    for (const suffix of provider === "Hugging Face" ? [""] : ["", "-dark"]) {
      const asset = readFileSync(
        new URL("./marks/" + files[provider] + suffix + ".svg", import.meta.url),
      );
      assert.ok(html.includes("data:image/svg+xml;base64," + asset.toString("base64")));
    }
  }
  assert.doesNotMatch(await render("ChatGPT", false), /cobun:\/\/|还没动静|setTimeout/);
});

it("never announces success after a cancelled or failed sign-in", async () => {
  for (const reason of ["cancelled", "catalog"] as const) {
    const html = await render("Hugging Face", true, new SignInError(reason));
    assert.doesNotMatch(html, /class="connected"|还没动静|出炉|setTimeout/);
    assert.match(html, /href="cobun:\/\/oauth\/return"/);
    assert.ok(html.includes(reason === "cancelled" ? "已取消登录" : "无法获取模型列表"));
  }
});
