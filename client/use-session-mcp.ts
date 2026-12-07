import { useAgent, useAgents, useComposer, useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod";
import { parseSessionDisabled, SESSION_DISABLED_KEY, SESSION_TAG_KEY, sessionMcpRpc } from "../shared/session-mcp-contracts.ts";

export type SessionMcpOutput = z.output<typeof sessionMcpRpc.output>;
export type DisplayMode = "exact" | "estimated" | "draft" | "unknownProvider";

type PreviewRead = {
  draftKey: string | null;
  data: SessionMcpOutput | null;
  status: "loading" | "ready" | "error";
};

function createSessionTag() {
  return `sb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isActiveAgentStatus(status: string | undefined) {
  return status === "idle" || status === "running" || status === "error";
}

export function useSessionMcp({ hostId, settingsRevision }: { hostId: string; settingsRevision?: string }) {
  const composer = useComposer();
  const readSessionMcp = useRpc(sessionMcpRpc);

  // SDK 0.18.2 的 composer item 拿不到 agentId，所以写 metadata tag 再通过 useAgents 反查；
  // 将来 SDK 直接提供 agentId 时，只需替换这一段。
  // 不做跨实例去重的原因：SDK 0.18.2 的 toPluginComposer 每次都返回新对象，拿不到「同一个 composer」的稳定身份；
  // 如果按 host + context 共享，会把同一主机上多个不同会话的数据串在一起，因此绝不能那样做。
  // 同一个 composer 的两个实例若在极端并发下都写了 tag，metadata 以后写入的为准，回写后两个实例通过
  // existingTag ?? generatedTag 自动收敛到同一个 tag。
  const existingTag = typeof composer.agent.metadata[SESSION_TAG_KEY] === "string" && composer.agent.metadata[SESSION_TAG_KEY].length > 0
    ? composer.agent.metadata[SESSION_TAG_KEY]
    : undefined;
  const [generatedTag] = useState(createSessionTag);
  const [tagWriteFailed, setTagWriteFailed] = useState(false);
  const writeAttemptedRef = useRef(false);
  const tag = existingTag ?? generatedTag;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (existingTag) {
      setTagWriteFailed(false);
      return;
    }
    if (writeAttemptedRef.current) return;
    writeAttemptedRef.current = true;
    void Promise.resolve(composer.setMetadata({ [SESSION_TAG_KEY]: generatedTag })).then(
      () => {
        if (mountedRef.current) setTagWriteFailed(false);
      },
      () => {
        if (mountedRef.current) setTagWriteFailed(true);
      },
    );
  }, [composer, existingTag, generatedTag]);

  const matches = useAgents({
    hosts: [hostId],
    where: (agent) => agent.metadata[SESSION_TAG_KEY] === tag,
  });
  const matchedRef = matches.length === 1 ? matches[0] : undefined;
  const matchedAgent = useAgent(matchedRef ?? "");
  const agentId = matchedRef?.id;
  const provider = matchedAgent?.provider ?? composer.agent.provider ?? undefined;
  const cwd = matchedAgent?.cwd ?? undefined;
  const agentStatus = matchedAgent?.status;
  const isRunningSession = Boolean(agentId) || composer.context === "agent";
  const awaitingAgentId = composer.context === "agent" && !agentId;

  const hasComposerDisabled = Object.hasOwn(composer.agent.metadata, SESSION_DISABLED_KEY);
  const rawMetadataDisabled = hasComposerDisabled ? composer.agent.metadata[SESSION_DISABLED_KEY] : matchedAgent?.metadata[SESSION_DISABLED_KEY];
  const metadataDisabled = useMemo(() => parseSessionDisabled(rawMetadataDisabled), [rawMetadataDisabled]);
  const metadataDisabledKey = hasComposerDisabled ? metadataDisabled.join(",") : undefined;

  const [pendingDisabled, setPendingDisabled] = useState<string[] | null>(null);
  const [metadataLocked, setMetadataLocked] = useState(false);

  const prevMetadataKeyRef = useRef(metadataDisabledKey);
  useEffect(() => {
    if (prevMetadataKeyRef.current !== metadataDisabledKey) {
      prevMetadataKeyRef.current = metadataDisabledKey;
      setPendingDisabled(null);
    }
  }, [metadataDisabledKey]);

  const draftKey = isRunningSession ? null : JSON.stringify([hostId, composer.context, provider, settingsRevision]);
  const [read, setRead] = useState<PreviewRead | null>(null);
  // Provider 或设置变了，这次渲染就停用旧快照。刷新 effect 会在渲染之后启动。
  const currentRead = read?.draftKey === draftKey ? read : null;

  useEffect(() => {
    setPendingDisabled(null);
    setMetadataLocked(false);
    setRead(null);
  }, [composer.context]);

  useEffect(() => {
    if (agentId) setTagWriteFailed(false);
  }, [agentId]);

  const sessionDisabled = isRunningSession ? metadataDisabled : (pendingDisabled ?? metadataDisabled);
  const hasManualDisabled = !isRunningSession && (pendingDisabled !== null || hasComposerDisabled);
  const sessionDisabledKey = sessionDisabled.join(",");

  const readRef = useRef(readSessionMcp);
  readRef.current = readSessionMcp;
  const requestSeqRef = useRef(0);
  const writeSeqRef = useRef(0);

  const refresh = useCallback(() => {
    const seq = ++requestSeqRef.current;
    if (awaitingAgentId) {
      setRead(null);
      return;
    }
    setRead((previous) => ({
      draftKey,
      data: previous?.draftKey === draftKey ? previous.data : null,
      status: "loading",
    }));
    const disabledList = sessionDisabledKey ? sessionDisabledKey.split(",") : [];
    const input = {
      ...(agentId ? { agentId } : {}),
      ...(provider ? { provider } : {}),
      ...(agentId && cwd ? { cwd } : {}),
      ...(disabledList.length > 0 ? { disabled: disabledList } : {}),
    };
    void Promise.resolve(readRef.current(input)).then(
      (result) => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        setRead({ draftKey, data: result, status: "ready" });
      },
      () => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        setRead((previous) => ({ draftKey, data: previous?.data ?? null, status: "error" }));
      },
    );
  }, [awaitingAgentId, agentId, provider, cwd, draftKey, sessionDisabledKey]);

  const retry = useCallback(() => {
    if (awaitingAgentId && tagWriteFailed && !existingTag) {
      setTagWriteFailed(false);
      void Promise.resolve(composer.setMetadata({ [SESSION_TAG_KEY]: generatedTag })).then(
        () => {
          if (mountedRef.current) setTagWriteFailed(false);
        },
        () => {
          if (mountedRef.current) setTagWriteFailed(true);
        },
      );
      return;
    }
    refresh();
  }, [awaitingAgentId, tagWriteFailed, existingTag, composer, generatedTag, refresh]);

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

  const setSessionDisabled = useCallback(async (nextDisabled: string[]) => {
    if (isRunningSession) return false;
    const cleaned = parseSessionDisabled(nextDisabled);
    const seq = ++writeSeqRef.current;
    setMetadataLocked(false);
    setPendingDisabled(cleaned);
    try {
      await Promise.resolve(composer.setMetadata({ [SESSION_DISABLED_KEY]: cleaned }));
      return true;
    } catch {
      if (mountedRef.current && writeSeqRef.current === seq) {
        setPendingDisabled(null);
        setMetadataLocked(true);
      }
      return false;
    }
  }, [composer, isRunningSession]);

  const clearMetadataLocked = useCallback(() => {
    setMetadataLocked(false);
  }, []);

  return {
    data: awaitingAgentId ? null : currentRead?.data ?? null,
    loading: awaitingAgentId ? !(tagWriteFailed && !existingTag) : !currentRead || currentRead.status === "loading",
    error: awaitingAgentId ? tagWriteFailed && !existingTag : currentRead?.status === "error",
    refresh,
    retry,
    provider,
    isRunningSession,
    sessionDisabled,
    hasManualDisabled,
    metadataLocked,
    setSessionDisabled,
    clearMetadataLocked,
  };
}
