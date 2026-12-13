import { BulletItem, BulletList, MetaList, Stack, Text } from "@hackcove/ui-react";
import { describeClause, describeServe, variationLabel } from "#/targeting/describe";
import { keysByContent } from "#/targeting/list";
import type { Config } from "#/targeting/model";

interface Props {
  config: Config;
  /** Each variation's JSON, by index. */
  variations: string[];
  /** `past` for a ruleset that was served (`was on`), `now` for the flag as it is. */
  tense: "past" | "now";
}

/** One environment's targeting as read-only text: what a person who cannot edit it, or a past ruleset, shows. */
export function ConfigSummary({ config, variations, tense }: Props) {
  const was = tense === "past" ? "was" : "is";
  const served = tense === "past" ? "served" : "serves";
  // These rows have no ids, and two can be equal, so each is keyed by what it says (one list, one key space).
  const preKeys = keysByContent(config.prerequisites, (p) => `pre:${JSON.stringify(p)}`);
  const targetKeys = keysByContent(config.targets, (t) => `target:${JSON.stringify(t)}`);
  const ruleKeys = keysByContent(config.rules, (r) => `rule:${JSON.stringify(r)}`);
  return (
    <Stack gap="xs">
      <Text>
        Variations: {variations.map((v, i) => `${i} = ${v}`).join(", ") || "none"}.{" "}
        {config.on
          ? `Targeting ${was} on.`
          : `Targeting ${was} off, so it ${served} ${
              config.offVariation === null
                ? "no variation"
                : variationLabel(config.offVariation, variations)
            }.`}
      </Text>
      <BulletList>
        {config.prerequisites.map((p, i) => (
          <BulletItem key={preKeys[i]}>
            Prerequisite: {p.flagKey} must serve variation {p.variation}
          </BulletItem>
        ))}
        {config.targets.map((t, i) => (
          <BulletItem key={targetKeys[i]}>
            Targets
            {t.contextKind === undefined || t.contextKind === "user"
              ? ""
              : ` (${t.contextKind})`}:{" "}
            {t.contextKeys.join(", ") || "no contexts"} get{" "}
            {variationLabel(t.variation, variations)}
          </BulletItem>
        ))}
        {config.rules.map((rule, i) => (
          <BulletItem key={ruleKeys[i]}>
            Rule {i + 1}: {rule.clauses.map(describeClause).join(" and ") || "always"} →{" "}
            {describeServe(rule.serve, variations)}
          </BulletItem>
        ))}
        <BulletItem>Otherwise: {describeServe(config.fallthrough, variations)}</BulletItem>
      </BulletList>
      <MetaList>
        <span>Version {config.version}</span>
      </MetaList>
    </Stack>
  );
}
