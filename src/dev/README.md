# Local durable dev host

A persistent local stack on the Hosted path of production (C5.3): the platform (operator) admin console, the platform edge,
and a host agent that enrols with a dev host code and reports its capacity. A hive is placed on it the way a customer asks
for one, never by an operator and never on a local kind cluster of the console's.

`src/dev/dev-host.ts` (class `DevHost`) starts every service from the source of its own repository in
`PRAGMATIC_E2E_REPOS_DIR` (default: the folder this repository sits in), each with `npm ci` done:
`pragmatic-platform-admin` (the console, role `admin`, `PRAGMATIC_ADMIN_INFRA_TARGET=hosted`), `pragmatic-platform-edge`
(the agent channel) and `pragmatic-host-agent`. Run it where the host agent runs (WSL or Linux: its state directory is a
POSIX path).

## Topology

- **Platform admin panel (operator):** `http://127.0.0.1:7000`, loopback as in production. Operator
  `admin@control-plane.test`; the password is a per-machine random one in `<data folder>/operator-password` (owner-only).
- **Platform edge:** the agent channel on `http://127.0.0.1:7001`, answered through the console's internal API (`:7002`,
  loopback). The host agent requires an https channel, so a TLS front (`https://localhost:7003`, a development
  certificate under `~/.pragmatic/dev-stack/host/channel-tls`, trusted by the agent through `NODE_EXTRA_CA_CERTS`) relays to it.
- **Host agent:** enrolled with a one-time host code (`POST /api/hosts/enrolment-code`, written to an owner-only file, never
  an environment variable); `DevHost.Start` waits for its first capacity report (`GET /api/hosts`: a report and a free slot).
- **Central login:** a local OIDC issuer (`https://localhost:7004/realms/central`, `LocalCentralLogin`, its own development
  CA) is the platform's customer realm for this stack; the console is configured with `PRAGMATIC_ADMIN_CENTRAL_ISSUER`,
  `PRAGMATIC_ADMIN_CENTRAL_AUDIENCE` and `PRAGMATIC_ADMIN_OIDC_CA_BUNDLE`, so it verifies the customer admin's token.
