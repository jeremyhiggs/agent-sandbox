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

- **Goal:** Make Agent Sandbox easy to install and upgrade. Use current image inputs for new sandboxes. Make Rex and Herdr palettes faster and easier to navigate.
- **Means:** Versioned release archives managed by Mise, stable integration registration, input-aware image selection, and cached checkout discovery (KTD1–KTD5).
- **Authority:** Follow `AGENTS.md` and the existing checks. This plan grants no approval to publish or install on a remote host.
- **Stop condition:** All in-scope behaviors and required verification pass locally; report publication readiness and any remaining limitations.

---

## Product Contract

### Problem Frame

Version 0.3.0 releases only source code. The installer needs a clone and copies the files to its own runtime folder. A new release or CLI update can leave the palettes and images using old assets. Rex has no Back action. Both palettes may scan the home folder each time they load projects.

### Requirements

**Install and upgrade**

- R1. Package a native Apple silicon Mac launcher and its runtime and image build files in a versioned archive. Check SHA-256 and package builds in PR CI.
- R2. Make global Mise installation the preferred documented method. Support verified manual installation and preserve the source installation path for development.
- R3. Provide separate, explicit, idempotent registration commands for Rex and Herdr. Mise installs and selects the release. It does not register or reload either app. Registration must resolve the active installed version. Upgrades and downgrades must not require manual configuration edits.
- R5. Build and publish the verified archives and checksums through the existing version-bump/changelog-driven immutable release process only after the existing release gates pass.
- R6. Every image profile has its own semantic version and build-input fingerprint. A changed image recipe or relevant dependency pin must increase the affected image versions before checks pass. Newly created sandboxes build the corresponding versioned image when absent. An unrelated CLI-only version bump must not force an image rebuild. Existing sandboxes and explicit custom images must remain unaffected.

**Picker steps**

- R7. Provide Back navigation throughout launch, start, and stop flows in both Rex and Herdr. Preserve earlier selections when navigating backwards; backing out cannot start or stop a sandbox.
- R8. Return cached projects at once. Add manual refresh. Keep current checkout, manual path, and no checkout choices. Check the selected checkout before sharing it.
- R9. Measure cold and warm search and picker times with the same workload. Show that warm search skips a full scan. Check that cold search does not get much slower.

### Acceptance Examples

- AE1. Install a release without a source checkout; verify that installation alone leaves both integrations unregistered. Explicitly register each desired integration, then upgrade and downgrade using the documented workflow. Each launch uses that version's executable, assets, and palette; unrelated configuration and user data survive.
- AE2. A clean machine with no bundled-profile image can build and launch from the packaged release using the pinned inputs. A later image-input change causes only new default-profile launches to use the new image; an existing sandbox remains usable.
- AE3. A user can return from confirmation through program, login, name, and checkout selection, retaining valid answers. The first picker returns to the originating command palette. Cancellation never commits lifecycle changes.
- AE4. Reopen the project picker for the same root. It should load faster. Change roots to check that results stay separate. Refresh finds a new checkout. The launcher must reject a stale result if the checkout no longer exists or is invalid.

### Scope boundaries

