import type { AgentInfo } from "./protocol";

/**
 * "v0.5.7 (build number: 172)".
 *
 * The version is a decision, the build number is a fact about the checkout, and
 * two packages of the same version are otherwise indistinguishable — which is
 * the one question a user asks when something is wrong. The words are spelled
 * out because "(build: 172)" reads as a field label nobody defined.
 */
export function versionLabel(info: Pick<AgentInfo, "version" | "build"> | null | undefined): string {
  const version = `v${info?.version ?? "—"}`;
  return info?.build === undefined ? version : `${version} (build number: ${info.build})`;
}
