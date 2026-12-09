---
title: Agent Sandbox Installation and Palette Improvements - Plan
type: feat
date: 2026-12-09
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Agent Sandbox Installation and Palette Improvements - Plan

## Goal Capsule

- **Objective:** Make Agent Sandbox easy to install and upgrade, ensure new sandboxes use current image inputs, and make the Rex and Herdr command palettes faster and easier to navigate.
- **Means:** Versioned release archives managed by Mise, stable integration registration, input-aware image selection, and cached checkout discovery (KTD1–KTD5).
- **Authority:** Implement against the repository's `AGENTS.md` and existing verification requirements. Publication and remote installation are not authorized by this plan.
- **Stop condition:** All in-scope behaviors and required verification pass locally; report publication readiness and any remaining limitations.

---

## Product Contract

### Problem Frame

Version 0.3.0 has source-only releases. Installation requires a source checkout and copies it to a separately managed runtime directory. Neither downloading a new release nor updating the CLI guarantees that the palette and default images use the corresponding release assets. The Rex palette lacks Back navigation, and loading projects in either integration can repeat an expensive home-directory scan.

### Requirements

**Distribution and upgrades**

- R1. Package an Apple silicon macOS executable and its required runtime/image-building assets into a versioned release archive, with SHA-256 verification and packaging checks in PR CI.
- R2. Make global Mise installation the preferred documented method. Support verified manual installation and preserve the source installation path for development.
- R3. Provide separate, explicit, idempotent registration commands for Rex and Herdr. Mise manages the release installation and version selection; it does not register or reload either integration. Registration must resolve the active installed version. Upgrades and downgrades must not require manual configuration edits.
- R5. Build and publish the verified archives and checksums through the existing version-bump/changelog-driven immutable release process only after the existing release gates pass.
- R6. Every image profile has its own semantic version and build-input fingerprint. A changed image recipe or relevant dependency pin must increase the affected image versions before checks pass. Newly created sandboxes build the corresponding versioned image when absent. An unrelated CLI-only version bump must not force an image rebuild. Existing sandboxes and explicit custom images must remain unaffected.

**Command palettes**

- R7. Provide Back navigation throughout launch, start, and stop flows in both Rex and Herdr. Preserve earlier selections when navigating backwards; backing out cannot start or stop a sandbox.
- R8. Return previously discovered projects immediately on subsequent requests; provide explicit refresh and retain current-checkout, manual-path, and no-checkout flows. Validate the actual selected checkout before sharing it.
- R9. Measure cold and warm discovery and picker latency against matched workloads; demonstrate the warm path avoids a repeat recursive scan and that cold discovery has no material regression.

### Acceptance Examples

- AE1. Install a release without a source checkout; verify that installation alone leaves both integrations unregistered. Explicitly register each desired integration, then upgrade and downgrade using the documented workflow. Each launch uses that version's executable, assets, and palette; unrelated configuration and user data survive.
- AE2. A clean machine with no bundled-profile image can build and launch from the packaged release using the pinned inputs. A later image-input change causes only new default-profile launches to use the new image; an existing sandbox remains usable.
- AE3. A user can return from confirmation through program, login, name, and checkout selection, retaining valid answers. The first picker returns to the originating command palette. Cancellation never commits lifecycle changes.
- AE4. Reopening the project picker for the same root is faster after the first scan, changing roots cannot reuse the wrong result, and Refresh detects a new checkout. A removed or invalid checkout cannot be mounted from a stale result.

### Scope boundaries

