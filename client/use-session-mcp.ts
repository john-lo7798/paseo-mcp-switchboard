import { useAgent, useAgents, useComposer, useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { sessionMcpRpc } from "../shared/session-mcp-contracts.ts";

export type SessionMcpOutput = z.output<typeof sessionMcpRpc.output>;
export type DisplayMode = "exact" | "estimated" | "draft" | "unknownProvider";

const TAG_KEY = "mcpSwitchboardTag";

function createSessionTag() {
  return `sb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isActiveAgentStatus(status: string | undefined) {
  return status === "idle" || status === "running" || status === "error";
}

export function useSessionMcp({ hostId }: { hostId: string }) {
  const composer = useComposer();
  const readSessionMcp = useRpc(sessionMcpRpc);

  // SDK 0.18.2 的 composer item 拿不到 agentId，所以写 metadata tag 再通过 useAgents 反查；
  // 将来 SDK 直接提供 agentId 时，只需替换这一段。
  // 不做跨实例去重的原因：SDK 0.18.2 的 toPluginComposer 每次都返回新对象，拿不到「同一个 composer」的稳定身份；
  // 如果按 host + context 共享，会把同一主机上多个不同会话的数据串在一起，因此绝不能那样做。
  // 同一个 composer 的两个实例若在极端并发下都写了 tag，metadata 以后写入的为准，回写后两个实例通过
  // existingTag ?? generatedTag 自动收敛到同一个 tag。
  const existingTag = typeof composer.agent.metadata[TAG_KEY] === "string" && composer.agent.metadata[TAG_KEY].length > 0
    ? composer.agent.metadata[TAG_KEY]
    : undefined;
  const [generatedTag] = useState(createSessionTag);
  const writeAttemptedRef = useRef(false);
  const tag = existingTag ?? generatedTag;

  useEffect(() => {
    if (existingTag || writeAttemptedRef.current) return;
    writeAttemptedRef.current = true;
    void Promise.resolve(composer.setMetadata({ [TAG_KEY]: generatedTag })).catch(() => {});
  }, [composer, existingTag, generatedTag]);

  const matches = useAgents({
    hosts: [hostId],
    where: (agent) => agent.metadata[TAG_KEY] === tag,
  });
  const matchedRef = matches.length === 1 ? matches[0] : undefined;
  const matchedAgent = useAgent(matchedRef ?? "");
  const agentId = matchedRef?.id;
  const provider = matchedAgent?.provider ?? composer.agent.provider ?? undefined;
  const cwd = matchedAgent?.cwd ?? undefined;
  const agentStatus = matchedAgent?.status;

  const [data, setData] = useState<SessionMcpOutput | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const readRef = useRef(readSessionMcp);
  readRef.current = readSessionMcp;
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback(() => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(false);
    const input = agentId
      ? { agentId, ...(provider ? { provider } : {}), ...(cwd ? { cwd } : {}) }
      : provider ? { provider } : {};
    void Promise.resolve(readRef.current(input)).then(
      (result) => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        setData(result);
        setLoading(false);
      },
      () => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        setError(true);
        setLoading(false);
      },
    );
  }, [agentId, provider, cwd]);

  useEffect(() => {
    refresh();
  }, [hostId, refresh]);

  // 同一个会话重启（refresh/resume）时 agentId/provider/cwd 不变，但 status 会从 initializing/closed 回到活跃状态。
  const prevStatusRef = useRef<{ agentId?: string; status?: string }>({});
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = { agentId, status: agentStatus };
    if (!agentId || prev.agentId !== agentId || !agentStatus) return;
    const wasStartingOrClosed = prev.status === "initializing" || prev.status === "closed";
    if (wasStartingOrClosed && isActiveAgentStatus(agentStatus)) {
      refresh();
    }
  }, [agentId, agentStatus, refresh]);

  const isRunningSession = Boolean(agentId) || composer.context === "agent";

  return { data, loading, error, refresh, provider, isRunningSession };
}
