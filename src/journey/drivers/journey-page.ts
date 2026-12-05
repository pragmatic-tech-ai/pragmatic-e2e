import type { Frame, Locator, Page } from 'playwright'
import type { IScreenshotPage } from '../evidence.js'

/** A frame inside a page (Paddle's checkout overlay), addressed by CSS selectors. */
export interface IJourneyFrame
{
    Url(): string
    Count(selector: string): Promise<number>
    Fill(selector: string, value: string): Promise<void>
    Click(selector: string): Promise<void>
    SelectOption(selector: string, value: string): Promise<void>
    Text(): Promise<string>
    /** The data-testid values present (names only, never field values): what a checkout step offers. */
    TestIds(): Promise<string[]>
}

/**
 * The browser page the drivers use. Mural pages (cabinet, central login) render their text as DOM text, so buttons are
 * found by their visible label; their boxes are native inputs found by placeholder or autocomplete token. A Playwright
 * page backs it in a run; tests use a recording fake.
 */
export interface IJourneyPage
{
    Goto(url: string): Promise<void>
    Url(): string
    HasText(text: string): Promise<boolean>
    /** The text of the first visible element whose text matches `pattern` ('' when none): a value the page shows. */
    TextMatching(pattern: RegExp): Promise<string>
    /** The texts of every visible element whose text matches `pattern`, top to bottom. */
    TextsMatching(pattern: RegExp): Promise<string[]>
    /**
     * Like `TextMatching`, but an element drawn as wrapped lines (Mural draws one SVG text per line, dropping the space where a
     * line breaks) answers its lines joined by one space: a wrapped value such as a command, whole again.
     */
    TextLinesMatching(pattern: RegExp): Promise<string>
    /**
     * The text matching `pattern` in the same row as the visible `anchor` text (vertically within a row's height of it;
     * '' when none): a row's state beside its label, never the same word elsewhere on the page.
     */
    TextNear(anchor: string, pattern: RegExp): Promise<string>
    ClickText(text: string): Promise<void>
    /** Clicks the visible `text` closest (vertically) to the visible `anchor` text: a row's button beside its label. */
    ClickTextNear(text: string, anchor: string): Promise<void>
    Count(selector: string): Promise<number>
    Fill(selector: string, value: string, index?: number): Promise<void>
    Press(selector: string, key: string, index?: number): Promise<void>
    /** The current value of a form input (for re-filling a Mural native input a re-render may have blanked). */
    InputValue(selector: string, index?: number): Promise<string>
    Hrefs(): Promise<string[]>
    Frame(host: string): IJourneyFrame | undefined
    ScreenshotPage(): IScreenshotPage
    /** The page's full visible body text, for a diagnostic dump. */
    BodyText(): Promise<string>
    /**
     * POSTs a JSON body to a same-origin `path` from inside the page, so the request carries the page's own session
     * (the customer's cabinet cookies); returns the parsed JSON answer (an empty body is null). Throws with the status
     * and body on a non-2xx answer. Used to drive customer-API operations the cabinet UI does not surface for a level.
     */
    PostJson(path: string, body: unknown): Promise<unknown>
    /**
     * The same-origin JSON request `method` `path` from inside the page, with an optional JSON body (none for GET or
     * DELETE); returns the parsed answer (an empty body is null). Throws with the status and body on a non-2xx answer.
     */
    RequestJson(method: string, path: string, body?: unknown): Promise<unknown>
}

export class PlaywrightJourneyFrame implements IJourneyFrame
{
    private static readonly Body = 'body'
    private static readonly TestIdSelector = '[data-testid]'
    private static readonly TestIdAttribute = 'data-testid'

    public constructor(private readonly frame: Frame)
    {
    }

    public Url(): string
    {
        return this.frame.url()
    }

    public Count(selector: string): Promise<number>
    {
        return this.frame.locator(selector).count()
    }

    public Fill(selector: string, value: string): Promise<void>
    {
        return this.frame.locator(selector).first().fill(value)
    }

