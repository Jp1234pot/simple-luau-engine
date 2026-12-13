# Dependency Security Audit

**Audit date:** 2026-12-13  
**Repository revision audited:** `6fa3efaab38a1a54a325f3866ac0534d1b9f1a30`  
**Environment:** Node.js 22.23.5, npm 10.9.9  
**Lockfile:** npm lockfile version 3

## Result

The full dependency tree contains six npm audit findings:

| Severity | Count |
|---|---:|
| Critical | 2 |
| High | 1 |
| Moderate | 3 |
| Low | 0 |
| **Total** | **6** |

The separate production-only command, `npm audit --omit=dev`, reported **zero vulnerabilities**.

Every vulnerable installation path reported by the full audit maps to a lockfile entry marked `dev: true`. The affected packages are therefore development-tool dependencies in this lockfile, not production dependencies.

This result is scoped to the dependency graph and lockfile audited on the revision above. It does not establish that every development environment or every use of the tools is risk-free.

## Findings

| Package | Severity | Installed version | Advisory |
|---|---|---:|---|
| `vitest` | Critical | 2.1.9 | [GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp), [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9) |
| `tinypool` | Critical | 1.1.1 | [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3), [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) |
| `vite` (Vitest/Vite-node nested copies) | High | 5.4.21 | [GHSA-4w7w-66w2-5vf9](https://github.com/advisories/GHSA-4w7w-66w2-5vf9), [GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3), [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv), [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw), [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm), [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw), [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22), [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff) |
| `@vitest/mocker` | Moderate | 2.1.9 | [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9), [GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8) |
| `esbuild` (nested copies) | Moderate | 0.21.5 | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| `vite-node` | Moderate | 2.1.9 | Transitive finding through vulnerable nested Vite |

The root Vite installation was 6.4.6. The high-severity Vite finding in the report referred to nested Vite 5.4.21 installations under `vite-node` and `vitest`, not the root Vite installation.

## Risk interpretation

- The production-only audit is clean for this lockfile.
- The findings affect the development/test toolchain. They can still matter when running a vulnerable development server, test UI, or test process in an environment where untrusted users or inputs can reach it.
- Development-only does not mean harmless. Keep development servers bound to trusted interfaces and do not run tests against untrusted project content without isolation.
- The audit's suggested remediation was Vitest 5.1.2, a major-version upgrade from the installed Vitest 2.1.9. It must not be applied as an unverified lockfile-only override.

## Remediation decision

This PR records the verified exposure and its scope without changing dependency versions. The dependency upgrade is intentionally deferred to a separate, dedicated change so that a major Vitest migration can be tested independently.

Before treating the findings as resolved, a follow-up dependency-upgrade PR should:

1. Upgrade Vitest to a release outside the reported affected ranges and align its Vite/Vite-node/Tinypool dependency graph.
2. Regenerate `package-lock.json` through npm, not by hand.
3. Run `npm ci`, `npm audit`, `npm audit --omit=dev`, `npx tsc --noEmit`, `npm test`, and `npm run build`.
4. Confirm that the full audit has no unresolved high or critical findings and that production audit remains clean.

Until then, the six findings remain open for the development toolchain. This report is documentation of the audit result, not a claim that the vulnerabilities have been fixed.

## Reproducibility

The audit was run by GitHub Actions workflow [Dependency audit #1](https://github.com/Jp1234pot/simple-luau-engine/actions/runs/49077874296). The workflow uploaded the full and production-only npm audit JSON reports as the `npm-audit-reports` artifact.
