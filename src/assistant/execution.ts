import { authorizeAssistantToolExecution } from '@/permissions/assistant';
import type { PermissionContextStore, PermissionGateway } from '@/permissions/system';
import type {
  AssistantContextSnapshot,
  ExecutionError,
  ExecutionPlan,
  ExecutionRequest,
  ExecutionResult,
  ExecutionState,
  PromptIntake,
  PromptIntakeRequest,
  ResultVerifier,
  StreamingOutputHandler,
  TaskPlanner,
} from './types';
import type { ToolDefinition, ToolExecutionContext, ToolExecutionResult } from './tooling';
import { AssistantCancellationToken } from './tooling';
import { ExecutionLifecycleController } from './lifecycle';
import type { AssistantContextBuilder } from './context';
import { MockResultVerifier, MockTaskPlanner } from './planning';
import type { PluginAuditLogger, PluginContextProvider, PluginDefinition, PluginRegistryOptions } from '@/plugins/pluginSystem';
import { CompositeAssistantContextBuilder, PluginRegistry } from '@/plugins/pluginSystem';

const createId = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

export class SimplePromptIntake implements PromptIntake {
  intake(request: PromptIntakeRequest): ExecutionRequest {
    return {
      prompt: request.prompt,
      mode: request.mode,
      metadata: request.metadata,
      executionId: createId(),
      executionChainId: createId(),
    };
  }
}

export class ToolExecutionManager {
  private registry = new Map<string, ToolDefinition>();
  private permissionGateway: PermissionGateway;
  private permissionContext: PermissionContextStore;
  private stream?: StreamingOutputHandler;

  constructor(options: { permissionGateway: PermissionGateway; permissionContext: PermissionContextStore; stream?: StreamingOutputHandler }) {
    this.permissionGateway = options.permissionGateway;
    this.permissionContext = options.permissionContext;
    this.stream = options.stream;
  }

  registerTool(tool: ToolDefinition) {
    this.registry.set(tool.id, tool);
  }

  removeTool(toolId: string) {
    return this.registry.delete(toolId);
  }

  hasTool(toolId: string) {
    return this.registry.has(toolId);
  }

  getTool(toolId: string) {
    return this.registry.get(toolId) ?? null;
  }

  listTools() {
    return Array.from(this.registry.values());
  }

  async executeTool(params: {
    toolId: string;
    input: Record<string, unknown>;
    executionId: string;
    executionChainId: string;
    parentExecutionId?: string;
    depth?: number;
    requiredCapabilities?: ToolDefinition['requiredCapabilities'];
    cancellationToken: AssistantCancellationToken;
    stream?: StreamingOutputHandler;
  }): Promise<ToolExecutionResult> {
    const tool = this.registry.get(params.toolId);
    const startedAt = new Date().toISOString();
    const stream = params.stream ?? this.stream;
    if (!tool) {
      return {
        toolId: params.toolId,
        status: 'failed',
        error: new Error('Tool not registered'),
        startedAt,
        endedAt: new Date().toISOString(),
      };
    }

    if (params.cancellationToken.isCancelled) {
      await tool.hooks?.onCancel?.(params.input, this.buildContext(params, stream));
      return {
        toolId: tool.id,
        status: 'cancelled',
        startedAt,
        endedAt: new Date().toISOString(),
      };
    }

    stream?.onEvent({
      type: 'tool_start',
      executionId: params.executionId,
      executionChainId: params.executionChainId,
      stepId: params.executionId,
      toolId: tool.id,
    });

    const decision = authorizeAssistantToolExecution(this.permissionGateway, {
      toolName: tool.id,
      requiredCapabilities: params.requiredCapabilities ?? tool.requiredCapabilities,
    }).decision;

    if (!decision.granted) {
      return {
        toolId: tool.id,
        status: 'denied',
        error: new Error(decision.reason ?? 'Permission denied'),
        startedAt,
        endedAt: new Date().toISOString(),
      };
    }

    const previousContext = this.permissionContext.getContext();
    this.permissionContext.setContextIdentifiers({
      executionChainId: params.executionChainId,
      contextIdentifier: params.executionId,
    });

    try {
      await tool.hooks?.beforeExecute?.(params.input, this.buildContext(params, stream));
      const output = await tool.execute(params.input, this.buildContext(params, stream));
      await tool.hooks?.afterExecute?.(params.input, output, this.buildContext(params, stream));
      stream?.onEvent({
        type: 'tool_end',
        executionId: params.executionId,
        executionChainId: params.executionChainId,
        stepId: params.executionId,
        toolId: tool.id,
        payload: { status: 'success' },
      });
      return {
        toolId: tool.id,
        status: 'success',
        output,
        startedAt,
        endedAt: new Date().toISOString(),
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Tool execution failed');
      await tool.hooks?.onError?.(params.input, err, this.buildContext(params, stream));
      stream?.onEvent({
        type: 'error',
        executionId: params.executionId,
        executionChainId: params.executionChainId,
        stepId: params.executionId,
        toolId: tool.id,
        payload: { message: err.message },
      });
      return {
        toolId: tool.id,
        status: params.cancellationToken.isCancelled ? 'cancelled' : 'failed',
        error: err,
        startedAt,
        endedAt: new Date().toISOString(),
      };
    } finally {
      if (previousContext) {
        this.permissionContext.setContextIdentifiers({
          executionChainId: previousContext.executionChainId,
          contextIdentifier: previousContext.contextIdentifier,
        });
      }
    }
  }

  private buildContext(params: {
    executionId: string;
    executionChainId: string;
    parentExecutionId?: string;
    depth?: number;
    cancellationToken: AssistantCancellationToken;
  }, stream?: StreamingOutputHandler): ToolExecutionContext {
    return {
      executionId: params.executionId,
      executionChainId: params.executionChainId,
      parentExecutionId: params.parentExecutionId,
      depth: params.depth ?? 0,
      cancellationToken: params.cancellationToken,
      stream,
      executeTool: (toolId: string, input: Record<string, unknown>) =>
        this.executeTool({
          toolId,
          input,
          executionId: createId(),
          executionChainId: params.executionChainId,
          parentExecutionId: params.executionId,
          depth: (params.depth ?? 0) + 1,
          cancellationToken: params.cancellationToken,
          stream,
        }),
    };
  }
}

export class AssistantExecutionRuntime {
  private promptIntake: PromptIntake;
  private contextBuilder: AssistantContextBuilder;
  private planner: TaskPlanner;
  private toolManager: ToolExecutionManager;
  private verifier: ResultVerifier;
  private lifecycle: ExecutionLifecycleController;
  private stream?: StreamingOutputHandler;

