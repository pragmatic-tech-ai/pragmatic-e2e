import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

/**
 * A sandbox for `.github/scripts/hosted-window.sh`: a fake `docker` (containers as files: `exists-<name>`,
 * `running-<name>`, the host agent's slot count in `slots`; every call appended to `calls.log`) and a no-op `sleep`
 * first on PATH, the staff marker and host-agent placements in a temp folder.
 */
class WindowSandbox
{
    public static readonly Script = resolve('.github', 'scripts', 'hosted-window.sh')
    public static readonly Bash = process.env.PRAGMATIC_TEST_BASH ?? (process.platform === 'win32' ? undefined : 'bash')
    /** Never the real host agent's name: a fake docker that was not picked up must not touch the live container. */
    public static readonly Agent = 'sandbox-host-agent'
    public static readonly Override = 'PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN'
    private static readonly FakeDocker = `#!/usr/bin/env bash
S="$FAKE_DOCKER_STATE"
echo "$*" >> "$S/calls.log"
cmd="$1"; shift
case "$cmd" in
  inspect)
    name=""; fmt=""
    while [ "$#" -gt 0 ]; do
      case "$1" in -f|--format) fmt="$2"; shift 2;; *) name="$1"; shift;; esac
    done
    [ -f "$S/exists-$name" ] || exit 1
    case "$fmt" in
      *State.Running*) [ -f "$S/running-$name" ] && echo true || echo false;;
      *Config.Env*) echo "PRAGMATIC_HOST_HIVE_SLOTS=$(cat "$S/slots")"; echo "PRAGMATIC_HOST_STATE_DIR=/var/lib/pragmatic-host-agent";;
      *Image*) echo "sha256:fakeimage";;
    esac;;
  stop) rm -f "$S/running-$1";;
  start) [ -f "$S/fail-start" ] && exit 1; touch "$S/running-$1";;
  rm) name="\${@: -1}"; rm -f "$S/exists-$name" "$S/running-$name";;
  run)
    name=""; slots=""
    while [ "$#" -gt 0 ]; do
      case "$1" in --name) name="$2"; shift 2;; -e) case "$2" in PRAGMATIC_HOST_HIVE_SLOTS=*) slots="\${2#*=}";; esac; shift 2;; *) shift;; esac
    done
    echo "$slots" > "$S/slots"; touch "$S/exists-$name" "$S/running-$name";;
esac
exit 0
`

    public readonly Root: string
    public readonly State: string
    public readonly Marker: string
    public readonly Placements: string

    public constructor()
    {
        this.Root = mkdtempSync(join(tmpdir(), 'hosted-window-'))
        this.State = join(this.Root, 'docker')
        this.Placements = join(this.Root, 'placements')
        this.Marker = join(this.Root, 'staff-placement')
        const bin = join(this.Root, 'bin')
        for (const folder of [this.State, this.Placements, bin])
        {
            mkdirSync(folder, { recursive: true })
        }
        writeFileSync(join(bin, 'docker'), WindowSandbox.FakeDocker)
        writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n')
        writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\necho 200\n')
        chmodSync(join(bin, 'docker'), 0o755)
        chmodSync(join(bin, 'sleep'), 0o755)
        chmodSync(join(bin, 'curl'), 0o755)
        writeFileSync(join(this.Root, 'sock'), '')
        this.Container(WindowSandbox.Agent, true)
        writeFileSync(join(this.State, 'slots'), '1\n')
    }

    public Container(name: string, running: boolean): void
    {
        writeFileSync(join(this.State, 'exists-' + name), '')
        if (running)
        {
            writeFileSync(join(this.State, 'running-' + name), '')
        }
    }

    public Running(name: string): boolean
    {
        return existsSync(join(this.State, 'running-' + name))
    }

    public Slots(): string
    {
        return readFileSync(join(this.State, 'slots'), 'utf8').trim()
    }

    public Calls(): string[]
    {
        const log = join(this.State, 'calls.log')
        return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
    }

    public Run(args: readonly string[], extraEnv: Record<string, string> = {}): { status: number | null; out: string }
    {
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            PATH: join(this.Root, 'bin') + delimiter + (process.env.PATH ?? ''),
            FAKE_DOCKER_STATE: this.State,
            PRAGMATIC_STAFF_PLACEMENT_FILE: this.Marker,
            PRAGMATIC_STAFF_HOST_AGENT_PLACEMENTS: this.Placements,
            PRAGMATIC_HOSTED_WINDOW_STATE_DIR: join(this.Root, 'window'),
            PRAGMATIC_DOCKER_SOCK: join(this.Root, 'sock'),
            PRAGMATIC_HOST_AGENT_CONTAINER: WindowSandbox.Agent,
            ...extraEnv,
        }
        delete env[WindowSandbox.Override]
        delete env.STAFF_HIVE_URL
        Object.assign(env, extraEnv)
        const result = spawnSync(WindowSandbox.Bash as string, [WindowSandbox.Script, ...args], { env, encoding: 'utf8' })
        return { status: result.status, out: (result.stdout ?? '') + (result.stderr ?? '') }
    }

    public Dispose(): void
    {
        rmSync(this.Root, { recursive: true, force: true })
    }
}

