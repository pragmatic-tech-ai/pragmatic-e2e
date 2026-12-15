import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'

/**
 * Turns the acceptance run's on-disk logs into a compact, content-bounded result, so nothing downstream has to tail the
 * raw transcript. It reads each spec's full log (left on disk for targeted grep) plus the exit-codes the run script
 * recorded, and writes `result.json` (structured) and `result.txt` (one screen: per-spec pass/fail, failing test names,
 * the first error line). The full logs stay where they are; this never echoes them.
 */
class AcceptanceSummary
{
    private static readonly DefaultRunDir = 'acceptance-runs'
    private static readonly ExitCodesFile = 'exit-codes.tsv'
    private static readonly LogSuffix = '.log'
    private static readonly ResultJson = 'result.json'
    private static readonly ResultTxt = 'result.txt'
    private static readonly Utf8 = 'utf8'
    private static readonly Tab = '\t'
    private static readonly Newline = '\n'
    private static readonly Pass = 'PASS'
    private static readonly Fail = 'FAIL'
    private static readonly MaxFailingNames = 20
    private static readonly MaxErrorChars = 300
    private static readonly NotOk = /^not ok \d+ - (.+)$/
    private static readonly ErrorLine = /^\s*error:\s*(.+)$/
    private static readonly CountLine = /^# (tests|pass|fail) (\d+)$/
    private static readonly QuoteTrim = /^['"]|['"]$/g
    private static readonly WhitespaceRun = /\s+/g
    private static readonly NoLog = '(no log captured — the spec produced no output)'
    private static readonly NoError = '(no error line in the TAP output — see the spec log)'

    public static Main(argv: string[]): void
    {
        const runDir = argv[2]?.trim() || process.env.ACCEPTANCE_RUN_DIR?.trim() || AcceptanceSummary.DefaultRunDir
        const results = AcceptanceSummary.ReadExitCodes(runDir).map(entry => AcceptanceSummary.Summarise(runDir, entry.spec, entry.rc))
        const allPassed = results.every(r => r.status === AcceptanceSummary.Pass)
        const report = { generatedAt: new Date().toISOString(), allPassed, specs: results }
        writeFileSync(join(runDir, AcceptanceSummary.ResultJson), JSON.stringify(report, null, 2) + AcceptanceSummary.Newline, AcceptanceSummary.Utf8)
        const text = AcceptanceSummary.Render(results, allPassed)
        writeFileSync(join(runDir, AcceptanceSummary.ResultTxt), text, AcceptanceSummary.Utf8)
        process.stdout.write(text)
    }

    /** `<spec>\t<rc>` lines the run script wrote, one per spec it ran, in run order. */
    private static ReadExitCodes(runDir: string): { spec: string; rc: number }[]
    {
        const path = join(runDir, AcceptanceSummary.ExitCodesFile)
        if (!existsSync(path))
        {
            return []
        }
        return readFileSync(path, AcceptanceSummary.Utf8).split(AcceptanceSummary.Newline).map(line => line.trim()).filter(line => line !== '').map(line =>
        {
            const [spec, rc] = line.split(AcceptanceSummary.Tab)
            return { spec, rc: Number(rc) }
        })
    }

    private static Summarise(runDir: string, spec: string, rc: number): SpecResult
    {
        const S = AcceptanceSummary
        const base = basename(spec).replace(/\.test\.ts$/, '')
        const logPath = join(runDir, base + S.LogSuffix)
        const status = rc === 0 ? S.Pass : S.Fail
        if (!existsSync(logPath))
        {
            return { spec: base, status, rc, tests: 0, pass: 0, fail: 0, failing: [], firstError: status === S.Pass ? '' : S.NoLog }
        }
        const lines = readFileSync(logPath, S.Utf8).split(S.Newline)
        const counts = { tests: 0, pass: 0, fail: 0 }
        const failing: string[] = []
        let firstError = ''
        for (const line of lines)
        {
            const count = S.CountLine.exec(line)
            if (count !== null)
            {
                counts[count[1] as 'tests' | 'pass' | 'fail'] = Number(count[2])
                continue
            }
            const notOk = S.NotOk.exec(line)
            if (notOk !== null && failing.length < S.MaxFailingNames)
            {
                failing.push(notOk[1].trim())
                continue
            }
            const error = S.ErrorLine.exec(line)
            if (error !== null && firstError === '')
            {
                firstError = S.Clip(error[1])
            }
        }
        return { spec: base, status, rc, tests: counts.tests, pass: counts.pass, fail: counts.fail, failing, firstError: status === S.Pass ? '' : firstError || S.NoError }
    }

    /** One line, quotes trimmed, whitespace collapsed, length-capped: a pointer to the failure, never a transcript. */
    private static Clip(raw: string): string
    {
        const S = AcceptanceSummary
        const one = raw.replace(S.QuoteTrim, '').replace(S.WhitespaceRun, ' ').trim()
        return one.length > S.MaxErrorChars ? one.slice(0, S.MaxErrorChars) + ' …' : one
    }

    private static Render(results: SpecResult[], allPassed: boolean): string
    {
        const S = AcceptanceSummary
        const lines: string[] = []
        lines.push('acceptance ' + (allPassed ? 'PASSED' : 'FAILED') + ' — ' + results.filter(r => r.status === S.Pass).length + '/' + results.length + ' specs')
        lines.push('')
        for (const r of results)
        {
            lines.push(r.status + '  ' + r.spec + '  (' + r.pass + '/' + r.tests + ' tests, rc=' + r.rc + ')')
            if (r.status === S.Fail)
            {
                for (const name of r.failing)
                {
                    lines.push('    not ok: ' + name)
                }
                lines.push('    first error: ' + r.firstError)
            }
        }
        lines.push('')
        lines.push('Full per-spec logs are on disk in the run folder (grep them for detail); this summary does not reproduce them.')
        return lines.join(S.Newline) + S.Newline
    }
}

interface SpecResult
{
    spec: string
    status: string
    rc: number
    tests: number
    pass: number
    fail: number
    failing: string[]
    firstError: string
}

AcceptanceSummary.Main(process.argv)
