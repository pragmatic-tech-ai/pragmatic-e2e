import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CabinetDomainsPage } from '../drivers/cabinet-domains-page.js'
import { CabinetPage } from '../drivers/cabinet-page.js'
import { CentralLoginPage } from '../drivers/central-login-page.js'
import { CustomerSession } from '../drivers/customer-session.js'
import { JourneyPath } from '../journey-path.js'
import { JourneyIdentity } from '../live/journey-identity.js'
import { Waiter } from '../waiter.js'
import { FakeBrowser, FakeClock } from './journey-fakes.js'

const Cabinet = 'https://cabinet.example'
const ClientName = 'journey-run-0001'
const Domain = 'run-0001.journey.pragmatic-lab.com'
const TxtName = '_pragmatic-verification.' + Domain
const TxtValue = 'pragmatic-domain-verification=abc123'
const EmptyDomainRefusal = 'Enter the email domain, for example acme.com.'

/** A clock that runs a callback after each sleep (the section finishing its load). */
class SettlingClock extends FakeClock
{
    public OnSleep: ((sleeps: number) => void) | undefined
    private sleeps = 0

    public override async Sleep(ms: number): Promise<void>
    {
        await super.Sleep(ms)
        this.sleeps++
        this.OnSleep?.(this.sleeps)
    }
}

class DomainsPageScenario
{
    public readonly Browser = new FakeBrowser()
    public readonly Page = this.Browser.Current
    public readonly Clock = new SettlingClock()
    public readonly Waiter = new Waiter(this.Clock, 1000)
    public readonly CabinetPage = new CabinetPage(Cabinet, this.Waiter)
    public readonly Login = new CentralLoginPage('login.example', this.Waiter)
    public readonly Identity = new JourneyIdentity(JourneyPath.Enrolled, 'pragmatic-lab.com', 's'.repeat(40))
    public readonly Session = new CustomerSession(this.Browser, this.CabinetPage, this.Login, this.Identity, 'login.example', this.Waiter)
    public readonly Driver = new CabinetDomainsPage(this.Session, this.CabinetPage, this.Waiter)

    /** The account page on navigation; a click of the section's nav label shows `afterNav`. */
    public Route(afterNav: () => void): void
    {
        const D = CabinetDomainsPage
        this.Page.OnGoto.set(Cabinet + CabinetPage.RootPath, () => this.Page.Show(Cabinet + CabinetPage.RootPath, [CabinetPage.AccountTitle, ClientName, CabinetPage.RefreshButton, CabinetPage.ActiveState, D.NavLabel]))
        this.Page.OnClick.set(D.NavLabel, afterNav)
    }

    public ShowBlankForm(): void
    {
        const D = CabinetDomainsPage
        this.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton], [[D.DomainSelector, 1]])
    }

    public ShowRecord(): void
    {
        const D = CabinetDomainsPage
        this.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton, Domain, D.PendingText, D.CheckButton, 'TXT', TxtName, TxtValue], [[D.DomainSelector, 1]])
    }

    public ShowRefusal(): void
    {
        const D = CabinetDomainsPage
        this.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton, EmptyDomainRefusal], [[D.DomainSelector, 1]])
    }

    public Fills(): number
    {
        return this.Page.Calls.filter(call => call.startsWith('fill ')).length
    }
}

describe('CabinetDomainsPage', () =>
{
    it('Open keeps waiting while the section is still Loading, though its form title shows, and settles once it has loaded', async () =>
    {
        const s = new DomainsPageScenario()
        const D = CabinetDomainsPage
        s.Route(() => s.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton, D.Loading], [[D.DomainSelector, 1]]))
        s.Clock.OnSleep = sleeps =>
        {
            if (sleeps >= 2)
            {
                s.Page.Texts.delete(D.Loading)
            }
        }
        const page = await s.Driver.Open(ClientName)
        assert.equal(await page.HasText(D.Loading), false, 'Open returned only after the loading finished')
        assert.ok(s.Clock.Slept >= 2 * D.PressIntervalMs, 'Open waited through the loading')
    })

    it('Open keeps waiting while the form title shows but the domain input is not yet present', async () =>
    {
        const s = new DomainsPageScenario()
        const D = CabinetDomainsPage
        s.Route(() => s.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton]))
        s.Clock.OnSleep = sleeps =>
        {
            if (sleeps >= 2)
            {
                s.Page.Selectors.set(D.DomainSelector, 1)
            }
        }
        const page = await s.Driver.Open(ClientName)
        assert.equal(await page.Count(D.DomainSelector), 1)
        assert.ok(s.Clock.Slept >= D.PressIntervalMs)
    })

    it('Start re-fills a domain a re-render blanked, instead of failing on the spurious "Enter the email domain" refusal', async () =>
    {
        const s = new DomainsPageScenario()
        const D = CabinetDomainsPage
        let presses = 0
        s.ShowBlankForm()
        s.Page.OnClick.set(D.StartButton, () =>
        {
            presses++
            if (presses === 1)
            {
                s.Page.InputValues.set(D.DomainSelector, '')
                s.ShowRefusal()
                return
            }
            s.ShowRecord()
        })
        const challenge = await s.Driver.Start(s.Page, Domain, 60_000)
        assert.equal(challenge.Name, TxtName)
        assert.equal(challenge.Value, TxtValue)
        assert.equal(s.Fills(), 2, 'the domain was filled again')
        assert.equal(await s.Page.InputValue(D.DomainSelector), Domain)
    })

    it('Check waits out the DNS propagation before the first Check press', async () =>
    {
        const s = new DomainsPageScenario()
        const D = CabinetDomainsPage
        s.ShowRecord()
        let sleptAtFirstPress: number | undefined
        s.Page.OnClick.set(D.CheckButton, () =>
        {
            sleptAtFirstPress ??= s.Clock.Slept
            s.Page.Show(Cabinet + CabinetPage.RootPath, [D.NavLabel, D.FormTitle, D.StartButton, D.VerifiedText], [[D.DomainSelector, 1]])
        })
        await s.Driver.Check(s.Page, Domain, 300_000)
        assert.ok(sleptAtFirstPress !== undefined, 'Check was pressed')
        assert.ok(sleptAtFirstPress >= D.PropagationMs, 'the propagation delay passed before the first press')
    })

    it('Start still fails fast on a genuine final refusal while the input holds the domain', async () =>
    {
        const s = new DomainsPageScenario()
        const D = CabinetDomainsPage
        s.ShowBlankForm()
        s.Page.OnClick.set(D.StartButton, () => s.ShowRefusal())
        await assert.rejects(s.Driver.Start(s.Page, Domain, 60_000), /Enter the email domain/)
        assert.equal(s.Fills(), 1, 'no re-fill when the input held the domain')
    })
})
