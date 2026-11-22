export type GitHubApiOptions = {
  token?: string;
  fetcher?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  onResponse?: (details: {
    host: string;
    status: number;
    authHeaderSent: boolean;
    rateLimitRemaining: string | null;
    rateLimitLimit: string | null;
    requestId: string | null;
  }) => void;
};

export async function githubApiGet(path: string, options: GitHubApiOptions = {}): Promise<any> {
  const token = String(options.token || "").trim();
  const fetcher = options.fetcher || fetch;
  const sleep = options.sleep || ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const now = options.now || (() => Date.now());
  const headers: Record<string, string> = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "Web3Market-W3M-Code-Audit",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers["Authorization"] = "Bearer " + token;

  let lastMessage = "";
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetcher("https://api.github.com" + path, { headers });
    options.onResponse?.({
      host: "api.github.com",
      status: response.status,
      authHeaderSent: Boolean(token),
      rateLimitRemaining: response.headers.get("X-RateLimit-Remaining"),
      rateLimitLimit: response.headers.get("X-RateLimit-Limit"),
      requestId: response.headers.get("X-GitHub-Request-Id"),
    });
    if (response.ok) return response.json();

    lastStatus = response.status;
    const body = await response.text().catch(() => "");
    let detail = "";
    try {
      const parsed = JSON.parse(body);
      detail = String(parsed?.message || "");
    } catch (_) {
      detail = body.slice(0, 240);
    }

    const remaining = response.headers.get("X-RateLimit-Remaining");
    const reset = Number(response.headers.get("X-RateLimit-Reset") || 0);
    const retryHeader = Number(response.headers.get("Retry-After") || 0);
    const rateLimited = response.status === 429 ||
      (response.status === 403 && (remaining === "0" || /rate limit|secondary rate limit|abuse detection/i.test(detail)));

    if (rateLimited) {
      const resetDelay = reset > 0 ? Math.max(1, reset - Math.floor(now() / 1000)) : 0;
      const retryDelay = retryHeader > 0
        ? retryHeader
        : resetDelay || (/secondary rate limit|abuse detection/i.test(detail) ? 60 : Math.min(30, 2 ** (attempt + 1)));
      lastMessage = "GitHub API rate limit exceeded (" + response.status + ").";
      if (attempt < 2 && retryDelay <= 8) {
        await sleep(retryDelay * 1000);
        continue;
      }
      throw Error(lastMessage + " Retry in " + retryDelay + "s. Remaining requests: " + (remaining ?? "unknown") + ".");
    }

    if (response.status === 403) {
      throw Error("GitHub API access denied (403)" +
        (detail ? ": " + detail.slice(0, 240) : ".") +
        " Check repository visibility and the optional W3M_GITHUB_PUBLIC_READ_TOKEN secret.");
    }
    if (response.status === 404) {
      throw Error("GitHub repository or resource not found (404). Make sure the repository is public.");
    }
    if ([500, 502, 503, 504].includes(response.status) && attempt < 2) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    throw Error("GitHub API " + response.status + (detail ? ": " + detail.slice(0, 240) : ""));
  }

  throw Error(lastMessage || ("GitHub API request failed (HTTP " + lastStatus + ")."));
}
