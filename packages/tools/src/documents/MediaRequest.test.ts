import { expect, it } from "../../../../scripts/testing/support.mjs";
import { mediaIntent, mediaRequest, progressPath } from "./MediaRequest.js";

it("shares only the intent with the composer and never submits a progress check as a new job", () => {
  for (const text of ["check progress", "繼續查詢", "生成好了吗？"]) {
    expect(mediaIntent(text)).toEqual({ kind: "progress" });
    expect(mediaRequest(text)).toBeUndefined();
  }
  expect(mediaIntent("请画一幅森林")).toEqual({ kind: "image" });
  expect(mediaIntent("Create a 4-second portrait video")).toEqual({
    kind: "video",
    options: { ratio: "9:16", duration: 4 },
  });
});

it("recognizes standalone requests and preserves the user's prompt and video settings", () => {
  for (const prompt of [
    "你帮我生成一张风景图吧，内容不限",
    "畫一隻貓",
    "生图：雪山日出",
    "请帮我画一幅油画",
    "Draw a sailboat at dusk",
    "Please generate an image of two cats",
  ]) expect(mediaRequest(prompt)).toMatchObject({ name: "generate_image", input: { prompt } });
  for (const prompt of [
    "生成一段四秒竖屏720p视频，夕阳下的帆船",
    "請幫我製作一段 4 秒 720P 直式影片",
    "Create a 4-second portrait video at 720p",
  ])
    expect(mediaRequest(prompt)).toMatchObject({
      name: "generate_video",
      input: { prompt, ratio: "9:16", resolution: "720P", duration: 4 },
    });
  expect(mediaRequest("生成一段8秒16:9的1080p短片")).toMatchObject({
    input: { duration: 8, ratio: "16:9", resolution: "1080P" },
  });
});

it("leaves questions, quoted instructions, code, multi-step or ambiguous requests to the model", () => {
  for (const text of [
    "你不能直接生图吗",
    "生成图片需要多少钱",
    "不要生成视频",
    "生成一张图的提示词",
    "画一个流程图",
    "生成一张 SVG 图片",
    "做一个视频生成器",
    "生成一段视频的接口代码",
    "生成一张图和一段视频",
    "把上一张改成夜景",
    "翻译：生成一张图片",
    "生成两张海报",
    "生成一张猫的图片和一张狗的图片",
    "生成三至六秒的短片",
    "Generate a 4 to 8 second video",
    "Generate an image and a second image",
    "Generate an image but do not submit",
    "生成一个 4K 视频",
    "生成一段 4:3 的视频",
    "生成 3.5 秒的短片",
    "生成一段视频，然后剪辑",
    "Make a video game",
    "Draw conclusions from this report",
    "Create an image prompt",
    "How can I generate a video?",
    "Generate a video of the previous image",
  ]) expect(mediaRequest(text)).toBeUndefined();
});

it("never guesses among concurrent jobs or starts a new job for a lookup", () => {
  const paths = ["a.png", "视频 2.mp4"];
  expect(progressPath("继续查询", paths)).toBeUndefined();
  expect(progressPath("Check progress a.png?", paths)).toBe(paths[0]);
  expect(progressPath("继续查询 视频 2.mp4？", paths)).toBe(paths[1]);
  expect(progressPath("Check progress missing.png?", ["a.png"])).toBeUndefined();
  expect(progressPath("继续查询 视频 2.mp4", paths)).toBe(paths[1]);
  expect(progressPath("check progress missing.png", paths)).toBeUndefined();
  expect(progressPath("继续查询 ../a.png", paths)).toBeUndefined();
  expect(mediaRequest("继续查询 a.png")).toBeUndefined();
});

it("binds direct paid requests to the originating turn rather than prompt text", () => {
  const request = (turn: string) => mediaRequest("生成一张图片，海浪", undefined, turn)?.input.path;
  expect(request("turn1")).toBeDefined();
  expect(request("turn1")).toBe(request("turn1"));
  expect(request("turn1")).not.toBe(request("turn2"));
});