    public Click(selector: string): Promise<void>
    {
        return this.frame.locator(selector).first().click()
    }

    public async SelectOption(selector: string, value: string): Promise<void>
    {
        await this.frame.locator(selector).first().selectOption(value)
    }

    public Text(): Promise<string>
    {
        return this.frame.locator(PlaywrightJourneyFrame.Body).innerText()
    }

    public async TestIds(): Promise<string[]>
    {
        const F = PlaywrightJourneyFrame
        const ids = await this.frame.locator(F.TestIdSelector).evaluateAll((elements, name) => elements.map(element => element.getAttribute(name) ?? ''), F.TestIdAttribute)
        return [...new Set(ids.filter(id => id.length > 0))]
    }
}

export class PlaywrightJourneyPage implements IJourneyPage
{
    private static readonly AnchorSelector = 'a[href]'
    private static readonly Body = 'body'
    private static readonly HrefAttribute = 'href'
    private static readonly NoText = 'no visible text on the page: '
    /** Wheel steps toward a click target below (or above) the viewport, and the pause for the page to redraw after each. */
    private static readonly MaxScrollAttempts = 8
    private static readonly ScrollSettleMs = 150
    /** The share of the viewport's height, at its top and its bottom, a click target is first wheeled out of. */
    private static readonly EdgeBand = 0.1
    /** A wheel that moved the target less than this has reached the end of the scroll. */
    private static readonly SettledPx = 1
    private static readonly OutsideViewport = 'the text to click stays outside the viewport after scrolling to it: '
    private static readonly NoValue = ''
    /** One drawn line of a Mural text element. */
    private static readonly DrawnLineSelector = 'text'
    private static readonly LineSpace = ' '
    private static readonly PostMethod = 'POST'
    private static readonly ContentTypeHeader = 'content-type'
    private static readonly JsonType = 'application/json'
    private static readonly SameOrigin: RequestCredentials = 'same-origin'
    /** Half a table row: the cabinet's and the console's rows are 40 px or more apart. */
    private static readonly RowTolerancePx = 16
    private static readonly ActionTimeoutMs = 15_000
    private static readonly LoadState = 'domcontentloaded'
    private static readonly NoAnimations = 'disabled'
    private static readonly HiddenCaret = 'hide'

    public constructor(private readonly page: Page)
    {
        page.setDefaultTimeout(PlaywrightJourneyPage.ActionTimeoutMs)
    }

    public async Goto(url: string): Promise<void>
    {
        await this.page.goto(url, { waitUntil: PlaywrightJourneyPage.LoadState })
    }

    public Url(): string
    {
        return this.page.url()
    }

    public async HasText(text: string): Promise<boolean>
    {
        const matches = this.page.getByText(text, { exact: true })
        const count = await matches.count()
        for (let i = 0; i < count; i++)
        {
            if (await matches.nth(i).isVisible())
            {
                return true
            }
        }
        return false
    }

    public async TextMatching(pattern: RegExp): Promise<string>
    {
        const matches = this.page.getByText(pattern)
        const count = await matches.count()
        for (let i = 0; i < count; i++)
        {
            if (await matches.nth(i).isVisible())
            {
                return (await matches.nth(i).textContent()) ?? PlaywrightJourneyPage.NoValue
            }
        }
        return PlaywrightJourneyPage.NoValue
    }

    public async TextLinesMatching(pattern: RegExp): Promise<string>
    {
        const P = PlaywrightJourneyPage
        const matches = this.page.getByText(pattern)
        const count = await matches.count()
        for (let i = 0; i < count; i++)
        {
            if (await matches.nth(i).isVisible())
            {
                return matches.nth(i).evaluate((element, input: { Lines: string, Space: string }) =>
                {
                    const lines = Array.from(element.querySelectorAll(input.Lines), line => line.textContent ?? '')
                    return lines.length > 0 ? lines.join(input.Space) : element.textContent ?? ''
                }, { Lines: P.DrawnLineSelector, Space: P.LineSpace })
            }
        }
        return P.NoValue
    }

