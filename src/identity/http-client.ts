/** One HTTP request. Header keys are lower-cased by convention. */
export interface HttpRequest
{
    Method: string;
    Url: string;
    Headers: Record<string, string>;
    Body?: string;
}

/** One HTTP response. `Url` is the request URL that produced it; `SetCookies` keeps each cookie separate. */
export interface HttpResponse
{
    Status: number;
    Headers: Record<string, string>;
    SetCookies: string[];
    Body: string;
    Url: string;
}

/** Sends one request WITHOUT following redirects. Injected so flows can be driven against a fake. */
export interface HttpTransport
{
    Send(request: HttpRequest): Promise<HttpResponse>;
}

/** Raised on an HTTP-level failure (too many redirects, etc). */
export class HttpError extends Error
{
}

/** A `fetch`-backed transport that never auto-follows redirects. */
export class FetchTransport implements HttpTransport
{
    public async Send(request: HttpRequest): Promise<HttpResponse>
    {
        const response = await fetch(request.Url, {
            method: request.Method,
            headers: request.Headers,
            body: request.Body,
            redirect: 'manual',
        });
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
        const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
        const body = await response.text();
        return { Status: response.status, Headers: headers, SetCookies: setCookies, Body: body, Url: request.Url };
    }
}

/** A host-scoped cookie store: enough of a jar for a single login flow across the tenant and parent hosts. */
export class CookieJar
{
    private readonly byHost = new Map<string, Map<string, string>>();

    /** Records Set-Cookie values against the response URL's host. */
    public Store(url: string, setCookies: readonly string[]): void
    {
        if (setCookies.length === 0)
        {
            return;
        }
        const host = new URL(url).host;
        const jar = this.byHost.get(host) ?? new Map<string, string>();
        for (const cookie of setCookies)
        {
            const pair = cookie.split(';', 1)[0] ?? '';
            const eq = pair.indexOf('=');
            if (eq <= 0)
            {
                continue;
            }
            jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
        this.byHost.set(host, jar);
    }

    /** The Cookie header for a request URL's host, or undefined when the host has no cookies. */
    public HeaderFor(url: string): string | undefined
    {
        const jar = this.byHost.get(new URL(url).host);
        if (jar === undefined || jar.size === 0)
        {
            return undefined;
        }
        return Array.from(jar.entries()).map(([name, value]) => `${name}=${value}`).join('; ');
    }
}

/** Drives a redirect-following HTTP flow with a cookie jar, over an injected transport. */
export class HttpClient
{
    public static readonly MaxRedirects = 10;
    private static readonly SeeOther = 303;
    private static readonly Found = 302;
    private static readonly MovedPermanently = 301;
    private static readonly TemporaryRedirect = 307;
    private static readonly PermanentRedirect = 308;
    private static readonly LocationHeader = 'location';

    public constructor(
        private readonly transport: HttpTransport = new FetchTransport(),
        private readonly jar: CookieJar = new CookieJar(),
    )
    {
    }

    /**
     * A fresh client over the same transport with an empty cookie jar. One login flow gets one jar,
     * so a prior flow's session cookies (e.g. an operator's parent SSO) never bleed into the next.
     */
    public FreshSession(): HttpClient
    {
        return new HttpClient(this.transport, new CookieJar());
    }

    /** Sends one request (no redirect follow), attaching stored cookies and recording any Set-Cookie. */
    public async Send(request: HttpRequest): Promise<HttpResponse>
    {
        const cookie = this.jar.HeaderFor(request.Url);
        const headers = cookie === undefined ? request.Headers : { ...request.Headers, cookie };
        const response = await this.transport.Send({ ...request, Headers: headers });
        this.jar.Store(response.Url, response.SetCookies);
        return response;
    }

    /**
     * Follows redirects up to `MaxRedirects`. Stops and returns the first non-redirect response,
     * OR — when `stopPrefix` is given — the redirect whose resolved Location begins with it (its
     * `location` header is the absolute URL), so the caller can read the authorization code off a
     * redirect to its own (server-less) redirect_uri instead of fetching it.
     */
    public async FollowUntil(request: HttpRequest, stopPrefix?: string): Promise<HttpResponse>
    {
        let current = request;
        for (let hop = 0; hop < HttpClient.MaxRedirects; hop++)
        {
            const response = await this.Send(current);
            const location = response.Headers[HttpClient.LocationHeader];
            if (!HttpClient.IsRedirect(response.Status) || location === undefined)
            {
                return response;
            }
            const next = new URL(location, current.Url).toString();
            if (stopPrefix !== undefined && next.startsWith(stopPrefix))
            {
                return { ...response, Headers: { ...response.Headers, [HttpClient.LocationHeader]: next } };
            }
            const keepMethod = response.Status === HttpClient.TemporaryRedirect || response.Status === HttpClient.PermanentRedirect;
            current = {
                Method: keepMethod ? current.Method : 'GET',
                Url: next,
                Headers: { accept: current.Headers.accept ?? '*/*' },
                Body: keepMethod ? current.Body : undefined,
            };
        }
        throw new HttpError(`exceeded ${HttpClient.MaxRedirects} redirects`);
    }

    public static IsRedirect(status: number): boolean
    {
        return status === HttpClient.MovedPermanently
            || status === HttpClient.Found
            || status === HttpClient.SeeOther
            || status === HttpClient.TemporaryRedirect
            || status === HttpClient.PermanentRedirect;
    }
}
