# Agent sandbox verification

This file defines repository verification requirements.

## Before committing

1. Inspect the branch, working tree, and proposed diff. Preserve unrelated work
   and stage only explicit, task-owned paths.
2. Run `mise install` and `mise run setup` when tools are missing or dependencies
   change. Do not refresh locks during normal verification.
3. Run `mise run check` against the final changes. It includes formatting, lint,
   TypeScript, unit tests, lock consistency, and the live Chrome security audit.
   The browser audit checks published Linux stable fixes at Medium or higher.
   Browser auditing requires network access; a network failure is not a pass.
   Biome covers JavaScript, TypeScript, Markdown, YAML, and JSON. Taplo checks
   TOML, shfmt and ShellCheck check shell scripts, and actionlint checks GitHub
   Actions workflows. Generated dependency locks use their native verification.
4. Run `git diff --check` and `git diff --cached --check`.
5. Review staged changes for secrets, credentials, and unintended personal data.
   Run configured security hooks and available secret scanners. Stop on findings;
   never bypass hooks with `--no-verify`.

Run focused tests while developing, but do not substitute them for the final
`mise run check`. Fix failures before committing. Do not create new tests that
only assert documentation wording or other mechanical edits.
Biome rejects unused imports/variables, redundant catch-and-rethrow blocks and
direct self-comparisons; test-scoped rules reject focused/skipped declarations.
Review assertion arguments and scenario coverage separately:
lint does not detect all tautologies, duplicate scenarios or manufactured mocks.
Keep expected values independent and test each security restriction separately.

## Before pushing or updating a PR

Run the CI checks locally before publishing code, configuration, or dependency
changes. Do not assume that a green source check covers audits or images.

```sh
mise run check ::: audit
mise run check:image docker
```

Use Docker for these CI-equivalent image checks when it is available, including
on macOS. If only Apple Container is available, use
`mise run check:image`. Check runtime availability before declaring a
check unavailable. Verify every profile, including an actual Chrome page load
and agent separation.

- Run `mise run test:smoke:cli` for launcher, mounts, persistence, terminal, or
  hc integration changes. Run `mise run test:package` and `mise run test:package:live` for packaging or launcher changes.
  Preserve the user's normal hc session and unrelated containers.
- Run `mise run test:smoke:herdr` when Herdr integration changes and the app is
  available, and `mise run test:smoke:rex` when Rex integration changes. Run
  `mise run test:smoke` on an Apple silicon Mac before publishing a version bump.
  `mise run test:codex:live` is opt-in and uses real authentication and model
  requests.
- For CI bootstrap or tool-lock changes, verify a fresh locked installation in
  a disposable Linux environment using the CI mise version and bootstrap script.
- For documentation-only changes that do not affect runtime/build behavior,
  configuration, or dependencies, source checks and privacy review suffice;
  explain the image-test omission in the handoff.
- If CodeRabbit is installed and authenticated, run a local review before
  push/PR updates. If unavailable, report that limitation and review the diff
  manually. Address valid findings and rerun affected validation after fixes.
  Reuse current review and test evidence only while the reviewed inputs remain
  unchanged; rerun live audits
  before publication if their results are stale.
- Inspect existing CI failures and reproduce the failing job's commands locally.
  Confirm the final commit contains the tested changes. State which architecture
  was tested locally; do not claim local amd64 coverage from an arm64 run.
- Ask for approval before pushing, opening/updating a PR, resolving remote review
  state, or rewriting history. Complete local implementation and verification
  first. Check unpublished changes for secrets and retain the normal
  pre-push hook. Verify the remote branch/PR head after an approved push.

If a required check cannot run, name the command, blocker, and unverified scope
before requesting publication approval. Do not silently skip it or report a
partial run as passing the full checklist. Retain reports in `.artifacts/`.
Use an isolated Trivy cache when another scan holds the shared cache lock; do not
disable vulnerability scanning to work around contention.

## Release policy

- Manually increase `package.json` and add a nonempty matching `## X.Y.Z`
  changelog entry. CI never edits either file. PRs validate; only a strict
  increase on a push to `main` publishes a release.
- Use the pinned Changelog Reader and GH Release actions. Publish only the
  archive and manifest verified by the fresh CI run. Never retarget tags or
  overwrite immutable releases. Rerun the original failed workflow; if new
  code has merged, bump again. Run `mise run test:release` after release changes.
- Keep workflow YAML declarative and release checks in named Mise tasks.
  Shell guards must explicitly fail on macOS Bash 3.2, including when called
  from a conditional. Use Mise global installation, explicit registration and
  the bundled skill; do not add a separate installer.
- Run dependency and image audits daily at 00:00 UTC. Enable Dependabot alerts
  only, not automated update PRs.

## Downloads, locks, and exceptions

- Every change to image build inputs must increase the version of each affected
  profile in `packages/cli/image/versions.json`. After changing image recipes,
  locked dependencies, browser/tool pins, or the OS-builder lock, run
  `mise run image:versions:bump`. It increments the semantic patch version of only affected profiles and
  records their new input fingerprints. A change to shared base inputs affects
  all profiles. Do not edit fingerprints without increasing their versions.
  `mise run image:versions:check` and `mise run check` reject stale fingerprints
  and unchanged versions when compared with the Git baseline; CI also checks
  the PR base or previous pushed commit. A CLI-only change does not need an
  image version bump.

- Every downloaded executable or script must have a pinned version and an
  expected SHA-256 or stronger hash verified before execution. Verify archives
  before extraction. Never pipe a mutable remote installer into a shell.
- Keep native host artifacts in `mise.lock`, npm dependency sidecars in
  `.mise/locks/`, image archives in `image/artifacts.json`, pnpm graphs frozen,
  and OCI base images pinned by digest. Keep downloaded package lifecycle scripts
  disabled. Preserve project-scoped `[tool_config] locked = true`; do not impose
  locked mode on the developer's unrelated global tools.
- When changing Chrome, refresh its version and both architecture hashes, then
  run `audit:browser` and the image browser checks. The browser audit is separate
  from Trivy's vulnerability coverage.
- Dependency vulnerabilities rated Moderate or Medium and above block publication
  even without a fix, except for explicitly approved exceptions. High and
  Critical secret findings also block publication. Scope exceptions by advisory,
  package/version, and path, document the reason, set an expiry, and retain
  suppressed findings in reports. Do not enable a blanket `--ignore-unfixed`
  policy. Remove an exception once a fixed distribution is available and
  retain its approved expiry until removal.
- See `docs/reproducibility.md` for lock refresh commands and
  `docs/verification.md` for coverage and limitations. Never equate integrity
  verification with a complete vulnerability audit of native binaries.