    public async TextsMatching(pattern: RegExp): Promise<string[]>
    {
        const matches = this.page.getByText(pattern)
        const count = await matches.count()
        const found: { Y: number, Text: string }[] = []
        for (let i = 0; i < count; i++)
        {
            const box = await matches.nth(i).boundingBox()
            if (box !== null && await matches.nth(i).isVisible())
            {
                found.push({ Y: box.y, Text: (await matches.nth(i).textContent()) ?? PlaywrightJourneyPage.NoValue })
            }
        }
        return found.sort((a, b) => a.Y - b.Y).map(entry => entry.Text)
    }

    public async TextNear(anchor: string, pattern: RegExp): Promise<string>
    {
        const P = PlaywrightJourneyPage
        const anchorBox = await this.page.getByText(anchor, { exact: true }).first().boundingBox()
        if (anchorBox === null)
        {
            return P.NoValue
        }
        const middle = anchorBox.y + anchorBox.height / 2
        const matches = this.page.getByText(pattern)
        const count = await matches.count()
        for (let i = 0; i < count; i++)
        {
            const box = await matches.nth(i).boundingBox()
            if (box !== null && Math.abs(box.y + box.height / 2 - middle) <= P.RowTolerancePx && await matches.nth(i).isVisible())
            {
                return (await matches.nth(i).textContent()) ?? P.NoValue
            }
        }
        return P.NoValue
    }

    public async ClickText(text: string): Promise<void>
    {
        const matches = this.page.getByText(text, { exact: true })
        const count = await matches.count()
        for (let i = 0; i < count; i++)
        {
            if (await matches.nth(i).isVisible())
            {
                await this.ClickAt(matches.nth(i), text)
                return
            }
        }
        throw new Error(PlaywrightJourneyPage.NoText + text)
    }

    public async ClickTextNear(text: string, anchor: string): Promise<void>
    {
        const anchorBox = await this.page.getByText(anchor, { exact: true }).first().boundingBox()
        if (anchorBox === null)
        {
            throw new Error(PlaywrightJourneyPage.NoText + anchor)
        }
        const matches = this.page.getByText(text, { exact: true })
        const count = await matches.count()
        let best = -1
        let bestDistance = Number.POSITIVE_INFINITY
        for (let i = 0; i < count; i++)
        {
            const box = await matches.nth(i).boundingBox()
            if (box === null)
            {
                continue
            }
            const distance = Math.abs((box.y + box.height / 2) - (anchorBox.y + anchorBox.height / 2))
            if (distance < bestDistance)
            {
                best = i
                bestDistance = distance
            }
        }
        if (best < 0)
        {
            throw new Error(PlaywrightJourneyPage.NoText + text)
        }
        await this.ClickAt(matches.nth(best), text)
    }

    public Count(selector: string): Promise<number>
    {
        return this.page.locator(selector).count()
    }

    public Fill(selector: string, value: string, index: number = 0): Promise<void>
    {
        return this.page.locator(selector).nth(index).fill(value)
    }

    public Press(selector: string, key: string, index: number = 0): Promise<void>
    {
        return this.page.locator(selector).nth(index).press(key)
    }

    public InputValue(selector: string, index: number = 0): Promise<string>
    {
        return this.page.locator(selector).nth(index).inputValue()
    }

    public async Hrefs(): Promise<string[]>
    {
        const anchors = this.page.locator(PlaywrightJourneyPage.AnchorSelector)
        const count = await anchors.count()
        const hrefs: string[] = []
        for (let i = 0; i < count; i++)
        {
            const href = await anchors.nth(i).getAttribute(PlaywrightJourneyPage.HrefAttribute)
            if (href !== null)
            {
                hrefs.push(new URL(href, this.page.url()).toString())
            }
        }
        return hrefs
    }

    public Frame(host: string): IJourneyFrame | undefined
    {
        const frame = this.page.frames().find(candidate =>
        {
            try
            {
                return new URL(candidate.url()).hostname === host
            }
            catch
            {
                return false
            }
        })
        return frame === undefined ? undefined : new PlaywrightJourneyFrame(frame)
    }