- Supported sandbox host remains Apple silicon macOS with Apple's Container runtime. No Linux/Windows runtime, remote host provisioning, or remote host-selection feature in this release.
- No rewrite of the CLI in another language, no single-file embedding of the image assets, and no prebuilt OCI image distribution.
- Skip migration from the old installer. Keep the rules that protect other files and user data.
- No changes to existing mount, credential, agent-separation, container lifecycle, or dependency-security policy except those necessary to preserve the same behavior with packaged assets.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Versioned archive, not one embedded executable** (session-settled: user-approved — simpler asset management). Keep the executable and all required read-only inputs together. Use Mise's version-specific installation directory rather than copying a second runtime to `~/.local/share/agent-sandbox`. Start with the existing TypeScript/Node toolchain; choose and verify a pinned packaging technique before implementing. Preserve locked host prerequisites needed for image builds.
- KTD2. **Separate installation from registration.** Follow Quick Open's two-step pattern. Install the versioned archive with Mise. Then run the CLI's register command for each app you use. Registration must work from the installed release. Change or reload only the config it owns. Never destroy other data. Do not hardcode an old version directory into persistent palette definitions. Prefer a stable registration that picks up new palette assets. If the app needs a reload or new registration, explain that step and test it. Do not claim that Mise performs registration or reloads the integrations. Test non-login environments and cached actions.
- KTD3. **Independent semantic image versions and input fingerprints.** Each profile starts at `1.0.0`; `mise run image:versions:bump` increments the patch version of affected profiles. Tags include the profile, version, architecture and fingerprint of the actual pinned build inputs. Require the committed ledger to match the inputs and reject changed fingerprints without a semantic version increase against the local or CI comparison base. Build on genuine absence only, not on an inspection or permission error. Keep explicit image arguments and existing containers unchanged; do not delete previous artifacts or images during upgrade.
- KTD4. **Explicit Back navigation.** Use an explicit previous-step action, preserve valid prior state, and invalidate only choices that depend on an edited selection. Quick Open waits for the native picker to close, then opens the palette in the same Rex client. Use a small solution that works here. Herdr already has Back transitions in parts of its launch flow; extend those instead of duplicating navigation.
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

The archive ships the CLI, Dockerfile, build inputs and locked Mise config. It also ships image recipes, package graphs, palette modules and the skill. Keep the paths that build scripts use. Find read-only assets from the CLI path, even via a Mise shim. Write new archives, SBOMs, reports and build output outside the install folder. Give only the files the build needs to Docker. Do not copy the whole checkout or user files. Keep locked, hash-checked downloads. Store sandbox data, user config and caches outside the release folder.

### Research and evidence

- `packages/cli/src/install.ts`, `paths.ts`, `build-os.ts`, `profiles.ts`, and `sandbox.ts`: current shim, runtime allowlist, image-context assumptions, fixed default tags and missing-image build behavior.
- `packages/rex/palette.lua`, `packages/herdr/launch/main.js`, `docs/usage.md`: current navigation, discovery, and manual registration behavior.
- `.github/workflows/ci.yml`, `scripts/release-plan.ts` and `scripts/publish-release.sh`: existing version-bump detection and immutable release ownership.
- The Worktree Launcher session recommends version-pinned Mise, idempotent registration, the project-root cache, and revalidation. Its remote-host model is not needed here.
- The Rex Quick Open session found a native picker close issue with a queued palette toggle. It tested a delay on macOS. For a large repo, cold prep took 170 ms and warm prep took 30 ms. It uses platform archives and checksum validation in PR CI; these results are prior art, not Agent Sandbox measurements. Published-release Mise installation and manual fallback were not yet end-to-end verified there.

---

## Implementation Units

### U1. Package the CLI and runtime assets

- **Requirements:** R1, R2.
- **Files:** `packages/cli/src/paths.ts`, `packages/cli/src/install.ts`, `packages/cli/src/build-os.ts`, `mise.toml`, `Dockerfile`, `scripts/`, new package verification tests.
- **Approach:** Establish a pinned TypeScript packaging path with the existing toolchain; test the executable early. Reuse the current runtime allowlist and Docker build-context constraints. Split read-only release inputs from writable build outputs, preserving caller checkout resolution and locked runtime tools. Produce an architecture-named archive and SHA-256 manifest. Keep the packaging method transparent and do not silently fetch unpinned executables or scripts.
- **Test scenarios:** Test the executable away from a clone and via a shim. Check that version, help, skill and build use the packaged assets. Builds must not write to the package. Ship no source state, user data, logins or stray dependencies. A hash mismatch must fail.
- **Verification:** Focused package and install smoke checks; real native packaged executable and image build on arm64 macOS.

