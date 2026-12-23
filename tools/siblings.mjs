// The shared CI workflow runs `npm run siblings` before typecheck + test. The older e2e
// harness checked out sibling *container* repositories (src/stack/sibling-checkouts.ts +
// siblings.json) so cross-container tests could import their sources directly.
//
// The current harness drives a LIVE platform through governed actions (the pragmatic-act
// identity) and imports no sibling container sources, so there is nothing to check out.
// This no-op keeps the CI step green without pulling in the checkout machinery. If a
// cross-container suite is added later, restore sibling-checkouts.ts + a populated
// siblings.json and point this script at it.
console.log('pragmatic-e2e: the live-platform suites import no sibling container sources — no checkouts needed')
