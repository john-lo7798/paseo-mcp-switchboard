import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const agentConfigIdentity = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
});

const agentConfigSummary = z.discriminatedUnion("matchable", [
  agentConfigIdentity.extend({ matchable: z.literal(true) }),
  agentConfigIdentity.extend({ matchable: z.literal(false), reason: z.enum(["noSystemPrompt", "ambiguous"]) }),
]);
export type AgentConfigSummary = z.infer<typeof agentConfigSummary>;

export const listAgentConfigsRpc = defineRpc({
  name: "switchboard.agent-configs.list",
  input: z.object({}),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), agentConfigs: z.array(agentConfigSummary) }),
    z.object({ status: z.literal("error"), error: z.literal("agentConfigsUnavailable") }),
  ]),
});