### U2. Global installation and integration registration

- **Requirements:** R2, R3. Depends on U1.
- **Files:** `packages/cli/src/install.ts`, `packages/rex/palette.lua`, `packages/herdr/launch/`, `packages/herdr/start/`, `packages/herdr/stop/`, `README.md`, `docs/usage.md`, `skills/agent-sandbox/SKILL.md`, installer and integration tests.
- **Approach:** Build and document a two-step workflow: version-pinned `mise use -g github:jeremyhiggs/agent-sandbox@VERSION`, followed by separate `mise x -- agent-sandbox register rex` and `mise x -- agent-sandbox register herdr` commands for the integrations the user wants. Registration checks the local integration, updates its owned configuration and reloads it where supported. Confirm that Mise's actual GitHub backend selects and extracts the archive correctly; ordinary use must work irrespective of the developer checkout. Explain how to install, upgrade, downgrade and register again. Install on a supported Apple silicon Mac. Do not add remote host setup. Support manual verified archive use. Never remove unrelated files or silently replace an ambiguous executable. Preserve a working install on failure.
- **Test scenarios:** Install without changing palette registrations. Register Rex and Herdr on their own, then repeat. Check that other config stays the same. Switch between two local release fixtures in both directions. Run a palette outside a login shell and check that it uses the chosen release and assets.
- **Verification:** `mise run test:install`, isolated Rex/Herdr checks, packaged-version switching; live GitHub-backed installation once assets are actually published.

### U3. Reuse only matching default images

- **Requirements:** R6. Depends on U1.
- **Files:** `packages/cli/src/build-os.ts`, `packages/cli/src/sandbox.ts`, `packages/cli/src/profiles.ts`, image validation and launcher tests, `docs/usage.md`.
- **Approach:** Centralize default image identity and selection across build, launch, scan and check paths. Set each profile's SemVer and fingerprint. Add a bump task. Fail source checks and CI when inputs change without a higher version. Update repository agent instructions. Reuse correct images, build new ones after relevant input changes, and maintain existing lifecycle and custom-image behavior. Audit and check the precise image selected by the launcher.
- **Test scenarios:** Reuse images for the same inputs. A lock, recipe, browser or profile change picks a new image. A CLI-only change does not. Leave custom images alone. Distinguish permission or runtime errors from missing images. Test existing containers after the change.
- **Verification:** Focused tests and `mise run check:image docker`; actual Apple Container launch and lifecycle smoke.

### U4. Back navigation across palettes

- **Requirements:** R7.
- **Files:** `packages/rex/palette.lua`, `packages/rex/smoke.ts`, `packages/herdr/launch/main.js`, existing Herdr lifecycle mods and smoke tests.
- **Approach:** Map existing selection transitions; add Back to the first and later pickers, including confirmation and any text-entry transitions supported by the integration. Preserve selections in existing local state. Reopen the originating main palette reliably rather than triggering an action on another client. Keep destructive/side-effecting operations behind the existing final confirmation semantics.
- **Test scenarios:** Go Back from every launch, start and stop step. Editing a parent resets only choices that depend on it. Cancel at confirmation without a lifecycle change. Reopen Rex in the right client. Return to the Herdr palette. Test navigation from a remote view without adding remote execution.
- **Verification:** `mise run test:smoke:rex` and `mise run test:smoke:herdr`; manual native picker checks on macOS, report any other client coverage limits.

### U5. Make project discovery faster

