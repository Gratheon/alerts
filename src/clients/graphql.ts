const REQUEST_TIMEOUT_MS = 10000;

export async function postGraphQL(
  url: string,
  query: string,
  variables: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): Promise<any> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`${url} returned HTTP ${response.status}`);
  }

  const payload = (await response.json()) as any;
  if (payload.errors?.length) {
    throw new Error(`${url} returned GraphQL error: ${payload.errors[0].message}`);
  }
  return payload.data;
}
