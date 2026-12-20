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

Trace the original component tree, event handlers, state transitions, CSS,
tokens and adjacent tests. Copy the original implementations and necessary
dependencies, keeping their names and composition where possible. Extract or
inject only the interfaces required to substitute Plumb's navigation, storage
or native services. Replace the previous implementation at its normal entry
point and remove any competing implementation of the same flow.

Use the [editor entry point](../../../src/lib/editor/kakdela-editor/index.ts)
and the [platform adapter](../../../src/platform.ts). Keep the copied UI and
client algorithms independent of IPC, and native operations behind their
existing typed adapter. Record the exact source and destination paths and
justify each deviation with its technical dependency or an approved product
adaptation. Follow the [dependency review](../../../docs/dependency-licenses.md)
if a port changes the dependency graph.

Use the documented local/desktop adaptations where the reference assumes an
account, web navigation or a cloud service. Surface an unresolved difference
as a specific product decision and continue verified work within scope. If
only the migration map and Plumb are available, report which behavior could
be verified and which parity claims still need the reference.

Bring over the applicable original regression assertions. Adapt fixtures,
selectors and infrastructure without dropping behavior under test. Document
inapplicable server tests and cover the corresponding local boundaries where
they exist. Use screenshots and the two running apps to verify the implemented
source. Include focus return, keyboard behavior, themes, compact windows and
both languages when they affect the flow. Use
[plumb-verify](../plumb-verify/SKILL.md) to select automated and native checks.
