import type { CapabilityId } from '@/permissions/domain';

export type ExecutionState = 'IDLE' | 'PLANNING' | 'EXECUTING' | 'STREAMING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export type StreamEventType = 'token' | 'status' | 'tool_start' | 'tool_end' | 'error' | 'complete';

export interface PromptIntakeRequest {
  prompt: string;
  mode?: string;
  metadata?: Record<string, unknown>;
}

export interface ExecutionRequest {
  prompt: string;
  mode?: string;
  metadata?: Record<string, unknown>;
  executionId: string;
  executionChainId: string;
  contextOptions?: ContextOptions;
}

export interface ContextOptions {
  includeFileTree?: boolean;
  includeIndex?: boolean;
  includeIndexSummary?: boolean;
  includeOpenFiles?: boolean;
  includeDirtyFiles?: boolean;
  includeFilePaths?: string[];
  maxFiles?: number;
  maxIndexFiles?: number;
  indexLanguageFilter?: string[];
  indexPattern?: string;
  includeSymbols?: boolean;
}

export interface AssistantContextSnapshot {
  summary: string;
  projectName?: string;
  rootPath?: string;
  openFiles?: string[];
  dirtyFiles?: string[];
  indexedFiles?: string[];
  fileTree?: unknown;
  indexStatus?: string;
  indexVersion?: number;
  indexSummary?: string;
  languageStats?: Record<string, number>;
  symbolHints?: Array<{ name: string; kind: string; filePath: string; line?: number }>;
  contextFiles?: string[];
  partial: boolean;
}

export interface ExecutionPlan {
  plannerId: string;
  steps: PlanStep[];
}

export interface PlanStep {
  id: string;
  type: 'tool' | 'analysis' | 'message';
  toolId?: string;
  input?: Record<string, unknown>;
  description?: string;
  requiredCapabilities?: CapabilityId[];
}

export interface ExecutionResult {
  executionId: string;
  executionChainId: string;
  state: ExecutionState;
  plan: ExecutionPlan | null;
  outputs: StepResult[];
  verification: ResultVerification | null;
  errors: ExecutionError[];
}

export interface StepResult {
  stepId: string;
  type: PlanStep['type'];
  toolId?: string;
  status: 'success' | 'failed' | 'cancelled' | 'denied' | 'skipped';
  output?: unknown;
  error?: ExecutionError;
  startedAt: string;
  endedAt: string;
}

export interface ResultVerification {
  verified: boolean;
  reason?: string;
  metadata?: Record<string, unknown>;
}

export interface ExecutionError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface StreamEvent {
  type: StreamEventType;
  executionId: string;
  executionChainId: string;
  stepId?: string;
  toolId?: string;
  payload?: unknown;
}

export interface StreamingOutputHandler {
  onEvent: (event: StreamEvent) => void;
}

export interface PromptIntake {
  intake: (request: PromptIntakeRequest) => ExecutionRequest;
}

export interface TaskPlanner {
  plan: (request: ExecutionRequest, context: AssistantContextSnapshot) => Promise<ExecutionPlan>;
}

export interface ResultVerifier {
  verify: (request: ExecutionRequest, plan: ExecutionPlan | null, outputs: StepResult[]) => Promise<ResultVerification>;
}
