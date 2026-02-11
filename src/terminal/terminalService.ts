import type { PermissionAuditLogger } from '@/permissions/engine';
import type { PermissionGateway, PermissionContextStore } from '@/permissions/system';
import type { PermissionTarget, CapabilityId } from '@/permissions/domain';
import type { StreamingOutputHandler } from '@/assistant/types';
import type { WorkspaceIndex } from '@/workspace/domain';

export type TerminalExecutionStatus = 'success' | 'failed' | 'cancelled' | 'denied';

export interface TerminalExecutionRequest {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  allowLongRunning?: boolean;
  runnerId?: string;
  executionId?: string;
  executionChainId?: string;
  parentExecutionId?: string;
  depth?: number;
  signal?: AbortSignal;
  stream?: StreamingOutputHandler;
}

export interface TerminalExecutionResult {
  executionId: string;
  executionChainId?: string;
  status: TerminalExecutionStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  reason?: string;
  metadata: TerminalExecutionMetadata;
}

export interface TerminalExecutionMetadata {
  command: string;
  args: string[];
  cwd: string;
  runnerId: string | null;
  indexVersion: number | null;
  indexStatus: string | null;
  driftStatus: string | null;
  snapshotId: string | null;
}

export interface TerminalProcessRunRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
}

export interface TerminalProcessRunResult {
  status: TerminalExecutionStatus;
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
  reason?: string;
}

export interface TerminalProcessRunner {
  run: (request: TerminalProcessRunRequest) => Promise<TerminalProcessRunResult>;
}

export interface RunnerExecutionCapabilities {
  supportsCancellation: boolean;
  supportsStreaming: boolean;
  supportsLifecycleHooks: boolean;
}

export interface RunnerSafetyProperties {
  sandboxCompatible: boolean;
  enforcesCwdRestriction: boolean;
  enforcesEnvRestrictions: boolean;
  rejectsShellExecution: boolean;
}

export interface RunnerLifecycleHooks {
  onStart: (payload: RunnerLifecyclePayload) => void;
  onStop: (payload: RunnerLifecyclePayload) => void;
  onError: (payload: RunnerLifecyclePayload) => void;
}

export interface RunnerLifecyclePayload {
  runnerId: string;
  executionId: string;
  executionChainId?: string;
  command: string;
  cwd: string;
  startedAt: string;
  endedAt?: string;
  status?: TerminalExecutionStatus;
  reason?: string;
}

export interface TrustedRunnerRegistration {
  id: string;
  runner: TerminalProcessRunner;
  capabilities: RunnerExecutionCapabilities;
  safety: RunnerSafetyProperties;
  lifecycleHooks: RunnerLifecycleHooks;
  metadata?: Record<string, string>;
}

export interface TrustedRunnerRecord extends TrustedRunnerRegistration {
  registeredAt: string;
}

export type RunnerAuditEventType =
  | 'runner_registered'
  | 'runner_selected'
  | 'execution_started'
  | 'execution_stopped'
  | 'execution_failed'
  | 'override_attempt';

export interface RunnerAuditEvent {
  type: RunnerAuditEventType;
  runnerId: string;
  executionId?: string;
  executionChainId?: string;
  timestamp: string;
  reason?: string;
  metadata?: Record<string, string>;
}

export interface RunnerAuditLogger {
  record: (event: RunnerAuditEvent) => void;
  list: () => RunnerAuditEvent[];
  subscribe: (listener: (event: RunnerAuditEvent) => void) => () => void;
}

export interface TerminalExecutionConfig {
  allowedCommands?: string[];
  allowedEnvKeys?: string[];
  allowedEnvPrefixes?: string[];
  maxArgs?: number;
  maxArgLength?: number;
  maxCommandLength?: number;
  maxOutputBytes?: number;
  maxChunkBytes?: number;
  maxConcurrent?: number;
  maxDepth?: number;
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  longRunningTimeoutMs?: number;
}

const defaultAllowedCommands = [
  'npm',
  'pnpm',
  'yarn',
  'node',
  'npx',
  'git',
  'tsc',
  'eslint',
  'vitest',
  'vite',
];

