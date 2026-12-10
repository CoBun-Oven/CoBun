import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import {
  inferPortTag,
  matchScopedPorts,
  parseLsofCwdMap,
  parseLsofListeningPorts,
  parsePsCommandMap,
} from "./WebUiBrowserPorts.js";

describe("browser live local port discovery", () => {
  it("parses lsof listening sockets, cwds, and ps commands", () => {
    const lsofPorts = [
      "p101",
      "cnode",
      "n127.0.0.1:5173",
      "n[::1]:5173",
      "p202",
      "cControlCenter",
      "n*:5000",
      "p303",
      "cpython3",
      "n*:8000",
    ].join("\n");
    const cwds = [
      "p101",
      "n/Users/me/app/packages/web",
      "p202",
      "n/",
      "p303",
      "n/Users/me/other",
    ].join("\n");
    const cmds = [
      "  101 node /Users/me/app/node_modules/.bin/vite --port 5173",
      "  202 /System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter",
      "  303 python3 -m http.server 8000",
    ].join("\n");

    const ports = parseLsofListeningPorts(lsofPorts);
    const cwdMap = parseLsofCwdMap(cwds);
    const commandMap = parsePsCommandMap(cmds);

    const projectMatches = matchScopedPorts(ports, {
      projectDir: "/Users/me/app",
      cwdMap,
      commandMap,
      excludePorts: [4123],
    });
    expect(projectMatches).toEqual([
      {
        port: 5173,
        url: "http://localhost:5173/",
        label: "localhost:5173",
        tag: "Vite",
      },
    ]);
  });

  it("does not leak sibling prefix directories or own CoBun port", () => {
    const ports = parseLsofListeningPorts(
      "p10\ncnode\nn127.0.0.1:3000\np11\ncnode\nn127.0.0.1:8199\n",
    );
    const cwdMap = parseLsofCwdMap("p10\nn/Users/me/app-other\np11\nn/Users/me/app\n");
    const commandMap = parsePsCommandMap("10 node next dev\n11 node server.js\n");
    expect(
      matchScopedPorts(ports, {
        projectDir: "/Users/me/app",
        cwdMap,
        commandMap,
        excludePorts: [8199],
      }),
    ).toEqual([]);
  });

  it("matches user dev servers and excludes ControlCenter in chat mode", () => {
    const ports = parseLsofListeningPorts(
      "p202\ncControlCenter\nn*:7000\np303\ncpython3\nn127.0.0.1:8000\n",
    );
    const cwdMap = parseLsofCwdMap("p202\nn/\np303\nn/Users/me/chat-scratch\n");
    const commandMap = parsePsCommandMap(
      "202 /System/ControlCenter\n303 python3 -m uvicorn app:main --port 8000\n",
    );
    expect(
      matchScopedPorts(ports, {
        chatDir: "/Users/me/.cobun/chat",
        homeDir: "/Users/me",
        cwdMap,
        commandMap,
      }),
    ).toEqual([
      {
        port: 8000,
        url: "http://localhost:8000/",
        label: "localhost:8000",
        tag: "FastAPI",
      },
    ]);
    expect(inferPortTag("node", "next dev")).toBe("Next.js");
  });

  it("keeps user dev servers inside repos whose path contains CoBun-Oven or webui", () => {
    const ports = parseLsofListeningPorts(
      "p101\ncnode\nn127.0.0.1:4100\np102\ncnode\nn127.0.0.1:8199\n",
    );
    const cwdMap = parseLsofCwdMap(
      "p101\nn/Users/me/CoBun-Oven/demo-webui\np102\nn/Users/me/CoBun-Oven/CoBun\n",
    );
    const commandMap = parsePsCommandMap(
      "101 node /Users/me/CoBun-Oven/demo-webui/scripts/dev.js\n102 node /Users/me/CoBun-Oven/CoBun/packages/cli/dist/index.js webui\n",
    );
    expect(
      matchScopedPorts(ports, {
        projectDir: "/Users/me/CoBun-Oven/demo-webui",
        cwdMap,
        commandMap,
      }),
    ).toEqual([
      {
        port: 4100,
        url: "http://localhost:4100/",
        label: "localhost:4100",
        tag: "Node",
      },
    ]);
  });

  it("does not match sibling prefix paths in command lines or unknown CWD processes in chat mode", () => {
    const ports = parseLsofListeningPorts(
      "p101\ncnode\nn127.0.0.1:4100\np102\ncnode\nn127.0.0.1:4200\n",
    );
    const cwdMap = parseLsofCwdMap("p101\nn/tmp\n");
    const commandMap = parsePsCommandMap(
      "101 node /Users/me/app-prod/server.js\n102 node /tmp/scratch.js\n",
    );
    expect(
      matchScopedPorts(ports, {
        projectDir: "/Users/me/app",
        cwdMap,
        commandMap,
      }),
    ).toEqual([]);
    expect(
      matchScopedPorts(ports, {
        chatDir: "/Users/me/.cobun/chat",
        homeDir: "/Users/me",
        cwdMap: new Map(),
        commandMap,
      }),
    ).toEqual([]);
  });
});