describe('hosted-window.sh (the staff-hive slot window)', { skip: WindowSandbox.Bash === undefined ? 'needs a POSIX bash (set PRAGMATIC_TEST_BASH on Windows)' : false }, () =>
{
    const Staff = 'pragmatic-hosted-pl-staff1-control-plane'
    const Other = 'pragmatic-hosted-pl-journey9-control-plane'
    let box: WindowSandbox

    beforeEach(() =>
    {
        box = new WindowSandbox()
        writeFileSync(box.Marker, 'pl-staff1\nstaff.hives.example\n')
        box.Container(Staff, true)
        box.Container(Other, true)
    })

    afterEach(() => box.Dispose())

    it('refuses to stand down without PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN=1 and touches nothing', () =>
    {
        const result = box.Run(['stand-down'])
        assert.equal(result.status, 3, result.out)
        assert.match(result.out, /REFUSED/)
        assert.equal(box.Running(Staff), true)
        assert.equal(box.Calls().some(call => call.startsWith('stop')), false)
    })

    it('around: stops only the staff node, runs the command WITHOUT the override, restores and verifies', () =>
    {
        const seen = join(box.Root, 'seen')
        const result = box.Run(['around', '--', 'bash', '-c', 'echo "[${PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN:-}] $(cat "$FAKE_DOCKER_STATE/slots")" > ' + JSON.stringify(seen.replace(/\\/g, '/'))], { [WindowSandbox.Override]: '1' })
        assert.equal(result.status, 0, result.out)
        assert.equal(readFileSync(seen, 'utf8').trim(), '[] 2')
        assert.ok(box.Calls().includes('stop ' + Staff))
        assert.equal(box.Calls().some(call => call === 'stop ' + Other), false)
        assert.equal(box.Running(Staff), true)
        assert.equal(box.Slots(), '1')
        assert.match(result.out, /restore complete and verified/)
    })

    it('around: a failing command still restores, and its status is kept', () =>
    {
        const result = box.Run(['around', '--', 'bash', '-c', 'exit 7'], { [WindowSandbox.Override]: '1' })
        assert.equal(result.status, 7, result.out)
        assert.equal(box.Running(Staff), true)
        assert.equal(box.Slots(), '1')
    })

    it('around: a restore that cannot start the staff node fails with 1', () =>
    {
        writeFileSync(join(box.State, 'fail-start'), '')
        const result = box.Run(['around', '--', 'true'], { [WindowSandbox.Override]: '1' })
        assert.equal(result.status, 1, result.out)
        assert.match(result.out, /NOT running/)
    })

    it('finds the staff placement from the pragmatic-001 host-agent record when the marker is missing', () =>
    {
        rmSync(box.Marker)
        writeFileSync(join(box.Placements, 'pl-journey9.json'), JSON.stringify({ Tenant: 'journey-x-h', Step: 'placed' }))
        writeFileSync(join(box.Placements, 'pl-staff1.json'), JSON.stringify({ Tenant: 'pragmatic-001', Step: 'placed' }, null, 2))
        const result = box.Run(['staff-node'])
        assert.equal(result.out.trim(), Staff)
    })

    it('refuses to stand down when no staff placement is known', () =>
    {
        rmSync(box.Marker)
        const result = box.Run(['stand-down'], { [WindowSandbox.Override]: '1' })
        assert.equal(result.status, 3, result.out)
        assert.equal(box.Running(Other), true)
    })

    it('restore-if-needed is a no-op on a healthy staff hive and restores a stood-down one', () =>
    {
        assert.equal(box.Run(['restore-if-needed']).status, 0)
        assert.equal(box.Calls().some(call => call.startsWith('start') || call.startsWith('run')), false)
        assert.equal(box.Run(['stand-down'], { [WindowSandbox.Override]: '1' }).status, 0)
        assert.equal(box.Running(Staff), false)
        const result = box.Run(['restore-if-needed'])
        assert.equal(result.status, 0, result.out)
        assert.equal(box.Running(Staff), true)
        assert.equal(box.Slots(), '1')
    })
})