  constructor(options: {
    promptIntake: PromptIntake;
    contextBuilder: AssistantContextBuilder;
    planner: TaskPlanner;
    toolManager: ToolExecutionManager;
    verifier: ResultVerifier;
    lifecycle: ExecutionLifecycleController;
    stream?: StreamingOutputHandler;
  }) {
    this.promptIntake = options.promptIntake;
    this.contextBuilder = options.contextBuilder;
    this.planner = options.planner;
    this.toolManager = options.toolManager;
    this.verifier = options.verifier;
    this.lifecycle = options.lifecycle;
    this.stream = options.stream;
  }

  async execute(promptRequest: PromptIntakeRequest): Promise<ExecutionResult> {
    const intake = this.promptIntake.intake(promptRequest);
    const request: ExecutionRequest = {
      ...intake,
      executionId: intake.executionId || createId(),
      executionChainId: intake.executionChainId || createId(),
    };

    this.lifecycle.start(request.executionId, request.executionChainId);
    const cancellationToken = new AssistantCancellationToken();
    this.lifecycle.onCancel(() => cancellationToken.cancel());

    let state: ExecutionState = 'PLANNING';
    let plan: ExecutionPlan | null = null;
    let context: AssistantContextSnapshot | null = null;
    const outputs = [];
    const errors: ExecutionError[] = [];

    try {
      context = this.contextBuilder.build(request);
      this.stream?.onEvent({
        type: 'status',
        executionId: request.executionId,
        executionChainId: request.executionChainId,
        payload: { state: 'PLANNING' },
      });
      plan = await this.planner.plan(request, context);
      this.lifecycle.transition('EXECUTING');
      state = 'EXECUTING';

      for (const step of plan.steps) {
        if (cancellationToken.isCancelled) {
          state = 'CANCELLED';
          break;
        }

        if (step.type === 'tool' && step.toolId) {
          const result = await this.toolManager.executeTool({
            toolId: step.toolId,
            input: step.input ?? {},
            executionId: step.id,
            executionChainId: request.executionChainId,
            requiredCapabilities: step.requiredCapabilities,
            cancellationToken,
            stream: this.stream,
          });
          outputs.push({
            stepId: step.id,
            type: step.type,
            toolId: step.toolId,
            status: result.status,
            output: result.output,
            error: result.error
              ? { code: 'TOOL_ERROR', message: result.error.message }
              : undefined,
            startedAt: result.startedAt,
            endedAt: result.endedAt,
          });
          if (result.status === 'failed' || result.status === 'denied') {
            state = result.status === 'denied' ? 'FAILED' : 'FAILED';
            const error: ExecutionError = {
              code: result.status === 'denied' ? 'PERMISSION_DENIED' : 'TOOL_FAILED',
              message: result.error?.message ?? 'Tool execution failed',
            };
            const recovered = await this.lifecycle.attemptRecovery(error);
            if (!recovered) {
              errors.push(error);
              break;
            }
          }
        } else {
          outputs.push({
            stepId: step.id,
            type: step.type,
            status: 'skipped',
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
          });
        }
      }

      if (state === 'EXECUTING') {
        state = cancellationToken.isCancelled ? 'CANCELLED' : 'COMPLETED';
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Execution failed');
      const executionError: ExecutionError = { code: 'EXECUTION_FAILED', message: err.message };
      errors.push(executionError);
      const recovered = await this.lifecycle.attemptRecovery(executionError);
      state = recovered ? 'COMPLETED' : 'FAILED';
    }

    if (state === 'CANCELLED') {
      this.lifecycle.transition('CANCELLED');
    } else if (state === 'FAILED') {
      this.lifecycle.transition('FAILED');
    } else {
      this.lifecycle.transition('COMPLETED');
    }

    const verification = plan ? await this.verifier.verify(request, plan, outputs) : null;
    const result: ExecutionResult = {
      executionId: request.executionId,
      executionChainId: request.executionChainId,
      state,
      plan,
      outputs,
      verification,
      errors,
    };

    this.stream?.onEvent({
      type: 'complete',
      executionId: request.executionId,
      executionChainId: request.executionChainId,
      payload: { state },
    });
    this.lifecycle.complete(result);
    return result;
  }
}

export interface AssistantRuntimeBootstrapOptions {
  contextBuilder: AssistantContextBuilder;
  permissionGateway: PermissionGateway;
  permissionContext: PermissionContextStore;
  pluginRegistryOptions: PluginRegistryOptions;
  plugins?: PluginDefinition[];
  promptIntake?: PromptIntake;
  planner?: TaskPlanner;
  verifier?: ResultVerifier;
  lifecycle?: ExecutionLifecycleController;
  stream?: StreamingOutputHandler;
  pluginAuditLogger?: PluginAuditLogger;
}

export interface AssistantRuntimeBootstrapResult {
  runtime: AssistantExecutionRuntime;
  toolManager: ToolExecutionManager;
  pluginRegistry: PluginRegistry;
  contextBuilder: AssistantContextBuilder;
  pluginToolIds: string[];
  pluginContextProviders: ReadonlyArray<PluginContextProvider>;
}

export const bootstrapAssistantRuntime = async (
  options: AssistantRuntimeBootstrapOptions,
): Promise<AssistantRuntimeBootstrapResult> => {
  const toolManager = new ToolExecutionManager({
    permissionGateway: options.permissionGateway,
    permissionContext: options.permissionContext,
    stream: options.stream,
  });
  const pluginRegistry = new PluginRegistry(toolManager, options.pluginRegistryOptions, options.pluginAuditLogger);
  if (options.plugins && options.plugins.length > 0) {
    for (const plugin of options.plugins) {
      const registration = pluginRegistry.registerPlugin(plugin);
      if (registration.ok) {
        await pluginRegistry.loadPlugin(plugin);
      }
    }
  }

  const pluginContextProviders = Object.freeze([...pluginRegistry.listContextProviders()]);
  const mergedContextBuilder =
    pluginContextProviders.length > 0
      ? new CompositeAssistantContextBuilder(options.contextBuilder, () => pluginContextProviders)
      : options.contextBuilder;

  const runtime = new AssistantExecutionRuntime({
    promptIntake: options.promptIntake ?? new SimplePromptIntake(),
    contextBuilder: mergedContextBuilder,
    planner: options.planner ?? new MockTaskPlanner(),
    toolManager,
    verifier: options.verifier ?? new MockResultVerifier(),
    lifecycle: options.lifecycle ?? new ExecutionLifecycleController(),
    stream: options.stream,
  });

  pluginRegistry.seal();

  return {
    runtime,
    toolManager,
    pluginRegistry,
    contextBuilder: mergedContextBuilder,
    pluginToolIds: pluginRegistry.listToolIds(),
    pluginContextProviders,
  };
};