const defaultEnvKeys = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'NODE_ENV',
  'TERM',
  'COMSPEC',
  'ComSpec',
];

const defaultEnvPrefixes = ['npm_', 'NODE_', 'VITE_'];

const injectionPattern = /[;&|`<>]|\$\(|\r|\n/;

class InMemoryRunnerAuditLogger implements RunnerAuditLogger {
  private events: RunnerAuditEvent[] = [];
  private listeners = new Set<(event: RunnerAuditEvent) => void>();

  record(event: RunnerAuditEvent) {
    this.events.push(event);
    this.listeners.forEach((listener) => listener(event));
  }

  list() {
    return [...this.events];
  }

  subscribe(listener: (event: RunnerAuditEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

class TrustedRunnerRegistry {
  private runners = new Map<string, TrustedRunnerRecord>();
  private sealed = false;

  register(registration: TrustedRunnerRegistration) {
    if (this.sealed) {
      return { ok: false, reason: 'registry_sealed' };
    }
    if (!registration.id?.trim()) {
      return { ok: false, reason: 'missing_runner_id' };
    }
    if (this.runners.has(registration.id)) {
      return { ok: false, reason: 'duplicate_runner_id' };
    }
    const validation = validateRunnerRegistration(registration);
    if (!validation.ok) return validation;
    this.runners.set(registration.id, { ...registration, registeredAt: new Date().toISOString() });
    return { ok: true, reason: '' };
  }

  get(id: string) {
    return this.runners.get(id) ?? null;
  }

  list() {
    return Array.from(this.runners.values());
  }

  seal() {
    this.sealed = true;
  }

  isSealed() {
    return this.sealed;
  }
}

class OutputBuffer {
  private stdout = '';
  private stderr = '';
  private maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  append(channel: 'stdout' | 'stderr', chunk: string) {
    if (!chunk) return;
    if (channel === 'stdout') {
      this.stdout = this.trimBuffer(this.stdout + chunk);
      return;
    }
    this.stderr = this.trimBuffer(this.stderr + chunk);
  }

  getStdout() {
    return this.stdout;
  }

  getStderr() {
    return this.stderr;
  }

  private trimBuffer(value: string) {
    if (value.length <= this.maxBytes) return value;
    return value.slice(value.length - this.maxBytes);
  }
}

class DisabledTerminalRunner implements TerminalProcessRunner {
  async run(): Promise<TerminalProcessRunResult> {
    return {
      status: 'failed',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'runner_unavailable',
    };
  }
}

export class TerminalExecutionService {
  private permissionGateway: PermissionGateway;
  private permissionContext: PermissionContextStore;
  private auditLogger: PermissionAuditLogger;
  private runnerRegistry: TrustedRunnerRegistry;
  private runnerAuditLogger: RunnerAuditLogger;
  private config: Required<TerminalExecutionConfig>;
  private activeExecutions = new Map<string, { abort: AbortController; startedAt: number }>();
  private getWorkspaceRoot: () => string | null;
  private getWorkspaceIndex: () => WorkspaceIndex | null;
  private defaultRunnerId: string;

  constructor(options: {
    permissionGateway: PermissionGateway;
    permissionContext: PermissionContextStore;
    auditLogger: PermissionAuditLogger;
    getWorkspaceRoot: () => string | null;
    getWorkspaceIndex: () => WorkspaceIndex | null;
    initialRunners?: TrustedRunnerRegistration[];
    config?: TerminalExecutionConfig;
  }) {
    this.permissionGateway = options.permissionGateway;
    this.permissionContext = options.permissionContext;
    this.auditLogger = options.auditLogger;
    this.runnerRegistry = new TrustedRunnerRegistry();
    this.runnerAuditLogger = new InMemoryRunnerAuditLogger();
    this.getWorkspaceRoot = options.getWorkspaceRoot;
    this.getWorkspaceIndex = options.getWorkspaceIndex;
    this.config = {
      allowedCommands: options.config?.allowedCommands ?? defaultAllowedCommands,
      allowedEnvKeys: options.config?.allowedEnvKeys ?? defaultEnvKeys,
      allowedEnvPrefixes: options.config?.allowedEnvPrefixes ?? defaultEnvPrefixes,
      maxArgs: options.config?.maxArgs ?? 40,
      maxArgLength: options.config?.maxArgLength ?? 200,
      maxCommandLength: options.config?.maxCommandLength ?? 80,
      maxOutputBytes: options.config?.maxOutputBytes ?? 40000,
      maxChunkBytes: options.config?.maxChunkBytes ?? 4000,
      maxConcurrent: options.config?.maxConcurrent ?? 2,
      maxDepth: options.config?.maxDepth ?? 3,
      defaultTimeoutMs: options.config?.defaultTimeoutMs ?? 30000,
      maxTimeoutMs: options.config?.maxTimeoutMs ?? 120000,
      longRunningTimeoutMs: options.config?.longRunningTimeoutMs ?? 300000,
    };
    const initial = options.initialRunners ?? [buildDisabledRunnerRegistration()];
    initial.forEach((registration) => {
      const result = this.registerRunner(registration);
      if (result.ok) return;
      this.runnerAuditLogger.record({
        type: 'override_attempt',
        runnerId: registration.id,
        timestamp: new Date().toISOString(),
        reason: result.reason,
      });
    });
    const firstRunner = this.runnerRegistry.list()[0];
    this.defaultRunnerId = firstRunner?.id ?? 'disabled';
  }

  async execute(request: TerminalExecutionRequest): Promise<TerminalExecutionResult> {
    const executionId = request.executionId ?? createId();
    const executionChainId = request.executionChainId ?? this.permissionContext.getContext()?.executionChainId;
    const startedAt = new Date();
    const outputBuffer = new OutputBuffer(this.config.maxOutputBytes);
    const depth = request.depth ?? 0;

    if (depth > this.config.maxDepth) {
      return this.deniedResult(request, executionId, executionChainId, startedAt, 'max_depth_exceeded');
    }

    if (this.activeExecutions.size >= this.config.maxConcurrent) {
      return this.deniedResult(request, executionId, executionChainId, startedAt, 'concurrency_limit');
    }

    const permissionTarget: PermissionTarget = { type: 'terminal', name: request.command };
    const decision = this.permissionGateway.authorizeOperation('EXECUTE_TERMINAL', permissionTarget);
    if (!decision.granted) {
      this.emitAudit('denied', decision.reason ?? 'permission_denied', request, decision);
      return this.deniedResult(request, executionId, executionChainId, startedAt, decision.reason ?? 'permission_denied');
    }

    const validation = this.validateRequest(request);
    if (!validation.ok) {
      this.emitAudit('denied', validation.reason, request, decision);
      return this.deniedResult(request, executionId, executionChainId, startedAt, validation.reason);
    }

    const root = this.getWorkspaceRoot();
    if (!root) {
      this.emitAudit('denied', 'workspace_root_missing', request, decision);
      return this.deniedResult(request, executionId, executionChainId, startedAt, 'workspace_root_missing');
    }

    const cwd = this.resolveWorkingDirectory(root, request.cwd);
    if (!cwd) {
      this.emitAudit('denied', 'cwd_outside_root', request, decision);
      return this.deniedResult(request, executionId, executionChainId, startedAt, 'cwd_outside_root');
    }

    const env = this.sanitizeEnv(request.env ?? {});
    const command = request.command.trim();
    const args = (request.args ?? []).map((entry) => entry.trim()).filter(Boolean);
    const runnerId = request.runnerId ?? this.defaultRunnerId;
    const runnerRecord = this.runnerRegistry.get(runnerId);
    if (!runnerRecord) {
      this.runnerAuditLogger.record({
        type: 'override_attempt',
        runnerId,
        executionId,
        executionChainId,
        timestamp: new Date().toISOString(),
        reason: 'unregistered_runner',
      });
      return this.deniedResult(request, executionId, executionChainId, startedAt, 'unregistered_runner');
    }
    if (!this.runnerRegistry.isSealed()) {
      this.runnerRegistry.seal();
    }
    this.runnerAuditLogger.record({
      type: 'runner_selected',
      runnerId,
      executionId,
      executionChainId,
      timestamp: new Date().toISOString(),
      metadata: runnerRecord.metadata,
    });

    const abortController = new AbortController();
    const cleanup = () => {
      this.activeExecutions.delete(executionId);
    };
    const composedSignal = this.composeSignals(abortController.signal, request.signal);
    const timeout = this.resolveTimeout(request.timeoutMs, request.allowLongRunning);
    const timeoutId = setTimeout(() => abortController.abort(), timeout);

    this.activeExecutions.set(executionId, { abort: abortController, startedAt: startedAt.getTime() });

    if (request.stream) {
      request.stream.onEvent({
        type: 'status',
        executionId,
        executionChainId: executionChainId ?? '',
        payload: { state: 'STREAMING', channel: 'status', message: 'started' },
      });
    }

    const onStdout = (chunk: string) => {
      const payload = this.chunkOutput(chunk);
      payload.forEach((segment) => {
        outputBuffer.append('stdout', segment);
        request.stream?.onEvent({
          type: 'status',
          executionId,
          executionChainId: executionChainId ?? '',
          payload: { state: 'STREAMING', channel: 'stdout', text: segment },
        });
      });
    };

    const onStderr = (chunk: string) => {
      const payload = this.chunkOutput(chunk);
      payload.forEach((segment) => {
        outputBuffer.append('stderr', segment);
        request.stream?.onEvent({
          type: 'status',
          executionId,
          executionChainId: executionChainId ?? '',
          payload: { state: 'STREAMING', channel: 'stderr', text: segment },
        });
      });
    };

    let result: TerminalProcessRunResult;
    try {
      this.runnerAuditLogger.record({
        type: 'execution_started',
        runnerId,
        executionId,
        executionChainId,
        timestamp: new Date().toISOString(),
      });
      runnerRecord.lifecycleHooks.onStart({
        runnerId,
        executionId,
        executionChainId,
        command,
        cwd,
        startedAt: startedAt.toISOString(),
      });
      result = await runnerRecord.runner.run({
        command,
        args,
        cwd,
        env,
        signal: composedSignal,
        onStdout,
        onStderr,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'terminal_execution_failed';
      runnerRecord.lifecycleHooks.onError({
        runnerId,
        executionId,
        executionChainId,
        command,
        cwd,
        startedAt: startedAt.toISOString(),
        status: 'failed',
        reason,
      });
      result = {
        status: request.signal?.aborted ? 'cancelled' : 'failed',
        exitCode: null,
        stdout: outputBuffer.getStdout(),
        stderr: outputBuffer.getStderr(),
        reason,
      };
    } finally {
      clearTimeout(timeoutId);
      cleanup();
    }

    const endedAt = new Date();
    const status = composedSignal.aborted ? 'cancelled' : result.status;
    runnerRecord.lifecycleHooks.onStop({
      runnerId,
      executionId,
      executionChainId,
      command,
      cwd,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      status,
      reason: result.reason,
    });
    const metadata = this.buildMetadata(command, args, cwd, runnerId);
    const stdout = result.stdout ?? outputBuffer.getStdout();
    const stderr = result.stderr ?? outputBuffer.getStderr();
    const executionResult: TerminalExecutionResult = {
      executionId,
      executionChainId,
      status,
      exitCode: result.exitCode,
      stdout,
      stderr,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - startedAt.getTime(),
      reason: result.reason,
      metadata,
    };

    this.emitAudit(status === 'success' ? 'granted' : 'denied', result.reason, request, decision);
    this.runnerAuditLogger.record({
      type: status === 'success' ? 'execution_stopped' : 'execution_failed',
      runnerId,
      executionId,
      executionChainId,
      timestamp: new Date().toISOString(),
      reason: result.reason,
    });

    request.stream?.onEvent({
      type: 'status',
      executionId,
      executionChainId: executionChainId ?? '',
      payload: { state: status === 'success' ? 'COMPLETED' : status === 'cancelled' ? 'CANCELLED' : 'FAILED' },
    });

    return executionResult;
  }

  cancel(executionId: string) {
    const entry = this.activeExecutions.get(executionId);
    if (!entry) return false;
    entry.abort.abort();
    return true;
  }

  listRunnerAuditEvents() {
    return this.runnerAuditLogger.list();
  }

  subscribeRunnerAudit(listener: (event: RunnerAuditEvent) => void) {
    return this.runnerAuditLogger.subscribe(listener);
  }

  private registerRunner(registration: TrustedRunnerRegistration) {
    if (this.activeExecutions.size > 0) {
      return { ok: false, reason: 'registry_locked' };
    }
    const result = this.runnerRegistry.register(registration);
    if (result.ok) {
      this.runnerAuditLogger.record({
        type: 'runner_registered',
        runnerId: registration.id,
        timestamp: new Date().toISOString(),
        metadata: registration.metadata,
      });
    }
    return result;
  }

  private deniedResult(
    request: TerminalExecutionRequest,
    executionId: string,
    executionChainId: string | undefined,
    startedAt: Date,
    reason: string,
  ): TerminalExecutionResult {
    const endedAt = new Date();
    return {
      executionId,
      executionChainId,
      status: 'denied',
      exitCode: null,
      stdout: '',
      stderr: '',
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - startedAt.getTime(),
      reason,
      metadata: this.buildMetadata(request.command, request.args ?? [], this.getWorkspaceRoot() ?? '', request.runnerId),
    };
  }

  private validateRequest(request: TerminalExecutionRequest) {
    const command = request.command?.trim();
    if (!command) return { ok: false, reason: 'missing_command' };
    if (command.length > this.config.maxCommandLength) return { ok: false, reason: 'command_too_long' };
    if (command.includes('/') || command.includes('\\')) return { ok: false, reason: 'command_path_not_allowed' };
    if (injectionPattern.test(command)) return { ok: false, reason: 'command_injection_detected' };
    if (!this.config.allowedCommands.includes(command)) return { ok: false, reason: 'command_not_whitelisted' };
    const args = request.args ?? [];
    if (args.length > this.config.maxArgs) return { ok: false, reason: 'too_many_args' };
    for (const arg of args) {
      if (arg.length > this.config.maxArgLength) return { ok: false, reason: 'arg_too_long' };
      if (injectionPattern.test(arg)) return { ok: false, reason: 'arg_injection_detected' };
    }
    return { ok: true, reason: '' };
  }

  private resolveWorkingDirectory(root: string, cwd?: string) {
    const normalizedRoot = normalizePath(root);
    if (!cwd) return normalizedRoot;
    const normalizedCwd = normalizePath(cwd);
    if (isAbsolutePath(normalizedCwd)) {
      return isPathWithinRoot(normalizedCwd, normalizedRoot) ? normalizedCwd : null;
    }
    const combined = normalizePath(`${normalizedRoot}/${normalizedCwd}`);
    return isPathWithinRoot(combined, normalizedRoot) ? combined : null;
  }

  private sanitizeEnv(env: Record<string, string>) {
    const allowedKeys = new Set(this.config.allowedEnvKeys);
    const allowedPrefixes = this.config.allowedEnvPrefixes;
    const sanitized: Record<string, string> = {};
    Object.entries(env).forEach(([key, value]) => {
      if (allowedKeys.has(key)) {
        sanitized[key] = value;
        return;
      }
      if (allowedPrefixes.some((prefix) => key.startsWith(prefix))) {
        sanitized[key] = value;
      }
    });
    return sanitized;
  }

  private resolveTimeout(timeoutMs?: number, allowLongRunning?: boolean) {
    const max = allowLongRunning ? this.config.longRunningTimeoutMs : this.config.maxTimeoutMs;
    const base = timeoutMs ?? this.config.defaultTimeoutMs;
    return Math.min(Math.max(base, 1000), max);
  }

  private composeSignals(primary: AbortSignal, extra?: AbortSignal) {
    if (!extra) return primary;
    if (extra.aborted) {
      const controller = new AbortController();
      controller.abort();
      return controller.signal;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    primary.addEventListener('abort', abort);
    extra.addEventListener('abort', abort);
    return controller.signal;
  }

  private chunkOutput(chunk: string) {
    const maxChunk = this.config.maxChunkBytes;
    if (chunk.length <= maxChunk) return [chunk];
    const parts: string[] = [];
    for (let i = 0; i < chunk.length; i += maxChunk) {
      parts.push(chunk.slice(i, i + maxChunk));
    }
    return parts;
  }

  private buildMetadata(command: string, args: string[], cwd: string, runnerId?: string | null): TerminalExecutionMetadata {
    const index = this.getWorkspaceIndex();
    return {
      command,
      args,
      cwd,
      runnerId: runnerId ?? null,
      indexVersion: index?.indexVersion ?? null,
      indexStatus: index?.indexingStatus ?? null,
      driftStatus: index?.driftStatus ?? null,
      snapshotId: index?.workspaceSnapshotId ?? null,
    };
  }

  private emitAudit(
    result: 'granted' | 'denied',
    reason: string | undefined,
    request: TerminalExecutionRequest,
    decision: { matchedCapabilities: CapabilityId[]; policyId?: string; reason?: string },
  ) {
    const context = this.permissionContext.getContext();
    const identity = context?.identity;
    const requiredCapabilities: CapabilityId[] = ['EXECUTE_TERMINAL'];
    this.auditLogger.record({
      actorId: identity?.actorId ?? 'anonymous',
      actorType: identity?.actorType ?? 'anonymous',
      assignedRole: identity?.assignedRole ?? 'anonymous',
      identityMetadata: identity?.metadata,
      source: context?.source ?? 'system',
      contextIdentifier: request.executionId ?? context?.contextIdentifier,
      executionChainId: request.executionChainId ?? context?.executionChainId,
      operation: 'EXECUTE_TERMINAL',
      target: { type: 'terminal', name: request.command },
      result,
      timestamp: new Date().toISOString(),
      matchedCapabilities: decision.matchedCapabilities,
      requiredCapabilities,
      policyId: decision.policyId,
      reason: reason ?? decision.reason,
    });
  }
}

const createId = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const normalizePath = (value: string) => value.replace(/\\/g, '/');

const isAbsolutePath = (value: string) => /^[a-zA-Z]:\//.test(value) || value.startsWith('/');

const isPathWithinRoot = (value: string, root: string) => {
  const normalizedRoot = root.endsWith('/') ? root : `${root}/`;
  return value === root || value.startsWith(normalizedRoot);
};

const validateRunnerRegistration = (registration: TrustedRunnerRegistration) => {
  const { runner, capabilities, safety, lifecycleHooks } = registration;
  if (!runner || typeof runner.run !== 'function') {
    return { ok: false, reason: 'runner_missing_run' };
  }
  if (!capabilities.supportsCancellation || !capabilities.supportsStreaming || !capabilities.supportsLifecycleHooks) {
    return { ok: false, reason: 'runner_capability_missing' };
  }
  if (
    !safety.sandboxCompatible ||
    !safety.enforcesCwdRestriction ||
    !safety.enforcesEnvRestrictions ||
    !safety.rejectsShellExecution
  ) {
    return { ok: false, reason: 'runner_safety_missing' };
  }
  if (!lifecycleHooks?.onStart || !lifecycleHooks?.onStop || !lifecycleHooks?.onError) {
    return { ok: false, reason: 'runner_lifecycle_missing' };
  }
  return { ok: true, reason: '' };
};

const buildDisabledRunnerRegistration = (): TrustedRunnerRegistration => ({
  id: 'disabled',
  runner: new DisabledTerminalRunner(),
  capabilities: {
    supportsCancellation: true,
    supportsStreaming: true,
    supportsLifecycleHooks: true,
  },
  safety: {
    sandboxCompatible: true,
    enforcesCwdRestriction: true,
    enforcesEnvRestrictions: true,
    rejectsShellExecution: true,
  },
  lifecycleHooks: {
    onStart: () => undefined,
    onStop: () => undefined,
    onError: () => undefined,
  },
  metadata: { mode: 'disabled' },
});
