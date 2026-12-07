import {
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { ConfigSchema, type CoBunConfig } from "@cobun-oven/config";
import { createDefaultToolRegistry } from "../defaultRegistry.js";
import { WebSearchTool } from "./search.js";

describe("WebSearchTool", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("should scrape search results from mock HTML response", async () => {
    const mockHtml = `
      <html>
        <body>
          <div class="links_main links_deep result__body">
            <a class="result__a" href="https://example.com/test-result">Test Page Title</a>
            <span class="result__snippet">This is a description snippet of the test result.</span>
            <div class="clear"></div>
          </div>
        </body>
      </html>
    `;

    global.fetch = async () => {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => mockHtml,
      } as any;
    };

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "test query" },
      { cwd: process.cwd(), sessionId: "test" },
    );
    expect(res.ok).toBe(true);
    expect(res.display).toContain("quality:");
    expect(res.data).toContain("https://example.com/test-result");
    expect(res.data).toContain("Test Page Title");
    expect(res.data).toContain(
      "This is a description snippet of the test result.",
    );
  });

  it("rejects weak generic search results instead of presenting them as success", async () => {
    global.fetch = vi.fn(async () => {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => `
          <ol>
            <li class="b_algo">
              <h2><a href="https://example.com/unrelated">Unrelated Result</a></h2>
              <p>Short.</p>
            </li>
          </ol>
        `,
      } as any;
    }) as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      {
        query: "deepseek context caching prompt_cache_hit_tokens",
        maxResults: 1,
      },
      {
        cwd: process.cwd(),
        sessionId: "test",
        config: {
          tools: {
            webSearch: {
              enabled: true,
              provider: "bing",
              searxngUrls: [],
              tavilyApiKeyEnv: "TAVILY_API_KEY",
              tavilyBaseUrl: "https://api.tavily.com/search",
              timeoutMs: 8000,
              maxResults: 5,
            },
          },
        } as any,
      },
    );

    expect(res.ok).toBe(false);
    expect(res.error).toContain("low-confidence results");
    expect(res.error).toContain("matchedTerms=0/");
  });

  it("rejects oversized search responses before buffering them", async () => {
    global.fetch = vi.fn(async () => {
      return new Response("ignored", {
        headers: { "content-length": String(4 * 1024 * 1024 + 1) },
      });
    }) as typeof fetch;

    const result = await new WebSearchTool().execute(
      { query: "bounded response test" },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("4194304-byte limit");
  });

  it("uses fresh structured news results before generic HTML search", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T17:30:00Z"));
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain("news.google.com/rss/search");
      return {
        status: 200,
        statusText: "OK",
        text: async () => `
          <rss>
            <channel>
              <item>
                <title>全球科技行业发布最新安全标准</title>
                <link>https://news.google.com/rss/articles/example</link>
                <description>多家机构发布最新软件供应链安全标准。</description>
                <pubDate>Mon, 27 Jul 2026 16:30:00 GMT</pubDate>
              </item>
            </channel>
          </rss>
        `,
      } as any;
    });
    global.fetch = fetchMock as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "今日科技新闻", maxResults: 5 },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(res.ok).toBe(true);
    expect(res.data).toContain("全球科技行业发布最新安全标准");
    expect(res.data).toContain("Published:");
    expect(res.display).toContain("Google News RSS");
    expect(res.display).toContain("freshResults=1");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("accepts fresh results for a generic conversational news question", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T01:30:00+08:00"));
    const fetchMock = vi.fn(
      async (_input: Parameters<typeof fetch>[0]) =>
        ({
          status: 200,
          statusText: "OK",
          text: async () => `
            <rss>
              <channel>
                <item>
                  <title>全球供应链发布新的安全协作计划</title>
                  <link>https://news.google.com/rss/articles/generic-news</link>
                  <description>&lt;a href="https://example.com"&gt;多家机构公布跨区域安全协作与实施时间表。&lt;/a&gt;</description>
                  <pubDate>Mon, 27 Jul 2026 16:45:00 GMT</pubDate>
                </item>
              </channel>
            </rss>
          `,
        }) as any,
    );
    global.fetch = fetchMock as any;

    const res = await new WebSearchTool().execute(
      { query: "今天有啥新闻吗", maxResults: 5 },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("news.google.com/rss?");
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain("/rss/search");
    expect(res.display).toContain("matchedTerms=0/0");
    expect(res.display).toContain("freshResults=1");
    expect(res.display).toContain("Google News Top Stories");
    expect(res.data).toContain("多家机构公布跨区域安全协作与实施时间表。");
    expect(res.data).not.toContain("<a ");
  });

  it("searches dated news without applying the live-news freshness gate", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T01:30:00+08:00"));
    const fetchMock = vi.fn(
      async (_input: Parameters<typeof fetch>[0]) =>
        ({
          status: 200,
          statusText: "OK",
          text: async () => `
            <rss>
              <channel>
                <item>
                  <title>2025 年元旦国际新闻回顾</title>
                  <link>https://news.google.com/rss/articles/historical-news</link>
                  <description>这是一份包含政策、经济与科技动态的历史新闻回顾。</description>
                  <pubDate>Wed, 01 Jan 2025 12:00:00 GMT</pubDate>
                </item>
              </channel>
            </rss>
          `,
        }) as any,
    );
    global.fetch = fetchMock as any;

    const res = await new WebSearchTool().execute(
      { query: "2025-01-01 新闻", maxResults: 5 },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/rss/search");
    expect(res.display).toContain("freshResults=0");
    expect(res.data).toContain("2025 年元旦国际新闻回顾");
  });

  it("uses configured SearXNG JSON endpoint before HTML fallbacks", async () => {
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0]) => {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () =>
          JSON.stringify({
            results: [
              {
                title: "DeepSeek API Docs",
                url: "https://api-docs.deepseek.com/",
                content: "Official DeepSeek API documentation.",
              },
            ],
          }),
      } as any;
    });
    global.fetch = fetchMock as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "deepseek api docs", maxResults: 3 },
      {
        cwd: process.cwd(),
        sessionId: "test",
        config: {
          tools: {
            webSearch: {
              enabled: true,
              provider: "searxng",
              searxngUrls: ["https://search.local"],
              tavilyApiKeyEnv: "TAVILY_API_KEY",
              tavilyBaseUrl: "https://api.tavily.com/search",
              timeoutMs: 8000,
              maxResults: 5,
            },
          },
        } as any,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.data).toContain("DeepSeek API Docs");
    expect(fetchMock.mock.calls[0][0]).toContain(
      "https://search.local/search?",
    );
    expect(fetchMock.mock.calls[0][0]).toContain("format=json");
  });

  it("decodes Bing redirect links into direct result URLs", async () => {
    const targetUrl = "https://api-docs.deepseek.com/guides/kv_cache";
    const redirectPayload = "a1" + Buffer.from(targetUrl).toString("base64url");
    global.fetch = vi.fn(async () => {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => `
          <ol>
            <li class="b_algo">
              <h2><a href="https://www.bing.com/ck/a?u=${redirectPayload}">DeepSeek Context Caching</a></h2>
              <p>DeepSeek context caching guide.</p>
            </li>
          </ol>
        `,
      } as any;
    }) as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "deepseek context caching", maxResults: 1 },
      {
        cwd: process.cwd(),
        sessionId: "test",
        config: {
          tools: {
            webSearch: {
              enabled: true,
              provider: "bing",
              searxngUrls: [],
              tavilyApiKeyEnv: "TAVILY_API_KEY",
              tavilyBaseUrl: "https://api.tavily.com/search",
              timeoutMs: 8000,
              maxResults: 5,
            },
          },
        } as any,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.data).toContain(targetUrl);
    expect(res.data).not.toContain("bing.com/ck/a");
  });

  it("returns structured Open-Meteo data for weather queries before generic search", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-28T02:00:00+08:00"));
    const fetchMock = vi.fn(async (url: string) => {
      if (new URL(url).hostname === "geocoding-api.open-meteo.com") {
        return {
          status: 200,
          statusText: "OK",
          text: async () =>
            JSON.stringify({
              results: [
                {
                  name: "杭州",
                  admin1: "浙江省",
                  country: "中国",
                  latitude: 30.29365,
                  longitude: 120.16142,
                  timezone: "Asia/Shanghai",
                },
              ],
            }),
        } as any;
      }

      if (url.includes("api.open-meteo.com/v1/forecast")) {
        return {
          status: 200,
          statusText: "OK",
          text: async () =>
            JSON.stringify({
              timezone: "Asia/Shanghai",
              daily_units: {
                temperature_2m_max: "°C",
                temperature_2m_min: "°C",
                precipitation_sum: "mm",
              },
              daily: {
                time: ["2026-06-29"],
                weather_code: [61],
                temperature_2m_max: [29.1],
                temperature_2m_min: [24.3],
                precipitation_sum: [12.4],
              },
            }),
        } as any;
      }

      throw new Error(`unexpected url ${url}`);
    });
    global.fetch = fetchMock as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "杭州天气 2026/6/29", maxResults: 5 },
      {
        cwd: process.cwd(),
        sessionId: "test",
        config: {
          tools: {
            webSearch: {
              enabled: true,
              provider: "bing",
              searxngUrls: [],
              tavilyApiKeyEnv: "TAVILY_API_KEY",
              tavilyBaseUrl: "https://api.tavily.com/search",
              timeoutMs: 8000,
              maxResults: 5,
            },
          },
        } as any,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.display).toContain("Open-Meteo");
    expect(res.data).toContain("Source: Open-Meteo weather API");
    expect(res.data).toContain("Location: 杭州, 浙江省, 中国");
    expect(res.data).toContain("2026-06-29");
    expect(res.data).toContain("小雨");
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "start_date=2026-06-29",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("includes current Open-Meteo conditions for today's weather queries", async () => {
    vi.useFakeTimers();
    // The location is already on June 30 while the host can still be on June
    // 29. This catches accidental use of the CI runner's local time zone.
    vi.setSystemTime(new Date("2026-06-29T12:00:00Z"));

    const fetchMock = vi.fn(async (url: string) => {
      if (new URL(url).hostname === "geocoding-api.open-meteo.com") {
        return {
          status: 200,
          statusText: "OK",
          text: async () =>
            JSON.stringify({
              results: [
                {
                  name: "杭州",
                  country: "中国",
                  latitude: 30.29365,
                  longitude: 120.16142,
                  timezone: "Pacific/Kiritimati",
                },
              ],
            }),
        } as any;
      }

      return {
        status: 200,
        statusText: "OK",
        text: async () =>
          JSON.stringify({
            timezone: "Pacific/Kiritimati",
            current_units: {
              temperature_2m: "°C",
              apparent_temperature: "°C",
              relative_humidity_2m: "%",
              wind_speed_10m: "km/h",
              precipitation: "mm",
              rain: "mm",
            },
            current: {
              time: "2026-06-30T02:00",
              temperature_2m: 25.2,
              apparent_temperature: 31.4,
              relative_humidity_2m: 99,
              precipitation: 0.2,
              rain: 0.1,
              weather_code: 95,
              wind_speed_10m: 3.3,
            },
            daily_units: {
              temperature_2m_max: "°C",
              temperature_2m_min: "°C",
              precipitation_sum: "mm",
            },
            daily: {
              time: ["2026-06-30"],
              weather_code: [95],
              temperature_2m_max: [28.2],
              temperature_2m_min: [24.7],
              precipitation_sum: [33.5],
            },
          }),
      } as any;
    });
    global.fetch = fetchMock as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "杭州今天天气", maxResults: 5 },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(res.ok).toBe(true);
    expect(res.data).toContain("Current: 2026-06-30T02:00");
    expect(res.data).toContain("temperature 25.2 °C");
    expect(res.data).toContain("Daily weather:");
    expect(String(fetchMock.mock.calls[1][0])).toContain("current=");
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "start_date=2026-06-30",
    );
  });

  it("passes the full 20-result cap to configured search providers", async () => {
    const previousApiKey = process.env.TEST_TAVILY_API_KEY;
    process.env.TEST_TAVILY_API_KEY = "test-key";
    const fetchMock = vi.fn(
      async (
        _input: Parameters<typeof fetch>[0],
        _init?: Parameters<typeof fetch>[1],
      ) => {
        return {
          status: 200,
          statusText: "OK",
          text: async () =>
            JSON.stringify({
              results: [
                {
                  title: "DeepSeek API Documentation",
                  url: "https://example.com/result",
                  content: "DeepSeek API docs and usage guide.",
                },
              ],
            }),
        } as any;
      },
    );
    global.fetch = fetchMock as any;

    try {
      const tool = new WebSearchTool();
      const res = await tool.execute(
        { query: "deepseek api docs", maxResults: 20 },
        {
          cwd: process.cwd(),
          sessionId: "test",
          config: {
            tools: {
              webSearch: {
                enabled: true,
                provider: "tavily",
                searxngUrls: [],
                tavilyApiKeyEnv: "TEST_TAVILY_API_KEY",
                tavilyBaseUrl: "https://api.tavily.com/search",
                timeoutMs: 8000,
                maxResults: 8,
              },
            },
          } as any,
        },
      );

      const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
      expect(res.ok).toBe(true);
      expect(JSON.parse(String(requestInit.body)).max_results).toBe(20);
    } finally {
      if (previousApiKey === undefined) {
        delete process.env.TEST_TAVILY_API_KEY;
      } else {
        process.env.TEST_TAVILY_API_KEY = previousApiKey;
      }
    }
  });

  it("runs auto fallback HTML providers concurrently after configured providers", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calls.push(url);
      if (
        new URL(url).hostname === "127.0.0.1"
        || new URL(url).hostname === "localhost"
      ) {
        return {
          status: 200,
          statusText: "OK",
          text: async () => JSON.stringify({ results: [] }),
        } as any;
      }
      if (new URL(url).hostname === "www.bing.com") {
        return {
          status: 200,
          statusText: "OK",
          text: async () => `
            <ol>
              <li class="b_algo">
                <h2><a href="https://example.com/bing">DeepSeek Context Caching</a></h2>
                <p>DeepSeek context caching documentation and examples.</p>
              </li>
            </ol>
          `,
        } as any;
      }
      return {
        status: 200,
        statusText: "OK",
        text: async () => "",
      } as any;
    });
    global.fetch = fetchMock as any;

    const tool = new WebSearchTool();
    const res = await tool.execute(
      { query: "deepseek context caching", maxResults: 3 },
      {
        cwd: process.cwd(),
        sessionId: "test",
        config: {
          tools: {
            webSearch: {
              enabled: true,
              provider: "auto",
              searxngUrls: [],
              tavilyApiKeyEnv: "NO_TAVILY_KEY",
              tavilyBaseUrl: "https://api.tavily.com/search",
              timeoutMs: 8000,
              maxResults: 5,
            },
          },
        } as any,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.data).toContain("DeepSeek Context Caching");
    expect(calls.some((url) => new URL(url).hostname === "127.0.0.1")).toBe(
      true,
    );
    expect(calls.some((url) => new URL(url).hostname === "www.bing.com")).toBe(
      true,
    );
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("returns the first acceptable fallback and cancels slower peers", async () => {
    let cancelledPeers = 0;
    const fetchMock = vi.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        if (new URL(url).hostname === "www.bing.com") {
          return new Response(
            '<li class="b_algo"><h2><a href="https://api-docs.deepseek.com/guides/kv_cache">DeepSeek context caching</a></h2><p>DeepSeek context caching documentation and implementation guide.</p></li>',
            { headers: { "content-type": "text/html" } },
          );
        }
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              cancelledPeers += 1;
              reject(new DOMException("cancelled", "AbortError"));
            },
            { once: true },
          );
        });
      },
    );
    global.fetch = fetchMock as typeof fetch;

    const result = await new WebSearchTool().execute(
      { query: "deepseek context caching", maxResults: 3 },
      { cwd: process.cwd(), sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toContain("api-docs.deepseek.com");
    expect(cancelledPeers).toBeGreaterThan(0);
  });

  describe("Task search", () => {
    const query = { query: "Node.js AbortSignal timeout documentation" };
    const bingResult =
      '<li class="b_algo"><h2><a href="https://nodejs.org/api/globals.html">Node.js AbortSignal timeout documentation</a></h2><p>Node.js AbortSignal timeout documentation and examples.</p></li>';

    function taskContext(
      settings: Partial<CoBunConfig["tools"]["webSearch"]>,
      abortSignal?: AbortSignal,
    ) {
      return {
        cwd: process.cwd(),
        sessionId: "task",
        config: ConfigSchema.parse({ tools: { webSearch: settings } }),
        abortSignal,
      };
    }

    beforeEach(() => {
      for (const name of [
        "COBUN_WEB_SEARCH_PROVIDER",
        "COBUN_SEARXNG_URL",
        "SEARXNG_URL",
        "COBUN_TAVILY_API_KEY",
        "TAVILY_API_KEY",
        "COBUN_BING_SEARCH_URL",
        "COBUN_WEB_SEARCH_TIMEOUT_MS",
      ]) vi.stubEnv(name, undefined);
    });

    it("uses the configured SearXNG first and preserves fresh dates in the Task registry", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
      const search = createDefaultToolRegistry().get("web_search");
      if (!search) throw new Error("Missing Task search tool");
      const fetchMock = vi.fn(async () => Response.json({
        results: [{
          title: "Node.js latest release news",
          url: "https://nodejs.org/en/blog/release",
          content: "Node.js latest release news and documentation.",
          publishedDate: "2026-12-05T11:00:00Z",
        }],
      }));
      global.fetch = fetchMock;

      const result = await search.execute(
        { query: "latest Node.js release news" },
        taskContext({ provider: "auto", searxngUrls: ["https://search.example.test"] }),
      );

      expect(result.ok).toBe(true);
      expect(result.data).toContain("Published: 2026-12-05T11:00:00.000Z");
      expect(result.display).toContain("SearXNG (search.example.test)");
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("keeps a fixed backend even for weather and news queries", async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 403 }));
      global.fetch = fetchMock;
      const result = await new WebSearchTool("task").execute(
        { query: "today Shanghai weather news" },
        taskContext({ provider: "bing" }),
      );

      expect(result.ok).toBe(false);
      expect(result.error).toContain("Bing HTML returned HTTP 403");
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("https://www.bing.com/search?"),
        expect.anything(),
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("tries an explicitly configured fallback after the first backend rejects the request", async () => {
      const requested: string[] = [];
      global.fetch = async url => {
        requested.push(new URL(String(url)).hostname);
        return requested.length === 1
          ? new Response(null, { status: 403 })
          : new Response(bingResult);
      };
      const result = await new WebSearchTool("task").execute(
        query,
        taskContext({
          provider: "searxng",
          searxngUrls: ["https://search.example.test"],
          fallbackProviders: ["bing"],
        }),
      );

      expect(result.ok).toBe(true);
      expect(requested).toEqual(["search.example.test", "www.bing.com"]);
      expect(result.display).toContain("Used a fallback");
      expect(result.display).toContain("SearXNG (search.example.test) returned HTTP 403");
    });

    it("selects a dedicated DeepSeek backend for the Task registry", async () => {
      vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
      const search = createDefaultToolRegistry().get("web_search");
      if (!search) throw new Error("Missing Task search tool");
      const fetchMock = vi.fn(async () => Response.json({
        results: [{
          title: query.query,
          url: "https://nodejs.org/api/globals.html",
          snippet: "See Node.js documentation for details.",
        }],
      }));
      global.fetch = fetchMock;

      const result = await search.execute(
        query,
        taskContext({ provider: "searxng", taskProvider: "deepseek" }),
      );

      expect(result.ok).toBe(true);
      expect(result.display).toContain("DeepSeek search completed");
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.deepseek.com/v1/tools/search",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("falls back from a DeepSeek rejection only to configured Task backends", async () => {
      vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(null, { status: 429 }))
        .mockResolvedValueOnce(new Response(bingResult));
      global.fetch = fetchMock;

      const result = await new WebSearchTool("task").execute(
        query,
        taskContext({ taskProvider: "deepseek", fallbackProviders: ["bing"] }),
      );

      expect(result.ok).toBe(true);
      expect(result.display).toContain("Bing HTML");
      expect(result.display).toContain("HTTP 429");
      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual([
        "api.deepseek.com",
        "www.bing.com",
      ]);
      const [, options] = fetchMock.mock.calls[1];
      expect(new Headers(options.headers).has("Authorization")).toBe(false);
    });

    it("retains uncertain DeepSeek billing when a fallback returns results", async () => {
      vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
      const fetchMock = vi.fn()
        .mockRejectedValueOnce(new Error("connection lost"))
        .mockResolvedValueOnce(new Response(bingResult));
      global.fetch = fetchMock;

      const result = await new WebSearchTool("task").execute(
        query,
        taskContext({ taskProvider: "deepseek", fallbackProviders: ["bing"] }),
      );

      expect(result.ok).toBe(true);
      expect(result.metadata?.externalUsageUnknown).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("keeps a zero-charge receipt when an empty DeepSeek search falls back", async () => {
      vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
      global.fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({ results: [] }))
        .mockResolvedValueOnce(new Response(bingResult));

      const result = await new WebSearchTool("task").execute(
        query,
        taskContext({ taskProvider: "deepseek", fallbackProviders: ["bing"] }),
      );

      expect(result.ok).toBe(true);
      expect(result.display).toContain("DeepSeek returned no results");
      expect(result.metadata?.externalUsage).toMatchObject({ successfulRequests: 0 });
    });

    it("leaves the standalone Chat tool's existing backend selection in place", async () => {
      vi.stubEnv("COBUN_DISABLE_LOCAL_SEARXNG", "1");
      const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
      global.fetch = fetchMock;
      const result = await new WebSearchTool().execute(
        query,
        taskContext({
          provider: "searxng",
          taskProvider: "deepseek",
          searxngUrls: ["https://search.example.test"],
          fallbackProviders: ["bing"],
        }),
      );

      expect(result.ok).toBe(false);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("https://search.example.test/search?"),
        expect.anything(),
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("allows Chat mode to use taskProvider deepseek when provider is auto", async () => {
      vi.stubEnv("DEEPSEEK_API_KEY", "fixture-only");
      const fetchMock = vi.fn(async () => Response.json({
        results: [{
          title: query.query,
          url: "https://nodejs.org/api/globals.html",
          snippet: "See Node.js documentation for details.",
        }],
      }));
      global.fetch = fetchMock;

      const result = await new WebSearchTool("chat").execute(
        query,
        taskContext({ provider: "auto", taskProvider: "deepseek" }),
      );

      expect(result.ok).toBe(true);
      expect(result.display).toContain("DeepSeek search completed");
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.deepseek.com/v1/tools/search",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("falls back when the first backend only returns results with unusable links", async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(Response.json({
          results: [{
            title: query.query,
            url: "javascript:alert(1)",
            content: query.query,
          }],
        }))
        .mockResolvedValueOnce(new Response(bingResult));
      global.fetch = fetchMock;
      const result = await new WebSearchTool("task").execute(
        query,
        taskContext({
          provider: "searxng",
          searxngUrls: ["https://search.example.test"],
          fallbackProviders: ["bing"],
        }),
      );

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.ok).toBe(true);
      expect(result.data).toContain("https://nodejs.org/api/globals.html");
      expect(result.display).toContain("returned 0 results");
    });

    it("leaves enough time for the fallback and ends the entire search within its budget", async () => {
      vi.useFakeTimers();
      const starts: number[] = [];
      global.fetch = async (_url, init) => {
        starts.push(performance.now());
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(null, { status: 503 })), 5_000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          }, { once: true });
        });
      };
      const result = new WebSearchTool("task").execute(
        query,
        taskContext({
          provider: "searxng",
          searxngUrls: ["https://search.example.test"],
          fallbackProviders: ["bing"],
          timeoutMs: 1000,
        }),
      );

      await vi.advanceTimersByTimeAsync(1000);
      expect(starts).toEqual([0, 500]);
      expect((await result).error).toContain("1s total timeout");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("stops after cancellation without sending the query to the next backend", async () => {
      const controller = new AbortController();
      const fetchMock = vi.fn(async (_url, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        })
      );
      global.fetch = fetchMock;
      const result = new WebSearchTool("task").execute(
        query,
        taskContext({
          provider: "searxng",
          searxngUrls: ["https://search.example.test"],
          fallbackProviders: ["bing"],
        }, controller.signal),
      );
      controller.abort();

      expect(await result).toMatchObject({ ok: false, failure: { code: "cancelled" } });
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });
});