- **Hives:** `DevHostHandle.PlaceHive(tenant)` asks as a customer would: the local console's customer API
  (`/internal/customer/v1/start-enrolment` at level `hosted`, the link bearer plus the admin's central-login token), the host
  agent builds the `pragmatic-hosted-<placement>` kind cluster and installs the engine, and `list-hives` answers Healthy.
  Nothing contacts a platform host (cabinet, login, agent). `DevHostHandle.Stop()` stops the processes it started and
  removes exactly the kind clusters its placements created.

Durable state: every record of the console lives in its own Postgres, the container `pragmatic-dev-postgres`
(`127.0.0.1:55433`, database `platform_admin`, volume `pragmatic-dev-postgres-data`) that `dev-up.sh` starts. The data
folder `PRAGMATIC_DEV_DATA_ROOT` (default `~/.pragmatic/dev-stack/data`, outside every repository) keeps what stays on files:
the master key, public keys, the database password and URL file (`postgres/`) and the operator password file. The host's
own files (logs, pid files, the agent's state, the channel certificate) are in `~/.pragmatic/dev-stack/host`. To start
over, remove the container and `docker volume rm pragmatic-dev-postgres-data`.

## Run

```bash
bash src/dev/dev-up.sh                    # Postgres, then the dev host (foreground); Ctrl-C stops it
bash src/dev/dev-up.sh --place acme       # also places a hive for tenant acme through the customer path
bash src/dev/dev-seed.sh                  # reads the host's capacity report through the operator API; writes dev-info.txt
bash src/dev/dev-down.sh                  # says what is left running
```

Placing a hive needs an entitled client: the clients ledger's statement for `dev-client` (naming the admin
`dev-customer-admin` of the local issuer) must have been delivered to the console's entitlements link first, as the live-loop
stack's seed does for `e2e-client`.

`~/.pragmatic/dev-stack/dev-info.txt` (outside every repository) holds the URLs.

## Dev tradeoffs (vs production)

- The operator session cookie is **not** `Secure`-flagged, because the operator panel is served over loopback HTTP. To
  make it `Secure`, front the operator plane with TLS and set `PRAGMATIC_ADMIN_SECURE_COOKIE=true`.
- TLS uses a local dev CA (not a public one).
- Each additional tenant gets its own IdP CA under `<data folder>/idp/<tenant>/tls/ca.crt` (the data folder is
  `PRAGMATIC_DEV_DATA_ROOT`, default `~/.pragmatic/dev-stack/data`). It is name-constrained to
  the DNS names `host.docker.internal` and `localhost` with every IP address excluded (an older one: see "Local platform
  IdP certificates"), so trust it for your Windows user with `dev-ca-trust.ps1` (see below).

## Development console certificates

The in-hive console is served over TLS signed by a per-domain development CA. The portal shows the CA file path;
trust it for your Windows user (no elevation, Windows shows its own confirmation) or remove it again. The commands
below run from this repository's root; the portal's copyable command runs from the folder that holds the checkouts
(`pragmatic-e2e\src\dev\dev-ca-trust.ps1`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File src\dev\dev-ca-trust.ps1 -CaFile <ca.crt> -Install
powershell -NoProfile -ExecutionPolicy Bypass -File src\dev\dev-ca-trust.ps1 -CaFile <ca.crt> -Remove
powershell -NoProfile -ExecutionPolicy Bypass -File src\dev\dev-ca-trust.ps1 -CaFile <ca.crt> -ShowThumbprint
```

Add `-WhatIf` to `-Install` or `-Remove` to see what would happen without changing the store. `-Install` refuses
anything that is not a name-constrained CA. After the CA file is gone, remove it by thumbprint with
`-Thumbprint <40 hex> -Remove`.

## Local platform IdP certificates

A tenant's local IdP container serves TLS signed by its own CA, `<data folder>/idp/<tenant>/tls/ca.crt`, name-constrained to
the DNS names `host.docker.internal` and `localhost`, with every IP address excluded (pragmatic-shared 0.18.14 and later; the
server certificate names no IP, loopback clients use `localhost`). Trust or remove it with the same `dev-ca-trust.ps1`
commands as above.

A CA minted before pragmatic-shared 0.18.14 permits `127.0.0.1` as an IP subtree, and its server certificate names that IP:
Plexus (Electron, BoringSSL) refuses such a chain ("unsupported name constraint type"), so its realm sign-in fails. From
platform admin 0.1.8 on, the control plane re-mints a local IdP's `tls/` itself when its certificate names no `localhost`
(the old set is kept as `tls.pre-0.18.14/`); environments created before then still trust the old CA, so recreate them. Until
then, and for an in-hive IdP, the control plane's own clients verify an old certificate by its IP. An in-hive IdP's CA is kept
across console installs (every environment of the hive trusts it), so an old one stays until it is rotated; Plexus reaches an
in-hive IdP through the hive's Ingress certificate when the hive has one.

An IdP whose CA predates the name constraint is refused by `-Install`. To replace that CA, stop the control plane,
delete the whole `<data folder>/idp/<tenant>/tls/` directory (only a missing directory is re-minted; a partly missing set of
files still fails recovery, so a CA is never replaced by accident), and start it again. The next tenant sign-in or
environment action recovers the IdP in place (same port and identity volume) with a new, constrained CA.
Environments created before the swap still trust the old CA, so recreate them.

An old CA that an earlier version of this guide had you trust machine-wide (a copy such as `certs\acme-idp-ca.crt`
imported by `trust-ca.ps1`) is not in your user store, so `dev-ca-trust.ps1 -Remove` cannot reach it. Read its
thumbprint with `dev-ca-trust.ps1 -CaFile <old ca.crt> -ShowThumbprint`, then remove it from an elevated PowerShell
with `Remove-Item Cert:\LocalMachine\Root\<thumbprint>`.

The IdP image (`pragmatic-tenant-idp:dev`, see "Dev images") can be rebuilt under the same tag. On the next tenant sign-in or environment action, the control
plane compares the image a healthy IdP container runs with the image the tag now names, and recreates a stale
container on the current image, on the same port and identity volume. This signs out anyone signed in to that IdP,
because its sessions are held in memory. If the new image cannot come up, the container is brought back on the
image it ran before and that sign-in or action still proceeds. That build is then left alone (a later recovery
also uses the image it fell back to) until the tag names another build or the control plane restarts. The
refusal is held in memory, and any failed start counts, including one slower than the health deadline.
