# CoBun model providers

This package owns model-family behavior and HTTP wire protocols. Its central
rule is simple: **the model decides semantic policy; the configured provider
decides transport and credentials**.

That separation lets a DeepSeek model hosted by TokenDance or another gateway
receive the same reasoning, tool-history, context, and cache treatment as the
official service without rewriting the gateway's model ID or protocol.

## Request path

```text
configured profile + selected model
               │
               ├─ ModelAdaptation ──> family capabilities and thinking policy
               │
               └─ ProviderFactory ──> selected wire transport
                                          │
                              CanonicalRequest
                                          │
                    Chat / Responses / Anthropic serialization
                                          │
                          bounded HTTP and validated SSE
```

| Configured transport    | DeepSeek-family model                                | Other model                         |
| ----------------------- | ---------------------------------------------------- | ----------------------------------- |
| Official `deepseek`     | Chat, Responses, or Anthropic official contract      | Rejected when not officially mapped |
| `openai-compatible`     | DeepSeek semantics over the configured OpenAI API    | Generic OpenAI-compatible semantics |
| `anthropic-compatible`  | DeepSeek semantics over the configured Anthropic API | Generic Anthropic semantics         |
| Native OpenAI/Anthropic | Same model-family resolver if explicitly selected    | Native provider behavior            |

Compatible gateways retain their exact namespaced model ID. Only the official
DeepSeek endpoint maps stable CoBun aliases to official request model names.
Unknown models stay on a conservative generic path and can use explicit
capability overrides from configuration.

Vision-capable models may declare per-model `maxImages` and `maxImageBytes`
overrides. CoBun validates those limits before starting a turn so oversized
media never reaches the provider transport.

`ModelAwareProvider` composes the two paths for generic OpenAI-compatible
profiles: it selects DeepSeek semantics at request time from the model ID, so
TokenDance or another gateway does not need a provider name containing
"deepseek". Generic models continue through the gateway's ordinary adapter;
the selected DeepSeek transport still preserves the gateway base URL and exact
model ID.

## Source ownership

| Directory or file       | Owns                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `ModelAdaptation.ts`    | endpoint-independent model-family detection and thinking policy                                   |
| `request/`              | deterministic tools/schema/message input canonicalization                                         |
| `transport/`            | HTTP delivery, bounded response readers, retry decisions, cancellation, errors and usage receipts |
| `openai-compatible/`    | Chat Completions, Responses dispatch, completion, and embedding wire                              |
| `anthropic-compatible/` | Messages API request/stream mapping                                                               |
| `deepseek/`             | official product routing and DeepSeek-specific protocol serialization                             |
| `openai/`, `anthropic/` | native provider identities built on compatible transports                                         |
| `ollama/`               | local Ollama identity and defaults                                                                |

`deepseek/DeepSeekOpenAIProvider.ts` is a deprecated source-level alias kept
only for compatibility. New code imports `OpenAICompatibleProvider` from the
package root or `openai-compatible/` internally.

## Adding or changing a protocol

1. Put model matching and capabilities in the model policy or identity adapter.
   Exact model overrides win over wildcard patterns. Among matching wildcard
   patterns, the one with the most literal characters wins. Ties keep the first
   declared rule. Provider defaults supply unspecified fields.
2. Build the wire body in a request module. Keep model-specific wire schemas
   and stop conditions beside the protocol. Validate tool calls as a batch.
3. Use `transport/ProviderInvocation.ts` for a logical chat and
   `transport/ProviderHttp.ts` for JSON POSTs. Use `ProviderEventStream.ts`
   for strict UTF-8 and bounded SSE framing. JSON and stream readers share
   metadata and usage rules. They keep independent protocol state.
4. Exercise the adapter through the public provider and the local HTTP tests.
   The architecture check prevents shared transport and request modules from
   importing adapters. The package root preserves existing public exports.

## Delivery and cancellation

- `requestTimeoutMs` bounds the wait for headers per attempt.
  `streamTimeoutMs` bounds stalled reads. The idle timer pauses while the
  caller processes a frame. `totalTimeoutMs` bounds a logical call across
  retries, response consumption and automatic gateway fallback.
- The agent owns its retry budget and passes zero transport retries. Standalone
  POST retries require a known connection failure before delivery or an
  explicit 429, 503 or 529 refusal. Long Retry-After delays return to the caller.
  An ambiguous disconnect keeps delivery uncertain.
- Only an explicit Responses endpoint rejection on an automatic gateway route
  can trigger Chat fallback. That fallback receives zero transport retries.
  The adapter remembers the rejected route for five minutes. Explicit
  Responses and official schema requests keep their configured format.
- A final usage receipt may precede a protocol error. Preserve that receipt.
  Missing or contradictory token details leave the price incomplete.
  Session pricing and spend reservations belong to core.

## Credentials

Configure an explicit API key or `apiKeyEnv` on third-party gateways.
Automatic environment lookup is scoped to the corresponding official HTTPS
origin. JSON POSTs reject redirects. Configure the final API endpoint directly.
The model ID never selects an environment variable. Dynamic credential resolvers
are consulted on each chat and take precedence over construction-time values.

## Invariants

- Constructors are side-effect free. `initialize()` performs idempotent,
  best-effort connection preheating.
- Every external response and stream frame is bounded and schema-validated.
- A provider emits one `done` event for a complete response. Consumers wait
  for the iterator to close before acting on proposed tools or generated
  commands. A final usage receipt can settle billing even if delivery fails.
- Tool definitions are recursively canonicalized and lexically ordered before
  any wire serializer sees them.
- Model-family behavior never depends only on a hostname or provider label.
- Official endpoint restrictions do not leak into third-party gateway model
  namespaces.
- Abort, timeout, retry ownership, sanitized errors, request IDs, and provider
  usage metadata survive every transport.
- Cache telemetry describes provider-reported usage; it never manufactures a
  primer request or a synthetic hit rate.

## Verification

From the repository root:

```bash
node scripts/testing/run.mjs packages/model-providers/
pnpm test:deepseek
pnpm test:anthropic
pnpm --filter @cobun-oven/model-providers build
pnpm verify
```

Real provider probes consume API quota and should be run only through securely
stored credentials, for example `cobun doctor --probe --deepseek --strict`.

Chat Completions projects choice index zero onto the agent's single reply.
A single indexless choice is accepted for compatibility until the stream
declares an alternative. Tool fragments retain their original ID and name,
and completed calls are emitted in tool index order. A usage receipt belongs
to the original response ID. An early usage preview stays provisional, and
the adapter waits for observed alternatives to finish before settling a
request-level receipt ahead of the stream's end marker.

## DeepSeek native invocation

The Responses adapter streams content in output item and content part order.
It checks delivered text against the terminal snapshot before releasing
tool calls. A correlated terminal usage receipt remains available when output
validation fails. A terminal event with a different response ID cannot settle
the request's usage.

See [the DeepSeek adaptation notes](../../docs/DEEPSEEK_ADAPTATION.md) for the
pinned official Harness reference, reasoning replay formats, sampling controls,
SSE framing, atomic tool delivery and live two-turn verification. Run
`pnpm test:deepseek` for the complete focused contract suite.
