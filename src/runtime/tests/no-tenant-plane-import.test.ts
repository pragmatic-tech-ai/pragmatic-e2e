import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

/** Guards that nothing under src/ imports the in-process tenant-plane package (the two-runtime harness is black-box). */
class TenantPlaneImportScan
{
    public static readonly Pattern = /@pragmatic-tech-ai\/pragmatic-tenant-plane/
    public static readonly SrcRoot = join(process.cwd(), 'src')
    public static readonly Utf8 = 'utf8'
    public static readonly TsSuffix = '.ts'
    public static readonly GuardSuffix = 'no-tenant-plane-import.test.ts'
    public static readonly SkipReason = 'un-skip at Task 10 cutover: consoles/capstones/smoke still import tenant-plane until the cutover removes the last one'

    public static Offenders(dir: string = TenantPlaneImportScan.SrcRoot): string[]
    {
        const S = TenantPlaneImportScan
        const found: string[] = []
        for (const name of readdirSync(dir))
        {
            const path = join(dir, name)
            if (statSync(path).isDirectory())
            {
                found.push(...S.Offenders(path))
            }
            else if (name.endsWith(S.TsSuffix) && !name.endsWith(S.GuardSuffix) && S.Pattern.test(readFileSync(path, S.Utf8)))
            {
                found.push(path)
            }
        }
        return found
    }
}

describe('no tenant-plane import under src/', () =>
{
    it('test_src_has_no_tenant_plane_import', { skip: TenantPlaneImportScan.SkipReason }, () =>
    {
        assert.deepEqual(TenantPlaneImportScan.Offenders(), [])
    })
})
