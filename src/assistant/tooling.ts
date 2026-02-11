import type { CapabilityId } from '@/permissions/domain';
import type { StreamingOutputHandler } from './types';

export type SchemaType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';

export interface SchemaDefinition {
  type: SchemaType;
  description?: string;
  properties?: Record<string, SchemaDefinition>;
  items?: SchemaDefinition;
  required?: string[];
  enum?: Array<string | number | boolean>;
}

export interface ToolExecutionContext {
  executionId: string;
  executionChainId: string;
  parentExecutionId?: string;
  depth: number;
  cancellationToken: AssistantCancellationToken;
  stream?: StreamingOutputHandler;
  executeTool: (toolId: string, input: Record<string, unknown>) => Promise<ToolExecutionResult>;
}

export interface ToolHooks<TInput, TOutput> {
  beforeExecute?: (input: TInput, context: ToolExecutionContext) => Promise<void> | void;
  afterExecute?: (input: TInput, output: TOutput, context: ToolExecutionContext) => Promise<void> | void;
  onError?: (input: TInput, error: Error, context: ToolExecutionContext) => Promise<void> | void;
  onCancel?: (input: TInput, context: ToolExecutionContext) => Promise<void> | void;
}

export interface ToolDefinition<TInput = Record<string, unknown>, TOutput = unknown> {
  id: string;
  requiredCapabilities: CapabilityId[];
  inputSchema: SchemaDefinition;
  outputSchema: SchemaDefinition;
  execute: (input: TInput, context: ToolExecutionContext) => Promise<TOutput>;
  hooks?: ToolHooks<TInput, TOutput>;
}

export interface ToolExecutionResult {
  toolId: string;
  status: 'success' | 'failed' | 'cancelled' | 'denied';
  output?: unknown;
  error?: Error;
  startedAt: string;
  endedAt: string;
}

export class AssistantCancellationToken {
  private controller = new AbortController();
  private cancelled = false;
  private listeners = new Set<() => void>();

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.controller.abort();
    this.listeners.forEach((listener) => listener());
  }

  get signal() {
    return this.controller.signal;
  }

  get isCancelled() {
    return this.cancelled;
  }

  onCancel(listener: () => void) {
    if (this.cancelled) {
      listener();
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