- **Requirements:** R8, R9.
- **Files:** `packages/cli/src/sandbox.ts`, `packages/rex/palette.lua`, `packages/herdr/launch/main.js`, launcher tests and performance fixtures.
- **Approach:** Measure current discovery and picker time first using matched synthetic and representative local directory trees. Use the shared CLI discovery path for a per-root cache with explicit refresh and current-checkout fast path. Handle abandoned refresh operations and cache-write failure without blocking manual checkout selection. Bound result/picker population as needed without hiding valid checkout selection paths. Preserve skip rules, valid worktree support and checkout validation.
- **Test scenarios:** Check cold results. Warm searches skip tree walks and Git probes. Test separate roots and expiry. Refresh finds additions and removals. Reject bad or missing cached paths when users select them. Keep linked worktrees. Treat submodules and unreadable folders as before.
- **Verification:** Record matched cold, warm and picker-open times in both apps. Aim for a warm list within 500 ms on the fixture. If the cold baseline exceeds 500 ms, aim for a warm time at least 50% lower. Report fixture size, host and cold-path results; don't claim gains from unrelated workloads.

### U6. Release automation, verification and documentation

- **Requirements:** R1, R2, R5; verification of R3–R9. Depends on U1–U5.
- **Files:** `.github/workflows/ci.yml`, `scripts/release-plan.ts`, `scripts/publish-release.sh`, `CHANGELOG.md`, `package.json`, `docs/verification.md`, `docs/reproducibility.md`, `README.md` and installation docs.
- **Approach:** Add PR packaging and native arm64 smoke coverage; verify the artifact manifest before passing exact tested archives to the existing release job. Include matching changelog and checksums with versioned immutable releases. Treat a missing release asset, checksum, failed installation, or mismatched commit as a release failure. Keep scheduled and PR audits, image checks, and all existing lock requirements. Document upgrades, manual install, registration, Back, refresh, first-image build and image identity.
- **Test scenarios:** PR CI packages but does not publish. A bump on main creates the right tag, notes and assets. A retry cannot replace an immutable release or publish a conflicting tag. No bump means no release. The package works without a clone. CI requires audits and image checks before release.
- **Verification:** Release-plan and package tests, workflow lint, full local gates and CI evidence. After an authorized release, verify actual global Mise installation and manual download verification with an isolated install environment.

---

## Verification Contract

- Run `mise install` and `mise run setup` when dependencies or tools change; keep all project locks pinned and review their changes.
- Run `mise run check`, `git diff --check` and `git diff --cached --check` against final changes. Source, types, locks, and live browser audit must pass; a network failure is not a pass.
- Before publishing, run `mise run check ::: audit` and `mise run check:image docker`. Verify all image profiles, actual Chrome page loading and agent separation. Test the installed package through `mise run test:install`, `mise run test:smoke:cli`, `mise run test:smoke:herdr` and `mise run test:smoke:rex`; run `mise run test:smoke` for the release version bump. Preserve unrelated containers and shared development caches.
- Verify fresh locked tool installation in disposable Linux if CI bootstrap or tool-lock changes require it. Report tested architectures honestly. Keep reports under `.artifacts/`; clean up exact task-owned disposable resources.
- Before history changes or publication, apply the privacy gate, configured hooks, required review, and user approval rules in `AGENTS.md`. Watch CI for the exact published commit. Inspect and fix failures within the approved scope. Plan approval does not grant release approval.

---

## Definition of Done

- A verified versioned package builds and launches an actual sandbox without the development checkout; upgrades/downgrades switch CLI and shipped assets together.
- Installation alone does not register either integration. Explicit registration and the documented upgrade/downgrade workflow activate the installed version without manual configuration edits, leaving unrelated commands, configuration, images and sandboxes intact.
- Default images depend on the locked build inputs; custom images and pre-existing sandboxes keep their behavior.
- Back works throughout the commands on both palettes, with no unconfirmed side effects.
- The shared discovery improvement has reproducible timing evidence, manual refresh, and stale-selection validation.
- CI validates the archive and its checksums on PRs, and the release workflow publishes only tested artifacts when explicitly authorized through the normal release process.
- Run all required checks. Before asking to publish, record any blockers and gaps in testing. Leave no old test code, needless abstractions or unrelated changes.
