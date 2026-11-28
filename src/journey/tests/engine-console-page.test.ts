import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EngineConsolePage } from '../drivers/engine-console-page.js'
import { OwnerSignIn } from '../live/engine-secrets.js'
import { Waiter } from '../waiter.js'
import { FakeClock, FakePage } from './journey-fakes.js'

const ConsoleHost = 'console-journey.localtest.me'
const ConsoleUrl = 'https://' + ConsoleHost + ':28443/'
const ErrorUrl = ConsoleUrl + 'tenant-auth/oidc/begin'
const ErrorBody = '{"error":"Sign-in failed"}'
const LoginUrl = 'https://idp-journey.localtest.me:28443/login'
const Email = 'owner@localtest.me'
const Password = 'Initial-Owner-Password-0123456789'

/** A console whose first `failures` loads land on the begin error page (no form, no overview), then show the sign-in form. */
class ConsoleWorld
{
    public readonly Clock = new FakeClock()
    public readonly Page = new FakePage()
    public readonly Console: EngineConsolePage
    public Gotos = 0
    public SignIns = 0

    public constructor(private readonly failures: number)
    {
        const E = EngineConsolePage
        this.Console = new EngineConsolePage(ConsoleUrl, ConsoleHost, new Waiter(this.Clock, 1000), this.Clock)
        this.Page.OnGoto.set(ConsoleUrl, () =>
        {
            this.Gotos += 1
            if (this.Gotos <= this.failures)
            {
                this.Page.Show(ErrorUrl, [ErrorBody])
                return
            }
            this.Page.Show(LoginUrl, [E.SignInButton, E.PasswordLabel], [[E.EmailSelector, 1], [E.PasswordSelector, 1]])
        })
        this.Page.OnClick.set(E.SignInButton, () =>
        {
            this.SignIns += 1
            this.Page.Show(ConsoleUrl, [E.OverviewConnection])
        })
    }

    public Owner(): Promise<OwnerSignIn | undefined>
    {
        return Promise.resolve(new OwnerSignIn(Email, Password))
    }
}

describe('EngineConsolePage.SignIn', () =>
{
    it('reloads the console to retry begin when it lands on the error page, then signs in once', async () =>
    {
        const w = new ConsoleWorld(1)
        await w.Console.SignIn(w.Page, () => w.Owner())
        assert.equal(w.SignIns, 1, 'the sign-in is submitted exactly once')
        assert.equal(w.Gotos, 2, 'the console was reloaded once to retry begin')
        assert.ok(w.Clock.Slept >= EngineConsolePage.ReloadIntervalMs, 'not before the reload interval elapsed')
    })

    it('does not reload when the form is there on the first load', async () =>
    {
        const w = new ConsoleWorld(0)
        await w.Console.SignIn(w.Page, () => w.Owner())
        assert.equal(w.SignIns, 1)
        assert.equal(w.Gotos, 1, 'no extra reload on the happy path')
    })
})
