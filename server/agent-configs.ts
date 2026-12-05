import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { z } from "zod";
import { agentConfigIdentity, type AgentConfigSummary } from "../shared/agent-config-contracts.ts";
import type { SessionProfileSource } from "../shared/session-mcp-contracts.ts";
import type { Profile, SwitchboardValues } from "../shared/switchboard.ts";
import { within } from "./oauth-runtime.ts";

const agentConfig = agentConfigIdentity.extend({ systemPrompt: z.string().optional() });
const configResponse = z.object({ config: z.object({ agentProfiles: z.array(agentConfig).optional() }) });
type AgentConfig = z.infer<typeof agentConfig>;
type CreateConfig = PluginHookPayload<"agent.create.before">["request"]["config"];

export async function readAgentConfigs(paseo: PluginHandlerContext["paseo"]): Promise<AgentConfig[] | undefined> {
  try {
    const raw = await within(paseo.config.get(), 2_000);
    return configResponse.parse(raw).config.agentProfiles ?? [];
  } catch {
    // The host response and its errors may contain credentials.
    return undefined;
  }
}

function findUniqueAgentConfig(configs: AgentConfig[], provider: string, systemPrompt: string): AgentConfig | undefined {
  const matches = configs.filter((candidate) => candidate.provider === provider && candidate.systemPrompt?.trim()
    && systemPrompt.startsWith(candidate.systemPrompt));
  return matches.length === 1 ? matches[0] : undefined;
}

export function describeAgentConfigs(configs: AgentConfig[]): AgentConfigSummary[] {
  return configs.map((config) => {
    const { id, name, provider, systemPrompt } = config;
    if (!systemPrompt?.trim()) return { id, name, provider, matchable: false, reason: "noSystemPrompt" };
    return findUniqueAgentConfig(configs, provider, systemPrompt)
      ? { id, name, provider, matchable: true }
      : { id, name, provider, matchable: false, reason: "ambiguous" };
  });
}

export async function autoProfile(
  config: CreateConfig, values: SwitchboardValues, paseo: PluginHandlerContext["paseo"],
): Promise<{ profile: Profile; source: SessionProfileSource } | undefined> {
  const { provider, systemPrompt } = config;
  if (systemPrompt && Object.keys(values.agentConfigBindings).length) {
    const configs = await readAgentConfigs(paseo);
    const match = configs && findUniqueAgentConfig(configs, provider, systemPrompt);
    if (match) {
      const profile = values.profiles.find(({ id }) => id === values.agentConfigBindings[match.id]);
      if (profile) return { profile, source: { kind: "agentConfig", agentConfigName: match.name, profileName: profile.name } };
    }
  }
  const providerDefault = Object.entries(values.providerProfileDefaults).find(([id]) => id === provider)?.[1];
  const profile = values.profiles.find(({ id }) => id === providerDefault);
  if (profile) return { profile, source: { kind: "providerDefault", profileName: profile.name } };
}
