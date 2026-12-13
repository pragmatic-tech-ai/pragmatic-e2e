import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

/** Guards that exactly one copy of pragmatic-app-host resolves (a duplicate breaks instanceof across the harness). */
class AppHostCopies
{
    public static readonly PackagePath = ['@pragmatic-tech-ai', 'pragmatic-app-host']
    public static readonly NodeModules = 'node_modules'
    public static readonly Utf8 = 'utf8'
    public static readonly PackageJson = 'package.json'
    public static readonly Name = '@pragmatic-tech-ai/pragmatic-app-host'
    public static readonly SkipReason = 'un-skip at Task 10 cutover: tenant-plane nests its own pragmatic-app-host copy until it is removed'

    /** Every resolved pragmatic-app-host package.json under node_modules (nested copies included). */
    public static Find(root: string = process.cwd()): string[]
    {
        const A = AppHostCopies
        const found: string[] = []
        const modules = join(root, A.NodeModules)
        if (!existsSync(modules))
        {
            return found
        }
        const own = join(modules, ...A.PackagePath, A.PackageJson)
        if (existsSync(own) && (JSON.parse(readFileSync(own, A.Utf8)) as { name?: string }).name === A.Name)
        {
            found.push(own)
        }
        for (const scope of readdirSync(modules).filter(n => n.startsWith('@')))
        {
            for (const pkg of readdirSync(join(modules, scope)))
            {
                const dir = join(modules, scope, pkg)
                if (statSync(dir).isDirectory())
                {
                    found.push(...A.Find(dir))
                }
            }
        }
        return found
    }
}

describe('single pragmatic-app-host copy', () =>
{
    it('test_single_app_host_copy', { skip: AppHostCopies.SkipReason }, () =>
    {
        assert.equal(AppHostCopies.Find().length, 1)
    })
})
