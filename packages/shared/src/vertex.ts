/** Accept a Vertex project location or its OpenAI-compatible endpoint, never a lookalike gateway. */
export function vertexOpenAIBase(baseUrl: string): string | undefined {
  const url = URL.parse(baseUrl);
  if (
    !url || url.protocol !== "https:" || url.port || url.username || url.password
    || url.search || url.hash
    || !/^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com$/.test(url.hostname)
  ) return undefined;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/endpoints\/openapi$/, "");
  if (!/^\/v1(?:beta1)?\/projects\/[a-z0-9.-]+\/locations\/[a-z0-9-]+$/.test(path))
    return undefined;
  return url.origin + path + "/endpoints/openapi";
}