- Supported sandbox host remains Apple silicon macOS with Apple's Container runtime. No Linux/Windows runtime, remote host provisioning, or remote host-selection feature in this release.
- No rewrite of the CLI in another language, no single-file embedding of the image assets, and no prebuilt OCI image distribution.
- No migration from the existing source installer is required; keep the normal safeguards against overwriting unrelated files or altering user data.
- No changes to existing mount, credential, agent-separation, container lifecycle, or dependency-security policy except those necessary to preserve the same behavior with packaged assets.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Versioned archive, not one embedded executable** (session-settled: user-approved — simpler asset management). Keep the executable and all required read-only inputs together. Use Mise's version-specific installation directory rather than copying a second runtime to `~/.local/share/agent-sandbox`. Start with the existing TypeScript/Node toolchain; choose and verify a pinned packaging technique before implementing. Preserve locked host prerequisites needed for image builds.
- KTD2. **Separate installation from registration.** Follow Quick Open's two-step pattern: install the versioned archive with Mise, then explicitly invoke the installed CLI's registration command for each desired integration. Registration must be non-destructive, callable from an installed release, and update or reload only owned integration configuration. Do not hardcode an old version directory into persistent palette definitions. Prefer automatic activation of updated palette assets through the stable registration; where a client requires reloading or re-registration, document the explicit upgrade step and verify it. Do not claim that Mise performs registration or reloads the integrations. Test non-login environments and cached actions.
- KTD3. **Independent semantic image versions and input fingerprints.** Each profile starts at `1.0.0`; `mise run image:versions:bump` increments the patch version of affected profiles. Tags include the profile, version, architecture and fingerprint of the actual pinned build inputs. Require the committed ledger to match the inputs and reject changed fingerprints without a semantic version increase against the local or CI comparison base. Build on genuine absence only, not on an inspection or permission error. Keep explicit image arguments and existing containers unchanged; do not delete previous artifacts or images during upgrade.
- KTD4. **Explicit Back navigation.** Use an explicit previous-step action, preserve valid prior state, and invalidate only choices that depend on an edited selection. Quick Open's tested approach delayed reopening the originating Rex client's command palette until the native picker dismissed; use the smallest compatible mechanism proven in this integration. Herdr already has Back transitions in parts of its launch flow; extend those instead of duplicating navigation.
- KTD5. **Bounded checkout cache.** Start with a 24-hour per-user, per-canonical-root cache on the local host, following the Worktree Launcher recommendation. Offer immediate cached display, manual refresh, and background refresh when stale where the integration supports it. Avoid repeated Git subprocesses and traversal only where selection-time validation can preserve current mount restrictions. Never treat the cache as authorization to mount a checkout.

### High-Level Technical Design

```mermaid
flowchart TB
    R[Verified release archive] --> M[Mise versioned installation]
    M --> E[Active executable and assets]
    P[Stable Rex and Herdr registrations] --> E
    E --> C[User cache and build scratch]
    E --> I[Matching default image]
    I --> S[New sandbox]
```

The installed archive contains a CLI executable, the Dockerfile and its actual build-context inputs, project-scoped Mise configuration and locks, image recipes and package graphs, palette modules, and the bundled skill. Retain the relative layout where it is already consumed by the build scripts. Resolve read-only assets independently of the invocation directory, including invocation via the Mise shim. Move generated archives, SBOMs, reports and other writable build outputs out of the installation directory; provide the generated files to the build context without copying unrelated user files or the entire source checkout. Preserve locked and checksum-verified downloads. User-managed sandbox data, user configuration, and cached results live outside the versioned release directory.

### Research and evidence

- `packages/cli/src/install.ts`, `paths.ts`, `build-os.ts`, `profiles.ts`, and `sandbox.ts`: current shim, runtime allowlist, image-context assumptions, fixed default tags and missing-image build behavior.
- `packages/rex/palette.lua`, `packages/herdr/launch/main.js`, `docs/usage.md`: current navigation, discovery, and manual registration behavior.
- `.github/workflows/ci.yml`, `scripts/release-plan.ts` and `scripts/publish-release.sh`: existing version-bump detection and immutable release ownership.
- Worktree Launcher session: recommends version-pinned Mise, idempotent registration, the project-root cache, and revalidation. Its remote-host model is not needed here.
- Rex Quick Open session: reported native-client dismissal issue with queued palette toggle, validated delayed reopening on macOS, and reported 170 ms cold versus 30 ms warm prepare for a large repository. It uses platform archives and checksum validation in PR CI; these results are prior art, not Agent Sandbox measurements. Published-release Mise installation and manual fallback were not yet end-to-end verified there.

---

## Implementation Units

### U1. Package the CLI and runtime assets

