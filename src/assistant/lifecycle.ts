import type { ExecutionError, ExecutionResult, ExecutionState } from './types';

export interface LifecycleEvent {
  state: ExecutionState;
  executionId: string;
  executionChainId: string;
  error?: ExecutionError;
}

export type LifecycleListener = (event: LifecycleEvent) => void;

export type RecoveryHook = (error: ExecutionError, context: { executionId: string; executionChainId: string }) => Promise<boolean> | boolean;

export class ExecutionLifecycleController {
  private state: ExecutionState = 'IDLE';
  private listeners = new Set<LifecycleListener>();
  private recoveryHooks = new Set<RecoveryHook>();
  private cancellation = new Set<(reason?: string) => void>();
  private activeExecutionId: string | null = null;
  private activeExecutionChainId: string | null = null;

  getState() {
    return this.state;
  }

  getExecutionIds() {
    return {
      executionId: this.activeExecutionId,
      executionChainId: this.activeExecutionChainId,
    };
  }

  onChange(listener: LifecycleListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onCancel(listener: (reason?: string) => void) {
    this.cancellation.add(listener);
    return () => this.cancellation.delete(listener);
  }

  registerRecoveryHook(hook: RecoveryHook) {
    this.recoveryHooks.add(hook);
    return () => this.recoveryHooks.delete(hook);
  }

  start(executionId: string, executionChainId: string) {
    this.activeExecutionId = executionId;
    this.activeExecutionChainId = executionChainId;
    this.transition('PLANNING');
  }

  transition(next: ExecutionState, error?: ExecutionError) {
    if (this.state === next) return;
    this.state = next;
    this.emit({ state: next, executionId: this.activeExecutionId ?? '', executionChainId: this.activeExecutionChainId ?? '', error });
  }

  async attemptRecovery(error: ExecutionError) {
    const executionId = this.activeExecutionId ?? '';
    const executionChainId = this.activeExecutionChainId ?? '';
    for (const hook of this.recoveryHooks) {
      const recovered = await hook(error, { executionId, executionChainId });
      if (recovered) return true;
    }
    return false;
  }

  cancel(reason?: string) {
    this.transition('CANCELLED');
    this.cancellation.forEach((listener) => listener(reason));
  }

  complete(result: ExecutionResult) {
    if (result.state === 'FAILED') {
      this.transition('FAILED');
      return;
    }
    if (result.state === 'CANCELLED') {
      this.transition('CANCELLED');
      return;
    }
    this.transition('COMPLETED');
  }

  private emit(event: LifecycleEvent) {
    this.listeners.forEach((listener) => listener(event));
  }
}