    public async BodyText(): Promise<string>
    {
        return this.page.locator(PlaywrightJourneyPage.Body).innerText()
    }

    public ScreenshotPage(): IScreenshotPage
    {
        const page = this.page
        return {
            Url: () => page.url(),
            FrameUrls: () => page.frames().map(frame => frame.url()),
            Screenshot: async (path: string, timeoutMs: number) =>
            {
                await page.screenshot({ path, fullPage: true, timeout: timeoutMs, animations: PlaywrightJourneyPage.NoAnimations, caret: PlaywrightJourneyPage.HiddenCaret })
            },
        }
    }

    public PostJson(path: string, body: unknown): Promise<unknown>
    {
        return this.RequestJson(PlaywrightJourneyPage.PostMethod, path, body)
    }

    public RequestJson(method: string, path: string, body?: unknown): Promise<unknown>
    {
        const headers: Record<string, string> = body === undefined ? {} : { [PlaywrightJourneyPage.ContentTypeHeader]: PlaywrightJourneyPage.JsonType }
        return this.page.evaluate(async (input: { Method: string, Path: string, Body: unknown, Headers: Record<string, string>, Credentials: RequestCredentials }) =>
        {
            const response = await fetch(input.Path, { method: input.Method, headers: input.Headers, body: input.Body === undefined ? undefined : JSON.stringify(input.Body), credentials: input.Credentials })
            const text = await response.text()
            if (!response.ok)
            {
                throw new Error('HTTP ' + response.status + ' ' + input.Path + ': ' + text)
            }
            return text.length === 0 ? null : JSON.parse(text)
        }, { Method: method, Path: path, Body: body, Headers: headers, Credentials: PlaywrightJourneyPage.SameOrigin })
    }

    /**
     * Clicks the middle of a box with the mouse. Mural re-renders its SVG while a native input has focus (the caret),
     * so a Playwright locator click never sees the element "stable"; Mural hit-tests the pointer position itself.
     */
    /**
     * Clicks the middle of `target`, first scrolled into view: a mouse click outside the viewport lands on nothing (a row below
     * the first screen of a long page). Mural scrolls its own content (no DOM scroll), so the page is wheeled toward the
     * target, as a user would, until it is inside the viewport; a target still outside it is refused, never silently missed.
     */
    private async ClickAt(target: Locator, text: string): Promise<void>
    {
        const P = PlaywrightJourneyPage
        const viewport = this.page.viewportSize()
        let lastY: number | undefined
        for (let attempt = 0; ; attempt++)
        {
            const box = await target.boundingBox()
            if (box === null)
            {
                throw new Error(P.NoText + text)
            }
            const x = box.x + box.width / 2
            const y = box.y + box.height / 2
            // Inside a band clear of the viewport's edges (a fixed header or footer over the scrolling region takes no click),
            // or anywhere inside the viewport once the scroll moves it no further (the last row of a page).
            const margin = viewport === null ? 0 : viewport.height * P.EdgeBand
            const inside = viewport === null || (y >= 0 && y < viewport.height && x >= 0 && x < viewport.width)
            const settled = lastY !== undefined && Math.abs(y - lastY) < P.SettledPx
            if (viewport === null || (inside && ((y >= margin && y < viewport.height - margin) || settled)))
            {
                await this.page.mouse.click(x, y)
                return
            }
            if (attempt === P.MaxScrollAttempts)
            {
                throw new Error(P.OutsideViewport + text)
            }
            // Wheeled over the target's column: Mural routes a wheel to the scroll viewer under the pointer.
            await this.page.mouse.move(Math.min(Math.max(x, 0), viewport.width - 1), viewport.height / 2)
            await this.page.mouse.wheel(0, y - viewport.height / 2)
            await this.page.waitForTimeout(P.ScrollSettleMs)
            lastY = y
        }
    }
}
