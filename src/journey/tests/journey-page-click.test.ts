import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'
import { PlaywrightJourneyPage } from '../drivers/journey-page.js'

/**
 * A real chromium (the journey's own): a click on text below the viewport, inside a scrolling container (as Mural's
 * scroll viewer draws a long page), reaches its target instead of landing on nothing.
 */
class ClickFixture
{
    public static readonly Viewport = { width: 1280, height: 900 }
    /** A tall scrolling region: the row and its button are far below the first screen. */
    public static readonly Html = `<!doctype html><body style="margin:0">
<div id="scroller" style="height:900px;overflow:auto">
  <div style="height:1500px">Add a hive</div>
  <div><span>hv-row-1</span> <button onclick="document.body.dataset.clicked = 'leave'">Leave</button></div>
  <div style="height:600px"></div>
</div></body>`

    /** The row's button under a fixed footer bar (its centre at about y=860 in a 900 px viewport) until the page scrolls. */
    public static readonly UnderFooterHtml = `<!doctype html><body style="margin:0">
<div id="scroller" style="height:900px;overflow:auto">
  <div style="height:850px">Add a hive</div>
  <div style="height:20px"><span>hv-row-1</span> <button style="height:20px" onclick="document.body.dataset.clicked = 'leave'">Leave</button></div>
  <div style="height:600px"></div>
</div>
<div style="position:fixed;left:0;right:0;bottom:0;height:80px;background:#eee" onclick="document.body.dataset.clicked = 'footer'">footer</div></body>`

    /** The row is the last thing in the scrolling region: at the end of the scroll it still sits at the viewport's bottom edge. */
    public static readonly LastRowHtml = `<!doctype html><body style="margin:0">
<div id="scroller" style="height:900px;overflow:auto">
  <div style="height:1500px">Add a hive</div>
  <div style="height:20px"><span>hv-row-1</span> <button style="height:20px" onclick="document.body.dataset.clicked = 'leave'">Leave</button></div>
</div></body>`

    public static async Clicked(page: Page): Promise<string | undefined>
    {
        return page.evaluate(() => document.body.dataset.clicked)
    }
}

/** Runs where the journey's chromium is installed (the run host); a CI runner without it skips, naming why. */
class ClickGate
{
    public static readonly NoChromium = 'no Playwright chromium on this host (npx playwright install chromium)'

    public static Skip(): string | false
    {
        return existsSync(chromium.executablePath()) ? false : ClickGate.NoChromium
    }
}

describe('PlaywrightJourneyPage clicks', { skip: ClickGate.Skip() }, () =>
{
    let browser: Browser

    before(async () =>
    {
        browser = await chromium.launch()
    })

    after(async () =>
    {
        await browser.close()
    })

    it('clicks text near its anchor when both are below the viewport in a scrolling container', async () =>
    {
        const page = await browser.newPage({ viewport: ClickFixture.Viewport })
        await page.setContent(ClickFixture.Html)
        await new PlaywrightJourneyPage(page).ClickTextNear('Leave', 'hv-row-1')
        assert.equal(await ClickFixture.Clicked(page), 'leave')
        await page.close()
    })

    it('wheels a target near the viewport edge clear of a fixed footer before clicking it', async () =>
    {
        const page = await browser.newPage({ viewport: ClickFixture.Viewport })
        await page.setContent(ClickFixture.UnderFooterHtml)
        await new PlaywrightJourneyPage(page).ClickTextNear('Leave', 'hv-row-1')
        assert.equal(await ClickFixture.Clicked(page), 'leave')
        await page.close()
    })

    it('clicks a target the scroll cannot move further, at the viewport edge (the last row of a page)', async () =>
    {
        const page = await browser.newPage({ viewport: ClickFixture.Viewport })
        await page.setContent(ClickFixture.LastRowHtml)
        await new PlaywrightJourneyPage(page).ClickTextNear('Leave', 'hv-row-1')
        assert.equal(await ClickFixture.Clicked(page), 'leave')
        await page.close()
    })

    it('clicks visible text below the viewport in a scrolling container', async () =>
    {
        const page = await browser.newPage({ viewport: ClickFixture.Viewport })
        await page.setContent(ClickFixture.Html)
        await new PlaywrightJourneyPage(page).ClickText('Leave')
        assert.equal(await ClickFixture.Clicked(page), 'leave')
        await page.close()
    })
})