- **Requirements:** R1, R2.
- **Files:** `packages/cli/src/paths.ts`, `packages/cli/src/install.ts`, `packages/cli/src/build-os.ts`, `mise.toml`, `Dockerfile`, `scripts/`, new package verification tests.
- **Approach:** Establish a pinned TypeScript packaging path with the existing toolchain; test the executable early. Reuse the current runtime allowlist and Docker build-context constraints. Split read-only release inputs from writable build outputs, preserving caller checkout resolution and locked runtime tools. Produce an architecture-named archive and SHA-256 manifest. Keep the packaging method transparent and do not silently fetch unpinned executables or scripts.
- **Test scenarios:** Installed executable works away from any clone and via a shim; version/help/skill and the build context use bundled assets; no build output is written to the installed package; no source state, personal data, credentials, or stray dependencies are in the archive; a checksum mismatch fails verification.
- **Verification:** Focused package and install smoke checks; real native packaged executable and image build on arm64 macOS.

### U2. Global installation and integration registration

- **Requirements:** R2, R3. Depends on U1.
- **Files:** `packages/cli/src/install.ts`, `packages/rex/palette.lua`, `packages/herdr/launch/`, `packages/herdr/start/`, `packages/herdr/stop/`, `README.md`, `docs/usage.md`, `skills/agent-sandbox/SKILL.md`, installer and integration tests.
- **Approach:** Implement and document a two-step workflow: version-pinned `mise use -g github:jeremyhiggs/agent-sandbox@VERSION`, followed by separate `mise x -- agent-sandbox register rex` and `mise x -- agent-sandbox register herdr` commands for the integrations the user wants. Registration checks the local integration, updates its owned configuration and reloads it where supported. Confirm that Mise's actual GitHub backend selects and extracts the archive correctly; ordinary use must work irrespective of the developer checkout. Document the steps for initial installation, upgrade, downgrade, and any required re-registration; explain that installation runs on a supported Apple silicon Mac and that remote-host provisioning is out of scope. Support manual verified archive use. Never remove unrelated files or silently replace an ambiguous executable. Preserve a working install on failure.
- **Test scenarios:** Installation alone does not create or modify palette registrations; register Rex and Herdr independently and repeatedly; pre-existing unrelated configuration preserved; upgrade and downgrade between two local release fixtures using the documented workflow; palette execution from a non-login environment uses the selected release and its assets.
- **Verification:** `mise run test:install`, isolated Rex/Herdr checks, packaged-version switching; live GitHub-backed installation once assets are actually published.

### U3. Reuse only matching default images

- **Requirements:** R6. Depends on U1.
- **Files:** `packages/cli/src/build-os.ts`, `packages/cli/src/sandbox.ts`, `packages/cli/src/profiles.ts`, image validation and launcher tests, `docs/usage.md`.
- **Approach:** Centralize default image identity and selection across build, launch, scan and check paths. Record each profile's semantic version and fingerprint, provide an explicit bump task, and gate stale or same-version fingerprints in the source checks and CI. Update repository agent instructions. Reuse correct images, build new ones after relevant input changes, and maintain existing lifecycle and custom-image behavior. Audit and validate the precise image selected by the launcher.
- **Test scenarios:** Unchanged inputs reuse an image; a lock, recipe, browser or profile input change selects a different image; CLI-only change does not; custom image remains untouched; container or permission failures propagate distinctly from missing images; existing containers still start after the change.
- **Verification:** Focused tests and `mise run check:image docker`; actual Apple Container launch and lifecycle smoke.

### U4. Back navigation across palettes

- **Requirements:** R7.
- **Files:** `packages/rex/palette.lua`, `packages/rex/smoke.ts`, `packages/herdr/launch/main.js`, existing Herdr lifecycle mods and smoke tests.
- **Approach:** Map existing selection transitions; add Back to the first and subsequent pickers, including confirmation and any text-entry transitions supported by the integration. Preserve selections in existing local state. Reopen the originating main palette reliably rather than triggering an action on another client. Keep destructive/side-effecting operations behind the existing final confirmation semantics.
- **Test scenarios:** Back from each launch, start and stop step; editing a parent invalidates dependent choices only; cancellation at confirmation has no lifecycle effect; client-targeted Rex reopen; Herdr returns to its command palette; verify behavior after navigation from a remote viewing context without adding remote execution.
- **Verification:** `mise run test:smoke:rex` and `mise run test:smoke:herdr`; manual native picker checks on macOS, report any other client coverage limits.

### U5. Make project discovery faster

