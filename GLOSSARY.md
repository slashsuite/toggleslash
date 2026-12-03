# Glossary

The domain language of ToggleSlash: one word per idea, so issues, docs and code say the same thing. Each term is
defined once; a word under _Avoid_ is the one to replace when the text around it is next touched. A new or changed
term goes here.

## ToggleSlash

**Flag**:
A named switch with typed variations, evaluated per context.
_Avoid_: toggle, feature flag

**Variation**:
One of a flag's possible values.

**Environment**:
The place that holds each flag's settings, segments and SDK keys within a project.

**Ruleset**:
Everything an SDK loads for one environment, named by its hash.

**Context**:
The subject a flag is evaluated for, keyed by its context kind.
_Avoid_: user (for the subject)

**Context kind**:
The type of a context, such as user.

**Target**:
A list of context keys served one variation.

**Rule**:
A list of clauses and the variation it serves.

**Clause**:
One attribute test within a rule.

**Segment**:
A reusable set of contexts within an environment.
_Avoid_: audience

**Prerequisite**:
Another flag that must serve a set variation first.

**Rollout**:
A weighted split of variations.

**Fallthrough**:
What a flag serves when it is on and nothing matched.

**Off variation**:
What a flag serves when it is off.

**Audit trail**:
The log of every admin write.
_Avoid_: audit log
