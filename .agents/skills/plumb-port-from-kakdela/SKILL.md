---
name: plumb-port-from-kakdela
description: Port an existing KakDela feature, interface, or user flow to Plumb, or check a Plumb implementation for parity with KakDela.
---

# Port an existing KakDela flow to Plumb

Use the [migration map](../../../docs/migration.md) and the scope of the product
task to find the reference flow. Inspect the reference implementation and nearby
tests in a read-only checkout. Note the reference revision and the relevant
behavior, including entry points, state transitions, keyboard actions, and
failure or empty states. Use approved designs or the accompanying product
contract to resolve details when available.

Find the corresponding Plumb feature, shared primitives, styles and adapter
before choosing how to implement the change. Preserve the existing interaction
and reuse local components or extend their variants when needed. Use the
[editor entry point](../../../src/lib/editor/kakdela-editor/index.ts) for
editor integration and the [platform adapter](../../../src/platform.ts) for
native operations. Keep shell, editor and persistence responsibilities with
their existing owners.

Use the documented local/desktop adaptations where the reference assumes an
account, web navigation or a cloud service. Surface an unresolved difference
as a specific product decision and continue verified work within scope. If
only the migration map and Plumb are available, report which behavior could
be verified and which parity claims still need the reference.

Check the full changed workflow against the reference and the approved
adaptations using synthetic data. Include focus return, keyboard behavior,
themes, compact windows and both UI languages when the affected controls or
layout depend on them. Use [plumb-verify](../plumb-verify/SKILL.md) to select
automated and native checks.