- **Requirements:** R8, R9.
- **Files:** `packages/cli/src/sandbox.ts`, `packages/rex/palette.lua`, `packages/herdr/launch/main.js`, launcher tests and performance fixtures.
- **Approach:** Measure current discovery and picker time first using matched synthetic and representative local directory trees. Use the shared CLI discovery path for a per-root cache with explicit refresh and current-checkout fast path. Handle abandoned refresh operations and cache-write failure without blocking manual checkout selection. Bound result/picker population as needed without hiding valid checkout selection paths. Preserve skip rules, valid worktree support and checkout validation.
- **Test scenarios:** Correct cold results; warm scan avoids repeated traversal and Git probes; separate roots and expiry; manual refresh sees additions/removals; invalid or removed cached paths are rejected on selection; linked worktrees retained; submodules and inaccessible directories handled as before.
- **Verification:** Record matched cold/warm timings and picker-open times for both integrations; aim for warm project-list opening within 500 ms for the benchmark fixture and at least 50% lower than the matched uncached baseline where baseline exceeds 500 ms. Report fixture size, host and cold-path results; don't claim gains from unrelated workloads.

### U6. Release automation, verification and documentation

- **Requirements:** R1, R2, R5; verification of R3–R9. Depends on U1–U5.
- **Files:** `.github/workflows/ci.yml`, `scripts/release-plan.ts`, `scripts/publish-release.sh`, `CHANGELOG.md`, `package.json`, `docs/verification.md`, `docs/reproducibility.md`, `README.md` and installation docs.
- **Approach:** Add PR packaging and native arm64 smoke coverage; verify the artifact manifest before passing exact tested archives to the existing release job. Include matching changelog and checksums with versioned immutable releases. Treat a missing release asset, checksum, failed installation, or mismatched commit as a release failure. Keep scheduled and PR audits, image checks, and all existing lock requirements. Document upgrades, manual install, registration, Back, refresh, first-image build and image identity.
- **Test scenarios:** PR CI packages without publishing; version bump on main produces correct tag, notes and complete assets; retry cannot overwrite an immutable release or publish a conflicting tag; no-version-change run does not publish; package remains functional without the checkout; required audits and image checks remain release dependencies.
- **Verification:** Release-plan and package tests, workflow lint, full local gates and CI evidence. After an authorized release, verify actual global Mise installation and manual download verification with an isolated install environment.

---

## Verification Contract

- Run `mise install` and `mise run setup` when dependencies or tools change; keep all project locks pinned and review their changes.
- Run `mise run check`, `git diff --check` and `git diff --cached --check` against final changes. Source, types, locks, and live browser audit must pass; a network failure is not a pass.
- Before publishing, run `mise run check ::: audit` and `mise run check:image docker`. Verify all image profiles, actual Chrome page loading and agent separation. Test the installed package through `mise run test:install`, `mise run test:smoke:cli`, `mise run test:smoke:herdr` and `mise run test:smoke:rex`; run `mise run test:smoke` for the release version bump. Preserve unrelated containers and shared development caches.
- Verify fresh locked tool installation in disposable Linux if CI bootstrap or tool-lock changes require it. Report tested architectures honestly. Retain reports under `.artifacts/`; clean up exact task-owned disposable resources.
- Before history changes or publication, apply the privacy gate, configured hooks, required review, and user approval rules in `AGENTS.md`. Monitor CI for the exact published commit; inspect and address failures within authorization. No release publication is implied by planning approval.

---

## Definition of Done

- A verified versioned package builds and launches an actual sandbox without the development checkout; upgrades/downgrades switch CLI and shipped assets together.
- Installation alone does not register either integration. Explicit registration and the documented upgrade/downgrade workflow activate the installed version without manual configuration edits, leaving unrelated commands, configuration, images and sandboxes intact.
- Default image reuse is tied to the relevant locked build inputs; custom images and pre-existing sandboxes retain their behavior.
- Back works throughout the commands on both palettes, with no unconfirmed side effects.
- The shared discovery improvement has reproducible timing evidence, manual refresh, and stale-selection validation.
- CI validates the archive and its checksums on PRs, and the release workflow publishes only tested artifacts when explicitly authorized through the normal release process.
- All required checks pass or remaining blockers and unverified scope are documented before publication approval; no obsolete experimental code, unnecessary abstractions, or unrelated changes remain.
